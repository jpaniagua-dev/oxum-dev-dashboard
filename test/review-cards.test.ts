import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PullReview, RepoPulls } from '../src/shared/contracts.js';
import {
  answerCard as writeAnswer,
  DECISION_ID_PATTERN,
  isPullReviewCard,
  parseDecisionCard,
  serializeCard,
  type DecisionCard,
} from '../src/shared/decisions.js';
import { answerKeystrokes, answeringTab } from '../src/shared/card-answer.js';
import {
  APPROVE,
  LOOK_MYSELF,
  POST_NOTHING,
  POST_REMARKS,
  cardId,
  cardsForClosedPulls,
  followUpCard,
  openCardsOf,
  reviewCard,
  type ReviewCardInput,
} from '../src/main/review/review-cards.js';
import { HEAD, harness } from './review-harness.js';

/*
 * One card in the Decisions tab after every review, and what an answer on it does.
 *
 * The properties pinned by name: only the two closed questions ask anything; an answer acts only
 * while the head is the one reviewed; and a card of the review can never be typed into a terminal.
 */

vi.mock('electron', () => ({ app: { getPath: () => process.env['OXUM_TEST_USER_DATA'] ?? '' } }));

const NOW = new Date('2026-12-02T10:00:00.000Z');

function review(over: Partial<PullReview> = {}): PullReview {
  return {
    slug: 'octo/demo',
    number: 7,
    title: 'Add a list',
    branch: 'PROJ-1-list',
    authorLogin: 'octo-author',
    headSha: HEAD,
    verdict: 'approve',
    summary: 'Adds a list.',
    findings: [],
    questions: [],
    changedFiles: 3,
    oversized: false,
    postable: true,
    bot: [],
    reviewedAt: NOW.toISOString(),
    posted: null,
    error: null,
    ...over,
  };
}

const remark = {
  id: 'F-1111',
  path: 'src/list.ts',
  line: 12,
  startLine: null,
  blocking: false,
  body: 'Name it after what it holds.',
  inline: true,
  suggestion: null,
};

function card(over: Partial<ReviewCardInput> = {}): DecisionCard {
  return reviewCard({
    review: review(),
    post: { kind: 'refused', reason: 'Approving is a click or an answer on its Decisions card, never a run' },
    draft: false,
    writesBlocked: null,
    url: 'https://github.com/octo/demo/pull/7',
    now: NOW,
    nonce: 'ab12',
    ...over,
  });
}

