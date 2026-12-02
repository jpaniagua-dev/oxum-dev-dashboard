import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { PullRequest, RepoPulls } from '../src/shared/contracts.js';
import {
  type AutomationRule,
  type AutomationWorld,
  type ReviewStart,
  type TargetPull,
  evaluate,
  pullOfTarget,
  targetsFor,
} from '../src/shared/automation.js';
import { AutomationRunner } from '../src/main/automation/automation-runner.js';
import { AutomationStore, parseRule } from '../src/main/automation/automation-store.js';
import { blankRule, ruleStatus, textLabelFor } from '../src/renderer/ui/automation-panel.js';

/*
 * "Your review is requested": the trigger, and the action that runs the app's own review.
 *
 * The two properties pinned by name: a new push to a pull request still waiting for you fires
 * again, and a review that could not start because another one runs is NOT recorded, so the next
 * check tries it again instead of forgetting it for as long as the request stays pending.
 */

const HEAD = 'a'.repeat(40);

function pull(number: number, over: Partial<PullRequest> = {}): PullRequest {
  return {
    number,
    title: `Pull ${String(number)}`,
    url: `https://github.com/octo/demo/pull/${String(number)}`,
    branch: `PROJ-${String(number)}-work`,
    authorLogin: 'octo-author',
    isDraft: false,
    review: 'review-required',
    checks: 'passing',
    passed: 1,
    failed: 0,
    pending: 0,
    isAuthor: false,
    isReviewer: true,
    createdAt: '2026-12-01T08:00:00.000Z',
    updatedAt: '2026-12-01T08:00:00.000Z',
    headSha: HEAD,
    changedFiles: 3,
    ...over,
  };
}

function repo(pulls: PullRequest[], over: Partial<RepoPulls> = {}): RepoPulls {
  return {
    projectId: 'demo',
    label: 'demo',
    slug: 'octo/demo',
    pulls,
    checkedAt: '2026-12-01T08:00:00.000Z',
    error: null,
    ...over,
  };
}

const world = (pulls: RepoPulls[]): AutomationWorld => ({ rows: [], pulls, issues: [] });

function reviewRule(over: Partial<AutomationRule> = {}): AutomationRule {
  return {
    id: 'review-requested',
    name: 'Review what is asked of me',
    enabled: true,
    trigger: 'pull-review-requested',
    atMinute: null,
    everyMinutes: null,
    weekdays: [],
    action: { kind: 'review', text: '', projectId: null, skill: '' },
    armed: true,
    ...over,
  };
}

describe('the pull-review-requested trigger', () => {
  it('finds a ready pull request of somebody else whose review requests name you', () => {
    const found = targetsFor('pull-review-requested', world([repo([pull(7)])]));
    expect(found.map((target) => target.id)).toEqual([`pull:octo/demo#7@${HEAD}`]);
    expect(found[0]?.fields['sha']).toBe(HEAD);
  });

  it('ignores a draft, your own pull request, and one whose requests do not name you', () => {
    // `isReviewer` comes from `reviewRequests` logins, and a team request carries none.
    const found = targetsFor(
      'pull-review-requested',
      world([repo([pull(1, { isDraft: true }), pull(2, { isAuthor: true }), pull(3, { isReviewer: false })])]),
    );
    expect(found).toEqual([]);
  });

  it('fires again on a new push while the request is still pending', () => {
    const rule = reviewRule();
    const first = evaluate([rule], world([repo([pull(7)])]), {});
    expect(first.firings).toHaveLength(1);
    const same = evaluate([rule], world([repo([pull(7)])]), first.seen);
    expect(same.firings).toEqual([]);
    const pushed = evaluate([rule], world([repo([pull(7, { headSha: 'b'.repeat(40) })])]), same.seen);
    expect(pushed.firings).toHaveLength(1);
  });

  it('adopts what is already waiting when the rule is created, like every other trigger', () => {
    const decision = evaluate([reviewRule({ armed: false })], world([repo([pull(7)])]), {});
    expect(decision.firings).toEqual([]);
    expect(decision.armed).toEqual(['review-requested']);
  });

  it('keeps what a repository that has not answered had recorded', () => {
    const recorded = { 'review-requested': [`pull:octo/demo#7@${HEAD}`] };
    const decision = evaluate([reviewRule()], world([repo([], { error: 'gh failed' })]), recorded);
    expect(decision.seen['review-requested']).toEqual(recorded['review-requested']);
  });

  it('names the pull request a review is about, and nothing for a target that is not one', () => {
    const [target] = targetsFor('pull-review-requested', world([repo([pull(7)])]));
    expect(target === undefined ? null : pullOfTarget(target)).toEqual({
      projectId: 'demo',
      slug: 'octo/demo',
      number: 7,
      headSha: HEAD,
    });
    expect(pullOfTarget({ id: 'issue:PROJ-1', label: 'PROJ-1', fields: { key: 'PROJ-1' }, projectId: null })).toBeNull();
  });
});

