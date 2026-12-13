import type {
  AppSettings,
  BotFinding,
  PullFinding,
  PullReview,
  PullReviewProgress,
  PullReviewState,
  PullReviewTarget,
  RepoPulls,
} from '@shared/contracts.js';
import type { AgentProfile } from '@shared/agent-profile.js';
import type { ReviewStart, TargetPull } from '@shared/automation.js';
import type { DecisionCard, DecisionResult } from '@shared/decisions.js';
import { reviewKey } from '@shared/pull-review.js';
import { PR_FILE_SOFT_LIMIT } from '@shared/pull-review.js';
import { readProgress } from '../agent/agent-progress.js';
import {
  buildFollowUpBody,
  buildInlineComments,
  buildReviewBody,
  buildReviewPayload,
  describePost,
  foldIntoBody,
  isPlaced,
  readMarkerSha,
  type ReviewPayload,
} from './review-body.js';
import {
  APPROVE,
  followUpCard,
  openCardsOf,
  POST_REMARKS,
  pullOfCard,
  REQUEST_CHANGES,
  reviewCard,
  skippedCard,
  type AnswerOutcome,
  type ReviewPost,
} from './review-cards.js';
import { commentableRanges } from './review-diff.js';
import { PER_PR_TIMEOUT_MS, RUN_TIMEOUT_MS } from './review-limits.js';
import { parseReview } from './review-parse.js';
import { buildReviewPrompt } from './review-prompt.js';
import {
  decideAction,
  decideDirectApprove,
  decideManual,
  type GateInput,
  type ReviewEvent,
} from './review-gate.js';
import { sameLogin } from '../github/bot-findings.js';
import { selectPulls, type PullTarget } from './review-select.js';
import { PullReviewStore } from './review-store.js';
import type { ExistingReview, PullDetail } from '../github/gh-review-read.js';
import type { WriteOutcome } from '../github/gh-write.js';
import { existingFolder } from '../projects/run-folder.js';

/**
 * The Pull Requests tab's review agent: read a pull request, judge it, remember the verdict.
 *
 * A service and not a monitor: nothing here polls. A review is minutes of model time and it can end
 * in a write to somebody else's pull request, so it happens because somebody pressed a button, or
 * because a rule its owner wrote, switched on and armed fired on a review requested from them.
 *
 * **Its dependencies are injected**, and that is deliberate rather than
 * fashion: this service can write to GitHub, and a test that cannot assert "this run posted nothing"
 * is not a test of this feature. The cost is a handful of constructor arguments; the benefit is that
 * every refusal in `review-gate.ts` can be exercised without a network.
 */

/** What the service needs from the outside world, so a test can hand it something inert. */
export interface ReviewPorts {
  readonly readDetail: (slug: string, number: number) => Promise<{ value: PullDetail | null; error: string | null }>;
  readonly readPatch: (
    slug: string,
    baseSha: string,
    headSha: string,
  ) => Promise<{ value: string | null; error: string | null }>;
  readonly readBotFindings: (
    slug: string,
    number: number,
    botLogin: string,
  ) => Promise<{ value: BotFinding[] | null; error: string | null }>;
  readonly readReviews: (
    slug: string,
    number: number,
  ) => Promise<{ value: ExistingReview[] | null; error: string | null }>;
  readonly patchPaths: (patch: string) => string[];
  readonly runAgent: (options: {
    profile: AgentProfile;
    cwd: string;
    prompt: string;
    model?: string;
    extraDirs?: readonly string[];
    timeoutMs?: number;
    label?: string;
    signal?: AbortSignal;
    onEvent?: (event: unknown) => void;
  }) => Promise<{ ok: boolean; answer: string; error: string | null }>;
  readonly viewerLogin: () => Promise<string>;
  /** Writes a body to disk and hands back its path. The body never travels as an argument. */
  readonly writeBody: (
    slug: string,
    number: number,
    headSha: string,
    body: string,
  ) => Promise<string>;
  /** Writes a whole review request to disk and hands back its path, for `submitReview`. */
  readonly writePayload: (
    slug: string,
    number: number,
    headSha: string,
    payload: ReviewPayload,
  ) => Promise<string>;
  readonly retract: (input: {
    slug: string;
    number: number;
    reviewId: number;
    /** False for a comment review, which carries no state to dismiss. */
    dismiss: boolean;
    reason: string;
    replacementPath: string | null;
  }) => Promise<WriteOutcome>;
  readonly submitReview: (input: { slug: string; number: number; payloadPath: string }) => Promise<WriteOutcome>;
  /** The Decisions folder, where every review leaves a card. */
  readonly cards: {
    /** The open cards, as the folder was last read. */
    readonly open: () => readonly DecisionCard[];
    readonly create: (card: DecisionCard) => Promise<DecisionResult>;
    readonly close: (id: string, reason: string) => Promise<DecisionResult>;
  };
}