describe('the card a review leaves', () => {
  it('proposes the approval when there is nothing to remark, with exactly two answers', () => {
    const found = card();
    expect(found).toMatchObject({ kind: 'question', title: 'demo#7 by octo-author: nothing to remark' });
    expect(found.options).toEqual([APPROVE, LOOK_MYSELF]);
  });

  it('asks before posting remarks that block nothing', () => {
    const found = card({ review: review({ verdict: 'comment', findings: [remark], questions: ['Is the cap intended?'] }) });
    expect(found.kind).toBe('question');
    expect(found.options).toEqual([POST_REMARKS, POST_NOTHING]);
    expect(found.body).toContain('src/list.ts:12: Name it after what it holds. (on the line)');
    expect(found.body).toContain('Is the cap intended?');
  });

  it('says a blocking review was posted, how many points block, and links the review', () => {
    const found = card({
      review: review({ verdict: 'request-changes', findings: [{ ...remark, blocking: true }, remark] }),
      post: { kind: 'posted', event: 'request-changes', url: 'https://github.com/octo/demo/pull/7#pullrequestreview-1', folded: false },
    });
    expect(found).toMatchObject({ kind: 'info', title: 'demo#7 by octo-author: changes requested (1 blocking)' });
    expect(found.url).toBe('https://github.com/octo/demo/pull/7#pullrequestreview-1');
  });

  it('says plainly when the post failed, and when it may have landed', () => {
    const blocking = review({ verdict: 'request-changes', findings: [{ ...remark, blocking: true }] });
    expect(card({ review: blocking, post: { kind: 'failed', message: 'Not Found' } }).body).toContain('Nothing was posted');
    const unknown = card({ review: blocking, post: { kind: 'unknown', message: 'The call timed out' } });
    expect(unknown.kind).toBe('info');
    expect(unknown.title).toContain('may have been posted');
  });

  it('informs, and never asks, on your own pull request, a draft, or a review it could not read', () => {
    expect(card({ review: review({ postable: false }) })).toMatchObject({ kind: 'info', options: [] });
    expect(card({ draft: true }).title).toContain('a draft');
    const unclear = card({ review: review({ verdict: 'unclear', error: 'The review failed' }) });
    expect(unclear).toMatchObject({ kind: 'info' });
    expect(unclear.body).toContain('The review failed');
  });

  it('informs rather than asks when nothing can be posted at all', () => {
    const found = card({ writesBlocked: 'Writing to GitHub is turned off in the settings' });
    expect(found.kind).toBe('info');
    expect(found.body).toContain('turned off');
  });

  it('is a card the folder reads back, and one only the review answers', () => {
    const found = card();
    expect(DECISION_ID_PATTERN.test(found.id)).toBe(true);
    const read = parseDecisionCard(JSON.parse(serializeCard(found)), found.id);
    expect(read?.source.pull).toEqual({ slug: 'octo/demo', number: 7, headSha: HEAD });
    expect(read === null ? false : isPullReviewCard(read)).toBe(true);
  });

  it('keeps every id inside the pattern, however long the repository name', () => {
    const id = cardId({ slug: 'some-very-long-organisation/an-even-longer-repository-name', number: 123456, headSha: HEAD }, NOW, 'zz99');
    expect(DECISION_ID_PATTERN.test(id)).toBe(true);
  });
});

describe('a card of the review is never typed into a terminal', () => {
  it('makes no keystrokes and matches no tab, even answered in the tab', () => {
    const answered = writeAnswer(card(), APPROVE, NOW.toISOString());
    expect(answered).not.toBeNull();
    if (answered === null) return;
    expect(answerKeystrokes(answered)).toBeNull();
    expect(answeringTab([], answered.source.session)).toBeNull();
  });
});

describe('closing the cards', () => {
  const repo = (over: Partial<RepoPulls> = {}): RepoPulls => ({
    projectId: 'demo',
    label: 'demo',
    slug: 'octo/demo',
    pulls: [],
    checkedAt: NOW.toISOString(),
    error: null,
    ...over,
  });

  it('closes the cards of a pull request the open list no longer carries', () => {
    expect(cardsForClosedPulls([card()], [repo()])).toHaveLength(1);
  });

  it('never reads a repository that failed, or was not read yet, as everything closed', () => {
    expect(cardsForClosedPulls([card()], [repo({ error: 'gh failed' })])).toEqual([]);
    expect(cardsForClosedPulls([card()], [repo({ checkedAt: null })])).toEqual([]);
    expect(cardsForClosedPulls([card()], [])).toEqual([]);
  });

  it('finds the open cards of one pull request, and nobody else', () => {
    const agentCard = { ...card(), source: { ...card().source, skill: 'ticket-intake', session: 'conversation-1' } };
    expect(openCardsOf([card(), agentCard], 'octo/demo', 7)).toHaveLength(1);
    expect(openCardsOf([card()], 'octo/demo', 8)).toEqual([]);
  });

  it('says what came of an answer, both shas when the head moved', () => {
    const answered = card();
    const pull = { slug: 'octo/demo', number: 7, headSha: HEAD };
    const moved = followUpCard({ answered, pull, outcome: { kind: 'moved', reviewed: HEAD, live: 'd'.repeat(40) }, now: NOW, nonce: 'x' });
    expect(moved.body).toBe(`Reviewed ${HEAD.slice(0, 7)}, the head is now ddddddd. Review it again.`);
    const approved = followUpCard({ answered, pull, outcome: { kind: 'posted', event: 'approve', url: '', folded: false }, now: NOW, nonce: 'y' });
    expect(approved).toMatchObject({ kind: 'info', title: 'demo#7 by octo-author: approved' });
  });
});

