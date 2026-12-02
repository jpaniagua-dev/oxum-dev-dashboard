import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readTicketTag, TICKET_TAG_FILE, type TicketTag, type TicketTagsState } from '@shared/ticket-tags.js';

const POLL_MS = 5_000;

/**
 * Reads the ticket tags agents leave in their folder, and says when the set changed.
 *
 * A poll and not `fs.watch`, the agent-state watcher's choice: a handful of small files, read every
 * five seconds, cost nothing, and a watcher is silent on exactly the cases it misses (a folder
 * recreated under it, a laptop that slept). Nothing is pushed while nothing changed.
 */
export class TicketTagWatcher {
  private timer: NodeJS.Timeout | null = null;
  private busy = false;
  private signature = '';
  private state: TicketTagsState = { tags: {} };

  constructor(
    private readonly folder: string,
    private readonly onChange: (state: TicketTagsState) => void,
  ) {}

  start(): void {
    if (this.timer !== null) {
      return;
    }
    this.timer = setInterval(() => void this.tick(), POLL_MS);
    this.timer.unref();
    void this.tick();
  }

  stop(): void {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  current(): TicketTagsState {
    return this.state;
  }

  /** One pass. Never throws: it rides a timer, and an unreadable file is simply no tag. */
  async tick(): Promise<TicketTagsState> {
    if (this.busy) {
      return this.state;
    }
    this.busy = true;
    try {
      const tags = await this.read();
      const signature = JSON.stringify(tags);
      if (signature !== this.signature) {
        this.signature = signature;
        this.state = { tags };
        this.onChange(this.state);
      }
    } catch (error) {
      console.warn(`Could not read the ticket tags: ${String(error)}`);
    } finally {
      this.busy = false;
    }
    return this.state;
  }

  private async read(): Promise<Record<string, TicketTag>> {
    let names: string[];
    try {
      names = await readdir(this.folder);
    } catch {
      // No folder yet: no agent has tagged anything.
      return {};
    }
    const tags: Record<string, TicketTag> = {};
    for (const name of names.sort()) {
      const key = TICKET_TAG_FILE.exec(name)?.[1];
      if (key === undefined) {
        continue;
      }
      try {
        const tag = readTicketTag(JSON.parse(await readFile(join(this.folder, name), 'utf8')), key);
        if (tag !== null) {
          tags[key] = tag;
        }
      } catch {
        // Being replaced as we read it, or not a tag file: no information.
      }
    }
    return tags;
  }
}
