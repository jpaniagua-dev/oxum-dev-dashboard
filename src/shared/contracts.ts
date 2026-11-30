import type { BoardGroup } from './board-groups.js';
import type { AgentProfile } from './agent-profile.js';
import type { AutomationRule } from './automation.js';
import type { ExtensionAction, ExtensionsResult, ExtensionsView } from './extensions.js';
import type {
  ExplorerFiles,
  ExplorerListing,
  ExplorerOpenResult,
  ExplorerTarget,
  PanelEditorState,
} from './explorer.js';
import type { LocalTicketDraft, LocalTicketResult, LocalTicketsState } from './local-tickets.js';
import type { VaultFileCard, VaultSecretInput, VaultState } from './vault.js';
import type { DecisionResult, DecisionsState } from './decisions.js';
import type { TodayChannels, TodayDigestState } from './today.js';
import type { TipeeState } from './tipee.js';
/**
 * Single source of truth for everything crossing the main <-> renderer boundary.
 *
 * The renderer is sandboxed: no `fs`, no `child_process`, no `ipcRenderer`. Every capability it
 * needs is declared here, implemented in the main process, and exposed through the narrow bridge
 * in `src/preload/index.ts`.
 */

/* ------------------------------------------------------------------ *
 * Projects
 * ------------------------------------------------------------------ */

/**
 * Stable identifier for a watched project.
 *
 * A free-form string rather than a closed union: projects are declared by the user in settings, so
 * the set cannot be known at compile time. Ids are generated from the folder name and never change
 * when a project is renamed, which is what keeps a rename from orphaning its running terminal.
 */

export type ProjectId = string;

/**
 * What an action does to the row it belongs to.
 *
 * `server` is the long-running dev process: it owns the row's server state, its output is parsed for
 * build markers, and it is the one replaced by `Stop` while it runs. `task` is anything one-shot
 * (`commit`, a test run, a generator): it says nothing about the server and its tab is closable at
 * any time. A project has at most one `server` action, because a row has one server state.
 */
export type ActionRole = 'server' | 'task';

/**
 * A command the user can launch on a project, straight into a terminal tab.
 *
 * Actions are configuration, not code. They used to be two hardcoded buttons (`npm run start` and
 * `commit`); since every one of them is just a command line run in a shell, there is no reason the
 * list should be fixed.
 */
export interface ProjectAction {
  /**
   * Stable identifier, derived from the label when the action is created and never changed after.
   *
   * It keys the terminal tab, so renaming an action must not change it: the id is what keeps a
   * running process attached to the button that started it.
   */
  readonly id: string;
  /** Button text in the table. */
  readonly label: string;
  /** Command line, run through the chosen shell exactly as typed. */
  readonly command: string;
  readonly role: ActionRole;
  /** Shell profile to run it in. Null follows the default profile. */
  readonly profileId: string | null;
}

/**
 * A project as the user declared it.
 *
 * `kind` and `expectedPort` are optional because both are inferred from the repository's own
 * `package.json`; they are only stored when the user overrides the inference.
 */
export interface ProjectConfig {
  readonly id: ProjectId;
  readonly label: string;
  readonly path: string;
  /** Commands offered on this project's row. */
  readonly actions: readonly ProjectAction[];
  readonly kind: ProjectKind | null;
  readonly expectedPort: number | null;
  /** Excluded from the table without deleting the entry. */
  readonly enabled: boolean;
  /** Include this repository's pull requests in the pull request tab. */
  readonly followPulls: boolean;
  /**
   * Free-form labels used to group the table, `backend` and `front` being the case it was built for.
   *
   * Plain strings and not ids into a registry: the set of tags that exists **is** the set in use, and
   * `shared/project-tags.ts` derives it. The rules on these values (folding by case, deduplication,
   * length and count caps) live there too, and the store applies them on the way in.
   *
   * The **colour** of a tag is not here: it belongs to the tag and not to the project, or the same
   * word would be blue on one row and green on the next. It lives in `AppSettings.tagColors`.
   */
  readonly tags: readonly string[];
}

/**
 * One of the six tag colours.
 *
 * A closed union and not a hex value: the palette is defined once in the stylesheet, in both themes,
 * so a stored colour is a **name** the CSS resolves. Letting a project store `#ff00bb` would put a
 * colour on screen that nobody chose for the dark theme, and it is exactly how a design system stops
 * being one.
 */
export type TagColor = 'blue' | 'green' | 'yellow' | 'orange' | 'red' | 'grey';

/**
 * The colour of each tag, keyed by the folded tag name (`tagKey`).
 *
 * A flat map rather than a registry of tag entities, and that distinction is the whole point: it does
 * **not** say which tags exist, which stays derived from usage. It only answers "what colour is this
 * word", so it cannot disagree with the projects about the vocabulary. An entry for a tag nobody uses
 * any more is kept on purpose, being what makes a tag re-added come back the colour it had.
 */
export type TagColors = Readonly<Record<string, TagColor>>;

/** A repository found by scanning the projects root, offered when adding a project. */
export interface ProjectCandidate {
  readonly label: string;
  readonly path: string;
  readonly kind: ProjectKind;
  readonly expectedPort: number | null;
  /** True when a project already points at this path. */
  readonly alreadyAdded: boolean;
}

/** What is wrong with a project's configuration, surfaced next to the field. */
export interface ProjectValidation {
  readonly id: ProjectId;
  readonly issues: { level: 'error' | 'warning'; message: string }[];
  /** Inferred command line of the server action, shown so the deduction is auditable. */
  readonly serverCommand: string;
  /** Scripts the repository actually declares, to help pick a valid one. */
  readonly scripts: string[];
  readonly inferredKind: ProjectKind | null;
  readonly inferredPort: number | null;
}

/**
 * How a project's dev process behaves, which decides what can be observed about it.
 *
 * `server` projects run `ng serve` and open a port, so a port probe can confirm they really
 * serve. `watch` projects run `ng build --watch`: no HTTP server, no port, so their state can
 * only come from the process output. That difference is why the dashboard owns the processes.
 */
export type ProjectKind = 'server' | 'watch';

export interface Project {
  readonly id: ProjectId;
  /** Short label for the table. */
  readonly label: string;
  /** Absolute path to the repository. */
  readonly path: string;
  readonly actions: readonly ProjectAction[];
  readonly kind: ProjectKind;
  /** Port the dev server is expected to listen on. Null for `watch` projects. */
  readonly expectedPort: number | null;
  /** Carried through to the runtime list so the table can show them and, later, filter on them. */
  readonly tags: readonly string[];
}

/* ------------------------------------------------------------------ *
 * Dev server / watch state
 * ------------------------------------------------------------------ */

/**
 * Lifecycle of a project's dev process.
 *
 * Deliberately not a boolean. The `start` scripts run `npm run lint` before serving, so there is
 * a genuine window where the process is healthy but nothing is listening yet; a two-state model
 * would report that as "down".
 *
 * Every phase describes a process the dashboard **owns**. There used to be an `external` phase for a
 * server started elsewhere, dropped once every launch went through the embedded terminal: a state
 * nobody could act on, for a situation that had stopped happening.
 */
export type ServerPhase =
  | 'stopped'
  | 'starting'
  | 'linting'
  | 'building'
  | 'serving'
  | 'watching'
  | 'lint-error'
  | 'build-error'
  | 'crashed';

export interface ServerState {
  readonly phase: ServerPhase;
  /** Process id, or null when nothing runs. */
  readonly pid: number | null;
  /** Port the process announced it is serving on. */
  readonly port: number | null;
  /** First error line reported by the toolchain, shown in the table. */
  readonly errorSummary: string | null;
  /** Number of errors in the last failed build, when the toolchain reports it. */
  readonly errorCount: number;
  /** True when the dashboard spawned this process and can therefore stop it. */
  readonly owned: boolean;
}

/* ------------------------------------------------------------------ *
 * Git
 * ------------------------------------------------------------------ */

export interface GitState {
  readonly branch: string;
  /** Working-tree counts, kept separate because they mean different things. */
  readonly modified: number;
  readonly staged: number;
  readonly untracked: number;
  /**
   * Distinct files the working tree is not clean on: one per entry git reports.
   *
   * **Not** `modified + staged + untracked`, and that is the whole reason it is counted rather than
   * added up by a reader. A file staged with further edits on top counts once on each of those two
   * columns, by design, so their sum answers "how many changes" where the question the Git tab's
   * repository column asks is "how many files are not committed". The sum reads one file as two, and
   * the badge beside the selected repository would then disagree with the list of files right next to
   * it.
   */
  readonly changed: number;
  /** Commits the branch is behind / ahead of its upstream. */
  readonly behind: number;
  readonly ahead: number;
  /**
   * False when the branch has no upstream at all.
   *
   * Worth its own flag: a branch that was never pushed cannot have a pull request, so the checks
   * column has nothing to look up and the dashboard should say so rather than show an error.
   */
  readonly hasUpstream: boolean;
  /**
   * Set when git itself failed, e.g. the path is not a repository.
   *
   * A `stashes` count sat here until 5.8.1 and was read on every poll, for every project, by a `git
   * stash list` of its own. **Nothing ever displayed it**: the Git tab reads `GitRepoState.stashes`,
   * a richer shape fetched on demand, and the Worktrees tab deliberately hides the number because a
   * stash belongs to the clone rather than to a worktree. So it cost one process per project per poll
   * to answer a question nobody asked. Do not put it back without a consumer.
   */
  readonly error: string | null;
}

/* ------------------------------------------------------------------ *
 * Git tab
 * ------------------------------------------------------------------ */

/**
 * One changed file, as `git status` reports it.
 *
 * The two status letters are kept apart rather than merged into one "state". They answer different
 * questions and a file can carry both at once: `MM` is a file staged with further edits on top, and
 * collapsing that into a single letter would make the staging checkbox lie about what a commit would
 * actually contain.
 */
export interface GitChange {
  /** Path relative to the repository root, in git's own forward-slash form. */
  readonly path: string;
  /** Index column: what is staged. A space when nothing is. */
  readonly index: string;
  /** Working-tree column: what is modified on disk beyond the index. */
  readonly worktree: string;
  /** True when git does not track this path at all yet. */
  readonly untracked: boolean;
  /** Previous path of a rename or a copy, which git reports as a separate field. */
  readonly from: string | null;
}

/**
 * One entry of `git stash list`.
 *
 * Carries **both** its ref and its sha, and that pair is the whole point. `stash@{0}` is a position,
 * not an identity: dropping an entry renumbers every one below it, so a ref read a minute ago can
 * name a different stash by the time a button is pressed. The sha is the stable handle, and every
 * write resolves it back to a fresh ref before touching anything.
 */
export interface GitStash {
  /** `stash@{0}`, as of the read that produced this entry. */
  readonly ref: string;
  /** Commit sha of the stash entry, which is what identifies it across a renumbering. */
  readonly sha: string;
  /** Branch it was taken from, as git records it in the entry's own message. */
  readonly branch: string;
  /** What the user typed, or git's own `WIP on <branch>: <sha> <subject>`. */
  readonly subject: string;
  readonly date: string;
}

/** What can be done to an existing stash. Creating one is `GitStashPush`, which takes a message. */
export type GitStashOp = 'apply' | 'pop' | 'drop';

/**
 * An operation git has left half-finished in this repository.
 *
 * Read because the Git tab now *starts* one of them: a cherry-pick that hits a conflict stops with
 * `CHERRY_PICK_HEAD` on disk, and from there every other button in the tab fails for a reason that
 * has nothing to do with what was clicked. The other three are read at the same cost from the same
 * place, and a repository left mid-rebase misleads exactly as badly.
 */
export type GitSequencer = 'none' | 'cherry-pick' | 'merge' | 'revert' | 'rebase';

/** The two ways out of a half-finished operation, both non-interactive. */
export type GitSequencerOp = 'continue' | 'abort';

/** Which namespace a ref lives in, which decides what a click, a double-click or a drag can do. */
export type GitRefKind = 'local' | 'remote' | 'tag';

/**
 * A local branch, a remote-tracking branch or a tag, with where it points.
 *
 * One shape for the three because the graph needs all of them on the same footing: every ref is a
 * label hung on a commit, and the panel on the left is the same list grouped by `kind`. The fields
 * that only mean something for a local branch (`current`, the upstream and its gap) are simply empty
 * on the other two, which is what git itself reports for them.
 */
export interface GitRef {
  /** Full name, `refs/heads/main`, which is what a write passes to git: it cannot start with `-`. */
  readonly ref: string;
  /** Display name, the full name without its namespace: `main`, `origin/main`, `v1.2.0`. */
  readonly name: string;
  readonly kind: GitRefKind;
  /** Full sha of the commit it designates, an annotated tag being peeled to its commit. */
  readonly sha: string;
  readonly current: boolean;
  /** `origin/x`, or null when the branch was never pushed. Always null on a remote or a tag. */
  readonly upstream: string | null;
  readonly ahead: number;
  readonly behind: number;
  /** True when the upstream is gone from the remote, so pushing would recreate it. */
  readonly gone: boolean;
  /** ISO date of the tip commit, which is what "my recent branches" really sorts by. */
  readonly updatedAt: string;
}

/**
 * How many commits the graph reads.
 *
 * A window, not the whole log: the strip shows about seventeen rows, and a repository with ten
 * thousand commits would be ten thousand rows built for nothing. Shared because the renderer has to
 * announce the cut: a graph that stops in silence reads like a repository that starts there.
 */
export const GIT_GRAPH_LIMIT = 400;

/** One commit of the graph, reduced to what a row can show and what a lane layout needs. */
export interface GitCommit {
  /** Full sha: the lane layout matches parents against it, and an abbreviation can collide. */
  readonly sha: string;
  /** Full shas of the parents, first parent first. Empty on a root commit, two or more on a merge. */
  readonly parents: readonly string[];
  readonly subject: string;
  readonly author: string;
  readonly date: string;
  /** Decorations pointing at it, e.g. `HEAD -> main, origin/main`. Empty when there are none. */
  readonly refs: string;
}

/** One file a commit touched, as `git diff-tree --name-status` reports it. */
export interface GitCommitFile {
  readonly path: string;
  /** git's status letter: `A`, `M`, `D`, `R`, `C`, `T`. A rename's similarity score is dropped. */
  readonly status: string;
  /** Previous path of a rename or a copy. */
  readonly from: string | null;
}

/**
 * What the detail panel shows for a commit, read only once it is selected.
 *
 * Not part of `GitRepoState`: a full message and a file list for four hundred commits would be four
 * hundred processes for the one row somebody clicks.
 */
export interface GitCommitDetail {
  readonly sha: string;
  /** Subject, blank line and body, as `%B` gives them. */
  readonly message: string;
  /** Against the **first** parent on a merge, which is what the merge brought into its branch. */
  readonly files: readonly GitCommitFile[];
  /** Set when git failed; the files are then empty. */
  readonly error: string | null;
}

/**
 * What a line of a diff is.
 *
 * `meta` covers everything git prints around the content (`diff --git`, `index`, mode changes,
 * `\ No newline at end of file`): shown, because a mode change or a rename is part of what would be
 * committed, but never counted as an added or removed line.
 */
export type GitDiffLineKind = 'add' | 'del' | 'context' | 'hunk' | 'meta';

export interface GitDiffLine {
  readonly kind: GitDiffLineKind;
  /** The line as git printed it, leading marker included. */
  readonly text: string;
  /** Position in the old file, null on an added line and on a header. */
  readonly oldLine: number | null;
  /** Position in the new file, null on a removed line and on a header. */
  readonly newLine: number | null;
}

/**
 * What the diff column is showing.
 *
 * Either a file of the working tree or a whole commit, because both answer "what changed" and the
 * column renders them identically. Keeping one shape means the history and the change list share a
 * single view instead of growing two that drift.
 */
export type GitDiffTarget =
  | { readonly kind: 'file'; readonly path: string; readonly staged: boolean }
  | { readonly kind: 'commit'; readonly sha: string }
  /** One file of a commit, against its first parent, opened from the detail panel's file list. */
  | { readonly kind: 'commit-file'; readonly sha: string; readonly path: string }
  /**
   * A stash entry, read by its **sha**.
   *
   * `git show` is not an option here: a stash is a merge commit, and `git show` prints nothing at all
   * for one unless asked for a combined diff. `git stash show -p` is the command that answers the
   * question, and it takes any commit-ish, so the sha keeps this target stable across a renumbering
   * exactly as the writes do.
   */
  | { readonly kind: 'stash'; readonly sha: string; readonly ref: string };

export interface GitDiff {
  /** Heading of the column: a path, or a sha and its subject. */
  readonly title: string;
  readonly lines: readonly GitDiffLine[];
  /**
   * Why there is nothing to show, when there is nothing.
   *
   * A binary file, an empty diff or a git failure are three different situations and an empty list
   * would say the same thing for all three.
   */
  readonly note: string | null;
}

