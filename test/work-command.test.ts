import { describe, expect, it } from 'vitest';
import {
  SKIP_PERMISSIONS_FLAG,
  buildPlanCommand,
  buildTakeChargeCommand,
  buildWorkCommand,
  handoffPrompt,
  resolveWorkspaceRoot,
  safeSkill,
  safeRepoName,
  takeChargePrompt,
  takeChargeTabTitle,
  workTabTitle,
} from '../src/main/triage/work-command.js';
import { CLAUDE_CODE_PROFILE, readProfile, safeSessionName } from '../src/shared/agent-profile.js';
import {
  RESERVED_ACTION_PREFIX,
  takeChargeActionId,
  workActionId,
} from '../src/shared/contracts.js';
import { isRuleActionId } from '../src/shared/rule-sessions.js';

/** The handoff as it ran before it became a setting: the `/ticket` skill. */
const SKILL = { skill: '/ticket' };

describe('buildWorkCommand, model', () => {
  it('omits the flag when no model is pinned, which is the default', () => {
    expect(buildWorkCommand(['PROJ-123'], 'web-app', '', undefined, 'ask', SKILL)).toBe(
      'claude --dangerously-skip-permissions "/ticket PROJ-123 in the web-app repository"',
    );
  });

  it('quotes the model, this being the one Claude Code run that reaches a shell', () => {
    // `claude-opus-5[1m]` unquoted is a bracket expression to bash, and the tab would either run on
    // the wrong model or fail on a name nobody typed.
    expect(buildWorkCommand(['PROJ-123'], 'web-app', 'claude-opus-5[1m]')).toContain(
      'claude --model "claude-opus-5[1m]" --dangerously-skip-permissions',
    );
  });

  it('drops a model that is not a model rather than putting it on the command line', () => {
    expect(buildWorkCommand(['PROJ-123'], 'web-app', 'opus"; id #')).not.toContain('--model');
  });
});

describe('buildWorkCommand', () => {
  it('skips the permission prompts, with the flag spelled the way the CLI accepts it', () => {
    // The one spelling that exists. An unknown option makes `claude` print usage and exit, which looks
    // exactly like a session that started and did nothing, so this is pinned rather than trusted.
    expect(SKIP_PERMISSIONS_FLAG).toBe('--dangerously-skip-permissions');
    expect(buildWorkCommand(['PROJ-123'], 'web-app')).toContain(
      'claude --dangerously-skip-permissions ',
    );
  });

  it('names the repository in the prompt, since the session no longer starts inside it', () => {
    // The pairing with `resolveWorkspaceRoot`: the working directory is the workspace, so the only way
    // the session can know which repository the ticket is about is for the prompt to say so.
    expect(buildWorkCommand(['PROJ-123'], 'web-app', '', undefined, 'ask', SKILL)).toBe(
      'claude --dangerously-skip-permissions "/ticket PROJ-123 in the web-app repository"',
    );
  });

  it('lists a batch in order and lets the skill run once per ticket', () => {
    const command = buildWorkCommand(['PROJ-1', 'PROJ-2'], 'admin-front', '', undefined, 'ask', SKILL);
    expect(command).toContain('in the admin-front repository');
    expect(command).toContain('PROJ-1, PROJ-2');
    // Not a slash command for a batch: `/ticket` takes one ticket, and handing it two would leave the
    // second one to be inferred from a sentence the skill never reads.
    expect(command).not.toContain('/ticket PROJ');
  });

  it('drops the repository clause rather than writing an empty one', () => {
    // A folder name that sanitises to nothing is unlikely, but "in the  repository" would be worse than
    // saying nothing: it reads as a repository whose name the tab lost.
    expect(buildWorkCommand(['PROJ-1'], '???', '', undefined, 'ask', SKILL)).toBe(
      'claude --dangerously-skip-permissions "/ticket PROJ-1"',
    );
  });
});

