import { describe, expect, it } from 'vitest';
import type { PullReviewState } from '../src/shared/contracts.js';
import {
  REVIEW_JOB_ID,
  describeElapsed,
  describeReviewTarget,
  jobRuns,
  reviewJob,
} from '../src/shared/job-run.js';

/**
 * The agent run this app performs without a terminal, shaped so a board can draw it.
 *
 * What the tests below are really pinning is the one property the feature exists for: a run that is
 * going produces a card, and a run that is not produces nothing at all. Everything else is the text
 * on that card.
 */

const IDLE_REVIEW: PullReviewState = {
  reviews: {},
  runs: {},
  running: false,
  progress: null,
  error: null,
  writesBlocked: null,
};

describe('reviewJob', () => {
  it('is nothing at all when no review is running', () => {
    expect(reviewJob(IDLE_REVIEW)).toBeNull();
  });

  it('counts the pull requests done out of the ones selected', () => {
    const job = reviewJob({
      ...IDLE_REVIEW,
      running: true,
      progress: {
        target: { kind: 'all', projectId: null },
        phase: 'reviewing',
        detail: 'web-app#588: reading list.component.ts',
        steps: 31,
        startedAt: '2026-09-25T08:00:00.000Z',
        pulls: 10,
        done: 3,
      },
    });
    expect(job?.id).toBe(REVIEW_JOB_ID);
    expect(job?.progress).toBe('3 of 10');
    expect(job?.detail).toBe('web-app#588: reading list.component.ts');
  });
});

describe('describeReviewTarget', () => {
  it('names a single pull request by its number', () => {
    expect(describeReviewTarget({ kind: 'pull', projectId: 'web-app', number: 588 })).toBe(
      'Pull request #588',
    );
  });

  it('distinguishes every open pull request from the ones not reviewed yet', () => {
    // The two run the same way and select differently, so a card that called them both `All` would
    // report the wrong size of job for the whole run.
    expect(describeReviewTarget({ kind: 'all', projectId: null })).not.toBe(
      describeReviewTarget({ kind: 'new', projectId: null }),
    );
  });
});

describe('jobRuns', () => {
  it('is empty when nothing is running, which is the normal state', () => {
    expect(jobRuns(IDLE_REVIEW)).toEqual([]);
  });

  it('accepts a state that has never been loaded', () => {
    // The review state is null until the first push, and the board paints before that: a throw here
    // would take the whole surface down at boot.
    expect(jobRuns(null)).toEqual([]);
  });

  it('draws the review while it runs', () => {
    const jobs = jobRuns({
      ...IDLE_REVIEW,
      progress: {
        target: { kind: 'new', projectId: null },
        phase: 'reading',
        detail: 'b',
        steps: 1,
        startedAt: '2026-09-25T08:00:00.000Z',
        pulls: 2,
        done: 0,
      },
    });
    expect(jobs.map((job) => job.kind)).toEqual(['review']);
  });
});

describe('describeElapsed', () => {
  it('counts minutes and seconds, padded', () => {
    expect(describeElapsed('2026-09-25T08:00:00.000Z', new Date('2026-09-25T08:01:07.000Z'))).toBe(
      '1:07',
    );
  });

  it('never goes negative', () => {
    // Two clocks are involved when a stamp is made in the main process and read in the renderer, and
    // `-1:-5` on a card is a bug report about the wrong thing.
    expect(describeElapsed('2026-09-25T08:00:00.000Z', new Date('2026-09-25T07:59:50.000Z'))).toBe(
      '0:00',
    );
  });

  it('reads an unparseable stamp as zero rather than as NaN', () => {
    expect(describeElapsed('not a date', new Date('2026-09-25T08:00:00.000Z'))).toBe('0:00');
  });
});