/** Everything the Git tab shows for one repository. */
export interface GitRepoState {
  readonly projectId: ProjectId;
  readonly label: string;
  readonly path: string;
  /** Current branch, or `detached@<sha>`. */
  readonly branch: string;
  /** Full sha of HEAD, null in a repository with no commit yet. */
  readonly headSha: string | null;
  /** Local branches, remote-tracking branches and tags, most recently committed first. */
  readonly refs: readonly GitRef[];
  readonly changes: readonly GitChange[];
  /** The graph, in topological order, capped at `GIT_GRAPH_LIMIT`. */
  readonly commits: readonly GitCommit[];
  readonly stashes: readonly GitStash[];
  /**
   * Full message of the HEAD commit, subject and body, empty when the repository has no commit.
   *
   * Read for the amend gesture: ticking "Amend" pre-fills the form with the message being
   * replaced, and a graph row only carries the subject line.
   */
  readonly headMessage: string;
  /** `none` unless git has left a cherry-pick, a merge, a revert or a rebase half-finished. */
  readonly sequencer: GitSequencer;
  readonly ahead: number;
  readonly behind: number;
  readonly hasUpstream: boolean;
  /** ISO timestamp of the read, null while it has never succeeded. */
  readonly checkedAt: string | null;
  /** Set when git itself failed, e.g. the folder is not a repository. */
  readonly error: string | null;
}

/**
 * Outcome of a git write, reported where the button was pressed.
 *
 * The message is git's own first line rather than a sentence of ours: "Your local changes to the
 * following files would be overwritten by checkout" says exactly what to do next, and nothing this
 * app could word would beat it.
 */
export interface GitResult {
  readonly ok: boolean;
  readonly message: string;
}

/**
 * What a write that moves nothing on screen has to say for itself.
 *
 * A `GitResult` with the repository it is about, so the Git tab can show it beside the branch rather
 * than only stamping it in the window header. It exists because of one case the header stamp cannot
 * cover: the push half of `Commit and push` lands **after** the invoke that started it has returned,
 * the commit being a terminal tab whose exit is the signal. A pushed branch and a refused one look
 * identical from the tab, so the outcome is pushed on its own channel instead of being lost.
 */
export interface GitNotice extends GitResult {
  readonly projectId: ProjectId;
}

/**
 * The merges dropping a branch onto the current one can start.
 *
 * - `ff-only`: move the branch forward, never create a commit, refuse otherwise.
 * - `merge`: git's default, a fast-forward when possible and a merge commit when not.
 * - `no-ff`: always a merge commit, for a branch whose history should stay visible as a branch.
 */
export type GitMergeMode = 'ff-only' | 'merge' | 'no-ff';

/**
 * The tags a remote has, by name, as `git ls-remote --tags` answered.
 *
 * git keeps no remote-tracking ref for tags, so this is a network read, made on Fetch and after a
 * tag push and never on the poll. `remote` is null when the repository has none; `error` is set when
 * the remote could not be asked, which is not the same as "it has no tags".
 */
export interface GitRemoteTags {
  readonly remote: string | null;
  readonly tags: readonly string[];
  readonly error: string | null;
}

/** A network operation of the Git tab, all three sharing one channel and one budget. */
export type GitSyncOp = 'fetch' | 'pull' | 'push';

/**
 * Action id prefix reserved for tabs the **app itself** opens.
 *
 * A `commit` tab is tied to a project but is **not** one of its configured actions, so it must be
 * exempt from the reconciliation that closes tabs whose action has disappeared. Without the exemption
 * every settings save would kill a commit in progress. See `isUnreachable`.
 *
 * The prefix reads `git:` for history rather than for meaning: the Git tab minted the first of these
 * ids, and renaming it now would orphan the tabs of a running instance for nothing.
 */
export const RESERVED_ACTION_PREFIX = 'git:';

/** Action id of the commit tab, one per project so a rerun reuses it. */
export const GIT_COMMIT_ACTION_ID = `${RESERVED_ACTION_PREFIX}commit`;

/** Action id of the merge tab, its own so a merge never lands in a commit's tab or the reverse. */
export const GIT_MERGE_ACTION_ID = `${RESERVED_ACTION_PREFIX}merge`;

/**
 * Action id **prefix** of the tabs where the Triage tab hands tickets to Claude Code.
 *
 * A prefix and not an id, unlike the three above, and that is the whole point:
 * `workActionId` appends the tickets so **each handoff gets its own tab**. Reuse is right for a commit
 * or a branch, where a second click means "do that again"; it is wrong here, where the tab holds a
 * long-lived interactive session. Shared, a second handoff found the first one still running and
 * `runProjectCommand` handed back the tab it was already in: the new prompt never ran, and the only
 * symptom was a session that ignored you.
 *
 * Still carries `RESERVED_ACTION_PREFIX`, which is what `isUnreachable` checks with `startsWith`, so a
 * suffixed id stays exempt from the reconciliation that closes tabs whose action has disappeared.
 */
export const TRIAGE_WORK_ACTION_ID = `${RESERVED_ACTION_PREFIX}triage-work`;

/**
 * The tab a handoff belongs to: one per set of tickets, per project.
 *
 * Keyed on the tickets rather than unique per click, deliberately. Two clicks on the **same** ticket
 * should land in the session already working it, not start a second agent on the same worktree, which
 * is the one outcome worse than being blocked. Two clicks on **different** tickets get two tabs, which
 * is what was missing.
 *
 * Pure and exported: the reuse rule is invisible until it is wrong in one direction or the other.
 */
export function workActionId(issueKeys: readonly string[]): string {
  return `${TRIAGE_WORK_ACTION_ID}:${[...issueKeys].sort().join('-')}`;
}

/**
 * Action id **prefix** of the tabs where a pull request's review feedback is treated.
 *
 * Its own prefix and deliberately never `workActionId`'s. `runProjectCommand` hands back a tab of the
 * same id instead of spawning a second one, which is right for two clicks on one ticket and wrong
 * here: a feedback pass sharing the ticket's id would land silently inside a live ticket session, the
 * prompt never running and the only symptom being a session that ignored you. The property that keeps
 * two agents off one worktree is held by the gate, not by the id.
 */
export const FEEDBACK_ACTION_ID = `${RESERVED_ACTION_PREFIX}pr-feedback`;

/** The tab a feedback pass belongs to: one per pull request, reused rather than doubled. */
export function feedbackActionId(slug: string, number: number): string {
  return `${FEEDBACK_ACTION_ID}:${slug}#${number}`;
}

/**
 * Action id of the tab that runs the worktree helper from the Worktrees tab.
 *
 * Reserved like the three above, so a settings save cannot close a removal mid-run. One id for the
 * three gestures and therefore one tab per project, reused once its process has ended: `new`, `mv` and
 * `rm` are the same conversation with the same helper about the same clone, and three ids would leave
 * three tabs of finished output where the useful history is the last one.
 */
export const WORKTREE_ACTION_ID = `${RESERVED_ACTION_PREFIX}worktree`;

/**
 * How many tickets one batch may hand over at once.
 *
 * A session working twenty tickets in a row is one nobody supervises, which is the opposite of why
 * this lands in a terminal tab at all. The cap is stated rather than silent: the view says how many
 * it is about to send.
 */
export const WORK_BATCH_LIMIT = 8;

/**
 * Shape a Jira key must have before it is put on a command line.
 *
 * The key travels into `dev <KEY>` inside an interactive bash, which is the one place in this app
 * where renderer input reaches a shell. Anchored and deliberately narrow — letters, then a dash,
 * then digits — so nothing that is not a ticket key can get through, whatever the list it came from.
 */
export const ISSUE_KEY_PATTERN = /^[A-Z][A-Z0-9_]*-\d+$/;

/**
 * Shape a GitHub `owner/repo` must have before it is put on a command line.
 *
 * Same reasoning as the key above, one layer out: a slug reaches `gh` as an argument, and it is
 * resolved from a git remote rather than typed, so anything that does not look like a repository
 * name is a sign something else went wrong. Anchored, one slash, and the character set GitHub
 * itself allows.
 */
export const REPO_SLUG_PATTERN = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;

/**
 * The only story point values this app will write.
 *
 * A Fibonacci-style scale, because that is what the estimate is asked for in and what a board is
 * planned in; a model handed a free numeric field answers 4, 6 or 7.5 often enough that the value has
 * to be snapped to something a human would have chosen. Anything outside the scale is rounded to the
 * nearest member, and anything that is not a finite positive number is refused outright rather than
 * defaulted: no estimate is an honest state, an invented one is not.
 *
 * 21 is the top on purpose. A ticket estimated above that is one to split, and writing a bigger number
 * would record an estimate nobody intends to plan against.
 */
export const STORY_POINT_SCALE: readonly number[] = [1, 2, 3, 5, 8, 13, 21];

/**
 * The largest estimate a ticket may carry and still be offered as an unattended run.
 *
 * On `STORY_POINT_SCALE`, and quoted verbatim in the triage prompt: the model has to be judged by the
 * rule it was given, or the app vetoes answers to a question it never asked and the reader watches a
 * flag disappear with nothing saying why. 3 is the prompt's own "a day of work with no unknown"; 5 is
 * where a ticket starts being a feature, and a feature run unattended is a pull request nobody can
 * review in one sitting.
 */
export const AUTONOMY_MAX_POINTS = 3;

/**
 * What `trimDescription` appends when a ticket's text did not fit the prompt's budget.
 *
 * Here rather than beside the prompt because two modules need it and they are on opposite sides of
 * the main/renderer line: the prompt writes it, and the autonomy guardrail reads it back off the
 * stored ticket to refuse a run judged from an extract. Two copies of the string is a guardrail that
 * stops firing the day somebody rewords the prompt, with no error anywhere.
 */
export const DESCRIPTION_TRUNCATED_MARK = '[description truncated]';

/**
 * Which of the three handoffs a set of tickets is being sent through.
 *
 * `ask` is the original gesture: an interactive session on the ticket, which stops and asks whenever
 * the work needs a decision. `plan` is the same session started in the agent's plan mode, with the
 * same skill. `auto` runs the whole thing to an open pull request without stopping, and it is offered
 * only for tickets `canRunUnattended` cleared.
 *
 * On the channel rather than derived in the main process from the stored verdict, deliberately. The
 * guardrails are evaluated where the button is drawn, and re-deriving them behind the click would be
 * a second answer to the same question, free to disagree with the label the reader just pressed.
 */
export type TriageHandoff = 'ask' | 'auto' | 'plan';

/* ------------------------------------------------------------------ *
 * GitHub checks
 * ------------------------------------------------------------------ */

/**
 * Outcome of a pull request's checks.
 *
 * `no-checks` is distinct from `passing` on purpose: two open pull requests on the real
 * repository returned an empty rollup, and showing that as green would be a lie.
 */
export type ChecksVerdict =
  | 'no-pr'
  | 'no-checks'
  | 'pending'
  | 'passing'
  | 'failing'
  | 'unknown';

/* ------------------------------------------------------------------ *
 * GitHub Actions runs
 * ------------------------------------------------------------------ */

/**
 * Whether a repository has a workflow run in flight.
 *
 * Repository-wide, unlike `ChecksVerdict` right next to it, and that is the point: a run started by a
 * merge to the trunk makes the project busy just as much as one started by the branch the row shows.
 * The column answers "is CI working on this project", not "is my branch green".
 *
 * `no-runs` is kept apart from `idle` for the reason `no-checks` is kept apart from `passing`: a
 * repository that never ran a workflow is not a repository whose workflows have all finished, and
 * flattening the two would claim a CI setup that does not exist.
 */
export type WorkflowsVerdict = 'running' | 'idle' | 'no-runs' | 'no-repo' | 'unknown';

export interface WorkflowsState {
  readonly verdict: WorkflowsVerdict;
  /** Runs executing right now. */
  readonly running: number;
  /** Runs accepted but not started: no free runner, a pending approval, a concurrency group. */
  readonly queued: number;
  /** ISO timestamp of the last successful lookup. */
  readonly checkedAt: string | null;
  readonly error: string | null;
}

/* ------------------------------------------------------------------ *
 * Pull requests
 * ------------------------------------------------------------------ */

/**
 * Where a pull request stands with its reviewers.
 *
 * `none` is **not** an approval: `gh` reports an empty `reviewDecision` when the repository requires no
 * review at all, and painting that green would say something GitHub never said.
 */
export type PrReview = 'approved' | 'changes-requested' | 'review-required' | 'none';

/** One open pull request, reduced to what answers "does this need me?" at a glance. */
export interface PullRequest {
  readonly number: number;
  readonly title: string;
  readonly url: string;
  /** Head branch, the name you would check out. */
  readonly branch: string;
  readonly authorLogin: string;
  readonly isDraft: boolean;
  readonly review: PrReview;
  /** Same verdict vocabulary as a project row, including `no-checks` distinct from `passing`. */
  readonly checks: ChecksVerdict;
  readonly passed: number;
  readonly failed: number;
  readonly pending: number;
  /**
   * Whether it involves the signed-in user, computed locally from the payload.
   *
   * Two flags rather than one "mine": the list shows why a pull request concerns you, and asking GitHub
   * for the union would have cost two calls per repository since its search has no usable `OR`.
   */
  readonly isAuthor: boolean;
  readonly isReviewer: boolean;
  /** When it was opened, ISO. Empty when the payload did not carry it. */
  readonly createdAt: string;
  readonly updatedAt: string;
  /**
   * Sha of the head commit, as the poll last saw it.
   *
   * **For display and for comparison, never for a write.** It rides the `gh pr list` call the tab
   * already makes, so it is up to one poll interval out of date: it is what lets the renderer mark a
   * stored review stale on every repaint with no round trip, and it is exactly what a write path must
   * not trust. Anything that posts re-reads the sha itself, immediately before posting, the same rule
   * that makes `push` re-read its upstream at click time.
   *
   * Empty when the payload did not carry it, and an empty sha is never "current": the direction to be
   * wrong in is the one that asks for another review.
   */
  readonly headSha: string;
  /**
   * Files the pull request touches, for the team's 20-file rule.
   *
   * Free: `changedFiles` is served by the same `gh pr list --json` call, verified against the CLI.
   * The rule is a soft one nothing enforces, so the number is shown rather than acted on.
   */
  readonly changedFiles: number;
}

/**
 * Which pull requests the tab lists.
 *
 * `mine` is the question the tab was built to answer ("does this need me?"), `all` is the one it kept
 * failing to answer ("what is open on this repository?"). Two sub-tabs rather than a widened filter,
 * because the counts differ and a single list would have to pick which number to show. Both are
 * computed from the **same payload**: `gh pr list` already returns every open pull request, so the
 * second view costs no extra call.
 */
export type PullScope = 'mine' | 'all';

/** Pull requests of one watched repository, plus why there might be none. */
export interface RepoPulls {
  readonly projectId: ProjectId;
  readonly label: string;
  /** `owner/repo`, or null when the project's remote is not a GitHub one. */
  readonly slug: string | null;
  readonly pulls: PullRequest[];
  readonly checkedAt: string | null;
  readonly error: string | null;
}

/* ------------------------------------------------------------------ *
 * Pull request review
 * ------------------------------------------------------------------ */

/**
 * What the review concluded about one pull request.
 *
 * Four, and the split is about **what gets written**, not about shades of opinion. Only
 * `request-changes` posts by itself; `approve` and `comment` wait for a click; and `unclear` is the
 * fallback for an answer that could not be read, which is what keeps the one verdict that writes to
 * somebody else's pull request unreachable by a parse failure. Reversing that, so an unreadable
 * answer fell back to the posting verdict, is the only way this could write nonsense onto a
 * colleague's work with nobody having chosen it.
 *
 * `comment` was not asked for and earns its place: without a middle rung, every nit is either
 * inflated into a blocking review or dropped in silence, and a model told "post only blockers"
 * inflates.
 */
export type PullVerdict = 'approve' | 'comment' | 'request-changes' | 'unclear';

export const PULL_VERDICTS: readonly PullVerdict[] = [
  'approve',
  'comment',
  'request-changes',
  'unclear',
];

/**
 * One point the review makes about one place in the diff.
 *
 * `blocking` is a boolean and not a scale, deliberately. A scale invites a threshold, a threshold
 * invites arguing about where it sits, and the question this feature answers is binary: does this
 * stop the merge or not.
 */
export interface PullFinding {
  /**
   * Stable id, derived from the file and the title rather than invented by the model.
   *
   * It is printed in the posted body, so the stored review, the tab, the GitHub thread and a human's
   * reply all name the same thing. A model-generated id would change between two runs over the same
   * unchanged finding, which is exactly what idempotency cannot tolerate.
   */
  readonly id: string;
  /** Path as the diff spells it. A finding about the pull request as a whole carries an empty path. */
  readonly path: string;
  /** Line in the new file, or `null` for a finding about the change as a whole. */
  readonly line: number | null;
  readonly blocking: boolean;
  readonly body: string;
}

/**
 * One remark the review bot had already left on the pull request.
 *
 * Kept as **input to the run**, never as a gate. The team's own rule is to judge the bot on the
 * merits, its suggestions having been seen to reintroduce what a pull request had just removed, and
 * a correct remark can still be about behaviour that predates the branch.
 */
export interface BotFinding {
  readonly path: string;
  readonly line: number | null;
  /**
   * The badge exactly as the bot wrote it, lowercased and nothing more.
   *
   * **Never mapped onto a scale of ours.** Only `critical` and `medium` have ever been observed on
   * this team's pull requests, and the levels above and below are not enumerated anywhere. A union
   * type would have to invent a bucket for a badge nobody has verified, and a finding filed under a
   * level the bot never used is worse than one filed under its own word.
   */
  readonly severity: string;
  readonly body: string;
}

/** What was actually written to GitHub, and against which head. */
export interface PostedReview {
  readonly at: string;
  /** The sha the review was posted about, which `commit_id` pinned it to on GitHub. */
  readonly headSha: string;
  readonly event: 'request-changes' | 'comment' | 'approve';
  readonly url: string;
  /** GitHub's own id. The only thing that makes a review dismissable or retractable afterwards. */
  readonly reviewId: number;
}