export class PullReviewService {
  private readonly store = new PullReviewStore();
  private running = false;
  private progress: PullReviewProgress | null = null;
  private error: string | null = null;
  private controller: AbortController | null = null;

  constructor(
    private readonly settings: () => AppSettings,
    private readonly pulls: () => readonly RepoPulls[],
    private readonly projectPath: (projectId: string) => string | null,
    private readonly ports: ReviewPorts,
    private readonly onChange: (state: PullReviewState) => void,
  ) {}

  async load(): Promise<void> {
    await this.store.load();
  }

  state(): PullReviewState {
    const snapshot = this.store.snapshot();
    return {
      reviews: snapshot.reviews,
      runs: snapshot.runs,
      running: this.running,
      progress: this.progress === null ? null : { ...this.progress },
      error: this.error,
      writesBlocked: this.writesBlocked,
    };
  }

  /**
   * Why nothing may be written right now, recomputed on every push.
   *
   * Held rather than asked for by the renderer, because a disabled button whose reason is not on
   * screen is a button that looks broken. The login half is filled in by the run, which is the only
   * moment this process talks to `gh` about identity.
   */
  private writesBlocked: string | null = 'Writing to GitHub is turned off in the settings';

  /** Drops one row. Local to the file: nothing already posted is unsaid by this. */
  async dismiss(slug: string, number: number): Promise<PullReviewState> {
    if (this.store.remove(slug, number)) {
      await this.store.write();
    }
    return this.push();
  }

  /** Stops the run at the next step it can stop at. Nothing half-written is left behind. */
  cancel(): PullReviewState {
    this.controller?.abort();
    return this.state();
  }

  /**
   * Reviews what the target names.
   *
   * One run at a time: these runs are long, and they share a single GitHub identity, so two of them
   * could post twice about the same pull request.
   */
  async run(target: PullReviewTarget): Promise<PullReviewState> {
    if (this.running) {
      return this.state();
    }
    /*
     * Claimed before the first await, not once the selection is made.
     *
     * A rule starts a review and does not wait for it, so two pull requests firing in one tick call
     * this twice in a row; with the flag set after an await, both would pass the check above and
     * two runs would share one GitHub identity.
     */
    this.running = true;
    try {
      return await this.runClaimed(target);
    } finally {
      this.running = false;
    }
  }

  /**
   * Starts the review a rule asked for, and answers at once.
   *
   * `busy` while any review runs, so the rule leaves the pull request out of its ledger and asks
   * again at the next check. `skipped` when a review of this exact head is already stored, made by
   * hand or by an earlier firing: running the model again on a commit already judged would spend
   * minutes to say the same thing, and the card for it is already there.
   */
  startRequestedReview(pull: TargetPull): ReviewStart {
    if (this.running) {
      return { kind: 'busy' };
    }
    const stored = this.store.get(pull.slug, pull.number);
    if (
      stored !== undefined &&
      pull.headSha.length > 0 &&
      stored.headSha === pull.headSha &&
      stored.verdict !== 'unclear'
    ) {
      return { kind: 'skipped', reason: `already reviewed at ${pull.headSha.slice(0, 7)}` };
    }
    void this.run({ kind: 'pull', projectId: pull.projectId, number: pull.number });
    return { kind: 'started' };
  }

