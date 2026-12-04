import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ANSWERED_ELSEWHERE_REASON,
  answerCard,
  awaitsAnswer,
  DISMISSED_REASON,
  cardsForDoneTickets,
  closeCard,
  countAwaiting,
  describeWaited,
  linkLabel,
  orderCards,
  parseDecisionCard,
  titleWithCount,
  titleWithoutTicket,
  type DecisionCard,
} from '../src/shared/decisions.js';
import { DecisionService } from '../src/main/decisions/decision-service.js';
import { tabTitleOf } from '../src/main/automation/automation-runner.js';

function raw(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: 1,
    id: '20260101-090000-proj-123-ab12',
    kind: 'question',
    ticket: 'PROJ-123',
    title: 'PROJ-123: which field does the filter use?',
    body: 'The screen has both columns.',
    question: 'Requester, validator, or both?',
    options: ['Requester', 'Both', '  '],
    next: 'I build the chosen filter.',
    url: null,
    createdAt: '2026-01-01T09:00:00+01:00',
    updatedAt: '2026-01-01T09:00:00+01:00',
    state: 'open',
    answer: null,
    closedReason: null,
    source: { session: 'conversation-1', pid: 4242, skill: 'ticket-intake', cwd: 'C:/work' },
    ...overrides,
  };
}

function card(overrides: Record<string, unknown> = {}): DecisionCard {
  const parsed = parseDecisionCard(raw(overrides), String(overrides['id'] ?? raw()['id']));
  if (parsed === null) {
    throw new Error('fixture did not parse');
  }
  return parsed;
}

describe('parseDecisionCard', () => {
  it('reads a card as an agent writes it, dropping blank options', () => {
    const parsed = card();
    expect(parsed.kind).toBe('question');
    expect(parsed.options).toEqual(['Requester', 'Both']);
    expect(parsed.source).toEqual({
      session: 'conversation-1',
      pid: 4242,
      skill: 'ticket-intake',
      cwd: 'C:/work',
      pull: null,
    });
  });

  it('reads the pull request a review card is about, and nothing that is not exactly one', () => {
    const pull = { slug: 'octo/demo', number: 7, headSha: 'ABCDEF1' };
    const read = (value: unknown): unknown =>
      card({ source: { session: null, skill: 'pull-review', pull: value } }).source.pull;
    expect(read(pull)).toEqual({ slug: 'octo/demo', number: 7, headSha: 'abcdef1' });
    expect(read({ ...pull, slug: '../escape' })).toBeNull();
    expect(read({ ...pull, number: 0 })).toBeNull();
    expect(read({ ...pull, number: 1.5 })).toBeNull();
    expect(read({ ...pull, headSha: 'not-a-sha' })).toBeNull();
    expect(read(undefined)).toBeNull();
  });

  it('refuses a card of another version, kind or state rather than guessing', () => {
    const id = String(raw()['id']);
    expect(parseDecisionCard(raw({ version: 2 }), id)).toBeNull();
    expect(parseDecisionCard(raw({ kind: 'poll' }), id)).toBeNull();
    expect(parseDecisionCard(raw({ state: 'pending' }), id)).toBeNull();
    expect(parseDecisionCard(raw({ title: '  ' }), id)).toBeNull();
    expect(parseDecisionCard('not an object', id)).toBeNull();
  });

  it('refuses a card whose id is not its file name, or not a safe file name at all', () => {
    expect(parseDecisionCard(raw(), 'another-file-name')).toBeNull();
    expect(parseDecisionCard(raw({ id: '../../escape' }), '../../escape')).toBeNull();
  });

  it('keeps a card missing its optional fields', () => {
    const minimal = parseDecisionCard(
      { version: 1, id: 'minimal-card-1', kind: 'info', title: 'Blocked', state: 'open' },
      'minimal-card-1',
    );
    expect(minimal?.body).toBe('');
    expect(minimal?.options).toEqual([]);
    expect(minimal?.source.session).toBeNull();
  });
});

