/**
 * What an agent concluded about a ticket, shown on its row in the Tickets tab.
 *
 * The contract with the agents, the decisions folder's arrangement: every terminal this app opens
 * inherits `OXUM_TICKET_TAGS_DIR`, an agent that has classified a ticket writes one file named after
 * its key, and this app reads the folder. The app never writes a tag: it shows what the agent said,
 * so the reader knows before `Work on this` whether a session can carry the ticket alone.
 *
 *     {"version": 1, "key": "PROJ-12", "agent": "full" | "with-you" | "unclear" | "blocked",
 *      "side": "front" | "backend" | "full-stack" | "unknown", "estimate": 3 | null,
 *      "repo": "web-app", "why": "<one line>", "at": "<ISO>"}
 */

/** Whether an agent can deliver the ticket alone, up to the owner's visual check before the pull request. */
export type TicketAgentVerdict = 'full' | 'with-you' | 'unclear' | 'blocked';

export type TicketSide = 'front' | 'backend' | 'full-stack' | 'unknown';

export interface TicketTag {
  readonly key: string;
  readonly agent: TicketAgentVerdict;
  readonly side: TicketSide;
  readonly estimate: number | null;
  readonly repo: string;
  /** One line the agent wrote for the reader: what makes it doable, or what is the owner's. */
  readonly why: string;
  readonly at: string;
}

export interface TicketTagsState {
  /** By ticket key. */
  readonly tags: Readonly<Record<string, TicketTag>>;
}

const VERDICTS: readonly TicketAgentVerdict[] = ['full', 'with-you', 'unclear', 'blocked'];
const SIDES: readonly TicketSide[] = ['front', 'backend', 'full-stack', 'unknown'];

/** A ticket key as a file name: the key lands in a path, so nothing else names a file here. */
export const TICKET_TAG_FILE = /^([A-Z][A-Z0-9]+-\d+)\.json$/;

/** Lines the tooltip shows of `why`; the agent writes one, a hand-edited file may hold more. */
const WHY_MAX = 300;

/**
 * One file read defensively, or `null`.
 *
 * `fileKey` is the key the file name carries, and the record must name the same one: a file copied
 * under another name would otherwise put one ticket's verdict on another ticket's row.
 */
export function readTicketTag(raw: unknown, fileKey: string): TicketTag | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return null;
  }
  const entry = raw as Record<string, unknown>;
  const key = typeof entry['key'] === 'string' ? entry['key'].trim().toUpperCase() : '';
  const agent = VERDICTS.find((value) => value === entry['agent']);
  const side = SIDES.find((value) => value === entry['side']);
  if (entry['version'] !== 1 || key !== fileKey || agent === undefined || side === undefined) {
    return null;
  }
  const estimate = entry['estimate'];
  return {
    key,
    agent,
    side,
    estimate: typeof estimate === 'number' && Number.isInteger(estimate) && estimate >= 0 ? estimate : null,
    repo: typeof entry['repo'] === 'string' ? entry['repo'].trim() : '',
    why: typeof entry['why'] === 'string' ? entry['why'].replace(/\s+/g, ' ').trim().slice(0, WHY_MAX) : '',
    at: typeof entry['at'] === 'string' ? entry['at'] : '',
  };
}

/** The pill's words for the verdict. */
export function verdictLabel(agent: TicketAgentVerdict): string {
  switch (agent) {
    case 'full':
      return 'Agent 100%';
    case 'with-you':
      return 'Needs you';
    case 'unclear':
      return 'Unclear';
    case 'blocked':
      return 'Blocked';
  }
}

/** The pill's words for the side, or an empty string when the agent could not tell. */
export function sideLabel(side: TicketSide): string {
  switch (side) {
    case 'front':
      return 'Front';
    case 'backend':
      return 'Back';
    case 'full-stack':
      return 'Full stack';
    case 'unknown':
      return '';
  }
}

/** The tooltip: the agent's sentence, then the facts behind the pills. */
export function describeTag(tag: TicketTag): string {
  const facts = [
    tag.repo.length > 0 ? tag.repo : null,
    tag.estimate === null ? null : `estimate ${String(tag.estimate)}`,
    tag.at.length > 0 ? `tagged ${tag.at.slice(0, 10)}` : null,
  ].filter((fact): fact is string => fact !== null);
  return [tag.why, facts.join(' · ')].filter((line) => line.length > 0).join('\n');
}