  private async runClaimed(target: PullReviewTarget): Promise<PullReviewState> {
    const login = await this.ports.viewerLogin();
    this.writesBlocked = login.length === 0 ? 'gh is not signed in' : null;

    const repos = this.pulls();
    const { selected, skipped, deferred } = selectPulls({
      repos,
      reviewed: this.store.reviewedHeads(),
      target,
      viewerLogin: login,
    });

    const slugs = [...new Set(selected.map((entry) => entry.slug))];
    const ranAt = now();
    if (selected.length === 0) {
      // A real answer and not a failure: the repositories were read and everything in them was
      // skipped. The counts are what stop that from reading as "nothing is open".
      for (const repo of repos) {
        if (repo.slug !== null && (target.projectId === null || repo.projectId === target.projectId)) {
          this.store.saveRun({ slug: repo.slug, ranAt, skipped, deferred, error: null });
        }
      }
      await this.store.write();
      // One pull request asked for and none reviewed: said on a card, or a rule's review would end
      // in silence, which is the very thing the cards exist to end.
      if (target.kind === 'pull' && skipped.tooLarge > 0) {
        await this.fileSkipped(repos, target.projectId, target.number);
      }
      this.running = false;
      return this.push();
    }

    this.error = null;
    this.controller = new AbortController();
    this.progress = {
      target,
      phase: 'reading',
      detail: `Reading ${selected.length} pull request(s)`,
      steps: 0,
      startedAt: ranAt,
      pulls: selected.length,
      done: 0,
    };
    this.push();

    const deadline = Date.now() + RUN_TIMEOUT_MS;
    const reviewed: PullTarget[] = [];
    const posts = new Map<string, { post: ReviewPost; draft: boolean }>();
    try {
      for (const entry of selected) {
        if (this.controller.signal.aborted) {
          break;
        }
        if (Date.now() > deadline) {
          // The budget stops the run from STARTING another one; whatever is in flight finishes on
          // its own timeout, because killing mid-review spends the money and stores nothing.
          this.error = 'The run reached its time budget and stopped starting new reviews';
          break;
        }
        const review = await this.reviewOne(entry, login);
        this.store.save(review);
        reviewed.push(entry);
        this.advance({ done: (this.progress?.done ?? 0) + 1 });
        await this.store.write();
      }
      /*
       * Posting is its own phase, after every verdict is in.
       *
       * That is what gives the stop button a meaning worth having: stopping during the reviews posts
       * nothing at all, stopping during the posting stops before the next one. Posting each verdict
       * as it landed would leave a cancelled run having already spoken on somebody's pull request.
       */
      if (!this.controller.signal.aborted) {
        this.advance({ phase: 'posting', detail: 'Posting the remarks' });
        for (const entry of selected) {
          if (this.controller.signal.aborted) {
            break;
          }
          const posted = await this.postOne(entry, login);
          if (posted !== null) {
            posts.set(reviewKey(entry.slug, entry.pull.number), posted);
          }
        }
      }
    } catch (failure) {
      this.error = failure instanceof Error ? failure.message : String(failure);
    } finally {
      for (const slug of slugs) {
        this.store.saveRun({ slug, ranAt, skipped, deferred, error: this.error });
      }
      await this.store.write();
      await this.fileReviewCards(reviewed, posts, login);
      this.running = false;
      this.progress = null;
      this.controller = null;
    }
    return this.push();
  }

  /**
   * One pull request, from its sha to its verdict.
   *
   * Every failure here is a **row**, never a throw: one unreadable pull request must not take the
   * other nine down with it, the same rule `readRepoPulls` follows by capturing its error into a
   * string.
   */
  private async reviewOne(entry: PullTarget, login: string): Promise<PullReview> {
    const { slug, pull } = entry;
    const failed = (error: string, headSha: string): PullReview => ({
      slug,
      number: pull.number,
      title: pull.title,
      branch: pull.branch,
      authorLogin: pull.authorLogin,
      headSha,
      verdict: 'unclear',
      summary: '',
      findings: [],
      questions: [],
      changedFiles: pull.changedFiles,
      oversized: pull.changedFiles > PR_FILE_SOFT_LIMIT,
      postable: false,
      bot: [],
      reviewedAt: now(),
      posted: this.store.get(slug, pull.number)?.posted ?? null,
      error,
    });

    this.advance({ phase: 'reading', detail: `${reviewKey(slug, pull.number)}: reading GitHub` });

    const detail = await this.ports.readDetail(slug, pull.number);
    if (detail.value === null) {
      return failed(detail.error ?? 'Could not read the pull request', pull.headSha);
    }
    // The sha the review is about, captured here and compared again before anything is written.
    const headSha = detail.value.headSha;

    const patch = await this.ports.readPatch(slug, detail.value.baseSha, headSha);
    if (patch.value === null) {
      return failed(patch.error ?? 'Could not read the patch', headSha);
    }

    const botLogin = this.settings().geminiBotLogin;
    const bot = await this.ports.readBotFindings(slug, pull.number, botLogin);
    // A failure to read the bot is not a failure to review: its remarks are input, not a gate.
    const botFindings = bot.value ?? [];

    const repoPath = this.projectPath(entry.projectId) ?? '';
    const prompt = buildReviewPrompt({
      slug,
      number: pull.number,
      title: detail.value.title,
      body: detail.value.body,
      branch: detail.value.branch,
      authorLogin: detail.value.authorLogin,
      changedFiles: detail.value.changedFiles,
      patch: patch.value,
      bot: botFindings,
      answered: [],
      repoPath,
    });

    this.advance({ phase: 'reviewing', detail: `${reviewKey(slug, pull.number)}: reviewing` });

    /*
     * A review needs two trees: the standards, kept in the workspace, and the repository's own
     * conventions. When the agent can open a second directory it starts in the workspace and the
     * repository comes in beside it; when it cannot, it starts **in the repository** instead. That
     * is the honest degradation rather than a refusal: of the two, the code under review is the one
     * a code review cannot do without.
     */
    const profile = this.settings().agentProfile;
    const canOpenTwo = profile.extraDirFlag.trim().length > 0;
    // A workspace that is not on disk is treated as none: the review then runs in the repository.
    const workspace = existingFolder(this.settings().workspaceRoot);
    const answer = await this.ports.runAgent({
      profile,
      cwd: canOpenTwo && workspace.length > 0 ? workspace : repoPath || workspace,
      extraDirs: canOpenTwo && workspace.length > 0 && repoPath.length > 0 ? [repoPath] : [],
      prompt,
      model: this.settings().agentReviewModel,
      timeoutMs: PER_PR_TIMEOUT_MS,
      label: 'The review',
      ...(this.controller === null ? {} : { signal: this.controller.signal }),
      onEvent: (event) => {
        const step = readProgress(event);
        if (step === null || step.phase === 'done') {
          return;
        }
        this.advance({
          detail: `${reviewKey(slug, pull.number)}: ${step.detail}`,
          counts: step.counts === true,
        });
      },
    });
    if (!answer.ok) {
      return failed(answer.error ?? 'The review failed', headSha);
    }

    const parsed = parseReview({
      answer: answer.answer,
      changedPaths: this.ports.patchPaths(patch.value),
      // Read here, while the patch is at hand: a card answered an hour later posts the remarks
      // without it, so where each one goes is decided once and stored with it.
      commentable: commentableRanges(patch.value),
    });

    return {
      slug,
      number: pull.number,
      // Every fact from `gh`, never from the model: it is asked to judge, not to restate.
      title: detail.value.title,
      branch: detail.value.branch,
      authorLogin: detail.value.authorLogin,
      headSha,
      verdict: parsed.verdict,
      summary: parsed.summary,
      findings: parsed.findings,
      questions: parsed.questions,
      changedFiles: detail.value.changedFiles,
      oversized: detail.value.changedFiles > PR_FILE_SOFT_LIMIT,
      // Re-derived from the fresh read, never from the three-minute-old poll.
      postable: login.length > 0 && detail.value.authorLogin !== login,
      bot: botFindings,
      reviewedAt: now(),
      posted: this.store.get(slug, pull.number)?.posted ?? null,
      error: parsed.error,
    };
  }

