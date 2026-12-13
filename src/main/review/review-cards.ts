import type { PullFinding, PullReview, RepoPulls } from '@shared/contracts.js';
import {
  isPullReviewCard,
  PULL_REVIEW_SKILL,
  type DecisionCard,
  type DecisionPull,
} from '@shared/decisions.js';
import { placeOf } from './review-body.js';
import { speaksByItself } from './review-gate.js';

/**
 * The Decisions card each review leaves, and the one each answer leaves after it.
 *
 * A review runs headless, and its owner could not tell from the row whether anything had been said
 * on GitHub in his name. So every review ends on a card saying what happened or asking what to do,
 * whether a click or a rule started it. Pure: the card is decided here from what the review found
 * and what the posting phase did, and the service only writes it.
 */

/** The two answers of a blocking review, once its remarks are posted. */
export const REQUEST_CHANGES = 'Request changes';
export const KEEP_COMMENTS = 'Keep them as comments';
/**
 * The answer that posted the remarks, on the cards written before a run posted them by itself.
 *
 * Still honoured, so a card left open across the update does what it said when it is answered.
 */
export const POST_REMARKS = 'Post the remarks';
/** The two answers of a review that found nothing to remark. */
export const APPROVE = 'Approve';
export const LOOK_MYSELF = "I'll look myself";

/** What the posting phase did for one pull request. */
export type ReviewPost =
  | {
      readonly kind: 'posted';
      readonly event: 'request-changes' | 'comment' | 'approve';
      readonly url: string;
      /** GitHub refused the line comments, and the remarks went into the body on a second call. */
      readonly folded: boolean;
    }
  | { readonly kind: 'failed'; readonly message: string }
  /** The call timed out or its worker died: it may have reached GitHub. */
  | { readonly kind: 'unknown'; readonly message: string }
  /** A gate refused before anything was sent, with its sentence. */
  | { readonly kind: 'refused'; readonly reason: string };

export interface ReviewCardInput {
  readonly review: PullReview;
  readonly post: ReviewPost;
  /** Whether the pull request is a draft, as last read. A draft is reviewed and never posted to. */
  readonly draft: boolean;
  /** Why nothing may be written at all right now (setting off, `gh` signed out), or `null`. */
  readonly writesBlocked: string | null;
  /** The pull request's own page, the card's link when no review was posted. */
  readonly url: string;
  readonly now: Date;
  /** A few characters keeping two cards minted in one millisecond apart. */
  readonly nonce: string;
}

/**
 * The card one finished review leaves, by outcome, in a fixed order.
 *
 * A run posts its remarks by itself, so the card mostly says what was posted. Two outcomes ask,
 * both with closed answers: a blocking review asks whether to request changes on top of the remarks
 * it posted, and a review with nothing to say proposes the approval its owner may give. Everything
 * else says what happened: remarks posted, a post that failed or may have landed, a review that
 * could not be read, a pull request nothing may be posted to.
 */
export function reviewCard(input: ReviewCardInput): DecisionCard {
  const { review, post } = input;
  const card = base(review, input.url, input.now, input.nonce);
  const listing = describeReview(review);

  if (review.verdict === 'unclear') {
    return {
      ...card,
      kind: 'info',
      title: `${heading(review)}: could not be reviewed`,
      body: join([review.error ?? 'The review could not be read.', listing]),
    };
  }
  if (!review.postable || input.draft) {
    return {
      ...card,
      kind: 'info',
      title: `${heading(review)}: reviewed, ${!review.postable ? 'your own pull request' : 'a draft'}`,
      body: join([`Verdict: ${review.verdict}. Nothing is posted on ${!review.postable ? 'your own pull request' : 'a draft'}.`, listing]),
    };
  }

  const said = describeSaid(review);
  if (input.writesBlocked !== null) {
    return {
      ...card,
      kind: 'info',
      title: `${heading(review)}: ${said}, nothing can be posted`,
      body: join([`${input.writesBlocked}.`, listing]),
    };
  }

  const sha = shortSha(review.headSha);
  if (!speaksByItself(review.verdict, review.findings.length)) {
    return {
      ...card,
      kind: 'question',
      title: `${heading(review)}: nothing to remark`,
      body: listing,
      question: 'Approve it?',
      options: [APPROVE, LOOK_MYSELF],
      next: `${APPROVE}: approves ${sha}, provided it is still the head, the pull request is open and ready, and gh is signed in.`,
    };
  }

  switch (post.kind) {
    case 'posted': {
      const posted = { ...card, body: join([post.folded ? FOLDED : '', listing]), url: post.url.length > 0 ? post.url : card.url };
      if (review.verdict !== 'request-changes') {
        return { ...posted, kind: 'info', title: `${heading(review)}: posted ${said}` };
      }
      return {
        ...posted,
        kind: 'question',
        title: `${heading(review)}: posted ${said}`,
        question: 'Block the merge by requesting changes?',
        options: [REQUEST_CHANGES, KEEP_COMMENTS],
        next: `${REQUEST_CHANGES}: a review requesting changes on ${sha}, naming the blocking remarks already posted, provided ${sha} is still the head.`,
      };
    }
    case 'failed':
      return {
        ...card,
        kind: 'info',
        title: `${heading(review)}: ${said}, the post failed`,
        body: join([`GitHub refused it: ${post.message}. Nothing was posted.`, listing]),
      };
    case 'unknown':
      return {
        ...card,
        kind: 'info',
        title: `${heading(review)}: ${said}, may have been posted`,
        body: join([`${post.message}. It may have been posted: check the pull request before running again.`, listing]),
      };
    case 'refused':
      return {
        ...card,
        kind: 'info',
        title: `${heading(review)}: ${said}, not posted`,
        body: join([`Not posted: ${post.reason}.`, listing]),
      };
  }
}