export interface PullReview {
  /** `owner/repo`. The pull request's identity, which survives a project being renamed or re-pathed. */
  readonly slug: string;
  readonly number: number;
  /** From `gh`, never from the model: it is asked to judge, not to restate. */
  readonly title: string;
  readonly branch: string;
  readonly authorLogin: string;
  /** The head the review is about. Everything to do with staleness hangs off this one field. */
  readonly headSha: string;
  readonly verdict: PullVerdict;
  readonly summary: string;
  readonly findings: readonly PullFinding[];
  readonly changedFiles: number;
  /** `changedFiles > PR_FILE_SOFT_LIMIT`, computed here rather than asked of the model. */
  readonly oversized: boolean;
  /**
   * Whether anything may be written to GitHub about this pull request.
   *
   * False on a draft and on your own, and the second one is not taste: GitHub refuses both
   * `--approve` and `--request-changes` on your own pull request, so posting would surface as an
   * API error at the end of a run that cost minutes. The verdict is still computed and still shown,
   * which on your own draft is the useful half.
   */
  readonly postable: boolean;
  readonly bot: readonly BotFinding[];
  /**
   * When this verdict was reached.
   *
   * Per review and not only per run, because an incremental run merges what it just concluded with
   * what an earlier one did: `PullReviewRun.ranAt` then says when the repository was last read,
   * which is not when this row was decided.
   */
  readonly reviewedAt: string;
  readonly posted: PostedReview | null;
  /** Set when this one pull request failed; the others in the run are unaffected. */
  readonly error: string | null;
}

/** Why a pull request was left out of a run. Counted and shown, never dropped in silence. */
export interface PullReviewSkips {
  /** Not asking for review yet. The bot already reviews drafts; a second one is noise. */
  readonly draft: number;
  /** Opened by a bot (dependabot, renovate): nobody is waiting on a human opinion. */
  readonly bot: number;
  /** Somebody has already requested changes, so it is blocked; a second block says nothing. */
  readonly blocked: number;
  /** A verdict already exists for this exact head. Only ever non-zero in `new` mode. */
  readonly alreadyReviewed: number;
  /** A diff too large to be read honestly. Skipped rather than truncated. */
  readonly tooLarge: number;
  /** Past the run's cap. Named in `deferred`, never dropped in silence. */
  readonly overLimit: number;
}

/** The last run over one repository. Kept even when its last review is dismissed. */
export interface PullReviewRun {
  readonly slug: string;
  /** When the repository was last **read**, which after a merge is not when each row was concluded. */
  readonly ranAt: string;
  readonly skipped: PullReviewSkips;
  /** Pull requests the cap deferred, named so the run never truncates in silence. */
  readonly deferred: readonly string[];
  readonly error: string | null;
}

/**
 * How much a run is asked to read.
 *
 * `all` reviews every eligible open pull request; `new` reviews only those no stored verdict covers
 * **at their current head**, so a pull request reviewed yesterday and pushed to since counts as new;
 * `pull` is one pull request and always re-reviews it, which is what the row button means whether it
 * reads `Review` or `Review again`.
 *
 * `projectId` narrows `all` and `new` to one repository, which is what the buttons on a repository
 * row do; `null` is every followed repository, which is what the buttons in the bar do.
 */
export type PullReviewTarget =
  | { readonly kind: 'all'; readonly projectId: ProjectId | null }
  | { readonly kind: 'new'; readonly projectId: ProjectId | null }
  | { readonly kind: 'pull'; readonly projectId: ProjectId; readonly number: number };

/**
 * Where a run has got to.
 *
 * `posting` is a phase of its own and it comes last, after every verdict is in. That is what makes
 * the stop button mean something: stopping during the review posts nothing at all, stopping during
 * the posting stops before the next one.
 */
export type PullReviewPhase = 'reading' | 'reviewing' | 'posting' | 'done';

export interface PullReviewProgress {
  readonly target: PullReviewTarget;
  readonly phase: PullReviewPhase;
  /** Human-facing line, such as `web-app#588: reading list.component.ts`. */
  readonly detail: string;
  readonly steps: number;
  readonly startedAt: string;
  /** How many pull requests this run will read, known once the selection is made. */
  readonly pulls: number;
  readonly done: number;
}

export interface PullReviewState {
  /** Keyed `${slug}#${number}`. */
  readonly reviews: Readonly<Record<string, PullReview>>;
  /** Keyed by slug. */
  readonly runs: Readonly<Record<string, PullReviewRun>>;
  readonly running: boolean;
  readonly progress: PullReviewProgress | null;
  readonly error: string | null;
  /**
   * Why writing to GitHub is impossible right now, or `null` when it is possible.
   *
   * A sentence and not a boolean, because every reason has a different fix: the setting is off, or
   * `gh` is not signed in. A disabled button whose reason is not on screen is a button that looks
   * broken.
   */
  readonly writesBlocked: string | null;
}

/* ------------------------------------------------------------------ *
 * Jira
 * ------------------------------------------------------------------ */

/**
 * Coarse state of an issue, from Jira's own status **category** rather than its status name.
 *
 * Names are per-project and renamed at will ("En review", "Ready for QA"); the category is the only part
 * of a Jira workflow that means the same thing everywhere.
 */
export type IssueStage = 'todo' | 'in-progress' | 'done' | 'unknown';

export interface JiraIssue {
  readonly key: string;
  readonly summary: string;
  /** The status as configured, shown as written since that is what the team says out loud. */
  readonly status: string;
  readonly stage: IssueStage;
  readonly type: string;
  /** Display name, or an empty string when unassigned. */
  readonly assignee: string;
  readonly isMine: boolean;
  readonly url: string;
  readonly updatedAt: string;
  /**
   * Where the ticket lives. `local` is a Markdown file on this machine, merged into the Tickets tab
   * by the renderer only: the main process, and the rules that read Jira, never see one.
   */
  readonly source: TicketSource;
}

export type TicketSource = 'jira' | 'local';

/** A Jira connection as typed in the settings, before it is saved. */
export interface JiraTestDraft {
  readonly siteUrl: string;
  readonly email: string;
  readonly projectKeys: readonly string[];
  /** Empty means the token already stored. */
  readonly token: string;
}

/** A newer release than the running one, and where to get it. */
export interface UpdateNotice {
  readonly version: string;
  /** The installer itself when the release carries it, the release page otherwise. */
  readonly download: string;
  readonly page: string;
}

/** How the Tickets tab draws its tickets. */
export type TicketsLayout = 'board' | 'list';

/**
 * A move an issue can make right now, as Jira reports it.
 *
 * Read per issue rather than derived from a status list: a workflow decides which moves are legal from
 * where, and the `id` is what the move is made with.
 */
export interface IssueTransition {
  readonly id: string;
  /** The status it lands on, which is what the user is choosing. */
  readonly label: string;
  /**
   * Category of the status it lands on, so a transition can be chosen by meaning and not by name.
   *
   * The same reason an issue's own stage comes from `statusCategory`: names are per-project and
   * renamed at will ("In review", "Ready for QA", "Développement"), and code looking for the string
   * "in progress" finds nothing on a site that never used that word. `unknown` when the payload
   * carries no destination at all, which is also when `label` falls back to the transition's verb.
   */
  readonly stage: IssueStage;
}

/** One of the two saved views of the Jira tab. */
export type JiraViewId = 'sprint' | 'mine';

export interface JiraView {
  readonly id: JiraViewId;
  readonly label: string;
  readonly issues: JiraIssue[];
  readonly checkedAt: string | null;
  readonly error: string | null;
  /**
   * Whether the search came back full, and is therefore probably missing issues.
   *
   * One request and no pagination, so a sprint bigger than the cap is silently cut. That was
   * tolerable while the searches excluded everything already done; a sprint carries its finished
   * work for its whole length, so including it is what makes the ceiling reachable in practice.
   *
   * Reported rather than guessed around: this cannot tell a sprint of exactly the cap from one of
   * twice it, and saying "there may be more" on the rare exact hit is the harmless half of that.
   */
  readonly truncated: boolean;
}

/** Everything the Jira tab needs, including why it might be empty. */
export interface JiraState {
  /** False until a site, an email and a token are all configured. */
  readonly configured: boolean;
  readonly views: JiraView[];
}

/** Jira connection, without the token: that one is encrypted in its own file. */
export interface JiraConfig {
  /** Site root, for instance `https://example.atlassian.net`. */
  readonly siteUrl: string;
  /** Account email, the user half of the API token's basic auth. */
  readonly email: string;
  /** Project keys to look at, `PROJ` and the like. */
  readonly projectKeys: readonly string[];
  /** Whether a token is stored. Never the token itself: it only ever travels towards the main process. */
  readonly hasToken: boolean;
}

/* ------------------------------------------------------------------ *
 * Aggregated row
 * ------------------------------------------------------------------ */

/** Everything the table needs for one project. */
export interface ProjectRow {
  readonly project: Project;
  readonly server: ServerState;
  readonly git: GitState | null;
  readonly workflows: WorkflowsState | null;
}

/* ------------------------------------------------------------------ *
 * Terminal
 * ------------------------------------------------------------------ */

/** A named shell launcher, in the spirit of Windows Terminal profiles. */
export interface ShellProfile {
  readonly id: string;
  readonly label: string;
  /** Absolute path to the executable. */
  readonly file: string;
  readonly args: readonly string[];
  /** Starting directory. */
  readonly cwd: string;
  /** True when found on this machine rather than declared by the user. */
  readonly detected: boolean;
}

/**
 * Identifier of one live terminal.
 *
 * Sessions are keyed by their own id rather than by project, because a terminal is no longer tied
 * to a project: a shell tab belongs to nothing, and a project can have output from a `start` and a
 * `commit` at different times.
 */
export type TerminalId = string;

/** What a terminal session is for, which decides how its exit is interpreted. */
export type TerminalKind = 'project' | 'shell';

/**
 * What the app knows about the coding agent it launched in a session.
 *
 * Recorded **at the spawn**, from the settings as they were then, and never re-derived: the model
 * and the profile can both be changed in the settings while a session runs, and a panel that
 * re-read them would report what the NEXT session will use as though it were what this one is
 * using. This is a fact about a process, so it is captured with the process.
 *
 * Deliberately agnostic. Everything here is what this app itself decided, so it is as true of Codex
 * or OpenCode as of Claude Code. Anything read out of an agent's own files afterwards is a bonus
 * layered on top, and is allowed to be missing.
 */
export interface SessionAgent {
  /** The profile's label at launch: `Claude Code`, `Codex`, whatever the user configured. */
  readonly label: string;
  /** The model pinned at launch. Empty means none was, and the CLI chose for itself. */
  readonly model: string;
  /** The file an agent of this profile reads its instructions from: `CLAUDE.md`, `AGENTS.md`. */
  readonly instructionFile: string;
  /** When the process was spawned, ISO. */
  readonly startedAt: string;
  /**
   * The conversation this session can be reopened on after a restart, when it has one.
   *
   * Given through `sessionArgs`, or returned by Codex's local app-server before the tab opens.
   * Absent for an agent the profile cannot resume and for the runs whose life cycle
   * belongs to something else (the feedback pass, a routine), which therefore never come back.
   */
  readonly conversation?: AgentConversation;
  /**
   * Set when this session was meant to come back after a restart and its agent profile could not
   * name its conversation (no session or resume arguments, the case of a Codex profile). Recorded
   * so the next launch can say the tab did not come back, and why. Absent on the runs excluded on
   * purpose (the feedback pass, a routine), which nobody expects back.
   */
  readonly unresumable?: true;
}

/** A resumable conversation: its id, and whether it was opened in plan mode. */
export interface AgentConversation {
  readonly id: string;
  /** Codex ids must not be handed to another CLI after the agent setting changes. */
  readonly provider?: 'codex';
  /**
   * Plan mode, so a resumed session comes back through `planArgs`: resumed through the ordinary
   * command it would skip every permission prompt the plan was opened to keep.
   */
  readonly plan: boolean;
}

/**
 * What came of asking for an agent tab.
 *
 * A message and not a bare `null`, and the null is what shipped first: three ways to refuse, all of
 * them silent, so a click that resolved nothing looked exactly like a button that was not wired. A
 * refusal the user cannot see is worse than an error.
 */
export interface AgentOpenResult {
  readonly terminalId: TerminalId | null;
  /** Empty when it worked. The reason otherwise, ready to show. */
  readonly message: string;
}

/** An agent tab of the previous run that was not reopened at this launch, and why. */
export interface AgentNotReopened {
  readonly title: string;
  /** Ready to show after the title. */
  readonly reason: string;
}

/**
 * A sentence the reader wrote about a session, and the only unverified thing on a card.
 *
 * Kept on the session and not in the renderer, unlike the card positions, for one reason: the
 * ticket handoff seeds it, and the handoff happens in the main process. A note held renderer-side
 * would have no home at the moment the only writer that scales is trying to write one.
 *
 * It dies with the session, deliberately. A note keyed on a session id cannot outlive it, and the
 * seeded half comes back on its own: a restart kills the sessions, the next handoff rebuilds the
 * note from `triage.json`. What is genuinely lost is a note typed by hand on a hand-opened shell,
 * which is the accepted cost of not inventing a second, durable key for the same field. An agent
 * session is the exception: it is reopened on its conversation, and its note with it.
 */
export interface SessionNote {
  readonly text: string;
  /** ISO instant it was last written, which is what lets a card say how old it is. */
  readonly writtenAt: string;
}

export interface TerminalSession {
  readonly id: TerminalId;
  readonly title: string;
  readonly kind: TerminalKind;
  /**
   * Project this tab belongs to, so server state updates reach the right row.
   *
   * Also set on a **shell** opened in a repository, which is what lets that shell be found again
   * instead of a new one being stacked on every click. A shell therefore has a `projectId` and no
   * `actionId`: anything walking these two fields must treat that pair as valid.
   */
  readonly projectId: ProjectId | null;
  /** Action that opened this tab. Null for a shell, including a repository shell. */
  readonly actionId: string | null;
  /**
   * What kind of thing is running: a long-lived `server`, a one-shot `task`, or null for a shell.
   *
   * Comes from the action's own configured role. Exposed to the renderer because it is what tells a dev
   * server from a Claude Code session: the Cards board draws a server's phase on its card. `closable`
   * is already derived from it in the main process.
   */
  readonly role: ActionRole | null;
  /** Set for `shell` sessions. */
  readonly profileId: string | null;
  readonly cwd: string;
  /** What this session is for, in the reader's own words, or `null`. */
  readonly note: SessionNote | null;
  /** False once the process has exited; the tab stays so its output can still be read. */
  readonly running: boolean;
  /**
   * How the process ended, or `null` while it is still going.
   *
   * The main process has always known this and kept it to itself. It is published because the
   * difference between a task that finished and one that failed is the only "something needs you"
   * signal this app can state for a session that is not a dev server: everything else it knows is
   * output timing, and a finished session and a session waiting for an answer are both silence.
   */
  readonly exitCode: number | null;
  /**
   * Whether the process was ended on purpose, by `Stop` or by closing the tab.
   *
   * Paired with `exitCode` and not derivable from it: killing a process gives it a non-zero code, so
   * the code alone reports every deliberate stop as a failure. This is what separates a build the
   * user cancelled from a build that broke.
   */
  readonly stoppedOnPurpose: boolean;
  /**
   * Whether the tab can be closed.
   *
   * Derived from live state rather than stored: a one-shot task is always closable, a shell always
   * is, and a `server` action only once it has stopped, so `Stop` stays the deliberate way to end a
   * build.
   */
  readonly closable: boolean;
  /** True once the user renamed the tab, which stops the title being re-derived on a rerun. */
  readonly renamed: boolean;
  /**
   * The agent running in this tab, or `null` when there is none.
   *
   * Null for a shell, a dev server and any ordinary project command. It is what separates the tabs
   * the Agents tab lists from the rest, and it is set by the caller that spawned an agent rather
   * than guessed from the command line: an action can run anything, and matching on the word
   * `claude` would classify a `git log --grep claude` as a coding agent.
   */
  readonly agent: SessionAgent | null;
}

/**
 * Which way a split puts the new pane.
 *
 * Only a **gesture**, since the grid was introduced: panes fill it left to right and top to bottom,
 * so where a new one lands is decided by `terminalColumns` and not by this. What it still decides is
 * whether splitting is worth doing at all in the current shape, and it is what the two menu entries
 * and the two chords are named after.
 */
export type PaneDirection = 'columns' | 'rows';

/**
 * Panes per row, when the surface should keep them all on one line.
 *
 * A sentinel rather than a big number, because "as many columns as there are panes" is a different
 * statement from "three columns": it grows with the next split instead of wrapping to a second row.
 * It is the value this app shipped with before the grid, and therefore the default, so a user who
 * never opens the picker sees exactly what they saw before.
 */
export const PANE_COLUMNS_AUTO = 0;

/**
 * Most columns the picker offers.
 *
 * Three, and the reason is vertical rather than horizontal. Past two rows a cell is under a fifth of
 * the window, which is around nine lines of terminal here, and a Claude Code session spends five to
 * six of them on its own frame and status line. A fourth column only makes sense on a surface that
 * can take the whole window, which this one cannot while the project strip is open.
 */
export const PANE_COLUMNS_MAX = 3;