  /**
   * Submits the review of one pull request, if every gate lets it: its remarks, as a comment review.
   *
   * Never a block and never an approval: both are its owner's answer on the card this run leaves.
   *
   * The sha is read **again** here, immediately before the write, and never taken from the review
   * that was just made: minutes passed while the model read the patch, and a push in that window
   * means the verdict is about a commit that is no longer what would merge.
   */
  private async postOne(entry: PullTarget, login: string): Promise<{ post: ReviewPost; draft: boolean } | null> {
    const review = this.store.get(entry.slug, entry.pull.number);
    if (review === undefined) {
      return null;
    }

    const fresh = await this.ports.readDetail(entry.slug, entry.pull.number);
    const existing = await this.ports.readReviews(entry.slug, entry.pull.number);
    const reviews = existing.value ?? [];

    const gate: GateInput = {
      writesEnabled: this.settings().reviewWritesEnabled,
      viewerLogin: login,
      dryRun: false,
      postable: review.postable,
      state: fresh.value?.state ?? 'UNKNOWN',
      isDraft: fresh.value?.isDraft ?? true,
      headMoved: fresh.value === null || fresh.value.headSha !== review.headSha,
      alreadyPostedAtHead: PullReviewService.alreadyPostedAtHead(reviews, login, review.headSha),
      humanBlockPresent: PullReviewService.humanBlockPresent(reviews, login),
      aborted: this.controller?.signal.aborted === true,
    };

    const draft = fresh.value?.isDraft ?? entry.pull.isDraft;
    const action = decideAction(review.verdict, review.findings.length, gate);
    if (action.kind === 'none') {
      // Not an error and not silence either: the row says which gate refused, because each one has
      // a different fix and "not posted" on its own sends the reader to the code.
      this.store.save({ ...review, error: review.error ?? action.reason });
      return { post: { kind: 'refused', reason: action.reason }, draft };
    }

    const { outcome, folded } = await this.submit(review, action.event, login, false);
    switch (outcome.kind) {
      case 'posted':
        return { post: { kind: 'posted', event: eventWord(action.event), url: outcome.url, folded }, draft };
      case 'failed':
        return { post: { kind: 'failed', message: outcome.message }, draft };
      case 'unknown':
        return { post: { kind: 'unknown', message: outcome.message }, draft };
    }
  }

