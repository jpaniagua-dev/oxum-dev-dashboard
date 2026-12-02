import type {
  AgentNotReopened,
  TicketsLayout,
  UpdateNotice,
  AppSettings,
  GitCommitDetail,
  GitDiff,
  GitDiffTarget,
  GitMergeMode,
  GitRef,
  GitRemoteTags,
  GitRepoState,
  GitNotice,
  GitSyncOp,
  IssueStage,
  JiraIssue,
  TerminalId,
  TerminalSession,
  JiraState,
  TriageHandoff,
  AutoRunRecord,
  JiraViewId,
  Project,
  ProjectId,
  ProjectRow,
  PullRequest,
  PullReview,
  PullReviewState,
  PullReviewTarget,
  PullScope,
  RepoPulls,
  RepoWorktrees,
  ShellProfile,
  StripTab,
  TagColor,
  ThemeMode,
  ThemeState,
  WorktreeCommand,
} from '@shared/contracts.js';
import { PANE_COLUMNS_AUTO } from '@shared/contracts.js';
import { branchNameFor } from '@shared/branch-name.js';
import { jobRuns } from '@shared/job-run.js';
import { isReviewCurrent } from '@shared/pull-review.js';
import type { AutomationState } from '@shared/contracts.js';
import type { VaultFileCard, VaultSecretInput, VaultState } from '@shared/vault.js';
import { renderAutomationPanel, skillNames } from './ui/automation-panel.js';
import {
  bindVaultHost,
  hideCurrentReveal,
  hideReveal,
  isRevealing,
  renderVaultPanel,
} from './ui/vault-panel.js';
import { moveProject } from '@shared/project-order.js';
import { type Flight, idleFlight, singleFlight } from '@shared/single-flight.js';
import {
  addTag,
  matchesTagFilter,
  pruneTagFilter,
  removeTag,
  tagVocabulary,
  withTagColor,
} from '@shared/project-tags.js';
import { showContextMenu, type MenuItem } from './ui/context-menu.js';
import { PANE_COLUMN_CHOICES } from './ui/terminal-pane.js';
import { TerminalBoard } from './ui/terminal-board.js';
import { isRuleSession } from '@shared/rule-sessions.js';
import { ExtensionsPanel } from './ui/extensions-panel.js';
import { ExplorerPanel } from './ui/explorer-panel.js';
import { clearChildren, createElement, hitsInteractive, requireElement } from './ui/dom.js';
import { canRerunSession } from '@shared/session-actions.js';
import {
  buildChangeMenuItems,
  buildCommitMenuItems,
  buildRefMenuItems,
  buildRepoMenuItems,
  buildStashMenuItems,
  renderGitPanel,
  type GitCreating,
  type GitPanelActions,
  type GitPanelState,
  type GitSectionKey,
  type GitSelection,
} from './ui/git-panel.js';
import { GRAPH_ROW_HEIGHT, graphEntries } from './ui/git-graph-view.js';
import { attachGitSplitter } from './ui/git-split.js';
import { mergeOptionsFor } from './ui/presenters.js';
import { scrollToReveal } from './ui/virtual-window.js';
import { renderJiraBoard, transitionTo, withLocalTickets } from './ui/jira-board.js';
import { takeChargeItem, ticketCopies, workOnTicketItem } from './ui/ticket-menu.js';
import {
  LOCAL_STAGES,
  localAsIssue,
  localStatus,
  type LocalTicketDraft,
  type LocalTicketsState,
} from '@shared/local-tickets.js';
import { attachPaneResizer } from './ui/pane-resizer.js';
import { renderProjectTable } from './ui/project-table.js';
import { findRun, renderPullList } from './ui/pull-list.js';
import { renderReviewOverview } from './ui/review-overview.js';
import { renderWorktreeList } from './ui/worktree-list.js';
import type { TagPalette } from './ui/tags.js';
import { buildTagFilter } from './ui/tags.js';
import { DecisionsPanel } from './ui/decisions-panel.js';
import { awaitsAnswer, countAwaiting, titleWithCount, type DecisionsState } from '@shared/decisions.js';
import type { TicketTagsState } from '@shared/ticket-tags.js';
import { waitingRows } from '@shared/agent-state.js';
import { loadRestoredStrip, StripTabs } from './ui/strip-tabs.js';
import { TerminalPane } from './ui/terminal-pane.js';
import { applyUiFontSize } from './ui/ui-font.js';
import { appShortcut } from './ui/app-shortcuts.js';
import { attachBoardPreviewResizer } from './ui/board-preview-resizer.js';
import { renderTodayPanel } from './ui/today-panel.js';
import { wantsDigest, type TodayDigestState } from '@shared/today.js';
import type { TipeeState } from '@shared/tipee.js';

/**
 * Application shell.
 *
 * State lives in one place and the views are rebuilt from it, rather than each widget tracking its
 * own copy. With a handful of rows that is both simpler and impossible to desynchronise.
 */
class App {
  private projects: readonly Project[] = [];
  private rows: readonly ProjectRow[] = [];
  private board: TerminalBoard | null = null;
  /** The sessions as last reported, held because the board draws from them and the pane owns them. */
  private sessions: readonly TerminalSession[] = [];
  /**
   * Tabs rules opened since launch, waiting for the board to file their cards in the Rules frame.
   * Held here because frames exist on the canvas only, and the board is drawn in Cards alone.
   */
  private readonly pendingRuleCards = new Set<TerminalId>();
  /**
   * When each session was last heard from.
   *
   * Kept here and nowhere else because this is where every chunk already passes on its way to the
   * pane. The main process could carry it on `TerminalSession` instead, and that would be worse: the
   * session list is pushed when the **set** changes, so the field would be stale between two opens.
   */
  private readonly lastOutputAt = new Map<TerminalId, number>();
  /**
   * Whether the surface is showing cards instead of terminals.
   *
   * Not persisted, and it starts **true**: the window opens on the board. Which of the two surfaces
   * you last looked at is not a preference worth keeping across restarts, but which one a launch
   * lands on is, and the board is the one that shows every session at once.
   */
  private boardMode = false;
  /** The Extensions tab, which keeps its own selection and forms. */
  private extensions: ExtensionsPanel | null = null;
  /** The Explorer tab, which keeps its own folder per project and its own search. */
  private explorer: ExplorerPanel | null = null;
  /** Session shown in the board's right terminal sidebar, or null before a card is selected. */
  private boardPreviewId: TerminalId | null = null;
  /** Sessions already in the stop/wait/start cycle, so a double click cannot launch two restarts. */
  private readonly rerunning = new Set<TerminalId>();
  /** The separator keeps its session-local width when cards are switched or the preview is hidden. */
  private boardPreviewResizer: { refresh: () => void } | null = null;
  /** Ticks while the board is up, so a card goes quiet on its own rather than at the next poll. */
  private boardTimer: number | null = null;
  private profiles: readonly ShellProfile[] = [];
  private settings: AppSettings | null = null;
  private theme: ThemeState = { mode: 'system', resolved: 'light' };
  private terminal: TerminalPane | null = null;
  /** Terminals whose buffered output has already been replayed, so it is not duplicated. */
  private readonly replayed = new Set<string>();
  /**
   * True while an inline rename is open in the table.
   *
   * The table is rebuilt on every git poll, which is every ten seconds. Without this guard a refresh
   * landing mid-typing would replace the input and throw the half-typed name away.
   */
  private editingRow = false;
  /**
   * True while a row is being dragged to another position.
   *
   * Same guard as `editingRow`, one degree more necessary: a rebuild during a rename loses what was
   * typed, a rebuild during a drag **cancels the drag**, Chromium ending the gesture with the element
   * that was carrying it.
   */
  private draggingRow = false;
  private pulls: readonly RepoPulls[] = [];
  /** Repository selected in the pull request tab, so a refresh does not jump back to the first. */
  private selectedRepo: ProjectId | null = null;
  /**
   * The pull request whose review the column shows, null while the column is put away. Opened from
   * the row's menu, session-local, and reset when the repository changes: a review read on one
   * repository says nothing about the next.
   */
  private readingPull: number | null = null;
  private pullReview: PullReviewState = {
    reviews: {},
    runs: {},
    running: false,
    progress: null,
    error: null,
    writesBlocked: null,
  };
  /**
   * The body each stored review would post, keyed like the reviews themselves.
   *
   * Built in the main process, where the scrubbing lives, and cached here so the column can show it
   * without a round trip per repaint. Empty until a review is selected: it is a few kilobytes per
   * pull request and almost none of them are ever looked at.
   */
  private reviewBodies: Record<string, string> = {};
  /** Which pull requests the tab lists. Mirrors `settings.pullScope`, so it survives a restart. */
  private pullScope: PullScope = 'mine';
  private jira: JiraState | null = null;
  /**
   * Worktrees of every project, or null until the tab has been read once.
   *
   * Null and not an empty array: "not read yet" and "there are none" are two different sentences, and
   * an empty list shown before the first read would announce the second while meaning the first. There
   * is no selection to keep beside it, the tab listing every project at once.
   */
  private worktrees: readonly RepoWorktrees[] | null = null;
  /**
   * Raised while the Worktrees tab has a field open, and the reason that tab now needs a guard at all.
   *
   * It held none until the life-cycle gestures landed, and its own comment said so. Naming a new
   * worktree and renaming one are both a typed value, and this tab re-reads on the same ten-second git
   * poll the project table does, so without the guard a refresh mid-typing would rebuild the bar or the
   * row under the cursor. Same mechanism as `editingRow` and `gitEditing`.
   */
  private worktreesEditing = false;
  /** Single-flight state for the worktree read. See {@link singleFlight}. */
  private readonly worktreesFlight: Flight = idleFlight();
  private automations: AutomationState | null = null;
  /** The skills a rule can run, or null until the first read of the Rules tab. */
  private automationSkills: readonly string[] | null = null;
  private vault: VaultState | null = null;
  /** What the feedback watcher recorded about each unattended run. Empty until the first read. */
  private autoRuns: AutoRunRecord[] = [];
  private decisions: DecisionsState | null = null;
  private ticketTags: TicketTagsState = { tags: {} };
  private decisionsPanel: DecisionsPanel | null = null;
  /** Repaints the Decisions tab every minute while it lists waiting agents and is looked at. */
  private decisionsClock: ReturnType<typeof setInterval> | null = null;
  private todayDigest: TodayDigestState = { digest: null, running: false, startedAt: null, error: null };
  private tipee: TipeeState = { configured: false, status: null, checkedAt: null, error: null };
  /** Repaints the Today tab every second while a digest run is under way, for its clock. */
  private todayClock: ReturnType<typeof setInterval> | null = null;
  private selectedJiraView: JiraViewId = 'mine';
  /*
   * Jira filter and sort.
   *
   * Deliberately **not** persisted, unlike the pull request scope. A hidden filter that comes back at
   * the next launch is how a list silently stops showing half the sprint, and the reason would be a
   * dropdown nobody remembers setting. The scope of a pull request tab is a preference; a filter is a
   * question you asked once.
   */
  private jiraAssignee = '';
  /** The local tickets, read from their folder when the Tickets tab is shown and after each write. */
  private localTickets: LocalTicketsState | null = null;
  private ticketsLayout: TicketsLayout = 'list';
  /** The new ticket being written, kept here so a repaint rebuilds the form with what was typed. */
  private ticketDraft: LocalTicketDraft | null = null;
  private ticketDraftError = '';
  /**
   * Project the last branch was created in, offered first the next time.
   *
   * Session-local for the same reason: it is a shortcut, not a setting, and a stale one would put the
   * wrong repository at the top of a menu whose whole point is picking the right one.
   */
  private lastBranchProject: ProjectId | null = null;
  /*
   * Git tab state.
   *
   * All of it lives here rather than inside the panel because the panel is rebuilt whole on every
   * refresh: a draft message or a selected file kept in the DOM would be thrown away every ten
   * seconds. `gitEditing` is the same guard as `editingRow` and for the same reason.
   */
  private gitProject: ProjectId | null = null;
  private gitRepo: GitRepoState | null = null;
  /**
   * What the detail panel describes: the working tree, a commit or a stash.
   *
   * `null` until the first read of a repository lands, when it defaults to the working tree if there
   * is anything in it and to HEAD otherwise (see `defaultGitSelection`).
   */
  private gitSelection: GitSelection | null = null;
  /** Message and files of the selected commit or stash, read when it is selected. */
  private gitDetail: GitCommitDetail | null = null;
  /** The diff shown in the graph's place, or null for the graph. */
  private gitTarget: GitDiffTarget | null = null;
  private gitDiff: GitDiff | null = null;
  /** Where the graph is scrolled, so a rebuild on the poll does not throw the reader back to the top. */
  private gitScrollTop = 0;
  /** The folded sections of the refs panel. Session-local: a view preference, not a setting. */
  private readonly gitCollapsed = new Set<GitSectionKey>(['tags']);
  /** The inline creation form open in the refs panel. */
  private gitCreating: GitCreating = null;
  /** The commit the tag form tags, and its drafts. */
  private gitTagTarget: string | null = null;
  private gitTagDraft = '';
  private gitTagMessage = '';
  /**
   * What each repository's remote answered about its tags, by project.
   *
   * Kept per project and for the session: it is a network read, made on Fetch, Pull and after a tag
   * push, so switching back to a repository must not forget the answer and fall back to "unknown".
   */
  private readonly gitRemoteTags = new Map<ProjectId, GitRemoteTags>();
  /**
   * Raised while a ref is being dragged towards the current branch.
   *
   * Same rule as the Jira board and the project table: nothing is rebuilt during a drag, because
   * removing the element under the pointer cancels the drag the browser is tracking, and the drop
   * would land on nothing.
   */
  private gitDragging = false;
  private gitMessage = '';
  /** Whether the next commit amends HEAD. Reset with the drafts on every repository change. */
  private gitAmend = false;
  private gitBranchDraft = '';
  private gitStashDraft = '';
  private gitStashUntracked = false;
  private gitBusy = false;
  /**
   * True while `Generate` is waiting on Claude Code.
   *
   * Separate from `gitBusy`, which means "a write is touching the repository". A generation touches
   * nothing: it only has to stop a second run from starting, and folding it into `gitBusy` would grey
   * out the textarea the answer is about to land in.
   */
  private gitGenerating = false;
  private gitEditing = false;
  /**
   * The last fetch / pull / push result, shown beside the branch until it is dismissed or times out.
   *
   * Held here rather than in the panel because it outlives a repaint and because it can arrive from
   * the main process: the push half of `Commit and push` lands minutes after the click that started
   * it, when the commit's terminal has exited.
   */
  private gitNotice: GitNotice | null = null;
  private gitNoticeTimer: number | null = null;
  /** Single-flight state for the Git tab's read. See {@link singleFlight}. */
  private readonly gitFlight: Flight = idleFlight();
  private strip: StripTabs | null = null;
  /** Whether the top strip is folded down to its tab row. Mirrors `settings.stripCollapsed`. */
  private stripCollapsed = false;
  private resizer: { setHeight: (height: number) => void } | null = null;
  /** The Git tab's list/diff separator. Held so a settings change can reapply the stored width. */
  private gitSplitter: { setWidth: (width: number) => void } | null = null;