describe('the badge', () => {
  it('counts open cards waiting for an answer, never an information card', () => {
    const cards = [
      card({ id: 'card-question-1' }),
      card({ id: 'card-validate-1', kind: 'validate' }),
      card({ id: 'card-info-0001', kind: 'info' }),
      card({ id: 'card-answered-1', state: 'answered' }),
    ];
    expect(cards.map(awaitsAnswer)).toEqual([true, true, false, false]);
    expect(countAwaiting(cards)).toBe(2);
  });

  it('puts the count in front of the window title only when there is one', () => {
    expect(titleWithCount('Dashboard 1.0.0', 3)).toBe('(3) Dashboard 1.0.0');
    expect(titleWithCount('Dashboard 1.0.0', 0)).toBe('Dashboard 1.0.0');
  });
});

describe('answering and closing', () => {
  it('answers an open question and stamps who answered', () => {
    const answered = answerCard(card(), '  Both  ', '2026-01-01T10:00:00.000Z');
    expect(answered?.state).toBe('answered');
    expect(answered?.answer).toEqual({ text: 'Both', at: '2026-01-01T10:00:00.000Z', via: 'dashboard' });
  });

  it('refuses to answer a settled card, an information card or with nothing', () => {
    expect(answerCard(card({ state: 'closed' }), 'Both', 'now')).toBeNull();
    expect(answerCard(card({ kind: 'info' }), 'Both', 'now')).toBeNull();
    expect(answerCard(card(), '   ', 'now')).toBeNull();
  });

  it('closes only an open card', () => {
    expect(closeCard(card(), 'Seen', 'now')?.closedReason).toBe('Seen');
    expect(closeCard(card({ state: 'answered' }), 'Seen', 'now')).toBeNull();
  });

  it('closes the cards of tickets reported done, and only on an explicit done', () => {
    const cards = [
      card({ id: 'card-done-0001', ticket: 'PROJ-1' }),
      card({ id: 'card-open-0002', ticket: 'PROJ-2' }),
      card({ id: 'card-gone-0003', ticket: 'PROJ-3' }),
    ];
    const issues = [
      { key: 'PROJ-1', stage: 'done' },
      { key: 'PROJ-2', stage: 'in-progress' },
    ];
    expect(cardsForDoneTickets(cards, issues).map((entry) => entry.id)).toEqual(['card-done-0001']);
  });
});

describe('ordering and ages', () => {
  it('puts the card that has waited longest first', () => {
    const later = card({ id: 'card-later-01', createdAt: '2026-01-02T09:00:00Z' });
    const earlier = card({ id: 'card-earlier-1', createdAt: '2026-01-01T09:00:00Z' });
    expect(orderCards([later, earlier]).map((entry) => entry.id)).toEqual(['card-earlier-1', 'card-later-01']);
  });

  it('says how long a card has waited in the coarsest true unit', () => {
    const now = new Date('2026-01-03T12:00:00Z');
    expect(describeWaited('2026-01-03T11:59:40Z', now)).toBe('just now');
    expect(describeWaited('2026-01-03T11:48:00Z', now)).toBe('12 min ago');
    expect(describeWaited('2026-01-03T09:00:00Z', now)).toBe('3 h ago');
    expect(describeWaited('2026-01-02T09:00:00Z', now)).toBe('yesterday');
    expect(describeWaited('2025-12-30T12:00:00Z', now)).toBe('4 days ago');
    expect(describeWaited('not a date', now)).toBe('');
  });
});