/**
 * How the surface is divided, and what each division holds.
 *
 * Held by the main process next to the sessions themselves, and it is now the **only** record of the
 * tab order: a group owns its tabs, so there is no second ordering to drift from. The renderer
 * restarts on every hot reload, so keeping it there would lose it several times a minute in
 * development. Empty only when no session exists at all.
 */
export interface TerminalLayout {
  /**
   * Panes per row: `PANE_COLUMNS_AUTO`, or 1 to `PANE_COLUMNS_MAX`.
   *
   * The **rows are derived**, never stored, and that is the whole difference with the preset systems
   * this was modelled on. A preset that fixes both axes also fixes a maximum number of panels, and
   * the panes past it have to go somewhere: hidden, in those designs. Hiding a pane here would hide
   * a session, which is precisely the state `normalizeGroups` exists to make impossible, since a
   * session with no tab anywhere is unreachable and unkillable while its process keeps running. One
   * number, and the grid grows downwards instead.
   */
  readonly columns: number;
  /** The panes, in display order. Each carries its own tabs. */
  readonly groups: readonly TerminalGroup[];
}

/** Chunk of terminal output. */
export interface TerminalChunk {
  readonly terminalId: TerminalId;
  readonly data: string;
}

/** Terminal geometry, pushed when the pane is resized. */
export interface TerminalSize {
  readonly cols: number;
  readonly rows: number;
}

/**
 * The answer an editor window gets when it asks for its program to start.
 *
 * `title` is the file it edits, for the window's own heading; `message` says why nothing started.
 */
export interface EditorStart {
  readonly ok: boolean;
  readonly title: string;
  readonly message: string;
}


/** Request to open a shell tab. */
export interface OpenShellRequest {
  readonly profileId: string;
  /** Overrides the profile's starting directory, used by the per-repository action. */
  readonly cwd?: string;
  /** Title override, so a repo-scoped shell can say which repo it is in. */
  readonly title?: string;
}

/* ------------------------------------------------------------------ *
 * Theme
 * ------------------------------------------------------------------ */

export type ThemeMode = 'light' | 'dark' | 'system';
export type ResolvedTheme = 'light' | 'dark';

export interface ThemeState {
  readonly mode: ThemeMode;
  readonly resolved: ResolvedTheme;
}

/* ------------------------------------------------------------------ *
 * Settings
 * ------------------------------------------------------------------ */

/**
 * Terminal font size, in CSS pixels.
 *
 * Lives here so the store's clamp, the settings field and the pane's own fallback all read the same
 * three numbers. The bounds are what stays legible: below the minimum xterm's cell grid stops being
 * readable, above the maximum a single tab fits almost nothing.
 */
export const TERMINAL_FONT_SIZE = { default: 14, min: 9, max: 28 } as const;

/**
 * Interface font size, in CSS pixels: the base of the type ladder in `tokens.css`.
 *
 * Separate from `TERMINAL_FONT_SIZE` because the two answer different questions — "can I read the
 * app" against "how much output fits in a pane" — and one number for both would force a compromise
 * neither side wants. Every size in the interface is a **ratio** of this one (`--font-3xs` to
 * `--font-xl`), so the ladder keeps its proportions at any value.
 *
 * The bounds are narrower than the terminal's on purpose: this size drives text inside boxes whose
 * padding is fixed, so far past 17px a tab row or a pill starts to crowd its own borders. The
 * terminal, being a grid of its own, has no such ceiling.
 */
export const UI_FONT_SIZE = { default: 13, min: 11, max: 17 } as const;

/** Which view the top strip shows. The terminal below is unaffected by this choice. */
export type StripTab =
  | 'projects'
  | 'pulls'
  | 'jira'
  | 'git'
  | 'decisions'
  | 'worktrees'
  | 'automations'
  | 'vault'
  | 'extensions'
  | 'explorer'
  | 'today';

/**
 * Every tab, in display order, as a value.
 *
 * ⚠️ **The list exists because two gates kept drifting from it.** A tab has to be accepted by
 * `asPatch` on its way out of the renderer AND by `asStrip` on its way into the store, and each was
 * a hand-written chain of `||`. `triage` was missing from the second for a version; two later tabs
 * were missing from the first until 2026-09-26, so quitting on either reopened on
 * `projects`. Both times the symptom was silence, and both times a comment warning about it was
 * sitting directly above the chain that was wrong.
 *
 * Adding a tab is now one entry here. The same rule `TRIAGE_VERDICTS` and `TRIGGER_KINDS` already
 * follow: a union that something has to test at runtime needs its members as a value, or the test
 * is a copy that ages.
 *
 * The order is the display order, the same as the buttons in `index.html`. It was the order the
 * tabs were added in until 2026-10-02, when it was rearranged on request to follow the work:
 * projects, pull requests, worktrees, tickets, triage (decisions since 14.0.0, in the same place),
 * git, then the tools. A new tab still goes at
 * the END, because inserting one moves the others under a cursor that has learnt where they are.
 * Today is the one exception, first on request: it is the summary the day starts from.
 */
export const STRIP_TABS: readonly StripTab[] = [
  'today',
  'projects',
  'pulls',
  'worktrees',
  'jira',
  'decisions',
  'git',
  'automations',
  'vault',
  'extensions',
  'explorer',
];

/** Whether an unknown value names a tab. The one test both gates run. */
export function isStripTab(value: unknown): value is StripTab {
  return STRIP_TABS.some((tab) => tab === value);
}

/**
 * What the coding agent on this machine has been doing, read from its own files.
 *
 * Two halves that do not agree about "now", which is the whole point of handing them over together:
 * `activity` comes from a log appended on every prompt and is live to the second, `stats` comes from
 * a cache Claude Code rebuilds on its own schedule and can be weeks behind. Either is `null` when
 * the file behind it is absent or unreadable, which is "nothing to show" and never an error.
 */
/**
 * The rules, and what the last tick made of them.
 *
 * `notice` and `refusals` are stored facts rather than toasts, the rule the feedback watcher's row
 * already follows: a rule that refused to run is a row that sits there doing nothing, and a reason
 * recorded where nobody can read it is the failure this whole design argues against.
 */
export interface AutomationState {
  readonly rules: readonly AutomationRule[];
  /** Per rule, the targets it has already acted on and that are still true. */
  readonly ledger: Readonly<Record<string, readonly string[]>>;
  readonly lastRun: Readonly<Record<string, string>>;
  /** What the last tick ran, newest first, capped for display. */
  readonly recent: readonly string[];
  /** Why something did not run. Cleared by the next tick that runs cleanly. */
  readonly refusals: readonly string[];
}

/** What a vault gesture answers: whether it happened, and one sentence about it. */
export interface VaultResult {
  readonly ok: boolean;
  readonly message: string;
}

/**
 * A sprint offered for triage.
 *
 * Read from the Agile API rather than from an issue's sprint field: that field is a
 * `customfield_xxxxx` whose number differs per site, the same reason story points are not shown in
 * the Jira tab. A board endpoint answers the same question without guessing an id.
 */
export interface Sprint {
  readonly id: number;
  readonly name: string;
  /** `active` or `future`. Closed sprints are not offered: there is nothing left to plan in them. */
  readonly state: string;
  readonly boardName: string;
}

/**
 * What the triage says about one ticket: can it be acted on today.
 *
 * Four, where there were five. `backend` was two facts wearing one label, "the front-end cannot build
 * this because the endpoint does not exist" and "this work belongs to a server", and they pull in
 * opposite directions: the first stops being true the day somebody ships an endpoint, the second never
 * stops being true. A reader sorting on one of them was always sorting on the other by accident. The
 * blocker is now `blocked` with the missing field named in `reason`; the side of the stack moved to
 * `TicketDomain`, its own axis, and a specified server ticket is `ready` like any other.
 *
 * The order is load bearing: it is the sub-tab order, and `firstFilledVerdict` reads it to open on
 * what can be built before what is waiting on somebody.
 */
export type TriageVerdict = 'ready' | 'needs-decision' | 'unclear' | 'blocked';

export const TRIAGE_VERDICTS: readonly TriageVerdict[] = [
  'ready',
  'needs-decision',
  'unclear',
  'blocked',
];

/**
 * Which side of the stack a ticket is on.
 *
 * A second axis and not a fifth verdict, because a verdict answers "can this be acted on today" and a
 * domain never changes with the answer. It also stopped being a way of saying "not for you": the work
 * on both sides is in scope, and what the domain decides now is which workflow an unattended run would
 * follow, front-end getting a dev server and a team announcement where backend gets neither.
 *
 * `unknown` is a member rather than `domain: TicketDomain | null` on purpose. Every lookup here is an
 * exhaustive `Record`, and that exhaustiveness is what turns removing a verdict into a compile error
 * instead of a hunt; `null` would buy a conditional at every site and give it up. It is also the same
 * answer `unclear` already is for a verdict: "this was not classified" is a statement, not a hole.
 * It draws no chip, a chip reading "unknown" being a word read to learn nothing.
 */
export type TicketDomain = 'front-end' | 'backend' | 'full-stack' | 'unknown';

export const TICKET_DOMAINS: readonly TicketDomain[] = [
  'front-end',
  'backend',
  'full-stack',
  'unknown',
];

export interface TriagedTicket {
  readonly key: string;
  readonly summary: string;
  readonly verdict: TriageVerdict;
  /** Which side of the stack the work is on. `unknown` when the analysis could not tell. */
  readonly domain: TicketDomain;
  /**
   * What the analysis CLAIMED about running this end to end with nobody watching.
   *
   * The claim and not the conclusion. The app re-judges it against `canRunUnattended`, whose rules are
   * ours and change with a version: storing the conclusion would leave a `true` on disk asserting a
   * rule set that no longer exists, with nothing on screen able to say so. Kept apart, a tightened
   * guardrail takes effect on the next paint rather than on the next analysis, and the tab can say
   * which of the two authors refused.
   */
  readonly claimsAutonomy: boolean;
  /** One sentence on why it landed there. Empty when the model gave none. */
  readonly reason: string;
  /** The closed question to answer, for `needs-decision`. Empty otherwise. */
  readonly question: string;
  /**
   * What answering the question sets in motion.
   *
   * The half that makes a question worth reading: "who does what next" is the difference between a
   * decision you can take in ten seconds and one you postpone because its consequences are unclear.
   */
  readonly next: string;
  /**
   * Story points the analysis thinks the ticket is worth, on `STORY_POINT_SCALE`.
   *
   * `null` when the model gave none or gave something off the scale, and that is a real answer rather
   * than a gap to fill with a default: `Work on this` writes this number to Jira, and a fabricated
   * estimate is a number a human will plan against. Asked of the analysis rather than computed at
   * click time, because it is the pass that actually read the description.
   */
  readonly estimate: number | null;
  readonly assignee: string;
  readonly status: string;
  /**
   * The ticket's own text, trimmed.
   *
   * Kept with the verdict so the overview can show what the analysis was actually reading. Without
   * it, judging a verdict means opening Jira in a browser, which is the trip this tab exists to
   * save.
   */
  readonly description: string;
  /**
   * ISO instant of the run that produced this verdict, or empty in a file written before 5.11.0.
   *
   * Per ticket and not only per result, because an incremental run merges what it just classified
   * with what an earlier run concluded: `TriageResult.analysedAt` then says when the sprint was last
   * read, which is not when this row's verdict was made. Without this field the bar's "Analysed just
   * now" would cover ten rows a week old, and a stale verdict reading as a fresh one is the failure
   * the whole coverage line exists to prevent.
   */
  readonly analysedAt: string;
}

/** The last analysis of one sprint, kept until that sprint is analysed again. */
export interface TriageResult {
  readonly sprintId: number;
  readonly sprintName: string;
  /** ISO instant, so the view can say how old the answer is. */
  readonly analysedAt: string;
  readonly tickets: readonly TriagedTicket[];
  /** Set when the run failed; the previous result is kept on screen and this explains why. */
  readonly error: string | null;
  /**
   * What the sprint held and the run was not given.
   *
   * Counted and shown rather than dropped in silence, the same rule that adds a forgotten ticket back
   * as `unclear`: a shortened list and a short sprint look identical on screen, and that is exactly
   * the failure nobody notices.
   */
  readonly skipped: TriageSkips;
}

/** Why a sprint's tickets were left out of a run. Zero on a sprint nobody has started. */
export interface TriageSkips {
  /** Already being worked on: `statusCategory` is `indeterminate`. */
  readonly inProgress: number;
  /**
   * Finished: `statusCategory` is `done`.
   *
   * Counted rather than silently dropped, like the other two. The sprint search is the Agile API's
   * `/sprint/{id}/issue`, which takes no status filter and hands back a closed sprint entire, so
   * without this rule a run paid a model to decide what could be started on tickets that were
   * already finished.
   */
  readonly done: number;
  /**
   * Left out by an incremental run because a verdict was already stored for them.
   *
   * Always zero after a full run, which is given everything the first rule leaves. Counted and shown
   * like the other one: an incremental run produces a list that looks exactly like a full one, and
   * the only thing saying "this run read two tickets, not twelve" is this number.
   */
  readonly alreadyAnalysed: number;
}

/**
 * How much of a sprint a run is asked to read.
 *
 * `full` classifies everything the sprint holds minus what is in progress, and replaces the stored
 * answer. `new` classifies only the tickets no stored verdict covers and **merges** the outcome into
 * the previous one, which is the everyday case: the PO drops three tickets into a running sprint and
 * re-reading the nine already classified costs minutes and tokens for verdicts nobody asked to
 * change.
 *
 * Defined by what is stored rather than by a creation date on purpose. "Added today" and "not yet
 * analysed" only coincide until the first ticket is created before a run and moved into the sprint
 * after it, and a date would silently skip exactly that one; the stored analysis is the only record
 * of what has actually been read.
 */
export type TriageMode = 'full' | 'new';

/**
 * Where a run has got to.
 *
 * Named after what the reader sees rather than after the protocol: `reading` covers every tool the
 * model uses to open the codebase, and `answering` is the stretch where nothing else will happen
 * until the verdicts land, which is exactly when a silent screen looks broken.
 */
export type TriagePhase = 'starting' | 'fetching' | 'reading' | 'answering' | 'done';

/**
 * Live state of the running analysis.
 *
 * Deliberately not a percentage. Nothing here knows how long a run takes, and a bar that fills at a
 * pace nobody can predict is a promise the tab cannot keep: what it reports instead is real
 * activity, the file being opened and the time spent, which is what tells a slow run from a stuck
 * one.
 */
export interface TriageProgress {
  readonly sprintId: number;
  readonly phase: TriagePhase;
  /** Human-facing line, such as `Reading schema.graphql`. */
  readonly detail: string;
  /** Tool calls so far. A count that keeps moving is the proof the run is alive. */
  readonly steps: number;
  /** ISO instant the run started, so the view can show elapsed time without its own clock. */
  readonly startedAt: string;
  /** How many tickets the sprint holds, known as soon as Jira answers. */
  readonly tickets: number;
  /** The one ticket being read, when the run was asked for a ticket rather than a sprint. */
  readonly key?: string;
}

/** What analysing one ticket alone returns: the state, and the verdict or why there is none. */
export interface TriageTicketRun {
  readonly state: TriageState;
  readonly ticket: TriagedTicket | null;
  /** Why no verdict was produced; the stored analysis is untouched in that case. */
  readonly error: string | null;
}

export interface TriageState {
  readonly sprints: readonly Sprint[];
  /** Last analysis per sprint id, surviving restarts. */
  readonly results: Readonly<Record<string, TriageResult>>;
  /** Sprint currently being analysed, if any. One at a time: the run is long and costs tokens. */
  readonly running: number | null;
  /** Set only while a run is going, cleared when it lands. */
  readonly progress: TriageProgress | null;
  readonly error: string | null;
}

/* ------------------------------------------------------------------ *
 * Unattended runs
 * ------------------------------------------------------------------ */

/**
 * How far the one feedback pass a pull request gets has come.
 *
 * The loop is closed here and nowhere else. Every fix the agent pushes mints a new head and every
 * reply it posts mints a higher comment id, so a rule keyed on either degenerates into relaunching an
 * agent on its own output. The phase leaves `watching` exactly once, and the gate refuses on `passing`
 * and `done` alike, so safety never depends on the pty's exit event arriving.
 */
export type FeedbackPhase = 'watching' | 'passing' | 'done';

export const FEEDBACK_PHASES: readonly FeedbackPhase[] = ['watching', 'passing', 'done'];

/**
 * What the app remembers about one ticket handed to an unattended run.
 *
 * Keyed by ticket key and not by `owner/repo#12`, because the record exists **before** the pull
 * request does: the run is started from a ticket, and the number arrives later through a join on the
 * pull request poll. Keying on the pull request would leave the window that matters most unnamed.
 */
