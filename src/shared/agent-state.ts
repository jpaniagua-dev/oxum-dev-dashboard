import { CONVERSATION_ID_PATTERN } from './agent-profile.js';
import type { TerminalId, TerminalSession } from './contracts.js';

/**
 * Which agent tabs are waiting for their owner, read off files a Claude Code hook writes.
 *
 * Output timing cannot say it: a session waiting for an answer and one that has finished are both
 * silence (see `activityOf`). The program knows, and Claude Code tells its hooks. A hook kept outside
 * this repository writes one file per conversation into the folder handed to every terminal as
 * `OXUM_AGENT_STATE_DIR`; this module reads those files and says which live tab each one is about.
 *
 * The file is the interface, and the hook is the side that must keep it:
 *
 * ```json
 * {"version": 1, "session": "<conversation id>", "state": "waiting", "reason": "turn-ended",
 *  "since": "2026-12-02T10:15:00.000Z", "cwd": "C:\\some\\folder"}
 * ```
 *
 * Anything else is no information, never an error: a missing folder, a file being written, a stale
 * one left by a session killed before its end hook, a file whose conversation no tab here holds.
 */

export const AGENT_STATE_VERSION = 1;

/** Why an agent waits. `permission` blocks its work; the other two are its turn having ended. */
export type WaitReason = 'turn-ended' | 'permission' | 'idle';

const WAIT_REASONS: readonly WaitReason[] = ['turn-ended', 'permission', 'idle'];

/** One conversation's file, as far as this app reads it. */
export interface AgentStateFile {
  readonly session: string;
  readonly state: 'waiting' | 'working';
  /** Set when `state` is `waiting`; `null` for a working agent, whose reason is always `prompt`. */
  readonly reason: WaitReason | null;
  /** When the state began, ISO. */
  readonly since: string;
}

/** What a tab carries while its agent waits for its owner. */
export interface AgentWaiting {
  readonly reason: WaitReason;
  /** When it started waiting, ISO, as the hook wrote it. */
  readonly since: string;
}

function isWaitReason(value: unknown): value is WaitReason {
  return WAIT_REASONS.some((reason) => reason === value);
}

/**
 * A state file's content, or `null` when it is not one this version reads.
 *
 * Strict on every field the tab shows: a wrong version, a session that is not a conversation id, a
 * state or reason outside the closed lists, an instant that does not parse. `cwd` is not read.
 */
export function readAgentState(raw: unknown): AgentStateFile | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return null;
  }
  const row = raw as Record<string, unknown>;
  const session = row['session'];
  const state = row['state'];
  const reason = row['reason'];
  const since = row['since'];
  if (
    row['version'] !== AGENT_STATE_VERSION ||
    typeof session !== 'string' ||
    !CONVERSATION_ID_PATTERN.test(session) ||
    typeof since !== 'string' ||
    Number.isNaN(Date.parse(since))
  ) {
    return null;
  }
  if (state === 'working' && reason === 'prompt') {
    return { session, state, reason: null, since };
  }
  if (state === 'waiting' && isWaitReason(reason)) {
    return { session, state, reason, since };
  }
  return null;
}

/**
 * The live agent tabs that wait, keyed by tab, from the files read.
 *
 * Matched on the tab's conversation id exactly, which `ConversationTracker` keeps current after a
 * `/resume`. A file no live agent tab holds is ignored, which is also what makes a stale file from
 * a killed session harmless: its tab is gone or has ended.
 */
export function waitingByTab(
  sessions: readonly TerminalSession[],
  files: readonly AgentStateFile[],
): Map<TerminalId, AgentWaiting> {
  const byConversation = new Map(files.map((file) => [file.session.toLowerCase(), file]));
  const out = new Map<TerminalId, AgentWaiting>();
  for (const session of sessions) {
    const conversation = session.agent?.conversation?.id;
    if (!session.running || conversation === undefined) {
      continue;
    }
    const file = byConversation.get(conversation.toLowerCase());
    if (file !== undefined && file.state === 'waiting' && file.reason !== null) {
      out.set(session.id, { reason: file.reason, since: file.since });
    }
  }
  return out;
}

export function sameWaiting(a: AgentWaiting | null, b: AgentWaiting | null): boolean {
  return a === b || (a !== null && b !== null && a.reason === b.reason && a.since === b.since);
}

/** What the agent waits for, in the words the tab dot and the board card share. */
export function describeWaitReason(reason: WaitReason): string {
  return reason === 'permission' ? 'needs a permission' : 'waiting for you';
}