describe('what a card shows', () => {
  it('drops the ticket key a title starts with, since the card shows it beside', () => {
    expect(titleWithoutTicket('PROJ-123: ready to check', 'PROJ-123')).toBe('ready to check');
    expect(titleWithoutTicket('PROJ-123 : ready to check', 'PROJ-123')).toBe('ready to check');
    expect(titleWithoutTicket('proj-123 · ready', 'PROJ-123')).toBe('ready');
    expect(titleWithoutTicket('PROJ-123 ready to check', 'PROJ-123')).toBe('ready to check');
  });

  it('keeps a title that only mentions the key, or that would be left empty', () => {
    expect(titleWithoutTicket('Blocked by PROJ-123', 'PROJ-123')).toBe('Blocked by PROJ-123');
    expect(titleWithoutTicket('PROJ-1234: another ticket', 'PROJ-123')).toBe('PROJ-1234: another ticket');
    expect(titleWithoutTicket('PROJ-123', 'PROJ-123')).toBe('PROJ-123');
    expect(titleWithoutTicket('PROJ-123: ready', null)).toBe('PROJ-123: ready');
  });

  it('labels a link without its scheme', () => {
    expect(linkLabel('https://github.com/example-org/web-app/pull/88')).toBe('github.com/example-org/web-app/pull/88');
    expect(linkLabel('http://localhost:1823/')).toBe('localhost:1823');
    expect(linkLabel('https://www.example.com/a')).toBe('example.com/a');
  });
});

describe('tabTitleOf', () => {
  const base = {
    ruleId: 'r1',
    ruleName: 'Take charge',
    action: { kind: 'skill' as const, text: '{{key}}', projectId: null, skill: 'intake' },
    text: 'PROJ-7',
  };

  it('names an event tab after its target, so ten tickets are ten distinct tabs', () => {
    const firing = { ...base, target: { id: 'issue:PROJ-7', label: 'PROJ-7: Add a column', fields: {}, projectId: null } };
    expect(tabTitleOf(firing)).toBe('PROJ-7: Add a column');
  });

  it('keeps the rule name for a schedule, whose target label is the rule name', () => {
    const firing = { ...base, target: { id: 'schedule:r1', label: 'Take charge', fields: {}, projectId: null } };
    expect(tabTitleOf(firing)).toBe('Take charge');
  });
});

