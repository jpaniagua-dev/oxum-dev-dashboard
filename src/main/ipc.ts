import { homedir, release } from 'node:os';
import { basename } from 'node:path';
import { app, BrowserWindow, clipboard, dialog, ipcMain, shell } from 'electron';
import {
  type AgentNotReopened,
  type AgentOpenResult,
  GIT_COMMIT_ACTION_ID,
  GIT_MERGE_ACTION_ID,
  IpcChannel,
  ISSUE_KEY_PATTERN,
  RESERVED_ACTION_PREFIX,
  REPO_SLUG_PATTERN,
  workActionId,
  WORK_BATCH_LIMIT,
  WORKTREE_ACTION_ID,
  type AppSettings,
  type BootstrapState,
  type GitCommitDetail,
  type GitRemoteTags,
  type GitDiff,
  type GitDiffTarget,
  type GitRepoState,
  type GeneratedCommit,
  type GitNotice,
  type GitResult,
  type GitSequencerOp,
  type GitStashOp,
  type OpenShellRequest,
  type Project,
  type ProjectCandidate,
  type ProjectConfig,
  type ProjectId,
  type ProjectRow,
  type IssueTransition,
  type JiraConfig,
  type JiraState,
  type AutoRunRecord,
  type TriageHandoff,
  type TriageState,
  type TriageTicketRun,
  type ProjectValidation,
  type PullReviewState,
  type PullReviewTarget,
  type RepoPulls,
  type RepoWorktrees,
  type ShellProfile,
  type TerminalGroup,
  type TerminalId,
  type JiraTestDraft,
  type UpdateNotice,
  type WorktreeCommand,
  type ThemeMode,
  type ThemeState,
} from '@shared/contracts.js';
import {
  applyStash,
  checkoutBranch,
  checkoutRemoteBranch,
  cherryPick,
  createBranch,
  discardPaths,
  planMerge,
  readBranches,
  readCommitDetail,
  readDiff,
  readRepoState,
  readSequencer,
  resolveSequencer,
  stagePaths,
  stashPush,
  sync,
  undoLastCommit,
} from './git/git-commands.js';
import {
  createTag,
  deleteLocalTag,
  pushTag,
  pushTagPlan,
  readRemoteTags,
} from './git/git-tags.js';
import { readTagWorkflows, workflowsForTag } from './git/tag-workflows.js';
import { sanitizeColumns } from '@shared/terminal-groups.js';
import { generateCommitMessage } from './git/generate-commit.js';
import { branchNameFor } from '@shared/branch-name.js';
import { readGitState, readRemoteSlug } from './git/git-service.js';
import { readRepoWorktrees } from './git/git-worktrees.js';
import { GIT_PTY_FILE } from './git/run-git.js';
import { readAllWorktrees } from './git/git-worktrees.js';
import {
  buildWorktreeCommand,
  parseWorktreeCommand,
} from './git/worktree-command.js';
import {
  configFromPath,
  detectCandidates,
  findProject,
  validateProjects,
} from './projects/registry.js';
import type { PullMonitor } from './github/pull-monitor.js';
import type { JiraMonitor } from './jira/jira-monitor.js';
import {
  applyTransition,
  assignIssue,
  readMyAccountId,
  readTransitions,
  type JiraCredentials,
} from './jira/jira-service.js';
import {
  describeStart,
  readStartContext,
  startIssue,
  type StartReport,
} from './jira/jira-start.js';
import { terminalCompat } from './terminal/windows-pty.js';
import type { ProjectMonitor } from './projects/project-monitor.js';
import { setDraft } from './github/gh-write.js';
import { buildHeadlessCommand, describeCommand, readProfile, splitCommand } from '@shared/agent-profile.js';
import { resolveCommand } from './spawn/command-resolve.js';
import { AGENT_TEST_TIMEOUT_MS, runAgent } from './agent/run-agent.js';
import { findFreePort, withPort } from './projects/free-port.js';
import type { PullReviewService } from './review/review-service.js';
import type { AutoRunRecords } from './autorun/auto-run-store.js';
import type { TriageService } from './triage/triage-service.js';
import {
  buildInteractiveCommand,
  buildWorkCommand,
  launchArgs,
  resolveWorkspaceRoot,
  workTabTitle,
} from './triage/work-command.js';
import {
  prepareConversation,
  renameCodexThread,
  type PreparedConversation,
} from './terminal/codex-conversation.js';
import { LOCAL_ONLY_KEYS, asPatch } from './store/settings-patch.js';
import type { SettingsStore } from './store/settings-store.js';
import { resolveBashProfile, resolveDefaultProfile } from './terminal/shell-profiles.js';
import { resolveShellCommand, type TerminalManager } from './terminal/terminal-manager.js';
import { slashCommandEnvironment } from './terminal/terminal-environment.js';
import type { ThemeController } from './theme.js';
import { noteFromTicket } from '@shared/session-note.js';
import type { AutomationRule } from '@shared/automation.js';
import type { AutomationState } from '@shared/contracts.js';
import { parseRule } from './automation/automation-store.js';
import type { VaultResult } from '@shared/contracts.js';
import type {
  VaultFileBinding,
  VaultFileCard,
  VaultSecretInput,
  VaultState,
} from '@shared/vault.js';
import {
  describeExpiryChoice,
  sanitizeLifetime,
  sanitizeVaultFileBinding,
  sanitizeVaultText,
  sanitizeVaultVariableName,
} from '@shared/vault.js';
import { removeExpiredFiles, type VaultFiles } from './vault/vault-files.js';
import type { VaultStore } from './vault/vault-store.js';
import type { ExtensionsService } from './extensions/extensions-service.js';
import type { ExplorerService } from './explorer/explorer-service.js';
import type { EditorWindows } from './editor/editor-windows.js';
import type { PanelEditor } from './editor/panel-editor.js';
import {
  sanitizeEditorLine,
  sanitizeExplorerPath,
  type ExplorerFiles,
  type ExplorerListing,
  type ExplorerOpenResult,
  type PanelEditorState,
} from '@shared/explorer.js';
import type { EditorStart, TerminalSession, TerminalSize } from '@shared/contracts.js';
import type { LocalTicketStore } from './tickets/local-ticket-store.js';
import type { DigestService } from './today/digest-service.js';
import type { TipeeMonitor } from './today/tipee-monitor.js';
import { wantsDigest, type TodayDigestState } from '@shared/today.js';
import { sanitizeTipeeUrl, type TipeeState } from '@shared/tipee.js';
import { existingFolder, runFolder } from './projects/run-folder.js';
import { existsSync } from 'node:fs';
import { readFile as readTextFile, writeFile as writeTextFile } from 'node:fs/promises';
import { planImport, toTeamConfig } from '@shared/team-config.js';
import {
  createWorktree,
  pullWorktree,
  removeWorktree,
  renameWorktree,
  worktreesRootFor,
} from './git/native-worktree.js';
import type { DecisionResult, DecisionsState } from '@shared/decisions.js';
import type { DecisionService } from './decisions/decision-service.js';
import {
  LOCAL_KEY_PREFIX,
  readDraft,
  type LocalTicketResult,
  type LocalTicketsState,
} from '@shared/local-tickets.js';
import {
  readExtensionAction,
  shellSafeText,
  type ExtensionsResult,
  type ExtensionsView,
} from '@shared/extensions.js';

export interface IpcDependencies {
  /** Live project list, re-read on every call since settings can change it at any time. */
  readonly projects: () => readonly Project[];
  readonly monitor: () => ProjectMonitor;
  readonly pulls: () => PullMonitor;
  readonly jira: () => JiraMonitor;
  readonly todayDigest: () => DigestService;
  /** The agent tabs of the previous run that this launch did not reopen, with why. */
  readonly agentsNotReopened: () => readonly AgentNotReopened[];
  readonly tipee: () => TipeeMonitor;
  /** Writes the time tracking password to its encrypted file. Never reads it back towards the renderer. */
  readonly saveTipeePassword: (password: string) => Promise<{ ok: boolean; message: string }>;
  readonly hasTipeePassword: () => Promise<boolean>;
  readonly triage: () => TriageService;
  readonly automations: () => AutomationState;
  readonly saveAutomationRules: (rules: readonly AutomationRule[]) => Promise<AutomationState>;
  readonly forgetAutomation: (ruleId: string, targetId: string | null) => Promise<AutomationState>;
  readonly clearAutomationLog: () => AutomationState;
  readonly vault: () => VaultStore;
  readonly vaultFiles: () => VaultFiles;
  /** Metadata only, never secret values. */
  readonly vaultState: () => VaultState;
  /** Pushes the vault to the dashboard after a change. Routed, never broadcast: see the channel. */
  readonly pushVault: () => VaultState;
  readonly decisions: () => DecisionService;
  readonly extensions: () => ExtensionsService;
  readonly explorer: () => ExplorerService;
  readonly editors: () => EditorWindows;
  readonly panelEditor: () => PanelEditor;
  readonly localTickets: () => LocalTicketStore;
  /** The triage file, named in the built-in handoff prompt so a session can read the notes. */
  readonly triageFile: string;
  /** The last update check's answer. */
  readonly update: () => UpdateNotice | null;
  readonly pullReview: () => PullReviewService;
  readonly autoRuns: () => AutoRunRecords;
  /** Starts a feedback pass by hand, through the same gate the watcher uses. */
  readonly runFeedbackPass: (
    ticketKey: string,
  ) => Promise<{ terminalId: TerminalId | null; result: GitResult }>;
  /** Writes the Jira token to the encrypted store. Never reads it back towards the renderer. */
  readonly saveJiraToken: (token: string) => Promise<{ ok: boolean; message: string }>;
  readonly jiraConfig: () => JiraConfig;
  readonly testJira: (draft: JiraTestDraft | null) => Promise<{ ok: boolean; message: string }>;
  /** Credentials for one Jira write, or null when the connection is incomplete. */
  readonly jiraCredentials: () => Promise<JiraCredentials | null>;
  /** Called after a successful write, to refresh the views without waiting for the poll. */
  readonly afterJiraWrite: () => void;
  /**
   * Persists a commit message and hands back the file `git commit -F` will read.
   *
   * Injected rather than called directly: resolving the folder means asking Electron where
   * `userData` lives, and this module is already the one place that must stay testable without an
   * Electron runtime around it.
   */
  readonly writeCommitMessage: (projectId: ProjectId, message: string) => Promise<string>;
  readonly terminals: TerminalManager;
  readonly settings: SettingsStore;
  readonly theme: ThemeController;
  /** Profiles available for new tabs, recomputed when settings change. */
  readonly profiles: () => ShellProfile[];
  /** Current terminal geometry, so a spawned process starts at the right size. */
  readonly terminalSize: () => { cols: number; rows: number };
  /** Rebuilds everything that depends on the project list. */
  readonly reloadProjects: () => Promise<void>;
  /**
   * Opens the native folder picker.
   *
   * The calling window is passed through so the dialog is parented to whichever window asked: a
   * picker anchored to the dashboard while the user is in the settings window looks like a freeze.
   */
  readonly pickFolder: (title: string, parent: BrowserWindow | null) => Promise<string | null>;
  /** Opens or focuses the settings window, optionally on one project's configuration only. */
  readonly openSettings: (projectId: ProjectId | null) => Promise<void>;
  readonly settingsScope: () => ProjectId | null;
  /** Records unsaved edits in the settings window, so closing it can ask first. */
  readonly setSettingsDirty: (dirty: boolean) => void;
  /** Pushes settings to every window, after a change that alters more than the caller's own state. */
  readonly broadcastSettings: (settings: AppSettings) => void;
  /**
   * Tells the dashboard how a write it could not wait for turned out.
   *
   * The dashboard only, like `GitPolled`: the settings window has no Git tab to show it in.
   */
  readonly notifyGit: (notice: GitNotice) => void;
}

/**
 * Registers every IPC handler.
 *
 * This module is the complete list of what the renderer may ask the main process to do; it holds no
 * privileged capability of its own.
 */