  /**
   * One card per pull request this run reviewed, saying what happened or asking what to do.
   *
   * After the posting phase, so each card says whether its remarks were posted. Never throws: a
   * folder that refuses a card must not take the run's record down with it.
   */
  private async fileReviewCards(
    reviewed: readonly PullTarget[],
    posts: ReadonlyMap<string, { post: ReviewPost; draft: boolean }>,
    login: string,
  ): Promise<void> {
    const writesBlocked = !this.settings().reviewWritesEnabled
      ? 'Writing to GitHub is turned off in the settings'
      : login.length === 0
        ? 'gh is not signed in'
        : null;
    for (const entry of reviewed) {
      const review = this.store.get(entry.slug, entry.pull.number);
      if (review === undefined) {
        continue;
      }
      const posted = posts.get(reviewKey(entry.slug, entry.pull.number));
      await this.fileCard(
        reviewCard({
          review,
          post: posted?.post ?? { kind: 'refused', reason: 'The run stopped before this one was posted' },
          draft: posted?.draft ?? entry.pull.isDraft,
          writesBlocked,
          url: entry.pull.url,
          now: new Date(),
          nonce: nonce(),
        }),
      );
    }
  }

  /** The card of a single pull request asked for and left out for being too large to read honestly. */
  private async fileSkipped(repos: readonly RepoPulls[], projectId: string, number: number): Promise<void> {
    const repo = repos.find((entry) => entry.projectId === projectId);
    const pull = repo?.pulls.find((entry) => entry.number === number);
    if (repo?.slug == null || pull === undefined) {
      return;
    }
    await this.fileCard(
      skippedCard({
        slug: repo.slug,
        number,
        headSha: pull.headSha,
        authorLogin: pull.authorLogin,
        url: pull.url,
        reason: `It changes ${String(pull.changedFiles)} files, past what one review reads honestly, so it was not read in part`,
        now: new Date(),
        nonce: nonce(),
      }),
    );
  }

  /**
   * Writes one card, closing the open cards of the same pull request first.
   *
   * One open card per pull request: a newer review, or the answer to the previous card, replaces
   * what was said before, and two cards about one pull request would ask two questions of which
   * only the newest is about the head that matters.
   */
  private async fileCard(card: DecisionCard): Promise<void> {
    const pull = card.source.pull;
    if (pull === null) {
      return;
    }
    try {
      for (const previous of openCardsOf(this.ports.cards.open(), pull.slug, pull.number)) {
        await this.ports.cards.close(previous.id, 'A newer card about this pull request replaced it');
      }
      const written = await this.ports.cards.create(card);
      if (!written.ok) {
        console.warn(`[pull-review] ${written.message}`);
      }
    } catch (error) {
      console.warn(`[pull-review] could not file the card: ${String(error)}`);
    }
  }

  /**
   * Acts on the answer given to one of this review's cards, then says what came of it on a card.
   *
   * Only the closed answers the card offered, given in the Decisions tab: "Request changes" blocks
   * the merge on top of the remarks the run posted, "Approve" approves, "Post the remarks" (a card
   * written before the run posted them itself) posts them, and anything else does nothing. Each
   * re-checks every precondition at this moment, as a click on the row would, and is pinned to the
   * head the card was about: a head that moved since is a commit nobody reviewed, and nothing is
   * posted about it. A block or an approval given here is its owner's own gesture, made on the card
   * instead of on the row.
   */
  async answerCard(card: DecisionCard): Promise<void> {
    const pull = pullOfCard(card);
    const answer = card.answer;
    if (pull === null || answer === null || card.state !== 'answered' || answer.via !== 'dashboard') {
      return;
    }
    const text = answer.text.trim();
    if (!card.options.includes(text)) {
      return;
    }
    const event: ReviewEvent | null =
      text === REQUEST_CHANGES
        ? 'REQUEST_CHANGES'
        : text === POST_REMARKS
          ? 'COMMENT'
          : text === APPROVE
            ? 'APPROVE'
            : null;
    if (event === null) {
      return;
    }
    const review = this.store.get(pull.slug, pull.number);
    const outcome: AnswerOutcome =
      review === undefined || review.headSha !== pull.headSha
        ? { kind: 'replaced' }
        : await this.manualPost(review, event, true);
    await this.fileCard(followUpCard({ answered: card, pull, outcome, now: new Date(), nonce: nonce() }));
    this.push();
  }