describe('DecisionService', () => {
  let folder: string;
  let pushes: number;
  let service: DecisionService;

  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), 'decisions-'));
    pushes = 0;
    service = new DecisionService(folder, () => {
      pushes += 1;
    });
  });

  afterEach(async () => {
    service.stop();
    await rm(folder, { recursive: true, force: true });
  });

  async function put(overrides: Record<string, unknown> = {}): Promise<string> {
    const data = raw(overrides);
    const id = String(data['id']);
    await writeFile(join(folder, `${id}.json`), JSON.stringify(data), 'utf8');
    return id;
  }

  it('creates a card in the shape agents write, and never over a file holding that id', async () => {
    const made = card({ id: 'pull-review-octo-demo-7-abcdef1-x1', ticket: null, state: 'open' });
    expect((await service.create(made)).ok).toBe(true);
    const written = JSON.parse(await readFile(join(folder, `${made.id}.json`), 'utf8')) as Record<string, unknown>;
    expect(written['version']).toBe(1);
    expect(service.state().cards.map((entry) => entry.id)).toEqual([made.id]);

    expect((await service.create({ ...made, title: 'Another' })).ok).toBe(false);
    expect(parseDecisionCard(JSON.parse(await readFile(join(folder, `${made.id}.json`), 'utf8')), made.id)?.title).toBe(
      made.title,
    );
    expect((await service.create({ ...made, id: '../escape' })).ok).toBe(false);
  });

  it('closes an open card with its reason, and leaves a settled one as it is', async () => {
    const id = await put({ id: 'card-open-0001' });
    expect((await service.close(id, 'The pull request is no longer open', new Date('2026-12-02T10:00:00Z'))).ok).toBe(true);
    const closed = parseDecisionCard(JSON.parse(await readFile(join(folder, `${id}.json`), 'utf8')), id);
    expect(closed).toMatchObject({ state: 'closed', closedReason: 'The pull request is no longer open' });
    expect((await service.close(id, 'again', new Date())).ok).toBe(false);
  });

  it('lists the open cards only, and names the files it could not read', async () => {
    await put({ id: 'card-open-0001' });
    await put({ id: 'card-closed-001', state: 'closed' });
    await writeFile(join(folder, 'broken.json'), '{ not json', 'utf8');
    await writeFile(join(folder, '.card-open-0001.json.123.tmp'), '{}', 'utf8');
    const state = await service.refresh();
    expect(state.cards.map((entry) => entry.id)).toEqual(['card-open-0001']);
    expect(state.unreadable).toEqual(['broken.json']);
  });

  it('pushes only when what the tab shows has changed', async () => {
    await put({ id: 'card-open-0001' });
    await service.refresh();
    await service.refresh();
    expect(pushes).toBe(1);
  });

  it('writes the answer into the file the agent is watching, in the shape it reads', async () => {
    const id = await put({ id: 'card-open-0001' });
    await service.refresh();
    const result = await service.answer(id, 'Both', new Date('2026-01-01T10:00:00Z'));
    expect(result.ok).toBe(true);
    const written = JSON.parse(await readFile(join(folder, `${id}.json`), 'utf8')) as Record<string, unknown>;
    expect(written['version']).toBe(1);
    expect(written['state']).toBe('answered');
    expect(written['answer']).toEqual({ text: 'Both', at: '2026-01-01T10:00:00.000Z', via: 'dashboard' });
    expect(service.state().cards).toEqual([]);
  });

  it('hands the card as written to whoever types the answer, and only for an answer', async () => {
    const answeredHere: DecisionCard[] = [];
    const typing = new DecisionService(folder, () => undefined, (written) => answeredHere.push(written));
    const id = await put({ id: 'card-open-0001' });
    await put({ id: 'card-open-0002' });
    await put({ id: 'card-closed-001', state: 'closed' });
    await typing.answer(id, ' Both ', new Date('2026-01-01T10:00:00Z'));
    await typing.dismiss('card-open-0002', new Date());
    await typing.answer('card-closed-001', 'Both', new Date());
    expect(answeredHere.map((entry) => [entry.id, entry.answer])).toEqual([
      [id, { text: 'Both', at: '2026-01-01T10:00:00.000Z', via: 'dashboard' }],
    ]);
  });

  it('tells a stop from a hide by the reason it writes, and types neither into the agent', async () => {
    const answeredHere: DecisionCard[] = [];
    const typing = new DecisionService(folder, () => undefined, (written) => answeredHere.push(written));
    await put({ id: 'card-open-0001' });
    await put({ id: 'card-open-0002' });
    expect((await typing.dismiss('card-open-0001', new Date(), 'stop')).message).toMatch(/^Dismissed/);
    expect((await typing.dismiss('card-open-0002', new Date(), 'hide')).message).toMatch(/^Hidden/);
    const reasonOf = async (id: string): Promise<unknown> =>
      (JSON.parse(await readFile(join(folder, `${id}.json`), 'utf8')) as Record<string, unknown>)['closedReason'];
    expect(await reasonOf('card-open-0001')).toBe(DISMISSED_REASON);
    expect(await reasonOf('card-open-0002')).toBe(ANSWERED_ELSEWHERE_REASON);
    expect(answeredHere).toEqual([]);
  });

  it('refuses to answer a card the agent closed meanwhile, and leaves it as the agent wrote it', async () => {
    const id = await put({ id: 'card-open-0001', state: 'closed', closedReason: 'Ticket reassigned' });
    const result = await service.answer(id, 'Both', new Date());
    expect(result.ok).toBe(false);
    const written = JSON.parse(await readFile(join(folder, `${id}.json`), 'utf8')) as Record<string, unknown>;
    expect(written['closedReason']).toBe('Ticket reassigned');
  });

  it('refuses an id that is not a safe file name before touching the disk', async () => {
    expect((await service.answer('../outside', 'x', new Date())).ok).toBe(false);
    expect((await service.dismiss('..\\outside', new Date())).ok).toBe(false);
  });

  it('closes the cards of a ticket Jira reports done', async () => {
    await put({ id: 'card-open-0001', ticket: 'PROJ-1' });
    await service.refresh();
    await service.closeDoneTickets([{ key: 'PROJ-1', stage: 'done' }], new Date());
    expect(service.state().cards).toEqual([]);
  });
});