/** What became of an answer: the review's own words, so the follow-up card can say them. */
export type AnswerOutcome =
  | {
      readonly kind: 'posted';
      readonly event: 'request-changes' | 'comment' | 'approve';
      readonly url: string;
      readonly folded: boolean;
    }
  | { readonly kind: 'failed'; readonly message: string }
  | { readonly kind: 'unknown'; readonly message: string }
  | { readonly kind: 'refused'; readonly reason: string }
  /** The head moved since the review: nothing is posted about a commit nobody reviewed. */
  | { readonly kind: 'moved'; readonly reviewed: string; readonly live: string }
  /** The stored review is about another head now, or is gone. */
  | { readonly kind: 'replaced' };

/** The `info` card left once an answer has been acted on, whatever came of it. */
export function followUpCard(input: {
  readonly answered: DecisionCard;
  readonly pull: DecisionPull;
  readonly outcome: AnswerOutcome;
  readonly now: Date;
  readonly nonce: string;
}): DecisionCard {
  const { answered, pull, outcome } = input;
  const card: DecisionCard = {
    ...emptyCard(pull, answered.url, input.now, input.nonce),
    kind: 'info',
    title: answered.title,
  };
  const subject = answered.title.split(':')[0] ?? answered.title;
  switch (outcome.kind) {
    case 'posted':
      return {
        ...card,
        title: `${subject}: ${outcome.event === 'approve' ? 'approved' : outcome.event === 'comment' ? 'remarks posted' : 'changes requested'}`,
        body: outcome.folded ? FOLDED : '',
        url: outcome.url.length > 0 ? outcome.url : card.url,
      };
    case 'failed':
      return { ...card, title: `${subject}: the post failed`, body: `GitHub refused it: ${outcome.message}. Nothing was posted.` };
    case 'unknown':
      return {
        ...card,
        title: `${subject}: may have been posted`,
        body: `${outcome.message}. It may have been posted: check the pull request before trying again.`,
      };
    case 'refused':
      return { ...card, title: `${subject}: nothing posted`, body: `${outcome.reason}.` };
    case 'moved':
      return {
        ...card,
        title: `${subject}: nothing posted, the head moved`,
        body: `Reviewed ${shortSha(outcome.reviewed)}, the head is now ${shortSha(outcome.live)}. Review it again.`,
      };
    case 'replaced':
      return {
        ...card,
        title: `${subject}: nothing posted`,
        body: `This card was about ${shortSha(pull.headSha)}, and the review stored for this pull request is not any more. Review it again.`,
      };
  }
}

/** The card left when a review asked for one pull request could not run on it at all. */
export function skippedCard(input: {
  readonly slug: string;
  readonly number: number;
  readonly headSha: string;
  readonly authorLogin: string;
  readonly url: string;
  readonly reason: string;
  readonly now: Date;
  readonly nonce: string;
}): DecisionCard {
  const pull = { slug: input.slug, number: input.number, headSha: input.headSha };
  return {
    ...emptyCard(pull, input.url, input.now, input.nonce),
    kind: 'info',
    title: `${repoName(input.slug)}#${String(input.number)} by ${input.authorLogin}: not reviewed`,
    body: `${input.reason}.`,
  };
}

/** The pull request a card of the review is about, or `null` for every other card. */
export function pullOfCard(card: DecisionCard): DecisionPull | null {
  return isPullReviewCard(card) ? card.source.pull : null;
}

/** The open cards of one pull request, which a newer card about it replaces. */
export function openCardsOf(cards: readonly DecisionCard[], slug: string, number: number): DecisionCard[] {
  return cards.filter((card) => {
    const pull = pullOfCard(card);
    return card.state === 'open' && pull !== null && pull.slug === slug && pull.number === number;
  });
}

