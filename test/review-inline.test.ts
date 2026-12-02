import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppSettings, PullFinding, PullRequest, RepoPulls } from '../src/shared/contracts.js';
import { annotatePatch, commentableRanges, hunkHolding } from '../src/main/review/review-diff.js';
import { parseReview } from '../src/main/review/review-parse.js';
import {
  buildInlineComments,
  buildReviewBody,
  buildReviewPayload,
  describePost,
  type ReviewPayload,
} from '../src/main/review/review-body.js';
import { classify, type WriteOutcome } from '../src/main/github/gh-write.js';
import { MAX_SUGGESTION_LINES } from '../src/main/review/review-limits.js';

/*
 * The review's remarks on the lines of the diff.
 *
 * GitHub refuses the WHOLE review when one comment names a line its diff does not show, so the
 * three things pinned here are the ones that decide what reaches it: which lines a comment may
 * name, which findings are placed on them, and what the single request carries.
 */

const { root } = vi.hoisted(() => ({ root: { path: '' } }));
vi.mock('electron', () => ({ app: { getPath: () => root.path } }));

const { DEFAULT_SETTINGS } = await import('../src/main/store/settings-store.js');
const { PullReviewService } = await import('../src/main/review/review-service.js');

const WORKSPACE = 'C:/Users/dev/hubfolder';

