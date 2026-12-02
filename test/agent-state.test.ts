import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it } from 'vitest';
import {
  describeWaitAge,
  describeWaitReason,
  readAgentState,
  waitingByTab,
  waitingRows,
  type AgentStateFile,
  type AgentWaiting,
} from '../src/shared/agent-state.js';
import { AgentStateWatcher } from '../src/main/terminal/agent-state-watcher.js';
import { RULE_ACTION_PREFIX } from '../src/shared/rule-sessions.js';
import type { SessionAgent, TerminalId, TerminalSession } from '../src/shared/contracts.js';

const A = '0d4f1c3e-8a2b-4c6d-9e1f-2a3b4c5d6e7f';
const B = '1e5a2d4f-9b3c-4d7e-8f2a-3b4c5d6e7f80';
const C = '2f6b3e5a-0c4d-4e8f-9a3b-4c5d6e7f8091';
const NOW = new Date('2026-12-02T12:00:00.000Z');

function agent(conversation: string | null): SessionAgent {
  return {
    label: 'Claude Code',
    model: '',
    instructionFile: 'CLAUDE.md',
    startedAt: '2026-12-01T08:00:00.000Z',
    ...(conversation === null ? {} : { conversation: { id: conversation, plan: false } }),
  };
}

function session(id: string, patch: Partial<TerminalSession> = {}): TerminalSession {
  return {
    id,
    title: id,
    kind: 'shell',
    projectId: null,
    actionId: null,
    role: null,
    profileId: null,
    cwd: 'C:/work',
    note: null,
    running: true,
    exitCode: null,
    stoppedOnPurpose: false,
    closable: true,
    renamed: false,
    agent: null,
    waiting: null,
    ...patch,
  };
}

function file(session: string, over: Partial<Record<string, unknown>> = {}): Record<string, unknown> {
  return {
    version: 1,
    session,
    state: 'waiting',
    reason: 'turn-ended',
    since: '2026-12-02T10:15:00.000Z',
    cwd: 'C:\\work',
    ...over,
  };
}

function waits(reason: AgentWaiting['reason'], since: string): AgentWaiting {
  return { reason, since };
}

describe('readAgentState', () => {
  it('reads the file the hook writes, waiting or working', () => {
    expect(readAgentState(file(A))).toEqual({
      session: A,
      state: 'waiting',
      reason: 'turn-ended',
      since: '2026-12-02T10:15:00.000Z',
    });
    expect(readAgentState(file(A, { reason: 'permission' }))?.reason).toBe('permission');
    expect(readAgentState(file(A, { reason: 'idle' }))?.reason).toBe('idle');
    expect(readAgentState(file(A, { state: 'working', reason: 'prompt' }))).toEqual({
      session: A,
      state: 'working',
      reason: null,
      since: '2026-12-02T10:15:00.000Z',
    });
  });

  it('ignores what is not this version of the file, field by field', () => {
    expect(readAgentState(null)).toBeNull();
    expect(readAgentState([])).toBeNull();
    expect(readAgentState('waiting')).toBeNull();
    expect(readAgentState(file(A, { version: 2 }))).toBeNull();
    expect(readAgentState(file('not-a-conversation'))).toBeNull();
    expect(readAgentState(file(A, { state: 'asleep' }))).toBeNull();
    expect(readAgentState(file(A, { reason: 'prompt' }))).toBeNull();
    expect(readAgentState(file(A, { state: 'working', reason: 'permission' }))).toBeNull();
    expect(readAgentState(file(A, { since: 'yesterday' }))).toBeNull();
    expect(readAgentState(file(A, { since: undefined }))).toBeNull();
  });
});

describe('waitingByTab', () => {
  const read = (raw: Record<string, unknown>): AgentStateFile => {
    const parsed = readAgentState(raw);
    if (parsed === null) throw new Error('fixture did not parse');
    return parsed;
  };

  it('maps each waiting file to the live agent tab on its conversation, and nothing else', () => {
    const sessions = [
      session('shell'),
      session('agent-a', { agent: agent(A) }),
      session('agent-b', { agent: agent(B) }),
      session('ended', { agent: agent(C), running: false }),
    ];
    const files = [
      read(file(A, { reason: 'permission' })),
      read(file(B, { state: 'working', reason: 'prompt' })),
      read(file(C)),
      read(file('3a7c4f6b-1d5e-4f90-8b4c-5d6e7f8091a2')),
    ];
    expect([...waitingByTab(sessions, files)]).toEqual([
      ['agent-a', waits('permission', '2026-12-02T10:15:00.000Z')],
    ]);
  });

  it('says nothing when there is no file at all', () => {
    expect(waitingByTab([session('agent-a', { agent: agent(A) })], []).size).toBe(0);
  });
});