/* ------------------------------------------------------------------ *
 * The service, with every port a fake
 * ------------------------------------------------------------------ */

const COMMENT_ANSWER = {
  verdict: 'comment',
  summary: 'Fine, one naming remark.',
  findings: [{ path: 'src/list.ts', line: 12, title: 'Naming', blocking: false, body: 'Name it after what it holds.' }],
};
const APPROVE_ANSWER = { verdict: 'approve', summary: 'Nothing to say.', findings: [] };
const BLOCKING_ANSWER = {
  verdict: 'request-changes',
  summary: 'One thing to fix.',
  findings: [{ path: 'src/list.ts', line: 12, title: 'Wrong value', blocking: true, body: 'The value is wrong.' }],
};

async function answer(subject: ReturnType<typeof harness>, text: string): Promise<void> {
  const open = subject.cards.open();
  const asked = open[open.length - 1];
  if (asked === undefined) throw new Error('no open card');
  const answered = writeAnswer(asked, text, NOW.toISOString());
  if (answered === null) throw new Error('card did not take the answer');
  await subject.service.answerCard(answered);
}

describe('PullReviewService and its cards', () => {
  let folder = '';
  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), 'oxum-review-cards-'));
    process.env['OXUM_TEST_USER_DATA'] = folder;
  });
  afterEach(async () => {
    delete process.env['OXUM_TEST_USER_DATA'];
    await rm(folder, { recursive: true, force: true });
  });

  it('leaves an info card once a blocking review is posted, and asks nothing', async () => {
    const subject = harness({ answer: BLOCKING_ANSWER, outcomes: [{ kind: 'posted', reviewId: 1, url: 'https://github.com/octo/demo/pull/7#r1' }] });
    await subject.service.run({ kind: 'pull', projectId: 'demo', number: 7 });
    expect(subject.cards.open()).toEqual([
      expect.objectContaining({ kind: 'info', title: 'demo#7 by octo-author: changes requested (1 blocking)' }),
    ]);
  });

  it('posts the remarks as a comment review, on their lines, only once answered', async () => {
    const subject = harness({ answer: COMMENT_ANSWER, outcomes: [{ kind: 'posted', reviewId: 2, url: '' }] });
    await subject.service.run({ kind: 'pull', projectId: 'demo', number: 7 });
    expect(subject.payloads).toEqual([]);
    await answer(subject, POST_REMARKS);
    expect(subject.payloads).toHaveLength(1);
    expect(subject.payloads[0]).toMatchObject({ event: 'COMMENT', commit_id: HEAD });
    expect(subject.payloads[0]?.comments).toHaveLength(1);
    expect(subject.cards.open()).toEqual([expect.objectContaining({ kind: 'info', title: 'demo#7 by octo-author: remarks posted' })]);
  });

  it('posts nothing when the head moved since the review, and says so with both shas', async () => {
    const subject = harness({ answer: COMMENT_ANSWER, outcomes: [{ kind: 'posted', reviewId: 2, url: '' }] });
    await subject.service.run({ kind: 'pull', projectId: 'demo', number: 7 });
    subject.live.detail = { ...subject.live.detail, headSha: 'd'.repeat(40) };
    await answer(subject, POST_REMARKS);
    expect(subject.payloads).toEqual([]);
    expect(subject.cards.open()[0]?.body).toContain('the head is now ddddddd');
  });

  it('posts nothing on any other answer', async () => {
    const subject = harness({ answer: COMMENT_ANSWER, outcomes: [{ kind: 'posted', reviewId: 2, url: '' }] });
    await subject.service.run({ kind: 'pull', projectId: 'demo', number: 7 });
    await answer(subject, POST_NOTHING);
    expect(subject.payloads).toEqual([]);
  });

  it('approves on the card answer, with the head it reviewed', async () => {
    const subject = harness({ answer: APPROVE_ANSWER, outcomes: [{ kind: 'posted', reviewId: 3, url: '' }] });
    await subject.service.run({ kind: 'pull', projectId: 'demo', number: 7 });
    expect(subject.payloads).toEqual([]);
    await answer(subject, APPROVE);
    expect(subject.payloads).toEqual([expect.objectContaining({ event: 'APPROVE', commit_id: HEAD })]);
    expect(subject.service.state().reviews['octo/demo#7']?.posted?.event).toBe('approve');
  });

  it('re-checks every precondition of the approval at the moment of the answer', async () => {
    const turnedDraft = harness({ answer: APPROVE_ANSWER, outcomes: [{ kind: 'posted', reviewId: 3, url: '' }] });
    await turnedDraft.service.run({ kind: 'pull', projectId: 'demo', number: 7 });
    turnedDraft.live.detail = { ...turnedDraft.live.detail, isDraft: true };
    await answer(turnedDraft, APPROVE);
    expect(turnedDraft.payloads).toEqual([]);
    expect(turnedDraft.cards.open()[0]?.title).toContain('nothing posted');

    const moved = harness({ answer: APPROVE_ANSWER, outcomes: [{ kind: 'posted', reviewId: 3, url: '' }] });
    await moved.service.run({ kind: 'pull', projectId: 'demo', number: 7 });
    moved.live.detail = { ...moved.live.detail, headSha: 'e'.repeat(40) };
    await answer(moved, APPROVE);
    expect(moved.payloads).toEqual([]);
    expect(moved.cards.open()[0]?.title).toContain('the head moved');
  });

  it('never acts on a card whose review has been replaced by a newer one', async () => {
    const subject = harness({ answer: APPROVE_ANSWER, outcomes: [{ kind: 'posted', reviewId: 3, url: '' }] });
    await subject.service.run({ kind: 'pull', projectId: 'demo', number: 7 });
    const [stale] = subject.cards.open();
    if (stale === undefined) throw new Error('no card');
    const forged = { ...stale, source: { ...stale.source, pull: { slug: 'octo/demo', number: 7, headSha: 'f'.repeat(40) } } };
    const answered = writeAnswer(forged, APPROVE, NOW.toISOString());
    if (answered === null) throw new Error('no answer');
    await subject.service.answerCard(answered);
    expect(subject.payloads).toEqual([]);
  });

  it('closes the previous open card when the same pull request is reviewed again', async () => {
    const subject = harness({ answer: APPROVE_ANSWER });
    await subject.service.run({ kind: 'pull', projectId: 'demo', number: 7 });
    await subject.service.run({ kind: 'pull', projectId: 'demo', number: 7 });
    expect(subject.cards.all).toHaveLength(2);
    expect(subject.cards.open()).toHaveLength(1);
    expect(subject.cards.all[0]?.closedReason).toContain('replaced');
  });

  it('informs and offers nothing to post on your own pull request', async () => {
    const subject = harness({ answer: BLOCKING_ANSWER, login: 'octo-author', pull: { isAuthor: true } });
    await subject.service.run({ kind: 'pull', projectId: 'demo', number: 7 });
    expect(subject.payloads).toEqual([]);
    expect(subject.cards.open()).toEqual([expect.objectContaining({ kind: 'info', options: [] })]);
  });

  it('says on a card when the one pull request asked for is too large to read', async () => {
    const subject = harness({ answer: APPROVE_ANSWER, pull: { changedFiles: 500 } });
    await subject.service.run({ kind: 'pull', projectId: 'demo', number: 7 });
    expect(subject.cards.open()).toEqual([expect.objectContaining({ kind: 'info', title: 'demo#7 by octo-author: not reviewed' })]);
  });
});