export interface AutoRunRecord {
  /** The ticket the run was started on. The record's identity. */
  readonly ticketKey: string;
  readonly projectId: ProjectId;
  /** `owner/repo`, kept on the record so it survives the project leaving the configuration. */
  readonly slug: string;
  readonly branch: string;
  /** The dev server the run started, so the merge watcher can stop it. `null` when it started none. */
  readonly port: number | null;
  /**
   * `null` until the branch join finds the pull request.
   *
   * A real state rather than a missing field: nothing in this app observes the agent running
   * `gh pr create`, so "not opened yet" and "the join never matched" are different problems and the
   * pair with `prMatchedAt` is what tells them apart.
   */
  readonly prNumber: number | null;
  readonly prMatchedAt: string | null;
  readonly feedbackPhase: FeedbackPhase;
  /**
   * The highest review-comment id accounted for.
   *
   * A watermark and not a set of treated ids: GitHub's comment ids are a globally increasing counter,
   * so `id > watermark` is a total order that says exactly what a set says, in eight bytes rather than
   * an unbounded list that would then need pruning. It matters **after** the pass as much as before,
   * since without it the row reports the same three comments at every poll for the rest of its life.
   */
  readonly lastSeenCommentId: number;
  /**
   * When the pull request was seen merged, or `null` while it is still open.
   *
   * What retires a record. Without it the watcher would run its closing errand at every poll for the
   * rest of the app's life, and the first of those errands writes to a board the whole team reads.
   */
  readonly mergedAt: string | null;
  readonly feedbackStartedAt: string | null;
  readonly feedbackFinishedAt: string | null;
  /** Comments that arrived once the pass was spent. The number the row shows, and nothing starts on it. */
  readonly pendingCount: number;
  /** The sentence the row shows. A stored fact rather than a toast, this app having no toast to lose. */
  readonly notice: string | null;
  /** The gate's own sentence. A row saying only "nothing started" sends its reader to the source. */
  readonly lastRefusal: string | null;
}

/* ------------------------------------------------------------------ *
 * Worktrees
 * ------------------------------------------------------------------ */

/**
 * One linked worktree of a repository.
 *
 * Everything here comes from `git worktree list --porcelain`, which is the only authority on the
 * question: a scan of the worktrees folder cannot tell a live checkout from a leftover, and it misses
 * every worktree created somewhere else, a real case in this workspace where one sits next to its
 * clone under `projects/` rather than in the canonical folder.
 */
export interface Worktree {
  /**
   * Folder name, which the naming convention makes the useful label (`PROJ-1482-<repo>`).
   *
   * Derived from the path rather than stored by git, so it is exactly what a `cd` would show.
   */
  readonly name: string;
  /** Absolute path: the terminal's `cwd`, and the only identity a worktree has. */
  readonly path: string;
  /**
   * Branch checked out there, or `detached@<sha>` in the same spelling the project rows use.
   *
   * Read from the **registration** and never from `git.branch`, because it is the one that survives a
   * folder that has been wiped: git still knows which branch a prunable worktree was on, while a
   * `rev-parse` inside a missing directory can only fail.
   */
  readonly branch: string;
  /** Reason given to `git worktree lock`, or an empty string when it was locked without one. Null when unlocked. */
  readonly locked: string | null;
  /**
   * git's own reason for considering this worktree prunable, or null.
   *
   * The state the folder-scanning approach could never name: registered, but its directory is gone or
   * no longer a worktree. Shown rather than hidden, because it is the one row where the terminal
   * button cannot work and `wt rm` is the answer.
   */
  readonly prunable: string | null;
  /**
   * Working-tree state, or null when it was not read (a prunable worktree has nothing to read).
   *
   * The very same `GitState` the project table shows, deliberately: `presentGit` then paints these
   * rows with one definition of "modified", "clean" and "ahead" for the whole app. Its `stashes` is
   * not displayed here, and that is not an oversight: the stash list belongs to the repository, so
   * every worktree of one clone would report the same number and it would read as per-worktree.
   */
  readonly git: GitState | null;
}

/**
 * What `Generate` answered: a commit message, or why there is none.
 *
 * A message and not a commit. The answer goes into the form's textarea and the commit stays a separate
 * click, because a button that generated *and* committed would write history from a diff nobody
 * re-read. Same shape as `GitResult` on purpose, minus the assumption that something happened.
 */
export interface GeneratedCommit {
  readonly ok: boolean;
  /** The message, ready to be put in the form. Empty when the run failed. */
  readonly message: string;
  /** Why there is no message. Null on success. */
  readonly error: string | null;
}

/** The worktrees of one watched project, plus why there might be none. */
export interface RepoWorktrees {
  readonly projectId: ProjectId;
  readonly label: string;
  /** The main checkout's path, which is what the rows below are *not*. */
  readonly path: string;
  readonly worktrees: readonly Worktree[];
  /**
   * Set when `git worktree list` itself failed.
   *
   * Shown instead of swallowed, for the reason the pull request tab keeps its own error: a folder that
   * is not a git repository must not be readable as "this project has no worktree".
   */
  readonly error: string | null;
}

/**
 * A life-cycle gesture the Worktrees tab hands to the shell helper.
 *
 * A description of the **intent**, not a command line: the renderer says "remove this one, and the
 * branch with it", and the main process is the only place that turns that into an argument list. The
 * renderer therefore cannot compose a command, which is what keeps a folder name coming from a git
 * listing the only thing that can ever reach a shell.
 *
 * The repository is missing on purpose, including on `create`: the caller passes a `ProjectId`, and the
 * main process derives the folder from the configured path. A repository named by the renderer would be
 * a repository the renderer could get wrong.
 */
export type WorktreeCommand =
  | {
      readonly kind: 'remove';
      /** Folder name of the worktree, as the list read it back from `git worktree list`. */
      readonly label: string;
      /** `-f`: discards uncommitted work. Only ever offered on a row shown as dirty. */
      readonly discardChanges: boolean;
      /** `-d`: deletes the branch too, and the helper still refuses an unmerged one. */
      readonly deleteBranch: boolean;
    }
  | { readonly kind: 'rename'; readonly label: string; readonly newLabel: string }
  | {
      readonly kind: 'create';
      /** Ticket key or slug. A ticket key makes the description mandatory. */
      readonly label: string;
      readonly description: string;
    }
  | {
      /**
       * Checks a pull request out to look at it, which `create` cannot do.
       *
       * `wt new` always makes a **branch from the default one**, because that is what starting a
       * ticket means. Reviewing needs the opposite, an existing branch somebody else pushed, so the
       * helper grew a verb rather than this app growing the ability to create a worktree: the life
       * cycle rules (the shared `node_modules` junction to unlink before removal, a stale
       * registration to prune) live in one place, and it is not here.
       */
      readonly kind: 'pull';
      readonly number: number;
    };

export interface AppSettings {
  themeMode: ThemeMode;
  /** Seconds between git refreshes. */
  gitPollSeconds: number;
  /** Seconds between GitHub checks refreshes. Kept well above the git interval: it hits the network. */
  checksPollSeconds: number;
  /** Seconds between pull request refreshes. Slower still: one call per watched repository. */
  pullsPollSeconds: number;
  /** Strip to reopen on, so the app comes back where it was left. */
  activeStrip: StripTab;
  /**
   * Whether the top strip is folded down to its tab row.
   *
   * The tabs stay visible when it is: a control that hides itself leaves no way back, and clicking a
   * tab is then the natural gesture for "show me that again". Persisted because someone working in
   * the terminal for an afternoon should not have to fold it again at every launch.
   */
  stripCollapsed: boolean;
  /**
   * Height of the top strip in pixels, per tab.
   *
   * One height each because the two views have different needs: a table of four rows against a
   * master-detail list of pull requests. Sharing one would mean resizing on every tab change.
   */
  projectsHeight: number;
  pullsHeight: number;
  jiraHeight: number;
  /** Sub-tab the pull request view reopens on, so the app comes back where it was left. */
  pullScope: PullScope;
  /** Board or list in the Tickets tab. A preference, so it is kept like `pullScope`. */
  ticketsLayout: TicketsLayout;
  /** Folder of the local tickets. Empty means the app's own `tickets` folder. */
  localTicketsDir: string;
  /** Whether the app looks for a newer release on GitHub, at launch and every six hours. */
  updateCheck: boolean;
  /**
   * Whether the coding agent tabs open at quit come back at the next launch, each on its
   * conversation. On by default; off, nothing is recorded and nothing is reopened.
   */
  restoreAgentSessions: boolean;
  /**
   * Height of the Git tab, and the tallest default of the four.
   *
   * Three columns ending in a diff cannot be read in the 250 pixels a status table is happy with:
   * this tab is the one where the strip stops being a glance and becomes a place to work.
   */
  gitHeight: number;
  /**
   * Height of the Decisions tab. Sized like the Git tab rather than like the status table: a card
   * carries a paragraph of context and a field to answer in, which is read, not glanced at.
   */
  decisionsHeight: number;
  /**
   * Height of the Worktrees tab.
   *
   * Sized like the master-detail tabs rather than like the status table: this workspace holds eight
   * worktrees across two repositories on an ordinary day, and a list that scrolls at four rows is a
   * list you stop trusting to be complete.
   */
  worktreesHeight: number;
  /**
   * Width of the Git tab's detail panel, on the right, in pixels. The graph takes what is left.
   *
   * Stored on the **detail** side rather than the graph side, and that is the load-bearing half of
   * the choice: whichever column is not stored absorbs every window resize, and leftover width is
   * worth something to the graph and its diffs (long subjects, long lines of code) and nothing to a
   * column of file paths and a commit form. Replaced `gitListWidth` in 11.0.0, whose stored value
   * sized the other side of a layout that no longer exists and is dropped rather than converted.
   */
  gitDetailWidth: number;
  /** Seconds between Jira refreshes. Two JQL searches per pass, so the slowest loop of all. */
  jiraPollSeconds: number;
  /** Jira connection, token excluded. */
  jira: { siteUrl: string; email: string; projectKeys: string[] };
  /** Profile the bare "new tab" click uses. */
  defaultShellProfileId: string;
  /** Height of the Agents strip, in pixels. */
  automationsHeight: number;
  vaultHeight: number;
  extensionsHeight: number;
  explorerHeight: number;
  todayHeight: number;
  /** Which cards the Today tab shows on this machine. Never part of a team configuration. */
  todayChannels: TodayChannels;
  /** Time tracking instance, `https://host`, or empty. The password is in its own encrypted file. */
  tipeeUrl: string;
  tipeeUser: string;
  /** Seconds between time tracking reads. */
  tipeePollSeconds: number;
  /**
   * Whether rules may act at all. **False by default.**
   *
   * The switch that guarantees an update cannot start anything before its owner has said, once, that
   * the feature may exist. Same reasoning as `reviewWritesEnabled` and `feedbackPassEnabled`, and
   * the same default.
   */
  automationsEnabled: boolean;
  /**
   * Whether a rule may run a SHELL COMMAND. **False by default, and separate on purpose.**
   *
   * A larger grant of a different kind: a notification on a timer is a message, a command line on a
   * timer with no click anywhere is this app running something nobody read at the moment it ran.
   */
  automationShellEnabled: boolean;
  /** Font size of every terminal, in pixels. */
  terminalFontSize: number;
  /**
   * Panes per row on the terminal surface: `PANE_COLUMNS_AUTO`, or 1 to `PANE_COLUMNS_MAX`.
   *
   * Persisted, unlike the layout itself. The panes are a fact about the sessions running right now,
   * which die with the app; how many columns to arrange them in is a preference, and re-picking the
   * grid at every launch is the kind of small friction that makes a feature go unused.
   */
  terminalColumns: number;
  /**
   * Share of the terminal pane the Cards sidebar takes, `BOARD_PREVIEW_RATIO` bounds. Written by
   * the separator once a drag ends, so the split survives a restart and a resized window.
   */
  boardPreviewRatio: number;
  /**
   * The frames of the Cards canvas: name, colour, position and the cards filed in each, by a key
   * that outlives a terminal id (see `board-groups.ts`). Written by the board itself, so local-only.
   */
  boardGroups: BoardGroup[];
  /** Font size of the interface, in pixels: the base every other size is a ratio of. */
  uiFontSize: number;
  /** User-declared shell profiles, merged over the detected ones by id. */
  shellProfiles: ShellProfile[];
  /** Where to look for repositories when detecting candidates. */
  projectsRoot: string;
  /**
   * Folder a `Work on this` session starts in, instead of the ticket's own repository.
   *
   * A CLI coding agent reads its instructions from the folder it is launched in and from that
   * folder's ancestors. A repository sitting under a workspace therefore starts with strictly less
   * context than the workspace itself: the session knows the repository's own instructions file and
   * nothing of the conventions and the knowledge base kept one level up, which is exactly where they
   * live when several repositories share them. Starting at the workspace root and naming the
   * repository in the prompt is the way round that keeps both.
   *
   * Empty means "start in the repository", which is what every version before 5.2.0 did. Not in the
   * settings window, like `projectsRoot` and the poll cadences: a path that is right on the first
   * launch and never touched again does not need a field competing with the ones that are.
   */
  workspaceRoot: string;
  /**
   * Model each run is pinned to, or empty for whatever the agent itself is set to.
   *
   * Three fields and not one, because these are three different jobs. Classifying twenty tickets is
   * bulk reading where speed and cost dominate; implementing a ticket wants the strongest model there
   * is; writing a commit message from a diff is short, frequent and cheap. A single setting would be
   * wrong for two of the three, and the run that suffers most is the one nobody can intervene in.
   *
   * `--model` is *not* passed at all when the value is empty: the CLI rejects a blank model, so the
   * default has to be the absence of the flag rather than an empty one. Values are validated against
   * `MODEL_PATTERN`, since one of the three reaches a shell.
   */
  agentAnalysisModel: string;
  /** Model for the `Work on this` handoff, the one run that is interactive. */
  agentWorkModel: string;
  /** Model for `Generate` in the Git tab's commit form. */
  agentCommitModel: string;
  /**
   * Model for the pull request review.
   *
   * Its own, like the other three, because it is its own job: reading a patch against a written
   * standard is bulk reading like a triage, but with a consequence at the end, and it is the run
   * nobody can interrupt halfway through to correct.
   */
  agentReviewModel: string;
  /**
   * Which CLI coding agent runs, and how it is called.
   *
   * A setting and not a constant, because this app drives whichever agent its user has: the binary,
   * the flag that means "answer and exit", the way the prompt gets in and the way the answer comes
   * out all differ between them, and three of those four fail in silence when wrong. See
   * `shared/agent-profile.ts`.
   */
  agentProfile: AgentProfile;
  /**
   * The Claude Code and Codex executables the Extensions tab runs for its writes.
   *
   * Their own two settings and not the profile's binary: that tab inventories both agents whichever
   * one the profile drives. A bare name is looked up on PATH; a full path is how an install that is
   * not on it (Codex under one nvm Node while another is active) is reached.
   */
  claudeCommand: string;
  codexCommand: string;
  /**
   * The editor the Explorer tab opens a file in, each file in a window of its own: a name looked up
   * on PATH, or a full path. `micro` by default, a terminal editor, since the window is a terminal.
   */
  editorCommand: string;
  /**
   * Patterns the Explorer greys and leaves out of its search, one per entry, in a simplified
   * gitignore syntax (`node_modules`, `*.lock`, `docs/generated`). See `compileExclusions`.
   */
  explorerExclusions: string[];
  /**
   * The shell helper that manages worktrees, run in a terminal tab, or empty for the app's own.
   *
   * Empty by default: the app creates, checks out, renames and removes worktrees itself with git
   * (`native-worktree.ts`). A name (`wt`) keeps a personal helper doing it instead.
   */
  worktreeHelper: string;
  /** Where the app's own worktrees go. Empty means a `worktrees` folder beside the repository. */
  worktreesRoot: string;
  /**
   * The skills a handoff names instead of the app's own prompt: `/ticket` and the like.
   *
   * Empty means the built-in prompt, which needs nothing installed. An install that has skills by
   * those names gets them filled in once, on the first launch that knows these keys.
   */
  handoffAsk: string;
  handoffAuto: string;
  handoffFeedback: string;
  /**
   * Master switch for writing to GitHub, off by default.
   *
   * Off is what guarantees that installing an update cannot post anything before its owner has said
   * once that the feature may exist. Every write path reads it, and `review-gate.ts` refuses first
   * on it.
   */
  reviewWritesEnabled: boolean;
  /**
   * Login of the automated reviewer whose remarks the run is given.
   *
   * A setting rather than a constant because a bot login changes, and a hardcoded one degrades to
   * "this pull request has no automated review", which looks exactly like one the bot has not
   * reached yet. Both spellings are matched, with and without the `[bot]` suffix.
   */
  geminiBotLogin: string;
  /**
   * Whether the app may start a feedback pass on its own, off by default.
   *
   * A switch of its own and deliberately not `reviewWritesEnabled`, which means "may this app write
   * to GitHub as you": on this path the app writes nothing at all, the agent it spawns does. What is
   * granted here is larger and of another kind, an agent starting **by itself**, on a poll, with no
   * click anywhere, pushing to a branch and speaking in a team channel. Every other agent run in this
   * app begins with a button; this is the one that does not, which is the whole argument for its own
   * line.
   */
  feedbackPassEnabled: boolean;
  /**
   * Watched projects.
   *
   * Empty on a fresh install, which triggers a one-time seeding from `projectsRoot` so the app is
   * useful immediately without asking the user to configure anything first.
   */
  projects: ProjectConfig[];
  /** Colour per tag, completed by the store so every tag in use has one. */
  tagColors: TagColors;
}

/** Window bounds remembered across sessions. */
export interface WindowBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

/* ------------------------------------------------------------------ *
 * Terminal groups
 * ------------------------------------------------------------------ */

/**
 * One pane: its own tab strip, and which of those tabs it is showing.
 *
 * A pane used to *be* a session, with a single tab strip above the whole surface. Splitting then
 * split the view rather than the terminal, so the strip kept listing every session in the app while
 * each pane showed exactly one of them. A group is the fix: split, and you get a complete terminal
 * on the right, tabs included.
 *
 * **Every live session belongs to exactly one group.** That is what makes the layout the single
 * index of the tab strips instead of a subset of a separately ordered list, and it is enforced in
 * one place, `normalizeGroups`.
 */