describe('the review action', () => {
  let folder = '';
  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), 'oxum-automation-review-'));
  });
  afterEach(async () => {
    await rm(folder, { recursive: true, force: true });
  });

  async function runner(
    rules: AutomationRule[],
    reviewPull: (pull: TargetPull) => ReviewStart,
  ): Promise<{ runner: AutomationRunner; store: AutomationStore }> {
    const store = new AutomationStore(join(folder, 'automations.json'));
    await store.save({ rules, ledger: {}, lastRun: {} });
    return {
      store,
      runner: new AutomationRunner(store, () => ({ enabled: true, shellEnabled: false }), {
        notify: () => undefined,
        runAgent: () => false,
        runShell: () => false,
        reviewPull,
        now: () => new Date('2026-12-02T10:00:00.000Z'),
      }),
    };
  }

  it('starts the review of the pull request it fired on, and records it', async () => {
    const asked: TargetPull[] = [];
    const { runner: subject, store } = await runner([reviewRule()], (pull) => {
      asked.push(pull);
      return { kind: 'started' };
    });
    const result = await subject.tick(world([repo([pull(7)])]));
    expect(asked).toEqual([{ projectId: 'demo', slug: 'octo/demo', number: 7, headSha: HEAD }]);
    expect(result.ran).toEqual(['Started a review of octo/demo#7 Pull 7']);
    expect(store.all().ledger['review-requested']).toEqual([`pull:octo/demo#7@${HEAD}`]);
  });

  it('leaves a pull request out of the ledger while a review is running, and retries it next check', async () => {
    let busy = true;
    const asked: number[] = [];
    const { runner: subject, store } = await runner([reviewRule()], (pull) => {
      asked.push(pull.number);
      return busy ? { kind: 'busy' } : { kind: 'started' };
    });
    const both = world([repo([pull(7), pull(8)])]);

    const first = await subject.tick(both);
    expect(first.refusals).toHaveLength(2);
    expect(store.all().ledger['review-requested']).toEqual([]);

    busy = false;
    await subject.tick(both);
    expect(asked).toEqual([7, 8, 7, 8]);
    expect(store.all().ledger['review-requested']).toEqual([`pull:octo/demo#7@${HEAD}`, `pull:octo/demo#8@${HEAD}`]);
  });

  it('records a pull request whose head was already reviewed, and does not ask again', async () => {
    const { runner: subject, store } = await runner([reviewRule()], () => ({
      kind: 'skipped',
      reason: 'already reviewed at aaaaaaa',
    }));
    const result = await subject.tick(world([repo([pull(7)])]));
    expect(result.ran[0]).toContain('already reviewed');
    expect(store.all().ledger['review-requested']).toHaveLength(1);
  });

  it('refuses in words on a trigger that names no pull request', async () => {
    const scheduled = reviewRule({ trigger: 'schedule', everyMinutes: 5 });
    const { runner: subject } = await runner([scheduled], () => ({ kind: 'started' }));
    const result = await subject.tickSchedule();
    expect(result.refusals).toEqual(['This rule reviews a pull request, but its trigger names none']);
  });

  it('is read back from a file, and said to refuse on a trigger that is not a pull request', () => {
    expect(parseRule({ ...reviewRule(), action: { kind: 'review' } })?.action.kind).toBe('review');
    const onIssues = { ...blankRule(), ...reviewRule({ trigger: 'issue-assigned' }) };
    expect(ruleStatus(onIssues, true)).toMatchObject({ label: 'Will refuse', tone: 'error' });
    expect(ruleStatus({ ...blankRule(), ...reviewRule() }, true).label).toBe('On');
    expect(textLabelFor('review')).toBe('Review');
  });
});