  /**
   * One review event asked for by a person, on the row or on a card, with every gate re-checked.
   *
   * `pinned` is a card's: the comment it offered was about one commit, and is posted about that
   * commit or not at all. The row's comment and request-changes may land on a head that moved,
   * which changes nothing on the merge; an approval is pinned in every case, by `decideManual`.
   *
   * A block or an approval of a head whose remarks are already on the pull request follows them
   * up rather than repeating them (`buildFollowUpBody`). Whether they are is read off GitHub, not
   * off the store: the pull request is the only authority on what has been said.
   */
  private async manualPost(review: PullReview, event: ReviewEvent, pinned: boolean): Promise<AnswerOutcome> {
    const login = await this.ports.viewerLogin();
    this.writesBlocked = login.length === 0 ? 'gh is not signed in' : null;

    const fresh = await this.ports.readDetail(review.slug, review.number);
    if (fresh.value === null) {
      return { kind: 'refused', reason: fresh.error ?? 'Could not read the pull request' };
    }
    const existing = await this.ports.readReviews(review.slug, review.number);
    const reviews = existing.value ?? [];
    const liveSha = fresh.value.headSha;
    const current = liveSha.length > 0 && liveSha === review.headSha;

    const remarksOut = PullReviewService.alreadyPostedAtHead(reviews, login, review.headSha);
    const action = decideManual(event, {
      writesEnabled: this.settings().reviewWritesEnabled,
      viewerLogin: login,
      dryRun: false,
      postable: review.postable,
      state: fresh.value.state,
      isDraft: fresh.value.isDraft,
      headMoved: pinned && !current,
      alreadyPostedAtHead:
        event === 'APPROVE'
          ? false
          : event === 'REQUEST_CHANGES'
            ? PullReviewService.alreadyBlockedAtHead(reviews, login, review.headSha)
            : remarksOut,
      humanBlockPresent: event === 'REQUEST_CHANGES' && PullReviewService.humanBlockPresent(reviews, login),
      aborted: false,
      reviewIsCurrent: current,
    });
    if (action.kind === 'none') {
      return (event === 'APPROVE' || pinned) && liveSha.length > 0 && !current
        ? { kind: 'moved', reviewed: review.headSha, live: liveSha }
        : { kind: 'refused', reason: action.reason };
    }

    const { outcome, folded } = await this.submit(review, action.event, login, remarksOut);
    switch (outcome.kind) {
      case 'posted':
        return { kind: 'posted', event: eventWord(action.event), url: outcome.url, folded };
      case 'failed':
        return { kind: 'failed', message: outcome.message };
      case 'unknown':
        return { kind: 'unknown', message: outcome.message };
    }
  }

  /**
   * The write itself, shared by the run, the three buttons and the cards.
   *
   * One request carries the body, the state and every comment on a line. When GitHub refuses it with
   * a 422 and some remarks were on lines, it is sent ONCE more with every remark in the body: a 422
   * is a refusal that created nothing, so the second call cannot post twice, and the likeliest cause
   * is a line GitHub would not resolve, which the folded version no longer names. A refusal for any
   * other reason simply comes back the same way, one call later. A timeout is never retried.
   *
   * `remarksOut` says the remarks of this head are already on the pull request: a block or an
   * approval then goes alone, with a short body and no line comment, instead of saying it all twice.
   */
  private async submit(
    review: PullReview,
    event: ReviewEvent,
    login: string,
    remarksOut: boolean,
  ): Promise<{ outcome: WriteOutcome; folded: boolean }> {
    let outcome: WriteOutcome;
    let folded = false;
    if (remarksOut && event !== 'COMMENT') {
      outcome = await this.send(
        review,
        buildReviewPayload({
          headSha: review.headSha,
          event,
          body: buildFollowUpBody({ event, findings: review.findings, headSha: review.headSha }),
          comments: [],
        }),
      );
    } else {
      outcome = await this.post(review, event, review.findings);
      if (outcome.kind === 'failed' && outcome.status === 422 && review.findings.some(isPlaced)) {
        folded = true;
        outcome = await this.post(review, event, foldIntoBody(review.findings));
      }
    }

    if (outcome.kind === 'posted') {
      this.store.save({
        ...review,
        posted: {
          at: now(),
          headSha: review.headSha,
          event: eventWord(event),
          url: outcome.url,
          reviewId: outcome.reviewId,
        },
        error: folded ? FOLDED_NOTE : null,
      });
    } else {
      /*
       * A timeout says the request MAY have reached GitHub, so the row says exactly that and nothing
       * is retried. Retrying a timed-out review is how the same blocking comment gets posted twice
       * on somebody's pull request, and the next run resolves it for free by reading the marker back.
       */
      this.store.save({
        ...review,
        error:
          outcome.kind === 'unknown'
            ? `${outcome.message}. Check the pull request on GitHub before running again.`
            : outcome.message,
      });
    }
    await this.store.write();
    this.push();
    // `login` is unused past the gate, and kept in the signature so a caller cannot forget it exists.
    void login;
    return { outcome, folded };
  }