  async start(): Promise<void> {
    const bootstrap = await window.api.bootstrap();
    this.projects = bootstrap.projects;
    this.settings = bootstrap.settings;
    this.profiles = bootstrap.shellProfiles;
    this.applyTheme(bootstrap.theme);
    applyVersion(bootstrap.appVersion);
    void window.api.readUpdate().then(applyUpdate);
    window.api.onUpdateChanged(applyUpdate);
    applyAgentsNotReopened(bootstrap.agentsNotReopened);
    // Before anything is measured: the strip resizer and the terminal's fit both read pixel sizes that
    // the text size decides, so applying it afterwards would fit them to a layout already gone.
    applyUiFontSize(bootstrap.settings.uiFontSize);

    this.terminal = new TerminalPane(
      requireElement('terminal-surface'),
      {
        onInput: (terminalId, data) => window.api.sendPtyInput(terminalId, data),
        onResize: (terminalId, cols, rows) => window.api.resizePty(terminalId, { cols, rows }),
        onClose: (terminalId) => void window.api.closeTerminal(terminalId),
        onRerun: (session) => void this.rerunSession(session),
        onRename: (terminalId, title) => void window.api.renameTerminal(terminalId, title),
        // The same callback the board is given: two surfaces drawing one session must not grow two
        // ideas of what writing a note means.
        onNote: (terminalId, text) => {
          void window.api.setTerminalNote(terminalId, text);
        },
        // One menu entry, two editors, and this is the only place that knows which one is visible.
        // Routed here rather than in the pane, which cannot see whether it is on screen.
        onEditNote: (terminalId) => {
          if (this.boardMode) {
            this.board?.editNote(terminalId);
          } else {
            this.terminal?.editNote(terminalId);
          }
        },
        onNewShell: (profileId) => void this.openShell(profileId),
        /*
         * Reported and never bare-`void`ed, the rule this file already states for `onLayout`: an
         * `invoke` that rejects inside a floating promise is an unhandled rejection nobody sees, and
         * a button whose failure is invisible reads as a button that is not wired. That is exactly
         * how this one shipped.
         */
        onNewAgent: () => {
          this.openAgent().catch((error: unknown) => {
            console.error('[agent] could not open a session:', error);
            this.stampMessage('Could not start the agent, see the console');
          });
        },
        // Reported rather than dropped: an `invoke` on a channel the main process does not know
        // rejects, and a bare `void` would turn that into an unhandled rejection nobody sees. That is
        // precisely how a stale main process makes a gesture look inert instead of broken.
        onLayout: (groups, columns) => {
          window.api.setTerminalLayout(groups, columns).catch((error: unknown) => {
            console.error('[terminal] layout refused:', error);
          });
        },
        onSplitShell: (cwd, direction) => void this.splitShell(cwd, direction),
        onCopy: (text) => void window.api.writeClipboard(text),
        onPasteRequest: () => window.api.readClipboard(),
        // Both ends, or none. ConPTY keeps its own copy of the screen and reprints it at the next
        // repaint it decides, which puts back the exact text that was just cleared.
        onClear: (terminalId) => window.api.clearPty(terminalId),
        // Same channel as a pull request row, and therefore the same `http(s)`-only guard on the
        // other side: a terminal prints whatever a program sends it, so this is the least trusted
        // URL source in the app.
        onOpenLink: (url) => void window.api.openExternal(url),
      },
      bootstrap.terminalCompat,
    );
    this.terminal.setTheme(this.theme.resolved);
    this.terminal.setFontSize(bootstrap.settings.terminalFontSize);
    this.terminal.setProfiles(this.profiles);
    // Adopt whatever is already running before deciding to open anything, sessions first: the layout
    // names sessions, so a layout applied to an empty strip would resolve to nothing.
    this.terminal.setSessions(bootstrap.terminals);
    this.terminal.setLayout(bootstrap.layout);
    this.sessions = bootstrap.terminals;
    this.board = new TerminalBoard(requireElement('terminal-board'), {
      onOpenJob: () => {
        // The strip changes and the board stays: a headless run has no session to show down here,
        // and its result only ever lands in the tab that started it, the review's in Pull requests.
        this.strip?.select('pulls');
      },
      // A card keeps the board on screen and puts its live terminal in the sidebar beside it.
      onOpen: (terminalId) => {
        this.showBoardPreview(terminalId).catch((error: unknown) => {
          console.error('[terminal] could not preview a session:', error);
          this.stampMessage('Could not show the terminal, see the console');
        });
      },
      onMenu: (session, x, y) => this.openSessionMenu(session, x, y),
      onRerun: (session) => void this.rerunSession(session),
      onRename: (terminalId, title) => void window.api.renameTerminal(terminalId, title),
      // The very callback the tab strip is given, so the board cannot grow its own idea of what
      // opening a shell means. Staying on the board is deliberate: setting up three sessions should
      // not bounce through the grid three times, and the new card appears at once.
      onNote: (terminalId, text) => {
        void window.api.setTerminalNote(terminalId, text);
      },
      onNewShell: (profileId) => void this.openShell(profileId),
      onNewAgent: () => {
        this.openAgent().catch((error: unknown) => {
          console.error('[agent] could not open a session:', error);
          this.stampMessage('Could not start the agent, see the console');
        });
      },
      // Stored like the sidebar share: a local-only setting, so the board is not rebuilt by an echo.
      onGroupsChange: (groups) => {
        if (this.settings !== null) {
          this.settings = { ...this.settings, boardGroups: groups };
        }
        void window.api.updateSettings({ boardGroups: groups });
      },
    });
    // After the layout, never before: the strips are painted per pane, so a palette applied to a
    // surface with no panes yet would be a render thrown away.
    // After the layout, for the same reason the palette is: they are placed inside a strip, and
    // there is no strip until the panes exist.
    this.placeSurfaceControls();
    /*
     * The board is what the window opens on.
     *
     * It was the grid, on the grounds that coming back to a board with no terminals in sight is a
     * launch that looks broken. That objection died when the board grew the means to start a session
     * and to unfold one: it is no longer a read-only picture of terminals that live elsewhere, it is
     * where sessions begin. The grid is one click away and the choice does not outlive the window,
     * which is the part worth knowing.
     */
    this.setBoardMode(true);
    this.boardPreviewResizer = attachBoardPreviewResizer({
      handle: requireElement('terminal-board-resizer'),
      pane: requireElement('terminal-pane'),
      initialRatio: bootstrap.settings.boardPreviewRatio,
      onResize: () => this.terminal?.refit(),
      onCommit: (ratio) => {
        if (this.settings !== null) {
          this.settings = { ...this.settings, boardPreviewRatio: ratio };
        }
        void window.api.updateSettings({ boardPreviewRatio: ratio });
      },
    });

    this.pulls = bootstrap.pulls;
    this.pullScope = bootstrap.settings.pullScope;
    this.jira = bootstrap.jira;
    this.todayDigest = bootstrap.todayDigest;
    this.tipee = bootstrap.tipee;
    this.ticketsLayout = bootstrap.settings.ticketsLayout;
    // Read at startup whatever tab is shown: a folder of a few files, and the Tickets tab must not
    // open on a board missing half its cards until it is left and shown again.
    void this.loadLocalTickets();
    this.bindChrome();
    this.bindStrip(bootstrap.settings);
    this.renderTable();
    this.renderPulls();
    this.renderJira();
    // Painted so the tab is never blank, but only **read** when it is the one on screen: the reads
    // are per-repository and there is no monitor pushing them.
    this.renderGit();
    // Same rule for the worktrees, which are read the same way and for the same reason: `Reading...`
    // until the tab is the one on screen.
    this.renderWorktrees();
    // Paint the Vault even while hidden so a future reveal never flashes an empty panel. Its
    // on-demand read follows the restored-tab rule above.
    this.renderVault();
    this.extensions = new ExtensionsPanel(requireElement('strip-panel-extensions'), (message) =>
      this.stampMessage(message),
    );
    this.explorer = new ExplorerPanel(requireElement('strip-panel-explorer'), {
      projects: () => this.projects,
      editorCommand: () => this.settings?.editorCommand ?? 'micro',
      stamp: (message) => this.stampMessage(message),
      theme: this.theme.resolved,
      fontSize: bootstrap.settings.terminalFontSize,
      compat: bootstrap.terminalCompat,
    });
    // `adopt` restores the saved tab without firing the user's `onChange` callback. Every panel
    // whose state is read only when shown therefore needs the same bootstrap path as a click, or an
    // app reopened on that tab stays empty until somebody leaves and comes back.
    loadRestoredStrip(bootstrap.settings.activeStrip, {
      automations: () => void this.loadAutomations(),
      vault: () => void this.loadVault(),
      decisions: () => this.renderDecisions(),
      worktrees: () => void this.loadWorktrees(),
      git: () => void this.loadGit(),
      extensions: () => void this.extensions?.load(),
      explorer: () => void this.explorer?.load(),
      today: () => this.showToday(),
    });

    window.api.onRowsChanged((rows) => {
      this.rows = rows;
      this.renderTable();
      this.stampRefresh();
    });
    /*
     * The git poll, and ONLY the git poll, is the heartbeat of the two tabs that read git on demand.
     *
     * This used to hang off `onRowsChanged`, which reads like the same thing and is not: that channel
     * is pushed by the checks poll, the workflows poll, a reorder and every server-output patch as
     * well, so a dev server printing `Building` fired the widest read in the app (one
     * `worktree list` per project, then a status per worktree). Measured on 2026-09-09, that read is
     * eighteen child processes on this configuration and each spawn has about a one-in-thirteen
     * chance of blocking the main process for over 100 ms. The tab was refreshing itself into a
     * frozen terminal. See `main/concurrency.ts`.
     */
    window.api.onGitPolled(() => {
      if (this.strip?.active === 'git') {
        void this.loadGit();
      }
      if (this.strip?.active === 'worktrees') {
        void this.loadWorktrees();
      }
    });
    window.api.onPullsChanged((repos) => {
      this.pulls = repos;
      this.renderPulls();
      this.renderToday();
      // The table's `Checks` column is a join against this payload, so the pulls poll is now one of
      // the two things that can change what that column says. Before the column stopped being its own
      // `gh pr view` per project, this push only concerned the Pull requests tab.
      this.renderTable();
    });
    window.api.onAutoRunsChanged((records) => {
      this.autoRuns = records;
      this.renderPulls();
    });
    void window.api.refreshAutoRuns().then((records) => {
      // Read once at start-up rather than waited for: the first pull request poll is up to three
      // minutes away, and a row that says nothing for three minutes reads as a feature that is off.
      this.autoRuns = records;
      this.renderPulls();
    });
    window.api.onJiraChanged((state) => {
      this.jira = state;
      this.renderJira();
      this.renderToday();
    });
    window.api.onTodayDigestChanged((state) => {
      this.todayDigest = state;
      this.renderToday();
    });
    window.api.onTipeeChanged((state) => {
      this.tipee = state;
      this.renderToday();
    });
    // Pushed around a run: the button has to say "Analysing" the moment it starts, and the verdicts
    // have to land when it ends, which can be minutes later.
    /*
     * The push that started itself: `Commit and push` hands the commit to a terminal tab, and the
     * push only happens when that process exits. There is no invoke left to answer by then, so the
     * outcome arrives on its own channel.
     */
    window.api.onGitNotice((notice) => {
      this.showGitNotice(notice);
      void this.loadGit();
    });

    window.api.onPullReviewChanged((state) => {
      this.pullReview = state;
      // A run replaces verdicts, so every cached body is about a review that may no longer exist.
      this.reviewBodies = {};
      if (this.strip?.active === 'pulls') {
        this.renderPulls();
      }
      // Unconditional, unlike the panel above: the board is a different surface from the strip, and
      // the run's card is the whole reason this state reaches it. Cheap either way, `renderBoard`
      // returning at once when the grid is the surface on screen.
      this.renderBoard();
    });

    window.api.onVaultChanged((state) => {
      this.vault = state;
      if (this.strip?.active === 'vault') {
        this.renderVault();
      }
    });
    /*
     * A revealed secret leaves the screen when the window does.
     *
     * The quit confirmation blurs the window too, so a value cannot sit behind a dialog. No new
     * channel: `blur` is a fact the renderer already has.
     */
    window.addEventListener('blur', () => {
      if (isRevealing()) {
        hideCurrentReveal();
      }
    });
    window.api.onAutomationsChanged((state) => {
      this.automations = state;
      if (this.strip?.active === 'automations') {
        this.renderAutomations();
      }
    });
    /*
     * Read at launch and kept live whichever tab is shown: the badge and the window title count the
     * cards waiting for an answer, and a count that only refreshed when its tab was opened would be
     * a count of what was waiting the last time somebody looked.
     */
    window.api.onDecisionsChanged((state) => {
      this.decisions = state;
      this.renderDecisions();
    });
    void window.api.readDecisions().then((state) => {
      this.decisions = state;
      this.renderDecisions();
    });
    // The agents' verdict on each ticket, drawn on its row of the Tickets tab.
    window.api.onTicketTagsChanged((state) => {
      this.ticketTags = state;
      this.renderJira();
    });
    void window.api.readTicketTags().then((state) => {
      this.ticketTags = state;
      this.renderJira();
    });
    window.api.onTerminalsChanged((sessions) => {
      /*
       * Forget the replay marker of every session that has left this window.
       *
       * `replayBuffer` runs once per id, which was safe while an id only ever disappeared for good. A
       * detached server keeps its id and comes back, and without this it would come back to a view
       * whose scrollback was never written: an empty tab for a process that is running fine. Ids are
       * unique, so dropping the marker of an id that is genuinely gone costs nothing.
       */
      const live = new Set(sessions.map((session) => session.id));
      for (const id of this.replayed) {
        if (!live.has(id)) {
          this.replayed.delete(id);
        }
      }
      this.queueRuleCards(sessions);
      this.sessions = sessions;
      if (this.boardPreviewId !== null && !live.has(this.boardPreviewId)) {
        this.clearBoardPreview();
      }
      for (const id of this.lastOutputAt.keys()) {
        if (!live.has(id)) {
          this.lastOutputAt.delete(id);
        }
      }
      this.terminal?.setSessions(sessions);
      this.renderBoard();
      // A card's "Open its tab" follows the sessions: a tab opened or closed changes which cards
      // still have an agent to read their answer.
      this.renderDecisions();
      // Closing the very last tab must not leave a dead surface: with no session there is no
      // strip, and the "+" that could open a new one lives in the strip. Same rule as the
      // bootstrap below — the terminal is this app's centre, so it is never left empty.
      if (sessions.length === 0) {
        void this.openDefaultShell();
      }
    });
    window.api.onTerminalLayoutChanged((layout) => this.terminal?.setLayout(layout));
    window.api.onPtyOutput(({ terminalId, data }) => {
      // Stamped before the write, not after: the write is what costs, and a card claiming a session
      // is working is about the byte having arrived rather than about it being painted.
      this.lastOutputAt.set(terminalId, Date.now());
      this.terminal?.write(terminalId, data);
    });
    window.api.onThemeChanged((state) => this.applyTheme(state));

    this.rows = await window.api.refreshNow();
    this.renderTable();
    this.stampRefresh();

    // Open a shell straight away, but only when there is none: the pane should be usable as a
    // terminal immediately, without stacking a new tab on every renderer reload.
    if (bootstrap.terminals.length === 0) {
      await this.openDefaultShell();
    }
  }

  /**
   * Opens a tab on the preferred shell profile, falling back to the first one known.
   *
   * The two callers are the two moments the surface would otherwise be empty: the first bootstrap,
   * and the closing of the last tab. One resolution for both, or the fallback shell after a close
   * would eventually differ from the one the app starts on.
   */
  private async openDefaultShell(): Promise<void> {
    const preferred = this.settings?.defaultShellProfileId ?? '';
    const profile = this.profiles.find((entry) => entry.id === preferred) ?? this.profiles[0];
    if (profile !== undefined) {
      await this.openShell(profile.id);
    }
  }

  /**
   * Re-reads everything after a settings change.
   *
   * Refetching the whole bootstrap rather than patching each field: the project list, the profiles
   * and the tab strip all derive from it, and the change may come from the settings window, where no
   * local knowledge of what changed is available.
   */
  /**
   * Swaps the terminal surface for the board of cards, or back.
   *
   * The grid's host is hidden wholesale rather than emptied: every xterm keeps the element it was
   * opened on, so coming back costs a refit and nothing else. Emptying it would detach terminals
   * that `open()` then refuses to re-attach, and they would come back blank for good.
   */
  private setBoardMode(on: boolean): void {
    if (this.boardMode === on) {
      return;
    }
    this.boardMode = on;
    const pane = requireElement('terminal-pane');
    const surface = requireElement('terminal-surface');
    const board = requireElement('terminal-board');
    const previewResizer = requireElement('terminal-board-resizer');
    this.boardPreviewId = null;
    this.terminal?.preview(null);
    pane.classList.remove('terminal--board-preview');
    previewResizer.hidden = true;
    surface.hidden = on;
    board.hidden = !on;
    /*
     * The controls move with the surface that is on screen.
     *
     * `append` relocates the element, so handing it to one side takes it off the other; the pane is
     * told to stop placing it first, or the next repaint of the strips would yank it back out of the
     * board mid-session. One element, one set of listeners, wherever it currently lives.
     */
    this.placeSurfaceControls();

    const button = requireElement<HTMLButtonElement>('terminal-board-button');
    button.setAttribute('aria-pressed', String(on));
    button.title = on
      ? 'Back to the terminal tabs (Ctrl+G)'
      : 'Show the sessions as cards (Ctrl+G)';

    /*
     * The grid picker is meaningless while the board is up: rearranging panes nobody can see is a
     * control that appears to do nothing. It was disabled with a reason for a few versions, and is
     * hidden now, on request, since a greyed icon beside the board's own controls was pure noise.
     */
    requireElement<HTMLButtonElement>('terminal-grid-button').hidden = on;

    if (this.boardTimer !== null) {
      window.clearInterval(this.boardTimer);
      this.boardTimer = null;
    }
    if (on) {
      this.renderBoard();
      // A second is what it takes for "working" to decay into "quiet" without the reader noticing a
      // step. Only while the board is up: a timer repainting a hidden surface is pure waste.
      this.boardTimer = window.setInterval(() => this.board?.refresh(), 1000);
      return;
    }
    // The panes were hidden and therefore unmeasurable, so every one of them needs its geometry
    // announced again. Same trap as unfolding the project strip.
    this.terminal?.refit();
  }

  /**
   * Keeps the card canvas visible while isolating the selected live terminal in the right sidebar.
   *
   * The terminal pane performs the isolation with grid placement and `hidden`; the xterm itself is
   * never moved or re-opened, so its scrollback and renderer survive switching between cards.
   */
  private async showBoardPreview(terminalId: TerminalId): Promise<void> {
    if (!this.boardMode) {
      await this.focusTerminal(terminalId);
      return;
    }

    this.boardPreviewId = terminalId;
    const pane = requireElement('terminal-pane');
    pane.classList.add('terminal--board-preview');
    requireElement('terminal-surface').hidden = false;
    requireElement('terminal-board').hidden = false;
    requireElement('terminal-board-resizer').hidden = false;
    this.boardPreviewResizer?.refresh();
    this.terminal?.preview(terminalId);
    await this.replayBuffer(terminalId);
    this.renderBoard();
    // The surface was hidden and then given a narrower box. Fit after layout has painted that box.
    window.requestAnimationFrame(() => this.terminal?.refit());
  }

  /** Removes a stale or deliberately closed board preview without leaving card mode. */
  private clearBoardPreview(): void {
    this.boardPreviewId = null;
    this.terminal?.preview(null);
    requireElement('terminal-pane').classList.remove('terminal--board-preview');
    requireElement('terminal-board-resizer').hidden = true;
    if (this.boardMode) {
      requireElement('terminal-surface').hidden = true;
      requireElement('terminal-board').hidden = false;
    }
    this.renderBoard();
  }

  /**
   * Puts the surface-wide controls in whichever surface is on screen.
   *
   * Routed on the state rather than done inline at each call site, and that is not tidiness: the
   * element is **moved** by whoever takes it, so two call sites in the wrong order leave it in the
   * hidden one. That is exactly what a boot sequence did while this was two branches at the toggle,
   * and the board came up with no way out of it.
   */
  private placeSurfaceControls(): void {
    const controls = requireElement('terminal-controls');
    if (this.boardMode) {
      // The pane is told to let go first, or its next repaint of the strips pulls the element back
      // out of the board.
      this.terminal?.setSurfaceControls(null);
      this.board?.adoptControls(controls);
      return;
    }
    this.terminal?.setSurfaceControls(controls);
  }

