import { contextBridge, ipcRenderer } from 'electron';
import type { AgentProfile } from '@shared/agent-profile.js';
import type { AutomationRule } from '@shared/automation.js';
import type { ExtensionAction, ExtensionsResult, ExtensionsView } from '@shared/extensions.js';
import type {
  ExplorerFiles,
  ExplorerListing,
  ExplorerOpenResult,
  ExplorerTarget,
  PanelEditorState,
} from '@shared/explorer.js';
import type {
  LocalTicketDraft,
  LocalTicketResult,
  LocalTicketsState,
} from '@shared/local-tickets.js';
import type { VaultFileCard, VaultSecretInput, VaultState } from '@shared/vault.js';
import type { DecisionResult, DecisionsState } from '@shared/decisions.js';
import type { TodayDigestState } from '@shared/today.js';
import type { TipeeState } from '@shared/tipee.js';
import {
  IpcChannel,
  type AgentOpenResult,
  type AutomationState,
  type EditorStart,
  type VaultResult,
  type AppSettings,
  type BootstrapState,
  type GeneratedCommit,
  type GitCommitDetail,
  type GitDiff,
  type GitDiffTarget,
  type GitMergeMode,
  type GitRemoteTags,
  type GitRepoState,
  type GitNotice,
  type GitResult,
  type GitSequencerOp,
  type GitStashOp,
  type GitSyncOp,
  type IssueStage,
  type JiraTestDraft,
  type UpdateNotice,
  type IssueTransition,
  type JiraConfig,
  type JiraState,
  type AutoRunRecord,
  type TriageHandoff,
  type TriageMode,
  type TriageState,
  type TriageTicketRun,
  type OpenShellRequest,
  type ProjectCandidate,
  type ProjectConfig,
  type ProjectId,
  type PullReviewState,
  type PullReviewTarget,
  type ProjectRow,
  type ProjectValidation,
  type RendererApi,
  type RepoPulls,
  type RepoWorktrees,
  type ShellProfile,
  type TerminalChunk,
  type TerminalGroup,
  type TerminalId,
  type TerminalLayout,
  type TerminalSession,
  type TerminalSize,
  type ThemeMode,
  type ThemeState,
  type WorktreeCommand,
} from '@shared/contracts.js';

/**
 * The only bridge between the sandboxed renderer and the main process.
 *
 * Nothing generic is exposed: no `ipcRenderer`, no channel-name passthrough, no `require`. Each
 * method is one capability, so the renderer's blast radius is exactly this list.
 */
