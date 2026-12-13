import { join } from 'node:path';
import type { AppSettings, PullRequest, RepoPulls } from '../src/shared/contracts.js';
import { closeCard, type DecisionCard, type DecisionResult } from '../src/shared/decisions.js';
import type { ReviewPayload } from '../src/main/review/review-body.js';
import type { WriteOutcome } from '../src/main/github/gh-write.js';
import type { ExistingReview, PullDetail } from '../src/main/github/gh-review-read.js';
import { DEFAULT_SETTINGS } from '../src/main/store/settings-store.js';
import { PullReviewService } from '../src/main/review/review-service.js';

/*
 * The pull request review service with every port a fake, shared by the suites that drive it.
 *
 * Not a test file (Vitest only collects `*.test.ts`). A suite using it mocks `electron` so that
 * `app.getPath` answers `process.env.OXUM_TEST_USER_DATA`, a temporary folder it creates: the store
 * writes `pull-reviews.json` there and nowhere else. Nothing here can reach GitHub: the only write
 * port is `submitReview`, and it answers from the list of outcomes the suite hands in. A review it
 * answers as posted is then listed by `readReviews`, as GitHub would list it, so a second write
 * sees what the first one said.
 */

export const WORKSPACE = 'C:/Users/dev/hubfolder';
export const HEAD = 'c'.repeat(40);

export const PATCH = [
  'diff --git a/src/list.ts b/src/list.ts',
  'index 1111111..2222222 100644',
  '--- a/src/list.ts',
  '+++ b/src/list.ts',
  '@@ -10,3 +10,4 @@ export class List {',
  '   const a = 1;',
  '-  const b = 2;',
  '+  const c = 3;',
  '+  const d = 4;',
  '   return a;',
  '@@ -40,2 +41,2 @@ export class List {',
  '   first();',
  '-  second();',
  '+  third();',
  'diff --git a/src/other.ts b/src/other.ts',
  'new file mode 100644',
  '--- /dev/null',
  '+++ b/src/other.ts',
  '@@ -0,0 +1,2 @@',
  '+one',
  '+two',
  'diff --git a/src/gone.ts b/src/gone.ts',
  'deleted file mode 100644',
  '--- a/src/gone.ts',
  '+++ /dev/null',
  '@@ -1,2 +0,0 @@',
  '-x',
  '-y',
  '',
].join('\n');

export function pull(over: Partial<PullRequest> = {}): PullRequest {
  return {
    number: 7,
    title: 'Add a list',
    url: 'https://github.com/octo/demo/pull/7',
    branch: 'PROJ-1-list',
    authorLogin: 'octo-author',
    isDraft: false,
    review: 'review-required',
    checks: 'passing',
    passed: 1,
    failed: 0,
    pending: 0,
    isAuthor: false,
    isReviewer: true,
    createdAt: '2026-12-01T08:00:00Z',
    updatedAt: '2026-12-01T08:00:00Z',
    headSha: HEAD,
    changedFiles: 3,
    ...over,
  };
}

/** The Decisions folder, in memory, with the same refusals as the real one. */
export class FakeCards {
  readonly all: DecisionCard[] = [];

  open(): readonly DecisionCard[] {
    return this.all.filter((card) => card.state === 'open');
  }

  async create(card: DecisionCard): Promise<DecisionResult> {
    if (this.all.some((entry) => entry.id === card.id)) {
      return { ok: false, message: 'A card with that id is already in the folder' };
    }
    this.all.push(card);
    return { ok: true, message: `Created: ${card.title}` };
  }

  async close(id: string, reason: string): Promise<DecisionResult> {
    const index = this.all.findIndex((entry) => entry.id === id);
    const card = this.all[index];
    const next = card === undefined ? null : closeCard(card, reason, '2026-12-02T10:00:00.000Z');
    if (next === null) {
      return { ok: false, message: 'not open' };
    }
    this.all[index] = next;
    return { ok: true, message: 'Closed' };
  }
}