  /**
   * Repaints the Agents tab, reading the selected session's context when it is not the cached one.
   *
   * The read is fired and forgotten: it lands on a later tick and repaints, which is why the panel
   * draws "Reading..." rather than waiting. A tab that blocked on the disk would be a tab that
   * freezes the window on a network drive that went away.
   */
  /** Reads the rules once, then paints. The broadcast keeps it current afterwards. */
  private async loadAutomations(): Promise<void> {
    // Unlike the structured tabs, this panel starts as an empty host. Paint its loading state before
    // crossing IPC so even a slow disk read looks deliberate rather than broken.
    this.renderAutomations();
    this.automations = await window.api.readAutomations();
    this.renderAutomations();
    // The skills a rule can run, from the Extensions inventory. Read after the rules, so a slow read
    // of a dozen skill folders never holds the list of rules back.
    const extensions = await window.api.readExtensions();
    this.automationSkills = skillNames(extensions.items);
    this.renderAutomations();
  }

  private renderAutomations(): void {
    renderAutomationPanel(
      requireElement('strip-panel-automations'),
      {
        state: this.automations,
        projects: this.projects,
        enabled: this.settings?.automationsEnabled ?? false,
        shellEnabled: this.settings?.automationShellEnabled ?? false,
        skills: this.automationSkills,
      },
      {
        onSave: (rules) => {
          void window.api.saveAutomations(rules).then((state) => {
            this.automations = state;
            this.renderAutomations();
          });
        },
        onForget: (ruleId, targetId) => {
          void window.api.forgetAutomationTarget(ruleId, targetId).then((state) => {
            this.automations = state;
            this.renderAutomations();
          });
        },
        onClearLog: () => {
          void window.api.clearAutomationLog().then((state) => {
            this.automations = state;
            this.renderAutomations();
          });
        },
      },
    );
  }

  /** Reads the vault once on show; the broadcast keeps it current, and a sweep repaints it. */
  private async loadVault(): Promise<void> {
    this.vault = await window.api.readVault();
    this.renderVault();
  }

  private renderVault(): void {
    const host = requireElement('strip-panel-vault');
    bindVaultHost(host);
    const target = this.terminal?.activeId ?? null;
    const view = {
      state: this.vault,
      targetProjectId: this.sessions.find((entry) => entry.id === target)?.projectId ?? null,
      projects: this.projects.map((project) => ({ id: project.id, label: project.label })),
    };
    const actions = {
      onSave: (card: VaultFileCard, secrets: readonly VaultSecretInput[]) =>
        window.api.saveVaultCard(card, secrets).then((result) => {
          this.stampMessage(result.message);
          void this.loadVault();
          return result;
        }),
      onDelete: (id: string) => {
        void window.api.deleteVaultCard(id).then((result) => {
          this.stampMessage(result.message);
          void this.loadVault();
        });
      },
      onReveal: (id: string, name: string) => window.api.revealVaultSecret(id, name),
      onCopy: (id: string, name: string) => {
        void window.api.copyVaultSecret(id, name).then((result) => {
          this.stampMessage(result.message);
        });
      },
      onGenerateFile: (id: string) => {
        void window.api.generateVaultFile(id).then((result) => {
          this.stampMessage(result.message);
          void this.loadVault();
        });
      },
      onReset: () => {
        void window.api.resetVault().then((state) => {
          this.vault = state;
          this.renderVault();
        });
      },
    };
    if (this.strip?.active !== 'vault' && isRevealing()) {
      hideReveal(view, actions, host);
      return;
    }
    renderVaultPanel(host, view, actions);
  }

  /** Paints the Today tab and reads the Microsoft 365 digest if nothing was read today. */
  private showToday(): void {
    this.renderToday();
    if (this.settings !== null && wantsDigest(this.settings.todayChannels)) {
      void window.api.refreshTodayDigest(false).then((state) => {
        this.todayDigest = state;
        this.renderToday();
      });
    }
  }

  /** Everything the Today tab reads, at once: the digest is forced, the other sources re-polled. */
  private async refreshToday(): Promise<void> {
    const channels = this.settings?.todayChannels;
    if (channels === undefined) {
      return;
    }
    await Promise.all([
      channels.pulls ? window.api.refreshPulls().then((repos) => (this.pulls = repos)) : null,
      channels.tickets ? window.api.refreshJira().then((state) => (this.jira = state)) : null,
      wantsDigest(channels)
        ? window.api.refreshTodayDigest(true).then((state) => (this.todayDigest = state))
        : null,
      channels.tipee ? window.api.refreshTipee().then((state) => (this.tipee = state)) : null,
    ]);
    this.renderPulls();
    this.renderJira();
    this.renderToday();
  }

  private renderToday(): void {
    if (this.settings === null) {
      return;
    }
    // Only the clock needs a timer, and only while a run is under way and the tab is looked at.
    const ticking = this.todayDigest.running && this.strip?.active === 'today';
    if (ticking && this.todayClock === null) {
      this.todayClock = setInterval(() => this.renderToday(), 1000);
    } else if (!ticking && this.todayClock !== null) {
      clearInterval(this.todayClock);
      this.todayClock = null;
    }
    const tickets =
      this.jira === null
        ? null
        : withLocalTickets(this.jira, (this.localTickets?.tickets ?? []).map(localAsIssue)).state;
    renderTodayPanel(
      requireElement('strip-panel-today'),
      {
        channels: this.settings.todayChannels,
        pulls: this.pulls,
        tickets,
        digest: this.todayDigest,
        tipee: this.tipee,
        tipeeUrl: this.settings.tipeeUrl,
        now: Date.now(),
      },
      {
        onOpenPull: (projectId) => {
          this.selectedRepo = projectId;
          this.strip?.select('pulls');
          this.renderPulls();
        },
        onOpenPulls: () => this.strip?.select('pulls'),
        onOpenTickets: () => this.strip?.select('jira'),
        onOpenUrl: (url) => void window.api.openExternal(url),
        onOpenSettings: () => void window.api.openSettings(),
      },
    );
  }

  /** Repaints the board, when it is the surface on screen. */
  private renderBoard(): void {
    if (!this.boardMode) {
      return;
    }
    this.board?.render({
      sessions: this.sessions,
      /*
       * The headless runs, shaped where the shaping is testable.
       *
       * Built on every paint rather than held as a field: the state already lives here and arrives
       * on its own channel, so a second copy would be one more thing able to lag behind it.
       */
      jobs: jobRuns(this.pullReview),
      rows: this.rows,
      lastOutputAt: this.lastOutputAt,
      profiles: this.profiles,
      selectedId: this.boardPreviewId,
      groups: this.settings?.boardGroups ?? [],
    });
    if (this.board !== null && this.pendingRuleCards.size > 0) {
      this.board.fileRuleCards([...this.pendingRuleCards]);
      this.pendingRuleCards.clear();
    }
  }

  /**
   * Notes the rule tabs that appeared since the last report. Only new ones: a card taken out of the
   * Rules frame by hand stays out, and the tabs reopened at launch keep the frame they had.
   */
  private queueRuleCards(sessions: readonly TerminalSession[]): void {
    const known = new Set(this.sessions.map((session) => session.id));
    for (const session of sessions) {
      if (isRuleSession(session) && !known.has(session.id)) {
        this.pendingRuleCards.add(session.id);
      }
    }
  }

  /**
   * The menu of a card, which is the menu of its tab.
   *
   * Reaches into the pane rather than rebuilding the list: a card and a tab are two drawings of one
   * session, and two menus would drift the first time an entry was added to one of them.
   */
  private openSessionMenu(session: TerminalSession, x: number, y: number): void {
    this.terminal?.openSessionMenu(session, x, y, {
      onRename: () => this.board?.rename(session.id),
      // Cards can be moved freely, so there is no stable session "to the right" of another one.
      includeCloseTabsToRight: false,
      // Frames exist on the canvas only, so a tab's own menu does not offer them.
      extraItems: this.board?.groupMenuItems(session, x, y) ?? [],
    });
  }

  /**
   * Rearranges the terminal panes, and remembers the choice.
   *
   * Two writes, and they answer different questions. The pane is told at once because the click has
   * to feel immediate, and the setting is saved because the grid is a preference that should outlive
   * the sessions it currently holds. The main process learns the new shape through the pane's own
   * `onLayout`, so this does not report it a second time.
   */
  private setTerminalColumns(columns: number): void {
    this.terminal?.setColumns(columns);
    if (this.settings !== null) {
      this.settings = { ...this.settings, terminalColumns: columns };
    }
    void window.api.updateSettings({ terminalColumns: columns });
  }

  private async reloadAfterSettings(): Promise<void> {
    const bootstrap = await window.api.bootstrap();
    this.projects = bootstrap.projects;
    this.explorer?.projectsChanged();
    this.settings = bootstrap.settings;
    this.profiles = bootstrap.shellProfiles;
    this.terminal?.setProfiles(this.profiles);
    this.terminal?.setFontSize(bootstrap.settings.terminalFontSize);
    this.explorer?.setFontSize(bootstrap.settings.terminalFontSize);
    // A tag renamed or recoloured in the settings window repaints the strips, the same way it
    // repaints the dots on the pull request, Git and worktree rows.
    // The board offers the same shells as the strip, so a profile added in the settings has to reach
    // it too.
    this.renderBoard();
    /*
     * The interface size, then a refit.
     *
     * The refit is the non-obvious half: bigger text makes the tab row and the strip's own chrome
     * taller, so the box left to the terminal changes size without the window ever resizing — and a
     * `resize` event is exactly what does not fire here. Same trap as opening the notes panel.
     */
    applyUiFontSize(bootstrap.settings.uiFontSize);
    this.terminal?.refit();
    this.rows = await window.api.refreshNow();
    this.renderTable();
    // The repository column is drawn from the project list, which is exactly what may have changed.
    // The selection is dropped when its project is gone, so the panel cannot point at nothing.
    if (!this.projects.some((project) => project.id === this.gitProject)) {
      this.gitProject = null;
      this.gitRepo = null;
      this.gitSelection = null;
      this.gitDetail = null;
      this.gitTarget = null;
      this.gitDiff = null;
      this.gitScrollTop = 0;
    }
    this.renderGit();
    this.stampRefresh();
  }

  /* ---------------------------------------------------------------- render */

  /**
   * The tag keys the Projects tab is filtered on, empty for all.
   * Session-local by decision, never stored: see `buildTagFilter`.
   */
  private tagFilter: ReadonlySet<string> = new Set();

  private renderTable(): void {
    if (this.editingRow || this.draggingRow) {
      // A rename is open, or a row is being dragged: the refresh is dropped rather than queued, since
      // the next poll is seconds away and will show the same data. For the drag it is not a nicety,
      // rebuilding the dragged element cancels the gesture in Chromium.
      return;
    }
    /*
     * Read from the stored configuration and not from the rows, so a tag stays in the vocabulary while
     * the only project carrying it is disabled or its folder is gone: `resolveProjects` drops those
     * rows, and a suggestion list that shrank with them would lose a word the user had introduced.
     * Falls back to the rows before the bootstrap has landed, which is the one moment there are rows
     * and no settings.
     */
    const configured = this.settings?.projects ?? this.rows.map((row) => row.project);
    const vocabulary = tagVocabulary(configured);

    /*
     * The tag filter, applied to the rows and drawn in the `Project` heading.
     *
     * Pruned first, so a tag that has just left every project cannot keep hiding rows behind a chip
     * that is no longer drawn. Only the view is filtered: a hidden project keeps its server running
     * and its polls, and a drag among the visible rows lands before the visible neighbour.
     */
    this.tagFilter = pruneTagFilter(this.tagFilter, configured);
    const visible = this.rows.filter((row) => matchesTagFilter(row.project.tags, this.tagFilter));
    const filterHost = requireElement('project-filter');
    clearChildren(filterHost);
    const filter = buildTagFilter({
      vocabulary,
      colors: this.settings?.tagColors ?? {},
      selected: this.tagFilter,
      onToggle: (entry) => {
        const next = new Set(this.tagFilter);
        if (!next.delete(entry)) {
          next.add(entry);
        }
        this.tagFilter = next;
        this.renderTable();
      },
    });
    if (filter !== null) {
      filterHost.append(filter);
    }

    renderProjectTable(
      requireElement('project-tbody'),
      visible,
      vocabulary,
      this.settings?.tagColors ?? {},
      this.pullsByProject(),
      {
        onRunAction: (projectId, actionId) => void this.runAction(projectId, actionId),
        onRename: (projectId, label) => void this.renameProject(projectId, label),
        onEditingChange: (editing) => {
          this.editingRow = editing;
        },
        onStop: (projectId) => void this.stopProject(projectId),
        onOpenFolder: (projectId) => void window.api.openFolder(projectId),
        onOpenTerminal: (projectId) => void this.openShellInProject(projectId),
        onNewTerminal: (projectId) => void this.openNewShellInProject(projectId),
        onReorder: (moved, before) => void this.reorderProjects(moved, before),
        onDraggingChange: (dragging) => {
          this.draggingRow = dragging;
        },
        onAddTag: (projectId, tag) =>
          void this.retagProject(projectId, (tags) => addTag(tags, tag)),
        onRemoveTag: (projectId, tag) =>
          void this.retagProject(projectId, (tags) => removeTag(tags, tag)),
        onRecolorTag: (tag, color) => void this.recolorTag(tag, color),
        // The same two gestures the header offers, handed to the empty state so a fresh install has
        // somewhere to go without reading the README first.
        onAddProject: () => void this.addProject(),
        onOpenSettings: () => void window.api.openSettings(),
        onOpenProjectSettings: (projectId) => void window.api.openSettings(projectId),
      },
      visible.length === 0 && this.rows.length > 0
        ? {
            onClear: () => {
              this.tagFilter = new Set();
              this.renderTable();
            },
          }
        : undefined,
    );
  }

  /**
   * What the three tabs that show tag dots read.
   *
   * Assembled here rather than widened into `RepoPulls` and `RepoWorktrees`, and the reason is
   * freshness and not tidiness: those two payloads arrive from polls, while a tag change arrives as a
   * settings broadcast, so a field carried on them would leave the projects table and the pull request
   * column disagreeing about a word for up to a poll. `this.projects` is the list the main process
   * built those payloads from, so a lookup on it always hits and can never be behind.
   */
  private tagPalette(): TagPalette {
    return { projects: this.projects, colors: this.settings?.tagColors ?? {} };
  }

  /**
   * The pull requests the Worktrees tab joins its `PR checks` column against, keyed by project.
   *
   * Built here from `this.pulls`, which is the pull request tab's own payload: `gh pr list` already
   * returns the head branch and the check rollup of every open pull request, so a worktree finds its
   * own with a `find` and GitHub is not asked a second time. A repository with no entry is a project
   * that does not follow pull requests, which the column reports as such rather than as "no PR".
   */
  private pullsByProject(): Map<ProjectId, RepoPulls> {
    return new Map(this.pulls.map((repo) => [repo.projectId, repo]));
  }

  private renderWorktrees(): void {
    renderWorktreeList(
      { bar: requireElement('worktrees-bar'), list: requireElement('worktrees-list') },
      this.worktrees,
      this.tagPalette(),
      this.pullsByProject(),
      {
        // A path and a name, straight from the row: there is no project to resolve, a worktree not
        // being one. The title is the folder name rather than the repository's label, because that is
        // what tells two tabs on the same clone apart, which is the whole situation this tab is about.
        onOpenTerminal: (path, name) => void this.openShellInPath(path, name),
        onRun: (projectId, command) => void this.runWorktreeCommand(projectId, command),
        onEditingChange: (editing) => {
          this.worktreesEditing = editing;
        },
      },
    );
  }

  /** The cards, the badge on the tab and the count in the window title, from one state. */
  private renderDecisions(): void {
    const awaiting = this.decisions === null ? 0 : countAwaiting(this.decisions.cards);
    const badge = requireElement('decisions-badge');
    badge.textContent = String(awaiting);
    badge.hidden = awaiting === 0;
    requireElement('strip-tab-decisions').setAttribute(
      'aria-label',
      awaiting === 0 ? 'Decisions' : `Decisions, ${String(awaiting)} waiting for an answer`,
    );
    document.title = titleWithCount(baseTitle, awaiting);
    const withCards = new Set(
      (this.decisions?.cards ?? [])
        .filter(awaitsAnswer)
        .flatMap((card) => (card.source.session === null ? [] : [card.source.session])),
    );
    const waiting = waitingRows(this.sessions, withCards);
    // Only the ages need a clock, and only while some agent waits and the tab is looked at.
    const ticking = waiting.mine.length + waiting.rules.length > 0 && this.strip?.active === 'decisions';
    if (ticking && this.decisionsClock === null) {
      this.decisionsClock = setInterval(() => this.renderDecisions(), 60_000);
    } else if (!ticking && this.decisionsClock !== null) {
      clearInterval(this.decisionsClock);
      this.decisionsClock = null;
    }
    this.decisionsPanel?.render({
      state: this.decisions,
      waiting,
      tabFor: (session) => {
        if (session === null) {
          return null;
        }
        return this.sessions.find((entry) => entry.agent?.conversation?.id === session)?.id ?? null;
      },
      now: new Date(),
    });
  }

  private async loadLocalTickets(): Promise<void> {
    this.localTickets = await window.api.readLocalTickets();
    this.renderJira();
  }

  /**
   * Whether a field of the new ticket form holds the caret.
   *
   * The Jira poll repaints this tab every few minutes, and a repaint rebuilds the form: typed text
   * is synced to the draft on `change`, so a rebuild between two keystrokes would lose what was
   * typed since. The tab waits instead, and repaints when the field gives the caret back.
   */
  private typingTicket(): boolean {
    const focused = document.activeElement;
    return (
      focused !== null &&
      (focused.tagName === 'INPUT' || focused.tagName === 'TEXTAREA') &&
      focused.closest('[data-ticket-form]') !== null
    );
  }

