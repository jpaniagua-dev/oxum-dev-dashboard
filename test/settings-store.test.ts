import { describe, expect, it } from 'vitest';
import { asActions, migrateHandoffs, sanitizeSettings } from '../src/main/store/settings-store.js';

describe('asActions', () => {
  it('gives the one default action when a project declares none', () => {
    /*
     * One, since 5.8.2. The second used to be a `Commit` button running a command called `commit`,
     * which only exists in the author's bash profile: every other machine got a tab reading
     * `command not found`. The Git tab's commit form replaced it, and dropping it from the seeding is
     * what stops a fresh project from shipping a broken button.
     */
    const actions = asActions(undefined);
    expect(actions.map((action) => action.id)).toEqual(['run']);
    // No override: the action follows the default profile chosen in Settings.
    expect(actions[0]).toMatchObject({ command: 'npm run start', role: 'server', profileId: null });
  });

  it('migrates a pre-actions project, keeping a customised start script', () => {
    // The shape of `settings.json` before actions existed. Losing the script here would silently
    // change what Run does on a project the user had already tuned.
    expect(asActions(undefined, 'dev')[0]?.command).toBe('npm run dev');
  });

  it('keeps only one server action, demoting the extras', () => {
    // A row holds one server state. Demoting rather than dropping keeps the command the user wrote.
    const actions = asActions([
      { id: 'a', label: 'A', command: 'npm run start', role: 'server' },
      { id: 'b', label: 'B', command: 'npm run start:other', role: 'server' },
    ]);
    expect(actions.map((action) => action.role)).toEqual(['server', 'task']);
    expect(actions[1]?.command).toBe('npm run start:other');
  });

  it('drops an action with no command and falls back rather than leaving a row empty', () => {
    // A button that runs nothing is worse than no button; an empty list reads as a broken dashboard.
    expect(asActions([{ label: 'Vide', command: '   ', role: 'task' }]).map((a) => a.id)).toEqual([
      'run',
    ]);
  });

  it('makes ids unique so two actions cannot share a terminal tab', () => {
    const actions = asActions([
      { id: 'run', label: 'Run', command: 'npm run start', role: 'server' },
      { id: 'run', label: 'Run bis', command: 'npm run start:bis', role: 'task' },
    ]);
    expect(new Set(actions.map((action) => action.id)).size).toBe(2);
  });

  it('treats an unknown role as a task', () => {
    expect(asActions([{ label: 'X', command: 'x', role: 'nonsense' }])[0]?.role).toBe('task');
  });
});

describe('sanitizeSettings: terminal font size', () => {
  it('defaults to a readable size when absent', () => {
    expect(sanitizeSettings({}).terminalFontSize).toBe(14);
  });

  it('clamps a value that would make the terminal unusable', () => {
    // A hand-edited `2` has to be refused: the settings window is the thing you would no longer be
    // able to read in order to fix it.
    expect(sanitizeSettings({ terminalFontSize: 2 }).terminalFontSize).toBe(9);
    expect(sanitizeSettings({ terminalFontSize: 400 }).terminalFontSize).toBe(28);
  });

  it('rounds a fractional size, since xterm works in whole pixels', () => {
    expect(sanitizeSettings({ terminalFontSize: 15.6 }).terminalFontSize).toBe(16);
  });

  it('falls back on a value that is not a number at all', () => {
    expect(sanitizeSettings({ terminalFontSize: 'grand' }).terminalFontSize).toBe(14);
  });
});

describe('sanitizeSettings: the two GitHub switches', () => {
  it('leaves both off when nothing says otherwise', () => {
    // Off is what guarantees that installing an update cannot post anything, or start an agent, before
    // its owner has said once that the feature may exist.
    const settings = sanitizeSettings({});

    expect(settings.reviewWritesEnabled).toBe(false);
    expect(settings.feedbackPassEnabled).toBe(false);
  });

  it('turns the feedback pass on only from an explicit true', () => {
    expect(sanitizeSettings({ feedbackPassEnabled: true }).feedbackPassEnabled).toBe(true);
    // A hand-edited file saying "yes" must not start an agent on a poll.
    expect(sanitizeSettings({ feedbackPassEnabled: 'yes' }).feedbackPassEnabled).toBe(false);
    expect(sanitizeSettings({ feedbackPassEnabled: 1 }).feedbackPassEnabled).toBe(false);
  });

  it('keeps the two switches independent', () => {
    // One says the app may write as you, the other says an agent may start by itself. Neither implies
    // the other, and a reader who assumed it would grant twice what was turned on.
    const settings = sanitizeSettings({ reviewWritesEnabled: true });

    expect(settings.feedbackPassEnabled).toBe(false);
  });
});