const PATCH = [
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

describe('commentableRanges', () => {
  it('reads the new-file lines each hunk shows, and none of a deleted file', () => {
    const ranges = commentableRanges(PATCH);
    expect(ranges.get('src/list.ts')).toEqual([
      { start: 10, end: 13 },
      { start: 41, end: 42 },
    ]);
    expect(ranges.get('src/other.ts')).toEqual([{ start: 1, end: 2 }]);
    expect(ranges.has('src/gone.ts')).toBe(false);
  });

  it('takes a deleted line that starts with "-- " for content, not for the next file header', () => {
    const sql = [
      'diff --git a/db/a.sql b/db/a.sql',
      '--- a/db/a.sql',
      '+++ b/db/a.sql',
      '@@ -1,2 +1,1 @@',
      '--- an old comment',
      ' select 1;',
      'diff --git a/db/b.sql b/db/b.sql',
      '--- a/db/b.sql',
      '+++ b/db/b.sql',
      '@@ -5,1 +5,1 @@',
      '-old',
      '+new',
    ].join('\n');
    const ranges = commentableRanges(sql);
    expect(ranges.get('db/a.sql')).toEqual([{ start: 1, end: 1 }]);
    expect(ranges.get('db/b.sql')).toEqual([{ start: 5, end: 5 }]);
  });

  it('reads a patch whose lines end in CRLF', () => {
    expect(commentableRanges(PATCH.replace(/\n/g, '\r\n')).get('src/list.ts')).toHaveLength(2);
  });

  it('holds a range only when one hunk shows all of it', () => {
    const ranges = commentableRanges(PATCH);
    expect(hunkHolding(ranges, 'src/list.ts', 11, 13)).not.toBeNull();
    // Lines 13 and 41 are both shown, but by two hunks: the gap between them is code nobody saw.
    expect(hunkHolding(ranges, 'src/list.ts', 13, 41)).toBeNull();
    expect(hunkHolding(ranges, 'src/list.ts', 20, 20)).toBeNull();
  });
});

describe('annotatePatch', () => {
  const lines = annotatePatch(PATCH).split('\n');

  it('numbers every added and unchanged line with its line in the NEW file', () => {
    expect(lines).toContain('   10 |    const a = 1;');
    expect(lines).toContain('   11 | +  const c = 3;');
    expect(lines).toContain('   13 |    return a;');
    expect(lines).toContain('   42 | +  third();');
    expect(lines).toContain('    1 | +one');
  });

  it('leaves a deleted line visible and unnumbered, since nothing can be said on it', () => {
    expect(lines).toContain('      | -  const b = 2;');
    expect(lines).toContain('      | -x');
  });

  it('leaves the headers exactly as git printed them', () => {
    expect(lines).toContain('+++ b/src/list.ts');
    expect(lines).toContain('@@ -10,3 +10,4 @@ export class List {');
  });
});

describe('parseReview, placing a finding', () => {
  const changedPaths = ['src/list.ts', 'src/other.ts'];
  const commentable = commentableRanges(PATCH);
  const one = (finding: Record<string, unknown>): PullFinding | undefined =>
    parseReview({
      answer: JSON.stringify({ verdict: 'comment', summary: '', findings: [{ path: 'src/list.ts', body: 'x', ...finding }] }),
      changedPaths,
      commentable,
    }).findings[0];

  it('places a finding whose line the diff shows', () => {
    expect(one({ line: 12 })).toMatchObject({ line: 12, startLine: null, inline: true });
  });

  it('keeps in the body a finding whose line the diff does not show', () => {
    expect(one({ line: 20 })).toMatchObject({ line: 20, inline: false });
    expect(one({ line: null })).toMatchObject({ line: null, inline: false });
  });

  it('places a range only inside one hunk, and keeps a range across two in the body', () => {
    expect(one({ startLine: 10, line: 12 })).toMatchObject({ startLine: 10, line: 12, inline: true });
    expect(one({ startLine: 13, line: 41 })).toMatchObject({ inline: false });
  });

  it('reads a start equal to the line as one line, and a start past it as unplaceable', () => {
    expect(one({ startLine: 12, line: 12 })).toMatchObject({ startLine: null, inline: true });
    expect(one({ startLine: 13, line: 11 })).toMatchObject({ startLine: null, inline: false });
  });

  it('keeps an exact suggestion on a placed finding, without its trailing line break', () => {
    expect(one({ line: 12, suggestion: '  const d = 5;\n' })?.suggestion).toBe('  const d = 5;');
  });

  it('drops a suggestion that would break its block, delete lines, or stop being small', () => {
    expect(one({ line: 12, suggestion: 'a\n```\nb' })?.suggestion).toBeNull();
    expect(one({ line: 12, suggestion: '   ' })?.suggestion).toBeNull();
    const long = Array.from({ length: MAX_SUGGESTION_LINES + 1 }, (_, index) => `line ${String(index)}`).join('\n');
    expect(one({ line: 12, suggestion: long })?.suggestion).toBeNull();
    // The remark itself stays on its line: only the one-click fix goes.
    expect(one({ line: 12, suggestion: 'a\n```\nb' })?.inline).toBe(true);
  });

  it('never keeps a suggestion on a finding that stays in the body', () => {
    expect(one({ line: 20, suggestion: 'fixed' })?.suggestion).toBeNull();
  });

  it('places nothing when no hunks are known', () => {
    const parsed = parseReview({
      answer: JSON.stringify({ verdict: 'comment', summary: '', findings: [{ path: 'src/list.ts', line: 12, body: 'x' }] }),
      changedPaths,
    });
    expect(parsed.findings[0]?.inline).toBe(false);
  });

  it('reads the questions the run could not answer, trimmed and de-duplicated', () => {
    const parsed = parseReview({
      answer: JSON.stringify({ verdict: 'comment', summary: '', findings: [], questions: [' Is the cap intended? ', 'Is the cap intended?', 3, ''] }),
      changedPaths,
    });
    expect(parsed.questions).toEqual(['Is the cap intended?']);
  });
});

function finding(over: Partial<PullFinding> = {}): PullFinding {
  return {
    id: 'F-1111',
    path: 'src/list.ts',
    line: 12,
    startLine: null,
    blocking: true,
    body: 'Coerces the value.',
    inline: true,
    suggestion: null,
    ...over,
  };
}

describe('the comments on the lines', () => {
  it('scrubs and escapes a comment like the body, since it is model text reaching GitHub', () => {
    const [comment] = buildInlineComments(
      [finding({ body: 'See C:\\Users\\dev\\hubfolder\\notes.md <!-- forged -->' })],
      WORKSPACE,
    );
    expect(comment?.body).not.toMatch(/[A-Za-z]:[\\/]/);
    expect(comment?.body).not.toContain('hubfolder');
    expect(comment?.body).not.toContain('<!--');
    expect(comment?.body).toContain('[F-1111]');
  });

  it('names the new-file side, and a range only when there is one', () => {
    const [single] = buildInlineComments([finding()], WORKSPACE);
    expect(single).toMatchObject({ path: 'src/list.ts', line: 12, side: 'RIGHT' });
    expect(single).not.toHaveProperty('start_line');
    const [range] = buildInlineComments([finding({ startLine: 10 })], WORKSPACE);
    expect(range).toMatchObject({ start_line: 10, start_side: 'RIGHT', line: 12, side: 'RIGHT' });
  });

  it('posts a suggestion block, and drops one that cleaning would have changed', () => {
    const [kept] = buildInlineComments([finding({ suggestion: '  const d = 5;' })], WORKSPACE);
    expect(kept?.body).toContain('```suggestion\n  const d = 5;\n```');
    // Rewriting a path to <path> inside the block would be a one-click fix that breaks the file.
    const [dropped] = buildInlineComments([finding({ suggestion: "load('C:/data/file.json');" })], WORKSPACE);
    expect(dropped?.body).not.toContain('```suggestion');
    expect(dropped?.body).toContain('Coerces the value.');
  });

  it('leaves a finding that is not placed to the body', () => {
    expect(buildInlineComments([finding({ inline: false })], WORKSPACE)).toEqual([]);
  });

  it('does not repeat a placed remark in the body, but names it there', () => {
    const body = buildReviewBody({
      summary: 'Summary.',
      findings: [finding(), finding({ id: 'F-2222', inline: false, line: null, body: 'Split it.', blocking: false })],
      headSha: 'a'.repeat(40),
      workspaceRoot: WORKSPACE,
      carriedOver: [],
    });
    expect(body).not.toContain('Coerces the value.');
    expect(body).toContain('On the changed lines: F-1111 (blocking).');
    expect(body).toContain('Split it.');
    expect(body).toContain('<!-- review-sha: ');
  });

  it('carries text, state, commit and comments in one request, and no empty comment list', () => {
    const comments = buildInlineComments([finding()], WORKSPACE);
    expect(buildReviewPayload({ headSha: 'a'.repeat(40), event: 'REQUEST_CHANGES', body: 'B', comments })).toEqual({
      commit_id: 'a'.repeat(40),
      event: 'REQUEST_CHANGES',
      body: 'B',
      comments,
    });
    expect(buildReviewPayload({ headSha: 'b', event: 'APPROVE', body: '', comments: [] })).not.toHaveProperty('comments');
  });

  it('shows what goes on the lines under what goes in the body', () => {
    const text = describePost('Body.\n', buildInlineComments([finding({ startLine: 10 })], WORKSPACE));
    expect(text).toContain('On src/list.ts:10-12');
  });
});

describe('classify', () => {
  it('keeps the 422 status and the reasons GitHub listed', () => {
    const outcome = classify({
      stdout: JSON.stringify({ message: 'Unprocessable Entity', errors: ['Line could not be resolved'] }),
      stderr: 'gh: Unprocessable Entity (HTTP 422)',
    });
    expect(outcome).toEqual({ kind: 'failed', message: 'Unprocessable Entity: Line could not be resolved', status: 422 });
  });

  it('reads a killed call as unknown, never as a refusal', () => {
    expect(classify({ killed: true }).kind).toBe('unknown');
  });
});

/* ------------------------------------------------------------------ *
 * The service, with every port a fake
 * ------------------------------------------------------------------ */

const HEAD = 'c'.repeat(40);

function pull(): PullRequest {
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
  };
}

