import { homedir } from 'node:os';
import { app, BrowserWindow, dialog, ipcMain, net, shell } from 'electron';
import type { UpdateNotice } from '@shared/contracts.js';
import { checkForUpdate, UPDATE_INTERVAL_MS } from './updates/update-check.js';
import { ExtensionsService } from './extensions/extensions-service.js';
import { ExplorerService } from './explorer/explorer-service.js';
import { EditorWindows } from './editor/editor-windows.js';
import { PanelEditor } from './editor/panel-editor.js';
import { quitWarning } from './quit-warning.js';
import { LocalTicketStore } from './tickets/local-ticket-store.js';
import {
  IpcChannel,
  RESERVED_ACTION_PREFIX,
  type AppSettings,
  type AutomationState,
  type Project,
  type JiraConfig,
  type ProjectRow,
  type ShellProfile,
  type TerminalId,
  type TerminalLayout,
  type TerminalSession,
} from '@shared/contracts.js';
import { writeCommitMessage } from './git/commit-message.js';
import {
  patchPaths,
  readBotFindings,
  readPatch,
  readPullDetail,
  readReviewComments,
  readReviews,
} from './github/gh-review-read.js';
import { applyTransition, readTransitions } from './jira/jira-service.js';
import { pickDoneTransition } from './jira/jira-start.js';
import { AutoRunStore } from './autorun/auto-run-store.js';
import { notify, registerNotificationIdentity } from './notify.js';
import { FeedbackWatcher, type FeedbackPorts } from './feedback/feedback-watcher.js';
import { buildFeedbackCommand } from './feedback/feedback-command.js';
import { feedbackActionId } from '@shared/contracts.js';
import { resolveWorkspaceRoot } from './triage/work-command.js';
import { PullMonitor } from './github/pull-monitor.js';
import { dismissReview, submitReview, writeReviewBody, writeReviewPayload } from './github/gh-write.js';
import { readViewerLogin } from './github/viewer.js';
import { PullReviewService } from './review/review-service.js';
import { runAgent } from './agent/run-agent.js';
import { registerIpcHandlers } from './ipc.js';
import { JiraMonitor } from './jira/jira-monitor.js';
import { DigestService } from './today/digest-service.js';
import { TipeeMonitor } from './today/tipee-monitor.js';
import { buildJql, searchIssues } from './jira/jira-service.js';
import { SecretStore } from './store/secret-store.js';
import { sameProjectSet } from '@shared/project-order.js';
import { ProjectMonitor } from './projects/project-monitor.js';
import { resolveProjects } from './projects/registry.js';
import { SettingsWindow, SETTINGS_WINDOW_BOUNDS } from './settings-window.js';
import { AppPaths } from './store/paths.js';
import { SettingsStore } from './store/settings-store.js';
import { WindowStateStore } from './store/window-state.js';
import { basename } from 'node:path';
import { detectProfiles, mergeProfiles, resolveDefaultProfile } from './terminal/shell-profiles.js';
import { TerminalManager, resolveShellCommand } from './terminal/terminal-manager.js';
import { slashCommandEnvironment } from './terminal/terminal-environment.js';
import { ThemeController } from './theme.js';
import { DashboardWindow, loadRendererPage, preloadPath } from './window.js';
import { quotePrompt, type ReviewStart, type TargetPull } from '@shared/automation.js';
import { AutomationRunner, forgetRule, forgetTarget } from './automation/automation-runner.js';
import { AutomationStore } from './automation/automation-store.js';
import { buildInteractiveCommand, launchArgs } from './triage/work-command.js';
import { AgentSessionStore } from './terminal/agent-session-store.js';
import { restoreAgentSessions } from './terminal/agent-restore.js';
import { ConversationTracker } from './terminal/conversation-tracker.js';
import { AgentStateWatcher } from './terminal/agent-state-watcher.js';
import { TicketTagWatcher } from './jira/ticket-tag-watcher.js';
import { ensureDirectory } from './store/atomic-write.js';
import { prepareConversation, stopCodexPreparations, type PreparedConversation } from './terminal/codex-conversation.js';
import { agentRecordsFrom } from '@shared/agent-sessions.js';
import type { AgentNotReopened, JiraIssue, RepoPulls, TerminalGroup } from '@shared/contracts.js';
import type { VaultState } from '@shared/vault.js';
import { VaultFiles, removeExpiredFiles } from './vault/vault-files.js';
import { VaultStore } from './vault/vault-store.js';
import { DecisionService } from './decisions/decision-service.js';
import { awaitsAnswer, isPullReviewCard, type DecisionCard } from '@shared/decisions.js';
import { cardsForClosedPulls } from './review/review-cards.js';
import { answeringTab, answerKeystrokes, releaseAnswers } from '@shared/card-answer.js';

/**
 * Development runs get their own data directory.
 *
 * Sharing `userData` with an installed build would mean sharing settings, window state and the
 * single-instance lock, so running from source would fight the installed app.
 */
if (!app.isPackaged) {
  app.setPath('userData', `${app.getPath('userData')}-dev`);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
}

/** Terminal geometry reported by the renderer, used when spawning a process. */
let terminalSize = { cols: 120, rows: 24 };
/**
 * Whether a Jira token is stored.
 *
 * Kept as a flag rather than re-read on every call: the settings form only needs to know that one exists,
 * and the token itself has no business travelling back towards the renderer.
 */
let hasJiraToken = false;
let dashboard: DashboardWindow | null = null;
let terminals: TerminalManager | null = null;
let monitor: ProjectMonitor | null = null;
/** Set once the user has confirmed a quit, so the second close attempt goes through. */
let quitConfirmed = false;

void bootstrap();

