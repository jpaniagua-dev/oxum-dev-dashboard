import { watch, type FSWatcher } from 'node:fs';
import { mkdir, readdir, readFile, stat, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import {
  ANSWERED_ELSEWHERE_REASON,
  answerCard,
  cardsForDoneTickets,
  closeCard,
  DECISION_ID_PATTERN,
  DISMISSED_REASON,
  orderCards,
  parseDecisionCard,
  serializeCard,
  type DecisionCard,
  type DecisionResult,
  type DecisionsState,
  type DismissMode,
} from '@shared/decisions.js';
import { atomicWriteFile } from '../store/atomic-write.js';

/** Long enough to fold the burst of events one rename produces on Windows into one read. */
const WATCH_DEBOUNCE_MS = 150;

/**
 * A slow re-read behind the watcher, never instead of it.
 *
 * `fs.watch` on Windows is reliable for a local folder and silent on the cases it misses (a folder
 * recreated under it, a sleeping laptop). Thirty seconds bounds how long a card can be missing from
 * the tab, and costs one directory listing.
 */
const RESCAN_MS = 30_000;

/** Answered and closed cards are kept a week, for whoever wants to read what was decided, then go. */
const KEEP_SETTLED_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * The decisions folder, read and answered.
 *
 * The folder belongs to the agents as much as to this app: they create cards in it and watch their
 * own file for the answer. This service therefore never assumes it is the only writer. Every write
 * re-reads the file first and goes through `atomicWriteFile`, and a card an agent changed meanwhile
 * (closed it, or answered it from the conversation) is refused rather than overwritten.
 */
export class DecisionService {
  private current: DecisionsState;
  private signature = '';
  private watcher: FSWatcher | null = null;
  private timer: NodeJS.Timeout | null = null;
  private debounce: NodeJS.Timeout | null = null;

  constructor(
    private readonly folder: string,
    private readonly onChange: (state: DecisionsState) => void,
    /** Called once an answer given here is on disk, with the card as written. */
    private readonly onAnswered: (card: DecisionCard) => void = () => undefined,
  ) {
    this.current = { cards: [], unreadable: [], folder };
  }

  /** Creates the folder, prunes settled cards, reads once, then watches. */
  async start(now: Date): Promise<void> {
    await mkdir(this.folder, { recursive: true });
    await this.pruneSettled(now);
    await this.refresh();
    try {
      this.watcher = watch(this.folder, () => this.scheduleRefresh());
      this.watcher.on('error', (error) => {
        console.warn(`Decisions folder watch stopped: ${String(error)}`);
        this.watcher?.close();
        this.watcher = null;
      });
    } catch (error) {
      // The rescan below still keeps the tab current, a little later.
      console.warn(`Could not watch the decisions folder: ${String(error)}`);
    }
    this.timer = setInterval(() => void this.refresh(), RESCAN_MS);
  }

  stop(): void {
    this.watcher?.close();
    this.watcher = null;
    if (this.timer !== null) clearInterval(this.timer);
    if (this.debounce !== null) clearTimeout(this.debounce);
  }

  state(): DecisionsState {
    return this.current;
  }

  private scheduleRefresh(): void {
    if (this.debounce !== null) clearTimeout(this.debounce);
    this.debounce = setTimeout(() => {
      this.debounce = null;
      void this.refresh();
    }, WATCH_DEBOUNCE_MS);
  }

  /** Every card file in the folder, parsed. Temp files of an in-flight write start with a dot. */
  private async readAll(): Promise<{ cards: DecisionCard[]; unreadable: string[] }> {
    let names: string[];
    try {
      names = await readdir(this.folder);
    } catch {
      return { cards: [], unreadable: [] };
    }
    const cards: DecisionCard[] = [];
    const unreadable: string[] = [];
    for (const name of names) {
      if (!name.endsWith('.json') || name.startsWith('.')) {
        continue;
      }
      const card = await this.readCard(name.slice(0, -'.json'.length));
      if (card === null) {
        unreadable.push(name);
      } else {
        cards.push(card);
      }
    }
    return { cards, unreadable };
  }

  private async readCard(id: string): Promise<DecisionCard | null> {
    if (!DECISION_ID_PATTERN.test(id)) {
      return null;
    }
    try {
      const raw: unknown = JSON.parse(await readFile(join(this.folder, `${id}.json`), 'utf8'));
      return parseDecisionCard(raw, id);
    } catch {
      return null;
    }
  }

  /** Re-reads the folder and pushes only when what the tab shows has changed. */
  async refresh(): Promise<DecisionsState> {
    const { cards, unreadable } = await this.readAll();
    const next: DecisionsState = {
      cards: orderCards(cards.filter((card) => card.state === 'open')),
      unreadable: unreadable.sort(),
      folder: this.folder,
    };
    const signature = JSON.stringify(next);
    if (signature !== this.signature) {
      this.signature = signature;
      this.current = next;
      this.onChange(next);
    }
    return this.current;
  }

  async answer(id: string, text: string, now: Date): Promise<DecisionResult> {
    return this.rewrite(
      id,
      (card) => answerCard(card, text, now.toISOString()),
      'Answered',
      this.onAnswered,
    );
  }

  /**
   * Writes a new card into the folder, the way an agent's writer does.
   *
   * The app's own pull request review is the one writer inside this process. Same file, same
   * `serializeCard`, same atomic write, and a file already holding that id is left alone: an id is
   * the card's whole identity, and writing over another writer's card would answer for it.
   */
  async create(card: DecisionCard): Promise<DecisionResult> {
    if (!DECISION_ID_PATTERN.test(card.id)) {
      return { ok: false, message: 'That card id could not be read' };
    }
    const path = join(this.folder, `${card.id}.json`);
    try {
      await stat(path);
      return { ok: false, message: 'A card with that id is already in the folder' };
    } catch {
      // Free, which is the expected answer.
    }
    try {
      await mkdir(this.folder, { recursive: true });
      await atomicWriteFile(path, serializeCard(card));
    } catch (error) {
      return { ok: false, message: `Could not write the card: ${String(error)}` };
    }
    await this.refresh();
    return { ok: true, message: `Created: ${card.title}` };
  }

  /** Closes one open card with a reason; a card that is no longer open is left as it is. */
  async close(id: string, reason: string, now: Date): Promise<DecisionResult> {
    return this.rewrite(id, (card) => closeCard(card, reason, now.toISOString()), 'Closed');
  }

  /** Closes one open card without an answer: `stop` tells its agent to stop, `hide` to carry on. */
  async dismiss(id: string, now: Date, how: DismissMode = 'stop'): Promise<DecisionResult> {
    const reason = how === 'hide' ? ANSWERED_ELSEWHERE_REASON : DISMISSED_REASON;
    return this.rewrite(
      id,
      (card) => closeCard(card, reason, now.toISOString()),
      how === 'hide' ? 'Hidden' : 'Dismissed',
    );
  }

  /** Closes the open cards of tickets Jira reports as done, after each Jira poll. */
  async closeDoneTickets(
    issues: readonly { readonly key: string; readonly stage: string }[],
    now: Date,
  ): Promise<void> {
    const done = cardsForDoneTickets(this.current.cards, issues);
    for (const card of done) {
      await this.rewrite(card.id, (fresh) => closeCard(fresh, 'Ticket done in Jira', now.toISOString()), 'Closed');
    }
  }

  private async rewrite(
    id: string,
    change: (card: DecisionCard) => DecisionCard | null,
    verb: string,
    written: (card: DecisionCard) => void = () => undefined,
  ): Promise<DecisionResult> {
    if (!DECISION_ID_PATTERN.test(id)) {
      return { ok: false, message: 'That card id could not be read' };
    }
    const card = await this.readCard(id);
    if (card === null) {
      await this.refresh();
      return { ok: false, message: 'That card is no longer in the folder' };
    }
    const next = change(card);
    if (next === null) {
      await this.refresh();
      return { ok: false, message: `That card is already ${card.state}` };
    }
    try {
      await atomicWriteFile(join(this.folder, `${id}.json`), serializeCard(next));
    } catch (error) {
      return { ok: false, message: `Could not write the card: ${String(error)}` };
    }
    written(next);
    await this.refresh();
    return { ok: true, message: `${verb}: ${card.title}` };
  }

  /** Deletes answered and closed cards older than a week; an open card is never pruned. */
  private async pruneSettled(now: Date): Promise<void> {
    const { cards } = await this.readAll();
    for (const card of cards) {
      if (card.state === 'open') {
        continue;
      }
      const path = join(this.folder, `${card.id}.json`);
      try {
        const info = await stat(path);
        if (now.getTime() - info.mtimeMs > KEEP_SETTLED_MS) {
          await unlink(path);
        }
      } catch {
        // Gone already, or locked by a reader: the next launch tries again.
      }
    }
  }
}