export function registerIpcHandlers(deps: IpcDependencies): void {
  ipcMain.handle(IpcChannel.Bootstrap, async (): Promise<BootstrapState> => ({
    projects: [...deps.projects()],
    settings: deps.settings.get(),
    theme: deps.theme.state(),
    // `app.getVersion()` rather than an import of `package.json`: in a packaged build that file is
    // inside the asar and the renderer is a bundle, so an import would ship the number that was true
    // at build time in a place nothing updates.
    appVersion: app.getVersion(),
    shellProfiles: deps.profiles(),
    terminals: deps.terminals.sessions(),
    layout: deps.terminals.layout(),
    pulls: deps.pulls().rows(),
    pullReview: deps.pullReview().state(),
    jira: deps.jira().state(),
    jiraConfig: deps.jiraConfig(),
    terminalCompat: terminalCompat(process.platform, release()),
    todayDigest: deps.todayDigest().state(),
    tipee: deps.tipee().state(),
    agentsNotReopened: deps.agentsNotReopened(),
  }));

  ipcMain.handle(IpcChannel.RefreshNow, async (): Promise<ProjectRow[]> => deps.monitor().refreshAll());

  ipcMain.handle(IpcChannel.PullsRefresh, async (): Promise<RepoPulls[]> =>
    deps.pulls().refreshNow(),
  );

  /* -------------------------------------------------------- pull request review */

  /*
   * Checks a pull request out and starts its dev server on a free port.
   *
   * The gesture the whole review feature is built around for a reader who guarantees consistency:
   * part of what they check is not in a diff, it is on screen, so a pull request has to be openable
   * the way they would open their own branch.
   *
   * Two steps, chained on the first one's exit code, because they cannot be one:
   *
   * 1. `wt pr <repo> <n>` in a terminal tab. The helper owns the worktree life cycle (it junctions
   *    `node_modules`, which is what makes step 2 take seconds rather than an `npm install`), and
   *    this app deliberately never creates a worktree itself.
   * 2. The project's own `server` action, in that folder, with the port replaced by a free one so it
   *    does not fight the dev server already running in the main checkout.
   *
   * The folder is **read back from git** rather than assumed: `_WT_ROOT` lives in the helper, and
   * guessing a path the helper decides would break the first time somebody moves their worktrees.
   */
  ipcMain.handle(
    IpcChannel.PullReviewWorkspace,
    async (
      _event,
      projectId: unknown,
      number: unknown,
    ): Promise<{ terminalId: TerminalId | null; result: GitResult }> => {
      const project = resolveProject(deps.projects(), projectId);
      const pullNumber = Number(number);
      if (project === undefined || !Number.isInteger(pullNumber) || pullNumber <= 0) {
        return { terminalId: null, result: { ok: false, message: 'Unknown pull request' } };
      }

      const helper = deps.settings.get().worktreeHelper.trim();
      const repoFolder = basename(project.path);
      if (helper.length === 0) {
        // The app's own checkout, then the server, the same two steps without a terminal tab.
        const pulled = await pullWorktree(
          project.path,
          worktreesRootFor(deps.settings.get().worktreesRoot, project.path),
          pullNumber,
        );
        if (pulled.ok) {
          void startWorkspaceServer(deps, project, `pr-${pullNumber}-${repoFolder}`, pullNumber);
        }
        return { terminalId: null, result: { ok: pulled.ok, message: pulled.message } };
      }

      const profile = resolveBashProfile(deps.profiles(), deps.settings.get().defaultShellProfileId);
      if (profile === undefined) {
        return {
          terminalId: null,
          result: { ok: false, message: `No bash profile: "${helper}" cannot be launched` },
        };
      }

      const built = buildWorktreeCommand({ kind: 'pull', number: pullNumber }, repoFolder, helper);
      if (built.command === undefined) {
        return { terminalId: null, result: { ok: false, message: built.error } };
      }

      const folder = `pr-${pullNumber}-${repoFolder}`;
      const resolved = resolveShellCommand(profile, built.command);
      const terminalId = deps.terminals.runProjectCommand({
        project,
        actionId: WORKTREE_ACTION_ID,
        title: `${project.label} · ${helper} pr ${pullNumber}`,
        file: resolved.file,
        args: resolved.args,
        size: deps.terminalSize(),
        profileId: profile.id,
        onExit: (exitCode, stopped) => {
          if (stopped || exitCode !== 0) {
            // The tab already shows why. Saying it again here would be a second voice on one failure.
            return;
          }
          void startWorkspaceServer(deps, project, folder, pullNumber);
        },
      });

      return {
        terminalId,
        result:
          terminalId === null
            ? { ok: false, message: 'Could not open the tab' }
            : { ok: true, message: `${built.command} launched` },
      };
    },
  );


  /*
   * The target is narrowed here rather than trusted, like every other payload that reaches this
   * process. An unrecognised kind becomes `all`, which is the mode that reviews the most and posts
   * under exactly the same rules: the safe default of the three is the one that cannot silently
   * review fewer pull requests than the reader believes.
   */
  ipcMain.handle(
    IpcChannel.PullReviewRun,
    async (_event, target: unknown): Promise<PullReviewState> =>
      deps.pullReview().run(asReviewTarget(target)),
  );

  ipcMain.handle(IpcChannel.PullReviewCancel, async (): Promise<PullReviewState> =>
    deps.pullReview().cancel(),
  );

  /*
   * The three review events, asked for by hand.
   *
   * The event is narrowed to the three GitHub accepts and anything else is refused outright rather
   * than defaulted: there is no safe default among "approve", "block" and "say something", so a
   * payload that does not name one is a bug and is treated as one.
   */
  ipcMain.handle(
    IpcChannel.PullReviewSubmit,
    async (_event, slug: unknown, number: unknown, event: unknown): Promise<PullReviewState> => {
      const id = Number(number);
      const known = event === 'APPROVE' || event === 'REQUEST_CHANGES' || event === 'COMMENT';
      if (typeof slug !== 'string' || !REPO_SLUG_PATTERN.test(slug) || !Number.isInteger(id) || !known) {
        return deps.pullReview().state();
      }
      return deps.pullReview().submitManual(slug, id, event);
    },
  );

  // An approval with no review behind it: the sha is the head the list showed, and must be one.
  ipcMain.handle(
    IpcChannel.PullApproveDirect,
    async (
      _event,
      slug: unknown,
      number: unknown,
      headSha: unknown,
    ): Promise<{ ok: boolean; message: string }> => {
      const id = Number(number);
      if (
        typeof slug !== 'string' ||
        !REPO_SLUG_PATTERN.test(slug) ||
        !Number.isInteger(id) ||
        typeof headSha !== 'string' ||
        !/^[0-9a-f]{40}$/i.test(headSha)
      ) {
        return { ok: false, message: 'That pull request could not be read' };
      }
      return deps.pullReview().approveDirectly(slug, id, headSha);
    },
  );

  ipcMain.handle(
    IpcChannel.PullReviewRetract,
    async (_event, slug: unknown, number: unknown): Promise<PullReviewState> => {
      const id = Number(number);
      if (typeof slug !== 'string' || !REPO_SLUG_PATTERN.test(slug) || !Number.isInteger(id)) {
        return deps.pullReview().state();
      }
      return deps.pullReview().retract(slug, id);
    },
  );

  /*
   * One real run, which is the only thing that proves a profile.
   *
   * The prompt is deliberately trivial, so what is being measured is the **plumbing**: does the
   * binary exist, does the flag mean "answer and exit", does the prompt get in, does an answer come
   * out in the shape the profile claims. A heavier prompt would measure the model instead, and take
   * minutes doing it.
   *
   * The command line goes back in the message, success or failure. It is the whole point: a headless
   * run has no terminal tab, so without it a wrong flag reads as thirty seconds of nothing.
   */
  ipcMain.handle(
    IpcChannel.AgentTest,
    async (_event, payload: unknown): Promise<{ ok: boolean; message: string }> => {
      const profile = readProfile(payload, deps.settings.get().agentProfile);
      const { file, args } = buildHeadlessCommand(profile, {});
      const command = describeCommand(file, args);
      if (file.length === 0) {
        return { ok: false, message: 'No command configured' };
      }

      const run = await runAgent({
        profile,
        cwd: runFolder(deps.settings.get().projectsRoot),
        prompt: 'Reply with the single word READY and nothing else.',
        timeoutMs: AGENT_TEST_TIMEOUT_MS,
        label: profile.label,
      });

      if (!run.ok) {
        // `runAgent` already appends the command to its own errors, so it is not repeated here.
        return { ok: false, message: run.error ?? `${profile.label} did not answer` };
      }
      const answer = run.answer.trim().split(/\r?\n/)[0] ?? '';
      // The interactive command opens an interface, so it cannot be run here, but its program can be
      // found: it is the one every ticket tab starts, and a wrong one only showed there.
      const interactive = splitCommand(profile.interactive)[0] ?? '';
      const found = interactive.length > 0 && (await resolveCommand(interactive)) !== null;
      return {
        ok: found,
        message: found
          ? `${profile.label} answered "${answer.slice(0, 60)}"  ·  ${command}`
          : `${profile.label} answered, but the interactive command's program "${interactive}" was not found`,
      };
    },
  );

  ipcMain.handle(
    IpcChannel.PullReviewBody,
    async (_event, slug: unknown, number: unknown): Promise<string> => {
      const id = Number(number);
      if (typeof slug !== 'string' || !REPO_SLUG_PATTERN.test(slug) || !Number.isInteger(id)) {
        return '';
      }
      return deps.pullReview().bodyOf(slug, id);
    },
  );

  ipcMain.handle(
    IpcChannel.PullReviewDraft,
    async (_event, projectId: unknown, number: unknown, draft: unknown): Promise<GitResult> => {
      const project = resolveProject(deps.projects(), projectId);
      const id = Number(number);
      if (project === undefined || !Number.isInteger(id)) {
        return { ok: false, message: 'Unknown pull request' };
      }
      if (!deps.settings.get().reviewWritesEnabled) {
        // The same master switch as every other write. A state change is smaller than a review and
        // it is still this app speaking on GitHub under its owner's name.
        return { ok: false, message: 'Writing to GitHub is turned off in the settings' };
      }
      // From the poll's rows rather than resolved again: the monitor already caches one slug per
      // project for the whole session, and a second resolver would be a second answer to "which
      // repository is this", which is the drift `verdictFor` and `isStaged` were merged to avoid.
      const slug = deps.pulls().rows().find((row) => row.projectId === project.id)?.slug ?? null;
      if (slug === null) {
        return { ok: false, message: 'This repository has no GitHub remote' };
      }
      const outcome = await setDraft(slug, id, draft === true);
      if (outcome.kind === 'posted') {
        deps.pulls().refreshNow().catch(() => undefined);
        return { ok: true, message: draft === true ? `#${id} is back to draft` : `#${id} is ready for review` };
      }
      return { ok: false, message: outcome.message };
    },
  );

  ipcMain.handle(
    IpcChannel.PullReviewDismiss,
    async (_event, slug: unknown, number: unknown): Promise<PullReviewState> => {
      const id = Number(number);
      if (typeof slug !== 'string' || !REPO_SLUG_PATTERN.test(slug) || !Number.isInteger(id)) {
        return deps.pullReview().state();
      }
      return deps.pullReview().dismiss(slug, id);
    },
  );

  ipcMain.handle(IpcChannel.JiraRefresh, async (): Promise<JiraState> => deps.jira().refreshNow());

  /* ---------------------------------------------------------------- today */

  // Refused while no Microsoft 365 card is on: a run reaches an account, so it needs the switch.
  ipcMain.handle(IpcChannel.TodayDigestRefresh, async (_event, force: unknown): Promise<TodayDigestState> => {
    const digest = deps.todayDigest();
    if (!wantsDigest(deps.settings.get().todayChannels)) {
      return digest.state();
    }
    return force === true ? digest.refresh() : digest.refreshIfStale();
  });

  ipcMain.handle(IpcChannel.TodayDigestTest, async (): Promise<{ ok: boolean; message: string }> =>
    deps.todayDigest().test(),
  );

  ipcMain.handle(IpcChannel.TipeeRefresh, async (): Promise<TipeeState> => deps.tipee().refreshNow());

  ipcMain.handle(IpcChannel.TipeeTest, async (_event, raw: unknown): Promise<{ ok: boolean; message: string }> => {
    const record = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
    const text = (key: string): string => (typeof record[key] === 'string' ? (record[key] as string) : '');
    const url = sanitizeTipeeUrl(text('url'));
    if (url.length === 0) {
      return { ok: false, message: 'The address must be an https:// address' };
    }
    return deps.tipee().test({ url, user: text('user').trim(), password: text('password') });
  });

  ipcMain.handle(
    IpcChannel.TipeeSavePassword,
    async (_event, password: unknown): Promise<{ ok: boolean; message: string }> =>
      deps.saveTipeePassword(typeof password === 'string' ? password : ''),
  );

  ipcMain.handle(IpcChannel.TipeeHasPassword, async (): Promise<boolean> => deps.hasTipeePassword());

  /* --------------------------------------------------------------- triage */

  ipcMain.handle(IpcChannel.TriageRefresh, async (): Promise<TriageState> => deps.triage().refresh());

  /*
   * The sprint id arrives from the renderer and is coerced here rather than trusted: it ends up in a
   * Jira path, and the service also matches it against the sprint list before doing anything.
   *
   * The mode is narrowed the same way, and anything unrecognised becomes `full`. That default is the
   * safe one of the two: a full run re-reads tickets that already had a verdict, which costs minutes,
   * whereas an unintended `new` would silently leave tickets unclassified and look like a sprint that
   * holds fewer than it does.
   */
  ipcMain.handle(
    IpcChannel.TriageAnalyse,
    async (_event, sprintId: unknown, mode: unknown): Promise<TriageState> => {
      const id = Number(sprintId);
      if (!Number.isInteger(id)) {
        return deps.triage().state();
      }
      return deps.triage().analyse(id, mode === 'new' ? 'new' : 'full');
    },
  );

  // One ticket from the Tickets tab. The key goes into a Jira URL, hence the pattern before anything.
  ipcMain.handle(
    IpcChannel.TriageAnalyseTicket,
    async (_event, issueKey: unknown): Promise<TriageTicketRun> => {
      const key = typeof issueKey === 'string' ? issueKey.trim().toUpperCase() : '';
      if (!ISSUE_KEY_PATTERN.test(key)) {
        return { state: deps.triage().state(), ticket: null, error: 'Not a ticket key' };
      }
      return deps.triage().analyseTicket(key);
    },
  );

  /*
   * Drops one row from a stored analysis.
   *
   * The key is validated like every other one that reaches this process, even though it never leaves
   * it: this one is only ever compared against what is on disk, and the pattern costs nothing next to
   * being the single place a key is not checked.
   */
  ipcMain.handle(
    IpcChannel.TriageDismiss,
    async (_event, sprintId: unknown, issueKey: unknown): Promise<TriageState> => {
      const id = Number(sprintId);
      const key = typeof issueKey === 'string' ? issueKey.trim().toUpperCase() : '';
      if (!Number.isInteger(id) || !ISSUE_KEY_PATTERN.test(key)) {
        return deps.triage().state();
      }
      return deps.triage().dismiss(id, key);
    },
  );

  /* ------------------------------------------------------------------ git */

  /*
   * The Git tab's channels are all **pull**, with no monitor behind them.
   *
   * Only one repository is ever on screen, and branches, history and status for every project would
   * be several times the work of the strip's own git poll for something nobody is looking at. The
   * renderer asks when it shows the tab, when the selection changes and after every write, which is
   * exactly when the answer can have changed.
   */

  // Reads the whole workspace's worktrees in one pass. `deps.projects()` rather than a stored list,
  // like every other handler here: a project added a second ago must appear in the next read.
  ipcMain.handle(
    IpcChannel.WorktreesRead,
    async (): Promise<RepoWorktrees[]> => readAllWorktrees(deps.projects()),
  );

  /*
   * Creates, renames or removes a worktree, by running the shell helper in a terminal tab.
   *
   * The one gesture in the strip that deletes something, and the reason it goes through a tab rather
   * than an `execFile` is the same reason the commit does: the helper reports which junction it
   * unlinked, whether git refused on uncommitted work and which branch it kept because it is not
   * merged. Swallowing that would replace it with a one-line verdict this app writes about a command it
   * did not run.
   *
   * The repository folder comes from the **configured path**, never from the payload: the renderer says
   * which project, and the only thing it can name freely is a label the builder puts through a
   * whitelist. `resolveBashProfile` for the shell, because the helper is a bash **function** and the
   * quoting the builder emits is POSIX.
   */
  ipcMain.handle(
    IpcChannel.WorktreeRun,
    async (
      _event,
      projectId: unknown,
      payload: unknown,
    ): Promise<{ terminalId: TerminalId | null; result: GitResult }> => {
      const project = resolveProject(deps.projects(), projectId);
      if (project === undefined) {
        return { terminalId: null, result: { ok: false, message: 'Project not found' } };
      }
      const command = parseWorktreeCommand(payload);
      if (command === null) {
        return { terminalId: null, result: { ok: false, message: 'Invalid worktree command' } };
      }

      const helper = deps.settings.get().worktreeHelper.trim();
      if (helper.length === 0) {
        return { terminalId: null, result: await runNativeWorktree(deps, project, command) };
      }

      const profile = resolveBashProfile(
        deps.profiles(),
        deps.settings.get().defaultShellProfileId,
      );
      if (profile === undefined) {
        return {
          terminalId: null,
          result: {
            ok: false,
            message: `No bash profile: "${helper}" cannot be launched`,
          },
        };
      }

      const built = buildWorktreeCommand(command, basename(project.path), helper);
      if (built.command === undefined) {
        return { terminalId: null, result: { ok: false, message: built.error } };
      }

      const resolved = resolveShellCommand(profile, built.command);
      const terminalId = deps.terminals.runProjectCommand({
        project,
        actionId: WORKTREE_ACTION_ID,
        title: `${project.label} · ${helper}`,
        file: resolved.file,
        args: resolved.args,
        size: deps.terminalSize(),
        profileId: profile.id,
      });

      return {
        terminalId,
        result:
          terminalId === null
            ? { ok: false, message: 'Could not open the tab' }
            : { ok: true, message: `${built.command} launched in ${project.label}` },
      };
    },
  );

  ipcMain.handle(
    IpcChannel.GitState,
    async (_event, projectId: unknown): Promise<GitRepoState | null> => {
      const project = resolveProject(deps.projects(), projectId);
      return project === undefined ? null : readRepoState(project);
    },
  );

  ipcMain.handle(
    IpcChannel.GitDiff,
    async (_event, projectId: unknown, target: unknown): Promise<GitDiff> => {
      const project = resolveProject(deps.projects(), projectId);
      const parsed = asDiffTarget(target);
      if (project === undefined || parsed === null) {
        return { title: '', lines: [], note: 'Project or file not found.' };
      }
      return readDiff(project.path, parsed);
    },
  );

  ipcMain.handle(
    IpcChannel.GitCommitDetail,
    async (_event, projectId: unknown, sha: unknown): Promise<GitCommitDetail> => {
      const project = resolveProject(deps.projects(), projectId);
      const value = typeof sha === 'string' ? sha : '';
      if (project === undefined) {
        return { sha: value, message: '', files: [], error: 'Project not found' };
      }
      return readCommitDetail(project.path, value);
    },
  );

  /*
   * Writes a commit message from the staged diff, with a headless Claude Code run.
   *
   * The branch is read here rather than taken from the renderer: it goes into the prompt as the place
   * a ticket key lives, and a value the renderer could get wrong would put the wrong key in a subject
   * line. `amend` does come from the renderer, because it is a draft nothing has saved yet.
   */
  ipcMain.handle(
    IpcChannel.GitGenerateMessage,
    async (_event, projectId: unknown, amend: unknown): Promise<GeneratedCommit> => {
      const project = resolveProject(deps.projects(), projectId);
      if (project === undefined) {
        return { ok: false, message: '', error: 'Project not found' };
      }
      const state = await readGitState(project.path);
      return generateCommitMessage(project, {
        amend: amend === true,
        branch: state.branch,
        model: deps.settings.get().agentCommitModel,
        profile: deps.settings.get().agentProfile,
      });
    },
  );

  ipcMain.handle(
    IpcChannel.GitBranchCreate,
    async (_event, projectId: unknown, name: unknown, checkout: unknown): Promise<GitResult> => {
      const project = resolveProject(deps.projects(), projectId);
      if (project === undefined || typeof name !== 'string') {
        return { ok: false, message: 'Project not found' };
      }
      return createBranch(project.path, name, checkout === true);
    },
  );

  ipcMain.handle(
    IpcChannel.GitCheckout,
    async (_event, projectId: unknown, name: unknown): Promise<GitResult> => {
      const project = resolveProject(deps.projects(), projectId);
      if (project === undefined || typeof name !== 'string') {
        return { ok: false, message: 'Project not found' };
      }
      return checkoutBranch(project.path, name);
    },
  );

  ipcMain.handle(
    IpcChannel.GitStage,
    async (_event, projectId: unknown, paths: unknown, staged: unknown): Promise<GitResult> => {
      const project = resolveProject(deps.projects(), projectId);
      if (project === undefined) {
        return { ok: false, message: 'Project not found' };
      }
      const list = Array.isArray(paths)
        ? paths.filter((entry): entry is string => typeof entry === 'string' && entry.length > 0)
        : [];
      return stagePaths(project.path, list, staged === true);
    },
  );

  /*
   * Throws away what was done to a set of files, behind a confirmation.
   *
   * The confirmation lives **here** and not in the renderer, for the reason every other question the
   * app asks does: a page under this CSP has no dialog worth the name, and the two it could use
   * (`window.confirm`, a modal of our own) are respectively unstyleable and the exact pattern the
   * settings modal was removed for. A `showMessageBox` on the parent window is also the only form
   * that cannot be dismissed by clicking somewhere else, which is what a question about losing work
   * has to be.
   *
   * Asked **before** anything is touched, and `ok: false` is what a cancel looks like from the
   * renderer: it never learns whether the dialog was answered or the command refused, both being
   * "nothing happened", and neither is worth a different line in the status bar.
   *
   * The count comes from the paths asked for rather than from git, because the question has to be on
   * screen before the repository is read; `discardPaths` re-reads the list itself and is the authority
   * on what is actually destroyed.
   */
  ipcMain.handle(
    IpcChannel.GitDiscard,
    async (event, projectId: unknown, paths: unknown): Promise<GitResult> => {
      const project = resolveProject(deps.projects(), projectId);
      if (project === undefined) {
        return { ok: false, message: 'Project not found' };
      }
      const list = Array.isArray(paths)
        ? paths.filter((entry): entry is string => typeof entry === 'string' && entry.length > 0)
        : [];
      if (list.length === 0) {
        return { ok: false, message: 'No file selected' };
      }
      if (!(await confirmDiscard(event, project.label, list))) {
        return { ok: false, message: 'Nothing discarded' };
      }
      return discardPaths(project.path, list);
    },
  );

  /**
   * Commits what is staged, in a terminal tab.
   *
   * The one write that does **not** go through `execFile`, and the reason is the pre-commit hooks:
   * `husky` and `lint-staged` can run for half a minute and print everything worth reading about why
   * a commit was refused. Run silently, all of that would be reduced to a one-line failure; run in a
   * tab, it is watched exactly as it would be from a shell — which is also what the whole app's
   * "every action ends in a terminal tab" rule asks for.
   */
  ipcMain.handle(
    IpcChannel.GitCommit,
    async (
      _event,
      projectId: unknown,
      message: unknown,
      amend: unknown,
      push: unknown,
    ): Promise<{ terminalId: TerminalId | null; result: GitResult }> => {
      const project = resolveProject(deps.projects(), projectId);
      if (project === undefined) {
        return { terminalId: null, result: { ok: false, message: 'Project not found' } };
      }
      if (typeof message !== 'string' || message.trim().length === 0) {
        return { terminalId: null, result: { ok: false, message: 'Empty commit message' } };
      }

      const file = await deps.writeCommitMessage(project.id, message);
      const terminalId = deps.terminals.runProjectCommand({
        /*
         * The push half, chained on the commit's own exit.
         *
         * Two things make this honest rather than a guess. The exit code is the **commit's**, handed
         * over by the pty this process spawned, so a hook that refused the commit stops the push dead
         * — which is the entire reason the two are one button instead of two clicks. And the outcome
         * travels on `GitNotice`, because by then the invoke has long since answered with the tab.
         *
         * `sync` re-reads the branch and its upstream rather than taking them from the click: minutes
         * pass in that tab, and a first push needs `-u origin <branch>` that a stale read would miss.
         */
        onExit:
          push === true
            ? (exitCode, stopped) => {
                if (stopped) {
                  return;
                }
                if (exitCode !== 0) {
                  deps.notifyGit({
                    projectId: project.id,
                    ok: false,
                    message: 'Commit failed, nothing pushed',
                  });
                  return;
                }
                void (async () => {
                  const state = await readRepoState(project);
                  const result = await sync(project.path, 'push', state.branch, state.hasUpstream);
                  deps.notifyGit({ projectId: project.id, ...result });
                })();
              }
            : undefined,
        project,
        actionId: GIT_COMMIT_ACTION_ID,
        title: `${project.label} · ${amend === true ? 'amend' : 'commit'}`,
        // git straight from PATH, no shell: the app already calls it that way everywhere else.
        // `--cleanup=strip` drops comment lines and trailing blanks the way an editor session would.
        // The amend runs in the same tab for the same reason the commit does: it fires the very same
        // hooks, and rewriting HEAD silently is worse than rewriting it in front of the user.
        //
        // `GIT_PTY_FILE` and not `'git'`: node-pty is the one spawner in this app that does not append
        // `.exe`, so a bare name throws and the tab shows `Could not launch git`. See its own note.
        file: GIT_PTY_FILE,
        args:
          amend === true
            ? ['commit', '--amend', '--cleanup=strip', '-F', file]
            : ['commit', '--cleanup=strip', '-F', file],
        size: deps.terminalSize(),
      });

      return {
        terminalId,
        result:
          terminalId === null
            ? { ok: false, message: 'Could not open the commit tab' }
            : { ok: true, message: 'Commit launched in a tab' },
      };
    },
  );

  ipcMain.handle(
    IpcChannel.GitSync,
    async (_event, projectId: unknown, op: unknown): Promise<GitResult> => {
      const project = resolveProject(deps.projects(), projectId);
      const operation = op === 'fetch' || op === 'pull' || op === 'push' ? op : null;
      if (project === undefined || operation === null) {
        return { ok: false, message: 'Unknown operation' };
      }
      // Re-read rather than trusting what the renderer last saw: `push` needs to know whether the
      // branch has an upstream, and a stale answer is what turns a first push into a puzzling refusal.
      const state = await readRepoState(project);
      return sync(project.path, operation, state.branch, state.hasUpstream);
    },
  );

  ipcMain.handle(IpcChannel.GitUndo, async (_event, projectId: unknown): Promise<GitResult> => {
    const project = resolveProject(deps.projects(), projectId);
    return project === undefined
      ? { ok: false, message: 'Project not found' }
      : undoLastCommit(project.path);
  });

  ipcMain.handle(
    IpcChannel.GitCheckoutRemote,
    async (_event, projectId: unknown, remoteRef: unknown): Promise<GitResult> => {
      const project = resolveProject(deps.projects(), projectId);
      if (project === undefined || typeof remoteRef !== 'string') {
        return { ok: false, message: 'Project or branch not found' };
      }
      return checkoutRemoteBranch(project.path, remoteRef);
    },
  );

  /*
   * Merges a dropped branch into the current one, in a terminal tab.
   *
   * A tab for the reasons the commit has one: a merge commit fires the same hooks, and a merge that
   * stops on a conflict prints the files in conflict, which is what to read next. `planMerge` decides
   * and refuses; only a plan it accepted reaches the pty.
   */
  ipcMain.handle(
    IpcChannel.GitMerge,
    async (
      _event,
      projectId: unknown,
      sourceRef: unknown,
      mode: unknown,
    ): Promise<{ terminalId: TerminalId | null; result: GitResult }> => {
      const project = resolveProject(deps.projects(), projectId);
      const merge = mode === 'ff-only' || mode === 'merge' || mode === 'no-ff' ? mode : null;
      if (project === undefined || typeof sourceRef !== 'string' || merge === null) {
        return { terminalId: null, result: { ok: false, message: 'Unknown merge' } };
      }
      const plan = await planMerge(project.path, sourceRef, merge);
      if (!('args' in plan)) {
        return { terminalId: null, result: plan };
      }
      const terminalId = deps.terminals.runProjectCommand({
        project,
        actionId: GIT_MERGE_ACTION_ID,
        title: `${project.label} · merge ${plan.source}`,
        file: GIT_PTY_FILE,
        args: plan.args,
        size: deps.terminalSize(),
      });
      return {
        terminalId,
        result:
          terminalId === null
            ? { ok: false, message: 'Could not open the merge tab' }
            : { ok: true, message: `Merging ${plan.source} into ${plan.target} in a tab` },
      };
    },
  );

  ipcMain.handle(
    IpcChannel.GitTagCreate,
    async (
      event,
      projectId: unknown,
      name: unknown,
      sha: unknown,
      message: unknown,
      push: unknown,
    ): Promise<GitResult> => {
      const project = resolveProject(deps.projects(), projectId);
      if (project === undefined || typeof name !== 'string' || typeof sha !== 'string') {
        return { ok: false, message: 'Project or commit not found' };
      }
      const text = typeof message === 'string' ? message : '';
      const created = await createTag(project.path, name, sha, text);
      if (!created.ok || push !== true) {
        return created;
      }
      const pushed = await confirmAndPushTag(event, project, name.trim());
      return pushed.ok
        ? pushed
        : { ok: false, message: `Tag ${name.trim()} created, not pushed: ${pushed.message}` };
    },
  );

  ipcMain.handle(
    IpcChannel.GitTagPush,
    async (event, projectId: unknown, name: unknown): Promise<GitResult> => {
      const project = resolveProject(deps.projects(), projectId);
      if (project === undefined || typeof name !== 'string') {
        return { ok: false, message: 'Project or tag not found' };
      }
      return confirmAndPushTag(event, project, name);
    },
  );

  ipcMain.handle(
    IpcChannel.GitTagDelete,
    async (_event, projectId: unknown, name: unknown): Promise<GitResult> => {
      const project = resolveProject(deps.projects(), projectId);
      if (project === undefined || typeof name !== 'string') {
        return { ok: false, message: 'Project or tag not found' };
      }
      return deleteLocalTag(project.path, name);
    },
  );

  ipcMain.handle(
    IpcChannel.GitRemoteTags,
    async (_event, projectId: unknown): Promise<GitRemoteTags> => {
      const project = resolveProject(deps.projects(), projectId);
      return project === undefined
        ? { remote: null, tags: [], error: 'Project not found' }
        : readRemoteTags(project.path);
    },
  );

  ipcMain.handle(
    IpcChannel.GitCherryPick,
    async (_event, projectId: unknown, sha: unknown, noCommit: unknown): Promise<GitResult> => {
      const project = resolveProject(deps.projects(), projectId);
      if (project === undefined || typeof sha !== 'string') {
        return { ok: false, message: 'Project not found' };
      }
      return cherryPick(project.path, sha, noCommit === true);
    },
  );

  /**
   * Finishes or abandons a half-done operation.
   *
   * The state is **re-read here** rather than taken from the renderer, and that is the same reasoning
   * as `push` re-reading its upstream: the panel's copy is up to a poll old, and `git merge --abort`
   * fired at a repository that is actually mid-rebase fails with a message about the wrong operation.
   */
  ipcMain.handle(
    IpcChannel.GitSequencer,
    async (_event, projectId: unknown, op: unknown): Promise<GitResult> => {
      const project = resolveProject(deps.projects(), projectId);
      const operation: GitSequencerOp | null =
        op === 'continue' || op === 'abort' ? op : null;
      if (project === undefined || operation === null) {
        return { ok: false, message: 'Unknown operation' };
      }
      return resolveSequencer(project.path, await readSequencer(project.path), operation);
    },
  );

  ipcMain.handle(
    IpcChannel.GitStashPush,
    async (
      _event,
      projectId: unknown,
      message: unknown,
      includeUntracked: unknown,
    ): Promise<GitResult> => {
      const project = resolveProject(deps.projects(), projectId);
      if (project === undefined) {
        return { ok: false, message: 'Project not found' };
      }
      return stashPush(
        project.path,
        typeof message === 'string' ? message : '',
        includeUntracked === true,
      );
    },
  );

  ipcMain.handle(
    IpcChannel.GitStashApply,
    async (_event, projectId: unknown, sha: unknown, op: unknown): Promise<GitResult> => {
      const project = resolveProject(deps.projects(), projectId);
      const operation: GitStashOp | null =
        op === 'apply' || op === 'pop' || op === 'drop' ? op : null;
      if (project === undefined || operation === null || typeof sha !== 'string') {
        return { ok: false, message: 'Unknown operation' };
      }
      return applyStash(project.path, sha, operation);
    },
  );

  /**
   * Creates a ticket's branch, or switches to it when it is already there.
   *
   * **Native since 5.8.2, and it used to shell out to a `dev <TICKET>` alias.** That alias is a Python
   * script in the author's own profile, so on any other machine this opened a tab reading
   * `command not found`. Replacing it was not merely a portability fix, it is a better shape on three
   * counts: the summary is already on screen, so no second round trip to Jira is needed to build the
   * name; `git check-ref-format` validates it, which is stricter and more honest than the script's
   * own slug; and the outcome is one line in the strip instead of a terminal tab, which is the line
   * the Git tab already draws (a quick write goes through `execFile`, only a commit earns a tab).
   *
   * The renderer still names a ticket and a project, never a command line, and the key is matched
   * against `ISSUE_KEY_PATTERN` before anything happens. The summary is free text and never reaches a
   * shell: `branchNameFor` reduces it to letters, digits and hyphens, and `createBranch` calls git
   * with an argument array.
   *
   * An existing branch is **switched to**, not reported as a failure. That is what the script did and
   * it is the honest reading of the gesture: clicking a ticket twice means "put me on that ticket",
   * not "create it again". A checkout blocked by local changes still fails, with git's own message.
   */
  ipcMain.handle(
    IpcChannel.JiraBranch,
    async (
      _event,
      projectId: unknown,
      issueKey: unknown,
      summary: unknown,
    ): Promise<GitResult> => {
      const project = resolveProject(deps.projects(), projectId);
      if (project === undefined) {
        return { ok: false, message: 'Project not found' };
      }
      const key = typeof issueKey === 'string' ? issueKey.trim().toUpperCase() : '';
      if (!ISSUE_KEY_PATTERN.test(key)) {
        return { ok: false, message: 'Invalid issue key' };
      }

      const name = branchNameFor(key, typeof summary === 'string' ? summary : '');
      const existing = await readBranches(project.path);
      if (existing.some((branch) => branch.name === name)) {
        const switched = await checkoutBranch(project.path, name);
        return switched.ok ? { ok: true, message: `Switched to ${name}` } : switched;
      }
      return createBranch(project.path, name, true);
    },
  );

  /*
   * Hands one or more triaged tickets to an interactive Claude Code session, in a terminal tab.
   *
   * A tab and not a headless run, unlike the analysis: triage only reads, whereas working a ticket
   * writes files, runs tests and opens a pull request. A long writer with no visible output is
   * exactly what the "every action ends in a tab" rule exists to prevent, and in a tab it can be
   * watched, answered and killed.
   *
   * Only the keys and the repository name travel. The verdict, the reason and the question stay in
   * `triage.json`, where the session goes and reads them itself: a copy pushed through a shell
   * argument would be fragile to quote and stale from the moment it was made.
   *
   * The default shell profile is enough here, where the branch channel insists on an interactive
   * bash: `dev` is a `.bashrc` alias and needs one, `claude.exe` is a real executable that any pty
   * resolves.
   */
  ipcMain.handle(
    IpcChannel.TriageWork,
    async (
      _event,
      projectId: unknown,
      issueKeys: unknown,
      handoff: unknown,
    ): Promise<{ terminalId: TerminalId | null; result: GitResult }> => {
      const project = resolveProject(deps.projects(), projectId);
      if (project === undefined) {
        return { terminalId: null, result: { ok: false, message: 'Project not found' } };
      }

      const keys = (Array.isArray(issueKeys) ? issueKeys : [])
        .map((key) => (typeof key === 'string' ? key.trim().toUpperCase() : ''))
        .filter((key) => ISSUE_KEY_PATTERN.test(key))
        .slice(0, WORK_BATCH_LIMIT);
      if (keys.length === 0) {
        return { terminalId: null, result: { ok: false, message: 'No valid issue key' } };
      }

      const settings = deps.settings.get();
      const profile = resolveDefaultProfile(deps.profiles(), settings.defaultShellProfileId);
      if (profile === undefined) {
        return { terminalId: null, result: { ok: false, message: 'No shell profile available' } };
      }

      const cwd = resolveWorkspaceRoot(settings.workspaceRoot, project.path);
      // Anything that is not literally `auto` is the asking handoff. The unattended run is the one that
      // publishes without a human, so it is opted into by an exact word and never by a value that
      // merely failed to be something else.
      const mode: TriageHandoff = handoff === 'auto' ? 'auto' : handoff === 'plan' ? 'plan' : 'ask';
      if (mode === 'plan' && settings.agentProfile.planArgs.trim().length === 0) {
        return {
          terminalId: null,
          result: {
            ok: false,
            message: `${settings.agentProfile.label} has no plan mode configured: set its arguments in Settings, Agent, Advanced`,
          },
        };
      }
      // The summary is read here, from the board the app last polled and then from the analysis, so
      // the channel keeps carrying keys and nothing else.
      const only = keys.length === 1 ? keys[0] : undefined;
      const summary =
        only === undefined
          ? ''
          : (deps.jira().state().views.flatMap((view) => view.issues).find((issue) => issue.key === only)
              ?.summary ??
            deps.triage().ticketFor(only)?.summary ??
            '');
      const title = workTabTitle(project.label, keys, summary);
      // A conversation the app names, so this session can be reopened on it after a restart.
      let conversation: PreparedConversation | null;
      try {
        conversation = await prepareConversation(settings.agentProfile, mode === 'plan', cwd,
          settings.agentWorkModel, title);
      } catch (error) {
        return { terminalId: null, result: { ok: false, message: `Could not prepare the agent session: ${String(error)}` } };
      }
      const command = buildWorkCommand(
        keys,
        basename(project.path),
        settings.agentWorkModel,
        settings.agentProfile,
        mode,
        {
          // Plan mode is the asking handoff started differently, so it names the same skill.
          skill: mode === 'auto' ? settings.handoffAuto : settings.handoffAsk,
          // The Tickets tab hands over tickets the triage never read: no notes to point at.
          notes: keys.every((key) => deps.triage().ticketFor(key) !== undefined)
            ? deps.triageFile
            : '',
        },
        launchArgs(conversation?.args, settings.agentProfile, title),
      );
      const resolved = resolveShellCommand(profile, command);

      const terminalId = deps.terminals.runProjectCommand({
        project,
        // One tab per set of tickets: a handoff already running must never swallow a new one.
        actionId: workActionId(keys),
        title,
        file: resolved.file,
        args: resolved.args,
        size: deps.terminalSize(),
        profileId: profile.id,
        cwd,
        env: slashCommandEnvironment(command, process.env),
        // Captured from the settings as they stand at the spawn, never re-read later: both the model
        // and the profile can change while this session runs, and reporting the new one would
        // describe the NEXT handoff rather than this one.
        agent: {
          label: settings.agentProfile.label,
          model: settings.agentWorkModel,
          instructionFile: settings.agentProfile.instructionFile,
          startedAt: new Date().toISOString(),
          ...(conversation === null
            ? { unresumable: true }
            : { conversation: conversation.conversation }),
        },
        /*
         * The session is born saying what it was sent to do, and this is what makes notes worth
         * having at all.
         *
         * A note the reader has to type is a note written on the handful of sessions they happened
         * to think about, and it is the other ninety that make a board unreadable. The text comes
         * from `triage.json` rather than from the channel, the same door `estimateFor` uses: the
         * analysis is on disk and any part of the app may go and read the current one.
         *
         * A batch gets no note. `noteFromTicket` describes ONE ticket, and eight of them in a box
         * three lines tall would be a note that says less than the tab title beside it already
         * does.
         */
        note:
          keys.length === 1 && keys[0] !== undefined
            ? noteFromTicket(deps.triage().ticketFor(keys[0]), basename(project.path))
            : null,
      });

      /*
       * An unattended run is remembered, an asking one is not.
       *
       * Only the first opens a pull request nobody will be watching, which is the thing the record
       * exists to follow. The branch and the number are deliberately absent here: the skill invents
       * the branch and GitHub mints the number, so both are learned later from the pull request poll
       * rather than guessed now. An existing record is left alone, a second handoff on one ticket
       * being a retry rather than a new run.
       */
      if (mode === 'auto' && terminalId !== null) {
        const slug = await readRemoteSlug(project.path);
        let added = false;
        for (const key of keys) {
          if (deps.autoRuns().get(key) === undefined) {
            deps.autoRuns().set({
              ticketKey: key,
              projectId: project.id,
              slug: slug ?? '',
              branch: '',
              port: null,
              prNumber: null,
              prMatchedAt: null,
              feedbackPhase: 'watching',
              lastSeenCommentId: 0,
              mergedAt: null,
              feedbackStartedAt: null,
              feedbackFinishedAt: null,
              pendingCount: 0,
              notice: null,
              lastRefusal: null,
            });
            added = true;
          }
        }
        if (added) {
          await deps.autoRuns().write();
        }
      }

      return {
        terminalId,
        result:
          terminalId === null
            ? { ok: false, message: 'Could not open the tab' }
            : {
                ok: true,
                message: `${keys.join(', ')} handed to ${settings.agentProfile.label} in ${
                  project.label
                }${mode === 'auto' ? ', unattended' : mode === 'plan' ? ', in plan mode' : ''}`,
              },
      };
    },
  );

  /*
   * Records a handoff on the board: active sprint, assigned to you, estimated, in progress.
   *
   * Its own channel, called by the renderer **after** the tab is open and focused. Four writes per
   * ticket over the network is seconds for a batch of eight, and folded into `TriageWork` they would
   * delay the moment the tab comes forward, which the tab's own note forbids: it holds an agent that
   * asks questions, and one waiting behind the current tab is one nobody answers.
   *
   * Jira not being configured is reported in a sentence rather than as an error. The session is the
   * deliverable and this app works for someone who never entered a token, so `ok` is about whether the
   * bookkeeping ran, never about whether the handoff succeeded.
   *
   * The estimate is looked up in `triage.json` per key rather than travelling on the channel, which is
   * what keeps this carrying nothing but issue keys while still writing a number somebody will plan
   * against: the value was produced by the pass that read the description, not invented at click time.
   */
  /**
   * Starts a feedback pass by hand.
   *
   * Through the same service method the watcher uses, and therefore through the same gate: a pass
   * started by a click must not be able to do what a watched one is refused, or the gate stops being
   * the answer to "may this run" and becomes one of two answers.
   */
  ipcMain.handle(
    IpcChannel.FeedbackPass,
    async (
      _event,
      ticketKey: unknown,
    ): Promise<{ terminalId: TerminalId | null; result: GitResult }> => {
      const key = typeof ticketKey === 'string' ? ticketKey.trim().toUpperCase() : '';
      if (!ISSUE_KEY_PATTERN.test(key)) {
        return { terminalId: null, result: { ok: false, message: 'No valid issue key' } };
      }
      return deps.runFeedbackPass(key);
    },
  );

  ipcMain.handle(IpcChannel.AutoRunsRefresh, (): AutoRunRecord[] => deps.autoRuns().all());

  ipcMain.handle(
    IpcChannel.TriageStartInJira,
    async (_event, issueKeys: unknown): Promise<GitResult> => {
      const keys = (Array.isArray(issueKeys) ? issueKeys : [])
        .map((key) => (typeof key === 'string' ? key.trim().toUpperCase() : ''))
        .filter((key) => ISSUE_KEY_PATTERN.test(key))
        .slice(0, WORK_BATCH_LIMIT);
      if (keys.length === 0) {
        return { ok: false, message: 'No valid issue key' };
      }

      const credentials = await deps.jiraCredentials();
      if (credentials === null) {
        return { ok: false, message: 'Jira not updated: no credentials configured' };
      }
      const { accountId, error } = await readMyAccountId(credentials);
      if (error !== null) {
        return { ok: false, message: `Jira not updated: ${error}` };
      }

      const triage = deps.triage();
      const context = await readStartContext(credentials, accountId, await triage.sprintList());
      const reports: StartReport[] = [];
      for (const key of keys) {
        reports.push(await startIssue(context, key, triage.estimateFor(key)));
      }
      deps.afterJiraWrite();
      return {
        ok: reports.every((report) => report.failed.length === 0),
        message: describeStart(reports),
      };
    },
  );

  ipcMain.handle(IpcChannel.JiraTest, async (_event, raw: unknown): Promise<{ ok: boolean; message: string }> => {
    const record = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : null;
    const draft: JiraTestDraft | null =
      record !== null &&
      typeof record['siteUrl'] === 'string' &&
      typeof record['email'] === 'string' &&
      typeof record['token'] === 'string' &&
      Array.isArray(record['projectKeys']) &&
      record['projectKeys'].every((key) => typeof key === 'string')
        ? {
            siteUrl: record['siteUrl'],
            email: record['email'],
            token: record['token'],
            projectKeys: record['projectKeys'] as string[],
          }
        : null;
    return deps.testJira(draft);
  },
  );

  ipcMain.handle(
    IpcChannel.JiraSave,
    async (_event, config: unknown, token: unknown): Promise<{ config: JiraConfig; message: string }> => {
      const input = typeof config === 'object' && config !== null ? (config as Record<string, unknown>) : {};
      await deps.settings.update({
        jira: {
          siteUrl: typeof input.siteUrl === 'string' ? input.siteUrl : '',
          email: typeof input.email === 'string' ? input.email : '',
          projectKeys: Array.isArray(input.projectKeys)
            ? input.projectKeys.filter((key): key is string => typeof key === 'string')
            : [],
        },
      });

      // An absent token leaves the stored one alone: the form never receives it, so it cannot send it
      // back, and an empty string would otherwise wipe a working credential on every save.
      let message = 'Connection saved';
      if (typeof token === 'string' && token.length > 0) {
        const result = await deps.saveJiraToken(token);
        message = result.message;
      }
      return { config: deps.jiraConfig(), message };
    },
  );

  ipcMain.handle(IpcChannel.AgentOpen, async (): Promise<AgentOpenResult> => {
    const settings = deps.settings.get();
    const shell = resolveDefaultProfile(deps.profiles(), settings.defaultShellProfileId);
    if (shell === undefined) {
      return { terminalId: null, message: 'No shell profile available to run the agent in' };
    }
    if (settings.agentProfile.interactive.trim().length === 0) {
      return { terminalId: null, message: 'The agent profile has no interactive command' };
    }
    /*
     * The agent's own interactive command line, run through the shell profile.
     *
     * The same two-step every agent tab in this app goes through: the profile says what to run, the
     * shell profile says how to run it on this machine. Skipping the second would spawn the binary
     * directly and lose the environment a login shell sets up, which is where `claude` lives on a
     * normal install.
     */
    const cwd = resolveWorkspaceRoot(settings.workspaceRoot, runFolder(settings.projectsRoot));
    let conversation: PreparedConversation | null;
    try {
      // No name: the profile's label on every thread would make them all look alike in Codex.
      conversation = await prepareConversation(
        settings.agentProfile,
        false,
        cwd,
        settings.agentWorkModel,
        '',
      );
    } catch (error) {
      return { terminalId: null, message: `Could not prepare the agent session: ${String(error)}` };
    }
    const command = buildInteractiveCommand(settings.agentProfile, settings.agentWorkModel, conversation?.args);
    const resolved = resolveShellCommand(shell, command);
    const terminalId = deps.terminals.openAgent({
      title: settings.agentProfile.label,
      file: resolved.file,
      args: resolved.args,
      // The workspace root, never a repository: memory and instructions are indexed by working
      // directory, so a session started in a repository begins with neither.
      cwd,
      size: deps.terminalSize(),
      profileId: shell.id,
      agent: {
        label: settings.agentProfile.label,
        model: settings.agentWorkModel,
        instructionFile: settings.agentProfile.instructionFile,
        startedAt: new Date().toISOString(),
        ...(conversation === null ? { unresumable: true } : { conversation: conversation.conversation }),
      },
    });
    return {
      terminalId,
      // A null from the manager means the pty could not be spawned, which it records as a dead tab
      // carrying the reason. Saying so here as well is what stops the button looking inert.
      message: terminalId === null ? `${settings.agentProfile.label} could not be started` : '',
    };
  });

  ipcMain.handle(
    IpcChannel.JiraTransitions,
    async (_event, key: unknown): Promise<IssueTransition[]> => {
      const credentials = await deps.jiraCredentials();
      if (credentials === null || typeof key !== 'string') {
        return [];
      }
      const { transitions } = await readTransitions(credentials, key);
      return transitions;
    },
  );

  ipcMain.handle(
    IpcChannel.JiraTransition,
    async (_event, key: unknown, transitionId: unknown): Promise<{ ok: boolean; message: string }> => {
      const credentials = await deps.jiraCredentials();
      if (credentials === null || typeof key !== 'string' || typeof transitionId !== 'string') {
        return { ok: false, message: 'Incomplete Jira connection' };
      }
      const result = await applyTransition(credentials, key, transitionId);
      if (result.ok) {
        deps.afterJiraWrite();
      }
      return result;
    },
  );

  ipcMain.handle(
    IpcChannel.JiraAssignMe,
    async (_event, key: unknown): Promise<{ ok: boolean; message: string }> => {
      const credentials = await deps.jiraCredentials();
      if (credentials === null || typeof key !== 'string') {
        return { ok: false, message: 'Incomplete Jira connection' };
      }
      // The account id comes from the token's own account, so "assign to me" cannot target anyone else.
      const { accountId, error } = await readMyAccountId(credentials);
      if (error !== null) {
        return { ok: false, message: error };
      }
      const result = await assignIssue(credentials, key, accountId);
      if (result.ok) {
        deps.afterJiraWrite();
      }
      return result;
    },
  );

  ipcMain.handle(IpcChannel.OpenExternal, async (_event, url: unknown): Promise<void> => {
    // Only http(s) is followed: an arbitrary string here could otherwise launch a local handler.
    if (typeof url === 'string' && /^https?:\/\//i.test(url)) {
      await shell.openExternal(url);
    }
  });

  ipcMain.handle(
    IpcChannel.PtyRun,
    async (_event, projectId: unknown, actionId: unknown): Promise<TerminalId | null> => {
      const project = resolveProject(deps.projects(), projectId);
      const action = project?.actions.find((entry) => entry.id === actionId);
      if (project === undefined || action === undefined) {
        return null;
      }
      // The action's own profile when it names one, the default profile otherwise. Resolution goes
      // through the same helper as a shell tab, so an action pointing at a profile that no longer
      // exists degrades to the default instead of failing to launch.
      const profile = resolveDefaultProfile(
        deps.profiles(),
        action.profileId ?? deps.settings.get().defaultShellProfileId,
      );
      if (profile === undefined) {
        return null;
      }

      // Awaited: for a `server` action this call now stops a process still running and waits for it to
      // be gone before relaunching, so `markStarting` below must land after that stop, never before.
      const terminalId = await deps.terminals.runProjectAction(
        project,
        action,
        profile,
        deps.terminalSize(),
      );
      // Only a `server` action owns the row's server state; a task is one-shot and must not make the
      // row claim a server is booting.
      if (action.role === 'server' && terminalId !== null) {
        deps.monitor().markStarting(project.id, null);
      }
      return terminalId;
    },
  );

  ipcMain.handle(
    IpcChannel.TerminalOpenShell,
    async (_event, request: unknown): Promise<TerminalId | null> => {
      const parsed = asShellRequest(request);
      const profile = resolveDefaultProfile(deps.profiles(), parsed.profileId);
      if (profile === undefined) {
        return null;
      }
      return deps.terminals.openShell(profile, deps.terminalSize(), {
        ...(parsed.cwd === undefined ? {} : { cwd: parsed.cwd }),
        ...(parsed.title === undefined ? {} : { title: parsed.title }),
      });
    },
  );

  ipcMain.handle(
    IpcChannel.ProjectShell,
    async (_event, projectId: unknown): Promise<TerminalId | null> => {
      const project = resolveProject(deps.projects(), projectId);
      if (project === undefined) {
        return null;
      }
      const profile = resolveDefaultProfile(
        deps.profiles(),
        deps.settings.get().defaultShellProfileId,
      );
      if (profile === undefined) {
        return null;
      }
      return deps.terminals.openProjectShell(project, profile, deps.terminalSize());
    },
  );

  ipcMain.handle(IpcChannel.PtyStop, async (_event, terminalId: unknown): Promise<void> => {
    if (typeof terminalId === 'string') {
      deps.terminals.stop(terminalId);
    }
  });

  ipcMain.handle(IpcChannel.ProjectStop, async (_event, projectId: unknown): Promise<boolean> => {
    if (typeof projectId !== 'string') {
      return false;
    }
    const stopped = deps.terminals.stopProjectServer(projectId);
    if (!stopped) {
      // Logged rather than swallowed: a `Stop` that finds nothing to stop means the row and the
      // session list disagree, and that must be findable instead of looking like a dead button.
      console.log(`[stop] no running server action for ${projectId}`);
    }
    return stopped;
  });

  ipcMain.handle(IpcChannel.TerminalClose, async (_event, terminalId: unknown): Promise<void> => {
    if (typeof terminalId === 'string') {
      deps.terminals.close(terminalId);
    }
  });

  ipcMain.handle(
    IpcChannel.TerminalRename,
    async (_event, terminalId: unknown, title: unknown): Promise<void> => {
      if (typeof terminalId === 'string' && typeof title === 'string') {
        const find = (): TerminalSession | undefined =>
          deps.terminals.sessions().find((entry) => entry.id === terminalId);
        const before = find()?.title;
        deps.terminals.rename(terminalId, title);
        const session = find();
        const conversation = session?.agent?.conversation;
        // A Codex thread takes its new name now. Claude Code has no way to be told from outside,
        // so its session takes the name at the next launch, through `--name` on the resume.
        if (
          session !== undefined &&
          session.title !== before &&
          conversation?.provider === 'codex'
        ) {
          renameCodexThread(
            deps.settings.get().agentProfile,
            conversation.id,
            session.title,
            session.cwd,
          ).catch((error: unknown) =>
            console.warn(`Could not rename the Codex thread: ${String(error)}`),
          );
        }
      }
    },
  );

  ipcMain.handle(
    IpcChannel.TerminalNote,
    async (_event, terminalId: unknown, text: unknown): Promise<void> => {
      if (typeof terminalId === 'string' && typeof text === 'string') {
        deps.terminals.setNote(terminalId, text);
      }
    },
  );

  ipcMain.handle(
    IpcChannel.AutomationsRead,
    async (): Promise<AutomationState> => deps.automations(),
  );

  ipcMain.handle(
    IpcChannel.AutomationsSave,
    async (_event, rules: unknown): Promise<AutomationState> => {
      /*
       * Sanitised in the main process, never trusted as sent.
       *
       * The renderer builds a form; what arrives is whatever reached this channel. These rows decide
       * whether an agent starts on its own, so they go through the same parser a hand-edited file
       * goes through, which is the rule `tagColors` records: a whole object crossing the boundary is
       * checked at the boundary and not only where it is read.
       */
      const parsed = Array.isArray(rules)
        ? rules.map(parseRule).filter((rule): rule is AutomationRule => rule !== null)
        : [];
      return deps.saveAutomationRules(parsed);
    },
  );

  ipcMain.handle(
    IpcChannel.AutomationsClearLog,
    async (): Promise<AutomationState> => deps.clearAutomationLog(),
  );

  /**
   * Reads a file card off the channel, sanitised, or `null` when it cannot be used.
   *
   * The renderer builds a form; what arrives is whatever reached this channel. A card decides what
   * is written into a project, so it goes through the same functions a hand-edited vault goes
   * through, the rule `tagColors` and the automation rules already follow. Its dates are not read:
   * the store owns them.
   */
  function readCard(payload: unknown): VaultFileCard | null {
    if (typeof payload !== 'object' || payload === null) {
      return null;
    }
    const row = payload as Record<string, unknown>;
    const id = typeof row['id'] === 'string' ? row['id'] : '';
    const binding = sanitizeVaultFileBinding(row['binding']);
    const lifetime = sanitizeLifetime(row['lifetimeMinutes']);
    const text = sanitizeVaultText(row['text']);
    if (
      id.length === 0 ||
      binding === null ||
      !deps.projects().some((project) => project.id === binding.projectId) ||
      lifetime === undefined ||
      text === null
    ) {
      return null;
    }
    return {
      id,
      binding,
      createdAt: new Date().toISOString(),
      lifetimeMinutes: lifetime,
      generatedAt: null,
      expiresAt: null,
      secrets: [],
      text,
    };
  }

  /** The secrets of a save, or `null` when one of them cannot be written to a dotenv file. */
  function readSecrets(payload: unknown): VaultSecretInput[] | null {
    if (!Array.isArray(payload)) {
      return null;
    }
    const secrets: VaultSecretInput[] = [];
    for (const row of payload) {
      if (typeof row !== 'object' || row === null) {
        return null;
      }
      const record = row as Record<string, unknown>;
      const name = sanitizeVaultVariableName(record['name']);
      const from = record['from'] === null ? null : sanitizeVaultVariableName(record['from']);
      if (name.length === 0 || typeof record['value'] !== 'string' || from === '') {
        return null;
      }
      secrets.push({ name, value: record['value'], from });
    }
    return secrets;
  }

  /** The card a gesture names, by id. */
  function vaultCard(id: unknown): VaultFileCard | undefined {
    return typeof id === 'string'
      ? deps.vault().state().cards.find((card) => card.id === id)
      : undefined;
  }

  /** The project and path a dialog names, so a confirmation says which file it is about. */
  function describeVaultFile(binding: VaultFileBinding): string {
    const project = deps.projects().find((entry) => entry.id === binding.projectId);
    return `${binding.path} in ${project?.label ?? 'an unknown project'}`;
  }

  /**
   * Asks the question on the window, and answers false unless the reader said yes.
   *
   * In the main process for the reason every other question in this app is: a page under this CSP
   * has no dialog worth the name, and a modal of our own is the pattern that got the settings modal
   * removed. `defaultId` and `cancelId` both on Cancel, so a stray Enter or Escape does nothing.
   */
  async function confirm(
    event: Electron.IpcMainInvokeEvent,
    ask: { title: string; message: string; detail: string; confirmLabel: string },
  ): Promise<boolean> {
    const options: Electron.MessageBoxOptions = {
      type: 'warning',
      buttons: [ask.confirmLabel, 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
      title: ask.title,
      message: ask.message,
      detail: ask.detail,
    };
    const window = BrowserWindow.fromWebContents(event.sender);
    const { response } =
      window === null
        ? await dialog.showMessageBox(options)
        : await dialog.showMessageBox(window, options);
    return response === 0;
  }

  /**
   * Opens Claude Code on `/schedule` in a terminal tab, to create a routine or to change one.
   *
   * A conversation and not a form: a routine is a prompt, a repository, connectors and a schedule,
   * and `/schedule` is the surface that knows how to ask for each. It runs in a tab like every other
   * agent here, through the default shell profile, so it can be watched and stopped.
   */
  function openScheduleSession(routineName: string | null): string {
    const settings = deps.settings.get();
    const shell = resolveDefaultProfile(deps.profiles(), settings.defaultShellProfileId);
    if (shell === undefined) {
      return 'No shell profile available to run Claude Code in';
    }
    const executable = /\s/.test(settings.claudeCommand) ? `"${settings.claudeCommand}"` : settings.claudeCommand;
    const prompt =
      routineName === null ? '/schedule' : `/schedule change the routine named ${shellSafeText(routineName)}`;
    const command = `${executable} "${prompt}"`;
    const resolved = resolveShellCommand(shell, command);
    const terminalId = deps.terminals.openAgent({
      title: routineName === null ? 'New routine' : `Routine: ${routineName}`,
      file: resolved.file,
      args: resolved.args,
      cwd: resolveWorkspaceRoot(settings.workspaceRoot, runFolder(settings.projectsRoot)),
      size: deps.terminalSize(),
      profileId: shell.id,
      env: slashCommandEnvironment(command, process.env),
      agent: {
        label: 'Claude Code',
        model: '',
        instructionFile: 'CLAUDE.md',
        startedAt: new Date().toISOString(),
      },
    });
    return terminalId === null ? 'Claude Code could not be started' : '';
  }

  /*
   * The local tickets. The renderer names a ticket by its key and nothing else, so a file is only
   * ever touched after this process found it in the folder under that key.
   */
  const localKey = (value: unknown): string | null =>
    typeof value === 'string' && new RegExp(`^${LOCAL_KEY_PREFIX}-\\d+$`).test(value) ? value : null;

  const ticketResult = async (
    work: () => Promise<string>,
  ): Promise<LocalTicketResult> => {
    let ok = true;
    let message: string;
    try {
      message = await work();
    } catch (error) {
      ok = false;
      message = error instanceof Error ? error.message : String(error);
    }
    return { ok, message, state: await deps.localTickets().read() };
  };

  ipcMain.handle(IpcChannel.TicketsRead, async (): Promise<LocalTicketsState> => deps.localTickets().read());

  ipcMain.handle(IpcChannel.TicketsCreate, async (_event, raw: unknown): Promise<LocalTicketResult> =>
    ticketResult(async () => {
      const draft = readDraft(raw);
      if (draft === null) {
        throw new Error('That ticket could not be read');
      }
      const ticket = await deps.localTickets().create(draft);
      return `Created ${ticket.key}`;
    }),
  );

  ipcMain.handle(
    IpcChannel.TicketsMove,
    async (_event, rawKey: unknown, stage: unknown): Promise<LocalTicketResult> =>
      ticketResult(async () => {
        const key = localKey(rawKey);
        if (key === null || (stage !== 'todo' && stage !== 'in-progress' && stage !== 'done')) {
          throw new Error('That move could not be read');
        }
        const ticket = await deps.localTickets().move(key, stage);
        return `${ticket.key} moved`;
      }),
  );

  ipcMain.handle(IpcChannel.TicketsDelete, async (event, rawKey: unknown): Promise<LocalTicketResult> =>
    ticketResult(async () => {
      const key = localKey(rawKey);
      if (key === null) {
        throw new Error('No local ticket named');
      }
      const ticket = await deps.localTickets().find(key);
      const ok = await confirm(event, {
        title: 'Delete this ticket',
        message: `Delete ${ticket.key}, "${ticket.summary}"?`,
        detail: `${ticket.file} goes to the Recycle Bin, where it can be restored from.`,
        confirmLabel: 'Delete',
      });
      if (!ok) {
        return 'Nothing was deleted';
      }
      await shell.trashItem(ticket.file);
      return `Deleted ${ticket.key}`;
    }),
  );

  ipcMain.handle(
    IpcChannel.TicketsOpen,
    async (_event, rawKey: unknown, reveal: unknown): Promise<string> => {
      const key = localKey(rawKey);
      if (key === null) {
        return 'No local ticket named';
      }
      try {
        const ticket = await deps.localTickets().find(key);
        if (reveal === true) {
          shell.showItemInFolder(ticket.file);
          return '';
        }
        return await shell.openPath(ticket.file);
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
    },
  );

  ipcMain.handle(IpcChannel.UpdateRead, async (): Promise<UpdateNotice | null> => deps.update());

  /*
   * The team configuration: what one person hands a colleague to start from.
   *
   * Both ends go through native dialogs here, parented to the window that asked, and the import is
   * confirmed with the list of what it changes before a byte is written: it replaces the agent
   * profile and the Jira site, which a colleague may have set by hand.
   */
  ipcMain.handle(IpcChannel.SettingsExport, async (event): Promise<{ ok: boolean; message: string }> => {
    const window = BrowserWindow.fromWebContents(event.sender);
    const options: Electron.SaveDialogOptions = {
      title: 'Export the team configuration',
      defaultPath: 'oxum-team-config.json',
      filters: [{ name: 'Team configuration', extensions: ['json'] }],
    };
    const { canceled, filePath } =
      window === null ? await dialog.showSaveDialog(options) : await dialog.showSaveDialog(window, options);
    if (canceled || filePath === undefined || filePath.length === 0) {
      return { ok: false, message: 'Nothing was exported' };
    }
    const config = toTeamConfig(deps.settings.get(), homedir());
    await writeTextFile(filePath, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
    return { ok: true, message: `Exported ${config.projects.length} project(s) to ${filePath}` };
  });

  ipcMain.handle(IpcChannel.SettingsImport, async (event): Promise<{ ok: boolean; message: string }> => {
    const window = BrowserWindow.fromWebContents(event.sender);
    const options: Electron.OpenDialogOptions = {
      title: 'Import a team configuration',
      properties: ['openFile'],
      filters: [{ name: 'Team configuration', extensions: ['json'] }],
    };
    const { canceled, filePaths } =
      window === null ? await dialog.showOpenDialog(options) : await dialog.showOpenDialog(window, options);
    const file = filePaths[0];
    if (canceled || file === undefined) {
      return { ok: false, message: 'Nothing was imported' };
    }
    let raw: unknown;
    try {
      raw = JSON.parse(await readTextFile(file, 'utf8'));
    } catch {
      return { ok: false, message: `${basename(file)} is not readable JSON` };
    }
    const plan = planImport(raw, deps.settings.get(), homedir(), existsSync);
    if (typeof plan === 'string') {
      return { ok: false, message: plan };
    }
    const lines = [
      plan.added.length > 0 ? `Adds ${plan.added.length} project(s): ${plan.added.join(', ')}.` : 'Adds no project.',
      plan.missing.length > 0 ? `Not on this machine, left out: ${plan.missing.join(', ')}.` : '',
      plan.skipped.length > 0 ? `Already configured, kept as they are: ${plan.skipped.join(', ')}.` : '',
      'Replaces the agent profile, its models, the Jira site and project keys. Your Jira email and token are kept.',
    ].filter((line) => line.length > 0);
    const ok = await confirm(event, {
      title: 'Import a team configuration',
      message: `Import ${basename(file)}?`,
      detail: lines.join('\n\n'),
      confirmLabel: 'Import',
    });
    if (!ok) {
      return { ok: false, message: 'Nothing was imported' };
    }
    const saved = await deps.settings.update(plan.patch);
    await deps.reloadProjects();
    deps.broadcastSettings(saved);
    return { ok: true, message: `Imported: ${plan.added.length} project(s) added` };
  });

  ipcMain.handle(IpcChannel.ExtensionsRead, async (): Promise<ExtensionsView> =>
    deps.extensions().read(),
  );

  /*
   * The Explorer: a project id and a path relative to it, both checked here before anything reads the
   * disk. `sanitizeExplorerPath` refuses the shapes that could mean two places (`..`, a drive, a
   * backslash); the service then resolves the rest against the real folder and refuses a link that
   * leads out. Two gates on purpose: the first one is pure and tested, the second one knows the disk.
   */
  ipcMain.handle(
    IpcChannel.ExplorerList,
    async (_event, projectId: unknown, path: unknown): Promise<ExplorerListing> => {
      const relative = sanitizeExplorerPath(path);
      if (typeof projectId !== 'string' || relative === null) {
        return { ok: false, path: '', message: 'Not a folder of this project' };
      }
      return deps.explorer().list(projectId, relative);
    },
  );

  ipcMain.handle(
    IpcChannel.ExplorerFiles,
    async (_event, projectId: unknown, refresh: unknown): Promise<ExplorerFiles> => {
      if (typeof projectId !== 'string') {
        return { ok: false, message: 'No project' };
      }
      if (refresh === true) {
        deps.explorer().invalidate();
      }
      return deps.explorer().projectFiles(projectId);
    },
  );

  ipcMain.handle(
    IpcChannel.ExplorerOpen,
    async (
      _event,
      projectId: unknown,
      path: unknown,
      target: unknown,
      size: unknown,
      line: unknown,
    ): Promise<ExplorerOpenResult> => {
      const relative = sanitizeExplorerPath(path);
      if (typeof projectId !== 'string' || relative === null) {
        return { ok: false, message: 'Not a file of this project' };
      }
      // A line that is not one is dropped rather than refused: the file still opens, at the top.
      return deps
        .explorer()
        .open(
          projectId,
          relative,
          target === 'window' ? 'window' : 'panel',
          asEditorSize(size),
          sanitizeEditorLine(line),
        );
    },
  );

  // The editor beside the list answers the dashboard only: another page has no business typing in it.
  ipcMain.handle(IpcChannel.PanelEditorRead, async (): Promise<PanelEditorState> => deps.panelEditor().read());

  ipcMain.handle(IpcChannel.PanelEditorClose, async (event): Promise<void> => {
    if (deps.panelEditor().ownedBy(event.sender)) {
      deps.panelEditor().close();
    }
  });

  ipcMain.on(IpcChannel.PanelEditorInput, (event, data: unknown) => {
    if (typeof data === 'string' && deps.panelEditor().ownedBy(event.sender)) {
      deps.panelEditor().write(data);
    }
  });

  ipcMain.on(IpcChannel.PanelEditorResize, (event, size: unknown) => {
    if (deps.panelEditor().ownedBy(event.sender)) {
      deps.panelEditor().resize(asEditorSize(size));
    }
  });

  // The editor windows name nothing: the sender is the window, and the window knows its one file.
  ipcMain.handle(IpcChannel.EditorStart, async (event, size: unknown): Promise<EditorStart> =>
    deps.editors().start(event.sender, asEditorSize(size)),
  );

  ipcMain.on(IpcChannel.EditorInput, (event, data: unknown) => {
    if (typeof data === 'string') {
      deps.editors().write(event.sender, data);
    }
  });

  ipcMain.on(IpcChannel.EditorResize, (event, size: unknown) => {
    deps.editors().resize(event.sender, asEditorSize(size));
  });

  ipcMain.on(IpcChannel.EditorModified, (event, modified: unknown) => {
    deps.editors().setModified(event.sender, modified === true);
  });

  ipcMain.on(IpcChannel.PanelEditorModified, (event, modified: unknown) => {
    if (deps.panelEditor().ownedBy(event.sender)) {
      deps.panelEditor().setModified(modified === true);
    }
  });

  ipcMain.handle(IpcChannel.ExtensionsCheck, async (): Promise<ExtensionsResult> =>
    deps.extensions().check(),
  );

  ipcMain.handle(IpcChannel.ExtensionsAvailable, async () => deps.extensions().available());

  ipcMain.handle(IpcChannel.ExtensionsRoutines, async (): Promise<ExtensionsResult> =>
    deps.extensions().readRoutines(),
  );

  ipcMain.handle(
    IpcChannel.ExtensionsAct,
    async (event, raw: unknown): Promise<ExtensionsResult> => {
      const action = readExtensionAction(raw);
      if (action === null) {
        return { ok: false, message: 'That change could not be read', view: await deps.extensions().read() };
      }
      if (action.type === 'schedule-session') {
        const message = openScheduleSession(
          action.id === null ? null : deps.extensions().routineName(action.id),
        );
        return { ok: message.length === 0, message, view: await deps.extensions().read() };
      }
      // The question is asked here, on the window that sent the gesture, for the reason `confirm`
      // gives: the page has no dialog of its own worth the name.
      return deps.extensions().act(action, (ask) => confirm(event, ask));
    },
  );

  /*
   * The decision cards. Ids and answers arrive from the renderer and are checked again here: the id
   * becomes a file name, so the service refuses one outside its whitelist, and an answer that is not
   * a string is refused rather than written as `undefined`.
   */
  ipcMain.handle(IpcChannel.DecisionsRead, async (): Promise<DecisionsState> =>
    deps.decisions().refresh(),
  );
  ipcMain.handle(
    IpcChannel.DecisionAnswer,
    async (_event, id: unknown, text: unknown): Promise<DecisionResult> => {
      if (typeof id !== 'string' || typeof text !== 'string' || text.trim().length === 0) {
        return { ok: false, message: 'An answer needs some text' };
      }
      return deps.decisions().answer(id, text, new Date());
    },
  );
  ipcMain.handle(IpcChannel.DecisionDismiss, async (_event, id: unknown): Promise<DecisionResult> => {
    if (typeof id !== 'string') {
      return { ok: false, message: 'That card id could not be read' };
    }
    return deps.decisions().dismiss(id, new Date());
  });

  ipcMain.handle(IpcChannel.VaultRead, async (): Promise<VaultState> => {
    // Swept before it answers, so a file whose time ran out while the app was closed is never
    // listed as generated.
    await removeExpiredFiles(deps.vault(), deps.vaultFiles(), new Date());
    return deps.vaultState();
  });

  ipcMain.handle(
    IpcChannel.VaultSave,
    async (_event, card: unknown, secrets: unknown): Promise<VaultResult> => {
      const parsed = readCard(card);
      const inputs = readSecrets(secrets);
      if (parsed === null || inputs === null) {
        return { ok: false, message: 'That card could not be read' };
      }
      const previous = vaultCard(parsed.id);
      const result = await deps.vault().save(parsed, inputs);
      if (result.ok) {
        // The file it left, when the card moved, and the one it describes now: a file already on
        // disk is rewritten or removed, a missing one stays missing.
        await deps.vaultFiles().sync(
          [previous?.binding ?? null, parsed.binding].flatMap((binding) =>
            binding === null ? [] : [binding],
          ),
        );
      }
      deps.pushVault();
      return result;
    },
  );

  ipcMain.handle(
    IpcChannel.VaultDelete,
    async (event, id: unknown): Promise<VaultResult> => {
      const card = vaultCard(id);
      if (card === undefined) {
        return { ok: false, message: 'That card no longer exists' };
      }
      /*
       * Confirmed in the main process, before a byte is touched.
       *
       * The gesture discarding changes already goes through, and for the same reason: a page under
       * this CSP has no dialog worth the name, and this one cannot be undone. `defaultId` on Cancel
       * so a stray Enter destroys nothing.
       */
      const ok = await confirm(event, {
        title: 'Remove a vault file',
        message: `Remove ${describeVaultFile(card.binding)}?`,
        detail:
          'The generated file is deleted from the project, and the card from the vault with its ' +
          'secrets and text. Nothing here can bring them back.',
        confirmLabel: 'Remove',
      });
      if (!ok) {
        return { ok: false, message: 'Nothing was removed' };
      }
      const removed = await deps.vault().remove(card.id);
      if (removed) {
        await deps.vaultFiles().sync([card.binding]);
      }
      deps.pushVault();
      return removed
        ? { ok: true, message: `Removed ${card.binding.path}` }
        : { ok: false, message: 'That card could not be removed' };
    },
  );

  /*
   * The one channel that hands a secret to the renderer, against the rule the Jira token sets.
   *
   * Deliberate, and the difference is whose credential it is: the Jira token is one the APP uses on
   * its owner's behalf, so the renderer never needs it. A vault secret is one the OWNER uses, in
   * places this app knows nothing about, and a vault whose values can never be read back is a
   * write-only hole. It crosses once, on an `invoke`, in answer to a click, and never in a list,
   * never in a broadcast, never in the bootstrap.
   */
  ipcMain.handle(
    IpcChannel.VaultReveal,
    async (_event, id: unknown, name: unknown): Promise<string> =>
      typeof id === 'string' && typeof name === 'string'
        ? (deps.vault().valueOf(id, name) ?? '')
        : '',
  );

  ipcMain.handle(
    IpcChannel.VaultCopy,
    async (_event, id: unknown, name: unknown): Promise<VaultResult> => {
      const value =
        typeof id === 'string' && typeof name === 'string' ? deps.vault().valueOf(id, name) : null;
      if (value === null) {
        deps.pushVault();
        return { ok: false, message: 'That secret no longer exists' };
      }
      // Copied in the main process, so the value never enters the renderer at all. Strictly less
      // exposure than revealing it for the same intent.
      clipboard.writeText(value);
      return { ok: true, message: 'Copied. Windows keeps a clipboard history, so paste it soon.' };
    },
  );

  ipcMain.handle(
    IpcChannel.VaultGenerateFile,
    async (event, id: unknown): Promise<VaultResult> => {
      const card = vaultCard(id);
      if (card === undefined) {
        return { ok: false, message: 'That card no longer exists' };
      }
      const lifetime =
        card.lifetimeMinutes === null
          ? 'It stays until it is removed.'
          : `It is removed after ${describeExpiryChoice(card.lifetimeMinutes)}.`;
      const ok = await confirm(event, {
        title: 'Generate a Vault file',
        message: `Generate ${describeVaultFile(card.binding)}?`,
        detail:
          'The file contains plaintext secrets. Project processes, including agents, can read it. ' +
          `Oxum writes only to a path ignored by Git. ${lifetime}`,
        confirmLabel: 'Generate file',
      });
      if (!ok) {
        return { ok: false, message: 'No file was generated' };
      }
      const result = await deps.vaultFiles().generate(card.binding);
      if (result.ok) {
        await deps.vault().markGenerated(card.id, new Date());
        deps.pushVault();
      }
      return result;
    },
  );

  ipcMain.handle(IpcChannel.VaultReset, async (event): Promise<VaultState> => {
    const ok = await confirm(event, {
      title: 'Start a new vault',
      message: 'Throw away the vault this account cannot read?',
      detail:
        'It was encrypted by another Windows account and may still be readable by signing back in ' +
        'as that account. Starting over deletes it here for good.',
      confirmLabel: 'Start over',
    });
    if (ok) {
      const files = deps
        .vault()
        .state()
        .cards.map((card) => card.binding);
      await deps.vault().reset();
      await deps.vaultFiles().sync(files);
    }
    return deps.pushVault();
  });

  ipcMain.handle(
    IpcChannel.AutomationsForget,
    async (_event, ruleId: unknown, targetId: unknown): Promise<AutomationState> => {
      if (typeof ruleId !== 'string') {
        return deps.automations();
      }
      return deps.forgetAutomation(ruleId, typeof targetId === 'string' ? targetId : null);
    },
  );

  ipcMain.handle(
    IpcChannel.TerminalLayoutSet,
    async (_event, groups: unknown, columns: unknown): Promise<void> => {
      // `sanitizeColumns` and not a cast: this is an IPC boundary, and the manager clamps with the
      // same function, so a value refused here and accepted there is not a shape that can exist.
      deps.terminals.setLayout(readGroups(groups), sanitizeColumns(columns));
    },
  );

  // Fire-and-forget: keystrokes must never wait on a round trip.
  ipcMain.on(IpcChannel.PtyInput, (_event, terminalId: unknown, data: unknown) => {
    if (typeof terminalId === 'string' && typeof data === 'string') {
      deps.terminals.write(terminalId, data);
    }
  });

  ipcMain.on(IpcChannel.PtyResize, (_event, terminalId: unknown, size: unknown) => {
    if (typeof terminalId !== 'string' || typeof size !== 'object' || size === null) {
      return;
    }
    const record = size as Record<string, unknown>;
    deps.terminals.resize(terminalId, {
      cols: typeof record.cols === 'number' ? record.cols : 80,
      rows: typeof record.rows === 'number' ? record.rows : 24,
    });
  });

  ipcMain.handle(IpcChannel.PtyBuffer, async (_event, terminalId: unknown): Promise<string> =>
    typeof terminalId === 'string' ? deps.terminals.buffer(terminalId) : '',
  );

  ipcMain.on(IpcChannel.PtyClear, (_event, terminalId: unknown) => {
    if (typeof terminalId === 'string') {
      deps.terminals.clear(terminalId);
    }
  });

  ipcMain.handle(IpcChannel.ClipboardWrite, async (_event, text: unknown): Promise<void> => {
    if (typeof text === 'string' && text.length > 0) {
      clipboard.writeText(text);
    }
  });

  ipcMain.handle(IpcChannel.ClipboardRead, async (): Promise<string> => clipboard.readText());

  ipcMain.handle(IpcChannel.OpenFolder, async (_event, projectId: unknown): Promise<void> => {
    const project = resolveProject(deps.projects(), projectId);
    if (project !== undefined) {
      await shell.openPath(project.path);
    }
  });

  ipcMain.handle(IpcChannel.ThemeSet, async (_event, mode: unknown): Promise<ThemeState> => {
    const parsed = asThemeMode(mode);
    const state = deps.theme.setMode(parsed);
    await deps.settings.update({ themeMode: parsed });
    return state;
  });

  ipcMain.handle(
    IpcChannel.SettingsUpdate,
    async (_event, patch: unknown): Promise<AppSettings> => {
      const parsed = asPatch(patch);
      const saved = await deps.settings.update(parsed);
      /*
       * Broadcast everything except the keys the dashboard writes about its own geometry. Those are
       * written on every drag release and every tab change, so echoing them back would rebuild the
       * table and the terminal mid-gesture. Anything else can come from the settings window and must
       * reach the dashboard.
       */
      if (Object.keys(parsed).some((key) => !LOCAL_ONLY_KEYS.has(key))) {
        deps.broadcastSettings(saved);
      }
      // Read at once rather than at the next poll: the card was just switched on or pointed elsewhere.
      if ('todayChannels' in parsed || 'tipeeUrl' in parsed || 'tipeeUser' in parsed) {
        void deps.tipee().refreshNow();
      }
      return saved;
    },
  );

  ipcMain.handle(IpcChannel.ProjectsSave, async (_event, projects: unknown): Promise<AppSettings> => {
    // The store sanitises the list, so a malformed entry from the dialog cannot reach the monitor.
    const saved = await deps.settings.update({ projects: asRawProjects(projects) });
    // Everything downstream is rebuilt: the monitor keys its state by project, so keeping the old one
    // would leave rows for deleted projects and no rows for new ones.
    await deps.reloadProjects();
    return saved;
  });

  ipcMain.handle(
    IpcChannel.ProjectsDetect,
    async (_event, root: unknown): Promise<ProjectCandidate[]> => {
      const settings = deps.settings.get();
      const target = typeof root === 'string' && root.length > 0 ? root : settings.projectsRoot;
      // No folder set is no candidate rather than a scan of the app's own working directory.
      return existingFolder(target).length === 0 ? [] : detectCandidates(target, settings.projects);
    },
  );

  ipcMain.handle(
    IpcChannel.ProjectsBuild,
    async (_event, path: unknown): Promise<ProjectConfig> =>
      configFromPath(typeof path === 'string' ? path : ''),
  );

  ipcMain.handle(
    IpcChannel.ProjectsValidate,
    async (_event, projects: unknown): Promise<ProjectValidation[]> =>
      validateProjects(asRawProjects(projects)),
  );

  ipcMain.handle(
    IpcChannel.ProfilesSave,
    async (_event, profiles: unknown, defaultId: unknown): Promise<AppSettings> => {
      const saved = await deps.settings.update({
        shellProfiles: Array.isArray(profiles) ? (profiles as ShellProfile[]) : [],
        ...(typeof defaultId === 'string' && defaultId.length > 0
          ? { defaultShellProfileId: defaultId }
          : {}),
      });
      // The dashboard builds its new-tab menu from these, and the change comes from another window,
      // so it has no other way to hear about it.
      deps.broadcastSettings(saved);
      return saved;
    },
  );

  ipcMain.handle(IpcChannel.PickFile, async (event, title: unknown): Promise<string | null> => {
    const window = BrowserWindow.fromWebContents(event.sender);
    const options: Electron.OpenDialogOptions = {
      title: typeof title === 'string' ? title : 'Choose a program',
      properties: ['openFile'],
      filters: [{ name: 'Programs', extensions: ['exe', 'cmd', 'bat'] }],
    };
    const result =
      window === null ? await dialog.showOpenDialog(options) : await dialog.showOpenDialog(window, options);
    return result.canceled ? null : (result.filePaths[0] ?? null);
  });

  ipcMain.handle(IpcChannel.PickFolder, async (event, title: unknown): Promise<string | null> =>
    deps.pickFolder(
      typeof title === 'string' ? title : 'Choose a folder',
      BrowserWindow.fromWebContents(event.sender),
    ),
  );

  ipcMain.handle(IpcChannel.SettingsOpen, async (_event, projectId: unknown): Promise<void> => {
    // The stored configuration, not the live list: that one drops a disabled project and one whose
    // folder is gone, which the window edits all the same.
    const configured = deps.settings.get().projects;
    const scope =
      typeof projectId === 'string' && configured.some((project) => project.id === projectId)
        ? (projectId as ProjectId)
        : null;
    await deps.openSettings(scope);
  });

  ipcMain.handle(IpcChannel.SettingsScope, async (): Promise<ProjectId | null> =>
    deps.settingsScope(),
  );

  ipcMain.on(IpcChannel.SettingsDirty, (_event, dirty: unknown) => {
    deps.setSettingsDirty(dirty === true);
  });

  // Lets a renderer close its own window without knowing anything about the others.
  ipcMain.handle(IpcChannel.WindowClose, async (event): Promise<void> => {
    BrowserWindow.fromWebContents(event.sender)?.close();
  });
}

/**
 * Passes the dialog's project list through untouched, typed only as an array.
 *
 * Validation deliberately happens in the settings store rather than here: that keeps one sanitising
 * boundary for both a hand-edited file and the dialog, instead of two that can drift apart.
 */
function asRawProjects(value: unknown): ProjectConfig[] {
  return Array.isArray(value) ? (value as ProjectConfig[]) : [];
}

/** A terminal size from a renderer, held to whole cells a pty accepts. */
function asEditorSize(value: unknown): TerminalSize {
  const record = typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
  const cells = (raw: unknown, fallback: number): number =>
    typeof raw === 'number' && Number.isFinite(raw) ? Math.min(1000, Math.max(2, Math.floor(raw))) : fallback;
  return { cols: cells(record.cols, 80), rows: cells(record.rows, 24) };
}

function resolveProject(projects: readonly Project[], id: unknown): Project | undefined {
  return typeof id === 'string' ? findProject(projects, id as ProjectId) : undefined;
}

/**
 * Asks before throwing work away.
 *
 * The one question in the Git tab that is worth a modal. Everything else it does is either reversible
 * (a checkout that fails, a stage, a stash) or leaves an object behind that git can find again (a
 * dropped stash is still in the reflog for a while); a discarded change is gone, and a deleted
 * untracked file was never in the database at all.
 *
 * The files are **named**, up to a handful: "3 files" is not enough to catch a selection that was one
 * row off, which is the mistake this dialog exists to catch. `defaultId` is Cancel, so a stray Enter
 * on a focused dialog does nothing.
 *
 * Anchored on the window the call came from rather than on the main window: this is invoked from the
 * dashboard, but a modal parented to another window would appear behind the one being used.
 */
/**
 * Pushes one tag, once a dialog on the window has been answered Push.
 *
 * Confirmed **every** time, where a branch push never is, and the difference is the point: a branch
 * is pushed twenty times a day and a dialog in front of each is a dialog nobody reads by the third,
 * whereas a tag is pushed rarely and is close to irreversible. Others fetch it at once, and a `v*` tag
 * can start a release (it does on this repository): deleting it afterwards undoes neither.
 *
 * The dialog names the commit (a tag made on the wrong one is caught here or never), the remote, and
 * the workflows `.github/workflows` says the tag would start. That reading is narrow on purpose (see
 * `tag-workflows.ts`), which is why the question is asked whether it finds one or not. Cancel is the
 * default, so a stray Enter pushes nothing.
 */
async function confirmAndPushTag(
  event: Electron.IpcMainInvokeEvent,
  project: Project,
  name: string,
): Promise<GitResult> {
  const plan = await pushTagPlan(project.path, name);
  if (!plan.ok) {
    return { ok: false, message: plan.message };
  }
  const started = workflowsForTag(readTagWorkflows(project.path), name);
  const workflows =
    started.length === 0
      ? 'No workflow of this repository reacts to this tag, as far as .github/workflows can be read.'
      : `This will start:\n${started.map((workflow) => `  - ${workflow.name} (${workflow.file})`).join('\n')}`;
  const options: Electron.MessageBoxOptions = {
    type: started.length === 0 ? 'question' : 'warning',
    buttons: ['Push', 'Cancel'],
    defaultId: 1,
    cancelId: 1,
    title: 'Push a tag',
    message: `Push the tag ${name} to ${plan.remote}?`,
    detail:
      `${plan.sha.slice(0, 7)} ${plan.subject}\n\n${workflows}\n\n` +
      'Once pushed, others can fetch it, and deleting it afterwards undoes nothing it has started.',
  };
  const window = BrowserWindow.fromWebContents(event.sender);
  const { response } =
    window === null
      ? await dialog.showMessageBox(options)
      : await dialog.showMessageBox(window, options);
  if (response !== 0) {
    return { ok: false, message: 'Push cancelled' };
  }
  return pushTag(project.path, plan.remote, name);
}

async function confirmDiscard(
  event: Electron.IpcMainInvokeEvent,
  label: string,
  paths: readonly string[],
): Promise<boolean> {
  const named = paths.slice(0, 8).join('\n');
  const rest = paths.length > 8 ? `\n...and ${paths.length - 8} more` : '';
  const options: Electron.MessageBoxOptions = {
    type: 'warning',
    buttons: ['Discard', 'Cancel'],
    defaultId: 1,
    cancelId: 1,
    title: 'Discard changes',
    message:
      paths.length === 1
        ? `Discard the changes to 1 file in ${label}?`
        : `Discard the changes to ${paths.length} files in ${label}?`,
    detail:
      `${named}${rest}\n\n` +
      'Tracked files go back to HEAD, including what is staged. New files are deleted. ' +
      'Nothing here can bring either of them back.',
  };
  const window = BrowserWindow.fromWebContents(event.sender);
  const { response } =
    window === null
      ? await dialog.showMessageBox(options)
      : await dialog.showMessageBox(window, options);
  return response === 0;
}

/**
 * Reads a pane layout off the wire.
 *
 * Shape only: whether the groups make *sense* is `normalizeGroups`' job in the manager, and doing
 * half of it here would be a second opinion on the same question. All this guarantees is that what
 * reaches it is arrays of strings, so a malformed message cannot crash the main process.
 */
function readGroups(value: unknown): TerminalGroup[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const groups: TerminalGroup[] = [];
  for (const raw of value) {
    if (typeof raw !== 'object' || raw === null) {
      continue;
    }
    const input = raw as Record<string, unknown>;
    const tabs = Array.isArray(input.tabs)
      ? input.tabs.filter((id): id is string => typeof id === 'string')
      : [];
    const first = tabs[0];
    if (first === undefined) {
      continue;
    }
    groups.push({ tabs, active: typeof input.active === 'string' ? input.active : first });
  }
  return groups;
}

/**
 * Reads a diff target off the wire.
 *
 * Returns null rather than a default on anything unexpected: the two shapes name different git
 * commands, and guessing one would show the wrong thing instead of saying nothing.
 */
function asDiffTarget(value: unknown): GitDiffTarget | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const input = value as Record<string, unknown>;
  if (input.kind === 'commit' && typeof input.sha === 'string' && input.sha.length > 0) {
    return { kind: 'commit', sha: input.sha };
  }
  if (
    input.kind === 'commit-file' &&
    typeof input.sha === 'string' &&
    input.sha.length > 0 &&
    typeof input.path === 'string' &&
    input.path.length > 0
  ) {
    return { kind: 'commit-file', sha: input.sha, path: input.path };
  }
  if (input.kind === 'file' && typeof input.path === 'string' && input.path.length > 0) {
    return { kind: 'file', path: input.path, staged: input.staged === true };
  }
  if (
    input.kind === 'stash' &&
    typeof input.sha === 'string' &&
    input.sha.length > 0 &&
    typeof input.ref === 'string'
  ) {
    return { kind: 'stash', sha: input.sha, ref: input.ref };
  }
  return null;
}

/**
 * Starts the project's dev server inside a freshly created review worktree.
 *
 * Runs after `wt pr` has exited cleanly, so the folder exists; it is found by asking **git** for the
 * worktree list rather than by rebuilding the path, because where worktrees live is the helper's
 * decision and not this app's.
 *
 * The port is probed and **replaced** in the command rather than appended: most of these commands
 * already carry one, and two `--port` flags make the result depend on which the CLI keeps. What ends
 * up on screen is still the port the process announces, since the probe can go stale between the
 * bind and the launch.
 *
 * Everything it has to say arrives on `GitNotice`, the channel built for an outcome that lands after
 * the invoke that started it has already answered.
 */
/**
 * One worktree gesture done by the app itself, for a machine without the helper.
 *
 * The worktree a rename or a removal acts on is found by its folder name in what git lists for the
 * configured project, never taken from the payload as a path.
 */
async function runNativeWorktree(
  deps: IpcDependencies,
  project: Project,
  command: WorktreeCommand,
): Promise<GitResult> {
  const root = worktreesRootFor(deps.settings.get().worktreesRoot, project.path);
  if (command.kind === 'create') {
    return createWorktree(project.path, root, command.label, command.description);
  }
  if (command.kind === 'pull') {
    return pullWorktree(project.path, root, command.number);
  }
  const entries = await readRepoWorktrees(project);
  const worktree = entries.worktrees.find((entry) => entry.name === command.label);
  if (worktree === undefined) {
    return { ok: false, message: `No worktree named ${command.label} in ${project.label}` };
  }
  if (command.kind === 'rename') {
    return renameWorktree(project.path, worktree, root, command.newLabel);
  }
  return removeWorktree(project.path, worktree, {
    discardChanges: command.discardChanges,
    deleteBranch: command.deleteBranch,
  });
}

async function startWorkspaceServer(
  deps: IpcDependencies,
  project: Project,
  folder: string,
  pullNumber: number,
): Promise<void> {
  const entries = await readRepoWorktrees(project);
  const worktree = entries.worktrees.find((entry) => entry.name === folder);
  if (worktree === undefined) {
    deps.notifyGit({
      projectId: project.id,
      ok: false,
      message: `The worktree ${folder} was not created`,
    });
    return;
  }

  const action = project.actions.find((entry) => entry.role === 'server');
  if (action === undefined) {
    // Not a failure: the checkout is there and usable, this project simply has no server to start.
    deps.notifyGit({
      projectId: project.id,
      ok: true,
      message: `#${pullNumber} checked out in ${folder}, no server action to start`,
    });
    return;
  }

  const profile = deps.profiles().find((entry) => entry.id === deps.settings.get().defaultShellProfileId)
    ?? deps.profiles()[0];
  if (profile === undefined) {
    deps.notifyGit({ projectId: project.id, ok: false, message: 'No shell profile to start the server' });
    return;
  }

  const port = await findFreePort();
  const command = port === null ? action.command : withPort(action.command, port);
  const resolved = resolveShellCommand(profile, command);
  const terminalId = deps.terminals.runProjectCommand({
    project,
    // Its own reserved id, so this tab is neither the worktree helper's nor the project's own server:
    // starting the review server must not stop the one running in the main checkout.
    actionId: `${RESERVED_ACTION_PREFIX}review-server:${pullNumber}`,
    title: `${project.label} · #${pullNumber}`,
    file: resolved.file,
    args: resolved.args,
    size: deps.terminalSize(),
    profileId: profile.id,
    cwd: worktree.path,
  });

  deps.notifyGit({
    projectId: project.id,
    ok: terminalId !== null,
    message:
      terminalId === null
        ? `#${pullNumber} is checked out, but its server tab could not open`
        : `#${pullNumber} checked out, server starting${port === null ? '' : ` on :${port}`}`,
  });
}

/**
 * Narrows a review target coming from the renderer.
 *
 * An unrecognised kind becomes `all` over every followed repository, which is the mode that reads
 * the **most**: the three post under identical rules, so the one default that cannot mislead is the
 * one that never silently reviews fewer pull requests than the reader believes it did. A `pull`
 * target missing its project or its number degrades to `all` for the same reason.
 */
function asReviewTarget(value: unknown): PullReviewTarget {
  if (typeof value !== 'object' || value === null) {
    return { kind: 'all', projectId: null };
  }
  const target = value as { kind?: unknown; projectId?: unknown; number?: unknown };
  const projectId = typeof target.projectId === 'string' ? target.projectId : null;
  const number = Number(target.number);
  if (target.kind === 'pull' && projectId !== null && Number.isInteger(number)) {
    return { kind: 'pull', projectId, number };
  }
  if (target.kind === 'new') {
    return { kind: 'new', projectId };
  }
  return { kind: 'all', projectId };
}

function asThemeMode(value: unknown): ThemeMode {
  return value === 'light' || value === 'dark' || value === 'system' ? value : 'system';
}

function asShellRequest(value: unknown): OpenShellRequest {
  if (typeof value !== 'object' || value === null) {
    return { profileId: '' };
  }
  const input = value as Record<string, unknown>;
  return {
    profileId: typeof input.profileId === 'string' ? input.profileId : '',
    ...(typeof input.cwd === 'string' ? { cwd: input.cwd } : {}),
    ...(typeof input.title === 'string' ? { title: input.title } : {}),
  };
}

/** Keeps only the keys the renderer is allowed to change. */