const api: RendererApi = {
  bootstrap: (): Promise<BootstrapState> => ipcRenderer.invoke(IpcChannel.Bootstrap),

  refreshNow: (): Promise<ProjectRow[]> => ipcRenderer.invoke(IpcChannel.RefreshNow),

  refreshPulls: (): Promise<RepoPulls[]> => ipcRenderer.invoke(IpcChannel.PullsRefresh),

  runPullReview: (target: PullReviewTarget): Promise<PullReviewState> =>
    ipcRenderer.invoke(IpcChannel.PullReviewRun, target),

  cancelPullReview: (): Promise<PullReviewState> => ipcRenderer.invoke(IpcChannel.PullReviewCancel),

  dismissPullReview: (slug: string, number: number): Promise<PullReviewState> =>
    ipcRenderer.invoke(IpcChannel.PullReviewDismiss, slug, number),

  submitPullReview: (
    slug: string,
    number: number,
    event: 'APPROVE' | 'REQUEST_CHANGES' | 'COMMENT',
  ): Promise<PullReviewState> =>
    ipcRenderer.invoke(IpcChannel.PullReviewSubmit, slug, number, event),

  retractPullReview: (slug: string, number: number): Promise<PullReviewState> =>
    ipcRenderer.invoke(IpcChannel.PullReviewRetract, slug, number),

  approvePullDirectly: (
    slug: string,
    number: number,
    headSha: string,
  ): Promise<{ ok: boolean; message: string }> =>
    ipcRenderer.invoke(IpcChannel.PullApproveDirect, slug, number, headSha),

  testAgent: (profile: AgentProfile): Promise<{ ok: boolean; message: string }> =>
    ipcRenderer.invoke(IpcChannel.AgentTest, profile),

  refreshTodayDigest: (force: boolean): Promise<TodayDigestState> =>
    ipcRenderer.invoke(IpcChannel.TodayDigestRefresh, force),

  onTodayDigestChanged: (listener: (state: TodayDigestState) => void): (() => void) => {
    const handler = (_event: unknown, state: TodayDigestState): void => listener(state);
    ipcRenderer.on(IpcChannel.TodayDigestChanged, handler);
    return () => ipcRenderer.off(IpcChannel.TodayDigestChanged, handler);
  },

  testTodayDigest: (): Promise<{ ok: boolean; message: string }> =>
    ipcRenderer.invoke(IpcChannel.TodayDigestTest),

  refreshTipee: (): Promise<TipeeState> => ipcRenderer.invoke(IpcChannel.TipeeRefresh),

  onTipeeChanged: (listener: (state: TipeeState) => void): (() => void) => {
    const handler = (_event: unknown, state: TipeeState): void => listener(state);
    ipcRenderer.on(IpcChannel.TipeeChanged, handler);
    return () => ipcRenderer.off(IpcChannel.TipeeChanged, handler);
  },

  testTipee: (draft: { url: string; user: string; password: string }): Promise<{ ok: boolean; message: string }> =>
    ipcRenderer.invoke(IpcChannel.TipeeTest, draft),

  saveTipeePassword: (password: string): Promise<{ ok: boolean; message: string }> =>
    ipcRenderer.invoke(IpcChannel.TipeeSavePassword, password),

  hasTipeePassword: (): Promise<boolean> => ipcRenderer.invoke(IpcChannel.TipeeHasPassword),

  pullReviewBody: (slug: string, number: number): Promise<string> =>
    ipcRenderer.invoke(IpcChannel.PullReviewBody, slug, number),

  setPullDraft: (projectId: ProjectId, number: number, draft: boolean): Promise<GitResult> =>
    ipcRenderer.invoke(IpcChannel.PullReviewDraft, projectId, number, draft),

  openPullWorkspace: (
    projectId: ProjectId,
    number: number,
  ): Promise<{ terminalId: TerminalId | null; result: GitResult }> =>
    ipcRenderer.invoke(IpcChannel.PullReviewWorkspace, projectId, number),

  onPullReviewChanged: (listener: (state: PullReviewState) => void): (() => void) => {
    const handler = (_event: unknown, state: PullReviewState): void => listener(state);
    ipcRenderer.on(IpcChannel.PullReviewChanged, handler);
    return () => ipcRenderer.off(IpcChannel.PullReviewChanged, handler);
  },

  onPullsChanged: (listener: (repos: RepoPulls[]) => void): (() => void) => {
    const handler = (_event: unknown, repos: RepoPulls[]): void => listener(repos);
    ipcRenderer.on(IpcChannel.PullsChanged, handler);
    return () => ipcRenderer.off(IpcChannel.PullsChanged, handler);
  },

  openExternal: (url: string): Promise<void> => ipcRenderer.invoke(IpcChannel.OpenExternal, url),

  writeClipboard: (text: string): Promise<void> =>
    ipcRenderer.invoke(IpcChannel.ClipboardWrite, text),

  readClipboard: (): Promise<string> => ipcRenderer.invoke(IpcChannel.ClipboardRead),

  readWorktrees: (): Promise<RepoWorktrees[]> => ipcRenderer.invoke(IpcChannel.WorktreesRead),

  runWorktreeCommand: (
    projectId: ProjectId,
    command: WorktreeCommand,
  ): Promise<{ terminalId: TerminalId | null; result: GitResult }> =>
    ipcRenderer.invoke(IpcChannel.WorktreeRun, projectId, command),

  gitState: (projectId: ProjectId): Promise<GitRepoState | null> =>
    ipcRenderer.invoke(IpcChannel.GitState, projectId),

  gitDiff: (projectId: ProjectId, target: GitDiffTarget): Promise<GitDiff> =>
    ipcRenderer.invoke(IpcChannel.GitDiff, projectId, target),

  gitCommitDetail: (projectId: ProjectId, sha: string): Promise<GitCommitDetail> =>
    ipcRenderer.invoke(IpcChannel.GitCommitDetail, projectId, sha),

  gitGenerateMessage: (projectId: ProjectId, amend: boolean): Promise<GeneratedCommit> =>
    ipcRenderer.invoke(IpcChannel.GitGenerateMessage, projectId, amend),

  gitCreateBranch: (projectId: ProjectId, name: string, checkout: boolean): Promise<GitResult> =>
    ipcRenderer.invoke(IpcChannel.GitBranchCreate, projectId, name, checkout),

  gitCheckout: (projectId: ProjectId, name: string): Promise<GitResult> =>
    ipcRenderer.invoke(IpcChannel.GitCheckout, projectId, name),

  gitStage: (projectId: ProjectId, paths: string[], staged: boolean): Promise<GitResult> =>
    ipcRenderer.invoke(IpcChannel.GitStage, projectId, paths, staged),

  gitDiscard: (projectId: ProjectId, paths: string[]): Promise<GitResult> =>
    ipcRenderer.invoke(IpcChannel.GitDiscard, projectId, paths),

  gitCommit: (
    projectId: ProjectId,
    message: string,
    amend: boolean,
    push: boolean,
  ): Promise<{ terminalId: TerminalId | null; result: GitResult }> =>
    ipcRenderer.invoke(IpcChannel.GitCommit, projectId, message, amend, push),

  gitSync: (projectId: ProjectId, op: GitSyncOp): Promise<GitResult> =>
    ipcRenderer.invoke(IpcChannel.GitSync, projectId, op),

  gitCherryPick: (projectId: ProjectId, sha: string, noCommit: boolean): Promise<GitResult> =>
    ipcRenderer.invoke(IpcChannel.GitCherryPick, projectId, sha, noCommit),

  gitUndo: (projectId: ProjectId): Promise<GitResult> =>
    ipcRenderer.invoke(IpcChannel.GitUndo, projectId),

  gitCheckoutRemote: (projectId: ProjectId, remoteRef: string): Promise<GitResult> =>
    ipcRenderer.invoke(IpcChannel.GitCheckoutRemote, projectId, remoteRef),

  gitCreateTag: (
    projectId: ProjectId,
    name: string,
    sha: string,
    message: string,
    push: boolean,
  ): Promise<GitResult> =>
    ipcRenderer.invoke(IpcChannel.GitTagCreate, projectId, name, sha, message, push),

  gitPushTag: (projectId: ProjectId, name: string): Promise<GitResult> =>
    ipcRenderer.invoke(IpcChannel.GitTagPush, projectId, name),

  gitDeleteTag: (projectId: ProjectId, name: string): Promise<GitResult> =>
    ipcRenderer.invoke(IpcChannel.GitTagDelete, projectId, name),

  gitRemoteTags: (projectId: ProjectId): Promise<GitRemoteTags> =>
    ipcRenderer.invoke(IpcChannel.GitRemoteTags, projectId),

  gitMerge: (
    projectId: ProjectId,
    sourceRef: string,
    mode: GitMergeMode,
  ): Promise<{ terminalId: TerminalId | null; result: GitResult }> =>
    ipcRenderer.invoke(IpcChannel.GitMerge, projectId, sourceRef, mode),

  gitSequencer: (projectId: ProjectId, op: GitSequencerOp): Promise<GitResult> =>
    ipcRenderer.invoke(IpcChannel.GitSequencer, projectId, op),

  gitStashPush: (
    projectId: ProjectId,
    message: string,
    includeUntracked: boolean,
  ): Promise<GitResult> =>
    ipcRenderer.invoke(IpcChannel.GitStashPush, projectId, message, includeUntracked),

  // The sha, never the `stash@{n}`: the main process resolves it against a fresh list, so a stale
  // position cannot make a drop hit the wrong entry.
  gitStash: (projectId: ProjectId, sha: string, op: GitStashOp): Promise<GitResult> =>
    ipcRenderer.invoke(IpcChannel.GitStashApply, projectId, sha, op),

  refreshJira: (): Promise<JiraState> => ipcRenderer.invoke(IpcChannel.JiraRefresh),

  onJiraChanged: (listener: (state: JiraState) => void): (() => void) => {
    const handler = (_event: unknown, state: JiraState): void => listener(state);
    ipcRenderer.on(IpcChannel.JiraChanged, handler);
    return () => ipcRenderer.off(IpcChannel.JiraChanged, handler);
  },

  saveJira: (
    config: { siteUrl: string; email: string; projectKeys: string[] },
    token?: string,
  ): Promise<{ config: JiraConfig; message: string }> =>
    ipcRenderer.invoke(IpcChannel.JiraSave, config, token),

  testJira: (draft?: JiraTestDraft): Promise<{ ok: boolean; message: string }> =>
    ipcRenderer.invoke(IpcChannel.JiraTest, draft ?? null),

  refreshTriage: (): Promise<TriageState> => ipcRenderer.invoke(IpcChannel.TriageRefresh),

  workOnTickets: (
    projectId: ProjectId,
    issueKeys: string[],
    handoff: TriageHandoff,
  ): Promise<{ terminalId: TerminalId | null; result: GitResult }> =>
    ipcRenderer.invoke(IpcChannel.TriageWork, projectId, issueKeys, handoff),

  startInJira: (issueKeys: string[]): Promise<GitResult> =>
    ipcRenderer.invoke(IpcChannel.TriageStartInJira, issueKeys),

  runFeedbackPass: (
    ticketKey: string,
  ): Promise<{ terminalId: TerminalId | null; result: GitResult }> =>
    ipcRenderer.invoke(IpcChannel.FeedbackPass, ticketKey),

  refreshAutoRuns: (): Promise<AutoRunRecord[]> => ipcRenderer.invoke(IpcChannel.AutoRunsRefresh),

  onAutoRunsChanged: (listener: (records: AutoRunRecord[]) => void): (() => void) => {
    const handler = (_event: unknown, records: AutoRunRecord[]): void => listener(records);
    ipcRenderer.on(IpcChannel.AutoRunsChanged, handler);
    return () => ipcRenderer.off(IpcChannel.AutoRunsChanged, handler);
  },

  analyseSprint: (sprintId: number, mode: TriageMode): Promise<TriageState> =>
    ipcRenderer.invoke(IpcChannel.TriageAnalyse, sprintId, mode),

  analyseTicket: (issueKey: string): Promise<TriageTicketRun> =>
    ipcRenderer.invoke(IpcChannel.TriageAnalyseTicket, issueKey),

  dismissTriageTicket: (sprintId: number, issueKey: string): Promise<TriageState> =>
    ipcRenderer.invoke(IpcChannel.TriageDismiss, sprintId, issueKey),

  onTriageChanged: (listener: (state: TriageState) => void): (() => void) => {
    const handler = (_event: unknown, state: TriageState): void => listener(state);
    ipcRenderer.on(IpcChannel.TriageChanged, handler);
    return () => ipcRenderer.off(IpcChannel.TriageChanged, handler);
  },

  openAgentSession: (): Promise<AgentOpenResult> => ipcRenderer.invoke(IpcChannel.AgentOpen),

  jiraTransitions: (key: string): Promise<IssueTransition[]> =>
    ipcRenderer.invoke(IpcChannel.JiraTransitions, key),

  transitionJira: (key: string, transitionId: string): Promise<{ ok: boolean; message: string }> =>
    ipcRenderer.invoke(IpcChannel.JiraTransition, key, transitionId),

  assignJiraToMe: (key: string): Promise<{ ok: boolean; message: string }> =>
    ipcRenderer.invoke(IpcChannel.JiraAssignMe, key),

  startTicketBranch: (
    projectId: ProjectId,
    issueKey: string,
    summary: string,
  ): Promise<GitResult> => ipcRenderer.invoke(IpcChannel.JiraBranch, projectId, issueKey, summary),

  onRowsChanged: (listener: (rows: ProjectRow[]) => void): (() => void) => {
    const handler = (_event: unknown, rows: ProjectRow[]): void => listener(rows);
    ipcRenderer.on(IpcChannel.RowsChanged, handler);
    return () => ipcRenderer.off(IpcChannel.RowsChanged, handler);
  },

  onGitPolled: (listener: () => void): (() => void) => {
    const handler = (): void => listener();
    ipcRenderer.on(IpcChannel.GitPolled, handler);
    return () => ipcRenderer.off(IpcChannel.GitPolled, handler);
  },

  onGitNotice: (listener: (notice: GitNotice) => void): (() => void) => {
    const handler = (_event: unknown, notice: GitNotice): void => listener(notice);
    ipcRenderer.on(IpcChannel.GitNotice, handler);
    return () => ipcRenderer.off(IpcChannel.GitNotice, handler);
  },

  runAction: (projectId: ProjectId, actionId: string): Promise<TerminalId> =>
    ipcRenderer.invoke(IpcChannel.PtyRun, projectId, actionId),

  openShell: (request: OpenShellRequest): Promise<TerminalId> =>
    ipcRenderer.invoke(IpcChannel.TerminalOpenShell, request),

  openProjectShell: (projectId: ProjectId): Promise<TerminalId> =>
    ipcRenderer.invoke(IpcChannel.ProjectShell, projectId),

  stopPty: (terminalId: TerminalId): Promise<void> =>
    ipcRenderer.invoke(IpcChannel.PtyStop, terminalId),

  stopProjectServer: (projectId: ProjectId): Promise<boolean> =>
    ipcRenderer.invoke(IpcChannel.ProjectStop, projectId),

  closeTerminal: (terminalId: TerminalId): Promise<void> =>
    ipcRenderer.invoke(IpcChannel.TerminalClose, terminalId),

  renameTerminal: (terminalId: TerminalId, title: string): Promise<void> =>
    ipcRenderer.invoke(IpcChannel.TerminalRename, terminalId, title),

  setTerminalNote: (terminalId: TerminalId, text: string): Promise<void> =>
    ipcRenderer.invoke(IpcChannel.TerminalNote, terminalId, text),

  readAutomations: (): Promise<AutomationState> =>
    ipcRenderer.invoke(IpcChannel.AutomationsRead),

  saveAutomations: (rules: readonly AutomationRule[]): Promise<AutomationState> =>
    ipcRenderer.invoke(IpcChannel.AutomationsSave, rules),

  forgetAutomationTarget: (ruleId: string, targetId: string | null): Promise<AutomationState> =>
    ipcRenderer.invoke(IpcChannel.AutomationsForget, ruleId, targetId),

  clearAutomationLog: (): Promise<AutomationState> =>
    ipcRenderer.invoke(IpcChannel.AutomationsClearLog),

  readVault: (): Promise<VaultState> => ipcRenderer.invoke(IpcChannel.VaultRead),

  saveVaultCard: (
    card: VaultFileCard,
    secrets: readonly VaultSecretInput[],
  ): Promise<VaultResult> => ipcRenderer.invoke(IpcChannel.VaultSave, card, secrets),

  deleteVaultCard: (id: string): Promise<VaultResult> =>
    ipcRenderer.invoke(IpcChannel.VaultDelete, id),

  revealVaultSecret: (id: string, name: string): Promise<string> =>
    ipcRenderer.invoke(IpcChannel.VaultReveal, id, name),

  copyVaultSecret: (id: string, name: string): Promise<VaultResult> =>
    ipcRenderer.invoke(IpcChannel.VaultCopy, id, name),

  generateVaultFile: (id: string): Promise<VaultResult> =>
    ipcRenderer.invoke(IpcChannel.VaultGenerateFile, id),


  resetVault: (): Promise<VaultState> => ipcRenderer.invoke(IpcChannel.VaultReset),

  readExtensions: (): Promise<ExtensionsView> => ipcRenderer.invoke(IpcChannel.ExtensionsRead),
  listExplorer: (projectId: ProjectId, path: string): Promise<ExplorerListing> =>
    ipcRenderer.invoke(IpcChannel.ExplorerList, projectId, path),
  explorerFiles: (projectId: ProjectId, refresh: boolean): Promise<ExplorerFiles> =>
    ipcRenderer.invoke(IpcChannel.ExplorerFiles, projectId, refresh),
  openExplorerFile: (
    projectId: ProjectId,
    path: string,
    target: ExplorerTarget,
    size: TerminalSize,
    line: number | null,
  ): Promise<ExplorerOpenResult> =>
    ipcRenderer.invoke(IpcChannel.ExplorerOpen, projectId, path, target, size, line),
  readPanelEditor: (): Promise<PanelEditorState> => ipcRenderer.invoke(IpcChannel.PanelEditorRead),
  closePanelEditor: (): Promise<void> => ipcRenderer.invoke(IpcChannel.PanelEditorClose),
  sendPanelEditorInput: (data: string): void => {
    ipcRenderer.send(IpcChannel.PanelEditorInput, data);
  },
  resizePanelEditor: (size: TerminalSize): void => {
    ipcRenderer.send(IpcChannel.PanelEditorResize, size);
  },
  onPanelEditorOutput: (listener: (data: string) => void): (() => void) => {
    const handler = (_event: unknown, data: string): void => listener(data);
    ipcRenderer.on(IpcChannel.PanelEditorOutput, handler);
    return () => ipcRenderer.off(IpcChannel.PanelEditorOutput, handler);
  },
  onPanelEditorState: (listener: (state: PanelEditorState) => void): (() => void) => {
    const handler = (_event: unknown, state: PanelEditorState): void => listener(state);
    ipcRenderer.on(IpcChannel.PanelEditorState, handler);
    return () => ipcRenderer.off(IpcChannel.PanelEditorState, handler);
  },
  startEditor: (size: TerminalSize): Promise<EditorStart> => ipcRenderer.invoke(IpcChannel.EditorStart, size),
  sendEditorInput: (data: string): void => {
    ipcRenderer.send(IpcChannel.EditorInput, data);
  },
  resizeEditor: (size: TerminalSize): void => {
    ipcRenderer.send(IpcChannel.EditorResize, size);
  },
  onEditorOutput: (listener: (data: string) => void): (() => void) => {
    const handler = (_event: unknown, data: string): void => listener(data);
    ipcRenderer.on(IpcChannel.EditorOutput, handler);
    return () => ipcRenderer.off(IpcChannel.EditorOutput, handler);
  },
  reportEditorModified: (modified: boolean): void => {
    ipcRenderer.send(IpcChannel.EditorModified, modified);
  },
  reportPanelEditorModified: (modified: boolean): void => {
    ipcRenderer.send(IpcChannel.PanelEditorModified, modified);
  },
  onEditorExited: (listener: (exitCode: number) => void): (() => void) => {
    const handler = (_event: unknown, exitCode: number): void => listener(exitCode);
    ipcRenderer.on(IpcChannel.EditorExited, handler);
    return () => ipcRenderer.off(IpcChannel.EditorExited, handler);
  },
  readUpdate: (): Promise<UpdateNotice | null> => ipcRenderer.invoke(IpcChannel.UpdateRead),
  exportTeamConfig: (): Promise<{ ok: boolean; message: string }> =>
    ipcRenderer.invoke(IpcChannel.SettingsExport),
  importTeamConfig: (): Promise<{ ok: boolean; message: string }> =>
    ipcRenderer.invoke(IpcChannel.SettingsImport),
  onUpdateChanged: (listener: (notice: UpdateNotice | null) => void): (() => void) => {
    const handler = (_event: unknown, notice: UpdateNotice | null): void => {
      listener(notice);
    };
    ipcRenderer.on(IpcChannel.UpdateChanged, handler);
    return () => ipcRenderer.off(IpcChannel.UpdateChanged, handler);
  },
  readLocalTickets: (): Promise<LocalTicketsState> => ipcRenderer.invoke(IpcChannel.TicketsRead),
  createLocalTicket: (draft: LocalTicketDraft): Promise<LocalTicketResult> =>
    ipcRenderer.invoke(IpcChannel.TicketsCreate, draft),
  moveLocalTicket: (key: string, stage: IssueStage): Promise<LocalTicketResult> =>
    ipcRenderer.invoke(IpcChannel.TicketsMove, key, stage),
  deleteLocalTicket: (key: string): Promise<LocalTicketResult> =>
    ipcRenderer.invoke(IpcChannel.TicketsDelete, key),
  openLocalTicket: (key: string, reveal: boolean): Promise<string> =>
    ipcRenderer.invoke(IpcChannel.TicketsOpen, key, reveal),
  checkExtensions: (): Promise<ExtensionsResult> => ipcRenderer.invoke(IpcChannel.ExtensionsCheck),
  actOnExtension: (action: ExtensionAction): Promise<ExtensionsResult> =>
    ipcRenderer.invoke(IpcChannel.ExtensionsAct, action),
  availablePlugins: (): Promise<{ id: string; description: string }[]> =>
    ipcRenderer.invoke(IpcChannel.ExtensionsAvailable),
  readRoutines: (): Promise<ExtensionsResult> => ipcRenderer.invoke(IpcChannel.ExtensionsRoutines),

  onVaultChanged: (listener: (state: VaultState) => void): (() => void) => {
    const handler = (_event: unknown, state: VaultState): void => { listener(state); };
    ipcRenderer.on(IpcChannel.VaultChanged, handler);
    return () => ipcRenderer.off(IpcChannel.VaultChanged, handler);
  },

  readDecisions: (): Promise<DecisionsState> => ipcRenderer.invoke(IpcChannel.DecisionsRead),
  answerDecision: (id: string, text: string): Promise<DecisionResult> =>
    ipcRenderer.invoke(IpcChannel.DecisionAnswer, id, text),
  dismissDecision: (id: string): Promise<DecisionResult> =>
    ipcRenderer.invoke(IpcChannel.DecisionDismiss, id),
  onDecisionsChanged: (listener: (state: DecisionsState) => void): (() => void) => {
    const handler = (_event: unknown, state: DecisionsState): void => { listener(state); };
    ipcRenderer.on(IpcChannel.DecisionsChanged, handler);
    return () => ipcRenderer.off(IpcChannel.DecisionsChanged, handler);
  },

  onAutomationsChanged: (listener: (state: AutomationState) => void): (() => void) => {
    const handler = (_event: unknown, state: AutomationState): void => { listener(state); };
    ipcRenderer.on(IpcChannel.AutomationsChanged, handler);
    return () => ipcRenderer.off(IpcChannel.AutomationsChanged, handler);
  },

  setTerminalLayout: (groups: readonly TerminalGroup[], columns: number): Promise<void> =>
    ipcRenderer.invoke(IpcChannel.TerminalLayoutSet, groups, columns),

  onTerminalLayoutChanged: (listener: (layout: TerminalLayout) => void): (() => void) => {
    const handler = (_event: unknown, layout: TerminalLayout): void => listener(layout);
    ipcRenderer.on(IpcChannel.TerminalLayoutChanged, handler);
    return () => ipcRenderer.off(IpcChannel.TerminalLayoutChanged, handler);
  },

  sendPtyInput: (terminalId: TerminalId, data: string): void => {
    ipcRenderer.send(IpcChannel.PtyInput, terminalId, data);
  },

  resizePty: (terminalId: TerminalId, size: TerminalSize): void => {
    ipcRenderer.send(IpcChannel.PtyResize, terminalId, size);
  },

  onPtyOutput: (listener: (chunk: TerminalChunk) => void): (() => void) => {
    const handler = (_event: unknown, chunk: TerminalChunk): void => listener(chunk);
    ipcRenderer.on(IpcChannel.PtyOutput, handler);
    return () => ipcRenderer.off(IpcChannel.PtyOutput, handler);
  },

  readPtyBuffer: (terminalId: TerminalId): Promise<string> =>
    ipcRenderer.invoke(IpcChannel.PtyBuffer, terminalId),

  clearPty: (terminalId: TerminalId): void => {
    ipcRenderer.send(IpcChannel.PtyClear, terminalId);
  },

  onTerminalsChanged: (listener: (sessions: TerminalSession[]) => void): (() => void) => {
    const handler = (_event: unknown, sessions: TerminalSession[]): void => listener(sessions);
    ipcRenderer.on(IpcChannel.TerminalsChanged, handler);
    return () => ipcRenderer.off(IpcChannel.TerminalsChanged, handler);
  },

  openFolder: (projectId: ProjectId): Promise<void> =>
    ipcRenderer.invoke(IpcChannel.OpenFolder, projectId),

  setThemeMode: (mode: ThemeMode): Promise<ThemeState> =>
    ipcRenderer.invoke(IpcChannel.ThemeSet, mode),

  onThemeChanged: (listener: (state: ThemeState) => void): (() => void) => {
    const handler = (_event: unknown, state: ThemeState): void => listener(state);
    ipcRenderer.on(IpcChannel.ThemeChanged, handler);
    return () => ipcRenderer.off(IpcChannel.ThemeChanged, handler);
  },

  updateSettings: (patch: Partial<AppSettings>): Promise<AppSettings> =>
    ipcRenderer.invoke(IpcChannel.SettingsUpdate, patch),

  saveProjects: (projects: ProjectConfig[]): Promise<AppSettings> =>
    ipcRenderer.invoke(IpcChannel.ProjectsSave, projects),

  detectProjects: (root?: string): Promise<ProjectCandidate[]> =>
    ipcRenderer.invoke(IpcChannel.ProjectsDetect, root),

  buildProjectConfig: (path: string): Promise<ProjectConfig> =>
    ipcRenderer.invoke(IpcChannel.ProjectsBuild, path),

  validateProjects: (projects: ProjectConfig[]): Promise<ProjectValidation[]> =>
    ipcRenderer.invoke(IpcChannel.ProjectsValidate, projects),

  saveProfiles: (profiles: ShellProfile[], defaultProfileId: string): Promise<AppSettings> =>
    ipcRenderer.invoke(IpcChannel.ProfilesSave, profiles, defaultProfileId),

  pickFolder: (title: string): Promise<string | null> =>
    ipcRenderer.invoke(IpcChannel.PickFolder, title),
  pickFile: (title: string): Promise<string | null> => ipcRenderer.invoke(IpcChannel.PickFile, title),

  onSettingsChanged: (listener: (settings: AppSettings) => void): (() => void) => {
    const handler = (_event: unknown, settings: AppSettings): void => listener(settings);
    ipcRenderer.on(IpcChannel.SettingsChanged, handler);
    return () => ipcRenderer.off(IpcChannel.SettingsChanged, handler);
  },

  openSettings: (projectId?: ProjectId): Promise<void> =>
    ipcRenderer.invoke(IpcChannel.SettingsOpen, projectId),

  settingsScope: (): Promise<ProjectId | null> => ipcRenderer.invoke(IpcChannel.SettingsScope),

  onSettingsScopeChanged: (listener: (projectId: ProjectId | null) => void): (() => void) => {
    const handler = (_event: unknown, projectId: ProjectId | null): void => listener(projectId);
    ipcRenderer.on(IpcChannel.SettingsScopeChanged, handler);
    return () => ipcRenderer.off(IpcChannel.SettingsScopeChanged, handler);
  },

  reportSettingsDirty: (dirty: boolean): void => {
    ipcRenderer.send(IpcChannel.SettingsDirty, dirty);
  },

  closeWindow: (): Promise<void> => ipcRenderer.invoke(IpcChannel.WindowClose),
};

contextBridge.exposeInMainWorld('api', api);