  private releaseTicketForm(): void {
    if (this.typingTicket()) {
      (document.activeElement as HTMLElement).blur();
    }
  }

  private renderJira(): void {
    if (this.jira === null || this.typingTicket()) {
      return;
    }
    const merged = withLocalTickets(this.jira, (this.localTickets?.tickets ?? []).map(localAsIssue));
    renderJiraBoard(
      {
        views: requireElement('jira-views'),
        filter: requireElement('jira-filter'),
        list: requireElement('jira-list'),
      },
      merged.state,
      {
        selected: this.selectedJiraView,
        assignee: this.jiraAssignee,
        layout: this.ticketsLayout,
        draft: this.ticketDraft,
        draftError: this.ticketDraftError,
        tags: this.ticketTags.tags,
      },
      {
        onOpen: (url) => void window.api.openExternal(url),
        onOpenIssue: (issue) => {
          if (issue.source === 'local') {
            void window.api.openLocalTicket(issue.key, false).then((problem) => {
              if (problem.length > 0) {
                this.stampMessage(problem);
              }
            });
          } else {
            void window.api.openExternal(issue.url);
          }
        },
        onLayout: (layout) => {
          this.ticketsLayout = layout;
          void window.api.updateSettings({ ticketsLayout: layout });
          this.renderJira();
        },
        onDraft: (draft) => {
          if (draft === null) {
            this.releaseTicketForm();
            this.ticketDraftError = '';
          }
          this.ticketDraft = draft;
          this.renderJira();
        },
        onCreate: (draft) => {
          this.releaseTicketForm();
          this.ticketDraft = draft;
          void window.api.createLocalTicket(draft).then((result) => {
            this.localTickets = result.state;
            if (result.ok) {
              this.ticketDraft = null;
              this.ticketDraftError = '';
              this.stampMessage(result.message);
            } else {
              this.ticketDraftError = result.message;
            }
            this.renderJira();
          });
        },
        onSelect: (view) => {
          this.selectedJiraView = view;
          // The filter belongs to the list it was applied to: "Mes tickets" has no assignee column, so
          // a filter carried over would silently narrow a view that offers no way to see or clear it.
          this.jiraAssignee = '';
          this.renderJira();
        },
        onMenu: (issue, x, y) => void this.openIssueMenu(issue, x, y),
        onFilterAssignee: (assignee) => {
          this.jiraAssignee = assignee;
          this.renderJira();
        },
        onMove: (issue, stage) => void this.moveIssue(issue, stage),
      },
      {
        siteUrl: this.settings?.jira.siteUrl ?? '',
        projectKeys: this.settings?.jira.projectKeys ?? [],
      },
      merged.jiraConfigured,
    );
  }

  /** Runs one change to the local tickets, then repaints from the folder as it now is. */
  private async runLocalTicketWrite(
    work: () => Promise<{ ok: boolean; message: string; state: LocalTicketsState }>,
  ): Promise<void> {
    const result = await work();
    this.localTickets = result.state;
    if (result.message.length > 0) {
      this.stampMessage(result.message);
    }
    this.renderJira();
  }

  /**
   * The menu of a local ticket: its columns, its branch, its file.
   *
   * The same order as a Jira ticket's where they share a gesture: the branch first, then the moves.
   * No assignment, a local ticket being the reader's own, and a delete, which Jira tickets do not
   * offer from here.
   */
  private openLocalTicketMenu(issue: JiraIssue, x: number, y: number): void {
    showContextMenu(x, y, [
      {
        label: 'Create a branch...',
        hint: `${branchNameFor(issue.key, issue.summary)}, in the chosen project`,
        run: () => this.openBranchProjectMenu(issue, x, y),
      },
      ...this.agentItems(issue, x, y),
      ...LOCAL_STAGES.filter((stage) => stage !== issue.stage).map((stage) => ({
        label: `Move to "${localStatus(stage)}"`,
        run: () => void this.runLocalTicketWrite(() => window.api.moveLocalTicket(issue.key, stage)),
      })),
      {
        label: 'Edit the ticket file',
        hint: 'Title, type and description live in its Markdown file',
        run: () => void window.api.openLocalTicket(issue.key, false),
      },
      { label: 'Show in folder', run: () => void window.api.openLocalTicket(issue.key, true) },
      ...this.copyItems(issue),
      {
        label: 'Delete...',
        run: () => void this.runLocalTicketWrite(() => window.api.deleteLocalTicket(issue.key)),
      },
    ]);
  }

  /**
   * The actions of one issue: assigning it to yourself and moving it.
   *
   * The transitions are asked for **when the menu opens**, not cached: a workflow decides which moves are
   * legal from the current status, so a cached list would offer moves Jira would then refuse. The cost is
   * one request per right-click, which is the right trade for never lying about what is possible.
   */
  private async openIssueMenu(issue: JiraIssue, x: number, y: number): Promise<void> {
    if (issue.source === 'local') {
      this.openLocalTicketMenu(issue, x, y);
      return;
    }
    const transitions = await window.api.jiraTransitions(issue.key);
    const moves: MenuItem[] =
      transitions.length === 0
        ? [
            {
              // Says why rather than showing a menu that looks broken: no transitions usually means
              // the connection failed, not that the issue is frozen.
              label: 'No transition available',
              disabled: true,
              run: () => {},
            },
          ]
        : transitions.map((transition) => ({
            label: `Move to "${transition.label}"`,
            run: () =>
              void this.runJiraWrite(() => window.api.transitionJira(issue.key, transition.id)),
          }));
    showContextMenu(x, y, [
      /*
       * The gestures that start a ticket come first, the most complete one at the top: the skill
       * creates the branch, and the Jira writes that follow assign the issue and move it.
       */
      ...this.agentItems(issue, x, y),
      {
        label: issue.isMine ? 'Already assigned to you' : 'Assign this issue to me',
        disabled: issue.isMine,
        run: () => void this.runJiraWrite(() => window.api.assignJiraToMe(issue.key)),
      },
      {
        label: 'Create a branch...',
        hint: `${branchNameFor(issue.key, issue.summary)}, in the chosen project`,
        run: () => this.openBranchProjectMenu(issue, x, y),
      },
      ...moves,
      {
        label: 'Open in the browser',
        run: () => void window.api.openExternal(issue.url),
      },
      ...this.copyItems(issue),
    ]);
  }

  /**
   * Work on this, the same in plan mode, and Take charge: the three ways to hand a ticket to an agent.
   *
   * Greyed on a local ticket by the helpers, never hidden, so both menus carry the same three lines.
   */
  private agentItems(issue: JiraIssue, x: number, y: number): MenuItem[] {
    const planReady = (this.settings?.agentProfile.planArgs.trim().length ?? 0) > 0;
    return [
      {
        ...workOnTicketItem(issue, 'ask'),
        run: () => this.openWorkProjectMenu([issue.key], x, y, 'ask'),
      },
      {
        ...workOnTicketItem(issue, 'plan', planReady),
        run: () => this.openWorkProjectMenu([issue.key], x, y, 'plan'),
      },
      { ...takeChargeItem(issue), run: () => void this.takeCharge(issue.key) },
    ];
  }

  /**
   * Hands one ticket to an agent that decides what to do with it, and brings its tab forward.
   *
   * Focused like every other handoff: the agent may stop on a question at once, and one waiting
   * behind the current tab is one nobody answers. No Jira write follows, unlike `Work on this`: the
   * agent may conclude the ticket is not ready, and a ticket moved to in progress on the way to that
   * answer would say the opposite on the board.
   */
  private async takeCharge(key: string): Promise<void> {
    const { terminalId, result } = await window.api.takeCharge(key);
    this.stampMessage(result.message);
    if (terminalId === null) {
      console.warn('[take-charge]', result.message);
      return;
    }
    await this.focusTerminal(terminalId);
  }

  private copyItems(issue: JiraIssue): MenuItem[] {
    return ticketCopies(issue).map((copy) => ({
      label: copy.label,
      hint: copy.text,
      run: () => {
        void window.api.writeClipboard(copy.text);
        this.stampMessage(copy.message);
      },
    }));
  }

  /**
   * Moves an issue to the stage of the column it was dropped in.
   *
   * The transitions are read **now** rather than cached, the same rule the context menu follows: a
   * workflow decides which moves are legal from the current status, so anything held from an earlier
   * render would offer moves Jira then refuses.
   *
   * When it answers none, this says so and writes nothing. That is not an error case to hide: a
   * board shows four columns and a workflow rarely allows all twelve moves between them, so "you
   * cannot go straight there" is ordinary and the reader needs to be told, the card having already
   * snapped back to where it was.
   */
  private async moveIssue(issue: JiraIssue, stage: IssueStage): Promise<void> {
    if (issue.source === 'local') {
      await this.runLocalTicketWrite(() => window.api.moveLocalTicket(issue.key, stage));
      return;
    }
    const transitions = await window.api.jiraTransitions(issue.key);
    const target = transitionTo(transitions, stage);
    if (target === null) {
      this.stampMessage(
        transitions.length === 0
          ? `${issue.key}: no transition available`
          : `${issue.key} cannot move there from "${issue.status}"`,
      );
      return;
    }
    await this.runJiraWrite(() => window.api.transitionJira(issue.key, target.id));
  }

  /**
   * Asks which project the branch goes in, then runs `dev <TICKET>` there.
   *
   * A **second menu at the same spot** rather than a dialog or an inline submenu, and the reasons are
   * this app's own. A modal is out on principle here: a `mousedown` inside an overlay released outside
   * it fires a `click` on the common ancestor, which is the bug that got the settings modal removed. A
   * true submenu would mean hover timers, edge flipping and a keyboard model — a menu framework, for a
   * list of four repositories. And a flat list of "Create a branch in X" entries inside the first
   * menu would push the transitions below the fold on a machine with ten projects.
   *
   * Two clicks, same place, no new widget. The last project used comes first and says so, because
   * branch after branch lands in the same repository for days at a time.
   */
  private openBranchProjectMenu(issue: JiraIssue, x: number, y: number): void {
    const ordered = this.projectsByLastBranch();

    if (ordered.length === 0) {
      showContextMenu(x, y, [{ label: 'No project configured', disabled: true, run: () => {} }]);
      return;
    }

    showContextMenu(
      x,
      y,
      ordered.map((project) => ({
        label: project.id === this.lastBranchProject ? `${project.label} (last)` : project.label,
        // The branch is named before it is created, which is the rule every write in this app follows.
        // `branchNameFor` is shared with the main process precisely so this promise cannot drift from
        // what the checkout actually does.
        hint: `${branchNameFor(issue.key, issue.summary)} in ${project.path}`,
        run: () => void this.startBranch(project.id, issue.key, issue.summary),
      })),
    );
  }

  /**
   * The project list, with the one used for the last ticket first.
   *
   * Shared by the two gestures that ask "which repository", branching from a ticket and handing it
   * to the agent with `Work on this`, because they are the same question about the same
   * ticket: a repository chosen for one is the right first guess for the other, and two separate
   * memories would each be wrong half the time.
   */
  private projectsByLastBranch(): Project[] {
    return [...this.projects].sort((left, right) => {
      if (left.id === this.lastBranchProject) {
        return -1;
      }
      return right.id === this.lastBranchProject ? 1 : 0;
    });
  }

  /**
   * Asks which repository the ticket lives in, then starts Claude Code there.
   *
   * Same second-menu-at-the-cursor gesture as the branch menu above, and for the same reasons, but
   * the question is genuinely open here: Jira never says which of the repositories an issue
   * touches. Guessing would put a worktree in the wrong clone, so the choice stays with the reader,
   * one click away.
   */
  private openWorkProjectMenu(
    keys: readonly string[],
    x: number,
    y: number,
    handoff: TriageHandoff = 'ask',
  ): void {
    const ordered = this.projectsByLastBranch();
    if (ordered.length === 0) {
      showContextMenu(x, y, [{ label: 'No project configured', disabled: true, run: () => {} }]);
      return;
    }

    const what = keys.length === 1 ? (keys[0] ?? '') : `${keys.length} tickets`;
    // The hint names the handoff, because the two menus look identical: the repository question is
    // the last moment the reader still sees which entry they pressed.
    const how = handoff === 'plan' ? 'in plan mode, ' : '';
    showContextMenu(
      x,
      y,
      ordered.map((project) => ({
        label: project.id === this.lastBranchProject ? `${project.label} (last)` : project.label,
        hint: `${how}claude on ${what} in ${project.path}`,
        run: () => void this.workOnTickets(project.id, keys, handoff),
      })),
    );
  }

  /**
   * Opens Claude Code on the tickets, in a terminal tab, brings it forward, then records it in Jira.
   *
   * Focused straight away like the branch tab: the agent asks questions, and one waiting for an
   * answer behind the current tab is one nobody answers.
   *
   * The Jira writes come **after** the focus and on their own channel, which is the whole reason there
   * are two: three writes per ticket over the network is seconds for a batch of eight, and awaiting them
   * before focusing would hold the tab back for exactly as long. They are also allowed to fail without
   * touching the session, so a failed sprint move stamps a message and nothing else, and the tab is
   * never left unfocused because a board refused something.
   */
  private async workOnTickets(
    projectId: ProjectId,
    keys: readonly string[],
    handoff: TriageHandoff = 'ask',
  ): Promise<void> {
    const { terminalId, result } = await window.api.workOnTickets(projectId, [...keys], handoff);
    this.stampMessage(result.message);
    if (terminalId === null) {
      console.warn('[work]', result.message);
      return;
    }
    this.lastBranchProject = projectId;
    await this.focusTerminal(terminalId);

    const jira = await window.api.startInJira([...keys]);
    this.stampMessage(jira.message);
    if (!jira.ok) {
      // In the log as well as on the strip: the message names which ticket and which step, and that is
      // the kind of thing you go looking for an hour later rather than reading as it flashes past.
      console.warn('[work]', jira.message);
    }
  }

  /** The unattended run a pull request came from, matched the way the row's note is. */
  private runFor(number: number): AutoRunRecord | undefined {
    const slug = this.pulls.find((repo) => repo.projectId === this.selectedRepo)?.slug ?? null;
    return findRun(this.autoRuns, slug, number);
  }

  /**
   * Starts a feedback pass by hand, and focuses it.
   *
   * Focused like every other handoff: the session prints what it is doing and can stop on a question,
   * and a tab created behind the current one is one nobody reads.
   */
  private async startFeedbackPass(ticketKey: string): Promise<void> {
    const { terminalId, result } = await window.api.runFeedbackPass(ticketKey);
    this.stampMessage(result.message);
    if (terminalId === null) {
      console.warn('[feedback]', result.message);
      return;
    }
    await this.focusTerminal(terminalId);
  }

  /**
   * Runs the ticket's `dev` alias in a terminal tab and brings it forward.
   *
   * Focused straight away for the reason the commit tab is: the alias prints what it did and can ask
   * something, and a tab created behind the current one would be invisible until it had finished.
   */
  /**
   * Creates or switches to a ticket's branch, natively.
   *
   * No terminal tab to bring forward since 5.8.2: the branch is created by `git` through `execFile`,
   * the way every other quick write in the Git tab is, so the outcome is one line in the strip. The
   * summary travels with the key because the branch name is built from it, and the Jira tab already
   * has it on screen: asking the main process to fetch it again would be a second round trip for
   * something already known.
   *
   * The project is remembered on **success only**. `lastBranchProject` is what puts a repository at
   * the top of the next menu, and a failed checkout is not evidence that this was the right
   * repository.
   */
  private async startBranch(
    projectId: ProjectId,
    issueKey: string,
    summary: string,
  ): Promise<void> {
    const result = await window.api.startTicketBranch(projectId, issueKey, summary);
    this.stampMessage(result.message);
    if (!result.ok) {
      console.warn('[branch]', result.message);
      return;
    }
    this.lastBranchProject = projectId;
    // The working tree moved, so the row is stale until this lands. Same call the Refresh button
    // makes, rather than waiting up to a poll for the branch that was just created to show up.
    this.rows = await window.api.refreshNow();
    this.renderTable();
  }

  /** Runs a Jira write and reports its outcome where the user is looking. */
  private async runJiraWrite(
    write: () => Promise<{ ok: boolean; message: string }>,
  ): Promise<void> {
    const result = await write();
    this.stampMessage(result.message);
    if (!result.ok) {
      console.warn('[jira]', result.message);
    }
  }

  /** Shows a short-lived message in the top bar, next to the refresh stamp. */
  private stampMessage(message: string): void {
    requireElement('last-refresh').textContent = message;
    window.setTimeout(() => this.stampRefresh(), 4000);
  }

  /** The stored review of a pull request of the selected repository, if it has one. */
  private storedReviewFor(number: number): PullReview | undefined {
    const repo = this.pulls.find((entry) => entry.projectId === this.selectedRepo) ?? this.pulls[0];
    return repo?.slug === undefined || repo.slug === null
      ? undefined
      : this.pullReview.reviews[`${repo.slug}#${number}`];
  }

