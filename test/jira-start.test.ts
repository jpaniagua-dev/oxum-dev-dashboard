import { describe, expect, it } from 'vitest';
import {
  describeStart,
  pickActiveSprint,
  pickStartTransition,
  type StartReport,
} from '../src/main/jira/jira-start.js';
import type { IssueTransition, Sprint } from '../src/shared/contracts.js';

const sprint = (id: number, name: string, state: string): Sprint => ({
  id,
  name,
  state,
  boardName: 'Board',
});

describe('pickActiveSprint', () => {
  it('reads the state and never the position in the list', () => {
    // `listSprints` sorts active first for display. Relying on that ordering would make this silently
    // wrong the day the sort changes for a display reason, and a ticket would land in another iteration.
    const sprints = [sprint(2, 'Sprint 2', 'future'), sprint(1, 'Sprint 1', 'active')];
    expect(pickActiveSprint(sprints)?.id).toBe(1);
  });

  it('reports no active sprint rather than falling back to the next one', () => {
    // A board between sprints is a real situation. Moving a ticket into a sprint nobody has started is
    // not what "the current sprint" means, so the step is skipped and said to be skipped.
    expect(pickActiveSprint([sprint(3, 'Sprint 3', 'future')])).toBeNull();
    expect(pickActiveSprint([])).toBeNull();
  });
});

describe('pickStartTransition', () => {
  const transition = (id: string, label: string, stage: IssueTransition['stage']): IssueTransition => ({
    id,
    label,
    stage,
  });

  it('chooses by category, so a status named in any language still matches', () => {
    // The whole reason the category travels with the transition: a board that calls it "Développement"
    // has no in-progress transition at all as far as name matching is concerned.
    const transitions = [
      transition('11', 'À faire', 'todo'),
      transition('21', 'Développement', 'in-progress'),
      transition('31', 'Terminé', 'done'),
    ];
    expect(pickStartTransition(transitions)?.id).toBe('21');
  });

  it('prefers the destination that says in progress when a workflow offers several', () => {
    // A board that can go straight to review has two indeterminate destinations. Jira's own order is a
    // defensible answer, but the one that actually says it is a better one.
    const transitions = [
      transition('41', 'In review', 'in-progress'),
      transition('21', 'In progress', 'in-progress'),
    ];
    expect(pickStartTransition(transitions)?.id).toBe('21');
  });

  it('takes the first in workflow order when no name helps', () => {
    const transitions = [
      transition('41', 'Ready for QA', 'in-progress'),
      transition('51', 'Staged', 'in-progress'),
    ];
    expect(pickStartTransition(transitions)?.id).toBe('41');
  });

  it('returns nothing when the workflow offers no in-progress move', () => {
    // The common case is a ticket already in progress, which is the state that was asked for, so this is
    // a skip and not a failure. A workflow needing two steps lands here too, and must not be guessed at.
    expect(pickStartTransition([transition('31', 'Done', 'done')])).toBeNull();
    expect(pickStartTransition([])).toBeNull();
  });
});

describe('describeStart', () => {
  const report = (over: Partial<StartReport> = {}): StartReport => ({
    key: 'PROJ-1',
    done: [],
    skipped: [],
    failed: [],
    ...over,
  });

  it('says nothing happened when nothing was asked', () => {
    expect(describeStart([])).toBe('');
  });

  it('confirms a clean run in one line', () => {
    expect(describeStart([report({ done: ['assigned to you'] })])).toBe('Jira updated');
    expect(describeStart([report(), report({ key: 'PROJ-2' })])).toBe('Jira updated for 2 tickets');
  });

  it('names failures and counts them, because the writes happened out of sight', () => {
    // A ticket assigned but never moved is one you have to go and look at, so "some writes failed"
    // would be useless: the point of reporting at all is knowing which ticket and which step.
    const message = describeStart([
      report({ done: ['assigned to you'], failed: ['sprint: Forbidden'] }),
      report({ key: 'PROJ-2', done: ['assigned to you'] }),
    ]);
    expect(message).toContain('1 of 2');
    expect(message).toContain('PROJ-1 (sprint: Forbidden)');
  });

  it('collapses one skip reason shared by every ticket', () => {
    // Eight tickets skipping the sprint because the board has none active is one fact; repeating it
    // eight times buries whatever else is on the line.
    const skipped = ['sprint (no active sprint on the board)'];
    expect(describeStart([report({ skipped }), report({ key: 'PROJ-2', skipped })])).toBe(
      'Jira updated for 2 tickets, except sprint (no active sprint on the board)',
    );
  });

  it('lets a failure hide an expected skip rather than the other way round', () => {
    // A skip is something the tab knew it could not do; a failure is something that went wrong. Only one
    // of the two is worth the width when both are present.
    const message = describeStart([
      report({ failed: ['status: Forbidden'], skipped: ['sprint (no active sprint on the board)'] }),
    ]);
    expect(message).toContain('status: Forbidden');
    expect(message).not.toContain('no active sprint');
  });
});