/**
 * The open cards whose pull request has left the open list.
 *
 * Only on a repository that ANSWERED: one not read yet, or whose poll failed, holds an empty list
 * that is not "everything closed", the trap the rules' `blindTo` exists for. A repository no longer
 * followed is not looked at either, so its cards wait.
 */
export function cardsForClosedPulls(cards: readonly DecisionCard[], repos: readonly RepoPulls[]): DecisionCard[] {
  const open = new Map<string, Set<number>>();
  for (const repo of repos) {
    if (repo.slug !== null && repo.checkedAt !== null && repo.error === null) {
      open.set(repo.slug, new Set(repo.pulls.map((pull) => pull.number)));
    }
  }
  return cards.filter((card) => {
    const pull = pullOfCard(card);
    if (card.state !== 'open' || pull === null) {
      return false;
    }
    const numbers = open.get(pull.slug);
    return numbers !== undefined && !numbers.has(pull.number);
  });
}

/**
 * A card id: `pull-review-<repo>-<n>-<sha7>-<time><nonce>`.
 *
 * Inside `DECISION_ID_PATTERN` (lower-case letters, digits and dashes, 80 at most), since the id is
 * the file name. Time and nonce keep two cards about one pull request apart.
 */
export function cardId(pull: DecisionPull, now: Date, nonce: string): string {
  const repo = pull.slug.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30);
  const sha = pull.headSha.slice(0, 7).toLowerCase() || 'nosha';
  const stamp = now.getTime().toString(36);
  const tail = nonce.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 6);
  return `pull-review-${repo}-${String(pull.number)}-${sha}-${stamp}${tail}`;
}

const FOLDED = 'GitHub refused the remarks on their lines, so they were posted in the review body instead.';

function base(review: PullReview, url: string, now: Date, nonce: string): DecisionCard {
  return emptyCard({ slug: review.slug, number: review.number, headSha: review.headSha }, url, now, nonce);
}

function emptyCard(pull: DecisionPull, url: string | null, now: Date, nonce: string): DecisionCard {
  const at = now.toISOString();
  return {
    id: cardId(pull, now, nonce),
    kind: 'info',
    ticket: null,
    title: '',
    body: '',
    question: null,
    options: [],
    next: null,
    url: url !== null && url.length > 0 ? url : null,
    createdAt: at,
    updatedAt: at,
    state: 'open',
    answer: null,
    closedReason: null,
    // No conversation, on purpose: nothing may type this card's answer into a terminal.
    source: { session: null, pid: null, skill: PULL_REVIEW_SKILL, cwd: null, pull },
  };
}

/** `demo#7 by octo`: the repository's name without its owner, which the link carries anyway. */
function heading(review: PullReview): string {
  return `${repoName(review.slug)}#${String(review.number)} by ${review.authorLogin || 'unknown'}`;
}

function repoName(slug: string): string {
  return slug.slice(slug.indexOf('/') + 1);
}

function shortSha(sha: string): string {
  return sha.length === 0 ? 'an unknown commit' : sha.slice(0, 7);
}

function describeCount(findings: readonly PullFinding[]): string {
  return findings.length === 0 ? 'nothing to remark' : `${String(findings.length)} remark${findings.length === 1 ? '' : 's'}`;
}

/** `3 remarks, 1 blocking`, `2 remarks, none blocking`, or the summary of a block whose findings were all discarded. */
function describeSaid(review: PullReview): string {
  if (review.findings.length === 0) {
    return review.verdict === 'request-changes' ? 'its summary, blocking' : 'nothing to remark';
  }
  const blocking = review.findings.filter((finding) => finding.blocking).length;
  return `${describeCount(review.findings)}, ${blocking === 0 ? 'none' : String(blocking)} blocking`;
}

/** The summary, one line per finding, then the questions the run could not answer. */
function describeReview(review: PullReview): string {
  const findings = review.findings.map((finding) => {
    const where = finding.path.length === 0 ? '' : `${placeOf(finding)}: `;
    const flag = finding.blocking ? '[blocking] ' : '';
    const onLine = finding.inline ? ' (on the line)' : '';
    return `- ${flag}${where}${oneLine(finding.body)}${onLine}`;
  });
  const questions = review.questions.map((question) => `- ${oneLine(question)}`);
  return join([
    review.summary,
    findings.join('\n'),
    questions.length === 0 ? '' : `Questions the review could not answer:\n${questions.join('\n')}`,
  ]);
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function join(parts: readonly string[]): string {
  return parts.map((part) => part.trim()).filter((part) => part.length > 0).join('\n\n');
}
