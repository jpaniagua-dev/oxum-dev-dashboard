import { describe, expect, it } from 'vitest';
import { STRIP_TABS, isStripTab } from '../src/shared/contracts.js';
import { LOCAL_ONLY_KEYS, asPatch } from '../src/main/store/settings-patch.js';

describe('asPatch', () => {
  it('lets through every key the dashboard actually writes', () => {
    /*
     * The regression this file exists for. `renderer/main.ts` has always sent `pullsHeight`,
     * `jiraHeight` and `activeStrip`, but they were missing from the whitelist, so they were dropped
     * on every write from the V2 onwards: the strip heights and the remembered tab never survived a
     * restart, and nothing said so.
     */
    const patch = asPatch({
      projectsHeight: 250,
      pullsHeight: 360,
      jiraHeight: 400,
      gitHeight: 460,
      activeStrip: 'jira',
    });

    expect(patch).toEqual({
      projectsHeight: 250,
      pullsHeight: 360,
      jiraHeight: 400,
      gitHeight: 460,
      activeStrip: 'jira',
    });
  });

  it('accepts every tab of the strip as the active one', () => {
    /*
     * Both gates, in one place. `asPatch` accepted `triage` while `asStrip` in the settings store did
     * not, so `update()` sanitised the value back to `projects` on its way to disk: the Triage tab was
     * simply never remembered, and there was nothing to see. Every tab is checked here so the next one
     * added cannot repeat it, and `settings-store.test.ts` holds the other half.
     */
    for (const tab of ['projects', 'pulls', 'jira', 'git', 'decisions', 'worktrees']) {
      expect(asPatch({ activeStrip: tab })).toEqual({ activeStrip: tab });
    }
  });

  it('accepts the Git tab as an active strip', () => {
    // A fourth tab is one more branch in a union that is checked by hand in three places: here, the
    // settings store's `asStrip`, and the renderer's height lookup. Missing it here would silently
    // send the user back to the projects tab at every restart.
    expect(asPatch({ activeStrip: 'git', gitHeight: 500, gitDetailWidth: 520 })).toEqual({
      activeStrip: 'git',
      gitHeight: 500,
      gitDetailWidth: 520,
    });
  });

  it('lets through the keys the settings window writes', () => {
    expect(
      asPatch({
        terminalFontSize: 16,
        uiFontSize: 14,
        defaultShellProfileId: 'git-bash',
        gitPollSeconds: 10,
        checksPollSeconds: 60,
      }),
    ).toEqual({
      terminalFontSize: 16,
      uiFontSize: 14,
      defaultShellProfileId: 'git-bash',
      gitPollSeconds: 10,
      checksPollSeconds: 60,
    });
  });

  it('lets the two GitHub switches through, each on its own', () => {
    // Two switches and not one, deliberately: `reviewWritesEnabled` lets the app write as you,
    // `feedbackPassEnabled` lets an agent start with nobody clicking. A patch that carried one for
    // the other would grant the wrong thing, so both directions are pinned.
    expect(asPatch({ reviewWritesEnabled: true })).toEqual({ reviewWritesEnabled: true });
    expect(asPatch({ feedbackPassEnabled: true })).toEqual({ feedbackPassEnabled: true });
    expect(asPatch({ feedbackPassEnabled: false })).toEqual({ feedbackPassEnabled: false });
  });

  it('drops a feedback switch that is not a boolean', () => {
    // The key exists in `sanitizeSettings` too, and the two lists have to agree: a value accepted
    // here and refused there reverts on every save, which is this repo's documented silent bug.
    expect(asPatch({ feedbackPassEnabled: 'yes' })).toEqual({});
  });

  it('refuses the collections that have their own sanitising handlers', () => {
    // `projects` and `shellProfiles` go through ProjectsSave / ProfilesSave, which rebuild dependent
    // state. Slipping them in here would change the list without rebuilding the monitors.
    expect(asPatch({ projects: [{ path: 'C:\\x' }], shellProfiles: [{ id: 'x' }], jira: {} })).toEqual(
      {},
    );
  });

  it('lets the tag palette through, sanitised', () => {
    /*
     * The colour map is written by both renderers, so it has to pass this gate as well as the store's.
     * Sanitised here and not merely typed, unlike the model names: it is a whole object, so passing it
     * on unchecked would put malformed entries into a patch `update()` spreads over the cache, and the
     * stored map would be replaced before the store ever looked at it.
     */
    expect(asPatch({ tagColors: { Backend: 'green', bad: '#ff00bb' } })).toEqual({
      tagColors: { backend: 'green' },
    });
    expect(asPatch({ tagColors: 'blue' })).toEqual({});
  });

  it('drops values of the wrong type rather than trusting them', () => {
    expect(asPatch({ projectsHeight: '250', stripCollapsed: 'oui', activeStrip: 'mails' })).toEqual({});
  });

  it('survives a non-object payload', () => {
    expect(asPatch(null)).toEqual({});
    expect(asPatch('projectsHeight')).toEqual({});
    expect(asPatch(undefined)).toEqual({});
  });

  it('keeps an empty model name, which means "use the Claude Code default"', () => {
    // `asString`-style fallback-on-empty would be wrong here: empty is a meaningful value, and it is
    // the only way to unset a model that was pinned.
    expect(asPatch({ agentWorkModel: '' })).toEqual({ agentWorkModel: '' });
  });
});

