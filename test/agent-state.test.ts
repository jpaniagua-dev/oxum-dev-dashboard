import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it } from 'vitest';
import {
  describeWaitReason,
  readAgentState,
  waitingByTab,
  type AgentStateFile,
  type AgentWaiting,
} from '../src/shared/agent-state.js';
import { AgentStateWatcher } from '../src/main/terminal/agent-state-watcher.js';
import type { SessionAgent, TerminalId, TerminalSession } from '../src/shared/contracts.js';

const A = '0d4f1c3e-8a2b-4c6d-9e1f-2a3b4c5d6e7f';
const B = '1e5a2d4f-9b3c-4d7e-8f2a-3b4c5d6e7f80';
const C = '2f6b3e5a-0c4d-4e8f-9a3b-4c5d6e7f8091';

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

describe('describeWaitReason', () => {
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