  private renderPulls(): void {
    const repo = this.pulls.find((entry) => entry.projectId === this.selectedRepo) ?? this.pulls[0];
    const pull =
      repo === undefined || this.readingPull === null
        ? undefined
        : repo.pulls.find((entry) => entry.number === this.readingPull);
    const stored = pull === undefined ? undefined : this.storedReviewFor(pull.number);

    /*
     * The column exists only while a review is being read. A pull request that merged, or a review
     * removed from the list, puts it away by itself: a column describing a row that is gone would be
     * the stale view the old selection rules guarded against.
     */
    const overview = requireElement('pulls-overview');
    const reading = pull !== undefined && stored !== undefined;
    overview.hidden = !reading;
    requireElement('strip-panel-pulls').classList.toggle('pulls--detail', reading);
    if (pull !== undefined && stored !== undefined) {
      renderReviewOverview(
        overview,
        pull,
        stored,
        repo?.projectId ?? null,
        this.reviewBodies[`${stored.slug}#${stored.number}`] ?? '',
        {
          onOpenPull: (url) => void window.api.openExternal(url),
          onSubmit: (slug, number, event) => this.submitReview(slug, number, event),
          onReview: (projectId, number) => this.startReview({ kind: 'pull', projectId, number }),
          onDismiss: (slug, number) => void this.dismissReview(slug, number),
          onRetract: (slug, number) => this.retractReview(slug, number),
          onOpenWorkspace: (projectId, number) => void this.openPullWorkspace(projectId, number),
          onClose: () => {
            this.readingPull = null;
            this.renderPulls();
          },
        },
      );
      // `void`: the body is fetched once per review and the column repaints when it lands. Awaiting
      // it here would make every repaint wait on an IPC round trip for text most rows never show.
      void this.loadReviewBody(stored.slug, stored.number);
    } else {
      this.readingPull = null;
      clearChildren(overview);
    }

    renderPullList(
      {
        repos: requireElement('pulls-repos'),
        views: requireElement('pulls-views'),
        bar: requireElement('pulls-bar'),
        list: requireElement('pulls-list'),
      },
      this.pulls,
      this.selectedRepo,
      this.pullScope,
      this.tagPalette(),
      this.pullReview,
      this.autoRuns,
      {
        onReview: (target) => this.startReview(target),
        onRowMenu: (pull, x, y) => {
          const projectId = this.selectedRepo ?? this.pulls[0]?.projectId ?? null;
          showContextMenu(x, y, [
            ...this.pullReviewMenuItems(pull, projectId),
            {
              label: pull.isDraft ? 'Mark ready for review' : 'Convert to draft',
              hint: pull.isDraft
                ? 'gh pr ready: takes it out of draft, which is what asks the team to look at it'
                : 'gh pr ready --undo: puts it back to draft, so nobody is waiting on it',
              disabled: projectId === null,
              run: () => {
                if (projectId !== null) {
                  void this.setPullDraft(projectId, pull.number, !pull.isDraft);
                }
              },
            },
            /*
             * The way back from a pass that died with its tab.
             *
             * A gesture and never a rule: the phase is what stops the watcher looping, so nothing may
             * clear it automatically, but a tab closed by mistake would otherwise burn the pull
             * request for good and the first failure would be indistinguishable from a feature that
             * does not work. Same judgement that made `Run` a restart rather than a no-op.
             */
            {
              label: 'Run the feedback pass',
              hint:
                this.runFor(pull.number) === undefined
                  ? 'Only for a pull request an unattended run opened'
                  : 'Opens a session that treats the review comments, replies, and announces it once',
              disabled: this.runFor(pull.number) === undefined,
              run: () => {
                const record = this.runFor(pull.number);
                if (record !== undefined) {
                  void this.startFeedbackPass(record.ticketKey);
                }
              },
            },
            {
              label: `Open #${pull.number} on GitHub`,
              hint: pull.url,
              disabled: false,
              run: () => void window.api.openExternal(pull.url),
            },
            // The one thing a pull request is asked for outside this app: a link pasted in a chat.
            {
              label: 'Copy the link',
              hint: pull.url,
              disabled: false,
              run: () => {
                void window.api.writeClipboard(pull.url);
                this.stampMessage(`Copied the link to #${pull.number}`);
              },
            },
          ]);
        },
        onCancelReview: () => {
          void window.api.cancelPullReview().then((state) => {
            this.pullReview = state;
            this.renderPulls();
          });
        },
        // Same gesture as a click on a project row, and it goes through the same reuse path: seeing a
        // pull request usually means going to work on it.
        onNewTerminal: (projectId) => void this.openNewShellInProject(projectId),
        onOpenPull: (url) => void window.api.openExternal(url),
        onSelect: (projectId) => {
          this.selectedRepo = projectId;
          // The review being read belonged to the repository being left: keeping it would describe
          // a row nobody can see.
          this.readingPull = null;
          this.renderPulls();
        },
        onSelectScope: (scope) => {
          this.pullScope = scope;
          if (this.settings !== null) {
            this.settings = { ...this.settings, pullScope: scope };
          }
          // Local-only, like the strip heights: it is written from this window and echoing it back
          // would rebuild the list under the click that produced it.
          void window.api.updateSettings({ pullScope: scope });
          this.renderPulls();
        },
      },
    );
  }

  /* -------------------------------------------------------------------- git */

  private renderGit(): void {
    // Nothing is rebuilt under a drag: the element being dragged, or the one it is about to be dropped
    // on, would be replaced and the browser would cancel the drag. The drag's end repaints.
    if (this.gitDragging) {
      return;
    }
    renderGitPanel(
      {
        toolbar: requireElement('git-toolbar'),
        refs: requireElement('git-refs'),
        center: requireElement('git-center'),
        detail: requireElement('git-detail'),
      },
      this.gitPanelState(),
      this.gitPanelActions(),
    );
  }

  /**
   * The Git tab's state, as one object.
   *
   * Extracted because the menus need the very same snapshot as the panel: two places assembling it
   * would eventually disagree about, say, whether a write is in flight, and a menu would offer a
   * `Push` the panel has already disabled.
   */
  private gitPanelState(): GitPanelState {
    return {
      projects: this.projects,
      selectedProject: this.gitProject,
      repo: this.gitRepo,
      selection: this.gitSelection ?? { kind: 'wip' },
      detail: this.gitDetail,
      target: this.gitTarget,
      diff: this.gitDiff,
      scrollTop: this.gitScrollTop,
      collapsed: this.gitCollapsed,
      creating: this.gitCreating,
      message: this.gitMessage,
      amend: this.gitAmend,
      branchDraft: this.gitBranchDraft,
      stashDraft: this.gitStashDraft,
      stashUntracked: this.gitStashUntracked,
      tagTarget: this.gitTagTarget,
      tagDraft: this.gitTagDraft,
      tagMessage: this.gitTagMessage,
      remoteTags:
        this.gitProject === null ? null : (this.gitRemoteTags.get(this.gitProject) ?? null),
      busy: this.gitBusy,
      generating: this.gitGenerating,
      notice: this.gitNotice,
    };
  }

  private gitPanelActions(): GitPanelActions {
    return {
      onSelectProject: (projectId) => {
        if (projectId === this.gitProject) {
          return;
        }
        this.gitProject = projectId;
        // The selection, the diff and the drafts belong to the repository that was open, not to
        // this one: keeping a message typed for another project is how a commit ends up in the
        // wrong place.
        this.gitRepo = null;
        this.gitSelection = null;
        this.gitDetail = null;
        this.gitTarget = null;
        this.gitDiff = null;
        this.gitScrollTop = 0;
        this.gitCreating = null;
        this.gitMessage = '';
        this.gitAmend = false;
        this.gitBranchDraft = '';
        this.gitStashDraft = '';
        this.gitTagTarget = null;
        this.gitTagDraft = '';
        this.gitTagMessage = '';
        this.renderGit();
        void this.loadGit();
      },
      onSelect: (selection) => this.selectGit(selection),
      onOpenDiff: (target) => {
        this.gitTarget = target;
        this.gitDiff = null;
        this.renderGit();
        void this.loadGitDiff();
      },
      onCloseDiff: () => this.closeGitDiff(),
      onStage: (paths, staged) =>
        void this.runGitWrite(() => window.api.gitStage(this.requireGitProject(), paths, staged)),
      /*
       * The confirmation is **not** here: it is raised by the main process, on the window, before a
       * single file is touched. A cancel comes back as an ordinary failed write.
       */
      onDiscard: (paths) =>
        void this.runGitWrite(() => window.api.gitDiscard(this.requireGitProject(), paths)),
      /*
       * The Explorer's editor, not a second one. The tab is shown BEFORE the open, so the panel's
       * terminal is measured at the size the editor will keep.
       */
      onEditFile: (path, target) => {
        if (this.gitProject === null) {
          return;
        }
        if (target === 'panel') {
          this.strip?.select('explorer');
        }
        this.explorer?.edit(this.gitProject, path, target);
      },
      onCheckout: (ref) => void this.checkoutGitRef(ref),
      onCreating: (creating) => this.openGitForm(creating),
      onTagCommit: (sha) => {
        this.gitTagTarget = sha;
        this.openGitForm('tag');
      },
      onTagDraft: (value) => {
        this.gitTagDraft = value;
      },
      onTagMessage: (value) => {
        this.gitTagMessage = value;
      },
      onCreateTag: (push) => void this.createGitTag(push),
      onPushTag: (name) => void this.pushGitTag(name),
      onDeleteTag: (name) =>
        void this.runGitWrite(() => window.api.gitDeleteTag(this.requireGitProject(), name)),
      onCreateBranch: (name) => {
        void this.runGitWrite(async () => {
          const result = await window.api.gitCreateBranch(this.requireGitProject(), name, true);
          if (result.ok) {
            this.gitBranchDraft = '';
            this.gitCreating = null;
          }
          return result;
        });
      },
      onCommit: (push) => void this.commitGit(push),
      onMessage: (value) => {
        // Stored without a re-render: the textarea already shows it, and rebuilding the panel on
        // every keystroke would move the caret.
        this.gitMessage = value;
      },
      onGenerateMessage: () => void this.generateCommitMessage(),
      onAmend: (amend) => {
        // Arming the amend puts the message being replaced in the form, never over a draft already
        // typed. Disarming takes the pre-fill back out, and only the pre-fill.
        const head = this.gitRepo?.headMessage ?? '';
        if (amend && this.gitMessage.trim().length === 0) {
          this.gitMessage = head;
        } else if (!amend && this.gitMessage === head) {
          this.gitMessage = '';
        }
        this.gitAmend = amend;
        this.renderGit();
      },
      onBranchDraft: (value) => {
        this.gitBranchDraft = value;
      },
      onSync: (op) => void this.syncGit(op),
      onUndo: () => void this.undoGit(),
      onDrop: (source, x, y) => this.openMergeMenu(source, x, y),
      onDragging: (dragging) => {
        this.gitDragging = dragging;
        if (!dragging) {
          this.renderGit();
        }
      },
      onCherryPick: (sha, noCommit) =>
        void this.runGitWrite(() =>
          window.api.gitCherryPick(this.requireGitProject(), sha, noCommit),
        ),
      onSequencer: (op) =>
        void this.runGitWrite(() => window.api.gitSequencer(this.requireGitProject(), op)),
      onStashDraft: (value) => {
        this.gitStashDraft = value;
      },
      onStashUntracked: (include) => {
        this.gitStashUntracked = include;
        // Re-rendered, unlike a text draft: the switch changes the button's own label and enablement.
        this.renderGit();
      },
      onStashPush: () => {
        void this.runGitWrite(async () => {
          // The toolbar's button stashes the tracked changes under git's own message; the form of the
          // stashes panel is where a name and the untracked files are chosen.
          const fromForm = this.gitCreating === 'stash';
          const result = await window.api.gitStashPush(
            this.requireGitProject(),
            fromForm ? this.gitStashDraft : '',
            fromForm && this.gitStashUntracked,
          );
          if (result.ok && fromForm) {
            this.gitStashDraft = '';
            this.gitCreating = null;
          }
          return result;
        });
      },
      onStash: (stash, op) =>
        void this.runGitWrite(() => window.api.gitStash(this.requireGitProject(), stash.sha, op)),
      onCopy: (text) => void window.api.writeClipboard(text),
      onNewTerminal: (projectId) => void this.openNewShellInProject(projectId),
      onMenu: (x, y) => this.openGitMenu(x, y),
      onCommitMenu: (commit, x, y) => {
        if (this.gitRepo === null || this.gitRepo.error !== null) {
          return;
        }
        showContextMenu(
          x,
          y,
          buildCommitMenuItems(commit, this.gitRepo, this.gitPanelState(), this.gitPanelActions()),
        );
      },
      onStashMenu: (stash, x, y) => {
        showContextMenu(
          x,
          y,
          buildStashMenuItems(stash, this.gitPanelState(), this.gitPanelActions()),
        );
      },
      onChangeMenu: (change, x, y) => {
        showContextMenu(
          x,
          y,
          buildChangeMenuItems(change, this.gitPanelState(), this.gitPanelActions()),
        );
      },
      onRefMenu: (ref, x, y) => {
        if (this.gitRepo === null || this.gitRepo.error !== null) {
          return;
        }
        showContextMenu(
          x,
          y,
          buildRefMenuItems(
            ref,
            this.gitRepo,
            this.gitPanelState(),
            this.gitPanelActions(),
            (atX, atY) => this.openMergeMenu(ref, atX, atY),
            { x, y },
          ),
        );
      },
      onToggleSection: (key) => {
        if (this.gitCollapsed.has(key)) {
          this.gitCollapsed.delete(key);
        } else {
          this.gitCollapsed.add(key);
        }
        this.renderGit();
      },
      onScroll: (scrollTop) => {
        this.gitScrollTop = scrollTop;
      },
      onDismissNotice: () => {
        this.gitNotice = null;
        if (this.gitNoticeTimer !== null) {
          window.clearTimeout(this.gitNoticeTimer);
          this.gitNoticeTimer = null;
        }
        this.renderGit();
      },
      onEditing: (editing) => {
        this.gitEditing = editing;
      },
    };
  }

  /**
   * The repository's actions: sequencer, network, undo and a terminal.
   *
   * Rebuilt at each opening rather than held: the labels depend on live state (`Push` becomes
   * `Push and publish the branch` without an upstream) and a menu built once would eventually offer
   * the wrong one.
   */
  private openGitMenu(x: number, y: number): void {
    if (this.gitRepo === null || this.gitRepo.error !== null) {
      return;
    }
    showContextMenu(
      x,
      y,
      buildRepoMenuItems(this.gitRepo, this.gitPanelState(), this.gitPanelActions()),
    );
  }

  /**
   * The menu a branch dropped on the current one opens: what merging it would do, worded.
   *
   * A menu and not a write (decided on 2026-10-15): a merge changes the branch, so the drop is a
   * question and the menu is the answer, Escape being the way out. The Jira board's drop writes at
   * once, and that is a status field; this is history.
   */
  private openMergeMenu(source: GitRef, x: number, y: number): void {
    const repo = this.gitRepo;
    if (repo === null || repo.error !== null) {
      return;
    }
    const busy = this.gitBusy;
    showContextMenu(
      x,
      y,
      mergeOptionsFor(repo, source).map((option) => ({
        label: option.label,
        hint: option.hint,
        disabled: option.disabled || busy || option.mode === null,
        run: () => {
          if (option.mode !== null) {
            void this.mergeGit(source, option.mode);
          }
        },
      })),
    );
  }

  /**
   * Selects the working tree, a commit or a stash, and reads what the panel needs to describe it.
   *
   * Selecting also scrolls the graph to the row, but only as far as needed: a click on a ref in the
   * panel on the left lands on its commit, while a click on a row already on screen moves nothing.
   * An open diff is closed, since the reader has just asked about something else.
   */
  private selectGit(selection: GitSelection): void {
    this.gitSelection = selection;
    this.gitTarget = null;
    this.gitDiff = null;
    this.gitDetail = null;
    if (selection.kind === 'commit' && this.gitRepo !== null) {
      const sha = selection.sha;
      const index = graphEntries(this.gitRepo).findIndex(
        (entry) => entry.kind === 'commit' && entry.commit.sha === sha,
      );
      if (index !== -1) {
        const viewport =
          requireElement('git-center').querySelector('.git__graph')?.clientHeight ?? 0;
        if (viewport > 0) {
          this.gitScrollTop = scrollToReveal(this.gitScrollTop, viewport, GRAPH_ROW_HEIGHT, index);
        }
      }
    }
    this.renderGit();
    void this.loadGitDetail();
  }

  /**
   * Opens one of the refs panel's creation forms, or closes it with `null`.
   *
   * The form lives in its section, so a folded section is unfolded to show it. Its first field takes
   * the focus here, once: focusing it from the render would steal the focus back on every poll.
   */
  private openGitForm(creating: GitCreating): void {
    this.gitCreating = creating;
    if (creating === 'branch') {
      this.gitCollapsed.delete('local');
    } else if (creating === 'stash') {
      this.gitCollapsed.delete('stashes');
    } else if (creating === 'tag') {
      this.gitCollapsed.delete('tags');
    } else {
      this.gitTagTarget = null;
    }
    this.renderGit();
    if (creating !== null) {
      requireElement('git-refs').querySelector<HTMLInputElement>('.git__input')?.focus();
    }
  }

  /**
   * Creates the tag of the form, and with `push` lets the main process ask to push it.
   *
   * The form closes once the tag exists, whether or not the push that followed was confirmed: a
   * cancelled push leaves a local tag, which the `local` badge and the tag's own menu take from there.
   */
  private async createGitTag(push: boolean): Promise<void> {
    const projectId = this.requireGitProject();
    const sha = this.gitTagTarget;
    if (sha === null) {
      return;
    }
    const name = this.gitTagDraft.trim();
    await this.runGitWrite(async () => {
      const result = await window.api.gitCreateTag(projectId, name, sha, this.gitTagMessage, push);
      if (push) {
        this.showGitNotice({ projectId, ...result });
      }
      return result;
    });
    // Read off the repository just re-read rather than off the message: the tag exists or it does not.
    if (this.gitRepo?.refs.some((ref) => ref.kind === 'tag' && ref.name === name) === true) {
      this.gitTagDraft = '';
      this.gitTagMessage = '';
      this.openGitForm(null);
    }
    if (push) {
      await this.loadRemoteTags(projectId);
    }
  }