describe('LOCAL_ONLY_KEYS', () => {
  it('covers every geometry key the dashboard writes about itself', () => {
    // A key missing here gets echoed back and rebuilds the table mid-drag; a key wrongly added stops
    // the settings window from reaching the dashboard. Both are silent, hence the list.
    expect([...LOCAL_ONLY_KEYS].sort()).toEqual([
      'activeStrip',
      'automationsHeight',
      'boardGroups',
      'boardPreviewRatio',
      'decisionsHeight',
      'explorerHeight',
      'extensionsHeight',
      'gitDetailWidth',
      'gitHeight',
      'jiraHeight',
      'projectsHeight',
      'pullScope',
      'pullsHeight',
      'stripCollapsed',
      // Local for the same reason: the grid is picked from the dashboard's own header, so an echo
      // would re-adopt the layout in the middle of the click that changed it.
      'terminalColumns',
      'ticketsLayout',
      'todayHeight',
      'vaultHeight',
      'worktreesHeight',
    ]);
  });

  it('lets the dashboard remember how the terminal panes are arranged', () => {
    expect(asPatch({ terminalColumns: 2 })).toEqual({ terminalColumns: 2 });
    expect(asPatch({ terminalColumns: 0 })).toEqual({ terminalColumns: 0 });
    // Coerced here and not merely type-checked, unlike its neighbours: this one names a grid the
    // renderer will draw, so an impossible value has to become the default at the first gate.
    expect(asPatch({ terminalColumns: 9 })).toEqual({ terminalColumns: 0 });
    expect(asPatch({ terminalColumns: '2' })).toEqual({});
  });

  it('lets the dashboard store its card groups, cleaned at the gate', () => {
    const groups = [{ id: 'g1', name: 'Fiscal year', color: 'green', x: 10, y: 20, members: ['action:web-app/start', 'junk'] }];
    expect(asPatch({ boardGroups: groups })).toEqual({
      boardGroups: [{ id: 'g1', name: 'Fiscal year', color: 'green', x: 10, y: 20, members: ['action:web-app/start'] }],
    });
    expect(asPatch({ boardGroups: 'nope' })).toEqual({});
  });

  it('lets the dashboard remember the share of the Cards sidebar, clamped', () => {
    expect(asPatch({ boardPreviewRatio: 0.7 })).toEqual({ boardPreviewRatio: 0.7 });
    expect(asPatch({ boardPreviewRatio: 2 })).toEqual({ boardPreviewRatio: 0.9 });
    expect(asPatch({ boardPreviewRatio: '0.7' })).toEqual({});
  });

  it('lets the dashboard persist the Decisions tab height', () => {
    // Same trap as `pullsHeight` and `jiraHeight` before it: a height missing from `asPatch` is
    // dropped in total silence, and the tab reopens at the default on every launch.
    expect(asPatch({ decisionsHeight: 512 })).toEqual({ decisionsHeight: 512 });
  });

  it('lets the dashboard persist the Worktrees tab height', () => {
    expect(asPatch({ worktreesHeight: 380 })).toEqual({ worktreesHeight: 380 });
  });

  it('lets the dashboard persist the pull request scope', () => {
    // Written from the dashboard on every sub-tab click, so it belongs to the local-only set for the
    // same reason `activeStrip` does: echoed back, it would rebuild the list under the click.
    expect(asPatch({ pullScope: 'all' })).toEqual({ pullScope: 'all' });
    expect(asPatch({ pullScope: 'mine' })).toEqual({ pullScope: 'mine' });
    expect(asPatch({ pullScope: 'theirs' })).toEqual({});
  });

  it('lets the dashboard persist the folded strip', () => {
    expect(asPatch({ stripCollapsed: true })).toEqual({ stripCollapsed: true });
    expect(asPatch({ stripCollapsed: false })).toEqual({ stripCollapsed: false });
    expect(asPatch({ stripCollapsed: 'yes' })).toEqual({});
  });

  it('carries the three model names, which the settings window is the only writer of', () => {
    // The failure this whole file exists for: a key missing here is accepted by the form, saved, and
    // silently discarded on the way to disk. Three fields is three chances to forget one.
    expect(
      asPatch({
        agentWorkModel: 'opus',
        agentCommitModel: 'sonnet',
        agentReviewModel: 'haiku',
      }),
    ).toEqual({
      agentWorkModel: 'opus',
      agentCommitModel: 'sonnet',
      agentReviewModel: 'haiku',
    });
  });

  it('drops the model of the sprint analysis, which no run uses any more', () => {
    expect(asPatch({ agentAnalysisModel: 'haiku' })).toEqual({});
  });

  it('carries the three handoff skills, Take charge included, and not the removed one', () => {
    // Same failure as the models: a skill typed in the form and missing here never reaches the disk.
    expect(
      asPatch({ handoffAsk: '/ticket', handoffTakeCharge: ' /take-charge ', handoffFeedback: '' }),
    ).toEqual({ handoffAsk: '/ticket', handoffTakeCharge: '/take-charge', handoffFeedback: '' });
    expect(asPatch({ handoffAuto: '/ticket-auto' })).toEqual({});
  });

  it('lets an empty model through, empty being how the default is spelled', () => {
    // Not dropped as falsy: clearing a pinned model has to reach the store, or the field would be the
    // one setting in this app that can be set and never unset.
    expect(asPatch({ agentWorkModel: '' })).toEqual({ agentWorkModel: '' });
  });

  it('leaves the validation of a model name to the store, and passes the value on as typed', () => {
    // Two gates answering "is this a model name" would drift, and the one that silently dropped the
    // value would be this one, where nothing can report it. The store normalises; this only filters
    // by type.
    expect(asPatch({ agentCommitModel: 'sonnet 4' })).toEqual({ agentCommitModel: 'sonnet 4' });
    expect(asPatch({ agentCommitModel: 4 })).toEqual({});
  });

  it('does not cover anything the settings window owns', () => {
    // `uiFontSize` in particular: it is born in the settings window and its whole purpose is to reach
    // the dashboard, so listing it as local-only would leave the app's text size stuck.
    for (const key of [
      'terminalFontSize',
      'uiFontSize',
      'defaultShellProfileId',
      'projects',
      'agentWorkModel',
      'agentCommitModel',
      'handoffAsk',
      'handoffTakeCharge',
      'handoffFeedback',
    ]) {
      expect(LOCAL_ONLY_KEYS.has(key)).toBe(false);
    }
  });
});

