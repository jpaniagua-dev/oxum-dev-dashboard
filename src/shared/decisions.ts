/**
 * Decision cards: what a coding agent leaves for its owner instead of waiting in its terminal.
 *
 * An agent writes one JSON file per card into the decisions folder, the Decisions tab shows the
 * open ones, and the answer is written back into the same file, which the agent is watching from a
 * background process. The file is the whole protocol: nothing else connects the agent to this app,
 * so any agent able to write a file can use the tab, and the app never has to know which skill or
 * which CLI asked.
 *
 * Pure, so the parser and the badge count are tested without Electron. A card read from disk is
 * untrusted in the same way a model's answer is: it was written by another program, by hand, or by
 * an older version, and every field is checked before anything is drawn from it.
 */

/** The one shape this version reads. A card of another version is not shown rather than guessed at. */
export const DECISION_CARD_VERSION = 1;

/**
 * What a card asks of its reader.
 *
 * `validate` is a piece of work waiting for its owner to look at it, `question` a decision without
 * which the work cannot go on, and `info` a fact that changes what the reader does, with no answer
 * expected. Only the first two are counted by the badge: a count that also rose for things with
 * nothing to do is one the reader learns to ignore.
 */
export type DecisionKind = 'validate' | 'question' | 'info';

export const DECISION_KINDS: readonly DecisionKind[] = ['validate', 'question', 'info'];

export type DecisionState = 'open' | 'answered' | 'closed';

export interface DecisionAnswer {
  readonly text: string;
  readonly at: string;
  readonly via: string;
}

/** The pull request and the head a card of the app's own review is about. */
export interface DecisionPull {
  /** `owner/repo`. */
  readonly slug: string;
  readonly number: number;
  /** The head the review read. An answer acts only while this is still the head. */
  readonly headSha: string;
}

/** Who wrote the card: the conversation is what finds the tab, the pid is only a fallback. */
export interface DecisionSource {
  readonly session: string | null;
  readonly pid: number | null;
  readonly skill: string | null;
  readonly cwd: string | null;
  /**
   * Set only on the cards this app's pull request review writes, `null` on every agent's card.
   * Optional on disk, so a card written before the field, or by an agent, reads as before.
   */
  readonly pull: DecisionPull | null;
}

/**
 * The `skill` of a card the app's own pull request review wrote.
 *
 * Its answers are acted on by the review, in the main process, and never typed into a terminal:
 * the card has no conversation, and an "Approve" pasted into some agent's prompt would be an
 * instruction nobody meant for it.
 */
export const PULL_REVIEW_SKILL = 'pull-review';

/** Whether a card is one the app's pull request review wrote, which only the review may answer. */
export function isPullReviewCard(card: DecisionCard): boolean {
  return card.source.skill === PULL_REVIEW_SKILL && card.source.pull !== null && card.source.session === null;
}

export interface DecisionCard {
  readonly id: string;
  readonly kind: DecisionKind;
  readonly ticket: string | null;
  readonly title: string;
  readonly body: string;
  readonly question: string | null;
  readonly options: readonly string[];
  readonly next: string | null;
  readonly url: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly state: DecisionState;
  readonly answer: DecisionAnswer | null;
  readonly closedReason: string | null;
  readonly source: DecisionSource;
}

/** What the main process pushes: the open cards, oldest first, and what could not be read. */
export interface DecisionsState {
  readonly cards: readonly DecisionCard[];
  /** File names that are not a card this version can read, so a broken file is named, not hidden. */
  readonly unreadable: readonly string[];
  /** The folder agents write to, shown when the tab is empty so the reader knows where to look. */
  readonly folder: string;
}

export interface DecisionResult {
  readonly ok: boolean;
  readonly message: string;
}

/**
 * The id is also the file name, so it is whitelisted: lower-case letters, digits and dashes.
 * Nothing else can then turn a card id received over IPC into a path outside the folder.
 */
export const DECISION_ID_PATTERN = /^[a-z0-9-]{8,80}$/;

/** An answer is a sentence or two typed by a person; past this it is a paste nobody meant. */
export const DECISION_ANSWER_MAX = 4000;

function text(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function optionalText(value: unknown): string | null {
  const read = text(value)?.trim() ?? '';
  return read.length > 0 ? read : null;
}

function isKind(value: unknown): value is DecisionKind {
  return DECISION_KINDS.some((kind) => kind === value);
}

function isState(value: unknown): value is DecisionState {
  return value === 'open' || value === 'answered' || value === 'closed';
}

function readAnswer(value: unknown): DecisionAnswer | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const entry = value as Record<string, unknown>;
  const answer = text(entry['text']);
  if (answer === null) {
    return null;
  }
  return { text: answer, at: text(entry['at']) ?? '', via: text(entry['via']) ?? '' };
}