  /** One request: the body and the line comments of these findings, written to a file, then sent. */
  private async post(
    review: PullReview,
    event: ReviewEvent,
    findings: readonly PullFinding[],
  ): Promise<WriteOutcome> {
    const workspaceRoot = this.settings().workspaceRoot;
    return this.send(
      review,
      buildReviewPayload({
        headSha: review.headSha,
        event,
        body: buildReviewBody({
          summary: review.summary,
          findings,
          headSha: review.headSha,
          workspaceRoot,
          carriedOver: [],
        }),
        comments: buildInlineComments(findings, workspaceRoot),
      }),
    );
  }

  /** One request, written to a file and sent: the body never travels as an argument. */
  private async send(review: PullReview, payload: ReviewPayload): Promise<WriteOutcome> {
    const payloadPath = await this.ports.writePayload(review.slug, review.number, review.headSha, payload);
    return this.ports.submitReview({ slug: review.slug, number: review.number, payloadPath });
  }

  /**
   * One of the three review events, asked for by hand.
   *
   * The same gates as a run, minus the verdict, plus one for `APPROVE`: approving is what unblocks a
   * merge, so it refuses unless the stored review is about the head that is live **right now**, and
   * the refusal names both shas rather than saying no.
   */
  async submitManual(
    slug: string,
    number: number,
    event: ReviewEvent,
  ): Promise<PullReviewState> {
    const review = this.store.get(slug, number);
    if (review === undefined) {
      this.error = 'Nothing has reviewed this pull request yet';
      return this.push();
    }

    const result = await this.manualPost(review, event, false);
    this.error =
      result.kind === 'refused'
        ? result.reason
        : result.kind === 'moved'
          ? `Reviewed ${result.reviewed.slice(0, 7)}, the head is now ${result.live.slice(0, 7)}. Review it again.`
          : null;
    return this.push();
  }

  /**
   * Approves a pull request this app has not reviewed, or not at its current head.
   *
   * The reader's own judgement, made on GitHub or in a workspace, saved the trip back to the
   * browser. Nothing is stored: there is no review of ours to attach it to, and the next poll shows
   * the approval in the review pill like one given on GitHub. The body is empty, so no marker is
   * posted and a later run is not told this head was reviewed by the app, because it was not.
   *
   * `seenHeadSha` is the head the list showed. The approval is pinned to it and refused if the pull
   * request has moved since: approving a commit nobody has looked at is the one outcome to rule out.
   */
  async approveDirectly(
    slug: string,
    number: number,
    seenHeadSha: string,
  ): Promise<{ ok: boolean; message: string }> {
    const login = await this.ports.viewerLogin();
    this.writesBlocked = login.length === 0 ? 'gh is not signed in' : null;
    const fresh = await this.ports.readDetail(slug, number);
    if (fresh.value === null) {
      return { ok: false, message: fresh.error ?? 'Could not read the pull request' };
    }
    const detail = fresh.value;
    const action = decideDirectApprove({
      writesEnabled: this.settings().reviewWritesEnabled,
      viewerLogin: login,
      dryRun: false,
      postable: !sameLogin(detail.authorLogin, login),
      state: detail.state,
      isDraft: detail.isDraft,
      headMoved: detail.headSha.toLowerCase() !== seenHeadSha.toLowerCase(),
      alreadyPostedAtHead: false,
      humanBlockPresent: false,
      aborted: false,
    });
    if (action.kind === 'none') {
      return { ok: false, message: action.reason };
    }

    const payloadPath = await this.ports.writePayload(
      slug,
      number,
      detail.headSha,
      buildReviewPayload({ headSha: detail.headSha, event: 'APPROVE', body: '', comments: [] }),
    );
    const outcome = await this.ports.submitReview({ slug, number, payloadPath });
    switch (outcome.kind) {
      case 'posted':
        return { ok: true, message: `Approved #${number} at ${detail.headSha.slice(0, 7)}` };
      case 'unknown':
        // Never retried, for the reason `submit` records: a timed-out write may have landed.
        return { ok: false, message: `${outcome.message}. Check #${number} on GitHub before trying again.` };
      case 'failed':
        return { ok: false, message: outcome.message };
    }
  }

  /**
   * Whether a body of ours is already on the pull request for this exact sha.
   *
   * The second half of idempotency, and the one that survives `pull-reviews.json` being deleted,
   * hand-edited, or left on another machine: the pull request is the only authority on what has
   * actually been said out loud.
   */
  static alreadyPostedAtHead(reviews: readonly ExistingReview[], login: string, headSha: string): boolean {
    return reviews.some(
      (review) => review.authorLogin === login && readMarkerSha(review.body) === headSha.toLowerCase(),
    );
  }