describe('waitingRows', () => {
  it('lists permission requests first, then the longest waiting, and rule tabs apart', () => {
    const sessions = [
      session('recent', { agent: agent(A), waiting: waits('turn-ended', '2026-12-02T11:50:00.000Z') }),
      session('old', { agent: agent(B), waiting: waits('idle', '2026-11-28T09:00:00+01:00') }),
      session('blocked', { agent: agent(C), waiting: waits('permission', '2026-12-02T11:58:00.000Z') }),
      session('rule', {
        agent: agent('4b8d5a7c-2e6f-4a01-9c5d-6e7f8091a2b3'),
        actionId: `${RULE_ACTION_PREFIX}take-charge`,
        waiting: waits('turn-ended', '2026-12-01T08:00:00.000Z'),
      }),
      session('busy', { agent: agent('5c9e6b8d-3f7a-4b12-8d6e-7f8091a2b3c4') }),
      session('gone', { running: false, waiting: waits('turn-ended', '2026-11-01T08:00:00.000Z') }),
    ];
    const rows = waitingRows(sessions);
    expect(rows.mine.map((row) => row.terminalId)).toEqual(['blocked', 'old', 'recent']);
    expect(rows.rules.map((row) => row.terminalId)).toEqual(['rule']);
  });

  it('leaves a tab to its open card, unless it asks for a permission', () => {
    const sessions = [
      session('carded', { agent: agent(A), waiting: waits('turn-ended', '2026-12-02T10:00:00.000Z') }),
      session('carded-blocked', { agent: agent(B), waiting: waits('permission', '2026-12-02T10:00:00.000Z') }),
    ];
    expect(waitingRows(sessions, new Set([A, B])).mine.map((row) => row.terminalId)).toEqual(['carded-blocked']);
  });
});

describe('describeWaitAge', () => {
  it('says the age in the coarsest unit still true', () => {
    expect(describeWaitAge('2026-12-02T11:59:30.000Z', NOW)).toBe('waiting <1 min');
    expect(describeWaitAge('2026-12-02T11:48:00.000Z', NOW)).toBe('waiting 12 min');
    expect(describeWaitAge('2026-12-02T09:00:00.000Z', NOW)).toBe('waiting 3 h');
    expect(describeWaitAge('2026-11-28T11:00:00.000Z', NOW)).toBe('waiting 4 d');
    expect(describeWaitAge('2026-12-02T12:05:00.000Z', NOW)).toBe('waiting <1 min');
    expect(describeWaitAge('not a date', NOW)).toBe('waiting');
  });

  it('words a permission as more pressing than a turn that ended', () => {
    expect(describeWaitReason('permission')).toBe('needs a permission');
    expect(describeWaitReason('turn-ended')).toBe('waiting for you');
    expect(describeWaitReason('idle')).toBe('waiting for you');
  });
});

describe('AgentStateWatcher', () => {
  const roots: string[] = [];
  afterEach(async () => {
    await Promise.all(roots.splice(0).map(async (root) => rm(root, { recursive: true, force: true })));
  });

  async function folder(): Promise<string> {
    const root = await mkdtemp(join(tmpdir(), 'oxum-agent-state-'));
    roots.push(root);
    return root;
  }

  it('publishes the waiting tabs, skips broken files, and clears a tab whose file goes', async () => {
    const root = await folder();
    await writeFile(join(root, `${A}.json`), JSON.stringify(file(A)), 'utf8');
    await writeFile(join(root, `${B}.json`), '{"version": 1, "session": ', 'utf8');
    const published: Map<TerminalId, AgentWaiting>[] = [];
    const watcher = new AgentStateWatcher(root, {
      sessions: () => [
        session('agent-a', { agent: agent(A) }),
        session('agent-b', { agent: agent(B) }),
        session('agent-c', { agent: agent(C) }),
      ],
      setWaiting: (waiting) => published.push(new Map(waiting)),
    });

    await watcher.tick();
    await writeFile(join(root, `${A}.json`), JSON.stringify(file(A, { state: 'working', reason: 'prompt' })), 'utf8');
    await watcher.tick();

    expect(published.map((map) => [...map.keys()])).toEqual([['agent-a'], []]);
  });

  it('treats a missing folder as no information', async () => {
    const published: number[] = [];
    const watcher = new AgentStateWatcher(join(await folder(), 'absent'), {
      sessions: () => [session('agent-a', { agent: agent(A) })],
      setWaiting: (waiting) => published.push(waiting.size),
    });
    await watcher.tick();
    expect(published).toEqual([0]);
  });
});
