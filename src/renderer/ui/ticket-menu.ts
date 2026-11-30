import type { JiraIssue } from '@shared/contracts.js';

/*
 * The pure part of a ticket's right-click menu in the Tickets tab: what the entries say and copy.
 *
 * Apart from `jira-board.ts` because that file carries a literal NUL character the editing tools
 * refuse, and apart from `main.ts` so it can be tested without a DOM.
 */

/** One copy entry: its label, the exact text it copies, and the confirmation shown on the strip. */
export interface TicketCopy {
  readonly label: string;
  readonly text: string;
  readonly message: string;
}

/** The entry that hands a ticket to the agent, before its action is attached. */
export interface TicketWorkItem {
  readonly label: string;
  readonly hint: string;
  readonly disabled: boolean;
}

/** `PROJ-123 - Fix the login timeout`, or the key alone when the ticket has no title. */
export function ticketFullName(key: string, summary: string): string {
  const title = summary.trim();
  return title.length === 0 ? key : `${key} - ${title}`;
}

/** The three copy entries of a ticket, in menu order. */
export function ticketCopies(issue: Pick<JiraIssue, 'key' | 'summary'>): readonly TicketCopy[] {
  const title = issue.summary.trim();
  const full = ticketFullName(issue.key, issue.summary);
  return [
    { label: 'Copy the ID', text: issue.key, message: `Copied ${issue.key}` },
    { label: 'Copy the title', text: title, message: `Copied the title of ${issue.key}` },
    { label: 'Copy ID and title', text: full, message: `Copied ${full}` },
  ];
}

/** Which handoff a "Work on this" entry starts: the asking one, or the same one in plan mode. */
export type TicketWorkMode = 'ask' | 'plan';

/**
 * "Work on this..." or "Work on this in plan mode...", greyed on a local ticket.
 *
 * @param planReady Whether the agent profile has plan mode arguments; without them the main process
 *   refuses the plan handoff, so the entry says so before the project is picked.
 */
export function workOnTicketItem(
  issue: Pick<JiraIssue, 'key' | 'source'>,
  mode: TicketWorkMode = 'ask',
  planReady = true,
): TicketWorkItem {
  const label = mode === 'plan' ? 'Work on this in plan mode...' : 'Work on this...';
  // Greyed rather than hidden: the skill it hands over to reads Jira, which has never heard of a
  // local key, and an entry that vanishes on some rows reads as a bug.
  if (issue.source === 'local') {
    return {
      label,
      hint: 'Local tickets cannot be handed to an agent: its skill reads Jira',
      disabled: true,
    };
  }
  if (mode === 'plan' && !planReady) {
    return {
      label,
      hint: 'No plan mode set: Settings, Agent, Advanced, Plan mode arguments',
      disabled: true,
    };
  }
  const how = mode === 'plan' ? ' in plan mode' : '';
  return {
    label,
    hint: `Starts the agent${how} on ${issue.key} in the project you pick`,
    disabled: false,
  };
}

/**
 * "Take charge": hands the ticket to an agent that decides on its own whether to do it or to ask.
 *
 * Greyed on a local ticket, whose skill reads Jira, and on a finished one, which has nothing left to
 * take on. No project is asked for: the agent finds the repository itself.
 */
export function takeChargeItem(issue: Pick<JiraIssue, 'key' | 'source' | 'stage'>): TicketWorkItem {
  const label = 'Take charge';
  if (issue.source === 'local') {
    return {
      label,
      hint: 'Local tickets cannot be handed to an agent: its skill reads Jira',
      disabled: true,
    };
  }
  if (issue.stage === 'done') {
    return {
      label,
      hint: `${issue.key} is done: there is nothing left to take on`,
      disabled: true,
    };
  }
  return {
    label,
    hint: `The agent reads ${issue.key}, does it if it is ready, and asks otherwise`,
    disabled: false,
  };
}