export interface TerminalGroup {
  /** Tab order inside this pane, left to right. Never empty: an empty group is dropped. */
  readonly tabs: TerminalId[];
  /** The tab on screen in this pane. Always one of `tabs`. */
  readonly active: TerminalId;
}

/* ------------------------------------------------------------------ *
 * Terminal host
 * ------------------------------------------------------------------ */

/**
 * What kind of pty the terminals are actually talking to.
 *
 * Handed to xterm as its `windowsPty` option, which is not cosmetic: told nothing, xterm assumes a
 * Unix pty and reflows its own buffer when the grid is resized. ConPTY *also* reflows and reprints
 * the screen from the console buffer it owns, so both ends rewrite the same rows from different
 * ideas of where they start, and the loser leaves characters behind. Told the backend and the build
 * number, xterm turns off its reflow and grows into the scrollback the way ConPTY expects.
 *
 * `null` off Windows, where none of these workarounds apply.
 */
export interface TerminalCompat {
  readonly backend: 'conpty' | 'winpty';
  /** Windows build, e.g. 26200. The behaviour xterm picks changes at 21376. */
  readonly buildNumber: number;
}

/* ------------------------------------------------------------------ *
 * Bootstrap
 * ------------------------------------------------------------------ */

export interface BootstrapState {
  readonly projects: Project[];
  readonly settings: AppSettings;
  readonly theme: ThemeState;
  /**
   * The running build's version, from `app.getVersion()`.
   *
   * Asked of Electron and never imported from `package.json`: the renderer is bundled, so an import
   * would freeze the number the bundle was built with, and the one question this answers is "which
   * build am I actually looking at". Three builds of this app can sit side by side (installed,
   * portable, unpacked zip), and they are indistinguishable on screen otherwise.
   */
  readonly appVersion: string;
  /** Detected profiles merged with the user's, ready for the new-tab menu. */
  readonly shellProfiles: ShellProfile[];
  /**
   * Terminals already alive in the main process.
   *
   * Sent because the renderer can restart without the main process doing so, on every hot reload in
   * development. Without this the tab strip came up empty until the next change event, and the
   * startup shell was opened again each time, stacking up identical "Git Bash" tabs.
   */
  readonly terminals: TerminalSession[];
  /** Which of those sessions are on screen, and how they share it. */
  readonly layout: TerminalLayout;
  /** Last known pull requests, so the tab is not empty on the first paint. */
  readonly pulls: RepoPulls[];
  /** Stored reviews, for the same reason: a verdict from yesterday is on screen before any run. */
  readonly pullReview: PullReviewState;
  readonly jira: JiraState;
  /** Jira connection as configured, token excluded. */
  readonly jiraConfig: JiraConfig;
  /** Pty backend the terminals run on, so xterm can be configured for it. `null` off Windows. */
  readonly terminalCompat: TerminalCompat | null;
  /** The last Microsoft 365 digest, so the Today tab paints yesterday's answer before any run. */
  readonly todayDigest: TodayDigestState;
  readonly tipee: TipeeState;
  /**
   * The agent tabs of the previous run that this launch did not reopen, each with its reason.
   *
   * Carried to the screen because the reasons used to reach the main process's console only, which
   * an installed build never shows: a tab simply failed to come back. Empty when all of them did.
   */
  readonly agentsNotReopened: readonly AgentNotReopened[];
}

/* ------------------------------------------------------------------ *
 * IPC channels
 * ------------------------------------------------------------------ */

export const IpcChannel = {
  /** invoke: () => BootstrapState */
  Bootstrap: 'app:bootstrap',
  /** on: (rows: ProjectRow[]) => void, pushed whenever any project's state changes */
  RowsChanged: 'projects:rows-changed',
  /**
   * on: () => void, pushed once every time the git poll has finished reading every project.
   *
   * The heartbeat of the two tabs that read git on demand, the Git tab and the Worktrees tab, and it
   * exists because `RowsChanged` is **not** that heartbeat even though it used to be used as one.
   * That channel is pushed from five places: the git poll, the checks poll, the workflows poll, a
   * reorder, and every server-output patch. Hanging the widest read in the app (one `worktree list`
   * per project, then a status per worktree) off it meant a dev server printing a build marker fired
   * eighteen child processes, and each of those has about a one-in-thirteen chance of blocking the
   * main process for over 100 ms, which is a frozen terminal. Measured on 2026-09-09; see
   * `main/concurrency.ts`.
   *
   * Carries no payload on purpose: the rows arrive on `RowsChanged` a moment earlier, so a second
   * copy here would be a second authority for the same state.
   */
  GitPolled: 'projects:git-polled',
  /** invoke: () => ProjectRow[], forces a full refresh */
  RefreshNow: 'projects:refresh',
  /** on: (repos: RepoPulls[]) => void, pushed whenever pull requests are re-read */
  PullsChanged: 'pulls:changed',
  /** on: (state: PullReviewState) => void, pushed as a review run moves */
  PullReviewChanged: 'pull-review:changed',
  /**
   * invoke: (target: PullReviewTarget) => PullReviewState
   *
   * Reads the pull requests the target names, judges each with a headless Claude Code run, and
   * stores the verdicts. One run at a time: they share a process, a file, and a GitHub identity.
   */
  PullReviewRun: 'pull-review:run',
  /** invoke: () => PullReviewState, stops the run at the next step it can stop at */
  PullReviewCancel: 'pull-review:cancel',
  /**
   * invoke: (projectId, number) => { terminalId, result }
   *
   * Checks a pull request out through the worktree helper and, once that exits cleanly, starts the
   * project's dev server in it on a free port. Part of a review is not in the diff, it is on screen.
   * The second half lands after this has answered, so it reports on `GitNotice`.
   */
  PullReviewWorkspace: 'pull-review:workspace',
  /**
   * invoke: (slug, number, event: 'APPROVE' | 'REQUEST_CHANGES' | 'COMMENT') => PullReviewState
   *
   * Submits one of the three review events by hand. The same gates as a run, minus the verdict, plus
   * one for `APPROVE`: it is the write that unblocks a merge, so it refuses unless the stored review
   * is about the head that is live at the moment of the click, and the refusal names both shas.
   */
  PullReviewSubmit: 'pull-review:submit',
  /**
   * invoke: (slug, number) => string
   *
   * The body a review would post, or posted. Asked for one pull request at a time rather than
   * pushed with the state: it is kilobytes per review, and almost none of them are ever read. Built
   * in the main process because that is where the scrubbing lives, and the scrubbing is what keeps a
   * private workspace's paths off a public pull request.
   */
  PullReviewBody: 'pull-review:body',
  /**
   * invoke: (slug, number) => PullReviewState
   *
   * Retracts a review this app posted: dismisses it, then replaces its body with a line saying it
   * was posted in error. The closest thing to an undo that exists, because **a submitted GitHub
   * review cannot be deleted**. Dismissing alone leaves the wrong text in the thread; replacing
   * alone leaves the merge blocked, so the two are one gesture.
   */
  PullReviewRetract: 'pull-review:retract',
  PullApproveDirect: 'pull-review:approve-direct',
  /**
   * invoke: (projectId, number, draft: boolean) => GitResult
   *
   * Moves a pull request between draft and ready for review. A state change with no body, and the
   * only one of these writes that says nothing about the code.
   */
  PullReviewDraft: 'pull-review:draft',
  /**
   * invoke: (slug, number) => PullReviewState
   *
   * Drops one row from the stored reviews. Local to `pull-reviews.json`: the pull request is
   * untouched and anything already posted stays posted, which is the honest half.
   */
  PullReviewDismiss: 'pull-review:dismiss',
  /** invoke: () => RepoPulls[], forces a pull request refresh */
  PullsRefresh: 'pulls:refresh',
  /** invoke: (url: string) => void, opens a pull request in the real browser */
  OpenExternal: 'shell:open-external',
  /** invoke: (text) => void, puts a terminal selection on the system clipboard */
  ClipboardWrite: 'clipboard:write',
  /** invoke: () => string, reads the system clipboard for a terminal paste */
  ClipboardRead: 'clipboard:read',
  /** on: (state: JiraState) => void, pushed whenever the Jira searches are re-run */
  JiraChanged: 'jira:changed',
  /** invoke: () => JiraState, forces a Jira refresh */
  JiraRefresh: 'jira:refresh',
  /** invoke: (config, token?) => JiraConfig, saves the connection; the token goes to the secret store */
  JiraSave: 'jira:save',
  /** invoke: () => { ok, message }, one live query to tell whether the credentials work */
  JiraTest: 'jira:test',
  /**
   * invoke: (profile: AgentProfile) => { ok, message }
   *
   * Runs the agent once, with a prompt small enough to answer in seconds, and reports what came
   * back **with the command line that was used**. The only thing that proves a profile works: three
   * of the four things a profile decides fail in silence, and a headless run has no terminal tab to
   * show what it launched. Same reasoning as `JiraTest`, where one real query is the only proof the
   * credentials are good.
   */
  AgentTest: 'agent:test',
  /** invoke: (key) => IssueTransition[], the moves this issue can make right now */
  JiraTransitions: 'jira:transitions',
  /** invoke: (key, transitionId) => { ok, message }, moves an issue */
  JiraTransition: 'jira:transition',
  /** invoke: (key) => { ok, message }, assigns an issue to the token's own account */
  JiraAssignMe: 'jira:assign-me',
  /**
   * invoke: () => RepoWorktrees[], every project's linked worktrees with their working-tree state
   *
   * Pulled and never pushed, like the Git tab: there is no monitor behind it, so nothing is read for
   * a tab nobody is looking at. Its heartbeat is `GitPolled`, which describes the very working trees
   * this list is about, and which fires once per poll rather than once per state change.
   */
  WorktreesRead: 'worktrees:read',
  /**
   * invoke: (projectId, command: WorktreeCommand) => { terminalId, result }
   *
   * Runs the shell helper's `new`, `mv` or `rm` in a terminal tab. A tab and not a silent `execFile`,
   * for the reason a commit gets one: the helper reports what it unlinked, what git refused and which
   * branch it kept, and a gesture that deletes a folder is the last one whose output should be
   * swallowed.
   */
  WorktreeRun: 'worktrees:run',
  /** invoke: (projectId) => GitRepoState | null, everything the Git tab shows for one repository */
  GitState: 'git:state',
  /** invoke: (projectId, target: GitDiffTarget) => GitDiff, a file's changes or a whole commit */
  GitDiff: 'git:diff',
  /** invoke: (projectId, sha) => GitCommitDetail, the full message and files of one commit */
  GitCommitDetail: 'git:commit-detail',
  /**
   * invoke: (projectId, amend: boolean) => GeneratedCommit
   *
   * Writes a commit message from the staged diff with a headless Claude Code run, and returns it. It
   * fills the form; it never commits. Not a terminal tab, for the reason the sprint analysis is not
   * one: the output is a payload that has to land in a textarea, not something to read scroll past.
   */
  GitGenerateMessage: 'git:generate-message',
  /** invoke: (projectId, name, checkout: boolean) => GitResult */
  GitBranchCreate: 'git:branch-create',
  /** invoke: (projectId, name) => GitResult */
  GitCheckout: 'git:checkout',
  /** invoke: (projectId, paths: string[], staged: boolean) => GitResult, stages or unstages */
  GitStage: 'git:stage',
  /**
   * invoke: (projectId, paths: string[]) => GitResult
   *
   * Throws away what was done to those files: back to HEAD for a tracked one, deleted for an
   * untracked one. The only write in this app that destroys work with nothing able to bring it back,
   * so it is confirmed in a modal **in the main process** before a single file is touched, and the
   * paths are re-read from git rather than trusted from the renderer.
   */
  GitDiscard: 'git:discard',
  /**
   * invoke: (projectId, message, amend: boolean, push: boolean) => { terminalId, result }
   *
   * Writes the message to a file and runs `git commit -F` (`--amend` when asked) in a terminal
   * tab, so hooks and their output are visible rather than swallowed by a silent `execFile`.
   *
   * With `push`, the commit's exit code decides: a clean exit is followed by a `git push` from the
   * main process, anything else by nothing at all. That is not an invented completion signal, which
   * the worktree helper deliberately refuses to guess at — this process spawned the commit and is
   * handed its exit. The push lands after the invoke has answered, so it reports itself on
   * `GitNotice`.
   */
  GitCommit: 'git:commit',
  /** invoke: (projectId, op: GitSyncOp) => GitResult, the three network operations */
  GitSync: 'git:sync',
  /** invoke: (projectId, sha, noCommit: boolean) => GitResult, replays a commit onto the branch */
  GitCherryPick: 'git:cherry-pick',
  /** invoke: (projectId) => GitResult, `reset --soft HEAD~1` on an unpushed, non-merge commit */
  GitUndo: 'git:undo',
  /** invoke: (projectId, remoteRef) => GitResult, the local branch that follows a remote one */
  GitCheckoutRemote: 'git:checkout-remote',
  /**
   * invoke: (projectId, sourceRef, mode: GitMergeMode) => { terminalId, result }
   *
   * Merges a branch into the current one, in a terminal tab like the commit: hooks and conflicts
   * have to be readable, and a conflict leaves the repository mid-merge, which the sequencer reads.
   */
  GitMerge: 'git:merge',
  /**
   * invoke: (projectId, name, sha, message, push: boolean) => GitResult
   *
   * Creates an annotated tag; with `push`, then asks to push it, through the same confirmation as
   * `GitTagPush`. A cancelled push leaves the tag created, and says so.
   */
  GitTagCreate: 'git:tag-create',
  /** invoke: (projectId, name) => GitResult, one tag, after a confirmation naming what it starts */
  GitTagPush: 'git:tag-push',
  /** invoke: (projectId, name) => GitResult, a local tag the remote does not have */
  GitTagDelete: 'git:tag-delete',
  /** invoke: (projectId) => GitRemoteTags, a network read */
  GitRemoteTags: 'git:remote-tags',
  /** invoke: (projectId, op: GitSequencerOp) => GitResult, finishes or abandons a half-done operation */
  GitSequencer: 'git:sequencer',
  /** invoke: (projectId, message, includeUntracked: boolean) => GitResult, creates a stash */
  GitStashPush: 'git:stash-push',
  /**
   * invoke: (projectId, sha, op: GitStashOp) => GitResult
   *
   * Takes the **sha**, never the `stash@{n}` the renderer last saw: the main process re-reads the
   * list and resolves it, so a stale position cannot make this act on the wrong entry.
   */
  GitStashApply: 'git:stash-apply',
  /**
   * invoke: (projectId, issueKey) => { terminalId, result }
   *
   * Runs the `dev <TICKET>` alias in an interactive Git Bash tab, in the chosen project's folder.
   * The command is **built in the main process** from a key matched against `ISSUE_KEY_PATTERN`:
   * the renderer names a ticket and a project, never a command line.
   */
  /**
   * invoke: (projectId, issueKey, summary) => GitResult
   *
   * Creates `<KEY>-<slug of the summary>` in that project and checks it out, or switches to it when
   * it exists. Native since 5.8.2: it ran a `dev <TICKET>` shell alias until then, which only existed
   * on the author's machine. No terminal tab, the Git tab's own dividing line: a checkout is a quick
   * write whose result is read in the strip.
   */
  JiraBranch: 'jira:branch',
  /**
   * invoke: (projectId, issueKeys[]) => { terminalId, result }
   *
   * Opens an interactive Claude Code session in a terminal tab, seeded with `/ticket <KEY>` for one
   * ticket or with the list for a whole batch. The keys are validated in the main process against
   * `ISSUE_KEY_PATTERN`, like the branch channel: the renderer names tickets, never a command line.
   */
  TriageWork: 'triage:work',
  /**
   * invoke: (issueKeys[]) => GitResult
   *
   * Records a handoff on the Jira board: active sprint, assigned to the token's account, story points
   * from the stored analysis, then in progress. A **separate** channel from `TriageWork` on purpose,
   * and called after it: four writes per ticket over the network is seconds for a batch, and folded
   * into the handoff they would delay the moment the tab comes forward. That tab holds an agent that
   * asks questions, and one waiting behind the current tab is one nobody answers.
   *
   * Keys only, like every other Jira channel. The estimate is looked up in `triage.json` by the main
   * process rather than travelling, so it is always the current one.
   */
  /** invoke: () => AgentOpenResult, opens the configured coding agent in a tab of its own */
  AgentOpen: 'agent:open',
  TriageStartInJira: 'triage:start-in-jira',
  /**
   * invoke: (ticketKey) => { terminalId, result }
   *
   * Opens a session that treats the review feedback on the pull request an unattended run produced.
   * The **manual** entry point, the watcher calling the same service method directly; both go through
   * one gate so a hand-started pass cannot do what a watched one is refused.
   *
   * It carries the record key and nothing else. The slug, the number, the project and the repository
   * name are resolved from `auto-runs.json` in the main process, the rule `TriageStartInJira` already
   * follows: a copy pushed through a channel is stale from the moment it is made.
   */
  FeedbackPass: 'feedback:pass',
  /**
   * on: (records: AutoRunRecord[]) => void
   *
   * Pushed after every poll that moved one. The rows carry what the watcher decided, and a decision
   * nobody can read is indistinguishable from a bug: that is the whole reason this channel exists
   * rather than the records living only on disk.
   */
  AutoRunsChanged: 'auto-runs:changed',
  /** invoke: () => AutoRunRecord[], for the first paint, before any poll has come round */
  AutoRunsRefresh: 'auto-runs:refresh',
  /** invoke: () => DecisionsState, the open decision cards agents left */
  DecisionsRead: 'decisions:read',
  /** invoke: (id, text) => DecisionResult, writes the answer into the card the agent is watching */
  DecisionAnswer: 'decisions:answer',
  /** invoke: (id) => DecisionResult, closes a card without an answer */
  DecisionDismiss: 'decisions:dismiss',
  /** on: (state: DecisionsState) => void, pushed whenever the folder's open cards change */
  DecisionsChanged: 'decisions:changed',
  /** on: (state: TriageState) => void, pushed when the sprint list, a result or the running flag moves */
  TriageChanged: 'triage:changed',
  /** invoke: () => TriageState, re-reads the sprints from Jira and returns the stored results */
  TriageRefresh: 'triage:refresh',
  /**
   * invoke: (sprintId, mode: TriageMode) => TriageState
   *
   * Fetches the sprint's issues, hands them to a headless Claude Code run for classification, and
   * stores the verdicts. The previous result stays on screen for the whole run and is only replaced
   * when a new one lands, which is the point of storing it at all.
   *
   * A run reads the whole sprint, minus what is already in progress. It took a scope until 5.8.1;
   * see the note in `AGENTS.md` for why that went. `mode` is not that scope coming back: `new` does
   * not narrow what the tab is about, it skips the tickets whose verdict is already on disk and adds
   * its own to them, so the list after the run is a superset of the list before it.
   */
  TriageAnalyse: 'triage:analyse',
  /**
   * invoke: (issueKey) => TriageTicketRun
   *
   * Analyses one ticket alone, from the Tickets tab, and merges its verdict into its sprint's stored
   * result. Same run, prompt and model as a sprint analysis, and the same one-at-a-time rule.
   */
  TriageAnalyseTicket: 'triage:analyse-ticket',
  /**
   * invoke: (sprintId, issueKey) => TriageState
   *
   * Drops one ticket from a stored analysis. Local to `triage.json` and to nothing else: the ticket
   * itself is untouched, and the next run on that sprint brings the row back. What it removes is a
   * line from a worklist somebody has already dealt with.
   */
  TriageDismiss: 'triage:dismiss',
  /**
   * on: (notice: GitNotice) => void
   *
   * The outcome of a write the renderer could not wait for. One case today: the push half of
   * `Commit and push`, which starts when the commit tab's process exits and therefore has no invoke
   * left to answer. Pushed rather than polled, a push being invisible in `git status` once it has
   * succeeded and indistinguishable from never having run once it has failed.
   */
  GitNotice: 'git:notice',
  /** invoke: (projectId, actionId) => TerminalId, runs one of a project's actions in its own tab */
  PtyRun: 'pty:run',
  /** invoke: (request: OpenShellRequest) => TerminalId */
  TerminalOpenShell: 'terminal:open-shell',
  /** invoke: (projectId) => TerminalId, opens the project's shell or brings the existing one back */
  ProjectShell: 'project:shell',
  /** invoke: (terminalId) => void, stops the process and its whole tree */
  PtyStop: 'pty:stop',
  /** invoke: (projectId) => boolean, stops the project's running `server` action, whichever it is */
  ProjectStop: 'project:stop',
  /** invoke: (terminalId) => void, stops it if needed and forgets the tab */
  TerminalClose: 'terminal:close',
  /** invoke: (terminalId, title) => void, renames a tab */
  TerminalRename: 'terminal:rename',
  TerminalNote: 'terminal:note',
  /** invoke: () => LocalTicketsState */
  TicketsRead: 'tickets:read',
  /** invoke: (draft: LocalTicketDraft) => LocalTicketResult */
  TicketsCreate: 'tickets:create',
  /** invoke: (key, stage) => LocalTicketResult */
  TicketsMove: 'tickets:move',
  /** invoke: (key) => LocalTicketResult, after a confirmation in the main process */
  TicketsDelete: 'tickets:delete',
  /** invoke: (key, reveal: boolean) => string, opens the ticket's file or shows it in its folder */
  TicketsOpen: 'tickets:open',
  AutomationsRead: 'automations:read',
  AutomationsSave: 'automations:save',
  AutomationsForget: 'automations:forget',
  AutomationsClearLog: 'automations:clear-log',
  VaultRead: 'vault:read',
  VaultSave: 'vault:save',
  VaultDelete: 'vault:delete',
  VaultReveal: 'vault:reveal',
  VaultCopy: 'vault:copy',
  VaultGenerateFile: 'vault:generate-file',
  VaultChanged: 'vault:changed',
  VaultReset: 'vault:reset',
  /** invoke: () => ExtensionsView, both agents read off disk */
  ExtensionsRead: 'extensions:read',
  /** invoke: (projectId, path) => ExplorerListing, one folder of a project */
  ExplorerList: 'explorer:list',
  /** invoke: (projectId, refresh) => ExplorerFiles, the files the search may return */
  ExplorerFiles: 'explorer:files',
  /** invoke: (projectId, path, target, size) => ExplorerOpenResult, in the panel or a window */
  ExplorerOpen: 'explorer:open',
  /** invoke: () => PanelEditorState, the editor beside the Explorer's list, dashboard only */
  PanelEditorRead: 'panel-editor:read',
  /** invoke: () => void, asks that editor to quit */
  PanelEditorClose: 'panel-editor:close',
  /** send: (data) => void */
  PanelEditorInput: 'panel-editor:input',
  /** send: (size) => void */
  PanelEditorResize: 'panel-editor:resize',
  /** on: (data: string) => void */
  PanelEditorOutput: 'panel-editor:output',
  /** on: (state: PanelEditorState) => void */
  PanelEditorState: 'panel-editor:state',
  /** invoke: (size) => EditorStart, from an editor window, once its terminal is measured */
  EditorStart: 'editor:start',
  /** send: (data) => void, keystrokes from an editor window to its own program */
  EditorInput: 'editor:input',
  /** send: (size) => void */
  EditorResize: 'editor:resize',
  /** on: (data: string) => void, the program's output, to its own window only */
  EditorOutput: 'editor:output',
  /** on: (exitCode: number) => void, the program ended other than cleanly */
  EditorExited: 'editor:exited',
  /** send: (modified: boolean) => void, an editor window's buffer as its status line shows it */
  EditorModified: 'editor:modified',
  /** send: (modified: boolean) => void, the same for the editor beside the Explorer's list */
  PanelEditorModified: 'panel-editor:modified',
  /** invoke: () => UpdateNotice | null, the last check's answer */
  UpdateRead: 'update:read',
  /** invoke: () => { ok, message }, writes the team configuration to a file the user picks */
  SettingsExport: 'settings:export',
  /** invoke: () => { ok, message }, reads one, confirms what it changes, applies it */
  SettingsImport: 'settings:import',
  /** on: (notice: UpdateNotice | null) => void, after each check, dashboard only */
  UpdateChanged: 'update:changed',
  /** invoke: () => ExtensionsResult, runs `claude mcp list` for the servers' status */
  ExtensionsCheck: 'extensions:check',
  /** invoke: (action: ExtensionAction) => ExtensionsResult */
  ExtensionsAct: 'extensions:act',
  /** invoke: () => ExtensionsResult, reads the routines from claude.ai through Claude Code */
  ExtensionsRoutines: 'extensions:routines',
  /** invoke: () => { id, description }[], the plugins the marketplaces offer */
  ExtensionsAvailable: 'extensions:available',
  AutomationsChanged: 'automations:changed',
  /** send: (terminalId, data) => void, keystrokes from xterm to the pty */
  PtyInput: 'pty:input',
  /** send: (terminalId, size) => void */
  PtyResize: 'pty:resize',
  /** on: (chunk: TerminalChunk) => void */
  PtyOutput: 'pty:output',
  /** invoke: (terminalId) => string, replays buffered output when a tab is first shown */
  PtyBuffer: 'pty:buffer',
  /** send: (terminalId) => void, tells ConPTY the frontend cleared so it does not reprint the screen */
  PtyClear: 'pty:clear',
  /** on: (sessions: TerminalSession[]) => void, the tab strip is rebuilt from this */
  TerminalsChanged: 'terminal:sessions-changed',
  /** invoke: (groups: TerminalGroup[], columns: number) => void, replaces the whole visible layout */
  TerminalLayoutSet: 'terminal:layout-set',
  /** on: (layout: TerminalLayout) => void, pushed whenever the visible panes change */
  TerminalLayoutChanged: 'terminal:layout-changed',
  /** invoke: (projectId) => void, reveals the repository in the file explorer */
  OpenFolder: 'shell:open-folder',
  /** invoke: (mode: ThemeMode) => ThemeState */
  ThemeSet: 'theme:set',
  /** on: (state: ThemeState) => void */
  ThemeChanged: 'theme:changed',
  /** invoke: (patch) => AppSettings */
  SettingsUpdate: 'settings:update',
  /** invoke: (projects: ProjectConfig[]) => AppSettings, replaces the whole list */
  ProjectsSave: 'projects:save',
  /** invoke: (root?: string) => ProjectCandidate[] */
  ProjectsDetect: 'projects:detect',
  /** invoke: (path: string) => ProjectConfig, a candidate entry for a folder, not saved */
  ProjectsBuild: 'projects:build',
  /** invoke: (projects: ProjectConfig[]) => ProjectValidation[], checked as the user types */
  ProjectsValidate: 'projects:validate',
  /** invoke: (profiles: ShellProfile[], defaultId) => AppSettings */
  ProfilesSave: 'profiles:save',
  /** invoke: (title) => string | null, native folder picker */
  PickFolder: 'dialog:pick-folder',
  /** invoke: (title) => string | null, an executable */
  PickFile: 'dialog:pick-file',
  /** on: (settings: AppSettings) => void, pushed when settings change from anywhere */
  SettingsChanged: 'settings:changed',
  /** invoke: () => void, opens (or focuses) the settings window */
  SettingsOpen: 'settings:open',
  /** invoke: () => ProjectId | null, the project-only scope of the settings window */
  SettingsScope: 'settings:scope',
  /** on: (projectId: ProjectId | null) => void, switches the open settings window's scope */
  SettingsScopeChanged: 'settings:scope-changed',
  /** send: (dirty: boolean) => void, lets the main process warn before closing on unsaved edits */
  SettingsDirty: 'settings:dirty',
  /** invoke: () => void, closes the window the call came from */
  WindowClose: 'window:close',
  /** on: (state: TodayDigestState) => void, pushed when a digest run starts and ends */
  TodayDigestChanged: 'today:digest-changed',
  /** invoke: (force: boolean) => TodayDigestState, reads again; without force, only once a day */
  TodayDigestRefresh: 'today:digest-refresh',
  /** invoke: () => { ok, message }, one connector call to say whether it answers and as whom */
  TodayDigestTest: 'today:digest-test',
  /** on: (state: TipeeState) => void, pushed after each time tracking read */
  TipeeChanged: 'tipee:changed',
  /** invoke: () => TipeeState, reads again now */
  TipeeRefresh: 'tipee:refresh',
  /** invoke: (draft) => { ok, message }, signs in with what is typed on screen; empty password = the stored one */
  TipeeTest: 'tipee:test',
  /** invoke: (password: string) => { ok, message }, writes the password to its encrypted file */
  TipeeSavePassword: 'tipee:save-password',
  /** invoke: () => boolean, whether a password is stored. Never the password itself */
  TipeeHasPassword: 'tipee:has-password',
} as const;