describe('sanitizeSettings', () => {
  it('migrates a whole stored project list to actions', () => {
    const settings = sanitizeSettings({
      projects: [{ id: 'web', label: 'Web', path: 'C:/repos/web', startScript: 'start' }],
    });
    // The migration reads the old `startScript` into the seeded `Run`, which is the whole point: a
    // customised start script must survive the move to actions.
    expect(settings.projects[0]?.actions.map((action) => action.label)).toEqual(['Run']);
  });

  it('reads the tags of a project, and gives none to a configuration written before they existed', () => {
    const settings = sanitizeSettings({
      projects: [
        { id: 'web', label: 'Web', path: 'C:/repos/web', tags: ['Backend', 'backend', ' front '] },
        { id: 'admin', label: 'Admin', path: 'C:/repos/admin-front' },
      ],
    });
    // Deduplicated on the key, trimmed, first spelling kept: the rules of `sanitizeTags`, applied at
    // the boundary rather than trusted from whoever wrote the file.
    expect(settings.projects[0]?.tags).toEqual(['Backend', 'front']);
    // An untagged project is visible under every filter, so an absent list must not become a tag.
    expect(settings.projects[1]?.tags).toEqual([]);
  });

  it('gives a colour to every tag in use, and keeps the ones already chosen', () => {
    const settings = sanitizeSettings({
      projects: [
        { id: 'web', label: 'Web', path: 'C:/repos/web', tags: ['front'] },
        { id: 'api', label: 'Api', path: 'C:/repos/api', tags: ['backend'] },
      ],
      tagColors: { front: 'red', ghost: 'blue', broken: '#ff00bb' },
    });
    // Chosen colours survive, an unknown one is dropped, and the tag that had none is assigned a
    // colour different from the one already taken.
    expect(settings.tagColors.front).toBe('red');
    expect(settings.tagColors.broken).toBeUndefined();
    expect(settings.tagColors.backend).toBeDefined();
    expect(settings.tagColors.backend).not.toBe('red');
    // A colour whose tag has gone is kept: it is what brings the colour back with the tag.
    expect(settings.tagColors.ghost).toBe('blue');
  });

  it('assigns from the SANITISED project list, not from the raw input', () => {
    // The entry has no path, so it is dropped: its tag must not receive a colour on the way out.
    const settings = sanitizeSettings({
      projects: [{ id: 'ghost', label: 'Ghost', tags: ['phantom'] }],
    });
    expect(settings.tagColors).toEqual({});
  });

  it('drops a project entry with no path, since nothing can be inferred for it', () => {
    expect(sanitizeSettings({ projects: [{ id: 'ghost', label: 'Ghost' }] }).projects).toEqual([]);
  });

  it('keeps every tab of the strip as a valid active one', () => {
    /*
     * The other half of the two-gate trap, `asPatch` holding the first. `triage` was missing from
     * `asStrip` while the renderer wrote it and `asPatch` let it through, so every save turned it back
     * into `projects` and the tab was never remembered. A whole tab's persistence failing in silence
     * is what this loop is here to stop happening to the next one.
     */
    for (const tab of ['projects', 'pulls', 'jira', 'git', 'decisions', 'worktrees'] as const) {
      expect(sanitizeSettings({ activeStrip: tab }).activeStrip).toBe(tab);
    }
  });

  it('reopens on the Decisions tab, at the same height, when the saved tab was Triage', () => {
    // The Decisions tab took the Triage tab's place: a file written before keeps its tab and height.
    const migrated = sanitizeSettings({ activeStrip: 'triage', triageHeight: 520 });
    expect(migrated.activeStrip).toBe('decisions');
    expect(migrated.decisionsHeight).toBe(520);
    expect(sanitizeSettings({ triageHeight: 520, decisionsHeight: 300 }).decisionsHeight).toBe(300);
  });

  it('falls back to the projects tab for a strip it does not know', () => {
    expect(sanitizeSettings({ activeStrip: 'mails' }).activeStrip).toBe('projects');
  });

  it('falls back to projects when the saved tab was the removed Usage tab', () => {
    expect(sanitizeSettings({ activeStrip: 'usage' }).activeStrip).toBe('projects');
  });

  it('clamps the Explorer tab height and remembers the tab', () => {
    expect(sanitizeSettings({ explorerHeight: 4 }).explorerHeight).toBe(90);
    expect(sanitizeSettings({}).explorerHeight).toBe(460);
    expect(sanitizeSettings({ activeStrip: 'explorer' }).activeStrip).toBe('explorer');
  });

  it('opens files in micro by default, and never in an empty command', () => {
    expect(sanitizeSettings({}).editorCommand).toBe('micro');
    expect(sanitizeSettings({ editorCommand: '   ' }).editorCommand).toBe('micro');
    expect(sanitizeSettings({ editorCommand: ' C:/tools/micro.exe ' }).editorCommand).toBe('C:/tools/micro.exe');
  });

  it('keeps the Explorer exclusions as clean patterns, empty by default', () => {
    expect(sanitizeSettings({}).explorerExclusions).toEqual([]);
    expect(
      sanitizeSettings({ explorerExclusions: [' node_modules ', '', '# a comment', 'node_modules', '*.lock', 7] })
        .explorerExclusions,
    ).toEqual(['node_modules', '*.lock']);
    expect(sanitizeSettings({ explorerExclusions: 'node_modules' }).explorerExclusions).toEqual([]);
  });

  it('clamps the Worktrees tab height like every other strip height', () => {
    expect(sanitizeSettings({ worktreesHeight: 4 }).worktreesHeight).toBe(90);
    expect(sanitizeSettings({ worktreesHeight: 5000 }).worktreesHeight).toBe(1200);
    expect(sanitizeSettings({}).worktreesHeight).toBe(360);
  });

  it('keeps an empty Claude context root, which means "start in the repository"', () => {
    // Not through `asString`, whose fallback-on-empty behaviour would be wrong here: the empty string is
    // the way back to what every version before 5.2.0 did, so it has to survive a save.
    expect(sanitizeSettings({ workspaceRoot: '' }).workspaceRoot).toBe('');
    expect(sanitizeSettings({ workspaceRoot: '  C:/workspace  ' }).workspaceRoot).toBe(
      'C:/workspace',
    );
    // Absent takes the default, which is now empty too: the old one named the author's own layout,
    // and a value that is only right on one machine is no default.
    expect(sanitizeSettings({}).workspaceRoot).toBe('');
    expect(sanitizeSettings({}).projectsRoot).toBe('');
  });
});

