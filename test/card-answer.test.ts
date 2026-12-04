import { describe, expect, it } from 'vitest';
import { answeringTab, answerKeystrokes, answerMessage, releaseAnswers } from '../src/shared/card-answer.js';
import type { SessionAgent, TerminalSession } from '../src/shared/contracts.js';
import { parseDecisionCard, type DecisionCard } from '../src/shared/decisions.js';

const CONVERSATION = '0d4f1c3e-8a2b-4c6d-9e1f-2a3b4c5d6e7f';
const OTHER = '1e5a2d4f-9b3c-4d7e-8f2a-3b4c5d6e7f80';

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
    profileId: 'git-bash',
    cwd: 'C:/work',
    note: null,
    running: true,
    exitCode: null,
    stoppedOnPurpose: false,
    waiting: null,
    closable: true,
    renamed: false,
    agent: null,
    ...patch,
  };
}

function answered(answer: Record<string, unknown> | null, overrides: Record<string, unknown> = {}): DecisionCard {
  const card = parseDecisionCard(
    {
      version: 1,
      id: 'card-open-0001',
      kind: 'validate',
      title: 'PROJ-123: ready for review',
      state: answer === null ? 'open' : 'answered',
      answer,
      source: { session: CONVERSATION },
      ...overrides,
    },
    'card-open-0001',
  );
  if (card === null) throw new Error('fixture did not parse');
  return card;
}

describe('answeringTab', () => {
  it('finds the live agent tab on exactly that conversation', () => {
    const sessions = [
      session('shell-1'),
      session('agent-other', { agent: agent(OTHER) }),
      session('agent-1', { agent: agent(CONVERSATION) }),
    ];
    expect(answeringTab(sessions, CONVERSATION)).toBe('agent-1');
  });

  it('never picks a shell, an ended tab, a near match or a card with no conversation', () => {
    expect(answeringTab([session('shell-1')], CONVERSATION)).toBeNull();
    expect(answeringTab([session('agent-1', { agent: agent(CONVERSATION), running: false })], CONVERSATION)).toBeNull();
    expect(answeringTab([session('agent-1', { agent: agent(CONVERSATION) })], CONVERSATION.slice(0, 8))).toBeNull();
    expect(answeringTab([session('agent-1', { agent: agent(null) })], CONVERSATION)).toBeNull();
    expect(answeringTab([session('agent-1', { agent: agent(CONVERSATION) })], null)).toBeNull();
  });

  it('picks nothing when two tabs hold the conversation', () => {
    const sessions = [
      session('agent-1', { agent: agent(CONVERSATION) }),
      session('agent-2', { agent: agent(CONVERSATION) }),
    ];
    expect(answeringTab(sessions, CONVERSATION)).toBeNull();
  });
});

describe('answerMessage', () => {
  it('keeps the answer as typed, then names the card on one line', () => {
    expect(answerMessage('PROJ-123: ready\nfor review', 'OK, open the PR')).toBe(
      'OK, open the PR\n\n(My answer on the card "PROJ-123: ready for review". Reply in the language I use with you.)',
    );
    expect(answerMessage('Pick one', 'Both\r\nbut the requester first')).toBe(
      'Both\nbut the requester first\n\n(My answer on the card "Pick one". Reply in the language I use with you.)',
    );
  });

  it('starts with the words as typed, so the agent replies in their language', () => {
    expect(answerMessage('PROJ-123: ready', '  Oui, ouvre la PR ').startsWith('Oui, ouvre la PR\n')).toBe(true);
  });

  it('drops control characters, so nothing can close the paste early', () => {
    expect(answerMessage('Title\u001b[201~', 'yes\u001b[201~\rrm -rf\u0007')).toBe(
      'yes[201~\nrm -rf\n\n(My answer on the card "Title[201~". Reply in the language I use with you.)',
    );
  });
});

describe('answerKeystrokes', () => {
  it('pastes the message in one block, then presses Enter', () => {
    const card = answered({ text: 'OK\nthen open the PR', at: '2026-12-02T10:00:00.000Z', via: 'dashboard' });
    expect(answerKeystrokes(card)).toBe(
      '\u001b[200~OK\nthen open the PR\n\n(My answer on the card "PROJ-123: ready for review". Reply in the language I use with you.)\u001b[201~\r',
    );
  });

  it('types nothing for an answer the agent side wrote, or a card that is not answered', () => {
    expect(answerKeystrokes(answered({ text: 'OK', at: '', via: 'cli' }))).toBeNull();
    expect(answerKeystrokes(answered(null))).toBeNull();
    expect(answerKeystrokes(answered({ text: '   ', at: '', via: 'dashboard' }))).toBeNull();
  });
});

describe('releaseAnswers', () => {
  const since = '2026-12-02T10:15:00.000Z';

  it('holds the answers of a tab stopped on a permission prompt, where Enter would approve it', () => {
    const held = new Map([['agent-1', ['first', 'second']]]);
    const sessions = [session('agent-1', { agent: agent(CONVERSATION), waiting: { reason: 'permission', since } })];
    const released = releaseAnswers(held, sessions);
    expect(released.type).toEqual([]);
    expect([...released.keep]).toEqual([['agent-1', ['first', 'second']]]);
  });

  it('types them in order once the hook says anything else, or nothing', () => {
    const held = new Map([
      ['agent-1', ['first', 'second']],
      ['agent-2', ['third']],
    ]);
    const sessions = [
      session('agent-1', { agent: agent(CONVERSATION), waiting: { reason: 'turn-ended', since } }),
      session('agent-2', { agent: agent(OTHER) }),
    ];
    const released = releaseAnswers(held, sessions);
    expect(released.type).toEqual([
      { terminalId: 'agent-1', keys: 'first' },
      { terminalId: 'agent-1', keys: 'second' },
      { terminalId: 'agent-2', keys: 'third' },
    ]);
    expect(released.keep.size).toBe(0);
  });

  it('drops what was held for a tab that ended or closed', () => {
    const held = new Map([
      ['ended', ['first']],
      ['closed', ['second']],
    ]);
    const released = releaseAnswers(held, [session('ended', { agent: agent(CONVERSATION), running: false })]);
    expect(released.type).toEqual([]);
    expect(released.keep.size).toBe(0);
  });
});