function readSource(value: unknown): DecisionSource {
  const entry = typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
  const pid = entry['pid'];
  return {
    session: optionalText(entry['session']),
    pid: typeof pid === 'number' && Number.isInteger(pid) && pid > 0 ? pid : null,
    skill: optionalText(entry['skill']),
    cwd: optionalText(entry['cwd']),
    pull: readPull(entry['pull']),
  };
}

/**
 * The pull request a card is about, or `null` for anything that is not exactly one.
 *
 * Strict, because an answer on such a card can approve a pull request: a slug that is not
 * `owner/repo`, a number that is not a positive integer or a sha that is not hex names nothing the
 * review may act on.
 */
function readPull(value: unknown): DecisionPull | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const entry = value as Record<string, unknown>;
  const slug = entry['slug'];
  const number = entry['number'];
  const headSha = entry['headSha'];
  if (
    typeof slug !== 'string' ||
    !/^[A-Za-z0-9][A-Za-z0-9-]*\/(?!\.\.?$)[\w.-]+$/.test(slug) ||
    typeof number !== 'number' ||
    !Number.isInteger(number) ||
    number <= 0 ||
    typeof headSha !== 'string' ||
    !/^[0-9a-f]{0,40}$/i.test(headSha)
  ) {
    return null;
  }
  return { slug, number, headSha: headSha.toLowerCase() };
}

/**
 * A card from whatever JSON a file held, or `null` when it is not one.
 *
 * `null` for a wrong version, a missing id, kind, title or state, and for an id that does not match
 * the file it came from: two files claiming one id would be two cards answering into one. Optional
 * fields fall back to empty rather than failing the card, the way `readResult` treats an older
 * triage file: a card missing its `next` line is still a question somebody has to answer.
 */
export function parseDecisionCard(raw: unknown, fileId: string): DecisionCard | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return null;
  }
  const entry = raw as Record<string, unknown>;
  const id = text(entry['id']);
  const title = optionalText(entry['title']);
  const kind = entry['kind'];
  const state = entry['state'];
  if (
    entry['version'] !== DECISION_CARD_VERSION ||
    id === null ||
    id !== fileId ||
    !DECISION_ID_PATTERN.test(id) ||
    title === null ||
    !isKind(kind) ||
    !isState(state)
  ) {
    return null;
  }
  const options = Array.isArray(entry['options'])
    ? entry['options']
        .map((option) => optionalText(option))
        .filter((option): option is string => option !== null)
    : [];
  return {
    id,
    kind,
    ticket: optionalText(entry['ticket']),
    title,
    body: text(entry['body'])?.trim() ?? '',
    question: optionalText(entry['question']),
    options,
    next: optionalText(entry['next']),
    url: optionalText(entry['url']),
    createdAt: text(entry['createdAt']) ?? '',
    updatedAt: text(entry['updatedAt']) ?? '',
    state,
    answer: readAnswer(entry['answer']),
    closedReason: optionalText(entry['closedReason']),
    source: readSource(entry['source']),
  };
}

/** Whether a card is waiting for its reader, which is exactly what the badge counts. */
export function awaitsAnswer(card: DecisionCard): boolean {
  return card.state === 'open' && card.kind !== 'info';
}

/** The badge's number. */
export function countAwaiting(cards: readonly DecisionCard[]): number {
  return cards.filter(awaitsAnswer).length;
}

/** Oldest first: the card that has waited longest is the one to read first. */
export function orderCards(cards: readonly DecisionCard[]): DecisionCard[] {
  return [...cards].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}

/**
 * The window title with the count in front, the way a mail client says it.
 *
 * The title is the one surface that reaches the taskbar and the alt-tab list while the window is
 * behind another, which is where a count read without being interrupted has to be. Nothing in
 * front when there is nothing to answer: `(0)` is a mark that means nothing.
 */
export function titleWithCount(base: string, awaiting: number): string {
  return awaiting > 0 ? `(${String(awaiting)}) ${base}` : base;
}

/**
 * The card written back once it is answered, or `null` when it no longer accepts one.
 *
 * Only an open card takes an answer: an agent that closed its card meanwhile has moved on, and an
 * answer landing on it would be read by nobody while looking delivered.
 */