  /** Pushes one tag (the main process confirms first), then asks the remote what it has now. */
  private async pushGitTag(name: string): Promise<void> {
    const projectId = this.requireGitProject();
    await this.runGitWrite(async () => {
      const result = await window.api.gitPushTag(projectId, name);
      this.showGitNotice({ projectId, ...result });
      return result;
    });
    await this.loadRemoteTags(projectId);
  }

  /** Asks a repository's remote which tags it has, and repaints the badges with the answer. */
  private async loadRemoteTags(projectId: ProjectId): Promise<void> {
    this.gitRemoteTags.set(projectId, await window.api.gitRemoteTags(projectId));
    this.renderGit();
  }

  /** Back to the graph from a diff, where it was scrolled. */
  private closeGitDiff(): void {
    if (this.gitTarget === null) {
      return;
    }
    this.gitTarget = null;
    this.gitDiff = null;
    this.renderGit();
  }

  /**
   * Reads the selected repository, defaulting the selection to the first project.
   *
   * Skipped while a field has the focus: this runs on the git poll, so a refresh landing mid-sentence
   * would replace the textarea under the cursor. Exactly the guard the project table's rename uses.
   */
  /**
   * Starts a review run and keeps the tab live while it works.
   *
   * The invoke resolves only when the whole run is over, which is minutes; everything the user reads
   * in between arrives on `onPullReviewChanged`. Awaiting it is still what tells us the run ended,
   * including when it ended because it was stopped.
   */
  private startReview(target: PullReviewTarget): void {
    void window.api.runPullReview(target).then((state) => {
      this.pullReview = state;
      this.renderPulls();
    });
  }

  /**
   * Checks a pull request out and brings its tab forward.
   *
   * The tab is focused straight away, like the commit's: the worktree helper is the only thing that
   * will say git refused, and silence after clicking reads as success. The server it chains into
   * announces itself later, on the same notice line the Git tab's push uses.
   */
  private async openPullWorkspace(projectId: ProjectId, number: number): Promise<void> {
    const { terminalId, result } = await window.api.openPullWorkspace(projectId, number);
    this.stampMessage(result.message);
    if (terminalId !== null) {
      await this.focusTerminal(terminalId);
    }
  }

  /**
   * Fetches the body of one review, once.
   *
   * Cached by key and never refetched, because the body of a stored review does not change: a new
   * run replaces the review, and the cache is keyed on the pull request, so the next paint asks
   * again for a row whose review was replaced. Fetching it per repaint would put an IPC round trip
   * behind every keystroke in the list.
   */
  private async loadReviewBody(slug: string, number: number): Promise<void> {
    const key = `${slug}#${number}`;
    if (this.reviewBodies[key] !== undefined) {
      return;
    }
    // Marked as in flight before the await, or a burst of repaints would ask for the same body five
    // times before the first answer came back.
    this.reviewBodies[key] = '';
    const body = await window.api.pullReviewBody(slug, number);
    this.reviewBodies[key] = body;
    this.renderPulls();
  }

  /**
   * Moves a pull request between draft and ready.
   *
   * The poll is forced afterwards rather than waited for: it runs every three minutes, and a row
   * that still said `draft` for that long after the click would read as a command that did nothing.
   */
  private async setPullDraft(projectId: ProjectId, number: number, draft: boolean): Promise<void> {
    const result = await window.api.setPullDraft(projectId, number, draft);
    this.stampMessage(result.message);
    this.pulls = await window.api.refreshPulls();
    this.renderPulls();
  }

  /**
   * The review half of a pull request's menu: run it, read it, act on it.
   *
   * What the review column carried permanently until 2026-10-07, and still carries once opened. The
   * three GitHub writes appear only on a review that can be posted, as the column's buttons do: an
   * entry whose only outcome is a refusal is a trap. They are disabled, with the reason as the hint,
   * while writing is blocked, since the main process would refuse them for that reason anyway.
   */
  private pullReviewMenuItems(
    pull: PullRequest,
    projectId: ProjectId | null,
  ): { label: string; hint: string; disabled: boolean; run: () => void }[] {
    const stored = this.storedReviewFor(pull.number);
    const blocked = this.pullReview.writesBlocked;
    const items = [
      {
        label: stored === undefined ? `Review #${pull.number}` : `Review #${pull.number} again`,
        hint:
          stored === undefined
            ? 'Reads the patch and judges it. Minutes, and it posts nothing by itself unless it finds something blocking.'
            : 'Reads it again from scratch, whatever the stored verdict says.',
        disabled: projectId === null || this.pullReview.running,
        run: () => {
          if (projectId !== null) {
            this.startReview({ kind: 'pull', projectId, number: pull.number });
          }
        },
      },
      {
        label: 'Read the review',
        hint:
          stored === undefined
            ? 'Not reviewed yet.'
            : 'Opens the verdict and its findings beside the list.',
        disabled: stored === undefined,
        run: () => {
          this.readingPull = pull.number;
          this.renderPulls();
        },
      },
      {
        label: 'Open as a workspace',
        hint: 'Checks this pull request out in its own worktree and starts the dev server on a free port.',
        disabled: projectId === null,
        run: () => {
          if (projectId !== null) {
            void this.openPullWorkspace(projectId, pull.number);
          }
        },
      },
    ];
    if (stored !== undefined && stored.postable) {
      const write = (
        label: string,
        hint: string,
        event: 'APPROVE' | 'REQUEST_CHANGES' | 'COMMENT',
      ): (typeof items)[number] => ({
        label,
        hint: blocked ?? hint,
        disabled: blocked !== null,
        run: () => this.submitReview(stored.slug, stored.number, event),
      });
      items.push(
        write(
          'Approve',
          'Submits an approval on GitHub, under your name. Refused if the head has moved.',
          'APPROVE',
        ),
        write(
          'Request changes',
          "Posts the review's text and blocks the merge. Read the review shows the text.",
          'REQUEST_CHANGES',
        ),
        write(
          'Comment',
          "Posts the review's text without blocking the merge. Read the review shows the text.",
          'COMMENT',
        ),
      );
    }
    /*
     * Approving with no review of ours behind it, offered only where the review-backed `Approve`
     * above is not: two approve entries side by side would ask the reader which one is which. Absent
     * on a pull request GitHub would refuse (your own, a draft), like every write in this menu.
     */
    const reviewApproves = stored !== undefined && stored.postable && isReviewCurrent(stored, pull);
    const slug = this.pulls.find((entry) => entry.projectId === projectId)?.slug ?? null;
    if (!reviewApproves && !pull.isAuthor && !pull.isDraft && slug !== null) {
      items.push({
        label: 'Approve without the review',
        hint:
          blocked ??
          `Submits an approval under your name, pinned to ${pull.headSha.slice(0, 7)}, the commit this list shows. Refused if it has moved.`,
        disabled: blocked !== null,
        run: () => void this.approvePullDirectly(slug, pull),
      });
    }
    if (stored?.posted != null) {
      items.push({
        label: 'Retract on GitHub',
        hint: 'Dismisses the posted review and replaces its text. A submitted review cannot be deleted.',
        disabled: blocked !== null,
        run: () => this.retractReview(stored.slug, stored.number),
      });
    }
    if (stored !== undefined) {
      items.push({
        label: 'Remove the review from the list',
        hint: 'Local: the pull request is untouched and anything posted stays posted.',
        disabled: false,
        run: () => void this.dismissReview(stored.slug, stored.number),
      });
    }
    return items;
  }

  /**
   * Approves a pull request with no review behind it, then reads the list again so the review pill
   * says so at once rather than at the next poll, three minutes away.
   */
  private async approvePullDirectly(slug: string, pull: PullRequest): Promise<void> {
    const result = await window.api.approvePullDirectly(slug, pull.number, pull.headSha);
    this.stampMessage(result.message);
    if (result.ok) {
      this.pulls = await window.api.refreshPulls();
      this.renderPulls();
    }
  }

  /** Submits a review event. A refusal lands on the state's own error line, not in a dialog. */
  private submitReview(
    slug: string,
    number: number,
    event: 'APPROVE' | 'REQUEST_CHANGES' | 'COMMENT',
  ): void {
    void window.api.submitPullReview(slug, number, event).then((state) => {
      this.pullReview = state;
      this.renderPulls();
    });
  }

  private retractReview(slug: string, number: number): void {
    void window.api.retractPullReview(slug, number).then((state) => {
      this.pullReview = state;
      this.reviewBodies = {};
      this.renderPulls();
    });
  }

  private async dismissReview(slug: string, number: number): Promise<void> {
    this.pullReview = await window.api.dismissPullReview(slug, number);
    this.renderPulls();
  }

  /**
   * Re-reads every project's worktrees.
   *
   * Guarded like the table and the Git tab, which it was not until this tab grew fields. The read
   * itself is cheap to skip: it runs on the git poll and when the tab is shown, so the worst a skipped
   * one costs is a list ten seconds stale while a name is being typed.
   */
  private async loadWorktrees(): Promise<void> {
    if (this.worktreesEditing) {
      return;
    }
    return singleFlight(this.worktreesFlight, async () => {
      this.worktrees = await window.api.readWorktrees();
      this.renderWorktrees();
    });
  }

  /**
   * Runs one worktree life-cycle gesture, then brings its tab forward.
   *
   * Focused straight away like the branch and commit tabs, and here the reason is sharper: the helper
   * is the only thing that will say whether git refused, which junction it unlinked, or that it kept an
   * unmerged branch. A tab left behind the current one would turn a refusal into silence, and silence
   * after clicking `Remove` reads as success.
   *
   * The list is re-read after the tab is focused rather than before, and it is deliberately the only
   * refresh: the helper is still running at that point, so what this read catches is the state before
   * it finished. The git poll a few seconds later is what settles the row, and inventing a completion
   * signal here would mean this app deciding when a command it did not run is done.
   */
  private async runWorktreeCommand(projectId: ProjectId, command: WorktreeCommand): Promise<void> {
    const { terminalId, result } = await window.api.runWorktreeCommand(projectId, command);
    this.stampMessage(result.message);
    if (terminalId === null) {
      // In the log as well as on the strip: a refused command is the kind of thing you go looking for
      // afterwards, and the strip's message is gone by then.
      console.warn('[worktree]', result.message);
      return;
    }
    await this.focusTerminal(terminalId);
    await this.loadWorktrees();
  }

  /**
   * Reads the Git tab, at most one read at a time.
   *
   * Same guard as the worktree read and for the same reason: this is five child processes, its
   * triggers are a poll plus every button in the tab, and overlapping reads stacked those spawns
   * while racing each other to set `gitRepo`.
   */
  private async loadGit(): Promise<void> {
    return singleFlight(this.gitFlight, () => this.readGitTab());
  }

  private async readGitTab(): Promise<void> {
    if (this.gitEditing || this.gitDragging) {
      return;
    }
    this.gitProject ??= this.projects[0]?.id ?? null;
    const projectId = this.gitProject;
    if (projectId === null) {
      this.renderGit();
      return;
    }

    const repo = await window.api.gitState(projectId);
    // The repository changed while this read was in flight: its answer is about the one left behind.
    if (this.gitProject !== projectId) {
      return;
    }
    this.gitRepo = repo;

    // A diff about a file that has since been committed or reverted, or a stash that has been popped,
    // would describe something that no longer exists: back to the graph.
    const target = this.gitTarget;
    if (
      (target?.kind === 'file' &&
        !(repo?.changes.some((change) => change.path === target.path) ?? false)) ||
      (target?.kind === 'stash' && !(repo?.stashes.some((stash) => stash.sha === target.sha) ?? false))
    ) {
      this.gitTarget = null;
      this.gitDiff = null;
    }

    const previous = this.gitSelection;
    this.gitSelection = this.keptGitSelection(repo);
    const changed = JSON.stringify(previous) !== JSON.stringify(this.gitSelection);
    if (changed) {
      this.gitDetail = null;
    }
    this.renderGit();
    if (this.gitTarget !== null && this.gitDiff === null) {
      await this.loadGitDiff();
    }
    if (this.gitSelection.kind !== 'wip' && this.gitDetail === null) {
      await this.loadGitDetail();
    }
  }

  /**
   * The selection to keep after a read, or the default one.
   *
   * Kept while it still exists: a commit still in the graph, a stash still in the list. The working
   * tree is kept even once clean, as long as HEAD has not moved, because a commit made from the form
   * should land the reader on what they just committed, not on an empty panel: when HEAD moved and the
   * tree is clean, the selection follows HEAD. Otherwise the default: the working tree if there is
   * anything in it, HEAD if not.
   */
  private keptGitSelection(repo: GitRepoState | null): GitSelection {
    const current = this.gitSelection;
    if (repo === null || repo.error !== null) {
      return current ?? { kind: 'wip' };
    }
    if (current?.kind === 'stash' && repo.stashes.some((stash) => stash.sha === current.sha)) {
      return current;
    }
    // A commit selected from a ref beyond the graph is kept too: its detail is read by sha.
    if (current?.kind === 'commit' && current.sha.length > 0) {
      const known =
        repo.commits.some((commit) => commit.sha === current.sha) ||
        repo.refs.some((ref) => ref.sha === current.sha);
      if (known) {
        return current;
      }
    }
    if (current?.kind === 'wip' && (repo.changes.length > 0 || repo.headSha === null)) {
      return current;
    }
    return repo.changes.length > 0 || repo.headSha === null
      ? { kind: 'wip' }
      : { kind: 'commit', sha: repo.headSha };
  }

  /** Reads the message and files of the selected commit or stash, unless the selection moved on. */
  private async loadGitDetail(): Promise<void> {
    const projectId = this.gitProject;
    const selection = this.gitSelection;
    if (projectId === null || selection === null || selection.kind === 'wip') {
      return;
    }
    const detail = await window.api.gitCommitDetail(projectId, selection.sha);
    if (this.gitSelection === selection) {
      this.gitDetail = detail;
      this.renderGit();
    }
  }

  /**
   * Checks out a branch from a double-click or its menu.
   *
   * A local branch by its name; a remote one as the local branch following it, created with
   * `--track` when it does not exist yet. Nothing is stashed and nothing is forced, like the button it
   * replaced: local changes in the way make git refuse, and git names the files.
   */
  private async checkoutGitRef(ref: GitRef): Promise<void> {
    const projectId = this.requireGitProject();
    if (ref.kind === 'tag' || ref.current) {
      return;
    }
    await this.runGitWrite(() =>
      ref.kind === 'remote'
        ? window.api.gitCheckoutRemote(projectId, ref.ref)
        : window.api.gitCheckout(projectId, ref.name),
    );
  }

  /**
   * Undoes the last commit, then puts its message back in the form.
   *
   * The message is taken from the state read **before** the undo, the only moment it is still HEAD's;
   * it fills the form only when the form is empty, a draft being worth more than a pre-fill. With the
   * changes staged and the message back, committing again is a single click: that is what makes an
   * undo with no confirmation safe.
   */
  private async undoGit(): Promise<void> {
    const message = this.gitRepo?.headMessage ?? '';
    await this.runGitWrite(async () => {
      const result = await window.api.gitUndo(this.requireGitProject());
      if (result.ok) {
        this.gitAmend = false;
        if (this.gitMessage.trim().length === 0) {
          this.gitMessage = message;
        }
        this.gitSelection = { kind: 'wip' };
        this.gitDetail = null;
      }
      return result;
    });
  }

  /**
   * Merges a dropped branch, in a terminal tab brought forward.
   *
   * Brought forward for the reason the commit's tab is: a merge that stops on a conflict says so
   * there, and a tab left behind would turn that into silence. The repository is read again after,
   * which is what puts the `merge in progress` badge and its way out on screen when it stopped.
   */
  private async mergeGit(source: GitRef, mode: GitMergeMode): Promise<void> {
    const projectId = this.gitProject;
    if (projectId === null || this.gitBusy) {
      return;
    }
    this.gitBusy = true;
    this.renderGit();
    try {
      const { terminalId, result } = await window.api.gitMerge(projectId, source.ref, mode);
      this.stampMessage(result.message);
      if (terminalId === null) {
        this.showGitNotice({ projectId, ...result });
      } else {
        await this.focusTerminal(terminalId);
      }
    } finally {
      this.gitBusy = false;
      await this.loadGit();
    }
  }

  private async loadGitDiff(): Promise<void> {
    const projectId = this.gitProject;
    const target = this.gitTarget;
    if (projectId === null || target === null) {
      return;
    }
    const diff = await window.api.gitDiff(projectId, target);
    // Dropped when the selection moved on while this was in flight: a slow diff must not overwrite
    // the fast one the user asked for afterwards.
    if (this.gitTarget === target) {
      this.gitDiff = diff;
      this.renderGit();
    }
  }

  /**
   * Runs a git write, then re-reads.
   *
   * Every write goes through here so three things always happen together: the buttons are disabled
   * while it runs, the outcome is reported where the user is looking, and the state is re-read. A
   * checkout that succeeded but left the branch list showing the old branch is worse than one that
   * failed loudly.
   */
  private async runGitWrite(write: () => Promise<{ ok: boolean; message: string }>): Promise<void> {
    if (this.gitBusy) {
      return;
    }
    this.gitBusy = true;
    this.renderGit();
    try {
      const result = await write();
      this.stampMessage(result.message);
      if (!result.ok) {
        console.warn('[git]', result.message);
      }
    } finally {
      this.gitBusy = false;
      // The diff is dropped rather than kept: staging a file changes what `git diff` answers for it,
      // so the panel would otherwise show the previous answer next to the new checkbox.
      this.gitDiff = null;
      await this.loadGit();
    }
  }