  /**
   * Whether a block of ours is already on the pull request for this exact sha.
   *
   * Separate from `alreadyPostedAtHead`, which the remarks a run posted already make true: those
   * must not stop their owner from then blocking the same commit, and a second block must not land
   * on top of the first.
   */
  static alreadyBlockedAtHead(reviews: readonly ExistingReview[], login: string, headSha: string): boolean {
    return reviews.some(
      (review) =>
        review.authorLogin === login &&
        review.state === 'CHANGES_REQUESTED' &&
        readMarkerSha(review.body) === headSha.toLowerCase(),
    );
  }

  /**
   * Whether the user has blocked this pull request by hand.
   *
   * A `CHANGES_REQUESTED` of theirs carrying **no** marker of ours. The agent never stacks a second,
   * machine-written block under one its owner wrote and is already discussing.
   */
  static humanBlockPresent(reviews: readonly ExistingReview[], login: string): boolean {
    return reviews.some(
      (review) =>
        review.authorLogin === login &&
        review.state === 'CHANGES_REQUESTED' &&
        readMarkerSha(review.body) === null,
    );
  }

  /**
   * Retracts a review this app posted.
   *
   * Dismisses it, which is what unblocks the merge, **and** replaces its body, which is what a reader
   * of the thread sees. Neither half is enough alone, so they are one gesture, and the honest label
   * for it is "retract" rather than "delete": a submitted GitHub review cannot be deleted, the text
   * stays in the timeline marked as dismissed, and it is already in everybody's inbox.
   *
   * The stored row keeps `posted` pointing at the same review id afterwards, with its own note: what
   * happened, happened, and a row that forgot it had spoken would let the next run speak again.
   */
  async retract(slug: string, number: number): Promise<PullReviewState> {
    const review = this.store.get(slug, number);
    if (review?.posted == null) {
      this.error = 'Nothing was posted about this pull request';
      return this.push();
    }

    const note = `Retracted: this review was posted in error.${'\n'}`;
    const path = await this.ports.writeBody(slug, number, review.headSha, note);
    const outcome = await this.ports.retract({
      slug,
      number,
      reviewId: review.posted.reviewId,
      // A comment review holds no state to dismiss, and GitHub refuses to dismiss one: replacing
      // its body is the whole of what can be undone.
      dismiss: review.posted.event !== 'comment',
      reason: 'Posted in error',
      replacementPath: path,
    });

    this.error = outcome.kind === 'posted' ? null : outcome.message;
    this.store.save({
      ...review,
      error: outcome.kind === 'posted' ? 'Retracted on GitHub' : review.error,
    });
    await this.store.write();
    return this.push();
  }

  /**
   * What one stored review posts, or posted, or empty when there is none. What the tab asks for by
   * key: the body, then each comment under the line it goes on.
   */
  bodyOf(slug: string, number: number): string {
    const review = this.store.get(slug, number);
    return review === undefined
      ? ''
      : describePost(this.bodyFor(review), buildInlineComments(review.findings, this.settings().workspaceRoot));
  }

  /** The body a review would post, or has posted. Built here so the tab can show it before it exists. */
  bodyFor(review: PullReview): string {
    return buildReviewBody({
      summary: review.summary,
      findings: review.findings,
      headSha: review.headSha,
      workspaceRoot: this.settings().workspaceRoot,
      carriedOver: [],
    });
  }

  private advance(step: {
    phase?: PullReviewProgress['phase'];
    detail?: string;
    counts?: boolean;
    done?: number;
  }): void {
    if (this.progress === null) {
      return;
    }
    this.progress = {
      ...this.progress,
      phase: step.phase ?? this.progress.phase,
      // An empty detail keeps whatever was showing: an event that says nothing new must not blank
      // the one line the user is reading.
      detail: step.detail !== undefined && step.detail.length > 0 ? step.detail : this.progress.detail,
      steps: this.progress.steps + (step.counts === true ? 1 : 0),
      done: step.done ?? this.progress.done,
    };
    this.push();
  }

  private push(): PullReviewState {
    const state = this.state();
    this.onChange(state);
    return state;
  }
}

function now(): string {
  return new Date().toISOString();
}

/** The stored and displayed word for a review event. */
function eventWord(event: ReviewEvent): 'request-changes' | 'comment' | 'approve' {
  return event === 'REQUEST_CHANGES' ? 'request-changes' : event === 'APPROVE' ? 'approve' : 'comment';
}

/** Keeps two cards minted in the same millisecond apart. Not a secret, only a tiebreaker. */
function nonce(): string {
  return Math.random().toString(36).slice(2, 6);
}

/** What a row says once a 422 sent the remarks back into the body and that second post landed. */
const FOLDED_NOTE = 'GitHub refused the remarks on their lines, so they were posted in the body';