export interface HarnessOptions {
  readonly answer: object;
  readonly outcomes?: WriteOutcome[];
  readonly settings?: Partial<AppSettings>;
  readonly login?: string;
  readonly pull?: Partial<PullRequest>;
  readonly detail?: Partial<PullDetail>;
  /** Reviews already on the pull request before the run, such as a block written by hand. */
  readonly reviews?: ExistingReview[];
}

export interface Harness {
  readonly service: PullReviewService;
  readonly payloads: ReviewPayload[];
  readonly cards: FakeCards;
  /** What `readDetail` answers from now on, to move the head or close the pull request. */
  readonly live: { detail: PullDetail };
  /** What `readReviews` answers: the reviews handed in, then every one posted since. */
  readonly reviews: ExistingReview[];
  /** Every retraction asked of GitHub, with whether it dismissed the review's state. */
  readonly retractions: { reviewId: number; dismiss: boolean }[];
}

export function harness(options: HarnessOptions): Harness {
  const payloads: ReviewPayload[] = [];
  const outcomes = [...(options.outcomes ?? [])];
  const reviews: ExistingReview[] = [...(options.reviews ?? [])];
  const retractions: { reviewId: number; dismiss: boolean }[] = [];
  const login = options.login ?? 'octo-me';
  const cards = new FakeCards();
  const settings: AppSettings = {
    ...DEFAULT_SETTINGS,
    reviewWritesEnabled: true,
    workspaceRoot: WORKSPACE,
    ...options.settings,
  };
  const listed = pull(options.pull);
  const repos: RepoPulls[] = [
    { projectId: 'demo', label: 'demo', slug: 'octo/demo', pulls: [listed], checkedAt: '2026-12-01T08:00:00Z', error: null },
  ];
  const live = {
    detail: {
      number: listed.number,
      title: listed.title,
      body: '',
      branch: listed.branch,
      baseRef: 'main',
      headSha: listed.headSha,
      baseSha: 'b'.repeat(40),
      authorLogin: listed.authorLogin,
      isDraft: listed.isDraft,
      state: 'OPEN',
      changedFiles: listed.changedFiles,
      ...options.detail,
    } satisfies PullDetail,
  };
  const folder = process.env['OXUM_TEST_USER_DATA'] ?? '';
  const service = new PullReviewService(
    () => settings,
    () => repos,
    () => null,
    {
      readDetail: async () => ({ value: { ...live.detail }, error: null }),
      readPatch: async () => ({ value: PATCH, error: null }),
      readBotFindings: async () => ({ value: [], error: null }),
      readReviews: async () => ({ value: [...reviews], error: null }),
      patchPaths: () => ['src/list.ts', 'src/other.ts', 'src/gone.ts'],
      runAgent: async () => ({ ok: true, answer: JSON.stringify(options.answer), error: null }),
      viewerLogin: async () => login,
      writeBody: async () => join(folder, 'body.md'),
      writePayload: async (_slug, _number, _sha, payload) => {
        payloads.push(payload);
        return join(folder, `payload-${String(payloads.length)}.json`);
      },
      retract: async (input) => {
        retractions.push({ reviewId: input.reviewId, dismiss: input.dismiss });
        return { kind: 'posted', reviewId: input.reviewId, url: '' };
      },
      submitReview: async () => {
        const outcome = outcomes.shift() ?? { kind: 'failed', message: 'no more outcomes' };
        const sent = payloads[payloads.length - 1];
        if (outcome.kind === 'posted' && sent !== undefined) {
          const state = sent.event === 'REQUEST_CHANGES' ? 'CHANGES_REQUESTED' : sent.event === 'APPROVE' ? 'APPROVED' : 'COMMENTED';
          reviews.push({ authorLogin: login, state, body: sent.body, submittedAt: '2026-12-02T10:00:00Z' });
        }
        return outcome;
      },
      cards: {
        open: () => cards.open(),
        create: async (card) => cards.create(card),
        close: async (id, reason) => cards.close(id, reason),
      },
    },
    () => undefined,
  );
  return { service, payloads, cards, live, reviews, retractions };
}