function repos(): RepoPulls[] {
  return [{ projectId: 'demo', label: 'demo', slug: 'octo/demo', pulls: [pull()], checkedAt: '2026-12-01T08:00:00Z', error: null }];
}

interface Harness {
  readonly service: InstanceType<typeof PullReviewService>;
  readonly payloads: ReviewPayload[];
}

function harness(answer: object, outcomes: WriteOutcome[]): Harness {
  const payloads: ReviewPayload[] = [];
  const settings: AppSettings = { ...DEFAULT_SETTINGS, reviewWritesEnabled: true, workspaceRoot: WORKSPACE };
  const service = new PullReviewService(
    () => settings,
    repos,
    () => null,
    {
      readDetail: async () => ({
        value: {
          number: 7,
          title: 'Add a list',
          body: '',
          branch: 'PROJ-1-list',
          baseRef: 'main',
          headSha: HEAD,
          baseSha: 'b'.repeat(40),
          authorLogin: 'octo-author',
          isDraft: false,
          state: 'OPEN',
          changedFiles: 3,
        },
        error: null,
      }),
      readPatch: async () => ({ value: PATCH, error: null }),
      readBotFindings: async () => ({ value: [], error: null }),
      readReviews: async () => ({ value: [], error: null }),
      patchPaths: () => ['src/list.ts', 'src/other.ts', 'src/gone.ts'],
      runAgent: async () => ({ ok: true, answer: JSON.stringify(answer), error: null }),
      viewerLogin: async () => 'octo-me',
      writeBody: async () => join(root.path, 'body.md'),
      writePayload: async (_slug, _number, _sha, payload) => {
        payloads.push(payload);
        return join(root.path, `payload-${String(payloads.length)}.json`);
      },
      retract: async () => ({ kind: 'failed', message: 'not in this test' }),
      submitReview: async () => outcomes.shift() ?? { kind: 'failed', message: 'no more outcomes' },
    },
    () => undefined,
  );
  return { service, payloads };
}

const BLOCKING_ANSWER = {
  verdict: 'request-changes',
  summary: 'One thing to fix.',
  findings: [
    { path: 'src/list.ts', line: 12, title: 'Wrong value', blocking: true, body: 'The value is wrong.' },
    { path: 'src/list.ts', line: 30, title: 'Elsewhere', blocking: false, body: 'Outside the diff.' },
  ],
};