  /**
   * Fetch, pull or push, and say what happened.
   *
   * The only three writes of the tab that show nothing for themselves: everything else repaints a
   * list that is already on screen, whereas a push that worked and a push that was refused look
   * exactly alike from here. The four-second stamp in the window header was the whole answer, at the
   * other end of the window from the button, which in use reads as a button that does nothing.
   */
  private async syncGit(op: GitSyncOp): Promise<void> {
    const projectId = this.requireGitProject();
    let fetched = false;
    await this.runGitWrite(async () => {
      const result = await window.api.gitSync(projectId, op);
      this.showGitNotice({ projectId, ...result });
      fetched = result.ok && op !== 'push';
      return result;
    });
    // Fetch and pull talk to the remote already: the moment to ask which tags it has, which git does
    // not track and the poll must not ask (a network call every ten seconds).
    if (fetched) {
      await this.loadRemoteTags(projectId);
    }
  }

  /**
   * Puts one line beside the branch, and takes it away again.
   *
   * A success goes after a few seconds: it confirms something you just asked for and then has nothing
   * left to say. A **failure stays**, because it is the one that must not be missed and the one whose
   * text you want on screen while deciding what to do about it; both are dismissable by clicking.
   *
   * The timer is held so a second write cannot have its line cleared by the first one's countdown,
   * which is exactly what happens when two pushes are a few seconds apart.
   */
  private showGitNotice(notice: GitNotice): void {
    this.gitNotice = notice;
    if (this.gitNoticeTimer !== null) {
      window.clearTimeout(this.gitNoticeTimer);
      this.gitNoticeTimer = null;
    }
    if (notice.ok) {
      this.gitNoticeTimer = window.setTimeout(() => {
        this.gitNotice = null;
        this.gitNoticeTimer = null;
        this.renderGit();
      }, GIT_NOTICE_MS);
    }
    this.renderGit();
  }

  /**
   * Commits, in a terminal tab.
   *
   * The tab is brought forward straight away: running the commit there is only worth anything if the
   * hook output is watched, and a commit tab created behind the current one would be invisible until
   * it had already finished.
   */
  private async commitGit(push: boolean): Promise<void> {
    const projectId = this.gitProject;
    if (projectId === null || this.gitBusy) {
      return;
    }
    this.gitBusy = true;
    this.renderGit();
    try {
      const { terminalId, result } = await window.api.gitCommit(
        projectId,
        this.gitMessage,
        this.gitAmend,
        push,
      );
      this.stampMessage(result.message);
      if (terminalId !== null) {
        // Cleared once handed over: the message now lives in the file git is reading, and leaving it
        // in the form invites committing it twice. The amend is disarmed with it — left armed, the
        // next commit would silently rewrite the one that was just made.
        this.gitMessage = '';
        this.gitAmend = false;
        await this.focusTerminal(terminalId);
      }
    } finally {
      this.gitBusy = false;
      await this.loadGit();
    }
  }

  /**
   * Asks Claude Code for a commit message and puts it in the field.
   *
   * It fills the form and nothing else. The commit stays the separate, deliberate click it already
   * was, because a button that generated *and* committed would write history from a diff nobody
   * re-read, and the whole value of a generated message is that it is a draft you correct.
   *
   * A minute is a long time in front of a form, so the panel re-renders immediately to show the button
   * in its `Generating…` state. The state is `gitGenerating` and not `gitBusy`: the run touches
   * nothing in the repository, and `gitBusy` would grey out the very textarea the answer is headed
   * for, which is also still worth typing in while the run works.
   *
   * `renderGit` and not `loadGit` at the end: nothing about the repository changed, so re-reading its
   * status would be work for nothing, and the poll's own refresh would take the fresh message away
   * with it. `gitEditing` protects the field from that poll only while it has focus, which it does not
   * during a click on a button.
   */
  private async generateCommitMessage(): Promise<void> {
    const projectId = this.gitProject;
    if (projectId === null || this.gitGenerating || this.gitBusy) {
      return;
    }
    this.gitGenerating = true;
    this.renderGit();
    try {
      const generated = await window.api.gitGenerateMessage(projectId, this.gitAmend);
      if (generated.ok) {
        this.gitMessage = generated.message;
        this.stampMessage('Commit message generated');
      } else {
        // Reported and the draft left alone. The failures here are ordinary (nothing staged, Claude
        // Code not on the PATH, a run that timed out), and each of them names what to do next.
        this.stampMessage(generated.error ?? 'The commit message could not be generated');
      }
    } finally {
      this.gitGenerating = false;
      this.renderGit();
    }
  }

  /**
   * The selected project, for the write paths.
   *
   * They are only reachable from a rendered panel, which cannot exist without a selection, so an
   * empty string here would be a programming error rather than a state to handle: the main process
   * answers "projet introuvable" and it shows up in the status line.
   */
  private requireGitProject(): ProjectId {
    return this.gitProject ?? '';
  }

  private stampRefresh(): void {
    requireElement('last-refresh').textContent = `updated ${new Date().toLocaleTimeString('en-GB', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })}`;
  }

  /* --------------------------------------------------------------- actions */

  /** Runs one of a project's actions and brings its tab forward. */
  private async runAction(projectId: ProjectId, actionId: string): Promise<void> {
    const terminalId = await window.api.runAction(projectId, actionId);
    if (terminalId !== null) {
      await this.focusTerminal(terminalId);
    }
  }

  /** Restarts the configured action behind a Watch/Server session from its tab or card. */
  private async rerunSession(session: TerminalSession): Promise<void> {
    if (!canRerunSession(session) || this.rerunning.has(session.id)) {
      return;
    }
    this.rerunning.add(session.id);
    try {
      await this.runAction(session.projectId, session.actionId);
    } catch (error: unknown) {
      console.error('[terminal] could not rerun the Watch/Server:', error);
      this.stampMessage('Could not rerun the Watch/Server, see the console');
    } finally {
      this.rerunning.delete(session.id);
    }
  }

  /**
   * Stops the project's server action.
   *
   * One call naming the project, no session hunting here. The renderer used to look up the server
   * action and then the session carrying its id, and both hops returned nothing without a word when
   * the two sides disagreed about the shape of a session: `Stop` became a button that did nothing.
   * The main process holds the sessions and the roles, so it answers the question.
   */
  private async stopProject(projectId: ProjectId): Promise<void> {
    const stopped = await window.api.stopProjectServer(projectId);
    if (!stopped) {
      console.warn(`[stop] nothing to stop for ${projectId}`);
    }
  }

  /**
   * Opens a shell for a split, in the directory of the pane being divided.
   *
   * Deliberately not routed through `focusTerminal`: that one gives the new session the focused pane,
   * which is exactly what a split must not do. The pane is added beside it instead.
   */
  private async splitShell(cwd: string, direction: 'columns' | 'rows'): Promise<void> {
    const preferred = this.settings?.defaultShellProfileId ?? '';
    const profile = this.profiles.find((entry) => entry.id === preferred) ?? this.profiles[0];
    if (profile === undefined) {
      return;
    }
    const terminalId = await window.api.openShell({ profileId: profile.id, cwd });
    if (terminalId !== null) {
      this.terminal?.addPane(terminalId, direction);
      await this.replayBuffer(terminalId);
    }
  }

  /**
   * Starts the configured coding agent in a tab.
   *
   * Everything about where it runs and what it runs is decided in the main process, from the
   * settings: the renderer holds no opinion about which binary an agent is. It focuses the new tab
   * for the same reason opening a shell does, a tab you cannot see having no use.
   */
  private async openAgent(): Promise<void> {
    const { terminalId, message } = await window.api.openAgentSession();
    if (message.length > 0) {
      this.stampMessage(message);
    }
    if (terminalId !== null) {
      await this.focusTerminal(terminalId);
    }
  }

  private async openShell(profileId: string): Promise<void> {
    const terminalId = await window.api.openShell({ profileId });
    if (terminalId !== null) {
      await this.focusTerminal(terminalId);
    }
  }

  /**
   * Opens the repository's shell, or brings back the one already open there.
   *
   * Triggered by a click anywhere on the row. The main process resolves the project, the profile and
   * the existing tab: doing it here meant three lookups the renderer had no authority over, and reuse
   * could not be decided at all.
   */
  private async openShellInProject(projectId: ProjectId): Promise<void> {
    const terminalId = await window.api.openProjectShell(projectId);
    if (terminalId !== null) {
      await this.focusTerminal(terminalId);
    }
  }

  /**
   * Opens a new shell in a project's folder, without reusing anything.
   *
   * The `Terminal` button, as opposed to the row click above. It goes through `openShell` rather than
   * `openProjectShell` precisely because that one spawns unconditionally and tags the tab with no
   * `projectId`: the row keeps its own single shell, and these extra tabs are free shells that no
   * configuration change can close behind your back.
   */
  private async openNewShellInProject(projectId: ProjectId): Promise<void> {
    const project = this.projects.find((entry) => entry.id === projectId);
    if (project === undefined) {
      return;
    }
    const terminalId = await window.api.openShell({
      // The profile the bare "new tab" click uses, so the button and the `+` agree on the shell.
      profileId: this.settings?.defaultShellProfileId ?? '',
      cwd: project.path,
      title: project.label,
    });
    if (terminalId !== null) {
      await this.focusTerminal(terminalId);
    }
  }

  /**
   * Opens a new shell in any folder, for the Worktrees tab.
   *
   * The same call as the project `Terminal` button, with the path coming from a row instead of from the
   * project list. It has to be a bare `openShell`: `openProjectShell` resolves a **project**, and a
   * worktree is not one, so the reuse it offers has nothing here to key on. The tab is therefore named
   * after the worktree's folder, which is what tells two tabs on the same clone apart.
   */
  private async openShellInPath(path: string, title: string): Promise<void> {
    const terminalId = await window.api.openShell({
      profileId: this.settings?.defaultShellProfileId ?? '',
      cwd: path,
      title,
    });
    if (terminalId !== null) {
      await this.focusTerminal(terminalId);
    }
  }

  /**
   * Renames a project.
   *
   * Only the label changes; the id stays derived from the folder, which is what keeps a running
   * terminal attached to the row it belongs to.
   */
  private async renameProject(projectId: ProjectId, label: string): Promise<void> {
    if (this.settings === null) {
      return;
    }
    // No explicit reload: saving makes the main process rebuild and broadcast, and the handler for
    // that event refreshes the view.
    await window.api.saveProjects(
      this.settings.projects.map((project) =>
        project.id === projectId ? { ...project, label } : project,
      ),
    );
  }

  /**
   * Rewrites one project's tags, through the same channel as a rename.
   *
   * One method for adding and removing, taking the change as a function: both are a save of the whole
   * project list, and the difference between them is one call in `shared/project-tags.ts`, which is
   * where the rules on a tag list live. Nothing is painted optimistically, for the reason the reorder
   * gives: the main process answers with what it saved and broadcasts the rows, so a chip on screen
   * always exists on disk.
   *
   * A save that changes nothing (a duplicate tag, a cap reached) is **not** sent. It would be
   * harmless, the store sanitising it back to the same list, but it would still rebuild the table and
   * make a refused gesture look like an accepted one.
   */
  private async retagProject(
    projectId: ProjectId,
    change: (tags: readonly string[]) => string[],
  ): Promise<void> {
    if (this.settings === null) {
      return;
    }
    const target = this.settings.projects.find((project) => project.id === projectId);
    if (target === undefined) {
      return;
    }
    const tags = change(target.tags);
    if (tags.length === target.tags.length && tags.every((tag, at) => tag === target.tags[at])) {
      return;
    }
    await window.api.saveProjects(
      this.settings.projects.map((project) =>
        project.id === projectId ? { ...project, tags } : project,
      ),
    );
  }

  /**
   * Repaints one tag, everywhere it appears.
   *
   * Goes through `updateSettings` and not `saveProjects`, because the colour is not on the project:
   * the map is keyed by the tag, so one write repaints every row carrying that word. That patch is
   * broadcast, deliberately, so the settings window's own palette follows without being told.
   */
  private async recolorTag(tag: string, color: TagColor): Promise<void> {
    if (this.settings === null) {
      return;
    }
    await window.api.updateSettings({
      tagColors: withTagColor(this.settings.tagColors, tag, color),
    });
  }

  /**
   * Commits a new order for the table.
   *
   * Saved through the same channel as a rename, because it is the same kind of change: the stored
   * `projects` array **is** the display order, so there is no sort key to keep anywhere and the new
   * order reaches the settings window and the new-tab menu on its own.
   *
   * Nothing optimistic is painted. The main process answers with the saved settings and broadcasts the
   * rows, so the order on screen is always the order on disk; a drop the store refused would otherwise
   * leave the table showing something nobody holds.
   */
  private async reorderProjects(moved: ProjectId, before: ProjectId | null): Promise<void> {
    if (this.settings === null) {
      return;
    }
    await window.api.saveProjects(moveProject(this.settings.projects, moved, before));
  }

  /**
   * Adds a project straight from the main view.
   *
   * A folder is all the dashboard needs: the type and the port come from the repository's own
   * `package.json`, so the fast path is a picker rather than the settings window. The entry itself is
   * built by the main process, which is the single definition of what a new project looks like.
   */
  private async addProject(): Promise<void> {
    const picked = await window.api.pickFolder('Project folder to add');
    if (picked === null || this.settings === null) {
      return;
    }

    const config = await window.api.buildProjectConfig(picked);
    if (this.settings.projects.some((project) => project.id === config.id)) {
      // Already watched: switching to its terminal is more useful than a duplicate row.
      void this.openShellInProject(config.id);
      return;
    }

    await window.api.saveProjects([...this.settings.projects, config]);
  }

  private async focusTerminal(terminalId: string): Promise<void> {
    if (this.boardMode) {
      await this.showBoardPreview(terminalId);
      return;
    }
    this.terminal?.select(terminalId);
    await this.replayBuffer(terminalId);
  }

  /**
   * Replays what a session printed before its view existed, once and only once.
   *
   * A tab can collect output long before it is ever displayed, and a view created on first display
   * would otherwise start empty and lose everything the process had already said.
   */
  private async replayBuffer(terminalId: string): Promise<void> {
    if (this.replayed.has(terminalId)) {
      return;
    }
    this.replayed.add(terminalId);
    const buffer = await window.api.readPtyBuffer(terminalId);
    if (buffer.length > 0) {
      this.terminal?.reset(terminalId, buffer);
    }
  }

  /* ----------------------------------------------------------------- chrome */

  private bindChrome(): void {
    requireElement<HTMLButtonElement>('refresh-button').addEventListener('click', () => {
      // Refreshes whichever view is on screen: on the pull request tab, the project poll is not what the
      // button is being pressed for.
      if (this.strip?.active === 'pulls') {
        void window.api.refreshPulls().then((repos) => {
          this.pulls = repos;
          this.renderPulls();
          this.stampRefresh();
        });
        return;
      }
      if (this.strip?.active === 'today') {
        void this.refreshToday().then(() => this.stampRefresh());
        return;
      }
      if (this.strip?.active === 'jira') {
        void window.api.refreshJira().then((state) => {
          this.jira = state;
          this.renderJira();
          this.stampRefresh();
        });
        return;
      }
      if (this.strip?.active === 'git') {
        // The diff goes with it: the file may well have changed since it was read, and refreshing
        // everything except the pane being looked at is the wrong half.
        this.gitDiff = null;
        void this.loadGit().then(() => this.stampRefresh());
        return;
      }
      void window.api.refreshNow().then((rows) => {
        this.rows = rows;
        this.renderTable();
        this.stampRefresh();
      });
    });

    requireElement<HTMLButtonElement>('theme-button').addEventListener('click', () => {
      void this.cycleTheme();
    });

    requireElement<HTMLButtonElement>('terminal-board-button').addEventListener('click', () => {
      this.setBoardMode(!this.boardMode);
    });

    /*
     * App-wide shortcuts are captured before xterm can turn them into terminal input.
     *
     * The resolver is pure and tested; this listener only performs the resulting gestures.
     * Holding a chord never repeats an action because `appShortcut` refuses repeated keydowns.
     */
    document.addEventListener(
      'keydown',
      (event) => {
        const shortcut = appShortcut(event);
        if (shortcut === null) {
          return;
        }
        if (shortcut === 'toggle-terminal-note') {
          /*
           * Cards mode still shows the selected session through TerminalPane: it is the preview on
           * the right, including its note panel. The first Cards implementation toggled the note
           * drawn inside the card instead, so the panel beside it did not move at all. Route both
           * surfaces through the pane, but refuse the chord in Cards until a card is previewed.
           */
          const toggled =
            this.boardMode && this.boardPreviewId === null
              ? false
              : this.terminal?.toggleActiveNote();
          if (toggled === true) {
            event.preventDefault();
          }
          return;
        }
        if (shortcut === 'new-board-group') {
          // Frames exist on the canvas only: in Tabs the chord is declined and reaches the shell.
          if (this.boardMode && this.board !== null) {
            event.preventDefault();
            this.board.createGroupWith(this.boardPreviewId);
          }
          return;
        }
        event.preventDefault();
        if (shortcut === 'new-terminal') {
          this.openDefaultShell().catch((error: unknown) => {
            console.error('[terminal] could not open the default shell:', error);
            this.stampMessage('Could not open a terminal, see the console');
          });
          return;
        }
        if (shortcut === 'toggle-terminal-view') {
          this.setBoardMode(!this.boardMode);
          return;
        }
        this.openAgent().catch((error: unknown) => {
          console.error('[agent] could not open a session:', error);
          this.stampMessage('Could not start the agent, see the console');
        });
      },
      true,
    );

    const gridButton = requireElement<HTMLButtonElement>('terminal-grid-button');
    gridButton.addEventListener('click', () => {
      const box = gridButton.getBoundingClientRect();
      const current = this.terminal?.columns ?? PANE_COLUMNS_AUTO;
      showContextMenu(
        box.left,
        box.bottom + 4,
        PANE_COLUMN_CHOICES.map((choice) => ({
          label: choice.label,
          hint: choice.hint,
          // The current shape is offered too, and disabled, rather than dropped from the list: a
          // menu of four entries that silently becomes three is a menu whose items move under the
          // pointer, and the disabled row is also how the menu says which shape is on screen.
          disabled: choice.columns === current,
          run: () => this.setTerminalColumns(choice.columns),
        })),
      );
    });

    requireElement<HTMLButtonElement>('add-project').addEventListener('click', () => {
      void this.addProject();
    });

    requireElement<HTMLButtonElement>('settings-button').addEventListener('click', () => {
      void window.api.openSettings();
    });

    /*
     * Settings now change from another window, so this event is the only signal that anything moved.
     * The whole view is rebuilt from it rather than patching the local copy: the project list, the
     * table and the new-tab menu all derive from settings, and guessing which ones changed is how
     * they drift apart.
     */
    window.api.onSettingsChanged((settings) => {
      const folderMoved = settings.localTicketsDir !== this.settings?.localTicketsDir;
      this.settings = settings;
      void this.reloadAfterSettings();
      this.renderToday();
      // A folder changed in the settings window is a different set of tickets.
      if (folderMoved) {
        void this.loadLocalTickets();
      }
    });
  }