describe('migrateHandoffs', () => {
  const has = (names: string[]) => (name: string) => names.includes(name);

  it('fills a missing handoff with the skill of that name, once', () => {
    const settings = sanitizeSettings({});
    const migrated = migrateHandoffs({}, settings, has(['ticket', 'pr-feedback']));
    expect([migrated.handoffAsk, migrated.handoffTakeCharge, migrated.handoffFeedback]).toEqual([
      '/ticket',
      '',
      '/pr-feedback',
    ]);
  });

  it('leaves a handoff that was stored, even empty', () => {
    const raw = { handoffAsk: '', handoffTakeCharge: '/custom' };
    const migrated = migrateHandoffs(raw, sanitizeSettings(raw), has(['ticket']));
    expect(migrated.handoffAsk).toBe('');
    expect(migrated.handoffTakeCharge).toBe('/custom');
  });

  it('starts Take charge empty, whatever the removed unattended skill was set to', () => {
    // `handoffAuto` named a skill for a run that no longer exists: carried over, it would receive
    // every ticket taken in charge. Nothing fills the new key either, it has no old skill name.
    const raw = { handoffAuto: '/ticket-auto' };
    const migrated = migrateHandoffs(raw, sanitizeSettings(raw), has(['ticket-auto']));
    expect(migrated.handoffTakeCharge).toBe('');
    expect('handoffAuto' in migrated).toBe(false);
  });
});