describe('the two tab gates', () => {
  it('lets EVERY tab through, which is the test that was missing', () => {
    /*
     * The bug this replaces a hardcoded value for.
     *
     * `asPatch` tested `activeStrip` against a hand-written chain of `||` that stopped at `agents`,
     * so two later tabs were dropped on their way out of the renderer and the app
     * reopened on `projects`. The old test passed `activeStrip: 'jira'` and nothing else, so a tab
     * missing from the chain was invisible to it. Both gates now test `STRIP_TABS`, and this loops
     * over it so a tab added to the list without being accepted cannot ship.
     */
    for (const tab of STRIP_TABS) {
      expect(asPatch({ activeStrip: tab })).toEqual({ activeStrip: tab });
    }
  });

  it('refuses a value that is not a tab', () => {
    expect(asPatch({ activeStrip: 'nope' })).toEqual({});
    expect(asPatch({ activeStrip: 42 })).toEqual({});
  });

  it('agrees with the store, tab for tab', () => {
    // The two gates are the pair that drifted. Asserting the membership test both now use is what
    // makes "kept in step" a fact rather than a comment.
    for (const tab of STRIP_TABS) {
      expect(isStripTab(tab)).toBe(true);
    }
    expect(isStripTab('projects ')).toBe(false);
  });
});