export function answerCard(card: DecisionCard, answer: string, at: string): DecisionCard | null {
  const trimmed = answer.trim();
  if (card.state !== 'open' || card.kind === 'info' || trimmed.length === 0) {
    return null;
  }
  return {
    ...card,
    state: 'answered',
    answer: { text: trimmed.slice(0, DECISION_ANSWER_MAX), at, via: 'dashboard' },
    updatedAt: at,
  };
}

/** The card written back once it is closed without an answer, or `null` when it is not open. */
export function closeCard(card: DecisionCard, reason: string, at: string): DecisionCard | null {
  if (card.state !== 'open') {
    return null;
  }
  return { ...card, state: 'closed', closedReason: reason, updatedAt: at };
}

/**
 * The open cards whose ticket Jira now reports as done, with nothing else considered.
 *
 * Only an explicit `done` closes a card, the rule the triage refresh set: a ticket missing from the
 * poll may be outside the sprint, behind a capped query or behind a permissions blip, and closing
 * on absence would throw away a question somebody still has to answer.
 */
export function cardsForDoneTickets(
  cards: readonly DecisionCard[],
  issues: readonly { readonly key: string; readonly stage: string }[],
): DecisionCard[] {
  const done = new Set(issues.filter((issue) => issue.stage === 'done').map((issue) => issue.key));
  return cards.filter((card) => card.state === 'open' && card.ticket !== null && done.has(card.ticket));
}

/** A JSON document for a card, in the shape agents write, so a round trip changes nothing else. */
export function serializeCard(card: DecisionCard): string {
  return `${JSON.stringify({ version: DECISION_CARD_VERSION, ...card }, null, 2)}\n`;
}

/**
 * How long a card has waited, in the coarsest unit that is still true.
 *
 * Read across a list to see which card has waited longest, so minutes stop mattering after an hour
 * and hours after a day. A stamp that cannot be read says nothing rather than a wrong age.
 */
export function describeWaited(createdAt: string, now: Date): string {
  const created = Date.parse(createdAt);
  if (Number.isNaN(created)) {
    return '';
  }
  const minutes = Math.max(0, Math.floor((now.getTime() - created) / 60_000));
  if (minutes < 1) {
    return 'just now';
  }
  if (minutes < 60) {
    return `${String(minutes)} min ago`;
  }
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return `${String(hours)} h ago`;
  }
  const days = Math.floor(hours / 24);
  return days === 1 ? 'yesterday' : `${String(days)} days ago`;
}

/**
 * A card's title without the ticket key it starts with, when the card already shows that key.
 *
 * Agents write `PROJ-123: ready to check` and name the ticket in `ticket` too, so the key was read
 * twice side by side. Only a leading key is taken, with the separator after it; a title that would
 * be left empty keeps its key.
 */
export function titleWithoutTicket(title: string, ticket: string | null): string {
  if (ticket === null || ticket.length === 0) {
    return title;
  }
  const escaped = ticket.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const rest = title.replace(new RegExp(`^\\s*${escaped}(?![\\w-])\\s*[:·-]?\\s*`, 'i'), '');
  return rest.trim().length === 0 ? title : rest;
}

/**
 * A link's label: the address without its scheme and trailing slash, the whole URL being its title.
 *
 * `https://` is the same on every card and pushed the part that differs out of a narrow card.
 */
export function linkLabel(url: string): string {
  return url.replace(/^https?:\/\//i, '').replace(/^www\./i, '').replace(/\/$/, '');
}

/**
 * The two ways to close a card without answering it, and what each tells the agent waiting on it.
 *
 * `stop` is the refusal: the agent is meant to stop. `hide` only takes the card out of the list,
 * because its owner answered in the agent's own terminal: the agent is meant to carry on with that
 * answer. Until 15.4.0 there was only the first, so hiding a card answered in the terminal stopped
 * an agent that had just been told what to do.
 */
export type DismissMode = 'stop' | 'hide';

/**
 * The `closedReason` of a hidden card, exactly: the one part of the protocol a writer has to match
 * to tell "carry on" from "stop". Any other reason reads as a card closed without an answer.
 */
export const ANSWERED_ELSEWHERE_REASON = 'Answered elsewhere';

export const DISMISSED_REASON = 'Dismissed in the dashboard';

/** The heading each kind is grouped under, in the order the tab draws them. */
export const DECISION_GROUPS: readonly { readonly kind: DecisionKind; readonly heading: string }[] = [
  { kind: 'validate', heading: 'To validate' },
  { kind: 'question', heading: 'Questions' },
  { kind: 'info', heading: 'For information' },
];
