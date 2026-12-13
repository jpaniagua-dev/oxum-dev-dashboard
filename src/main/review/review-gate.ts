import type { PullVerdict } from '@shared/contracts.js';

/**
 * The one place a write to GitHub is authorised, and it is pure.
 *
 * Every refusal in this application's review path goes through here, so "when does this post?" has a
 * single answer that a test can enumerate rather than a condition spread over a service, a handler
 * and a button. The refusals carry a **sentence**, not a boolean: each one has a different fix, and a
 * row that says nothing more than "not posted" sends the reader to the code.
 */

export type ReviewEvent = 'REQUEST_CHANGES' | 'COMMENT' | 'APPROVE';

export type ReviewAction =
  | { readonly kind: 'none'; readonly reason: string }
  | { readonly kind: 'post'; readonly event: ReviewEvent };

export interface GateInput {
  /** The master switch. Off by default, so an update cannot write before it has been turned on. */
  readonly writesEnabled: boolean;
  /** Empty when `gh` is not signed in, which disables everything: see the note in `postable`. */
  readonly viewerLogin: string;
  /** A run that computes and shows but never writes. */
  readonly dryRun: boolean;
  /** False on your own pull request. GitHub refuses two of the three events there. */
  readonly postable: boolean;
  /** `OPEN`, or whatever `gh` last answered. Anything else and there is nothing to review. */
  readonly state: string;
  /** Re-read immediately before the write, never taken from the poll. */
  readonly isDraft: boolean;
  /** True when the head moved between the start of the review and now. */
  readonly headMoved: boolean;
  /**
   * True when a review of ours for this exact head already does what this write would do.
   *
   * For a comment or an approval, any review carrying our marker for this head; for a request for
   * changes, one of those that requested changes. The remarks a run posted must not stop their
   * owner from then blocking the same commit, which is the one write a run leaves to him.
   */
  readonly alreadyPostedAtHead: boolean;
  /**
   * True when the signed-in account has a `CHANGES_REQUESTED` review with no marker of ours.
   *
   * Which means the user blocked this pull request by hand. A request for changes never stacks on
   * top of that: a second, machine-written block under a human one the author is already answering
   * is noise at best and a contradiction at worst. It refuses a block only; remarks still go out.
   */
  readonly humanBlockPresent: boolean;
  readonly aborted: boolean;
}

/**
 * Whether a finished review has something to say on the pull request by itself.
 *
 * Remarks always do, whatever the verdict, and a blocking verdict does even when every finding was
 * discarded, its summary being the reason it blocks. An approval with nothing to remark has nothing
 * to say: approving is its owner's gesture. `unclear` never does.
 */
export function speaksByItself(verdict: PullVerdict, remarks: number): boolean {
  return verdict !== 'unclear' && (remarks > 0 || verdict === 'request-changes');
}

/**
 * What a finished review does about the pull request it just read.
 *
 * The order is the contract, and it runs from "this feature is off" through "this pull request is
 * not ours to write on" to "this verdict does not write". Reordering it changes nothing about which
 * pull requests post, and everything about which sentence the row shows, which is the part a reader
 * acts on.
 *
 * **A run only ever comments.** Its remarks go out as a `COMMENT` review whatever the verdict,
 * and the two writes that decide a merge stay its owner's: approving, and requesting changes, which
 * a blocking verdict asks for on its Decisions card. Decided by the owner on 2026-12-13: the remarks
 * are worth saying in every case, and blocking a colleague's merge is the one call worth a question.
 */
export function decideAction(verdict: PullVerdict, remarks: number, input: GateInput): ReviewAction {
  const blocked = refusal(input, 'COMMENT');
  if (blocked !== null) {
    return { kind: 'none', reason: blocked };
  }
  if (speaksByItself(verdict, remarks)) {
    return { kind: 'post', event: 'COMMENT' };
  }
  // The fallback of an answer that could not be read never reaches a write: that is what keeps a
  // parse failure from putting text on a colleague's pull request.
  return verdict === 'unclear'
    ? { kind: 'none', reason: 'The review could not be read' }
    : { kind: 'none', reason: 'Nothing to remark: approving is a click or an answer on its Decisions card, never a run' };
}

/**
 * What a button does, when the user asks for one of the three events by hand.
 *
 * The same preconditions as a run, minus the verdict: the user has decided, so the only questions
 * left are whether this application may write at all and whether the pull request is still the one
 * that was read. `APPROVE` carries one more, since approving is what unblocks a merge.
 */
export function decideManual(event: ReviewEvent, input: GateInput & { readonly reviewIsCurrent: boolean }): ReviewAction {
  const blocked = refusal(input, event);
  if (blocked !== null) {
    return { kind: 'none', reason: blocked };
  }
  if (event === 'APPROVE' && !input.reviewIsCurrent) {
    return {
      kind: 'none',
      reason: 'The review on screen is about another commit: run it again before approving',
    };
  }
  return { kind: 'post', event };
}

/**
 * An approval asked for with no review of this app behind it.
 *
 * The same preconditions as any write, then two of its own, worded for this gesture: a draft is not
 * asking for an approval, and a head that moved since the list was read is code the reader has not
 * seen. That second one is what replaces "the review is about this commit": the commit approved is
 * the one that was on screen, or nothing is.
 */
export function decideDirectApprove(input: GateInput): ReviewAction {
  const blocked = refusal({ ...input, isDraft: false, headMoved: false }, 'APPROVE');
  if (blocked !== null) {
    return { kind: 'none', reason: blocked };
  }
  if (input.isDraft) {
    return { kind: 'none', reason: 'A draft is not asking for an approval yet' };
  }
  if (input.headMoved) {
    return {
      kind: 'none',
      reason: 'The pull request moved since the list was read: look at it again before approving',
    };
  }
  return { kind: 'post', event: 'APPROVE' };
}

/** Every reason this write may not be made, in a fixed order, or `null` when it is allowed. */
function refusal(input: GateInput, event: ReviewEvent): string | null {
  if (!input.writesEnabled) {
    return 'Writing to GitHub is turned off in the settings';
  }
  if (input.viewerLogin.length === 0) {
    // Not a detail: an empty login makes every `isAuthor` comparison false, so every pull request
    // would look like somebody else's and everything would look postable.
    return 'gh is not signed in';
  }
  if (input.dryRun) {
    return 'Dry run: nothing was posted';
  }
  if (input.aborted) {
    return 'The run was stopped before this one was posted';
  }
  if (!input.postable) {
    return 'Your own pull request: GitHub does not allow reviewing it';
  }
  if (input.state !== 'OPEN') {
    return `The pull request is ${input.state.toLowerCase()}`;
  }
  if (input.isDraft) {
    return 'The pull request went back to draft while it was being reviewed';
  }
  if (input.headMoved) {
    return 'The head moved while it was being reviewed';
  }
  if (event === 'REQUEST_CHANGES' && input.humanBlockPresent) {
    return 'You already requested changes on this one by hand';
  }
  if (input.alreadyPostedAtHead) {
    return event === 'REQUEST_CHANGES' ? 'Changes are already requested at this commit' : 'Already reviewed at this commit';
  }
  return null;
}