  /**
   * The strip: its two tabs and its resizer, which share one state.
   *
   * The height is written to the key of the **active** tab, and applied again on every tab change. One
   * resizer for both, because there is only ever one strip: a second instance would fight the first over
   * the same element.
   */
  private bindStrip(settings: AppSettings): void {
    this.resizer = attachPaneResizer({
      handle: requireElement('projects-resizer'),
      pane: requireElement('projects-pane'),
      initialHeight: heightOf(settings, settings.activeStrip),
      onResize: () => this.terminal?.refit(),
      onCommit: (height) => {
        const rounded = Math.round(height);
        const key = heightKeyOf(this.strip?.active ?? 'projects');
        if (this.settings !== null) {
          this.settings = { ...this.settings, [key]: rounded };
        }
        void window.api.updateSettings({ [key]: rounded });
      },
    });

    this.decisionsPanel = new DecisionsPanel(requireElement('strip-panel-decisions'), {
      onAnswer: (id, text) => window.api.answerDecision(id, text),
      onDismiss: (id) => window.api.dismissDecision(id),
      onOpenTab: (terminalId) => void this.focusTerminal(terminalId),
      onOpenUrl: (url) => void window.api.openExternal(url),
    });

    this.strip = new StripTabs({
      onChange: (tab) => {
        // Picking a tab while the strip is folded means "show me that one", not "switch an invisible
        // panel". The gesture is the whole way back, which is why the tab row never folds with it.
        if (this.stripCollapsed) {
          this.applyStripCollapsed(false);
        } else if (this.settings !== null) {
          this.resizer?.setHeight(heightOf(this.settings, tab));
        }
        void window.api.updateSettings({ activeStrip: tab });
        // Nothing is read for the Git tab while it is hidden, so showing it is the moment to read.
        // The stored column width goes back on here too: the splitter cannot measure a `display: none`
        // panel, so this is the first instant its value can actually be honoured.
        // The local tickets are files anybody may have edited since: shown is when to read them.
        if (tab === 'jira') {
          void this.loadLocalTickets();
        }
        if (tab === 'today') {
          this.showToday();
        }
        // Two files on disk that change when an agent runs, so the tab being shown is exactly
        // when the answer can have changed and somebody is there to read it. No monitor, the
        // rule the Git and Worktrees tabs already follow.
        // Read once on show, then kept current by the main process broadcast.
        if (tab === 'automations') {
          void this.loadAutomations();
        }
        if (tab === 'vault') {
          void this.loadVault();
        }
        // Read off disk when shown and after every change, never polled: these files change when
        // somebody edits them, and the tab being opened is when the answer is wanted.
        if (tab === 'extensions') {
          void this.extensions?.load();
        }
        // Same rule: a folder is read when it is looked at, so a file created meanwhile is there.
        if (tab === 'explorer') {
          void this.explorer?.load();
        }
        // Leaving the Vault tab takes any revealed value off the screen with it: the risk a reveal
        // carries is not the click, it is the value still being there afterwards.
        if (tab !== 'vault' && isRevealing()) {
          hideCurrentReveal();
        }
        if (tab === 'git') {
          this.gitSplitter?.setWidth(this.settings?.gitDetailWidth ?? DEFAULT_GIT_DETAIL_WIDTH);
          void this.loadGit();
        }
        // The cards are already live; shown is when their ages are worth recomputing.
        if (tab === 'decisions') {
          this.renderDecisions();
        }
        // And the same for the worktrees, which are read when shown and then on the git poll. A stale
        // list here is worse than a slow one: the whole point is knowing which checkout holds work.
        if (tab === 'worktrees') {
          void this.loadWorktrees();
        }
        // The terminal's geometry changed with the strip's: without this its pty keeps the old size.
        this.terminal?.refit();
      },
      // The open tab clicked again folds the strip, and unfolds it once folded.
      onReselect: () => this.applyStripCollapsed(!this.stripCollapsed),
    });
    this.strip.adopt(settings.activeStrip);

    /*
     * The Git tab's own separator, inside the strip rather than at the edge of the window.
     *
     * Attached once, here, next to the strip's other resizer: both are geometry of the same pane. The
     * terminal is **not** refitted on this one, unlike the two others, and that is not an oversight —
     * this separator moves a boundary *inside* the strip, so the terminal's box does not change.
     */
    this.gitSplitter = attachGitSplitter({
      handle: requireElement('git-resizer'),
      panel: requireElement('strip-panel-git'),
      center: requireElement('git-center'),
      detail: requireElement('git-detail'),
      initialWidth: settings.gitDetailWidth,
      onCommit: (width) => {
        const rounded = Math.round(width);
        if (this.settings !== null) {
          this.settings = { ...this.settings, gitDetailWidth: rounded };
        }
        void window.api.updateSettings({ gitDetailWidth: rounded });
      },
    });

    /*
     * Escape closes a diff and brings the graph back, the way `← Graph` does.
     *
     * On the document, because a click on a file row leaves the focus on the body, where a listener on
     * the panel never hears the key. Guarded three ways so it takes Escape from nobody else: only while
     * the Git tab is showing a diff, and never from a field, which covers the commit message and the
     * terminal (xterm reads its keys through a textarea).
     */
    document.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || this.strip?.active !== 'git' || this.gitTarget === null) {
        return;
      }
      if (event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLInputElement) {
        return;
      }
      event.preventDefault();
      this.closeGitDiff();
    });

    requireElement<HTMLButtonElement>('strip-collapse').addEventListener('click', () => {
      this.applyStripCollapsed(!this.stripCollapsed);
    });

    /*
     * Double-clicking the tab row folds and unfolds it, the way double-clicking a title bar maximises
     * a window. The chevron stays: this is the gesture you find by accident once you know the app, not
     * the one that has to be discoverable.
     *
     * `hitsInteractive` is what keeps it from firing on the tabs and on `+ Project`, which is not a
     * detail: without it, double-clicking "Jira" would select that tab *and* fold the panel it was
     * asking to see. No `preventDefault` needed against text selection, the body being
     * `user-select: none` everywhere but the terminal surface and the note editor.
     */
    requireElement('projects-header').addEventListener('dblclick', (event) => {
      if (hitsInteractive(event)) {
        return;
      }
      this.applyStripCollapsed(!this.stripCollapsed);
    });

    /*
     * `Alt+Shift+A`, the same chord family as the terminal's `{d,b,w}` and the notes' `n`, for the
     * same reasons: capture phase, since a focused xterm would swallow it; `Alt+Shift` rather than
     * `Ctrl+Alt`, which is AltGr on a Swiss French layout; a letter rather than a digit; and a guard
     * on `event.repeat`, without which holding the keys folds and unfolds dozens of times.
     */
    document.addEventListener(
      'keydown',
      (event) => {
        if (
          event.repeat ||
          !event.altKey ||
          !event.shiftKey ||
          event.ctrlKey ||
          event.metaKey ||
          event.code !== 'KeyA'
        ) {
          return;
        }
        event.preventDefault();
        this.applyStripCollapsed(!this.stripCollapsed);
      },
      true,
    );

    this.applyStripCollapsed(settings.stripCollapsed, { persist: false });
  }

  /**
   * Folds the top strip down to its tab row, or unfolds it.
   *
   * The height set by `attachPaneResizer` has to be **cleared**, not overridden: it is an inline
   * pixel value on the pane, and a class alone cannot beat it. Unfolding puts it back through the
   * resizer rather than by hand, so the stored height goes through the same clamp it always does.
   *
   * The terminal is refitted at the end because its geometry just changed while the *window* did not,
   * so the `resize` listener inside `TerminalPane` never fires. Same reason as the notes panel.
   */
  private applyStripCollapsed(collapsed: boolean, options: { persist?: boolean } = {}): void {
    this.stripCollapsed = collapsed;
    const pane = requireElement('projects-pane');
    pane.classList.toggle('projects--collapsed', collapsed);
    // The separator has nothing left to resize once the strip is folded, and dragging it would fight
    // the fold by writing a height straight back onto the pane.
    requireElement('projects-resizer').hidden = collapsed;

    const button = requireElement<HTMLButtonElement>('strip-collapse');
    button.setAttribute('aria-expanded', String(!collapsed));
    button.title = collapsed ? 'Unfold the strip (Alt+Shift+A)' : 'Fold the strip (Alt+Shift+A)';
    button.setAttribute('aria-label', collapsed ? 'Unfold the strip' : 'Fold the strip');

    if (collapsed) {
      pane.style.height = '';
    } else if (this.settings !== null) {
      this.resizer?.setHeight(heightOf(this.settings, this.strip?.active ?? 'projects'));
    }

    if (options.persist !== false) {
      if (this.settings !== null) {
        this.settings = { ...this.settings, stripCollapsed: collapsed };
      }
      void window.api.updateSettings({ stripCollapsed: collapsed });
    }
    this.terminal?.refit();
  }

  /* ------------------------------------------------------------------ theme */

  private applyTheme(state: ThemeState): void {
    this.theme = state;
    document.documentElement.dataset.theme = state.resolved;
    this.terminal?.setTheme(state.resolved);
    this.explorer?.setTheme(state.resolved);
    this.renderThemeIcon();
  }

  private async cycleTheme(): Promise<void> {
    this.applyTheme(await window.api.setThemeMode(nextThemeMode(this.theme.mode)));
  }

  private renderThemeIcon(): void {
    const button = requireElement<HTMLButtonElement>('theme-button');
    button.title = `Theme: ${describeThemeMode(this.theme.mode)}`;

    const icon = document.getElementById('theme-icon');
    if (icon === null) {
      return;
    }
    icon.replaceChildren();
    const spec = THEME_ICONS[this.theme.mode];
    const shape = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    shape.setAttribute('d', spec.path);
    if (spec.paint === 'stroke') {
      shape.setAttribute('fill', 'none');
      shape.setAttribute('stroke', 'currentColor');
      shape.setAttribute('stroke-width', '1.4');
      shape.setAttribute('stroke-linecap', 'round');
    } else {
      shape.setAttribute('fill', 'currentColor');
    }
    icon.append(shape);
  }
}

/**
 * Sun for light, moon for dark, half-filled disc for "follow the system".
 *
 * The sun is strokes, because its rays are lines a fill cannot express; the others are solid.
 */
const THEME_ICONS: Record<ThemeMode, { path: string; paint: 'fill' | 'stroke' }> = {
  light: {
    path: 'M8 10.6a2.6 2.6 0 1 0 0-5.2 2.6 2.6 0 0 0 0 5.2zM8 3.3V1.6M8 14.4v-1.7M3.5 8H1.8M14.2 8h-1.7M4.8 4.8 3.6 3.6M12.4 12.4l-1.2-1.2M11.2 4.8l1.2-1.2M4.8 11.2l-1.2 1.2',
    paint: 'stroke',
  },
  dark: { path: 'M9.4 1.9a6.2 6.2 0 1 0 4.7 8.9A5 5 0 0 1 9.4 1.9z', paint: 'fill' },
  system: {
    path: 'M8 1.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zm0 1.6v9.8a4.9 4.9 0 0 1 0-9.8z',
    paint: 'fill',
  },
};

/**
 * Fallback width of the Git tab's detail panel.
 *
 * Only reached if the settings have not loaded, which is a state the panel can technically be in; it
 * matches the CSS fallback in `.git` so the two cannot disagree about the first paint.
 */
const DEFAULT_GIT_DETAIL_WIDTH = 320;

/**
 * How long a successful fetch / pull / push stays beside the branch.
 *
 * Longer than the window header's four-second stamp, which is what this replaces: that line was
 * competing with the refresh clock in a corner, whereas this one sits where the reader is already
 * looking and can afford to be read rather than caught. A failure is not on this timer at all.
 */
const GIT_NOTICE_MS = 8000;

/** Remembered height of one strip tab. */
/**
 * Puts the running build's version in the two places that answer "which one am I looking at".
 *
 * **The window title as well as the label**, and the title is the load-bearing half: three builds of
 * this app can be installed side by side (the installer, the portable, an unpacked zip), they are
 * identical on screen, and the question is usually asked about a window that is not even in front.
 * A title carries into the taskbar and the alt-tab list, where a label inside the page cannot go.
 *
 * Written from the renderer rather than through `setTitle` in the main process, because Electron
 * hands the window whatever the document's title becomes on load: setting it there would be a value
 * the page then overwrites, which is the sort of fight that only shows up as an intermittent bug.
 *
 * The label says `v5.5.0` and the tooltip spells out the product name with it: the strip is read at a
 * glance, and a bare number in a corner is only ambiguous until you hover it.
 */
/**
 * The newer release, as a button that downloads its installer, or nothing.
 *
 * The installer and not the zip: it is the one that also installs the Start Menu shortcut Windows
 * toasts need, and it updates in place.
 */
function applyUpdate(notice: UpdateNotice | null): void {
  const button = requireElement<HTMLButtonElement>('update-button');
  button.hidden = notice === null;
  if (notice === null) {
    return;
  }
  button.textContent = `Version ${notice.version} is available`;
  button.title = `Downloads the installer of ${notice.version}. Run it to update in place.`;
  button.onclick = () => void window.api.openExternal(notice.download);
}

/**
 * The agent tabs of the previous run that did not come back, said in the top bar until clicked.
 *
 * The reasons used to reach the main process's console only, which an installed build never shows:
 * a tab simply failed to return, and nothing on screen said why. A pill like the Git tab's notice,
 * the label for the count and the tooltip for the reasons, one per line after the tab's title.
 */
function applyAgentsNotReopened(entries: readonly AgentNotReopened[]): void {
  const notice = requireElement<HTMLButtonElement>('agents-notice');
  notice.hidden = entries.length === 0;
  if (entries.length === 0) {
    return;
  }
  const count = entries.length;
  notice.replaceChildren(
    createElement('span', { className: 'pill__dot' }),
    document.createTextNode(`${String(count)} agent tab${count === 1 ? '' : 's'} not reopened`),
  );
  notice.title = `${entries.map((entry) => `${entry.title}: ${entry.reason}`).join('\n')}\n\nClick to dismiss`;
  notice.onclick = () => {
    notice.hidden = true;
  };
}

/** The window title before any count is put in front of it; set once, from the bootstrap. */
let baseTitle = 'Oxum Dev Dashboard';

function applyVersion(version: string): void {
  const label = requireElement('app-version');
  label.textContent = `v${version}`;
  label.title = `Oxum Dev Dashboard ${version}`;
  baseTitle = `Oxum Dev Dashboard ${version}`;
  document.title = baseTitle;
}

function heightOf(settings: AppSettings, tab: StripTab): number {
  switch (tab) {
    case 'pulls':
      return settings.pullsHeight;
    case 'jira':
      return settings.jiraHeight;
    case 'git':
      return settings.gitHeight;
    case 'decisions':
      return settings.decisionsHeight;
    case 'worktrees':
      return settings.worktreesHeight;
    case 'automations':
      return settings.automationsHeight;
    case 'vault':
      return settings.vaultHeight;
    case 'extensions':
      return settings.extensionsHeight;
    case 'explorer':
      return settings.explorerHeight;
    case 'today':
      return settings.todayHeight;
    case 'projects':
      return settings.projectsHeight;
  }
}

/** Settings key that stores a tab's height. */
function heightKeyOf(
  tab: StripTab,
):
  | 'projectsHeight'
  | 'pullsHeight'
  | 'jiraHeight'
  | 'gitHeight'
  | 'decisionsHeight'
  | 'worktreesHeight'
  | 'automationsHeight'
  | 'vaultHeight'
  | 'extensionsHeight'
  | 'explorerHeight'
  | 'todayHeight' {
  switch (tab) {
    case 'pulls':
      return 'pullsHeight';
    case 'jira':
      return 'jiraHeight';
    case 'git':
      return 'gitHeight';
    case 'decisions':
      return 'decisionsHeight';
    case 'worktrees':
      return 'worktreesHeight';
    case 'automations':
      return 'automationsHeight';
    case 'vault':
      return 'vaultHeight';
    case 'extensions':
      return 'extensionsHeight';
    case 'explorer':
      return 'explorerHeight';
    case 'today':
      return 'todayHeight';
    case 'projects':
      return 'projectsHeight';
  }
}

function nextThemeMode(mode: ThemeMode): ThemeMode {
  switch (mode) {
    case 'light':
      return 'dark';
    case 'dark':
      return 'system';
    case 'system':
      return 'light';
  }
}

function describeThemeMode(mode: ThemeMode): string {
  switch (mode) {
    case 'light':
      return 'light';
    case 'dark':
      return 'dark';
    case 'system':
      return 'system';
  }
}

// A rejected bootstrap used to fail silently, leaving the window up but half-initialised with no
// trace anywhere. Reporting it is what makes such a failure findable.
void new App().start().catch((error: unknown) => {
  console.error('[bootstrap] renderer failed to start:', error);
});