/**
 * The API exposed on `window.api`.
 *
 * Deliberately small: each member is one capability, so the renderer's blast radius is exactly
 * this list.
 */
export interface RendererApi {
  bootstrap(): Promise<BootstrapState>;
  refreshNow(): Promise<ProjectRow[]>;
  onRowsChanged(listener: (rows: ProjectRow[]) => void): () => void;
  /** Fires once per finished git poll. The heartbeat of the Git and Worktrees tabs. */
  onGitPolled(listener: () => void): () => void;
  /** Fires when a write the renderer could not wait for lands: today, the push of `Commit and push`. */
  onGitNotice(listener: (notice: GitNotice) => void): () => void;

  refreshPulls(): Promise<RepoPulls[]>;
  onPullsChanged(listener: (repos: RepoPulls[]) => void): () => void;
  /** Reviews what the target names. Resolves when the whole run is over, which is minutes. */
  runPullReview(target: PullReviewTarget): Promise<PullReviewState>;
  cancelPullReview(): Promise<PullReviewState>;
  dismissPullReview(slug: string, number: number): Promise<PullReviewState>;
  /** Submits one of the three review events by hand, behind the same gates as a run. */
  submitPullReview(
    slug: string,
    number: number,
    event: 'APPROVE' | 'REQUEST_CHANGES' | 'COMMENT',
  ): Promise<PullReviewState>;
  /** Dismisses a review this app posted and replaces its text. There is no delete on GitHub. */
  retractPullReview(slug: string, number: number): Promise<PullReviewState>;
  /** Approves with no review of this app behind it, pinned to the head the list showed. */
  approvePullDirectly(
    slug: string,
    number: number,
    headSha: string,
  ): Promise<{ ok: boolean; message: string }>;
  /** Runs the agent once on a tiny prompt and reports what came back, command line included. */
  testAgent(profile: AgentProfile): Promise<{ ok: boolean; message: string }>;
  refreshTodayDigest(force: boolean): Promise<TodayDigestState>;
  onTodayDigestChanged(listener: (state: TodayDigestState) => void): () => void;
  testTodayDigest(): Promise<{ ok: boolean; message: string }>;
  refreshTipee(): Promise<TipeeState>;
  onTipeeChanged(listener: (state: TipeeState) => void): () => void;
  testTipee(draft: { url: string; user: string; password: string }): Promise<{ ok: boolean; message: string }>;
  /** The password only travels towards the main process; an empty one clears it. */
  saveTipeePassword(password: string): Promise<{ ok: boolean; message: string }>;
  hasTipeePassword(): Promise<boolean>;
  /** The body a review would post, or posted. Empty when there is no review. */
  pullReviewBody(slug: string, number: number): Promise<string>;
  /** Moves a pull request between draft and ready for review. */
  setPullDraft(projectId: ProjectId, number: number, draft: boolean): Promise<GitResult>;
  /** Checks a pull request out and starts its dev server, so it can be looked at and not only read. */
  openPullWorkspace(
    projectId: ProjectId,
    number: number,
  ): Promise<{ terminalId: TerminalId | null; result: GitResult }>;
  onPullReviewChanged(listener: (state: PullReviewState) => void): () => void;

  refreshJira(): Promise<JiraState>;
  onJiraChanged(listener: (state: JiraState) => void): () => void;
  refreshTriage(): Promise<TriageState>;
  workOnTickets(
    projectId: ProjectId,
    issueKeys: string[],
    handoff: TriageHandoff,
  ): Promise<{ terminalId: TerminalId | null; result: GitResult }>;
  startInJira(issueKeys: string[]): Promise<GitResult>;
  /** Treats the review feedback on the pull request an unattended run opened, by hand. */
  runFeedbackPass(ticketKey: string): Promise<{ terminalId: TerminalId | null; result: GitResult }>;
  refreshAutoRuns(): Promise<AutoRunRecord[]>;
  onAutoRunsChanged(listener: (records: AutoRunRecord[]) => void): () => void;
  /**
   * Runs the analysis on one sprint.
   *
   * `full` re-reads everything and replaces the stored answer; `new` reads only what no stored verdict
   * covers and merges. The mode travels with the click, like the sprint id: it decides what the run is
   * given, so the button and the run have to agree about it by construction.
   */
  analyseSprint(sprintId: number, mode: TriageMode): Promise<TriageState>;
  /** Analyses one ticket alone and merges its verdict into its sprint. Writes nothing to Jira. */
  analyseTicket(issueKey: string): Promise<TriageTicketRun>;
  /** Drops one row from a stored analysis. Touches `triage.json` and nothing in Jira. */
  dismissTriageTicket(sprintId: number, issueKey: string): Promise<TriageState>;
  onTriageChanged(listener: (state: TriageState) => void): () => void;
  /**
   * Saves the Jira connection.
   *
   * The token is passed separately and only ever travels **towards** the main process: it is written to
   * the encrypted store and never sent back, so a compromised renderer cannot read it out. Omit it to
   * leave the stored one untouched.
   */
  saveJira(config: { siteUrl: string; email: string; projectKeys: string[] }, token?: string):
    Promise<{ config: JiraConfig; message: string }>;
  /** Tests the connection typed on screen. An empty token tests the stored one. */
  testJira(draft?: JiraTestDraft): Promise<{ ok: boolean; message: string }>;
  /** The moves an issue can make, asked at the moment the menu opens rather than cached. */
  jiraTransitions(key: string): Promise<IssueTransition[]>;
  /** The local tickets, read from their folder. */
  readLocalTickets(): Promise<LocalTicketsState>;
  createLocalTicket(draft: LocalTicketDraft): Promise<LocalTicketResult>;
  moveLocalTicket(key: string, stage: IssueStage): Promise<LocalTicketResult>;
  /** Sends the file to the Recycle Bin, after a confirmation in the main process. */
  deleteLocalTicket(key: string): Promise<LocalTicketResult>;
  /** Opens the ticket's file in the editor, or shows it in its folder. Answers why not, or ''. */
  openLocalTicket(key: string, reveal: boolean): Promise<string>;
  /**
   * Opens the configured coding agent in a tab, in the workspace root.
   *
   * The workspace and not a repository, and it is the one decision in this call: memory and
   * instructions are both indexed by working directory, so a session started inside a repository
   * begins with neither. The same reasoning that put `Work on this` there.
   */
  openAgentSession(): Promise<AgentOpenResult>;
  transitionJira(key: string, transitionId: string): Promise<{ ok: boolean; message: string }>;
  assignJiraToMe(key: string): Promise<{ ok: boolean; message: string }>;
  /**
   * Creates the ticket's branch in that project and checks it out, or switches to it when it exists.
   *
   * `<KEY>-<slug of the summary>`, built by `branchNameFor` so the menu can name the branch before it
   * is created. Native since 5.8.2: it ran a `dev <TICKET>` shell alias until then. No tab, unlike
   * `gitCommit`: a checkout is a quick write whose outcome is one line in the strip.
   */
  startTicketBranch(projectId: ProjectId, issueKey: string, summary: string): Promise<GitResult>;
  /** Opens a pull request in the real browser. Only http(s) is followed, checked in the main process. */
  openExternal(url: string): Promise<void>;