describe('handoffPrompt, without a skill', () => {
  it('says what to do, needing nothing installed', () => {
    const ask = handoffPrompt(['PROJ-7'], 'web-app', { skill: '' });
    expect(ask).toMatch(/^Work on ticket PROJ-7 in the web-app repository\. Create a branch/);
    expect(ask).toContain('Ask before pushing');
  });

  it('holds nothing a shell would expand inside its double quotes', () => {
    expect(handoffPrompt(['PROJ-1', 'PROJ-2'], 'web', { skill: '' })).not.toMatch(/["`$%!]/);
  });

  it('accepts a skill name and nothing else', () => {
    expect(safeSkill('ticket')).toBe('/ticket');
    expect(safeSkill('/plugin:pr-feedback')).toBe('/plugin:pr-feedback');
    expect(safeSkill('ticket; rm')).toBeNull();
    expect(safeSkill('')).toBeNull();
  });
});

describe('takeChargePrompt', () => {
  it('names the configured skill and the key, nothing else', () => {
    expect(takeChargePrompt('PROJ-7', '/take-charge')).toBe('/take-charge PROJ-7');
    expect(takeChargePrompt('PROJ-7', 'plugin:take-charge')).toBe('/plugin:take-charge PROJ-7');
  });

  it('falls back to the app prompt: do it when ready, otherwise ask', () => {
    const prompt = takeChargePrompt('PROJ-7', '');
    expect(prompt).toMatch(/^Take charge of ticket PROJ-7\./);
    expect(prompt).toContain('find the repository it belongs to');
    expect(prompt).toContain('If it is ready and unambiguous, do it');
    expect(prompt).toContain('list the questions that block it');
    // No repository is named: nobody was asked which one.
    expect(prompt).not.toContain(' repository.');
  });

  it('refuses a skill that is not a skill name, and sends the app prompt instead', () => {
    expect(takeChargePrompt('PROJ-7', 'ticket; rm -rf')).toMatch(/^Take charge of ticket PROJ-7\./);
  });

  it('holds nothing a shell would expand inside its double quotes', () => {
    expect(takeChargePrompt('PROJ-7', '')).not.toMatch(/["`$%!]/);
  });
});

describe('buildTakeChargeCommand', () => {
  it('appends the prompt to the interactive command, model and conversation included', () => {
    const name = '--name "x"';
    const command = buildTakeChargeCommand('PROJ-7', '/take-charge', 'opus', CLAUDE_CODE_PROFILE, name);
    expect(command).toBe(
      'claude --model "opus" --dangerously-skip-permissions --name "x" "/take-charge PROJ-7"',
    );
  });

  it('starts in the ordinary session, never in plan mode', () => {
    expect(buildTakeChargeCommand('PROJ-7', '')).not.toContain('--permission-mode plan');
  });
});

describe('takeChargeTabTitle', () => {
  it('names the key and the summary, with no project in front', () => {
    expect(takeChargeTabTitle('PROJ-123', '  Migrate to\n Angular 22 ')).toBe(
      'PROJ-123: Migrate to Angular 22',
    );
  });

  it('keeps the key when the summary is unknown', () => {
    expect(takeChargeTabTitle('PROJ-123', '')).toBe('PROJ-123');
  });

  it('survives the session name whitelist with its separator intact', () => {
    expect(safeSessionName(takeChargeTabTitle('PROJ-123', 'Use "$HOME" in `paths`'))).toBe(
      'PROJ-123: Use HOME in paths',
    );
  });
});

/*
 * Which tab a handed-over ticket lands in.
 *
 * Invisible until it is wrong, and it was wrong in the worse of the two directions: every handoff
 * shared one id, so `runProjectCommand` found the previous session still running and handed its tab
 * back. The second ticket's prompt never ran and the only symptom was a session ignoring you.
 */
describe('workActionId', () => {
  it('gives two different tickets two different tabs', () => {
    expect(workActionId(['PROJ-1'])).not.toBe(workActionId(['PROJ-2']));
  });

  it('sends the same ticket back to the tab already working it', () => {
    // Not unique-per-click on purpose: two agents on one worktree is worse than being blocked.
    expect(workActionId(['PROJ-1'])).toBe(workActionId(['PROJ-1']));
  });

  it('reads a batch as a set, so the order it was clicked in does not open a second tab', () => {
    expect(workActionId(['PROJ-2', 'PROJ-1'])).toBe(workActionId(['PROJ-1', 'PROJ-2']));
  });

  it('keeps the reserved prefix, which is what exempts the tab from reconciliation', () => {
    // `isUnreachable` tests it with `startsWith`: lose it and a settings save closes a running agent.
    expect(workActionId(['PROJ-1']).startsWith(RESERVED_ACTION_PREFIX)).toBe(true);
  });
});

describe('takeChargeActionId', () => {
  it('is one tab per ticket, and never the one Work on this opens', () => {
    expect(takeChargeActionId('PROJ-1')).toBe(takeChargeActionId('PROJ-1'));
    expect(takeChargeActionId('PROJ-1')).not.toBe(takeChargeActionId('PROJ-2'));
    expect(takeChargeActionId('PROJ-1')).not.toBe(workActionId(['PROJ-1']));
  });

  it('keeps the reserved prefix, and is not mistaken for a rule tab', () => {
    const id = takeChargeActionId('PROJ-1');
    expect(id.startsWith(RESERVED_ACTION_PREFIX)).toBe(true);
    expect(isRuleActionId(id)).toBe(false);
  });
});

describe('safeRepoName', () => {
  it('keeps what a folder name really contains', () => {
    expect(safeRepoName('web-app')).toBe('web-app');
    expect(safeRepoName('design.system_2')).toBe('design.system_2');
  });

  it('removes what a shell would read as syntax', () => {
    // The name lands inside a double-quoted argument, and bash expands `$` and backticks in there. A
    // configured project path is not renderer input, but the cost of the guard is one regular expression.
    expect(safeRepoName('web-app$(whoami)')).toBe('web-appwhoami');
    expect(safeRepoName('web "app"')).toBe('webapp');
  });

  it('reports nothing left rather than an empty name', () => {
    expect(safeRepoName('   ')).toBeNull();
    expect(safeRepoName('$`"')).toBeNull();
  });
});

describe('workTabTitle', () => {
  it('names the project, the key and the summary of one ticket', () => {
    expect(workTabTitle('web-app', ['PROJ-123'], 'Migrate to Angular 22')).toBe(
      'web-app - PROJ-123: Migrate to Angular 22',
    );
  });

  it('folds the line breaks and spaces a summary can hold', () => {
    expect(workTabTitle('web-app', ['PROJ-123'], '  Fix the\n  dropdown  ')).toBe(
      'web-app - PROJ-123: Fix the dropdown',
    );
  });

  it('keeps the project and the key when the summary is unknown', () => {
    expect(workTabTitle('web-app', ['PROJ-123'], '')).toBe('web-app - PROJ-123');
    expect(workTabTitle('web-app', ['PROJ-123'], '   ')).toBe('web-app - PROJ-123');
  });

  it('counts a batch, which has no single summary', () => {
    expect(workTabTitle('web-app', ['PROJ-1', 'PROJ-2'], 'ignored')).toBe('web-app - 2 tickets');
  });

  it('survives the session name whitelist with its separators intact', () => {
    // The title is also passed as `--name`, and the summary is a colleague's text.
    expect(safeSessionName(workTabTitle('web-app', ['PROJ-123'], 'Use "$HOME" in `paths`'))).toBe(
      'web-app - PROJ-123: Use HOME in paths',
    );
  });
});

describe('resolveWorkspaceRoot', () => {
  const exists = (path: string): boolean => path === 'C:/workspace';

  it('starts in the workspace, so the session inherits what lives above the repositories', () => {
    expect(resolveWorkspaceRoot('C:/workspace', 'C:/workspace/repos/web-app', exists)).toBe(
      'C:/workspace',
    );
  });

  it('falls back to the repository when the configured root is not on disk', () => {
    // A pty spawned on a missing directory fails, and the tab would close on an error about a path
    // nobody typed today. The fallback is what every version before this one did.
    expect(resolveWorkspaceRoot('C:/gone', 'C:/workspace/repos/web-app', exists)).toBe(
      'C:/workspace/repos/web-app',
    );
  });

  it('treats an empty setting as "start in the repository"', () => {
    // A real answer, not a missing one: it is how the previous behaviour stays available.
    expect(resolveWorkspaceRoot('', 'C:/workspace/repos/web-app', exists)).toBe(
      'C:/workspace/repos/web-app',
    );
    expect(resolveWorkspaceRoot('   ', 'C:/workspace/repos/web-app', exists)).toBe(
      'C:/workspace/repos/web-app',
    );
  });
});

describe('plan mode', () => {
  it('starts the interactive program with the plan arguments and the model', () => {
    expect(buildPlanCommand(CLAUDE_CODE_PROFILE, 'opus')).toBe(
      'claude --model "opus" --permission-mode plan --allow-dangerously-skip-permissions',
    );
    expect(buildPlanCommand(CLAUDE_CODE_PROFILE)).toBe(
      'claude --permission-mode plan --allow-dangerously-skip-permissions',
    );
  });

  it('is unavailable for a profile with no plan arguments', () => {
    expect(buildPlanCommand({ ...CLAUDE_CODE_PROFILE, planArgs: '' })).toBe('');
  });

  it('hands a ticket over in plan mode with the asking prompt', () => {
    const command = buildWorkCommand(['PROJ-1'], 'web-app', '', CLAUDE_CODE_PROFILE, 'plan', SKILL);
    expect(command).toBe(
      'claude --permission-mode plan --allow-dangerously-skip-permissions "/ticket PROJ-1 in the web-app repository"',
    );
    expect(command).not.toContain('--dangerously-skip-permissions "');
  });

  it('gives a stored profile the default arguments only when it runs the same program', () => {
    const stored = { ...CLAUDE_CODE_PROFILE } as Record<string, unknown>;
    delete stored['planArgs'];
    expect(readProfile(stored).planArgs).toBe(CLAUDE_CODE_PROFILE.planArgs);
    expect(readProfile({ ...stored, interactive: 'codex {model}' }).planArgs).toBe('');
    expect(readProfile({ ...stored, interactive: 'codex', planArgs: '--plan' }).planArgs).toBe('--plan');
  });
});