describe('PullReviewService posting', () => {
  beforeEach(async () => {
    root.path = await mkdtemp(join(tmpdir(), 'oxum-review-inline-'));
  });
  afterEach(async () => {
    await rm(root.path, { recursive: true, force: true });
  });

  it('posts a blocking review in ONE request, its placed remark on the line and the rest in the body', async () => {
    const { service, payloads } = harness(BLOCKING_ANSWER, [{ kind: 'posted', reviewId: 1, url: 'https://github.com/octo/demo/pull/7#r1' }]);
    await service.run({ kind: 'pull', projectId: 'demo', number: 7 });
    expect(payloads).toHaveLength(1);
    const [payload] = payloads;
    expect(payload).toMatchObject({ commit_id: HEAD, event: 'REQUEST_CHANGES' });
    expect(payload?.comments).toEqual([expect.objectContaining({ path: 'src/list.ts', line: 12, side: 'RIGHT' })]);
    expect(payload?.body).toContain('Outside the diff.');
    expect(payload?.body).not.toContain('The value is wrong.');
    expect(payload?.body).toContain(`<!-- review-sha: ${HEAD} -->`);
    expect(service.state().reviews['octo/demo#7']?.posted?.reviewId).toBe(1);
  });

  it('retries ONCE with every remark in the body when GitHub refuses the lines with a 422', async () => {
    const { service, payloads } = harness(BLOCKING_ANSWER, [
      { kind: 'failed', message: 'Unprocessable Entity: Line could not be resolved', status: 422 },
      { kind: 'posted', reviewId: 2, url: '' },
    ]);
    await service.run({ kind: 'pull', projectId: 'demo', number: 7 });
    expect(payloads).toHaveLength(2);
    expect(payloads[1]).not.toHaveProperty('comments');
    expect(payloads[1]?.body).toContain('The value is wrong.');
    expect(payloads[1]?.body).toContain('Outside the diff.');
    const stored = service.state().reviews['octo/demo#7'];
    expect(stored?.posted?.reviewId).toBe(2);
    expect(stored?.error).toContain('posted in the body');
  });

  it('does not retry a 422 when nothing was on a line, nor a call that timed out', async () => {
    const nothingPlaced = {
      ...BLOCKING_ANSWER,
      findings: [{ path: '', line: null, title: 'Whole', blocking: true, body: 'Split it.' }],
    };
    const refused = harness(nothingPlaced, [{ kind: 'failed', message: 'Unprocessable Entity', status: 422 }]);
    await refused.service.run({ kind: 'pull', projectId: 'demo', number: 7 });
    expect(refused.payloads).toHaveLength(1);

    const timedOut = harness(BLOCKING_ANSWER, [{ kind: 'unknown', message: 'The call timed out: it may have reached GitHub' }]);
    await timedOut.service.run({ kind: 'pull', projectId: 'demo', number: 7 });
    expect(timedOut.payloads).toHaveLength(1);
    expect(timedOut.service.state().reviews['octo/demo#7']?.error).toContain('Check the pull request on GitHub');
  });

  it('claims the run before its first await, so a second rule firing in the same tick is told busy', async () => {
    const { service } = harness(BLOCKING_ANSWER, [{ kind: 'posted', reviewId: 3, url: '' }]);
    const target = { projectId: 'demo', slug: 'octo/demo', number: 7, headSha: HEAD };
    expect(service.startRequestedReview(target)).toEqual({ kind: 'started' });
    expect(service.startRequestedReview(target)).toEqual({ kind: 'busy' });
    await vi.waitFor(() => expect(service.state().running).toBe(false));
    // The head it just reviewed is not reviewed a second time; a new push would be.
    expect(service.startRequestedReview(target).kind).toBe('skipped');
    expect(service.startRequestedReview({ ...target, headSha: 'd'.repeat(40) }).kind).toBe('started');
    await vi.waitFor(() => expect(service.state().running).toBe(false));
  });

  it('reads a review stored before line comments existed as all in the body', async () => {
    await writeFile(
      join(root.path, 'pull-reviews.json'),
      JSON.stringify({
        reviews: {
          'octo/demo#7': {
            slug: 'octo/demo',
            number: 7,
            verdict: 'comment',
            headSha: HEAD,
            findings: [{ id: 'F-1', path: 'src/list.ts', line: 12, blocking: false, body: 'Old.', suggestion: 'x' }],
          },
        },
        runs: {},
      }),
    );
    const { service } = harness(BLOCKING_ANSWER, []);
    await service.load();
    const [old] = service.state().reviews['octo/demo#7']?.findings ?? [];
    expect(old).toMatchObject({ inline: false, suggestion: null, startLine: null });
    expect(service.state().reviews['octo/demo#7']?.questions).toEqual([]);
  });
});