  /**
   * Reads every project's linked worktrees, for the Worktrees tab.
   *
   * One call for the whole list rather than one per project: the tab's reason to exist is the view
   * *across* repositories, so a per-project channel would only let the renderer assemble what the main
   * process can answer in one pass.
   */
  readWorktrees(): Promise<RepoWorktrees[]>;
  /**
   * Creates, renames or removes a worktree, by running the shell helper in a terminal tab.
   *
   * The tab is the point and not a side effect. This is the one gesture in the strip that **deletes**
   * something, and the helper's own output is what says whether the junction was unlinked, whether git
   * refused on uncommitted work, and whether the branch was kept because it is not merged. A silent
   * call would replace all of that with a one-line verdict written by this app, about a command it did
   * not run.
   *
   * Returns the tab like `gitCommit` does, so the caller can bring it forward.
   */
  runWorktreeCommand(
    projectId: ProjectId,
    command: WorktreeCommand,
  ): Promise<{ terminalId: TerminalId | null; result: GitResult }>;
  /**
   * Reads a repository's full git state for the Git tab.
   *
   * Pulled on demand rather than pushed by a monitor: only the selected repository is ever displayed,
   * and polling branches, history and status for every project would be several times the work of the
   * strip's own git poll for something nobody is looking at.
   */
  gitState(projectId: ProjectId): Promise<GitRepoState | null>;
  /** The diff of one working-tree file, or of a whole commit. */
  gitDiff(projectId: ProjectId, target: GitDiffTarget): Promise<GitDiff>;
  /**
   * The full message and the files of one commit, for the detail panel.
   *
   * Asked when a commit is selected, never as part of `gitState`: four hundred rows would be four
   * hundred reads for the one somebody clicks.
   */
  gitCommitDetail(projectId: ProjectId, sha: string): Promise<GitCommitDetail>;
  /**
   * Writes a commit message from the staged diff, and returns it for the form.
   *
   * `amend` decides what the message has to describe: the index alone, or the last commit plus
   * whatever is staged on top of it. It is passed rather than read from the panel's state in the main
   * process, the amend being a draft the renderer owns and has not saved anywhere.
   */
  gitGenerateMessage(projectId: ProjectId, amend: boolean): Promise<GeneratedCommit>;
  /** Creates a branch, optionally switching to it. The name is validated by git itself. */
  gitCreateBranch(projectId: ProjectId, name: string, checkout: boolean): Promise<GitResult>;
  gitCheckout(projectId: ProjectId, name: string): Promise<GitResult>;
  /** Stages the given paths, or unstages them when `staged` is false. */
  gitStage(projectId: ProjectId, paths: string[], staged: boolean): Promise<GitResult>;
  /**
   * Throws the changes to those paths away: back to HEAD, or deleted when untracked.
   *
   * Confirmed by a modal in the main process before anything is touched, and `ok: false` with a
   * message is what a cancelled confirmation looks like from here: the renderer never learns whether
   * the dialog was answered or the command refused, both being "nothing happened".
   */
  gitDiscard(projectId: ProjectId, paths: string[]): Promise<GitResult>;
  /**
   * Commits what is staged, in a terminal tab.
   *
   * Returns the tab so the caller can bring it forward: the point of running it there is that the
   * pre-commit hooks are watchable, which is worth nothing if the tab stays hidden.
   *
   * `amend` swaps the command for `git commit --amend`: the staged changes (none is fine, that is
   * a reword) fold into the HEAD commit and the message replaces its message.
   *
   * `push` chains a `git push` behind a commit that exited cleanly. It resolves as soon as the tab is
   * open, like the plain commit: the push happens minutes later, when the hooks are done, and says so
   * on `onGitNotice`.
   */
  gitCommit(
    projectId: ProjectId,
    message: string,
    amend: boolean,
    push: boolean,
  ): Promise<{ terminalId: TerminalId | null; result: GitResult }>;
  gitSync(projectId: ProjectId, op: GitSyncOp): Promise<GitResult>;
  /**
   * Replays a commit onto the current branch.
   *
   * `noCommit` maps to `-n`: the changes land staged and uncommitted, which is what "take this commit
   * but let me adjust it" means. A conflict leaves the repository mid-cherry-pick, which is why
   * `GitRepoState.sequencer` exists and why the header grows a way out of it.
   */
  gitCherryPick(projectId: ProjectId, sha: string, noCommit: boolean): Promise<GitResult>;
  /**
   * Undoes the last commit, its changes staged again. Refused on a merge, the first commit, a commit
   * already on a remote branch and in the middle of an operation, all re-read at click time.
   */
  gitUndo(projectId: ProjectId): Promise<GitResult>;
  /** Checks out the local branch following a remote one, creating it with `--track` if needed. */
  gitCheckoutRemote(projectId: ProjectId, remoteRef: string): Promise<GitResult>;
  /** Creates an annotated tag on a commit, and with `push` asks to push it right after. */
  gitCreateTag(
    projectId: ProjectId,
    name: string,
    sha: string,
    message: string,
    push: boolean,
  ): Promise<GitResult>;
  /**
   * Pushes one tag, after a confirmation the main process raises: it names the commit, the remote and
   * the workflows the tag would start. A cancel comes back as `ok: false`.
   */
  gitPushTag(projectId: ProjectId, name: string): Promise<GitResult>;
  /** Deletes a local tag, refused when the remote has it (it would come back on the next fetch). */
  gitDeleteTag(projectId: ProjectId, name: string): Promise<GitResult>;
  /** The tags the remote has. A network read: on Fetch and after a tag push only. */
  gitRemoteTags(projectId: ProjectId): Promise<GitRemoteTags>;
  /**
   * Merges a branch, named by its full ref, into the current one, in a terminal tab.
   *
   * Returns the tab so the caller can bring it forward: a merge that stops on a conflict says so
   * there, and the sequencer badge takes over once the tab is read.
   */
  gitMerge(
    projectId: ProjectId,
    sourceRef: string,
    mode: GitMergeMode,
  ): Promise<{ terminalId: TerminalId | null; result: GitResult }>;
  /** Finishes (`--continue --no-edit`) or abandons (`--abort`) whatever git left half-done. */
  gitSequencer(projectId: ProjectId, op: GitSequencerOp): Promise<GitResult>;
  /** Stashes the working tree. An empty message lets git write its own `WIP on <branch>`. */
  gitStashPush(projectId: ProjectId, message: string, includeUntracked: boolean): Promise<GitResult>;
  /** Applies, pops or drops a stash, identified by its sha rather than by its position. */
  gitStash(projectId: ProjectId, sha: string, op: GitStashOp): Promise<GitResult>;

  /**
   * The system clipboard, for terminal copy and paste.
   *
   * Handled by the main process because a renderer on a `file://` page under this CSP has neither the
   * permission nor the secure context `navigator.clipboard` requires for reading.
   */
  writeClipboard(text: string): Promise<void>;
  readClipboard(): Promise<string>;

  runAction(projectId: ProjectId, actionId: string): Promise<TerminalId>;
  openShell(request: OpenShellRequest): Promise<TerminalId>;
  /**
   * Opens a shell sitting in the project's repository, or brings back the one already open there.
   *
   * Reuse rather than a new tab, because this is what a click on a row does: a gesture that easy to
   * trigger must not be able to pile up terminals. The lookup is the main process's, since it owns the
   * sessions.
   */
  openProjectShell(projectId: ProjectId): Promise<TerminalId>;
  stopPty(terminalId: TerminalId): Promise<void>;
  /**
   * Stops a project's server action.
   *
   * Takes a project rather than a terminal on purpose: which session that is depends on the action
   * roles, and the main process is the only side that holds both. Resolves to false when there was
   * nothing running, so a dead button reports itself instead of looking like a no-op.
   */
  stopProjectServer(projectId: ProjectId): Promise<boolean>;
  closeTerminal(terminalId: TerminalId): Promise<void>;
  renameTerminal(terminalId: TerminalId, title: string): Promise<void>;
  /** Writes what a session is for, or clears it: an empty string IS the delete. */
  setTerminalNote(terminalId: TerminalId, text: string): Promise<void>;
  readAutomations(): Promise<AutomationState>;
  /** Replaces the whole rule list. The main process sanitises it, as it does every settings write. */
  saveAutomations(rules: readonly AutomationRule[]): Promise<AutomationState>;
  /** Lets a rule act on a target again, or on everything when the target is null. */
  forgetAutomationTarget(ruleId: string, targetId: string | null): Promise<AutomationState>;
  /**
   * Empties the activity list.
   *
   * The log only, never the ledger: one is a note of what happened, the other is what stops a rule
   * acting twice on the same fact. Clearing the second from a button labelled "clear" would re-fire
   * every rule against everything currently true, which is why the two gestures are separate and
   * only this one is a cross.
   */
  clearAutomationLog(): Promise<AutomationState>;

  /** The cards, never their values. */
  readVault(): Promise<VaultState>;
  /** Adds or replaces a file card. An empty value on an existing secret keeps the stored one. */
  saveVaultCard(card: VaultFileCard, secrets: readonly VaultSecretInput[]): Promise<VaultResult>;
  /**
   * Destroys a file card and the file it generated. The main process asks for confirmation before
   * anything is touched.
   */
  deleteVaultCard(id: string): Promise<VaultResult>;
  /**
   * The value of one secret, for the reader's own eyes.
   *
   * ⚠️ The one place a secret travels towards the renderer, against the rule the Jira token sets.
   * A deliberate exception: the owner asked to be able to see what is stored, on an explicit
   * gesture, on their own screen.
   */
  revealVaultSecret(id: string, name: string): Promise<string>;
  /** Puts the value on the clipboard without it passing through the renderer. */
  copyVaultSecret(id: string, name: string): Promise<VaultResult>;
  /** Writes one card's file into its project, which starts the file's lifetime. */
  generateVaultFile(id: string): Promise<VaultResult>;
  /** Throws away a vault this account cannot read, after a confirmation in the main process. */
  resetVault(): Promise<VaultState>;
  onVaultChanged(listener: (state: VaultState) => void): () => void;
  /** The open decision cards, read from the folder agents write them to. */
  readDecisions(): Promise<DecisionsState>;
  /** Answers one card; the agent watching it wakes up with the text. */
  answerDecision(id: string, text: string): Promise<DecisionResult>;
  /** Closes one card without an answer; an agent waiting on it stops. */
  dismissDecision(id: string): Promise<DecisionResult>;
  onDecisionsChanged(listener: (state: DecisionsState) => void): () => void;
  /** What both coding agents have installed. Read on demand, never polled. */
  readExtensions(): Promise<ExtensionsView>;
  /** One folder of a project, `''` being its root. */
  listExplorer(projectId: ProjectId, path: string): Promise<ExplorerListing>;
  /** Every file the search may return. `refresh` drops the cached list first. */
  explorerFiles(projectId: ProjectId, refresh: boolean): Promise<ExplorerFiles>;
  /**
   * Opens a file in the editor beside the list or in a window of its own, `size` being the panel's
   * and `line` where the cursor starts, null for the editor's own choice.
   */
  openExplorerFile(
    projectId: ProjectId,
    path: string,
    target: ExplorerTarget,
    size: TerminalSize,
    line: number | null,
  ): Promise<ExplorerOpenResult>;
  readPanelEditor(): Promise<PanelEditorState>;
  /** Asks the editor beside the list to quit. It asks about unsaved changes itself. */
  closePanelEditor(): Promise<void>;
  sendPanelEditorInput(data: string): void;
  resizePanelEditor(size: TerminalSize): void;
  onPanelEditorOutput(listener: (data: string) => void): () => void;
  onPanelEditorState(listener: (state: PanelEditorState) => void): () => void;
  /** From an editor window: starts its program at the measured size. */
  startEditor(size: TerminalSize): Promise<EditorStart>;
  sendEditorInput(data: string): void;
  resizeEditor(size: TerminalSize): void;
  onEditorOutput(listener: (data: string) => void): () => void;
  onEditorExited(listener: (exitCode: number) => void): () => void;
  /** Tells the main process whether this window's editor holds unsaved changes. */
  reportEditorModified(modified: boolean): void;
  /** The same, for the editor beside the Explorer's list. */
  reportPanelEditorModified(modified: boolean): void;
  /** Whether a newer release is out, as the last check found. */
  readUpdate(): Promise<UpdateNotice | null>;
  /** Saves the team configuration (no secret, paths under the home folder) to a chosen file. */
  exportTeamConfig(): Promise<{ ok: boolean; message: string }>;
  /** Loads one, after a confirmation in the main process listing what it changes. */
  importTeamConfig(): Promise<{ ok: boolean; message: string }>;
  onUpdateChanged(listener: (notice: UpdateNotice | null) => void): () => void;
  /** Asks Claude Code for every server's status, claude.ai connectors included. Slow. */
  checkExtensions(): Promise<ExtensionsResult>;
  /** One change. Anything destructive is confirmed in the main process first. */
  actOnExtension(action: ExtensionAction): Promise<ExtensionsResult>;
  availablePlugins(): Promise<{ id: string; description: string }[]>;
  /** Reads the Claude Code routines from claude.ai. A few seconds and one model call. */
  readRoutines(): Promise<ExtensionsResult>;
  onAutomationsChanged(listener: (state: AutomationState) => void): () => void;
  /**
   * Replaces the layout, panes and tab order together.
   *
   * The whole structure at once rather than one operation per gesture: splitting, closing a pane,
   * clicking a tab and dragging one into another pane are all just different groups. The arithmetic
   * is pure and testable (`shared/terminal-groups.ts`), and the main process validates what it is
   * handed with the very same functions. It also replaced a separate "reorder the tabs" call, which
   * was a second authority on where a tab lives and could disagree with this one.
   */
  setTerminalLayout(groups: readonly TerminalGroup[], columns: number): Promise<void>;
  onTerminalLayoutChanged(listener: (layout: TerminalLayout) => void): () => void;
  sendPtyInput(terminalId: TerminalId, data: string): void;
  resizePty(terminalId: TerminalId, size: TerminalSize): void;
  onPtyOutput(listener: (chunk: TerminalChunk) => void): () => void;
  readPtyBuffer(terminalId: TerminalId): Promise<string>;
  /**
   * Tells the pty its screen was cleared.
   *
   * A no-op outside ConPTY, and mandatory on it: ConPTY keeps its own copy of the console buffer and
   * happily reprints it after a frontend-only clear, which puts back exactly the text the user asked
   * to be rid of.
   */
  clearPty(terminalId: TerminalId): void;
  onTerminalsChanged(listener: (sessions: TerminalSession[]) => void): () => void;

  openFolder(projectId: ProjectId): Promise<void>;

  setThemeMode(mode: ThemeMode): Promise<ThemeState>;
  onThemeChanged(listener: (state: ThemeState) => void): () => void;
  updateSettings(patch: Partial<AppSettings>): Promise<AppSettings>;

  saveProjects(projects: ProjectConfig[]): Promise<AppSettings>;
  detectProjects(root?: string): Promise<ProjectCandidate[]>;
  /**
   * Builds the configuration for a folder without saving it.
   *
   * The id, the label and the default actions are derived in the main process so there is exactly one
   * definition of what a new project looks like, whether it is added from the table or from the
   * settings window.
   */
  buildProjectConfig(path: string): Promise<ProjectConfig>;
  validateProjects(projects: ProjectConfig[]): Promise<ProjectValidation[]>;
  saveProfiles(profiles: ShellProfile[], defaultProfileId: string): Promise<AppSettings>;
  pickFolder(title: string): Promise<string | null>;
  /** Opens the native picker on an executable: a shell binary. */
  pickFile(title: string): Promise<string | null>;
  onSettingsChanged(listener: (settings: AppSettings) => void): () => void;

  /** Opens the settings window, optionally limited to one project's configuration. */
  openSettings(projectId?: ProjectId): Promise<void>;
  /** Project-only scope of this settings window, or null for every settings page. */
  settingsScope(): Promise<ProjectId | null>;
  onSettingsScopeChanged(listener: (projectId: ProjectId | null) => void): () => void;
  /** Reports unsaved edits so closing the settings window can ask for confirmation. */
  reportSettingsDirty(dirty: boolean): void;
  /** Closes the window the renderer runs in. */
  closeWindow(): Promise<void>;
}