async function bootstrap(): Promise<void> {
  // Before anything else, and before any window: Windows delivers a toast against this identity, and
  // a notification sent under the wrong one disappears without an error anywhere.
  registerNotificationIdentity();
  await app.whenReady();
  /*
   * Every terminal this app opens inherits the decisions folder, before the first one is spawned.
   * That variable is the whole contract with an agent: it writes its card there and watches it for
   * the answer, without knowing where this app keeps its state or that it is running at all.
   */
  process.env['OXUM_DECISIONS_DIR'] = AppPaths.decisions();
  // The same arrangement for the agents' Claude Code hook, which says when each one waits for you.
  process.env['OXUM_AGENT_STATE_DIR'] = AppPaths.agentState();
  // And for the verdict an agent writes on each ticket, which the Tickets tab shows on its row.
  process.env['OXUM_TICKET_TAGS_DIR'] = AppPaths.ticketTags();

  const settingsStore = new SettingsStore(AppPaths.settings());
  const settings = await settingsStore.load();

  /*
   * A first launch adds nothing, and that is a decision rather than a gap.
   *
   * There used to be a seeding pass over three hardcoded folder names (`web-app`, `admin-front`,
   * `design-system`). Those names are placeholders this repository is public with, so the pass matched
   * **nothing on any machine**, the author's included: the empty table was already every user's first
   * launch, under a message that told them to "check the paths in the registry".
   *
   * Detecting repositories automatically instead was the obvious replacement and is refused on a
   * measured ground: every project costs a `git` process on every poll, and creating a process is
   * expensive here (see the performance section of `AGENTS.md`). A first launch that silently adopted
   * twenty-five repositories would hand the user a freeze nobody chose. `Detect repositories` offers
   * exactly that list, on demand, and then the choice belongs to whoever will live with it.
   *
   * What carries the first launch is therefore the empty state of the table, which names the two ways
   * in and is reachable without reading anything.
   */

  let projects = resolveProjects(settingsStore.get().projects);
  const windowStateStore = new WindowStateStore(AppPaths.windowState());
  const dashboardWindow = new DashboardWindow(windowStateStore);
  dashboard = dashboardWindow;

  const settingsWindow = new SettingsWindow(
    new WindowStateStore(AppPaths.settingsWindowState(), SETTINGS_WINDOW_BOUNDS),
    {
      preloadPath: preloadPath(),
      // Read at open time, not captured: the theme may have changed since startup, and the
      // background colour is what gets painted before the page renders.
      backgroundColor: () => themeController.backgroundColor(),
    },
  );

  // One window per file popped out of the Explorer tab, each with its own editor process, and the one
  // editor beside the tab's list.
  const editorWindows = new EditorWindows({
    preloadPath: preloadPath(),
    backgroundColor: () => themeController.backgroundColor(),
  });
  const panelEditor = new PanelEditor({
    owner: () => {
      const window = dashboardWindow.browserWindow;
      return window === null || window.isDestroyed() ? null : window.webContents;
    },
    windows: editorWindows,
  });

  /** Sends to every live window. Used for state no window owns: the theme and the settings. */
  const broadcast = (channel: string, payload: unknown): void => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) {
        window.webContents.send(channel, payload);
      }
    }
  };

  const themeController = new ThemeController(
    (state) => broadcast(IpcChannel.ThemeChanged, state),
    (color) => {
      dashboardWindow.setBackgroundColor(color);
      settingsWindow.setBackgroundColor(color);
      editorWindows.setBackgroundColor(color);
    },
  );
  themeController.setMode(settings.themeMode);

  const buildMonitor = (): ProjectMonitor =>
    new ProjectMonitor(
      projects,
      () => settingsStore.get(),
      (rows: ProjectRow[]) => {
        dashboardWindow.send(IpcChannel.RowsChanged, rows);
        // Never awaited by the poll: the runner reports on its own channel, and a rule that takes a
        // moment must not hold the row payload the whole app paints from.
        void runAutomations();
      },
      () => dashboardWindow.send(IpcChannel.GitPolled),
    );

  let projectMonitor = buildMonitor();
  monitor = projectMonitor;

  // Its own loop, on its own cadence: one `gh` call per watched repository is minutes-slow work next to
  // a local git read.
  /*
   * What the app remembers about each unattended run, and the watcher that rides the pull request poll.
   *
   * On that poll and with no timer of its own, deliberately: the payload is the authority on whether a
   * pull request is still open, so a second cadence would be free to disagree with the state it depends
   * on.
   */
  const autoRuns = new AutoRunStore();
  await autoRuns.load();

  /**
   * Opens the tab a feedback pass runs in.
   *
   * Assigned once the terminal manager exists, because it is the one thing here that cannot be built
   * before it. Null until then, and the watcher simply launches nothing, which is the correct state
   * during start-up: there is no window to bring a session forward into yet.
   */
  let spawnFeedbackTab: FeedbackPorts['spawn'] = () => null;

  /*
   * The two spawns a rule can ask for, assigned once the terminal manager exists.
   *
   * `false` until then, and that is the correct state during start-up rather than a gap: a rule that
   * fired in the first second would have nowhere to put a tab, and reporting "could not" is what
   * makes that visible instead of silent.
   */
  let startAutomationAgent: (prompt: string, projectId: string | null, title: string) => boolean | Promise<boolean> =
    () => false;
  let startAutomationShell: (command: string, projectId: string | null, title: string) => boolean =
    () => false;
  /** The review a rule asks for, assigned once the review service exists, further down. */
  let startAutomationReview: (pull: TargetPull) => ReviewStart = () => ({
    kind: 'refused',
    reason: 'the review is not ready yet',
  });

  const feedbackWatcher = new FeedbackWatcher(
    autoRuns,
    () => settingsStore.get(),
    () => projects,
    {
      readComments: readReviewComments,
      viewerLogin: readViewerLogin,
      isActionRunning: (projectId, actionId) => terminals?.isActionRunning(projectId, actionId) === true,
      spawn: (input) => spawnFeedbackTab(input),
      /**
       * What became of a pull request the open list stopped carrying.
       *
       * `null` on a failed read, which the watcher treats as "ask again next poll" rather than as an
       * answer: the alternative is closing a ticket on a board because `gh` was slow once.
       */
      readState: async (slug, number) => (await readPullDetail(slug, number)).value?.state ?? null,
      /**
       * Moves the ticket to whatever this board calls done.
       *
       * Best effort by construction, the same rule `startIssue` follows at the other end: the merge
       * happened whatever Jira answers, so a board that is unreachable, unconfigured, or whose workflow
       * offers no done move from here is reported in a sentence and never treated as a failure of the
       * watcher.
       *
       * The destination is chosen by `statusCategory` and never by name, because a board that calls the
       * column "Terminé" is one on which matching the word "done" finds nothing.
       */
      closeTicket: async (ticketKey) => {
        const { siteUrl, email } = settingsStore.get().jira;
        const token = await secrets.read();
        if (siteUrl.length === 0 || email.length === 0 || token.length === 0) {
          return { ok: false, message: 'Jira is not configured' };
        }
        const credentials = { siteUrl, email, token };
        const { transitions, error } = await readTransitions(credentials, ticketKey);
        if (error !== null) {
          return { ok: false, message: `Jira refused the transition list: ${error}` };
        }
        const done = pickDoneTransition(transitions);
        if (done === null) {
          return { ok: false, message: 'this workflow offers no done move from here' };
        }
        const applied = await applyTransition(credentials, ticketKey, done.id);
        if (applied.ok) {
          void jiraMonitor.refreshNow();
        }
        return applied.ok
          ? { ok: true, message: `${ticketKey} moved to ${done.label}` }
          : { ok: false, message: applied.message };
      },
      stopServer: (projectId) => terminals?.stopProjectServer(projectId) === true,
      notify,
      now: () => new Date(),
    },
  );

  const buildPullMonitor = (): PullMonitor =>
    new PullMonitor(
      projects,
      () => settingsStore.get(),
      (repos) => {
        dashboardWindow.send(IpcChannel.PullsChanged, repos);
        // After the broadcast, never before: the list must fill in whatever the watcher then decides,
        // and the records follow on their own channel once the tick has had its say.
        // The whole rows and not the flattened pull requests: a repository whose poll failed hands
        // back an empty list with an error, which looks exactly like all of its pull requests having
        // been merged at once. The watcher needs to be able to tell those apart.
        void feedbackWatcher
          .tick(pullMonitor.rows())
          .then(() => dashboardWindow.send(IpcChannel.AutoRunsChanged, autoRuns.all()));
        void runAutomations();
        closeClosedPullCards(pullMonitor.rows());
      },
    );

  /** Assigned once the decision service exists, further down; a poll before that closes nothing. */
  let closeClosedPullCards: (repos: readonly RepoPulls[]) => void = () => undefined;
  let pullMonitor = buildPullMonitor();

  // The token lives here, encrypted, and never crosses back to the renderer.
  const secrets = new SecretStore(AppPaths.jiraToken());
  /** Assigned once the decision service exists, further down; a poll before that closes nothing. */
  let closeDoneDecisions: (issues: readonly JiraIssue[]) => void = () => undefined;
  const jiraMonitor = new JiraMonitor(
    () => settingsStore.get(),
    secrets,
    (state) => {
      dashboardWindow.send(IpcChannel.JiraChanged, state);
      void runAutomations();
      closeDoneDecisions(state.views.flatMap((view) => view.issues));
    },
  );

  const todayDigest = new DigestService({
    command: () => settingsStore.get().claudeCommand,
    onChange: (state) => dashboardWindow.send(IpcChannel.TodayDigestChanged, state),
  });
  await todayDigest.load();
  const tipeeSecrets = new SecretStore(AppPaths.tipeePassword());
  const tipeeMonitor = new TipeeMonitor(
    () => settingsStore.get(),
    tipeeSecrets,
    (state) => dashboardWindow.send(IpcChannel.TipeeChanged, state),
  );

  /*
   * The rules that act on their own.
   *
   * Every side effect is a port, handed in rather than imported, for the reason the feedback
   * watcher's are: a test that cannot assert "this tick started nothing" is not a test of a feature
   * whose whole job is starting things without being asked.
   */
  /*
   * Thirty seconds, which is a minute's resolution with room for a tick to be late.
   *
   * The only timer this feature has, and it serves scheduled rules alone: everything else rides a
   * poll that was going to run anyway.
   */
  const AUTOMATION_TICK_MS = 30_000;
  /** How many lines of "what ran" the row keeps. Enough to answer "did it fire", not a log file. */
  const AUTOMATION_LOG_LIMIT = 20;

  const automationStore = new AutomationStore(AppPaths.automations());
  await automationStore.load();

  let automationRecent: readonly string[] = [];
  let automationRefusals: readonly string[] = [];
  const automationState = (): AutomationState => {
    const data = automationStore.all();
    // A recovered file is said where the rules are, in the warning box, for the whole run: rules
    // that came back from an older copy, or not at all, must not look like the ones last saved.
    const recovery = automationStore.recovery();
    return {
      rules: data.rules,
      ledger: data.ledger,
      lastRun: data.lastRun,
      recent: automationRecent,
      refusals: recovery === null ? automationRefusals : [recovery, ...automationRefusals],
    };
  };
  const pushAutomations = (): AutomationState => {
    const state = automationState();
    dashboardWindow.send(IpcChannel.AutomationsChanged, state);
    return state;
  };

  const automationRunner = new AutomationRunner(
    automationStore,
    () => {
      const settings = settingsStore.get();
      return {
        enabled: settings.automationsEnabled,
        shellEnabled: settings.automationShellEnabled,
      };
    },
    {
      notify,
      runAgent: (prompt, projectId, title) => startAutomationAgent(prompt, projectId, title),
      runShell: (command, projectId, title) => startAutomationShell(command, projectId, title),
      reviewPull: (pull) => startAutomationReview(pull),
      now: () => new Date(),
    },
  );

  /**
   * One tick over everything a rule can see.
   *
   * Assembled here rather than passed by each poll, because a rule may watch any of the three and
   * the caller should not have to know which: whichever poll reported, the world it is handed is the
   * whole of what the app currently believes.
   */
  const runAutomations = async (): Promise<void> => {
    const jira = jiraMonitor.state();
    const result = await automationRunner.tick({
      rows: monitor?.rows() ?? [],
      pulls: pullMonitor.rows(),
      /*
       * Every issue across the views, de-duplicated by key, or `null` until every view has answered.
       *
       * The two views overlap by design (`My issues` is a subset of the sprint in all but order), so
       * a flat concatenation would hand the same ticket to a rule twice and the ledger would hold
       * one id for two entries. Keyed rather than filtered, because which view an issue came from
       * says nothing about the issue. `null` and not `[]` before the first answer and after an
       * error: the project poll ticks the rules seconds after launch, long before Jira answers.
       */
      issues: jira.views.some((view) => view.checkedAt === null || view.error !== null)
        ? null
        : [
            ...new Map(
              jira.views.flatMap((view) => view.issues).map((issue) => [issue.key, issue] as const),
            ).values(),
          ],
    });
    if (result.ran.length > 0 || result.refusals.length > 0) {
      automationRecent = [...result.ran, ...automationRecent].slice(0, AUTOMATION_LOG_LIMIT);
      automationRefusals = result.refusals;
      pushAutomations();
    }
  };

  /*
   * The one timer in this feature, and the only reason it exists.
   *
   * Thirty seconds, which is a minute's resolution with room for a tick to be late. Only scheduled
   * rules come through here; everything else rides a poll and is free.
   */
  const scheduleTimer = setInterval(() => {
    void automationRunner.tickSchedule().then((result) => {
      if (result.ran.length > 0 || result.refusals.length > 0) {
        automationRecent = [...result.ran, ...automationRecent].slice(0, AUTOMATION_LOG_LIMIT);
        automationRefusals = result.refusals;
        pushAutomations();
      }
    });
  }, AUTOMATION_TICK_MS);
  app.on('will-quit', () => {
    clearInterval(scheduleTimer);
  });

  /*
   * The vault, loaded and swept before anything can read it.
   *
   * The sweep at start-up is the one that matters: a timer cannot fire while the app is closed, so
   * a generated file whose half hour passed overnight would otherwise still be on disk in the
   * morning, which is the opposite of what its owner asked for.
   */
  const vaultStore = new VaultStore(AppPaths.vault());
  await vaultStore.load(new Date());
  const vaultFiles = new VaultFiles({ vault: vaultStore, projects: () => projects });
  // Re-read on every call, so a folder changed in the settings applies without a restart.
  const localTickets = new LocalTicketStore(
    () => settingsStore.get().localTicketsDir || AppPaths.tickets(),
  );
  const extensionsService = new ExtensionsService({
    home: homedir(),
    projects: () => projects,
    commands: () => {
      const current = settingsStore.get();
      return { claude: current.claudeCommand, codex: current.codexCommand };
    },
    openPath: (path) => shell.openPath(path),
    showItemInFolder: (path) => shell.showItemInFolder(path),
    trashItem: (path) => shell.trashItem(path),
    openExternal: (url) => shell.openExternal(url),
    routinesFile: AppPaths.routines(),
  });
  const explorerService = new ExplorerService({
    projects: () => projects,
    exclusions: () => settingsStore.get().explorerExclusions,
    editorCommand: () => settingsStore.get().editorCommand,
    openEditor: (request, target, size) =>
      target === 'window' ? panelEditor.popOut(request) : panelEditor.open(request, size),
  });
  await removeExpiredFiles(vaultStore, vaultFiles, new Date());
  const vaultState = (): VaultState => vaultStore.state();

  /*
   * The newer release, if any. Looked at a little after launch, so the first paint never waits on
   * the network, then every six hours for an app that is never closed. Dashboard only.
   */
  let update: UpdateNotice | null = null;
  const lookForUpdate = async (): Promise<void> => {
    if (!settingsStore.get().updateCheck) {
      return;
    }
    update = await checkForUpdate(app.getVersion(), (url, init) => net.fetch(url, init));
    dashboardWindow.send(IpcChannel.UpdateChanged, update);
  };
  setTimeout(() => void lookForUpdate(), 15_000);
  setInterval(() => void lookForUpdate(), UPDATE_INTERVAL_MS);

  /**
   * Pushes the vault to the DASHBOARD only, never broadcast.
   *
   * The settings window has no business receiving a payload about secrets, even one that carries
   * none: the rule that sends pty output to the dashboard rather than broadcasting it, applied to the
   * one shape in this app where the cost of being wrong is not a wasted xterm.
   */
  const pushVault = (): VaultState => {
    const state = vaultState();
    dashboardWindow.send(IpcChannel.VaultChanged, state);
    return state;
  };

  /*
   * The decision cards, routed to the dashboard like the vault: the settings window has no tab to
   * show them in. Started before the window asks for anything, so the first read is already there.
   */
  const decisionService = new DecisionService(
    AppPaths.decisions(),
    (state) => {
      dashboardWindow.send(IpcChannel.DecisionsChanged, state);
    },
    /*
     * A card of the app's own pull request review is answered by the review, never typed into a
     * terminal: it has no conversation, and its "Approve" is meant for nobody's prompt.
     */
    (card) => (isPullReviewCard(card) ? answerReviewCard(card) : typeCardAnswer(card)),
  );
  /** Assigned once the review service exists, further down. */
  let answerReviewCard: (card: DecisionCard) => void = () => undefined;
  await decisionService.start(new Date());
  app.on('will-quit', () => {
    decisionService.stop();
  });
  // A card about a ticket that has since been finished asks a question nobody needs answered.
  closeDoneDecisions = (issues) => {
    void decisionService.closeDoneTickets(issues, new Date());
  };
  // A review card about a pull request that has been merged or closed asks about nothing any more.
  closeClosedPullCards = (repos) => {
    void (async () => {
      for (const card of cardsForClosedPulls(decisionService.state().cards, repos)) {
        await decisionService.close(card.id, 'The pull request is no longer open', new Date());
      }
    })();
  };

  /** A minute, which is finer than the shortest lifetime the form offers. */
  const VAULT_SWEEP_MS = 60_000;
  const vaultTimer = setInterval(() => {
    void removeExpiredFiles(vaultStore, vaultFiles, new Date()).then((changed) => {
      // Only when a file went: a quiet minute must not re-encrypt and rewrite the vault 1440
      // times a day, the rule `advanceRun` and `setNote` already follow.
      if (changed) {
        pushVault();
      }
    });
  }, VAULT_SWEEP_MS);
  app.on('will-quit', () => {
    clearInterval(vaultTimer);
  });

  /*
   * The review agent, with its ports handed in rather than imported.
   *
   * It is the one service in this app that can write to GitHub, so the modules that reach the
   * network are passed as arguments: "did this run post anything" has to be a question a test can
   * ask without a network, and an imported `gh` cannot be asked.
   */
  const pullReviewService = new PullReviewService(
    () => settingsStore.get(),
    () => pullMonitor.rows(),
    (projectId) => projects.find((project) => project.id === projectId)?.path ?? null,
    {
      readDetail: readPullDetail,
      readPatch,
      readBotFindings,
      readReviews,
      patchPaths,
      runAgent,
      viewerLogin: readViewerLogin,
      writeBody: writeReviewBody,
      writePayload: writeReviewPayload,
      submitReview,
      retract: dismissReview,
      cards: {
        open: () => decisionService.state().cards,
        create: (card) => decisionService.create(card),
        close: (id, reason) => decisionService.close(id, reason, new Date()),
      },
    },
    (state) => dashboardWindow.send(IpcChannel.PullReviewChanged, state),
  );
  await pullReviewService.load();
  startAutomationReview = (pull) => pullReviewService.startRequestedReview(pull);
  answerReviewCard = (card) => {
    void pullReviewService.answerCard(card);
  };

  /** The connection as the renderer may see it: everything except the token. */
  const jiraConfig = (): JiraConfig => {
    const { siteUrl, email, projectKeys } = settingsStore.get().jira;
    return { siteUrl, email, projectKeys: [...projectKeys], hasToken: hasJiraToken };
  };

  /*
   * The agent tabs to reopen at the next launch.
   *
   * Recomputed from what is on screen on every session and layout push, rather than told about each
   * event, and frozen at the quit before the sessions are killed (see the store). Off, it records an
   * empty list, so turning the setting off also forgets what the next launch would have reopened.
   */
  const agentSessions = new AgentSessionStore();
  const previousAgents = await agentSessions.load();
  const recordAgents = (sessions: readonly TerminalSession[], groups: readonly TerminalGroup[]): void => {
    agentSessions.track(settingsStore.get().restoreAgentSessions ? agentRecordsFrom(sessions, groups) : []);
  };

  const terminalManager = new TerminalManager({
    /*
     * Output goes to the dashboard alone, never broadcast: `TerminalPane.write` creates a view for
     * whatever id it is handed, so the settings window would otherwise be fed every byte of a
     * `ng serve` it has no terminal for.
     */
    onOutput: (terminalId, data) => dashboardWindow.send(IpcChannel.PtyOutput, { terminalId, data }),
    // Reads `projectMonitor` through the closure rather than capturing it, so output keeps reaching
    // the current monitor after the project list is rebuilt.
    onParsed: (projectId, parsed) => projectMonitor.applyParsed(projectId, parsed),
    onProjectStartExit: (projectId, exitCode, stopped) =>
      projectMonitor.markExited(projectId, exitCode, stopped),
    onSessionsChanged: (sessions: TerminalSession[]) => {
      dashboardWindow.send(IpcChannel.TerminalsChanged, sessions);
      recordAgents(sessions, terminalManager.layout().groups);
    },
    onLayoutChanged: (layout: TerminalLayout) => {
      dashboardWindow.send(IpcChannel.TerminalLayoutChanged, layout);
      recordAgents(terminalManager.sessions(), layout.groups);
    },
  },
  // The stored grid, so the very first layout the dashboard is handed already has the right shape.
  settingsStore.get().terminalColumns);
  terminals = terminalManager;

  /** Card answers waiting to be typed, per tab, in the order they were given. */
  let heldAnswers: ReadonlyMap<TerminalId, readonly string[]> = new Map();
  /**
   * Types a card answered in the Decisions tab into the agent tab that left it, and submits it.
   *
   * The card file already holds the answer; this makes it arrive as the owner's own words. No tab
   * on that exact conversation means nothing more is done. Held while that tab's hook reports a
   * permission prompt, and typed by the agent-state pass that sees it gone. A pass is run at once,
   * so the answer is checked against the state file as it is now, not as it was three seconds ago.
   */
  function typeCardAnswer(card: DecisionCard): void {
    const keys = answerKeystrokes(card);
    const terminalId = answeringTab(terminalManager.sessions(), card.source.session);
    if (keys === null || terminalId === null) {
      return;
    }
    heldAnswers = new Map([...heldAnswers, [terminalId, [...(heldAnswers.get(terminalId) ?? []), keys]]]);
    void agentStateWatcher.tick();
  }
  function typeHeldAnswers(): void {
    if (heldAnswers.size === 0) {
      return;
    }
    const released = releaseAnswers(heldAnswers, terminalManager.sessions());
    heldAnswers = released.keep;
    for (const { terminalId, keys } of released.type) {
      terminalManager.write(terminalId, keys);
    }
  }

  /**
   * Where a rule's tab opens.
   *
   * The named project, or the first configured one. A rule can watch something with no project at
   * all (a scheduled report, an issue that names no repository), and a spawn needs a folder, so
   * "the first configured project" is the fallback rather than a refusal. Stated here because it is
   * a guess, and the only one this feature makes.
   */
  /**
   * A tab id from a rule's own text.
   *
   * Two rules must not share a tab, and the same rule firing twice must land in the one already
   * open, which is what `runProjectCommand` does for a repeated action id. Derived from the text
   * rather than from the rule's id because the text is what the tab is running: edit a rule and it
   * gets a new tab, which is the honest outcome.
   *
   * Reduced to letters, digits and dashes: this ends up inside an action id that `isUnreachable`
   * matches on, and a slash or a quote in there is a key nothing can look up again.
   */
  const automationTabKey = (text: string): string =>
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40);

  /** A rule tab wears its rule name, prefixed, so the strip separates what a rule started
      from what you opened. The middle dot is the separator every other title here uses. */
  const automationTabTitle = (name: string): string => `Rule · ${name}`;

  const automationProject = (projectId: string | null): Project | undefined => {
    const all = resolveProjects(settingsStore.get().projects);
    return all.find((project) => project.id === projectId) ?? all[0];
  };

  startAutomationAgent = async (prompt, projectId, title) => {
    const project = automationProject(projectId);
    const settings = settingsStore.get();
    const profile = resolveDefaultProfile(
      mergeProfiles(detectProfiles(), settings.shellProfiles),
      settings.defaultShellProfileId,
    );
    if (project === undefined || profile === undefined) {
      return false;
    }
    const cwd = resolveWorkspaceRoot(settings.workspaceRoot, project.path);
    let conversation: PreparedConversation | null;
    try {
      conversation = await prepareConversation(settings.agentProfile, false, cwd, settings.agentWorkModel, title);
    } catch (error) {
      console.warn(`Could not prepare the agent session: ${String(error)}`);
      return false;
    }
    const args = launchArgs(conversation?.args, settings.agentProfile, automationTabTitle(title));
    const command = `${buildInteractiveCommand(settings.agentProfile, settings.agentWorkModel, args)} "${quotePrompt(prompt)}"`;
    const resolved = resolveShellCommand(profile, command);
    const id = terminalManager.runProjectCommand({
      project,
      // Keyed on the rule's own prompt so two rules never share a tab, and reserved so a settings
      // save cannot close a running one: `isUnreachable` exempts this prefix.
      actionId: `${RESERVED_ACTION_PREFIX}auto:${automationTabKey(prompt)}`,
      /*
       * The rule's name for a schedule, the target's label for an event (`tabTitleOf`).
       *
       * A tab called `web-app · rule` is indistinguishable from the next one, which on a board of
       * cards is the exact problem notes were added to solve, and an event rule opens one tab per
       * target. Neither the name nor the label can be empty, so this never is.
       */
      title: automationTabTitle(title),
      file: resolved.file,
      args: resolved.args,
      size: terminalSize,
      profileId: profile.id,
      cwd,
      env: slashCommandEnvironment(command, process.env),
      agent: {
        label: settings.agentProfile.label,
        model: settings.agentWorkModel,
        instructionFile: settings.agentProfile.instructionFile,
        startedAt: new Date().toISOString(),
        ...(conversation === null ? { unresumable: true } : { conversation: conversation.conversation }),
      },
      note: prompt,
    });
    return id !== null;
  };

  startAutomationShell = (command, projectId, title) => {
    const project = automationProject(projectId);
    const settings = settingsStore.get();
    const profile = resolveDefaultProfile(
      mergeProfiles(detectProfiles(), settings.shellProfiles),
      settings.defaultShellProfileId,
    );
    if (project === undefined || profile === undefined) {
      return false;
    }
    const resolved = resolveShellCommand(profile, command);
    return (
      terminalManager.runProjectCommand({
        project,
        actionId: `${RESERVED_ACTION_PREFIX}auto:${automationTabKey(command)}`,
        title: automationTabTitle(title),
        file: resolved.file,
        args: resolved.args,
        size: terminalSize,
        profileId: profile.id,
        note: command,
      }) !== null
    );
  };

  spawnFeedbackTab = (input) => {
    const profile = resolveDefaultProfile(
      mergeProfiles(detectProfiles(), settingsStore.get().shellProfiles),
      settingsStore.get().defaultShellProfileId,
    );
    if (profile === undefined) {
      return null;
    }
    const resolved = resolveShellCommand(profile, input.command);
    return terminalManager.runProjectCommand({
      project: input.project,
      actionId: input.actionId,
      title: input.title,
      file: resolved.file,
      args: resolved.args,
      size: terminalSize,
      profileId: profile.id,
      cwd: input.cwd,
      env: slashCommandEnvironment(input.command, process.env),
      // A feedback pass is a coding agent like the ticket handoff, and the Agents tab lists it for
      // the same reason: it is a session that reads instructions and writes code.
      agent: {
        label: settingsStore.get().agentProfile.label,
        model: settingsStore.get().agentWorkModel,
        instructionFile: settingsStore.get().agentProfile.instructionFile,
        startedAt: new Date().toISOString(),
      },
      onExit: () => input.onExit(),
    });
  };

  /**
   * Rebuilds everything derived from the project list after a settings change.
   *
   * The monitor keys its state by project, so it is replaced rather than mutated: keeping the old one
   * would leave rows for deleted projects and none for new ones. `reconcile` then drops the terminals
   * the new configuration has left unreachable, so no process keeps running without a button able to
   * stop it.
   *
   * **Unless the set of projects has not changed**, which is what reordering the table does, and what
   * renaming one does too. Then the monitors adopt the new order and keep everything they hold: the
   * server states, the git and checks reads, the pull requests and the resolved remotes. Rebuilding
   * there was not merely wasteful, it was wrong. `servers` is only ever filled by pty output, so a
   * running dev server with nothing new to say would have read `stopped` until restarted, and the Pull
   * requests tab would have gone empty for up to `pullsPollSeconds`.
   */
  const reloadProjects = async (): Promise<void> => {
    const next = resolveProjects(settingsStore.get().projects);
    terminalManager.reconcile(next);
    terminalManager.relabel(projects, next);

    if (sameProjectSet(projects, next)) {
      projects = next;
      projectMonitor.reorder(next);
      pullMonitor.reorder(next);
      broadcast(IpcChannel.SettingsChanged, settingsStore.get());
      return;
    }

    projectMonitor.stop();
    pullMonitor.stop();
    projects = next;
    projectMonitor = buildMonitor();
    monitor = projectMonitor;
    projectMonitor.start();
    // Rebuilt for the same reason as the project monitor: it keys its state, and its resolved remotes,
    // by project.
    pullMonitor = buildPullMonitor();
    pullMonitor.start();
    dashboardWindow.send(IpcChannel.RowsChanged, projectMonitor.rows());
    // Broadcast: the change usually comes from the settings window, and the dashboard reloads from
    // this event.
    broadcast(IpcChannel.SettingsChanged, settingsStore.get());
  };

  // Recomputed on each read so a settings edit takes effect without a restart.
  const profiles = (): ShellProfile[] =>
    mergeProfiles(detectProfiles(), settingsStore.get().shellProfiles);

  /** Filled by the restore below, before the window asks for its bootstrap. */
  let agentsNotReopened: readonly AgentNotReopened[] = [];

  registerIpcHandlers({
    projects: () => projects,
    agentsNotReopened: () => agentsNotReopened,
    // The dashboard only, like `GitPolled`: the settings window has no Git tab to put a notice in.
    notifyGit: (notice) => dashboardWindow.send(IpcChannel.GitNotice, notice),
    monitor: () => projectMonitor,
    pulls: () => pullMonitor,
    jira: () => jiraMonitor,
    todayDigest: () => todayDigest,
    tipee: () => tipeeMonitor,
    saveTipeePassword: async (password) => {
      const result = await tipeeSecrets.write(password);
      if (result.ok) {
        void tipeeMonitor.refreshNow();
      }
      return result;
    },
    hasTipeePassword: async () => (await tipeeSecrets.read()).length > 0,
    vault: () => vaultStore,
    vaultFiles: () => vaultFiles,
    vaultState,
    pushVault,
    decisions: () => decisionService,
    ticketTags: () => ticketTagWatcher,
    extensions: () => extensionsService,
    explorer: () => explorerService,
    editors: () => editorWindows,
    panelEditor: () => panelEditor,
    localTickets: () => localTickets,
    update: () => update,
    automations: automationState,
    clearAutomationLog: () => {
      /*
       * In memory only, so there is nothing to write.
       *
       * The log is what this process has seen since it started and is deliberately not persisted:
       * it answers "did my rule fire just now", and a list surviving a restart would answer that
       * with last week. The ledger, which IS persisted, is untouched here.
       */
      automationRecent = [];
      automationRefusals = [];
      return pushAutomations();
    },
    saveAutomationRules: async (rules) => {
      /*
       * A rule the reader has just edited is UNARMED again.
       *
       * Changing what a rule watches changes what is true for it, so keeping the old ledger would
       * make it silent about everything already matching its new trigger, for ever. Re-arming means
       * one quiet adoption pass and then normal behaviour, which is the same courtesy a new rule
       * gets.
       */
      const previous = new Map(automationStore.all().rules.map((rule) => [rule.id, rule]));
      const ledger = { ...automationStore.all().ledger };
      const next = rules.map((rule) => {
        const before = previous.get(rule.id);
        const changed = before === undefined || before.trigger !== rule.trigger;
        if (changed) {
          delete ledger[rule.id];
          return { ...rule, armed: false };
        }
        return { ...rule, armed: before.armed };
      });
      await automationStore.save({ ...automationStore.all(), rules: next, ledger });
      return pushAutomations();
    },
    forgetAutomation: async (ruleId, targetId) => {
      const data = automationStore.all();
      await automationStore.save({
        ...data,
        ledger:
          targetId === null
            ? forgetRule(data.ledger, ruleId)
            : forgetTarget(data.ledger, ruleId, targetId),
      });
      return pushAutomations();
    },
    pullReview: () => pullReviewService,
    autoRuns: () => autoRuns,
    /**
     * The manual entry point, going through the watcher's own gate.
     *
     * It resolves the pull request from the record rather than from the poll, so it still works on a
     * repository whose poll has not come round yet, and it clears a spent phase: a pass that died with
     * its tab would otherwise burn the pull request for good, and the first failure would be
     * indistinguishable from a feature that does not work. The phase is what stops the loop, so only a
     * gesture may clear it, never a rule.
     */
    runFeedbackPass: async (ticketKey) => {
      const record = autoRuns.get(ticketKey);
      if (record === undefined || record.prNumber === null) {
        return { terminalId: null, result: { ok: false, message: 'No pull request known for that ticket' } };
      }
      const project = projects.find((entry) => entry.id === record.projectId);
      if (project === undefined) {
        return { terminalId: null, result: { ok: false, message: 'That run\'s repository is no longer configured' } };
      }
      const settings = settingsStore.get();
      const command = buildFeedbackCommand(
        record.prNumber,
        basename(project.path),
        settings.agentWorkModel,
        settings.agentProfile,
        settings.handoffFeedback,
      );
      if (command.length === 0) {
        return { terminalId: null, result: { ok: false, message: 'That pull request number is not one' } };
      }
      autoRuns.set({ ...record, feedbackPhase: 'passing', feedbackStartedAt: new Date().toISOString() });
      await autoRuns.write();
      const terminalId = spawnFeedbackTab({
        project,
        actionId: feedbackActionId(record.slug, record.prNumber),
        title: `${project.label} · PR #${record.prNumber} feedback`,
        command,
        cwd: resolveWorkspaceRoot(settings.workspaceRoot, project.path),
        onExit: () => {
          const latest = autoRuns.get(ticketKey);
          if (latest !== undefined && latest.feedbackPhase === 'passing') {
            autoRuns.set({
              ...latest,
              feedbackPhase: 'done',
              feedbackFinishedAt: new Date().toISOString(),
              notice: 'Feedback pass finished',
            });
            void autoRuns.write();
          }
        },
      });
      dashboardWindow.send(IpcChannel.AutoRunsChanged, autoRuns.all());
      return {
        terminalId,
        result:
          terminalId === null
            ? { ok: false, message: 'Could not open the tab' }
            : { ok: true, message: `Treating the feedback on #${record.prNumber}` },
      };
    },
    jiraConfig,
    saveJiraToken: async (token) => {
      const result = await secrets.write(token);
      if (result.ok) {
        hasJiraToken = token.trim().length > 0;
        // Applied at once rather than at the next tick of a five-minute loop: the user just pressed save
        // and expects the tab to fill in.
        void jiraMonitor.refreshNow();
      }
      return result;
    },
    /**
     * Credentials for one Jira write, or null when the connection is incomplete.
     *
     * Read at each call rather than held: the token can be replaced from the settings window at any
     * moment, and a stale copy would keep failing with a message about the wrong thing.
     */
    jiraCredentials: async () => {
      const { siteUrl, email } = settingsStore.get().jira;
      const token = await secrets.read();
      return siteUrl.length > 0 && email.length > 0 && token.length > 0
        ? { siteUrl, email, token }
        : null;
    },
    afterJiraWrite: () => {
      // Re-read at once: the row the user just changed has to show its new state without waiting for the
      // five-minute loop.
      void jiraMonitor.refreshNow();
    },
    // The values on screen, not the saved ones: Test is pressed before Save, to know whether to save.
    // An empty token means the stored one, the rule the token field follows everywhere.
    testJira: async (draft) => {
      const saved = settingsStore.get().jira;
      const siteUrl = (draft?.siteUrl ?? saved.siteUrl).trim();
      const email = (draft?.email ?? saved.email).trim();
      const projectKeys = draft?.projectKeys ?? saved.projectKeys;
      const token = draft !== null && draft.token.length > 0 ? draft.token : await secrets.read();
      if (siteUrl.length === 0 || email.length === 0 || token.length === 0) {
        return { ok: false, message: 'Site, email and token are all required' };
      }
      // One real query rather than a ping: only an actual search proves the credentials and the project
      // keys together, which is what fails in practice.
      const { issues, error } = await searchIssues(
        { siteUrl, email, token },
        buildJql(projectKeys).mine,
        email,
      );
      return error === null
        ? { ok: true, message: `Connection succeeded, ${issues.length} issue(s) assigned to you` }
        : { ok: false, message: error };
    },
    writeCommitMessage: (projectId, message) =>
      writeCommitMessage(AppPaths.commitMessages(), projectId, message),
    terminals: terminalManager,
    settings: settingsStore,
    theme: themeController,
    profiles,
    terminalSize: () => terminalSize,
    reloadProjects,
    pickFolder: async (title, parent) => {
      const window = parent ?? dashboardWindow.browserWindow;
      const options: Electron.OpenDialogOptions = { title, properties: ['openDirectory'] };
      // The overload without a parent window is a different signature, so the two calls cannot be
      // collapsed into one with an optional argument.
      const result =
        window === null
          ? await dialog.showOpenDialog(options)
          : await dialog.showOpenDialog(window, options);
      return result.canceled ? null : (result.filePaths[0] ?? null);
    },
    openSettings: (projectId) => settingsWindow.open(projectId),
    settingsScope: () => settingsWindow.currentScope,
    setSettingsDirty: (dirty) => settingsWindow.setDirty(dirty),
    broadcastSettings: (next: AppSettings) => broadcast(IpcChannel.SettingsChanged, next),
  });

  // The renderer reports its geometry through the same resize channel the pty uses, so a process
  // spawned later starts at the size the pane actually has.
  ipcMain.on(IpcChannel.PtyResize, (_event, _terminalId: unknown, size: unknown) => {
    if (typeof size === 'object' && size !== null) {
      const record = size as Record<string, unknown>;
      terminalSize = {
        cols: typeof record.cols === 'number' ? record.cols : terminalSize.cols,
        rows: typeof record.rows === 'number' ? record.rows : terminalSize.rows,
      };
    }
  });

  /*
   * The agents of the previous run come back before the window exists, so the dashboard receives them
   * in its bootstrap like any session and opens no default shell over them.
   */
  if (settingsStore.get().restoreAgentSessions && previousAgents.length > 0) {
    const settings = settingsStore.get();
    const shells = mergeProfiles(detectProfiles(), settings.shellProfiles);
    const { reopened, notReopened } = restoreAgentSessions({
      records: previousAgents,
      terminals: terminalManager,
      profile: settings.agentProfile,
      shells,
      defaultShell: resolveDefaultProfile(shells, settings.defaultShellProfileId),
      projects: resolveProjects(settings.projects),
      size: terminalSize,
      resumePrompt: (conversationId) => {
        const waiting = decisionService
          .state()
          .cards.filter((card) => awaitsAnswer(card) && card.source.session === conversationId);
        if (waiting.length === 0) {
          return null;
        }
        // Worded for any agent and any workspace: the app does not know how the card was written,
        // only that this conversation wrote it, and the conversation itself remembers the rest.
        const ids = waiting.map((card) => card.id).join(', ');
        return `The dashboard restarted while you were waiting for an answer on decision card ${ids}. Start waiting for it again in the background, the way you did before, then carry on once it is answered.`;
      },
    });
    agentsNotReopened = notReopened;
    console.log(`Reopened ${String(reopened)} of ${String(previousAgents.length)} agent session(s)`);
  }
  // Once, so a record dropped above (a folder gone, a conversation never started) leaves the file
  // even when nothing was reopened and no session push follows.
  recordAgents(terminalManager.sessions(), terminalManager.layout().groups);

  /*
   * Each agent tab follows the conversation its process is really writing, which stops being the id
   * the app handed in as soon as somebody types `/resume` or `/clear` in it. A change comes back as a
   * session push, so the record of the next launch follows it too.
   */
  const conversationTracker = new ConversationTracker({
    sessions: () => terminalManager.sessions(),
    setConversation: (terminalId, conversationId) => terminalManager.setConversation(terminalId, conversationId),
  });
  conversationTracker.start();

  /*
   * Which agent tabs wait for their owner, from the files their Claude Code hook writes. Created
   * here so a hook never has to; the reader treats a missing folder as no information anyway.
   */
  await ensureDirectory(AppPaths.agentState()).catch(() => undefined);
  const agentStateWatcher = new AgentStateWatcher(AppPaths.agentState(), {
    sessions: () => terminalManager.sessions(),
    setWaiting: (waiting) => {
      terminalManager.setWaiting(waiting);
      typeHeldAnswers();
    },
  });
  agentStateWatcher.start();

  // The agents' verdict on each ticket. Created here so an agent never has to.
  await ensureDirectory(AppPaths.ticketTags()).catch(() => undefined);
  const ticketTagWatcher = new TicketTagWatcher(AppPaths.ticketTags(), (state) => {
    dashboardWindow.send(IpcChannel.TicketTagsChanged, state);
  });
  ticketTagWatcher.start();

  const window = await dashboardWindow.create({
    preloadPath: preloadPath(),
    backgroundColor: themeController.backgroundColor(),
  });
  await loadRendererPage(window, 'index.html');

  projectMonitor.start();
  pullMonitor.start();
  hasJiraToken = (await secrets.read()).length > 0;
  jiraMonitor.start();
  tipeeMonitor.start();

  window.on('close', (event) => {
    // Dev servers and editors matter here. A shell tab dying with the app is expected; a build being
    // killed silently is not, and neither is a file closed with its changes unsaved.
    const warning = quitWarning(
      terminalManager.runningProjectStarts().length,
      editorWindows.modifiedCount() + panelEditor.modifiedCount(),
    );
    if (warning === null || quitConfirmed) {
      return;
    }
    event.preventDefault();
    void confirmQuit(window, warning).then((confirmed) => {
      if (confirmed) {
        quitConfirmed = true;
        window.close();
      }
    });
  });

  app.on('second-instance', () => {
    const existing = dashboardWindow.browserWindow;
    if (existing !== null) {
      existing.show();
      existing.focus();
    }
  });

  /*
   * Quit: stop the monitors and every terminal.
   *
   * A pending Codex preparation must first close its temporary local server. Otherwise quitting
   * during startup could leave that child running after the dashboard has gone away.
   */
  app.on('before-quit', (event) => {
    // First: the kills below push session lists in which no agent is live any more, and recording
    // those would empty the very list the next launch reopens.
    agentSessions.freeze();
    const preparing = stopCodexPreparations();
    if (preparing !== null) {
      event.preventDefault();
      void preparing.then(() => app.quit());
    }
    conversationTracker.stop();
    agentStateWatcher.stop();
    ticketTagWatcher.stop();
    projectMonitor.stop();
    pullMonitor.stop();
    jiraMonitor.stop();
    tipeeMonitor.stop();
    terminalManager.stopAll();
    editorWindows.closeAll();
    panelEditor.stop();
  });

  // Closing the dashboard ends the session, so the settings window must not keep the app alive.
  window.on('closed', () => {
    const settings = settingsWindow.browserWindow;
    if (settings !== null && !settings.isDestroyed()) {
      settings.destroy();
    }
    // Nor the editors: the quit confirmation already counted them.
    editorWindows.closeAll();
  });

  app.on('window-all-closed', () => app.quit());
}

/** Asks before killing dev servers the dashboard owns or closing editors. */
async function confirmQuit(
  window: BrowserWindow,
  warning: { message: string; detail: string },
): Promise<boolean> {
  const { response } = await dialog.showMessageBox(window, {
    type: 'warning',
    buttons: ['Quit and stop', 'Cancel'],
    defaultId: 1,
    cancelId: 1,
    title: 'Quit the dashboard',
    message: warning.message,
    detail: warning.detail,
  });
  return response === 0;
}

export { dashboard, terminals, monitor };
