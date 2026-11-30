# oxum-dev-dashboard: project instructions

An embedded terminal with, above it, a status strip over your front-end projects (dev server, git,
GitHub checks, GitHub Actions). Every action a row offers runs in a tab of that terminal.

## Public repository: keep it anonymous

This repository is **public**, while at runtime the app handles branch names, PR titles, issue keys
and repository paths that belong to whoever runs it. None of that belongs in here. The rules, with no
exceptions:

- **No real data in fixtures or comments**: no real issue key, no colleague's name, no third party's
  GitHub login, no organisation name, no internal repository folder. Fixtures use `web-app`,
  `admin-front`, `design-system`, `example-org`, `PROJ-123`, `dev@example.com`.
- **No screenshot of a real session.** `docs/screenshot.png` is taken on a demonstration setup; a
  working screenshot shows branches, issues and PR titles at a glance, the kind of thing ten greps
  would not find.
- **Tests never read the author's disk.** They write their own fixtures into a temporary directory
  (see `test/project-inference.test.ts`). A test that simply returns when a folder is missing counts
  as passing while asserting nothing, and that is exactly what happened here: three inference tests
  verified nothing anywhere but on one machine.
- Colour tokens stay named `--brand-*`.

## Invariants not to break

- **A boolean is not enough for the server state.** `start` scripts run `npm run lint` before serving,
  so `lint` and `lint-error` are real states. Collapsing them would display "not running" during a
  perfectly healthy phase.
- **A project running `build --watch` is not a server** (no port is opened; the typical case is a
  component library). Its state can only come from its output, so the dashboard has to own the
  process. Do not invent a port for it.
- **A row is identified by its repository path**, never by a port. A worktree of the same project runs
  on another port and has to stay a distinct row.
- **The stored `projects` array is the display order.** There is no sort key and there must not be one:
  `resolveProjects` maps the configuration as it stands, so a permutation saved once shows up in the
  table, the settings window and the new-tab menu without any of them being told.
  Reordering is therefore a settings save (`moveProject` in `shared/project-order.ts`), not a view
  state.
- **A change that does not touch the set of projects must not rebuild the monitors.** `reloadProjects`
  checks with `sameProjectSet` and calls `reorder` on both monitors instead. Rebuilding there was not
  merely wasteful: `ProjectMonitor.servers` is seeded to `idleServer()` and only ever refilled by pty
  output, so a running dev server with nothing new to say would have read `stopped` until restarted,
  and the Pull requests tab would have gone blank for up to `pullsPollSeconds` (180 s). This bit
  renaming a project too, long before reordering existed.
- **Use `taskkill /T /F` to stop**, not `pty.kill()`: the latter only touches the wrapping `cmd.exe`
  and leaves `ng serve` holding the port.
- **The dashboard only describes processes it owns.** The `external` state and the port probe that fed
  it (`port-probe.ts`, `Get-NetTCPConnection` plus `CommandLine` to the repository path) were removed:
  once everything launches inside the embedded terminal, that was a state nobody could act on, for a
  situation that had stopped happening. The trade-off is accepted: if a server is still running outside
  the dashboard, the row says `stopped` and the action fails visibly on "address in use" in its own tab.
  If that starts happening again, the probe is what to bring back (it knew two non-obvious things:
  probe `localhost` and never `127.0.0.1`, since Angular servers only listen on IPv6; and the array
  wrapping of PowerShell 5.1).
- **Confirm before quitting** while owned processes are running: they die with the app.
- **The renderer stays sandboxed**: no `fs`, no `child_process`, locked CSP, DOM built with
  `textContent` (branch names, errors and PR titles all come from outside).
- **A new feature is designed to be distributable, not to run on one machine.** Decided on
  2026-08-24: this app is meant to be handed to teammates, so "it works here" is not the bar. What
  that means concretely, and it is already how the existing code behaves:
  - **No path, alias or shell function that only exists in the author's dotfiles.** An external
    command is fine when it is a documented prerequisite (`git`, `gh`, `claude`) or shipped with the
    repository. It is not fine when it lives in one `.bashrc`: the seeded `commit` action is exactly
    that mistake, kept as the example not to repeat.
  - **Defaults derive from `homedir()`** and every one of them is editable in the settings, the way
    `projectsRoot` and `claudeContextRoot` are.
  - **A missing dependency degrades visibly and locally**, never silently and never fatally: a
    disabled control, an honest `command not found` in the tab that was going to run it, or a `?` pill
    where a missing `gh` should have answered. Never a button that looks fine and does nothing.
  - **Everything written goes through `AppPaths`**, so state stays per user account. No file the app
    owns lives next to the repositories or in a shared folder.
  - **A secret belongs to `SecretStore`**, encrypted per Windows account, never in `settings.json`.

## Architecture: the terminal is the centre

- **The terminal takes all remaining space** (`flex: 1`); the projects strip has a stored height. Do
  not go back to a collapsible terminal panel: it is the primary surface.
- **Every row action ends up in a terminal tab.** No external terminal, no third-party window.
- **The projects strip must show the projects without scrolling** at its default height. If rows grow,
  adjust `projectsHeight` accordingly.
- The "Claude Code sessions" section was removed on purpose: launching the commands from the projects
  already gives the state. Do not reintroduce it without an explicit request.
- **The version is on screen AND in the window title**, from `app.getVersion()` through the bootstrap.
  Not decoration: three builds of this app can sit side by side (installer, portable, unpacked zip),
  they are identical on screen, and "am I running the new one" was a question nothing here answered.
  The title is the load-bearing half, since it is the only one that reaches the taskbar and the
  alt-tab list, where the question is usually asked about a window that is not in front. Written from
  the **renderer** (`applyVersion`) and never with `setTitle` in the main process: Electron gives the
  window whatever the document title becomes on load, so a title set there is one the page overwrites
  a moment later. `app.getVersion()` and never an import of `package.json`: the renderer is a bundle
  and that file lives inside the asar, so an import would ship the number that was true at build time
  in a place nothing updates. It is also its own element and not the refresh stamp beside it, which
  `stampMessage` overwrites with transient text.
- **Settings are a window, not a modal.** In an overlay, a `click` fires on the common ancestor of its
  `mousedown` and its `mouseup`: selecting text in a field and releasing outside the panel closed the
  box. And a modal hides the very table it configures. The window is **independent** (no `parent`),
  otherwise it would stay pinned above the dashboard and follow it when minimised.
- **Two renderer pages, a single preload.** `index.html` and `settings.html` are two entries declared
  in `electron.vite.config.ts`; forgetting the second one makes it load from disk in dev, with no hot
  reload. Loading goes through `loadRendererPage`, never through a copied `loadURL`.
- **What the settings window writes comes back by broadcast.** The main process sends `SettingsChanged`
  to every window and the dashboard rebuilds from that event. Corollary: the form receives the echo of
  its own save, hence the configuration signature that tells an echo from a genuine external change.
  Without it, the "changes saved" confirmation was wiped immediately.
- **The "unsaved changes" prompt lives in the main process.** Only the window's `close` handler can
  still cancel the close, so the renderer reports its state through `SettingsDirty`; the question is
  asked with `showMessageBoxSync`, since an answer awaited with `await` would arrive too late.
- **The settings window is pages, one at a time, and the rail picks the page** (since 2026-10-02).
  It was one scroll of every section, a hundred controls deep with a few projects, and the rail
  followed the scroll through an `IntersectionObserver`. Now each page shows what most people set
  and folds the rest under **Advanced** (a `<details>` whose open state the form keeps across
  repaints): the agent templates and handoff skills, the worktree helper, the shell profiles, the
  bot login. Every entry still carries what its page is set to right now, computed from the draft,
  and a dot marks a page edited since the last save. One draft and one Save remain, for all pages.
- **Nothing typed is corrected in silence.** A font size out of range says so under the field and
  the draft keeps the last valid value; a model that is not one blocks Save like a project error;
  a failed save says which write failed; project validation runs once typing pauses. Jira Test
  and agent Test run on what is on screen, saved or not, and agent Test also checks the program of
  the interactive command exists. The theme applies at once, like the dashboard's button.
- **The Agent page opens on a choice of agent**, two radio cards (Claude Code as installed, or
  another CLI) each saying what picking it means, then `Test`, then the model for each task.
  The templates live under Advanced, in three titled groups, and the page says when the
  interactive command skips permissions. The model fields are named after the task they change
  (`Sprint triage`, not `Triage analysis`), offer Claude Code's aliases as buttons under the
  field while that is the agent (`CLAUDE_CODE_MODEL_ALIASES`; a `datalist` was tried and hid them
  until the field had focus), name the agent in the placeholder (`Claude Code default`), and say
  an invalid name under the field. Another agent keeps a free field: its model names are its own
  and nobody here can verify them. The page used to open on
  four fields named after buttons with `default` as their only placeholder: its own author could
  not say what to type in them. A project card shows its name and folder until opened; a broken
  one stays open.
- **What a field is for is visible text, not a tooltip** (since 2026-10-05). `describe()` puts
  the sentence under the label and links it with `aria-describedby`; a `title` is read only by
  somebody who already suspected there was something to read. Labels are sentences in the
  interface's text colour, no longer uppercase eyebrows that read as column headings. The pages
  but Projects carry `settings__fields`, twenty pixels between two controls, and a page groups
  its fields in `fieldset`s (`group()`), whose legend is announced with every control inside.
  The other pages still hold `title` hints to move the same way.
- **Monospace means one thing in the settings window: a value something else has to read back
  exactly.** Paths, commands, ports, model ids, project keys, the rail readouts. A project name and a
  button label are words a person chose and are set in the interface face. It is a rule, not a
  per-field decision, so `field()` takes a `mono` flag rather than the stylesheet guessing.
- **The Jira tab is a board, not a list, and the sort went with the table.** One column per
  `IssueStage`, cards inside. A board is already ordered by the only key that matters here, so
  `sortIssues`, `nextSort` and the clickable column headers were removed rather than ported. What
  survived is what was never about the table: `boardUrl`, `presentStage`, `assigneesOf`,
  `filterByAssignee`, the views rail and the assignee filter.
- **The terminal pane has two sibling surfaces, and a card may show them side by side.**
  `.terminal__surface` is the grid and `.terminal__board` the session canvas. Board mode hides the
  grid until a card is selected; that click keeps the board in place and shows the selected live
  terminal in a resizable right sidebar, the cards on the left. Julio chose that side: 12.4.0 put the
  terminal on the left and he asked for the cards back on the left after using it (2026-11-02), so
  do not swap it again without his request. That sidebar keeps a reduced strip holding the session's
  title at the left (double-click renames it with the tab's own editor, the sidebar having no tab
  strip to say which session it shows) and the note button, whose box hangs top right over the
  terminal exactly as in a grid pane, sharing
  `notesHidden` with it; the tabs, zoom and `Clear` stay hidden because the card already exposes
  them. The note came back on 2026-09-28, on request: the sidebar is one terminal read on its own,
  which is the moment the grid's box was built for. Its separator keeps at least
  280 px for the terminal and 260 px for the canvas (one card), supports pointer capture and
  Left/Right keys. The sidebar holds a SHARE of the pane, 80% by default (since 2026-10-13, on
  request), so a resized window keeps the split; the share a drag leaves is stored
  (`boardPreviewRatio`, local-only) when the gesture ends, never per `pointermove`. The pane isolates its existing container with
  the same grid placement as zoom, so no xterm is moved or reopened. Leaving Cards restores the grid
  and its earlier zoom.
- **The wheel zooms the board, bare or with Ctrl, about the cursor.** A bare wheel was left alone
  at first for the trackpad, but nothing on the plane scrolls (it pans by dragging), so there was no
  meaning to protect. The step is proportional to `deltaY`, not fixed per event: a trackpad sends
  dozens of small deltas where a mouse sends one notch, and a fixed step made it zoom far too fast.
  `zoomAbout` keeps the point under the cursor still; the buttons zoom about the plane's centre.
- **A selected or new card moves the plane only when it is not entirely visible.** `revealCard`
  centred on every change of selection, so a click on a card in plain sight slid the canvas under the
  pointer; reported on 2026-10-07, together with new cards seeming to land in different places
  depending on how they were opened. Every opening path (`Ctrl+N`, the agent button, a new shell, a
  project's terminal) goes through `focusTerminal`, so the slot was always the same: what moved was
  the canvas. `cardInView` now gates it, measured against what remains beside the sidebar.
- **The frame button fits every card in the visible plane, it does not reset to the origin.** Cards
  are easily dragged under the sidebar and lost, and a reset to `(0, 0)` at 100% does not find them.
  `fitView` never enlarges past 100%, and when even `ZOOM_MIN` is too large it keeps the top left in
  view. Measured from the DOM (a note changes a card's height) and on `.board-card`, since a job card
  has no `data-card`. The grid picker is **hidden** in Cards mode, no longer disabled: a greyed
  icon beside the board's own controls was noise. `.icon-button[hidden]` is what makes that work,
  `display: grid` outranking the user agent's `[hidden]`.
- **A session'''s activity is derived from WHEN it last spoke, never from what it said.** `activityOf`
  reads `running` plus the time since the last chunk: `working` under `QUIET_AFTER_MS` (2.5 s),
  `quiet` past it, `exited` when the pty is gone. Matching output strings would let a card claim
  "waiting for your answer" and be wrong the first time Claude Code reworded a prompt. **The limit is
  named and tested**: this cannot tell a session waiting for an answer from one that has finished,
  both being silence. That distinction needs a signal from the program, which on Claude Code means
  its hooks, and it is not built.
- **The timestamps live in the renderer, not on `TerminalSession`.** Every chunk already passes
  through `onPtyOutput` in `main.ts`. Carrying the field on the session instead would be stale
  between two opens, the session list being pushed when the **set** changes and not on output.
- **Only a `server` session shows a server phase.** A `task` or a shell shares its project'''s row and
  has nothing to do with what `ng serve` is up to; painting that row'''s phase on it would be a card
  claiming something about a process it does not own.
- **The board draws two kinds of card, and the second one has no session behind it.** Two agent
  runs in this app never get a pty, by design: the sprint analysis and the pull request review both
  produce a payload the app parses rather than output a reader watches, so they go through
  `runAgent` and a pipe. A board that painted only `TerminalSession`s therefore showed neither, and
  a surface whose whole subject is "what have I got running" with two running agents missing from it
  misleads by omission, which is the same failure `normalizeGroups` exists to prevent one level down.
  `shared/job-run.ts` shapes both service states into a `JobRun`; the board draws a run and never
  learns what a sprint or a pull request is.
- **A job card cannot unfold, has no menu, and LEAVES when its run ends.** Three consequences of one
  fact. There is no scrollback to tail, so the detail line the run reports is already the whole
  preview; everything a session's menu offers acts on a tab, and there is no tab, so a click brings
  up the tab that owns the run instead; and `activityOf` reads the time since the last byte, of
  which there are none, so a job exists exactly while it runs. There is no `exited` job card and no
  dismissal gesture: the result lands in the run's own tab, and a finished card would need a way to
  clear it that nothing else here has.
- **A job's card id is stable per KIND, not per run.** Both services enforce one run at a time, so a
  kind identifies a run uniquely while one exists. Keying on the sprint or the review target instead
  would give every run a fresh card at the default position, throwing away wherever the last one was
  dragged to.
- **The job signature carries the elapsed clock as SECONDS**, and that is why it is written out
  rather than folded into the sessions' one. A job card is the only thing on this board that has to
  repaint on the tick with nothing having happened, and a signature holding `Date.now()` would
  defeat the repaint guard entirely by never matching itself.
- **A card no longer unfolds to a text preview of its output, and it did for one version.** The unfolded
  session card tailed the last fifteen lines through `readPtyBuffer`, which is text a terminal
  emulator was going to render: a coding agent redraws a framed box in place with carriage returns
  and cursor moves, so a `<pre>` showed every frame of that redraw stacked on itself. Honouring them
  is implementing a terminal, which is what the live sidebar one click away already is. `tailLines`
  went with it rather than being left as a dead export.
### Notes on a session

**Card renaming stays on the card.** The shared session menu accepts a rename handler from the
board; without it, Rename opens the tab-strip editor, which Cards mode hides. The title input
shares the note editor's repaint guard and pointer isolation. Enter or blur commits, Escape
cancels. The ordinary tab menu retains its own inline editor.
A double click on the title opens the same editor. It is detected on the board, from two
pointerups on the same card title under 400 ms, and not by the native `dblclick`: the first click
opens the sidebar and repaints the board, so the second lands on a card element the first never
saw. The first click still opens the card, so the gesture shows the terminal and renames it.

Added on 2026-09-25, because a board past a dozen cards answers "what have I got running" and not
"which of these is the one about the fiscal year dropdown". Everything else on a card is derived: a
title built from a project and an action, an activity read off timing, a phase read off a project
row. None of it can say what a session was opened FOR.

- **A note attaches to a SESSION, never to a pane.** `TerminalGroup` is `{ tabs, active }` and has
  no identity at all; a pane's position is its index. A note on a pane would die at the first split
  and "pane 2" would mean something else, which is the silent loss this file spends its length
  refusing.
- ⚠️ **It is the only thing on a card that can be confidently wrong.** Every other field is a fact
  observed a second ago; this is a sentence somebody typed once and did not come back to. It answers
  "what was this for", which never goes stale, and it must NOT be relied on for "where is it at",
  which `activityOf` already refuses to claim for exactly the same reason.
- **Both surfaces showed the note's age and both stopped**, on request. In a pane the box is three
  lines pinned over a terminal, and on a card it is read in a glance across forty of them, so in
  neither did a timestamp earn its line. `describeNoteAge` went with them rather than staying a dead
  export. The caveat above is now carried by comments and by nothing on screen, which is a
  deliberate trade and the first thing to revisit if a stale note ever misleads somebody. Removing
  it from the card also took it out of the signature, which is what had made a card repaint every
  minute.
- **The handoff seeds it, and that is what makes the feature worth having.** A note the reader types
  is a note on the five sessions they thought about, and it is the other ninety that make a board
  unreadable. `Work on this` builds one from `triage.json` through `noteFromTicket`, read off disk
  at the spawn like `estimateFor` and never carried on the channel, which still takes keys and
  nothing else. A **batch gets none**: `noteFromTicket` describes one ticket, and eight of them in a
  three-line box say less than the tab title beside them.
- **It dies with the session, and the seeded half comes back on its own.** A restart kills the
  sessions, and the next handoff rebuilds the note from the analysis still on disk. What is
  genuinely lost is a note typed by hand on a hand-opened shell, which is the accepted cost of not
  inventing a second, durable key for one field. Chosen deliberately over keying on the working
  directory. The exception is an agent session: it is reopened on its conversation at the next
  launch, and its note comes back with it (see "Restoring agent sessions").
- **Clearing a note IS deleting it.** `trimNote` answers `null` for anything blank, so there is no
  second channel and no stored empty string: two ways to say "no note" would be two states to keep
  in step.
- **Both surfaces edit one, through the same callback.** The board's editor sits on the card; the
  grid's is a box at the head of each pane, opened from a note button before the tabs and hanging
  over the view. The first version made the board the only editor and greyed the pane's menu entry
  out with "switch to the card view first", which was a refusal dressed as a hint: in the grid you
  are looking at ONE terminal, which is exactly when you want to know what it was for.
- **The pane's box is SHOWN by default and hidden on request**, which is the opposite of the first
  version and is the right way round: the reason to write a note is to be reminded of it without
  asking, so a note you have to open is one you see only when you already remembered. The dismissal
  is stored as the exception (`notesHidden`, a set of session ids) rather than as the rule, so a
  note written later appears without anything having to remember to reveal it. A session with no
  note shows no box, only the button: a permanently open empty field on four panes would cover four
  terminals to hold nothing.
- ⚠️ **A permanent box is READ, and only the one being written holds a field.** This is the split
  `notingEdit` exists for and it is load-bearing, not tidiness: a focused `<textarea>` sitting over a
  terminal swallows every keystroke meant for it. The resting state is text and a click on it asks
  for the caret. For the same reason the repaint guard watches the FIELD and not the box, or four
  panes' strips would be frozen for as long as any note was on screen.
- **It sits top RIGHT, last in the row of controls.** The row is ordered widest scope first (surface
  controls, pane zoom, `Clear`), and a note acts on the active tab alone exactly as `Clear` does.
  Last is also what puts it directly above its own box, which is anchored to the right edge.
- **The pane's box reads the pane's ACTIVE session**, so the menu entry selects the tab before
  opening it. A box showing a background tab's note under a different terminal would be a note about
  the wrong thing.
- **No marker on the tab title, and there was one for a version.** The active session's note is now
  drawn in full at the head of its pane, so a dot saying "there is a note" beside a note already on
  screen is a mark that means nothing. The tooltip stays, being the only way to see the note of a
  tab sitting in the background.
- **The box has no click-outside dismissal**, and that is the settings modal's lesson applied: a
  `click` fires on the common ancestor of its `mousedown` and its `mouseup`, so selecting text in
  the field and releasing outside would close the box over the text being edited. Blur commits,
  `Escape` abandons.
- **The note button is the only switch, and it has three states.** The box lost its cross, so
  showing and hiding live here entirely: lit in `--primary` while the note is on screen, full
  opacity in the ordinary colour while a note exists but is put away, faded when there is nothing.
  The middle one is not decoration; without the cross it is the only thing that says a hidden note
  exists.
- ⚠️ **Its lit state has to out-specify `.icon-button[aria-pressed='true']`**, which paints a tinted
  ground app-wide. The button fell into that rule the moment it became a switch rather than a panel
  opener, and removing the background from its own rule did nothing because the shared selector was
  the more specific one. That rule is right for the pane zoom and wrong here, so it is overridden
  for this button rather than weakened for everybody.
- ⚠️ **One menu entry, two editors, routed by the app.** A pane cannot know whether it is the surface
  on screen, so `onEditNote` is decided in `main.ts` on `boardMode`. This shipped broken once: the
  entry opened the box in a pane's strip, board mode hides every strip, and the card view is the
  DEFAULT one, so writing a note from a card silently did nothing at all.
- ⚠️ **A card's pointer handlers check `event.button`, and this shipped broken.** `pointerdown` fires
  for the right button too, so a right click captured the pointer, opened the context menu, then
  took the `pointerup` as a plain click and opened the card in the grid: the menu appeared and the
  surface changed underneath it in the same gesture, which reads as a right click that does nothing.
  The fourth pointer-capture failure on this surface and the first caused by the BUTTON rather than
  by the target, so no guard on the target could have caught it. Both the card's drag and the
  plane's pan now refuse anything but the primary button.
- **Nothing repaints while the editor is open.** `paint` refuses on `editing` exactly as it refuses
  on `carrying`. This is the fourth instance of one failure in this codebase (the tab rename, the
  table's inline rename, the commit draft), and a `<textarea>` loses more than a field does: it
  loses everything typed since the last poll. `editNote` therefore repaints **before** raising the
  guard, which is the whole correctness of its four lines.
- **The note signature carries the age AS RENDERED, never the stamp.** The stamp never changes, so a
  signature built on it would hold `12 min ago` on the card for the rest of the session. Same trap
  as the job cards' elapsed clock, reached from the other direction, and it was written wrong first.
- **`setNote` does not broadcast when nothing moved**, the rule `applyLiveToTickets` set: a session
  list pushed for an identical note rebuilds every tab strip in both windows for no difference.

- **Card positions and the board mode itself are renderer-only and ephemeral.** Sessions die with the
  app, so positions keyed by session id have nothing to outlive. A reopened agent is a new session
  id, so it takes a default place too. The mode is not persisted either,
  unlike `terminalColumns`: which surface you happen to be looking at is not a preference, and
  coming back after a restart to a board with no terminals in sight is a launch that looks broken.
- **The Jira searches include what is already done, and used not to.** The exclusion existed for a
  list, where a sprint carries its finished work for its whole length and that pile pushed today's
  rows off the visible part of a strip. A board gives Done a column of its own, read or ignored at a
  glance. The cost is volume: `MAX_RESULTS` went from 60 to 100, which is the ceiling a single Jira
  Cloud search accepts, and there is **no pagination here**, so a view that comes back exactly full
  is flagged `truncated` and its count is shown as `100+`. A count that is really a ceiling,
  presented as a total, is a wrong answer given confidently.
- **The three known stages are always drawn, `unknown` only when it holds something.** A column that
  disappears when it empties takes the board's shape with it, and "nothing is in progress" is an
  answer worth seeing. An uncategorised status is rare, so a permanent empty column for it would be
  noise, but the issue must never be dropped: an issue on no column is a real ticket hidden from a
  board read as the whole picture. Same rule as a session with no tab, different surface, and
  `boardColumns` is tested on exactly that.
- **Dropping a card writes to Jira immediately, with no confirmation.** An explicit decision, taken
  knowing the cost: an accidental drag moves a real ticket that the whole team sees, and nothing in
  this app undoes it. What limits the damage is that `transitionTo` can only pick from the moves
  **Jira itself offered for that issue, read at drop time**, so an illegal move is refused here
  rather than attempted; a drop on the column the card came from is a no-op; and the `unknown` column
  accepts nothing, there being no transition into "no category".
- **The drag payload is the whole issue, in a custom MIME type.** A module-level "currently dragging"
  variable is the obvious way and it breaks: this panel is rebuilt whole on every poll, so a refresh
  landing mid-drag clears it and the drop does nothing. `text/plain` would work and is worse, since
  dragging a card onto any text field would paste a ticket key. The issue travels whole rather than
  by key for the same poll reason: a key looked up in a list captured at render time can miss.
- **Removing the table's `.issue` rules also unbound them from the settings window.** `.issue` is
  used there too, for the problems listed under a rail entry (`settings-entry__issues`), and it was
  silently inheriting a four-column grid and a pointer cursor from a Jira row. If a `.issue` rule
  comes back, check both windows.
- **Colour in the settings window is spent on "not yet true" and nowhere else**: unsaved, invalid, a
  broken path, a missing token, and the current rail entry. Everything else is greyscale. A connected
  Jira is stated in plain text, not painted green — naming the host already says it is connected.
- **The action rows are a table.** The four column headings are written once, on the first row; the
  rows below keep their `<label>` text for the accessible name and hide it with `.visually-hidden`.
  `select` and `input` are given the same explicit height for the same reason: a native select is two
  pixels taller, which is invisible alone and obvious in a column of four labels.

## Terminal

- **A terminal session does not belong to a project.** `TerminalManager` is keyed by `TerminalId`.
  Going back to one key per project would make it impossible to keep a shell open while a server runs,
  which is the normal case.
- **The `Terminal` button and clicking the row are not the same gesture**, and that distinction is the
  point: the row always returns to the repository's single shell, the button opens **a new tab** in its
  folder on every click. The button therefore goes through `openShell` and not `openProjectShell`,
  which leaves those tabs without a `projectId`: invisible to the row's reuse lookup, and never closed
  by `reconcile`. The button was removed once as redundant with the click, which it was not: that
  reading removed the only way to open a second shell on the same repository.
- **Three controls open a terminal in a repository, and they are deliberately identical**: the
  `Terminal` button in the table, the icon in the PR list, and the one in the Git tab's repository
  column. Same gesture, therefore same glyph: `TERMINAL_ICON` lives in `renderer/ui/icons.ts`, which
  exists only for icons with more than one consumer (the sync arrows stay in `git-panel.ts`, the
  chevron in `terminal-pane.ts`). Two copies of a path end up as two slightly different glyphs for the
  same action, and an icon is worth precisely what it is recognised for before being read. Both icons
  go through `createIconButton`, whose `label` parameter is **mandatory**: an icon alone says nothing
  to a screen reader, and making the name optional would guarantee the next icon has none. The PR list
  said `Terminal` in words until then; it was the widest thing on the row after the title, to state
  what the whole app already implies.
- **`.icon-button--row` carries the icon controls of a list row** (reduced size, discreet until their
  row is hovered). One rule for both lists: they were two identical blocks differing only by an opacity
  nobody had chosen, which is exactly how two controls doing the same thing stop looking alike.
- **Clicking a row opens the repository shell, and reuses it.** The gesture is far too easy to trigger
  to stack a tab per click. A repository shell therefore carries a `projectId` **and** no `actionId`:
  any code walking those two fields must accept that pair. The closing rule lives in `isUnreachable`,
  pure and tested, precisely because this case is where it goes wrong.
- **A click on a control must not reach the row** (`closest('button, input, …')`). Without that, a
  click on an action runs it *and* opens a shell, and the rename double-click opens a terminal that
  steals focus from the field that has just appeared.
- **A pane is a GROUP of tabs, not a session.** `TerminalGroup = { tabs, active }`. Before, a pane *was*
  a session and the tab bar was a single one above the whole surface: splitting divided the **view**
  while the bar kept listing every session in the app, which gave two windows under one bar. A split
  now yields a complete terminal, tabs included, and moving a tab from one pane to another is just a
  move between groups. Two invariants carry all of it: **a group is never empty** and **a session is in
  exactly one group**. They are enforced in a single place, `normalizeGroups`.
- **`shared/terminal-groups.ts` is shared on purpose.** The renderer computes a layout, the main
  process validates the same shape with the same functions. Two implementations of "is this layout
  sound" would end up disagreeing, and the consequence (a blank pane, a session with no tab) is
  invisible until you hit it.
- **An orphaned session is adopted, never dropped.** `normalizeGroups` attaches to the last group any
  live session no group mentions. That is the dangerous failure: with no tab anywhere, a process runs
  with nothing to show it or stop it. It is also what makes a freshly launched tab visible before the
  renderer has said where it wanted it.
- **Never detach an xterm terminal from the DOM.** `open()` returns early when the terminal already has
  an element: detaching it leaves it alive but invisible forever. One permanent container per session,
  and `hidden` is toggled. That is also why the surface is a **grid** and why strips, views and
  splitters are all direct children of the surface, placed on **explicit grid lines**
  (`paneColumnLine`, `columnSplitterLine`, `stripRowLine`, `viewRowLine`, `rowSplitterLine`, pure and
  tested). A strip that wrapped its view would force an xterm to be moved when its tab changes pane,
  and therefore killed. Zooming a pane and rearranging the grid are both done by rewriting grid
  lines, never by moving a node.
- **The pane layout is ONE number: `columns`.** `PANE_COLUMNS_AUTO` (0) means one row however many
  panes there are, which is what this app did before the grid; 1 to `PANE_COLUMNS_MAX` (3) fix the
  column count and the rows follow from the pane count (`paneGrid`). Still not a nested tree, and for
  the same reason as before: a pane's position follows from its index, which keeps the arithmetic
  pure and testable.
- **Picking a column count SPREADS the tabs, one session per pane.** Without it the picker is inert
  and correctly so: a pane is a group of tabs, every session opens into the focused pane, so a
  surface left alone holds exactly one pane and `paneGrid` resolves any column count to 1. That is
  how the grid shipped first, and it looked broken while behaving as written. `spreadTabs` runs
  **only when a shape is explicitly picked**, never at boot and never on a poll, because it undoes a
  grouping built by dragging tabs together; the way back is the pane menu's "Merge into a single
  pane".
- **The Agents tab was removed on request (2026-10-22), unused.** It listed the agent sessions and
  read, off disk, the instruction files and Claude Code memory each one starts with
  (`agent-context.ts`, `claudeProjectKey`). What it relied on stays: `SessionAgent`, recorded at the
  spawn, still feeds the board and the sessions restored at launch.
- **`SessionAgent` is captured at the spawn and never re-read.** Both the model and the profile can
  be changed in the settings while a session runs, so a panel re-reading them would describe the
  NEXT handoff as though it were this one.
- **An agent session is declared by its caller, never sniffed from the command line.** An action can
  run anything, and matching on the word `claude` would classify `git log --grep claude` as a coding
  agent. Two callers set it today: the ticket handoff and the feedback pass.
- **The activity panel groups sessions by how loudly they ask for you**, and `attention` is the
  HONEST version of Dorothy's "Needs Attention", not a copy. That panel lists agents waiting for an
  answer, which its host learns from Claude Code's hooks; here a session waiting for you and one
  that has finished are both silence. So the group is built from what can be established: a process
  that ended with a non-zero code **nobody asked for**, and a dev server whose project is in
  `lint-error`, `build-error` or `crashed`. `stoppedOnPurpose` is what keeps a cancelled build out
  of it, killing a process being a non-zero exit like any other.
- **`exitCode` and `stoppedOnPurpose` are published on `TerminalSession`.** The main process always
  knew both and kept them; they are the only "something needs you" signal this app can state for a
  session that is not a dev server. The phase is read for a `server` session **only**: a task or a
  shell shares its project's row and has nothing to do with what `ng serve` is up to.
- **The panel sits UNDER the board toolbar, not beside it.** Both are anchored to the same corner, so
  at the same `top` the panel covered the toolbar whole, the button that leaves the board included.
  Third variant of the same failure in this feature, and the reason the offset is a named decision
  rather than a number.
- **The surface controls follow whichever surface is on screen**, through `placeSurfaceControls`.
  They are ONE element, moved and never copied, so the routing has to be decided in a single place:
  they ride in the first pane's tab strip in grid mode and in the board's own toolbar in board mode.
  Getting this wrong has a specific and nasty shape, and it shipped once: board mode hides every
  strip, so controls left in a strip take the toggle that LEAVES the board with them, and the board
  becomes a room with no door. The pane is told to let go before the board takes them, or the next
  repaint of the strips pulls the element straight back out.
- **Nothing re-renders while a card is being dragged on the board.** The board repaints on the poll
  and on a once-a-second tick that ages `working` into `quiet`, and a repaint rebuilds every card:
  the one under the pointer is destroyed, its pointer capture dies with it, and the drag stops
  mid-gesture with the button still down. `carrying` holds repaints off, and the drag forces one on
  release. Same invariant the tab strip carries, reached from a different direction.
- **The board skips a repaint that would draw the same pixels.** `signature()` covers everything a
  card shows, the activity included, since that is the one field that changes with the clock rather
  than with an event. Without it the tick rebuilt every card every second, dropping text selections
  and flickering whatever was hovered.
- **No pane is ever hidden to make the grid fit, and this is the rule not to relax.** The preset
  systems this was modelled on (Dorothy, and its Orkestra fork) fix both axes, which gives every
  preset a maximum panel count and forces the panes past it out of sight. Here that would hide a
  **session**, which is exactly the state `normalizeGroups` exists to make impossible: a session in
  no group has no tab anywhere, so its process runs unreachable and unkillable. The grid grows
  downwards instead. If a future preset needs a fixed row count, it has to answer this first.
- **The last pane of a short row stretches to the end of it** (`panePlacement`), and a column divider
  that falls inside that stretch stops above the last row. Both exist to avoid an empty cell, which
  is a rectangle with no gesture in it and reads as a pane that failed to open.
- **The two axes have different track patterns**, which is the off-by-one to watch. A column is one
  `fr` track plus its divider, so it repeats every 2 lines; a row is `auto` for the strip, `fr` for
  the view, then its divider, so it repeats every 3.
- **`PaneDirection` is now only a gesture.** "Split right" and "split down" no longer set an axis:
  where a new pane lands is the grid's business. They still flip between `PANE_COLUMNS_AUTO` and
  `1` (`afterSplit`), which reproduces the old pair exactly, and they are **ignored** once a fixed
  grid is picked. Rearranging the whole surface because somebody chose one menu entry over the other
  would undo a choice they made deliberately.
- **Zoom is on `Alt+Shift+Z`, never on `Escape`.** A terminal owns that key: it leaves insert mode in
  vim and it is how Claude Code interrupts itself, printed on screen a few lines under the strip. A
  surface-level `Escape` listener would have to swallow it before xterm sees it. The zoom is held as
  a **session id** and not a group index, an index shifting when a pane closes.
- **`terminalColumns` is a setting, the layout is not.** Which panes exist is a fact about the
  sessions running right now, which die with the app; how many columns to arrange them in is a
  preference. It therefore crosses both settings lists (`sanitizeSettings` **and** `asPatch`) and
  sits in `LOCAL_ONLY_KEYS`, being written by the dashboard's own header.
- **A pane carries ONE fact in colour: which one the keyboard is in.** The view's frame says it,
  and the strip's bottom border is a plain hairline. That border used to carry the project's
  first tag colour, and the tabs used to carry tag dots beside them; both went on 2026-09-25, on
  request. The reason they had been there is the reason they stopped being worth it: they answer
  "which stack is this line", which is a question a LIST of projects raises and a single terminal
  you are already looking at does not. The accent had gone unnoticed for versions and only became
  visible once rules started opening project-bound agent tabs.
- **The pane no longer knows about the tag palette at all.** `setTagPalette`, `paintStripProject`
  and `primaryTagColor` went with the accent rather than staying as plumbing nothing reads. The
  dots themselves stay in `tags.ts` and in their three other callers, the pull request, Git and
  worktree rows, which are lists of projects and are what they were built for.
- **Focus used to live on the strip's bottom border**, which is why it moved to the view's frame:
  a project colour and a focus ring on one border means the loser is whichever one the reader did
  not think to look for. The border is free again now, and putting anything back on it would be
  re-running that mistake.
- **The layout lives in the main process, and it IS the tab order.** There are no longer two
  authorities: the `terminal:reorder` channel and the `Map` insertion order are gone, a tab is where
  its group says it is. The renderer computes the whole structure and sends it, the main process
  validates and rebroadcasts it; `syncLayout` realigns it when a session is born or dies.
- **Clicking a tab shows it in ITS pane**, replacing and shrinking nothing: with one bar per pane, the
  gesture cannot mean anything else. It was the opposite before (the tab took the focused pane's
  place), and that rule no longer has a reason to exist.
- **Closing a pane does not kill its terminals**: its tabs move to the neighbouring pane. A terminal's
  view and its life are two different things; a click in a context menu must not be able to stop a dev
  server.
- **`moveTab` takes the neighbour, not an index.** `before` is the tab to land in front of, read from
  the list **with the dragged tab removed**. An index computed on a list that still contains the
  dragged tab aims one slot too early as soon as you move to the right: that was the bug the old
  `reorderIds` already had, and naming the neighbour makes it impossible.
- **A drop on the strip itself, outside the tabs, appends to the end of that pane.** That is what makes
  an almost empty strip a valid target, and the gesture for "put this terminal in *that* pane" when you
  are aiming at the pane and not at a position.
- **Every visible pane needs its own `fit`.** With a split, each pty has its own geometry: adjusting
  only one would leave the others wrapping their output at the wrong width.
- **Shortcuts are bound on `document` in the capture phase**, otherwise the focused xterm swallows
  them. Pane gestures use `Alt+Shift` plus a letter, never a digit (Swiss French keyboard), and every
  repeated keydown is refused. The app-wide additions follow the same rule: `Ctrl+N` opens the
  configured agent, `Ctrl+G` switches Tabs/Cards, and `Ctrl+Shift+N` opens the default terminal
  (swapped on 2026-09-28, on request: the agent is what gets opened most). `Ctrl+Shift+G` creates a
  board group (Julio's request, 2026-11-30), paired with `Ctrl+G` the way `Ctrl+Shift+N` is with
  `Ctrl+N`: it holds the card previewed in the sidebar, the card menu's **New group**, or is empty
  without one, the toolbar's button. In Tabs it is declined, not prevented, so it reaches the shell,
  like `Ctrl+B` with no note to toggle: frames exist on the canvas only.
- **Copy and paste: returning `false` from `attachCustomKeyEventHandler` is not enough.** It only
  prevents xterm's own handling of the key, not the browser's default action: without
  `event.preventDefault()`, the `Ctrl+V` keydown still fires the native `paste` event on xterm's hidden
  textarea, which xterm also listens to, and the text was pasted twice. The decision (copy only when
  there is a selection, `Ctrl+C` stays SIGINT otherwise, AltGr guard) lives in `decideTerminalKey`,
  pure and tested; the pane's context menu goes through the same `copySelection` / `pasteInto` as the
  shortcut.
- ⚠️ **A key the app handled never reaches the pty.** The app chords (`Ctrl+B/N/G`, the `Alt+Shift`
  pane gestures) are caught on `document` in the capture phase and only call `preventDefault`, and
  xterm 6 does not read it: `_keyDown` consults the custom key handler and nothing else. Until
  2026-10-07, `Ctrl+B` toggled the note **and** sent `^B` to the program, which a full-screen editor
  acts on. `decideTerminalKey` now answers `consumed` for a prevented keydown. A chord the app
  declines is not prevented (the note toggle with nothing to toggle), so it still reaches the shell.
- **Rendering goes through the WebGL addon**, not the default DOM renderer. The DOM under Chromium's
  GPU compositing left frozen glyphs on screen while scrolling (seen for real); the WebGL canvas is
  repainted whole, so nothing can stay behind. Three rules, each one paid for: the addon is loaded from
  `fitVisible` and **never in `ensure()`**, because a view can be created for a background tab (`write`
  accumulates the history of hidden sessions) and a WebGL canvas initialised under `display: none` is
  born with a wrong geometry that resurfaces as frozen glyphs outside the grid once shown. Every `fit`
  is followed by a full `term.refresh`, since a resize only repaints the new grid and not what the old
  one left around it. And `onContextLoss` disposes the addon (Chromium caps the number of live WebGL
  contexts per page and evicts the oldest): xterm falls back to the DOM renderer on its own, and the
  `failed` state avoids reloading a context that would be evicted again.
- **xterm has to know it is talking to ConPTY** (`windowsPty`, fed by `terminalCompat` in the
  bootstrap). Without it, xterm assumes a Unix pty and **redoes the reflow** of its buffer on every
  resize, while ConPTY reflows and reprints from the console buffer it owns: two owners rewrite the
  same lines from different origins, and the loser leaves characters behind. That is what the "ghost
  letters" seen with a full-screen TUI were. The build number is not decorative, xterm changes
  behaviour at 21376: `parseWindowsBuild` rejects a `0` build rather than guessing, a wrong number
  being worse than no number.
- **`rescaleOverlappingGlyphs: true`.** A character of ambiguous width (`⎿`, `●`, the box-drawing
  lines, the spinner of a Claude Code session) is one cell wide for the font but paints wider. Under
  WebGL only cells marked dirty are repainted, so pixels spilled into a cell nobody touched this frame
  stay on screen. A WebGL-only option, which is exactly our case.
- **No `convertEol`.** It makes a lone `\n` also return the carriage: that is a fix for output piped
  in directly, not for pty output where the line endings are already the ones the program intended.
  Left on, a lone line feed emitted to move down **while keeping the column** (what a TUI redrawing a
  frame in place does) brought the cursor back to column 0: the redraw restarted in the wrong place and
  never covered the tail of the previous frame.
- **The pty is only told when the geometry really changed.** `fitVisible` runs on every render: tab
  change, pane focus, and once per `pointermove` while dragging a splitter. A
  resize to the same size is not free on Windows (ConPTY reprints the screen it holds) and a
  full-screen TUI answers each one by redrawing its whole frame. `View.sent` remembers the last
  announced size; the comparison costs nothing and removes every redundant resize.
- **Clearing is both ends or neither.** `pty.clear()` is a no-op everywhere except on ConPTY, and on
  ConPTY that is the whole point: it keeps its own copy of the screen and reprints it at the next
  repaint it decides, so clearing on the xterm side alone put back the text you had just removed. The
  retained buffer goes with it, otherwise a renderer restart would replay what was cleared.
- **"Close tabs to the right" stops at the pane boundary.** `tabsAfter` only looks at the group of the
  target tab, because with one tab bar per pane, "to the right of this tab" is a statement about *that*
  bar: sweeping up a neighbouring pane's tabs would let a tidying gesture reach a pane nobody was
  looking at. And non-closable tabs are **skipped, not refused**: the count in the label is the number
  that will actually go, and the tooltip says what stays. A menu item promising four closes and doing
  three is a menu you stop believing.
- **`Alt+Shift+W` closes the tab, `Ctrl+Alt+W` closes the pane**, swapped on request in 4.4.0: the
  everyday gesture sits on the everyday chord. `Ctrl+Alt+W` remains the one accepted exception to the
  "no `Ctrl+Alt`" rule, and it holds for that key only: `W` carries no AltGr character on the Swiss
  French layout, so the combination types nothing and there is nothing to mask. It is compared on
  `event.code` and not `event.key` precisely because the assumption is about the **physical** key:
  under a chord some layouts do map, `key` becomes the composed character and the comparison would
  silently stop matching. Any future `Ctrl+Alt` chord must be checked against the layout the same
  way, or it eats a character somebody actually types.
- **A shortcut never closes a non-closable tab.** `Alt+Shift+W` returns silently on a running server,
  just as its tab silently has no cross: `closable` is derived for that, and `Stop` remains the
  deliberate gesture. A shortcut able to kill a build out of habit is exactly what this rule prevents.
- **"Close the tab" shows `Alt+Shift+W` in the menu itself** (Julio's request, 2026-11-30: he did not
  know the chord existed). A menu entry's `hint` is a `title`, seen only on hover, so `MenuItem` has a
  `shortcut`, drawn at the right of the entry like a native menu. The card's right-click menu is the
  tab's (`openSessionMenu`), so both show it. The `hint` still says the chord closes the **active**
  tab, which on the board is not always the card right-clicked.
- **The surface is never left empty.** Closing the last session used to leave the app dead: the session
  closed, but with zero groups every strip is hidden, and the "+" that could open a new tab lives in
  the strip. The bootstrap rule ("open a shell when there is none") therefore also runs on every
  sessions push: whatever gesture empties the surface, the default shell comes back. One
  `openDefaultShell` for both callers, or the two fallbacks would drift.
- **Nothing redraws under a tab rename.** The double-click that starts a rename on an inactive tab is
  preceded by a click that activates it, and the layout broadcast coming back rebuilt the strip mid-
  edit: the focused input was destroyed and its blur committed the rename before a letter was typed.
  `renderStrips` returns while the rename input is live (checked on the DOM, since entering rename mode
  goes through that very method to build the input), and a rename whose session died is dropped. The
  field's focus is a **microtask**, not a `requestAnimationFrame`: an animation frame is throttled in
  an occluded window and loses the race against the broadcast.
- **URLs printed in a tab are clickable, through our own handler.** `@xterm/addon-web-links` is loaded
  in `ensure()` and not from `fitVisible` like the WebGL addon: it registers a link provider and reads
  nothing about the geometry, so a background tab is a fine place to be born. The handler is **ours**
  rather than the addon's default, which calls `window.open`. That would work by accident, `window.ts`
  turning a web window-open request into a `shell.openExternal`, and it would be the only place in the
  app where a URL reaches the browser without passing the main process's `http(s)` check, and a pty
  prints whatever a program sends it, `file://` and `vscode://` included, so the check is the point. It goes
  through `onOpenLink`, a callback like every other side effect of this pane, and calls
  `event.preventDefault()` so the click does not also land on xterm's own mouse handling and start a
  selection under the link that was just followed. The addon is pinned to the `0.12.x` line, which uses
  only `registerLinkProvider`: verified against the published code, because the `0.13.0-beta` line is
  the one that tracks xterm 6 and a beta has no place in a dependency list here.
- **OSC 8 hyperlinks go through the same handler, set as the `Terminal`'s `linkHandler`.** They are
  not the addon's: xterm detects them itself, and Claude Code prints its links that way. Without a
  `linkHandler`, xterm's default asks `confirm()`, then calls `window.open()` **with no URL** and sets
  the address on the new window afterwards, so `setWindowOpenHandler` only saw `about:blank` and
  Windows answered that no app opens an `about` link (Julio's report, 2026-11-27, reproduced in the
  dev build over CDP before the fix). `allowNonHttpProtocols` stays off, so xterm drops a `file://`
  or `vscode://` OSC 8 link before underlining it. The window-open handlers of `window.ts` and
  `settings-window.ts` now follow `http(s)` only, like the editor's, so a stray `about:blank` never
  reaches Windows again.
- **Git Bash is launched with `-i`**, otherwise aliases do not exist in the tab.
- **Profiles are probed on disk** before being offered: a menu entry that fails on click is worse than
  no entry.
- **Renderer logs are forwarded to the main process** (`console-message` in `window.ts`). Without that,
  a renderer exception is invisible from the terminal that launched the app.
- **`closable` is derived, never stored.** A `commit` tab is closable even while running, a shell
  always, a dev server only once stopped (`Stop` remains the deliberate gesture). The first version made
  every project tab permanent, which left a finished `commit` stuck in the bar with no way to close it.
- **The bootstrap returns the live sessions.** The renderer restarts without the main process on every
  hot reload: without this, the tab bar came back empty and the startup shell was reopened every time,
  stacking identical tabs.
- **Renaming a tab sets `renamed`**, which stops a relaunch of the command from overwriting the chosen
  name.
- **No render during a drag.** Replacing the dragged element mid-gesture cancels the drag in Chromium:
  the insertion marker is a class placed on the live nodes, and the bar is only rebuilt once the new
  order comes back from the main process. That is also what makes the display authoritative rather than
  optimistic.
- **The insertion marker is a `box-shadow`, never a border**: a border would change the tab's box and
  shift the whole bar on every `dragover`, which makes the tabs look like they are fleeing the cursor.
- **Changing the font size redoes the `fit`.** The cell size changes, so the number of columns and rows
  changes too: a pty left on the old geometry wraps its output at the wrong width. The bounds live in
  `TERMINAL_FONT_SIZE` (`contracts.ts`), read by the store's clamp, the settings field and the pane's
  fallback, and the store applies them even to a hand-edited file. An unreadable value would otherwise
  have to be fixed in a settings window that has become unreadable.
- **`settings:update` broadcasts, except for the keys in `LOCAL_ONLY_KEYS`.** Those keys are born in
  the dashboard and are written on every splitter release or tab change; sending them back would rebuild
  the table and the terminal in the middle of the gesture. Everything else can come from the settings
  window and must arrive.
- **`asPatch` lives in `store/settings-patch.ts`, not in `ipc.ts`**, because `ipc.ts` imports Electron
  at module level and a test would then require it too. Its list is **the** list of keys the renderer
  may write, and a key missing from it fails in total silence: `pullsHeight`, `jiraHeight` and
  `activeStrip` had been missing since V2 while `renderer/main.ts` was sending them, so tab heights and
  the active tab did not survive a restart. Hence `test/settings-patch.test.ts`, which locks the list in
  both directions.
- **The table does not redraw during an inline edit.** It refreshes on every git cycle, so a refresh in
  the middle of typing would wipe the field.

## Configurable actions

- **An action is configuration, not code.** `Run` and `Commit` no longer exist as hardcoded buttons:
  the list lives in `settings.json` per project, and `defaultActions()` only serves the seeding. Do not
  reintroduce a wired button in `project-table.ts`.
- **At most one `server` action per project.** A row carries a single server state; two `server`
  actions would mean two processes writing the same phase, and the last one to print would win. The
  invariant is held in three places: the store's sanitisation demotes the extras, the role selector
  demotes the previous holder, and `validateActions` reports an `error`.
- **The role decides all the behaviour**, not the name: `server` drives the row's state, is replaced by
  `Stop` while it runs, its tab is not closable and its output is parsed. `task` touches nothing and its
  tab is closable at any time.
- **An action's id never changes.** It is derived from the label at creation time and keys the tab:
  re-deriving it on a rename would orphan the process launched from that very button.
- **The command is passed as a single argument** to the shell (`-ic`, `/c`, `-Command`). Splitting it on
  spaces would break the first quoted path or the first `&&` the user wrote.
- **`Run` is seeded on `cmd`, `Commit` on Git Bash**, and that is not cosmetic: a pty does not resolve
  `.cmd` shims (so a bare `npm` fails) and bash expands no alias when non-interactive (so `commit` does
  not exist without `-ic`). See `resolveActionCommand`.
- **`Run` is a RESTART, `Stop` is unchanged.** Clicking `Run` on a `server` action stops the process
  that is still alive, **waits for it to exit**, then relaunches. The previous rule ("already running:
  I hand back the tab and launch nothing") looked harmless and did the opposite: in any state where the
  row and the sessions contradicted each other, `Run` was displayed and did **nothing at all**, with no
  way for the user to tell "nothing to do" from "this is broken". A restart always does something
  observable, and it *repairs* that contradiction instead of suffering it. Corollary: `canStart` is gone
  from the renderer and the button is never disabled any more. Its tooltip used to blame a "server
  outside the dashboard", a leftover of the removed port probe, and wrong in the state that actually
  reached it. As long as a process runs the button stays `Stop`, so stopping by hand is always possible:
  `canStop` is the one that does not change.
- **A running `task` is never restarted**, only a `server` is. `Commit` triggers husky and lint-staged
  for half a minute: a second click must not kill a commit in flight. The rule lives in `decideRerun`,
  pure and tested, because it has three branches and two of them look alike.
- **The wait before relaunching is not decorative.** `taskkill /T /F` is a *request* that returns well
  before the tree has fallen: relaunching immediately would race the new dev server against the port the
  old one still holds, and the failure would talk about `address in use` for a reason foreign to the
  user's code. Bounded to 8 s anyway (`RESTART_EXIT_TIMEOUT_MS`): a process refusing to die must not
  freeze the button.
- **A pty exit is only reported if the manager still owns the session.** Without that guard in `onExit`,
  the exit of an already removed session described the **old** process while landing on the new one's row
  (`markExited` is keyed by project): the row went `crashed` on top of a perfectly live server, and from
  that state `Run` was displayed, enabled, and permanently inert. The window is real, not theoretical:
  `close()` removes the entry right after requesting the `taskkill`, and a restart removes it on purpose.
  Reproduced by a test driving a real pty (`test/terminal-manager.test.ts`, "exit reporting"), verified
  red without the guard.
- **`Stop` is requested per project, never per terminal.** `stopProjectServer` resolves the session in
  the main process, the only side holding both the sessions and the roles. When the renderer did that
  work (find the `server` action, then the session carrying its id), both hops returned `undefined`
  without a word as soon as the two sides diverged: `Stop` became a dead button. The return value is a
  boolean on purpose, so that "nothing to stop" shows up in the logs.
- **A session always runs with a button able to stop it.** `TerminalManager.reconcile` closes the tabs a
  configuration change makes unreachable: project gone, action gone, or an action launched as `server`
  that no longer is (the row then shows neither `Run` nor `Stop`, and the port would stay held). The rule
  lives in the manager because the role at launch time lives there too.
- **`npm run dev` uses `--watch`.** Without that flag, `electron-vite` hot-reloads the renderer but
  **not** the main process: you end up with a fresh renderer talking to a stale main. That is exactly what
  made `Stop` look broken after the move from `command` to `actionId`: Run worked by luck, Stop found
  nothing any more. Do not remove the flag.
- **The port and the kind are inferred from the `server` action's command**, no longer from a
  `startScript` field. `scriptNameOf` follows an `npm run <x>` into the manifest; any other command is
  interpreted as written. Reintroducing a `startScript` would recreate two places able to contradict each
  other.

## Pull requests tab

- **The top strip has six tabs, and the terminal does not depend on them.** Only the strip's content
  changes; a tab that stole the terminal's space would go against everything else in this app. Adding a
  view means an entry in `STRIP_TABS`, two elements in `index.html`, and a height in `AppSettings`, and
  that height must be added to `asPatch` **and** to `LOCAL_ONLY_KEYS`, or it is dropped in silence (see
  the note on `settings-patch.ts`). The tab's own name has to pass **two** gates as well, `asPatch` and
  `asStrip` in the settings store: `triage` was missing from the second while the first accepted it, so
  every save turned it back into `projects` and the tab was simply never remembered. Both lists are now
  looped over in their tests. A new tab goes at the **end** of the row, whatever its subject: inserting
  it in the middle moves the others under a cursor that has learnt where they are.
- **The folded strip hides its panels by `[role='tabpanel']`, never by a list of classes.** A class that
  sets `display` beats the browser's `[hidden]`, so a folded strip has to hide its panels explicitly.
  The rule used to name `.projects__scroll` and `.pulls`, so the three panels that arrived later with
  their own `display` (`.git`, `.triage`, `.worktrees`) kept painting through the fold while the strip
  shrank around them. A rule extended once per new tab is a rule that gets forgotten, and the symptom
  is silent; the role is already there, because it is what makes the strip a tab list.
- **There is no application title bar any more.** Everything it carried (last refresh, `Refresh`,
  settings, theme) lives in the strip's tab row, which was already a chrome row: two chrome rows
  above a terminal is one too many when the terminal is the subject of the window. The application title
  went with it, the native title bar already saying it. Benefit of the move: that row is the one that
  never collapses, so settings and refresh stay one click away when the strip is folded.
- **The terminal has a chrome row of its own, and it is the one exception to the rule above.** The
  bullet before this one says two chrome rows above a terminal is one too many, and that still holds
  for *application* chrome: refresh, settings, theme and the fold belong to the window and stay in
  the strip tab row. `.terminal__toolbar` carries only controls that act on the **terminal surface
  itself**, the pane arrangement and the board toggle, and it earns its twenty-four pixels by being
  next to what it acts on. They spent a version up in the application row and the distance was the
  complaint: the panes are at the bottom of the window, so every gesture on them began with a trip to
  the opposite edge. Anything that is not about the surface does not go here.
- **`pane-resizer.ts` survived the removal untouched**: it measures the distance from `#projects-pane`
  to the top of the viewport with `getBoundingClientRect` at the moment it needs it, never from a
  constant. The panel simply starts higher. Do not introduce a hardcoded header height there, that is
  precisely what would have broken here.
- **Every tab's content sits in the same box.** A raised surface inside a hairline, inset from the
  strip's edge, which for six versions was the projects table's alone while the other six panels
  painted onto the window background with some padding: side by side, one read as a panel and the
  rest read as text loose on the page. One rule on `.projects [role='tabpanel']`, selected by the
  role and **not** by listing the classes, for the reason the fold rule already records: a list has
  to be extended every time a tab is added, it was forgotten once, and the symptom is silent. It
  sets no `display`, so each panel stays the grid or flex column it is, and it stops at the strip:
  the terminal below carries its own frames, and a box around the panes would be a second border
  around every xterm.
- **The strip folds down to its tab row** (`stripCollapsed`, a button and `Alt+Shift+A`), to work in the
  terminal without losing sight of anything. **The tab row itself never folds**: a control that hides
  itself leaves no way back. An accepted and intended corollary: clicking a tab while folded unfolds,
  because that is the natural gesture for "show me that". **Clicking the open tab folds the strip**, and
  unfolds it once folded, on Julio's request (2026-11-04), the gesture of an editor's side bar. Only a
  click does it (`StripTabs.click` → `onReselect`): `select` is also called by code that wants a tab
  shown, and folding there would hide the tab it was asked to show. Folding must **clear** the inline height set by
  `attachPaneResizer` (a class does not beat an inline style), unfolding sets it again through the
  resizer so it goes through the same clamping, and the splitter is hidden in between: dragging it would
  write a height across the fold.
- **Double-clicking the tab row also folds**, like a double-click on a title bar. It goes through
  `hitsInteractive`, and that is not a detail: without the guard, double-clicking "Jira" would select
  that tab **and** fold the panel you were asking to see. The chevron stays: the double-click is the
  gesture you find once you know the app, not the one that has to be discoverable.
- **Each tab has its own height** (`projectsHeight`, `pullsHeight`): a four-row table and a
  master-detail list do not have the same needs. `attachPaneResizer` returns a `setHeight` so the tab
  change applies the right one, without duplicating the clamping elsewhere.
- **A `display` set by a class overrides the browser's `[hidden]`.** `.pulls` is `display: grid`, so an
  explicit `.pulls[hidden] { display: none }` was needed: without it the two views stacked on screen.
  Same trap as `.terminal__view`.
- **Clicking a PR row opens the PR in the browser**, and the repository terminal has its own button. The
  two gestures were the other way round until use settled it: faced with a list of pull requests, the
  reflex is to go read the PR, and the terminal is the deliberate gesture. The `hitsInteractive` guard is
  what stops the button from also opening the browser as it leaves the row.
- **The Jira tab's "Open <KEY>" button points at `/browse/<KEY>`**, never at a `/jira/software/...`
  path. A board path needs two things the app does not have: the numeric board id *and* the project's
  style. Verified on a real site: a team-managed project (`style: next-gen`) has its boards under
  `/jira/software/projects/...` while a company-managed one uses `/jira/software/c/projects/...`.
  Guessing between the two would 404 half the time. `/browse/<KEY>` is the one form Jira Cloud resolves
  for every project type. Pinned by a test so nobody "improves" it into a board path.
- **Repositories are derived from the projects** through `git remote get-url origin` (`readRemoteSlug`),
  with a `followPulls` checkbox per project. No second list to keep up to date; accepted corollary, a
  repository you have not cloned cannot be followed.
- **A single `gh pr list` call per repository**, with the "mine" filter applied locally on the `login`
  fields. Filtering on GitHub's side would have cost two calls per repository, its search syntax being
  unable to express that `OR`. The full payload is therefore in the main process, and that is **exactly**
  what made the second sub-view free: do not reintroduce a GitHub-side filter for either of them.
- **Two sub-tabs, `Mine` and `All`**, rather than one widened filter: the two counts
  differ, so a single list would have to choose which one to show in the repository column, and that
  count is the at-a-glance answer the tab exists to give. Both counts therefore sit **on the sub-tabs**,
  because "0 mine / 3 total" answers "is this repository quiet, or am I just not in it?" without
  changing view. The column's count is **every open PR, whatever the sub-view** (on Julio's request,
  2026-11-17): it followed the active sub-view until then, so the column could not say how busy a
  repository was while `Mine` was open. Accepted corollary: under `Mine`, the badge can be higher
  than the list beside it, which the sub-tab counts and the empty-list sentence ("out of 3 open")
  already explain. `pullScope` is persisted (so it is in `asPatch` **and** `LOCAL_ONLY_KEYS`, see the
  note on `settings-patch.ts`).
- **`.subtab` was shared by the Git tab and the PR tab**, and keeps its generic name now that only the
  PR tab uses it (the Git tab's views became a graph in 11.0.0). It was `.git__view`, renamed: a class
  named after one panel is a class the next panel copies instead of reusing. Same reason as
  `.icon-button--row`. It lost its `font-weight: 600` on the active tab at the same time, which the
  visual grammar forbids (a label moves when it is clicked).
- **The author is shown as soon as it is not the user**, not only under `All`: a PR waiting for
  your review says "review requested" without saying whose it is, which is the first thing you want to know.
  Hidden when it is yours, for the reason that makes the assignee column disappear under `My
  issues`.
- **Three payload traps, all met for real**: an empty `reviewDecision` means "no review required" and
  is **not** an approval; a review requested from a **team** has no `login` and must be ignored without
  crashing; an empty `statusCheckRollup` is `no-checks`, never `passing`.
- **`PullMonitor` is a separate loop**, its cadence in minutes (`pullsPollSeconds`, 180 s by default).
  It is rebuilt by `reloadProjects` like the projects monitor, because it keys its state and its
  resolved remotes by project.
- **`verdictFor` is shared** with the checks service: two places deciding what "green" means would end
  up disagreeing.
- The polling cadences are not in the UI, like `gitPollSeconds` and `checksPollSeconds`: they are edited
  in `settings.json`.

### Reviewing a pull request

Added on 2026-09-18. The Triage tab's gesture applied to pull requests, with one difference of
nature that shapes everything: the triage writes a local file, this writes on GitHub, under the
user's own identity, on a colleague's work.

- **This is the first write to GitHub in the app, and it goes through one door.** Every other `gh`
  call here is a read, and that was true of the whole application until this shipped. `gh-write.ts`
  is the only module allowed to run a mutating `gh`, for the reason `run-git.ts` is the only door to
  git: "does this touch somebody else's repository?" has to be answerable by an import rather than by
  reading function bodies.
- **The run does not check the pull request out, and that is the shape of the feature.** A throwaway
  `git worktree add --detach` was the obvious reading of the request and is refused: this app has
  never created a worktree, on purpose. The life cycle rules live in the `wt` helper (unlink the
  shared `node_modules` junction **before** removing, prune a stale registration rather than delete
  it), `git-worktrees.ts` only ever reads `git worktree list --porcelain`, and a run killed by its
  timeout, by Stop or by the app quitting would leave a registration nothing here may clean up, ten
  times per run. What a review needs is the patch plus the conventions, and both are readable
  without moving anything.
- **The patch goes IN the prompt, the repository is read-only context.** The dividing line `Generate`
  already draws: letting the run fetch its own diff means granting `Bash`, and a run that can call
  git can call git for things nobody asked for. Accepted and **named in the prompt**: the files on
  disk are at the default branch, not at the pull request's head, so the prompt says the patch is the
  only authority on what changed and forbids contradicting it on the strength of a file read. If
  reviews start being wrong about code already fixed, the fix is a fetch into `refs/oxum-review/<n>`
  plus `git diff --unified=25`, which touches no working tree, and not a worktree.
- **The run reads two trees, through `--add-dir`.** The standards live one level up in the workspace,
  which is where `Work on this` starts; the repository's own conventions live in the repository,
  which is where `Generate` starts. This is the first run needing both, so `runClaude` grew one
  option whose absence adds no flag at all, exactly like `model`: neither existing caller's argv
  changes by a byte, and `addDirArgs` is exported so a test can say so.
- **Looking at the pull request is a separate gesture, and it goes through `wt pr`.** Part of what a
  reviewer who guarantees consistency checks is not in a diff, it is on screen. `Open as a workspace`
  runs the helper's new verb, waits for its exit code, then starts the project's own `server` action
  in that folder on a **free port**, so it does not fight the dev server already running in the main
  checkout. The port is **replaced** in the command and never appended, because two `--port` flags
  make the result depend on which one the CLI keeps; and the port shown is the one the process
  **announced**, since the probe can go stale between the bind and the launch.
- **The one verdict that writes is the one a parse failure cannot reach.** Four verdicts: `approve`
  posts nothing, `comment` posts nothing until clicked, `request-changes` posts, and `unclear`, the
  fallback for an unreadable answer, posts nothing. Reversing that, so a garbled answer fell back to
  the posting verdict, is the only way this feature could block a colleague's merge with nobody
  having chosen it. `comment` was not asked for and earns its place: without a middle rung a model
  told "post only blockers" inflates every nit into one.
- **`Approve` is never automatic and `Request changes` always is, and that asymmetry is the design.**
  The write that unblocks a merge stays a human click; the write that stops one is what the run
  exists for. `Approve` carries no dialog either, on request and rightly: a box answered twenty
  times a day is a reflex, not a decision. Its safety is preconditions a fast click cannot outrun,
  all re-checked in the main process at the moment of the click, and a refusal that **names both
  shas** when the head has moved.
- **A draft and your own pull request are reviewed and never posted to.** Not taste for the second:
  GitHub refuses both `--approve` and `--request-changes` on your own, so posting would surface as
  an API error at the end of a run that cost minutes, and `decideAction` makes that 422 unreachable
  rather than caught. Not taste for the first either: the bot already reviews drafts, and a second
  one requesting changes on work in progress is how a review bot gets muted. Drafts are skipped by
  the selection and **counted**; your own are reviewed, shown, and marked unpostable.
- **Idempotency lives in two places because neither suffices alone.** `posted.headSha` in
  `pull-reviews.json` is what a second run reads; `<!-- review-sha: … -->` at the foot of the posted
  body is what survives that file being deleted, hand-edited or left on another machine. The pull
  request is the only authority on what has actually been said out loud.
- **The marker names a sha and nothing else.** No product name, no tool name, no workspace name: a
  marker that identifies the tool identifies the private workspace it ran from.
- **Nothing the model writes reaches GitHub unscrubbed.** The prompt forbids naming the workspace,
  its paths and its files; `scrubBody` strips absolute paths, `~/…` forms and the workspace basename
  anyway. The prompt is the belt, the pure function is the braces, and only the braces are testable.
  `escapeComments` neutralises **both** halves of an HTML comment, and the opener is the one that
  bites: escaping only `-->` leaves `<!--` free to open a comment nothing closes, so GitHub renders
  the rest of the body, findings and marker included, as nothing at all. A review that posts, looks
  empty to its reader, and still parses correctly here.
- **A review is about one head sha, and one whose head has moved is not shown as current.**
  `headRefOid` rides the `gh pr list` payload the tab already fetches, so the renderer compares
  live-to-stored on every repaint with no round trip; `changedFiles` comes along for the 20-file
  rule. Both cost nothing, the same join the Worktrees tab's `PR checks` column is built on. A stale
  review **loses its `Approve` button entirely** rather than gaining a disabled one, and
  `isReviewCurrent` is false when **either** sha is empty: an unknown sha is never current, and the
  direction to be wrong in is the one that asks for another review.
- **Posting is its own phase, after every verdict is in.** That is what gives Stop a meaning worth
  having: stopping during the reviews posts nothing at all, stopping during the posting stops before
  the next one. Posting each verdict as it landed would leave a cancelled run having already spoken.
- **A timed-out write is `unknown`, not `failed`, and is never retried.** A killed call may have
  reached GitHub; retrying it is how the same blocking review gets posted twice. The row says so in
  words, and the next run resolves it for free by reading the marker back.
- **`gh` writes use `--body-file`, never `--body`**, and the file is **kept** after the post. A
  review body is multi-line by construction and free to contain backticks, quotes and `$(…)`; as
  bytes on disk none of it can be read as an option. `reviewArgs` is exported for the one test that
  asserts the body appears nowhere in the argument list, which is what makes that claim checkable
  rather than a comment. Kept afterwards like a commit message, plus one reason: when a post is
  refused, it is the only surviving copy of a run that cost minutes.
- **`gh api POST /pulls/{n}/reviews`, not `gh pr review`.** Four reasons, all load-bearing: the
  comment and the review state are **one call**, so the half-written state (text posted, merge
  unblocked) cannot exist; `commit_id` pins the review to the sha that was read; the review id comes
  back, and it is the only thing that makes a review dismissable afterwards; and `-F body=@file` puts
  the body through a file.
- **A submitted GitHub review cannot be deleted.** There is no API for it: the text stays in the
  timeline and it is already in everyone's inbox. `dismissReview` does the two calls that are the
  closest thing to an undo, dismissing the state and replacing the body, and they are one function
  because they are useless apart.
- **The Gemini severity is carried through verbatim, never mapped onto a scale of ours.** Only
  `critical` and `medium` have ever been seen on this team's pull requests, and the levels around
  them are not written down anywhere; the run judges the remarks on their merits and the badge is
  shown as decoration. Both spellings of the bot login are matched, with and without `[bot]`:
  matching one returns zero findings and looks **exactly** like a pull request the bot has not
  reached yet. The remarks are read from `GET /pulls/{n}/comments` and **not** from
  `gh pr view --json comments`, which returns issue comments only: reading the wrong collection is
  the single most consequential mistake available here, since it turns a flagged pull request into
  one that looks clean.
- **Clicking a row opens the pull request on GitHub, again, and the review is read on request.**
  From the review's arrival until 2026-10-07 a click selected the row and a permanent third column
  described it, on the grounds that the verdict was now local. Reversed on request: that column was
  340px of "not reviewed yet" for most rows, so it was more column than the tab needed. The review
  is still read here, never lost: `Read the review` in the row's menu opens the column, its `Close`
  puts it away, and it closes by itself when the pull request leaves the list or its review is
  removed. The Triage tab keeps its select-on-click, because there every row has an analysis to
  read.
- **The row's menu carries every review gesture**, which the column used to hold: `Review` (also
  the row's play icon, the same call), `Read the review`, `Open as a workspace`, then `Approve`,
  `Request changes` and `Comment` only on a postable review, `Retract on GitHub` only once posted,
  and `Remove the review from the list`. The three writes are disabled with `writesBlocked` as their
  hint, where the column showed them and let the main process refuse: the reason is known before
  the click. `Request changes` and `Comment` post the review's text, which only the column shows,
  and their hint says so.
- **`Approve without the review` is the reader's own approval, saved the trip to GitHub** (added
  on 2026-10-07, on request). It does not weaken the rule that the write unblocking a merge stays a
  human click: it is one, made on the reader's judgement rather than on a run's. What replaces "the
  review is about this commit" is the head the list showed: the approval is pinned to that sha and
  refused if the pull request has moved since (`decideDirectApprove`), so nobody approves a commit
  they have not had on screen. Offered only where the review-backed `Approve` is not, so the menu
  never holds two approve entries; absent on your own pull request and on a draft. Its body is
  **empty**, so no `review-sha` marker is posted: a later run is not told this head was reviewed by
  the app, because it was not. Nothing is stored either; the list is read again so the review pill
  shows the approval at once.
- **The third column is `.pulls--detail`, added by the renderer while a review is read.** Not a
  change to `.pulls`, which paints the Jira panel too, and not set in the markup any more: without
  it the grid has two tracks, so a hidden column leaves no empty one behind.
- **`reviewWritesEnabled` is off by default**, which is what guarantees that installing an update
  cannot post anything before its owner has said, once, that the feature may exist. Every write path
  reads it and `review-gate.ts` refuses on it first. An empty `readViewerLogin()` disables the whole
  feature for a second reason: an empty login makes every `isAuthor` comparison false, so every pull
  request would look like somebody else's and everything would look postable.
- **The run is bounded, and it names what it left out.** Ten pull requests per run, five per
  repository, a patch cap past which a pull request is **skipped rather than truncated** (half a diff
  produces a confident, specific, wrong remark about code nobody saw), six minutes each,
  twenty-five for the run. Serial and not pooled: this is not a poll, and "which three of the ten
  went out before I pressed Stop" has to have an answer. **Not `singleFlight`**, whose trailing
  re-run would silently run the whole batch, and post, a second time.

## Rules: automations that act on their own

Added on 2026-09-25, after measuring the tab it was asked to imitate. Worth knowing before touching
this: in the app it came from, that tab **schedules nothing on Windows** (launchd, with a crontab
fallback that throws), so what looks like a working feature there is CRUD over a JSON file. Three of
its design choices are deliberately not copied, and each is a rule here.

- **A rule observes a fact that has BECOME TRUE, it does not diff two states.** Diffing needs a
  "before" that a restart loses, and it cannot tell "this became true while I was closed" from "this
  was already true". A condition over the current state plus a ledger of what has been acted on
  gives edge detection and the anti-loop guard with one mechanism instead of two that can disagree.
- ⚠️ **The ledger holds what is STILL true and drops the rest**, which is the half the first draft
  got wrong. A ledger that remembered for ever meant a dev server broke, was fixed, broke again, and
  said nothing the second time. Keeping only what is currently true makes a rule fire once per
  CONTINUOUS period during which its fact holds, which is what "tell me when this happens" means in
  every case here. It also bounds the ledger for free, so the cap that was written first is gone.
  It is rewritten on **every** tick, including one that fires nothing, because a quiet tick is
  exactly when things fall out.
- ⚠️ **...except from a source that has not answered: unobserved is not untrue.** Shipped wrong
  until 14.0.1 and found in use (2026-11-30): the Jira views are empty until their first search
  returns, the project poll ticks the rules seconds after launch, and the empty list wiped the
  `issue-assigned` ledger, so Jira's first answer started one agent per assigned ticket, on tickets
  already being worked in other tabs. A Jira error did the same mid-session. `world.issues` is now
  `null` until every view has answered without error, and `blindTo` keeps what a blind source had
  recorded (Jira as a whole; for pull requests, each repository not read yet or whose poll
  failed). Nothing a blind source holds can fire, and a rule is never armed on one.
- ⚠️ **A rule starts DISARMED.** The first evaluation records what is true and acts on none of it.
  Without that, a rule created on a morning with nine approved pull requests announces all nine.
  `armed` is stored, so this happens once in a rule's life and not once per launch. Editing a rule's
  trigger re-arms it and clears its ledger, in `saveAutomationRules`: what a rule watches decides
  what is true for it, so keeping the old ledger would leave it silent for ever about everything
  already matching.
- **The triggers are a CLOSED LIST and the engine is generic**, which is the honest division. The
  schedule, the guard, the ledger, the templating and the actions know no special case; the triggers
  are named because this app knows a named set of facts. The alternative is a predicate language
  over an untyped state blob, which is a DSL, and there is none here to extend. Adding one is a
  branch in `targetsFor` and its test.
- **Event rules ride the existing polls and have no timer.** The payload is the authority on what is
  true, so a cadence of its own would be free to disagree with the state it depends on, the argument
  the feedback watcher already records. `schedule` is the ONE kind with a timer, a single 30 s
  interval, and it is the only reason that timer exists. The two families must never share an answer
  to "is it time".
- **A scheduled rule touches no ledger.** It has no target, so `lastRun` is the whole of its state:
  a constant target id would make a daily rule fire exactly once ever, and a changing one would grow
  the ledger without bound.
- **No cron.** `atMinute` (local minutes past midnight) or `everyMinutes`, and nothing else. The
  expressions actually wanted are "at HH:MM" and "every N minutes", while a cron parser is a
  subsystem with an edge case per field; the app this was modelled on hand-rolled a partial one that
  understands one shape and silently falls back to "an hour from now" for every other. A rule that
  says when in neither way **never runs**, rather than running every tick.
- **Two switches, both false by default, and they grant different things.** `automationsEnabled`
  means "this app may act with nobody at the keyboard"; `automationShellEnabled` means "and one of
  those acts may be a command line". Folding them into one would hand the second to everyone who
  wanted the first. A shell action under a closed switch is **refused in words**, on the rule's own
  row and in the tick's report, never skipped in silence: it would otherwise look exactly like a
  rule that never matched.
- **The record is flushed BEFORE anything runs, and the write is awaited.** The ordering the feedback
  pass pays for in its own note: recording afterwards leaves a window in which the file says a target
  has not been acted on while an agent is already acting on it, and the next poll is seconds away.
- **The runner never throws.** It rides other features' polls, so an exception would take the project
  rows or the pull request list down with it. A plain `busy` flag and not `singleFlight`, whose
  trailing re-run would fire everything a second time.
- ⚠️ **`quotePrompt` is the one place free text reaches a shell.** The ticket handoff appends its
  prompt the same way and says the quotes suffice *because* nothing a colleague wrote reaches that
  line; a rule's prompt is not that. Backslash, double quote, dollar and backtick are escaped and
  newlines are folded to spaces, since a line break inside the quotes would end the command and run
  the rest as a second one. It is **not** written to be safe against a hostile author, which would
  mean refusing the feature: whoever edits these rules already has a terminal.
- **Outputs are code, not prompt instructions.** The app this came from appends "post this to
  Telegram" to the agent's prompt and lets the model decide whether to do it. Here an action is a
  branch in `perform`, so what happens is what the code does.
- **A rule's tab id comes from its own text**, reduced to letters, digits and dashes and carrying
  `RESERVED_ACTION_PREFIX`. Two rules never share a tab, the same rule firing twice lands in the one
  already open, and a settings save cannot close a running one. The text is the action's text
  **after** templating, so an event rule whose prompt carries `{{key}}` opens one tab per ticket, and
  the same ticket firing again lands in the tab already working it: that is what stops two agents
  starting on one ticket from this side.
- **An event rule's tab is named after its target** (`tabTitleOf`, since 14.0.0): `Rule · PROJ-7:
  Add a column`, not `Rule · Take charge` ten times over. The name is also the session's name in
  the Remote Control list, where it is all there is to go on. A schedule's target label is the rule's
  name, so a scheduled tab keeps its title. The issue target's label became `KEY: summary` for it.
- **A rule's tab opens in the background and its card is filed in the Rules frame** (Julio's
  request, 2026-11-30: a rule firing while he typed took the keyboard away). Before, `normalizeGroups`
  made every orphan the active tab of the last pane, so the terminal being typed in was hidden and
  lost the focus. It now takes a `background` set, the sessions whose `actionId` starts with
  `RULE_ACTION_PREFIX` (`shared/rule-sessions.ts`), appended without becoming active; the main
  process (`ruleTabs`) and the pane's `adopt` pass the same set, or the two would disagree on the
  active tab. A rule tab alone on the surface is still shown. On the board, the card is not revealed
  (`render` skips rule ids when it picks the card to scroll to), and `fileRuleCards` files it in the
  frame of id `rules`, created to the right of everything the first time, without moving the canvas.
  Only tabs that **appear** while the app runs are filed (`queueRuleCards` compares with the last
  report), so a card taken out by hand stays out and the agents reopened at launch keep their frame.
  Frames exist on the canvas alone, so a tab opened in Tabs waits in `pendingRuleCards` until the
  board is next drawn. ⚠️ The prefix is minted in `startAutomationAgent` and `startAutomationShell`
  (`main/index.ts`) as `${RESERVED_ACTION_PREFIX}auto:`: change one, change the other.
- **The panel is one column, no master-detail.** A rule is six fields and is read in a line; a third
  column for that would be the Git tab's grammar where it buys nothing. Every control is **disabled
  while the feature is off**, with the reason on screen: this is the only surface whose controls arm
  something that then runs unwatched, so a form that looked live would be the worst version of a
  button that does nothing.
- **A card's head says whether the rule will act, in one pill** (since 2026-10-13). `ruleStatus`
  reads the engine's own refusals rather than guessing: `Off`, `Arming` (an event rule before its
  first check; a schedule never arms), `On`, `Never runs` (a schedule with neither a time nor an
  interval) and `Will refuse` (a command under its closed switch, a skill naming none). A grid of
  cards is read across, so that answer has to sit at the same place on each. The form below is a
  two-column grid per card, a label column on `max-content` and the controls, so no select starts
  on a pixel of its own; a switched-off rule fades its form and never its head. The output folder
  shipped in 10.4.0 was removed the same day, on request.
- **Fields commit on `change`, never on `input`.** A save broadcasts and the panel rebuilds, so a
  field rebuilt on every keystroke loses the caret. Same guard the project table's rename needs.
- **`parseRule` reads `enabled` and `armed` as `=== true`.** A rule read from a file this version did
  not write is one whose meaning may have drifted, and one that starts agents by itself must not be
  switched on, or armed, by a value that merely failed to be `false`.
- **Rules sent over IPC go through `parseRule` too**, not just files. The renderer builds a form;
  what arrives is whatever reached the channel, and these rows decide whether an agent starts on its
  own. Same rule `tagColors` records: a whole object crossing the boundary is checked at the
  boundary.
- **`skill` is the `agent` action with its prompt built for it**, added on 2026-10-08 on request,
  to run a skill at a given time. The skill is picked from the Claude Code skills the Extensions
  inventory reads (`skillNames`: user, project and local scopes, enabled only; a plugin's skills are
  named through their plugin and left out), and the prompt is `/<skill> <arguments>` through the
  same `runAgent` port, so it opens in the workspace with the context of any handoff. A stored name
  no longer installed stays selected and says so. The name goes through `sanitizeSkillName` (letters,
  digits, `-_.:`) because it lands inside a shell argument; a rule naming none is refused in words.
  It replaced a dedicated Testing tab built and reverted the same week: the agent started in the
  workspace already knows the environments and the skill carries the method, so a tab that rebuilt
  both in TypeScript was the heavier answer to the same need.
- **A scheduled rule can be limited to week days** (`weekdays`, `Date.getDay` numbers). Empty means
  every day, which is also what every rule written before the field reads as. `isDue` checks the day
  first, for both the daily and the interval form.
- **The one guess this feature makes is stated**: an action with no project falls back to the first
  configured one, because a tab needs a folder and a rule can watch something with no repository.

## Card groups

Added on 2026-10-13, on request: frames on the Cards canvas that hold the cards put in them, each
with a name and a colour, so the agents, servers, watches and shells that belong together sit
together. `shared/board-groups.ts` holds every rule; the board draws and gestures.

- ⚠️ **A group holds KEYS, never terminal ids.** A terminal id is minted per launch, so a group of
  them would come back empty after every restart, the reopened agents included. `memberKeyOf`
  files a card under its most durable fact: an agent under its conversation (`agent:`), a project
  action under the project and action (`action:`, which a rerun lands on again), anything else under
  its terminal id (`session:`), valid for one run and dropped by the settings store at launch. A
  shell has nothing that outlives it, and it does not come back anyway.
- **A card is in one frame at most**, held by `moveToGroup` and by `sanitizeBoardGroups`, which keeps
  a key in the first group naming it. Job cards (triage, review) never join: no durable key, and they
  leave when their run ends.
- **The frame lays its cards out, two by two.** Free positions inside a frame were refused: cards
  would hang over its edge and the frame would chase them. A grouped card is a child of its frame
  with no position of its own (`board-card--grouped`), and is dragged by a TRANSFORM, never moved
  out of its frame mid-drag: a node leaving the document drops its pointer capture, the failure this
  surface has paid for four times.
- **A dropped card is filed by the POINTER, not by its box**: the frame under the pointer, or none.
  A card is wide and half of it can hang over a frame it was not aimed at. Leaving a frame keeps the
  card where it was let go.
- **Boxes are measured from the screen** (`canvasRect`), not from `offsetLeft`, which a card inside
  a frame reads relative to the frame. The content box's top left is the canvas origin under any
  pan and zoom, which is what makes the subtraction exact; `fitCards` and `revealCard` go through it.
- **A new frame goes to the right of everything**, then the plane moves to show it: placed where the
  reader is looking, it would land over cards it does not hold, which reads as cards it does.
- **Coloured through the tag palette** (`tag--<colour>` sets `--tag-colour`), on the border and the
  header with a 6% wash inside: the cards keep their own status colours. A new group takes the least
  used colour.
- **Stored as `boardGroups`, local-only, sanitised at both gates** like `tagColors`, since a whole
  object crosses the boundary. Written when a gesture ends, never per pointer move, and applied on
  the board at once (`updateGroups`) so a frame does not wait for the setting to come back.
- **Repaints stop while a group's name is typed** (`editingGroup`), the editing guard the card
  title and note already have, and the signature carries the groups. Deleting a frame frees its
  cards and stops nothing.

## Restoring agent sessions

Added on 2026-10-13, on request: quitting killed every terminal and every agent had to be started
again by hand, its conversation lost. **Agents only**, by decision: a shell is cheap to reopen and a
dev server belongs to its project row, while an agent carries a conversation that is the work.

- **For a CLI accepting caller-supplied ids, the app names the conversation at the spawn.** Every interactive agent the app starts
  (`Ctrl+N`, `Work on this` in its three modes, a rule's `agent` and `skill`) gets a UUID through the
  profile's `sessionArgs` (`--session-id {session}`), kept on `SessionAgent.conversation` with the
  spawn's other facts. The next launch reopens it through `resumeArgs` (`--resume {session}`). A
  resumed conversation keeps its id, so one id carries a session across any number of restarts.
- **Codex returns its own id through the local app-server** (added 2026-10-29). All three launch
  paths await `prepareConversation`: a short worker-owned stdio exchange initializes the server,
  calls `thread/start` with `ephemeral: false`, sets the initial name, and closes it. No `turn/start`
  or model work is submitted. The PTY opens with `resume <id>`; an empty `resumeArgs` has that
  built-in fallback for a Codex executable. Configuration overrides and the configured model are
  retained. Ids are matched by request/response, never by directory, title or creation time.
  `conversation.provider` keeps Codex ids out of another CLI and the Claude process tracker.
  Hook trust and user config files are untouched. A failed preparation is a visible launch error;
  pending preparations are cancelled and reaped before quit. Bootstraps are serialized to keep one
  extra process at a time, including on a fresh Codex home. Remote CLI commands and `--profile`
  are refused; Codex itself rejects profiles on app-server. Use `-c` overrides instead.
  Internal `/new`, `/fork` and `/resume` switches are not tracked for Codex: use the Dashboard's
  new-agent action for a new restorable conversation. Pre-upgrade tabs without a saved id cannot
  be recovered by guessing.
- ⚠️ **...and then follows the process, because that id stops being true.** Found on 2026-10-14 from a
  restore that failed with "No conversation found with session ID": once the person types `/resume`
  (or `/clear`) in the tab, the process writes ANOTHER conversation, and the file named after the
  handed-in id holds one `bridge-session` line and nothing else. Claude Code keeps
  `~/.claude/sessions/<pid>.json`, whose `sessionId` is the conversation the process writes now.
  `ConversationTracker` reads that folder every 10 s (file reads, no spawn), learns each tab's pid
  from the file still showing the handed-in id, then follows that pid; `setConversation` is the one
  place a `SessionAgent` changes after its spawn. Matching by folder or start time was refused: every
  agent starts in the same workspace, several at once on a restore. Undocumented storage, so an
  unreadable or missing registry is no information, and the handed-in id stands. The known gap: a tab
  whose person switched conversation before the first pass (10 s) is never bound, and keeps its
  first id.
- **Two profile fields, empty meaning "not resumable" outside the built-in Codex path**, migrated like `planArgs`: a stored profile
  gets Claude Code's only if it runs the same program, since Claude's flags on Codex would be an
  unknown option on every session. The id is whitelisted (`CONVERSATION_ID_PATTERN`) because it
  lands in a shell line.
- **Excluded on purpose**: the feedback pass, whose life cycle belongs to the watcher (`onExit`
  chains `finish`, and a resumed tab has no such chain), and the Extensions `/schedule` tab, which
  does not go through the profile.
- **Plan mode resumes in plan mode.** `conversation.plan` sends a resumed session through
  `planArgs`; resumed through the ordinary command it would skip the prompts the plan was opened to
  keep. Read back with `=== true` for the same reason.
- **A tab's title becomes its session's name, only when it says something** (Julio's request,
  2026-11-09, so the Remote Control list on claude.ai reads like the tabs). Claude Code takes
  `nameArgs` (`--name {name}`), verified to replace the title beside `--resume` too, and Remote
  Control shows it ahead of `/rename`. Passed for a ticket or rule tab at the spawn, and at every
  reopen for one of those or a tab renamed by hand (`namesItsSession`); never for a bare `Ctrl+N`
  tab: a name stops Claude Code titling the session from its first prompt, and the profile label on
  every session makes them all alike. A `Ctrl+N` Codex thread is no longer named for that reason.
- ⚠️ **A running Claude Code session is renamed at the next launch, never by typing `/rename` into
  its pty.** There is no outside channel, and typed text lands on whatever draft sits in the prompt
  box and goes to the model with it, the refusal the Explorer's goto already makes. A renamed
  Codex tab calls `thread/name/set` through the same short app-server exchange (`renameThread`);
  Codex's own tests show it works on a thread another process holds, or none.
- **The name is whitelisted, not escaped** (`safeSessionName`): a ticket summary is a colleague's
  text and lands in a double-quoted argument read by bash, cmd or PowerShell, whose escapes differ.
  Letters, digits, spaces and `._,:#()+/'·-`, no leading dash, 120 characters. `sessionNameArgs`
  refuses a Codex profile, which keeps Claude Code's `--name` when switched from it and has no such
  option.
- **One derivation, not a hook per event.** `agentRecordsFrom` recomputes the list from the session
  and layout pushes (live agents with a conversation, in tab order) and `AgentSessionStore` writes it
  to `agent-sessions.json` only when it changed. A closed tab and an agent ended with `/exit` leave
  on their own; a rename or a note is kept; a crash leaves the last state written.
- ⚠️ **The store is frozen first thing in `before-quit`.** `stopAll` kills every agent, each exit
  pushes a list in which it is no longer live, and the derivation would empty the file at the exact
  moment it has to survive.
- **Restored before the window exists**, so the bootstrap carries the sessions and the renderer
  opens no default shell over them. Title, `renamed`, note, folder, and for a handoff or a rule its
  project and reserved action id (so `reconcile` leaves it alone) come back; a project that has left
  the configuration turns the tab into a free agent tab. The `SessionAgent` is the first spawn's.
  Nothing runs by itself: `--resume` reloads the history and waits. **One exception**: a
  conversation that has an open decision card waiting for an answer is reopened with one message
  telling it to wait for that card again (`resumePrompt`), because its waiting process died with
  the app. Claude Code only, and never in plan mode; see "Decisions tab".
- **A conversation never spoken to is not reopened.** Measured on 2026-10-13: an interactive
  session left idle writes no transcript, and `--resume` on it would open a tab on an error.
  `claudeConversationExists` looks for `<id>.jsonl` by FILE NAME across `~/.claude/projects`,
  never through a key derived from the folder path, whose encoding is only inferred, and reads its first 256 KiB for a
  message (`holdsConversation`): a file holding only the bookkeeping line counts as none. Another agent answers `null` and is
  reopened, left to say for itself whether it remembers. A missing folder or a profile without
  `resumeArgs` drops the record too.
- **A tab that does not come back says so, in the top bar** (2026-10-23, after an audit asked for on
  "some agent tabs do not come back, Codex ones above all"). Every reason `restorable` and
  `restoreAgentSessions` find (an agent that cannot resume, a folder gone, a conversation never
  started, a shell profile or a plan mode gone) rides the bootstrap (`agentsNotReopened`) to a pill
  beside the update button: the count as its label, one `title: reason` line per tab in its tooltip,
  gone when clicked. They used to reach `console.warn` in the main process only, which an installed
  build never shows: a tab simply did not return, and nothing said why.
- **An agent its profile cannot name is recorded anyway, marked `unresumable`.** The three spawns
  meant to come back (`Ctrl+N`, `Work on this`, a rule) set it when `prepareConversation` answers null;
  the feedback pass and `/schedule` never do, being excluded on purpose. Without the marker such a
  tab left no trace in `agent-sessions.json`, so the notice above could not have named it, and that
  was the case of a Codex profile before local app-server preparation was added.
- **Codex ids are never guessed from rollout folders or timestamps.** The local app-server path
  above supplies the exact id before a tab opens. Older records without an id remain unresumable.
  Changing between Codex and another agent also refuses the saved conversation and reports
  `the configured agent has changed` through the same top-bar notice.
- ⚠️ **The app strips a parent Claude Code session's markers from every pty**
  (`terminalEnvironment`). Started from inside a session (`npm run dev` in an agent tab), the app
  passed `CLAUDE_CODE_CHILD_SESSION` and its siblings to every terminal, and an agent started there
  measured as saving no transcript at all: nothing it did could ever be resumed. Only the
  per-session markers go; a `CLAUDE_CODE_*` variable set on purpose is configuration and stays.
- **`restoreAgentSessions` turns it off**, and off records an empty list, so turning it off also
  forgets what the next launch would have reopened. Card positions stay ephemeral: a restored
  agent takes a default place on the board.

## Vault tab: secrets, and what it does not protect

Added on 2026-09-26. Somewhere to keep an API key so it does not end up in a `.env` that gets
committed or pasted into a chat. Reshaped on 2026-10-22, on request: **one card per file**, and the
agent broker removed.

- ⚠️ **What it protects: the values at rest, and out of the renderer and the agent prompt. What it
  does NOT protect: a generated file from processes in that project.** The file is plaintext by
  design, agents can read it, and its path must be ignored by Git before the app writes it. The
  panel explains that boundary in the compact `How it works` disclosure instead of repeating it as a
  permanent banner.
- **A card is a file, and its content is one text area** (simplified on Julio's request,
  2026-11-17). In the form, in this order: the project, the path (`.env.local` by default), the
  lifetime of the generated file (30 minutes by default), then the text. The `Name` / `Secret` rows,
  their `+ Secret` button and the hint under the text are gone: the vault had become a text file to
  edit, and a row per variable turned creating one into a form to fill. One card per project and
  path, refused otherwise: two cards writing one file would each overwrite the other.
- **Secrets a card already holds keep their rows in the editor**, and nowhere else does a row
  appear. `save` drops every secret the payload leaves out, so a form that stopped listing them
  would erase them on the first edit. A stored secret can still be retyped or removed there, and the
  card still masks it behind copy and reveal.
- **The text is shown in clear, and stored encrypted.** It sits in the same encrypted blob as the
  secrets, but it crosses to the renderer on `VaultState` like any metadata, because it is displayed
  and edited as typed. ⚠️ Since the rows went, that is where keys are typed: they are on screen
  whenever the card is, with no mask and no timed reveal. It is written into the file verbatim,
  above the secrets; `sanitizeVaultText` refuses control characters rather than dropping them, so
  the file never differs from what was typed in silence.
- **A name is set once per file.** `secretConflict` refuses a secret named twice (case ignored) or a
  secret the text also assigns (`NAME=`, `export NAME=`): the file would hold two values for one
  variable, and which one wins depends on the loader.
- **The expiry removes the generated file, not the card.** The plaintext on disk is the exposure;
  the encrypted blob is not. `Generate file` writes the file and starts its lifetime
  (`generatedAt`, `expiresAt`); when it runs out the file goes, the values stay, and the next
  generation is one click. Decided on 2026-10-22 against the earlier rule, where the card itself
  destroyed its secret: at a 30-minute default, that rule would have meant retyping a whole file
  every half hour.
- **`Remove file` removes the card AND its generated file, in one gesture** (decided on 2026-10-22,
  on request). The card is the file, so its owner reads "remove the file" as both. A first version
  had it delete the file on disk only, keeping the card, beside a faint `×` that deleted the card:
  in use the card stayed put, the result went to the header stamp at the other end of the window,
  and the button read as one that does nothing. The `×` and the file-only channel went with it. The
  price, accepted: no gesture erases the plaintext before its lifetime while keeping the values.
- ⚠️ **The sweep runs at start-up, on a one-minute timer, AND before `VaultRead` answers**
  (`removeExpiredFiles`). The start-up pass is the one that matters: a timer cannot fire while the
  app is closed, and a laptop asleep for six hours runs no interval, so a file whose time passed
  overnight would still be there in the morning. A file that is already missing, or no longer
  carries the marker, counts as removed (there is nothing more to do about it); a deletion that
  fails is retried by the next pass.
- **A quiet sweep writes nothing**, the rule `advanceRun` and `setNote` already follow: otherwise the
  vault is re-encrypted, rewritten and broadcast 1440 times a day.
- **Values are editable now.** An existing secret's field starts empty with `Unchanged` in it: the
  form is never told a value, so an empty field keeps the stored one, a typed one replaces it, and
  a row renamed without retyping keeps its value through `from`, the name it was stored under. The
  earlier rule (value and expiry frozen, rotation is delete and add) existed because the expiry was
  the card's: a new secret under an old card would have inherited a lifetime chosen for another.
  The lifetime is the file's now, so the reason is gone.
- **The store owns the dates.** `save` ignores `generatedAt` and `expiresAt` from the payload: they
  say what is on disk, and only generating or removing may change them. A card moved to another path
  has nothing there yet, so it comes back as not generated, and the file it left is cleaned by a
  `sync` of its old binding. A new lifetime on a generated card is counted from `generatedAt`.
- **`sync` never creates a file.** After a save or a delete it rewrites or removes a file that is
  already on disk, and leaves a missing one missing: saving a card never materializes a secret
  without a click.
- **The earlier format is migrated on load, once** (`parseVault`, then one `flush`): the variables
  of one file become one card, a note becomes a `# NAME: note` line of the text (where the file
  already printed it), and every migrated file counts as generated at the migration, so a file the
  earlier version left on disk is removed after the default lifetime. Dropped, by decision: a
  variable bound to no file, and one whose own expiry had passed. The `capability` field of the
  broker is ignored.
- **One encrypted blob, `vault.bin`, not a file per card.** `safeStorage` encrypts a string; N files
  would be N atomic writes to keep consistent, with a half-written vault as the failure mode, and
  the metadata would have to live either in a plaintext index (a name like `prod-db-root` is most of
  the secret's value) or inside each ciphertext, which makes listing mean decrypting everything.
  The blob is `{ version: 2, files: [...] }`; an array is the earlier format.
- **The pure half is `shared/vault.ts` and holds no secret**; `main/vault/vault-store.ts` is the
  authority that may release one inside main, to a copy, a reveal or a generated file.
- ⚠️ **`VaultState` carries no value, and a test asserts it on the object rather than on the type.**
  A type stops a mistake at compile time and says nothing about an object built with a spread. The
  leak would be invisible: the renderer simply would not draw the extra field. `test/vault-store.test.ts`
  replaces `safeStorage` with a reversible encoding to test what surrounds the encryption.
- **`VaultReveal` is the one channel that hands a secret to the renderer**, against the rule the
  Jira token sets, and the difference is whose credential it is. The Jira token is one the APP uses
  on its owner's behalf, so the renderer never needs it; a vault secret is one the OWNER uses, and a
  vault whose values can never be read back is a write-only hole. It crosses once, on an `invoke`,
  in answer to a click, for one secret named by card and name, and never in a list, a broadcast or
  the bootstrap.
- **Copy and reveal are controls inside each secret's field.** Copying happens entirely in the main
  process, so the value never enters the window; the eye icon reveals it on a screen that gets
  shared and screenshotted. The reveal re-masks after 20 s and on `window.blur`, which also covers
  the quit dialog. The UI never types a credential into a terminal, where prompts and scrollback
  could expose it.
- **The mask is a constant twelve dots.** One sized from the value would say whether it is a
  six-digit PIN or a sixty-four character key, which is a third of the answer given away by a
  decoration. No last-four preview either.
- **The panel keeps the caret across a repaint.** It is rebuilt whole, and it is rebuilt while a
  form is open (a reveal re-masking on another card, a file expiring), so the focused field is
  marked with `data-focus-key` and given its selection back. The form also stays open until the
  main process answers a save, so a refusal leaves what was typed where it was.
- **Removing is confirmed by a dialog in the main process.** It is intentionally harder than
  editing because it removes the encrypted values and cannot be undone from the app. The generated
  file goes through `sync`, which deletes only a file carrying the vault's marker.
- **The agent broker was removed on 2026-10-22, unused.** It gave project terminals a token and a
  loopback address so an agent could ask for one approved HTTP request with a secret injected. Its
  owner never used it. The terminal manager's per-project environment hook (`environmentFor`) stays:
  `terminalEnvironment` and two test files use it.
- ⚠️ **"Destroyed" means this app has no record and will never show or write it again.** It does not
  mean the bytes are gone from the disk: `atomicWriteFile` renames a new file over the old, so the
  previous ciphertext can survive in unreferenced blocks, and an in-place overwrite would not fix
  that on an SSD either.
- ⚠️ **The lifetime is hygiene, not a boundary.** This app is its sole enforcer: a file copied
  elsewhere stays, and DPAPI will decrypt the vault for anything run by the same Windows account.
- **A blob that will not decrypt is KEPT, never replaced**, and every write is refused while it is
  there: it may be readable again on the account that wrote it. `Start a new vault` is the one way
  out, behind a confirmation, because a refusal with no exit is a dead feature.
- **`VaultChanged` is routed to the dashboard, never broadcast.** The settings window has no business
  receiving a payload about secrets even when it carries none.
- **Every saved on-demand tab is loaded explicitly during bootstrap.** `StripTabs.adopt` restores a
  tab without firing `onChange`, so `Rules`, `Vault` and `Triage` all take the same read path
  during startup as they do after a click. Otherwise their empty hosts stay empty until the user
  visits another tab and comes back. Rules also paints its loading state before crossing IPC.

## Extensions tab: what Claude Code and Codex have installed

Added on 2026-10-02. Hooks, skills, plugins and MCP servers of **both** agents, read off their own
files, with the changes they allow, and the Claude Code routines kept on claude.ai. `shared/extensions.ts` holds the types and every pure function
(parsers, hook edits, the TOML reader, the action validator), `main/extensions/` the reader, the
service and the CLI runner, `renderer/ui/extensions-panel.ts` the tab.

- **Both agents, not the configured one.** The rest of the app drives whichever CLI the profile
  names; this tab is an inventory of the machine, and Claude Code and Codex each read their own
  files whatever the profile says. Hence `claudeCommand` and `codexCommand`, two settings outside
  the profile: a bare name is looked up on PATH, a full path reaches an install that is not on it
  (Codex under one nvm Node while another is active is the case that motivated it).
- **Read from files, written through the CLIs.** A read is a dozen small files; `claude mcp list`
  health-checks every server and takes seconds, so it runs only on `Check status`, which is also
  the only way the claude.ai connectors become visible (they exist nowhere on disk). Writes go
  through `claude plugin`, `claude mcp add-json/remove` and `codex mcp add/remove`, which are the
  authority on their own formats. The two exceptions have no CLI at all: Claude Code hooks (JSON
  read-modify-write of a settings file) and the Codex `enabled` switch (`setTomlKey`, one line).
- ⚠️ **`~/.claude.json` is never written.** Every running session rewrites it, so a write from here
  would race them and lose. Its MCP servers change through `claude mcp` only.
- **The renderer sends an id, never a path.** The service keeps the last read and resolves every
  action against it, so what is removed or rewritten is what this process found on disk.
  `readExtensionAction` validates the shape at the IPC boundary.
- **A settings write refuses a file that moved since the read.** The mtime recorded by the reader
  is the version on screen; a change computed on an older content is refused with "read again",
  and the write goes to a sibling then `rename`, so a crash never leaves half a file.
- ⚠️ **A skill reached through a junction is unlinked, never deleted.** The user skills are
  junctions into the folder that versions them, and a recursive delete through one empties the
  source. `unlink` removes the link; a real folder goes to the Recycle Bin (`shell.trashItem`).
- **Values never reach the renderer.** An MCP server is sent with its variable and header NAMES;
  an edit sends blanks for what it left alone and `resolveDraft` fills them from the stored server.
  A test asserts no stored value appears in the serialised items.
- **Plugin contributions are read only, and only for an enabled plugin.** Skills, hooks and MCP
  servers from `installPath` (never the cache's orphaned versions) are listed under `plugin: <name>`
  with "disable or uninstall the plugin instead". Synced claude.ai skills (`org`) and the skills
  Codex bundles (`system`) are read only for the same reason: something else restores them.
- **Duplicates are shown where they are, and named.** The same hook in two settings files, the same
  skill through a junction and its project folder, the same server name in two scopes: one row per
  declaration with `also in <scope>`, because each one is real and removing one does not remove the
  other.
- **A `.cmd` runs through `cmd.exe`, with what it cannot carry refused.** `execFile` will not run a
  batch file without a shell, and Codex on Windows is `codex.cmd`. `agent-cli.ts` resolves the
  command with `where.exe` (an `.exe` wins), and for a shim builds the `/c` line itself with
  `windowsVerbatimArguments`, the one option added to the spawn pool for it. `%`, `!`, `^`, `&`,
  `|`, `<`, `>` and `"` are refused on that route: `"` was measured, a quoted argument reached Codex
  cut at its first inner quote. Spaces survive.
- **Codex hooks are listed, not edited.** They are array-of-tables TOML with no CLI, and whether a
  given Codex version runs them is not checked here, which the row says instead of guessing.
- **Plugins uninstall with `--keep-data`.** The data folder is the one thing a reinstall cannot
  bring back.

- **Routines are read through Claude Code, one tool, on request.** They live on claude.ai behind an
  API whose OAuth token Claude Code adds in-process and never exposes, and no CLI subcommand lists
  them. `main/extensions/routines.ts` runs `claude -p` allowed only `RemoteTrigger`, with
  `--restricted` (no settings file, so no user hook fires and no plugin loads),
  `--strict-mcp-config`, `--disable-slash-commands` and `haiku`. Measured: 78 s and $0.10 with the
  model copying the JSON out, about 5 s and $0.01 once the data is taken from the transcript's tool
  result (`toolResults`) and the model only says OK. Calling the API with the token from Claude
  Code's credentials file was refused: the app would hold the account's token, on an undocumented
  endpoint.
- ⚠️ **A routine is kept as a whitelist, never with its prompt.** The API returns the routine's
  instructions verbatim, and a real one was found carrying a webhook URL in clear. `readRoutine`
  keeps name, schedule, state, dates, last result and model; `routines.json` stores that and is
  re-read through the same function, so a hand-edited file cannot add a field.
- **A routine change is verified on the server's answer.** A model sits between the click and the
  call, so pause and resume check the `enabled` the update returned, and a call that ran more than
  once is reported (for `run`, it may mean two fires). Creating or changing a routine opens a
  terminal tab on `/schedule`: a routine is a prompt, a repository and connectors, which is a
  conversation, not a form. The API has no delete.

## Explorer tab: a project's files, and an editor beside them

Added on 2026-10-07, on request: browse each project, find a file by name and edit it in `micro`
without leaving the app. `shared/explorer.ts` holds the types and every pure rule (path validation,
sorting, search ranking, the exclusion matcher), `main/explorer/explorer-service.ts` the reads,
`main/editor/` the editor processes (`panel-editor.ts` beside the list, `editor-windows.ts` popped
out, `editor-process.ts` what both share), `renderer/ui/explorer-panel.ts` the tab and
`renderer/editor.ts` a window's page.

- **The editor took the place of a preview, the same day.** The first version showed a read-only
  preview and opened micro in a window. Asked whether micro could stand where the preview was, the
  answer was yes with conditions, and they are the design: the panel widens while editing (the 340px
  detail column is about forty terminal columns), micro starts on a click or `Enter` and never on an
  arrow key, and the window survives as **Pop out**. micro also colours the syntax, which the preview
  never did.

- ⚠️ **This is the first place the app reads arbitrary files, so it is bounded twice.** The renderer
  sends a project id and a path **relative** to it. `sanitizeExplorerPath` refuses at the IPC boundary
  every shape that could mean two places (`..`, `.`, a drive, a backslash, an absolute path) and
  `.git` at any depth; then `resolveInside` resolves the result with `realpath` on both sides and
  refuses anything that lands outside the project. The first gate is pure and tested, the second one
  knows the disk: a junction inside a repository that leads elsewhere passes the first and stops at
  the second.
- ⚠️ **git for Windows walks into a junction as if it were a folder.** Found by the service test, not
  by reasoning: `ls-files --others` listed a file under a junction pointing out of the project, so
  the search offered a file the app would then refuse to open. `dropLinked` checks every folder of
  the file list once with `lstat` and drops what lies under a link.
- **The search is git's file list, not a walk.** `ls-files --cached --others --exclude-standard` is
  what keeps `node_modules` out without re-implementing `.gitignore`. Cached per project until the tab
  is shown again or the exclusions change. A folder that is not a repository says so, and the field
  still filters the open folder.
- **Greyed = ignored by git or matched by the exclusions; hidden = `.git` only.** A `.env` or a local
  `config.json` is exactly what one needs to open from here, so ignored files stay listed. Ignored
  children come from `ls-files --others --ignored --directory`, which names an ignored folder once
  instead of every file in it. The exclusions are a simplified gitignore, compiled once per change of
  the setting, empty by default: which folders are noise is the user's call.
- ⚠️ **Every editor process is deliberately outside `TerminalManager`.** That is what the servers
  window removed in 10.0.0 paid for: a second owner for the dashboard's sessions. The panel's editor
  and each window own their pty outright, none appears in the terminal tabs, and output goes to one
  `webContents` on its own channel. Input is accepted from that page only: a window is identified by
  `event.sender`, the panel's editor checks the sender is the dashboard (`ownedBy`). Both pages reuse
  `createTerminalView`, the seam that section kept for exactly this.
- ⚠️ **Replacing the file in the panel asks the editor to quit; it never kills it.** The app cannot
  see whether a buffer is saved, the editor can: `EDITOR_QUIT_KEY` (`Ctrl+Q`, micro's) makes a clean
  editor exit at once and a modified one ask "Save changes?" in the panel, and the next file starts
  from the exit. A cancelled quit leaves the next file waiting, named above the editor, and the next
  click replaces it. **Pop out** and **Close** go through the same quit. An editor whose quit key is
  not `Ctrl+Q` will simply not quit, which is visible, never destructive.
- **One editor per file.** A file that has a window is brought forward there rather than opened in
  the panel too; a second open of a window's file brings the window forward. Quitting (exit 0) empties
  the panel or closes the window; another exit code keeps the output on screen, the only account of
  what went wrong.
- ⚠️ **Unsaved changes are read off micro's status line, and only they are asked about.** The first
  version asked on every quit and every window close once an editor had run, and the question was
  disliked within the day: it fired with nothing to lose. micro draws `file.ts + (1,2)` once a buffer
  is modified and drops the `+` on save (measured on 2.0.15 in a real pty). `editorModified` reads it
  from the **rendered** xterm screen through `watchModified`, never from the output stream: micro only
  redraws the cells that change, so the stream after a keystroke holds `+ ( ,2)` between escape codes.
  The page reports the change; the window's title gets a `●`, an inline warning shows above the
  editor, and a window close and the dashboard's quit (`quitWarning`) ask only when something is
  unsaved. No recognised status line (another editor, a customised `statusformatl`) means no warning
  and no question, which is the trade accepted for not asking when nothing is at stake.
- **An editor starts at the size it was measured at.** A full-screen editor draws for the size it
  starts at; started at a guess and resized a moment later, it redraws at best and leaves debris at
  worst. A window's page sends its size with `EditorStart`; the panel switches to its editing layout
  **before** asking, and the open carries the size. A `ResizeObserver` on the panel's terminal covers
  the strip's splitter and the tab being shown again; nothing is sent while it measures zero.
- **The editor is a setting, `micro` by default**, resolved with `resolveCommand` like the agent CLIs:
  the full path it returns is also what spares the pty the missing-`.exe` trap. A `.cmd` shim goes
  through `cmd.exe` with the line `cmdLine` vets, handed to node-pty as a raw string.
- **The folder per project and the search are session state**, never persisted, like every selection
  in this app. The search field is built once and never repainted, so typing and the arrows keep focus.
- **`app.ts:42` in the search opens the file at line 42** (added on 2026-10-07, on request). The
  suffix is how a compiler or a stack trace names a place, so a pasted location lands there;
  `splitLineSuffix` takes it off before the search, and it is unambiguous only because
  `sanitizeExplorerPath` refuses `:` in a path. The editor gets `+LINE` **before** the file: micro
  2.0.15 reads it on either side (measured in a real pty, and it stops at the last line past the
  end), nano and emacs only before. A column is accepted and **dropped**, each editor spelling it
  differently. Moving to a line inside the file is micro's own `Ctrl+L`, which the app does not
  catch.
- ⚠️ **A line asked of a file already open moves nothing, and says so.** The start position is an
  argument, so it only exists at launch. Typing a goto into a running editor is blind (it may be
  holding its own prompt) and restarting it asks about unsaved changes for a jump; the answer is
  `ALREADY_OPEN_LINE_HINT`, pointing at `Ctrl+L`.

## Jira tab

- **Labelled `Tickets` on screen since 2026-10-02, and still `jira` everywhere else.** The id is the
  value `activeStrip` stores and the prefix of `jiraHeight`, so renaming it would reopen every
  install on `projects` once and drop the height somebody set. The settings section is `Tickets`
  too, since it holds the local tickets folder beside the Jira connection; its id stays
  `section-jira`.
- **Local tickets sit beside the Jira ones, one Markdown file each** (since 2026-10-02). A folder
  of `LOC-<n>-<slug>.md` files, set in the settings and the app's own `tickets` folder when empty.
  A file and not an app store, chosen over a JSON file and over a folder per repository: readable
  and editable by hand, versionable, and readable by an agent handed the ticket, without writing
  into the team's repositories. The frontmatter (`key`, `summary`, `type`, `stage`, `status`,
  `created`, `updated`) is what the board reads; the body is the description and is never parsed,
  and a move rewrites the header only, in the file's own line endings.
- **The key is the identity, and a number is never handed out twice.** `nextTicketKey` takes the
  highest in the folder, plus the highest issued this session, so a ticket deleted a minute ago
  cannot lend its key to the next one. A file without a `LOC-<n>` key, or claiming a key another
  file already has, is listed as a problem and not shown: two cards claiming one ticket is worse
  than one missing.
- **Merged in the renderer only, and into every view.** `withLocalTickets` appends them to each
  Jira view, the choice made over a view of their own: a local ticket is the reader's own, so it
  belongs in `My issues` and beside the sprint. The main process, and therefore the rules reading
  Jira, never see one, which is what keeps a rule from firing on a local ticket. Without Jira the
  tab draws one view of local tickets instead of refusing to draw.
- **`source` on `JiraIssue` is what every gesture branches on.** A local card opens its file, its
  menu offers its columns, its branch, its file and a delete (to the Recycle Bin, confirmed in the
  main process), and a drop moves it without asking Jira for a transition. `branchNameFor` and the
  branch path are shared as they are: `LOC-12` passes `ISSUE_KEY_PATTERN`.
- **New ticket creates a LOCAL ticket, never a Jira one.** Decided: Jira creation stays where it
  is done today. The form is inline, its draft lives in the app, and the tab does not repaint while
  a text field of the form holds the caret (`typingTicket`), since the Jira poll would otherwise
  rebuild the field mid-sentence.
- **Board or List is a preference, kept like `pullScope`** (`ticketsLayout`, local-only), and List
  is the default, on request. The list
  is a grid, ordered in progress first then to do then done, stable inside each group, with the
  same right click as a card and no drag.
- **The API token never goes into `settings.json`.** It lives encrypted by `safeStorage` (DPAPI on
  Windows, tied to the account) in `jira-token.bin`. If encryption is unavailable, `SecretStore.write`
  **refuses** to write rather than falling back to plain text: a secret written in the clear because the
  vault was closed is one nobody notices.
- **The token never travels back to the renderer.** The form receives `hasToken: boolean`, never the
  value; an empty field on save means "keep the stored one", not "clear it".
- **An issue's stage comes from `statusCategory`, not from the status name.** Names are per-project and
  renamed at will ("In review", "Ready for QA"); only the category (`new`, `indeterminate`, `done`)
  means the same thing everywhere. The name stays what is **displayed**, because it is the word the team
  uses.
- **`sprint in openSprints()`** lets Jira answer "which sprint is current" itself, instead of looking up
  a board and then its active sprint.
- **Both views carry that clause, `My issues` included** (since 2026-08-24). `My issues` used to mean
  "every open issue assigned to me", which is a different question from the one this tab answers: the
  strip is about what is being worked on now, and a backlog item assigned months ago pushed the current
  sprint's rows off the visible list. Consequence to keep in mind rather than treat as a bug: **an issue
  assigned to you outside every open sprint is not shown here**, and the board is where to see the whole
  assignment. The two views stay two searches because their `ORDER BY` differs (`updated` against
  `status, key`); the same rows in a different order is what makes the second view worth having.
- **Two possible search endpoints.** Jira Cloud replaced `POST /rest/api/3/search` with
  `GET /rest/api/3/search/jql`, and instances migrate at their own pace. The service tries the new one,
  falls back once to the old one on 404/410, then remembers the answer. Do not "simplify" this down to
  one without checking against a real site.
- **The "Test" button runs a real search**, not a ping: only a real request validates both the
  credentials and the project keys, which are what fails in practice.
- Nothing is queried until site, email and token are all three filled in: an unconfigured install makes
  no request at all.
- **Story points are still not displayed in this tab**, and the reason is unchanged: their field
  (`customfield_xxxxx`) varies from site to site, so a column would cost a discovery call per refresh
  for a number the list does not read. The Triage handoff does now **write** them, through
  `pickStoryPointField` and one lookup per handoff rather than per poll. If a column is ever wanted here,
  that function is what to reuse, and the cadence is the question to answer first.
- **Transitions are read when the menu opens**, never cached: a workflow decides which moves are legal
  from the current status, so a remembered list would offer moves Jira would then refuse. One request
  per right-click is the right price for never lying.
- **A transition is labelled by the status it lands on**, not by its own name: the name is a verb
  ("Start progress") while the user is choosing a destination.
- **"Assign this issue to me" goes through the `accountId` of the token's account**
  (`/rest/api/3/myself`), never through an email: emails are hidden by privacy settings on many sites,
  and the id guarantees the action cannot target anyone else.
- **The display order puts "in progress" first, and it is a stable LOCAL sort.** `orderIssues` sorts on
  the `stage` (so on `statusCategory`, same reason as `presentStage`: "In review" and "Ready for QA" must
  both count as work in progress) and on that key alone, so that the JQL's `ORDER BY` remains the order
  **inside** each group. Without that stability there would be two authorities on the order and the
  second one would be invisible. Done locally and not in JQL: `ORDER BY statusCategory DESC` reads as
  "in progress then to do" **only because** both searches exclude Done, so it would silently invert the
  day someone widens the scope, and Jira's collation of categories is not verifiable from here.
- **Writes refresh immediately** (`afterJiraWrite`): the row you have just changed must show its new
  state without waiting for the five-minute loop.
- **Issue rows are a grid**, not a flex row: their badges are conditional, so in flex no two rows agreed
  on where the status sits. The assignee comes before the status, and the column disappears under « Mes
  tickets » where every row would carry the same name.
- **The assignee filter and the column sort are NOT persisted**, unlike `pullScope`. A hidden filter
  that comes back on the next launch is a list that silently stops showing half the sprint, and the
  cause is a dropdown nobody remembers setting. A PR tab's scope is a preference; a filter is a question
  asked once. The filter is also **reset when the view changes**: `My issues` has no assignee column,
  so a carried-over filter would hide rows there with no way to see it or remove it.
- **A column sort REPLACES the default order, it does not refine it.** Sorting by name *inside* the "in
  progress" group would keep the tab's habit, but it would make the sort lie: whoever clicked "Assignee"
  expects the names to run in order down the whole list. One authority on the order at a time, the one
  that was asked for. Corollary: a header's cycle has **three** states (ascending, descending, back to
  default), otherwise there is no way back to "in progress first".
- **The sort direction applies to the comparison, never by reversing the array.** Reversing also
  reverses the ties: two issues with the same status would swap places on every direction change, which
  makes the list look like it is shuffling rows nobody sorted.
- **Issue keys are compared on their number, not as text.** `localeCompare` puts `PROJ-1000` before
  `PROJ-999`. Invisible until a project passes a power of ten, which any long-lived project did long
  ago.
- **`ASSIGNEE_NONE` is a control character**, not the word "none": the values of this filter are display
  names read from Jira, and any readable sentinel is a name somebody can bear. Since `''` already means
  "everyone", the unassigned case needs a value that cannot collide.
- **The sortable header is INSIDE the scroll area, in `position: sticky`.** Pulled out into its own box,
  it would shift by the width of the scrollbar as soon as the list overflows, and a column misaligned
  with its values is worse than no header. It reuses the `.issue` grid, the only way for a label to stay
  above the column it names.
- **"Create a branch" is native, and it ran a `dev <ISSUE>` alias until 5.8.2.** That alias is a
  Python script in the author's own profile, so on every other machine the gesture opened a tab reading
  `command not found`. It was replaced rather than repointed, and the native version is the better
  shape on three counts: the **summary is already on screen**, so the name needs no second round trip
  to Jira; `git check-ref-format` validates it, which is stricter than the script's own slug and is
  the app's standing answer to "is this a legal branch name"; and the outcome is one line in the strip
  instead of a terminal tab, which is the line the Git tab already draws (a quick write goes through
  `execFile`, only a commit earns a tab).
- **The branch name is built by `branchNameFor`, in `shared/`, and that placement is the point.** The
  main process creates the branch and the Jira tab's menu **names it in the hint before creating it**,
  which is the rule every write in this app follows. Two implementations would let the menu promise a
  name the checkout does not use. The shape, `PROJ-123-migrate-to-angular-22`, is the convention the
  team already writes by hand and the one the replaced script produced, so a branch made from the
  dashboard is indistinguishable from one made in a terminal.
- **The key still passes `ISSUE_KEY_PATTERN`, and the summary never reaches a shell.** The renderer
  names a ticket and a project, never a command line. The summary is free text, and it is safe for a
  different reason than the key: `branchNameFor` reduces it to letters, digits and hyphens, and git is
  called with an argument array. There is no shell left in this path at all.
- **An existing branch is switched to, not refused.** What the replaced script did, and the honest
  reading of the gesture: clicking a ticket twice means "put me on that ticket". A checkout blocked by
  local changes still fails, with git's own message about which files are in the way.
- **Choosing the project is a SECOND context menu in the same place**, not a modal and not a real
  submenu. A modal is excluded on principle here (a `mousedown` inside released outside fires a `click`
  on the common ancestor: the bug that got the settings modal removed). A real submenu would need hover
  timers, edge flipping and a keyboard model, that is a menu framework for a list of four repositories.
  And a flat "Create a branch in X" list in the first menu would push the transitions off screen by
  ten projects. The last used project is at the top and says so; it is **session-local**, like a
  shortcut and not like a setting.
- **"Work on this..." here IS the Triage handoff, not a second one.** It calls `openWorkProjectMenu`,
  so the same `TriageWork` channel, the same `handoffAsk` skill, the same `workActionId` (one ticket
  is one tab, whichever tab it was started from) and the same Jira writes after the focus. It sits at
  the top of the menu, above the assignment and the branch it already does. On a local ticket it is
  **greyed, not hidden**: the skill reads Jira, which does not know `LOC-n`. An untriaged ticket gets
  the built-in prompt without the sentence pointing at `triage.json`, which would say nothing about it.
- **"Work on this in plan mode..." and "Analyse this ticket" follow it** (Julio's request,
  2026-11-04), built by `agentItems` in both menus so a local ticket carries the same three lines,
  greyed. Plan mode is the Triage tab's `'plan'` handoff, greyed when `agentProfile.planArgs` is empty
  because `TriageWork` would refuse it after the project is picked. "Run autonomously" is deliberately
  absent: its guardrails (`canRunUnattended`) are evaluated where the Triage tab draws the button, and
  the main process does not re-check them.
- **A handed-over ticket's tab reads `project - KEY: summary`** (Julio's request, 2026-11-25), built
  by `workTabTitle`; a batch reads `project - N tickets`. The summary is read in the main process,
  from the last Jira poll then from `triage.json`, so `TriageWork` still carries keys only; a ticket
  found in neither keeps `project - KEY`. The title is also the session's name (`--name`, the Codex
  thread), through `safeSessionName`, the summary being a colleague's text. `.terminal__tab-label`
  is capped at `56ch` with an ellipsis for it, and every tab's tooltip now starts with its full title.
  The Jira fields the session fills in (story points, parent, labels) are the configured skill's
  business, not this app's: the conventions are a team's, and the app only names the skill.
- **The three copies (ID, title, `ID - Title`) close both menus**, above Delete in a local one, with
  the copied text as the hint. Their wording and texts live in `ticket-menu.ts`, apart from
  `jira-board.ts` because of the NUL character in `ASSIGNEE_NONE`, which the editing tools refuse.
- **`context-menu.ts` has no side effect at import time.** Its dismissal listeners are attached on the
  first open: at module load, two DOM-less test files broke.
- **No example placeholder in the settings.** A greyed example reads like a value that is already saved;
  where a placeholder does remain, it is an inferred value, and it is in very pale italics.

## Git tab

Redesigned on 2026-10-15, on request, after a graph client: a toolbar that opens on the repository
picker, then three columns, the refs on the left, the **commit graph** in the centre and the **detail
of the selection** on the right (the staging area and the commit form for the working tree, the
message and files of a commit or a stash otherwise). Decided with it, and not to be reopened by
accident:

- **It stays in the 460 px strip.** No full-window mode. Everything below is sized for that: about
  seventeen graph rows, the diff taking the graph's place rather than a column of its own.
- **The diff replaces the graph** in the centre, with `← Graph` and Escape to come back. A permanent
  fourth column left both the graph and the diff too narrow to read. Escape is bound on the document
  (a click on a file row leaves the focus on the body), but only while the Git tab shows a diff and
  never from a field, which also leaves the terminal's own Escape alone.
- **Three gestures were added, two were refused.** Added: **Undo the last commit**, **double-click to
  check out**, **drag a branch onto the current one to merge**. Refused: **rebase** by drag and **force
  push**. `pull` stays `--ff-only`: a merge is now an explicit gesture, never something a pull does.

The bullets that follow are the reasons and the traps, the new ones first.

- **The repository is picked from a `<select>`, at the head of the toolbar** (2026-10-22, on request,
  replacing the row of repository tabs). The tabs scrolled sideways once there were more
  repositories than width, so the ones past the edge were out of sight, and the row cost a line of
  the 460 px the graph is sized for. A native select for the reason the Jira assignee filter is one:
  keyboard, screen readers and the dark theme (`color-scheme`) come with it, and the list is only as
  long as the configuration. What the tabs carried, and where it went:
  - **The entries are the names alone**, on request, for clarity: a first version followed each name
    with its uncommitted count (`· 3 uncommitted`, `· clean`). "Where do I have work waiting" is the
    Projects tab's question now; the selected repository's own changes are the WIP row and the
    detail panel.
  - **The tag dots are gone from this tab.** An `<option>` holds text only, and the dots answered
    "which stack is this line" while scanning a column of repositories, a question a single picked
    name does not ask.
  - **The terminal icon is a toolbar verb** for the selected repository, before `⋯`.
  - **The picker raises `gitEditing` while it has the focus**, like the text fields. The panel is
    rebuilt on every git poll, and a select replaced while its list is open closes under the pointer.
    Its `change` lowers the guard **before** `onSelectProject`, whose read the guard would otherwise
    skip, leaving the new repository on `Reading…` until the next poll after a blur.
  - **The toolbar is drawn while the repository is read** (the picker alone): it is the way out of a
    slow read, and a toolbar that vanished on every switch would make the picker flicker away.

- **The graph reads every branch, not HEAD.** `git log --topo-order -n400 --branches --remotes --tags
  HEAD --format=%H %P ...`: `--topo-order` keeps a child above its parents and a branch's commits
  together, which is what lets a lane run straight down; `HEAD` is named because a detached HEAD
  belongs to none of the namespaces; `%H` and `%P` are full shas because the layout matches parents
  against shas it has seen, and an abbreviation is only unique as of the moment git printed it. A
  repository with no commit makes `git log` fail, read as an empty graph and not as an error.
- **`readCommits[0]` is no longer HEAD.** It is the newest commit of any branch. HEAD is
  `GitRepoState.headSha`, taken from the current branch's ref, or from the `%D` decoration on a
  detached HEAD. A test asking "where does the branch stand" asks git (`head()` in the tests).
- **One `for-each-ref` for the three namespaces** (`readRefs`, which replaced `readBranches`): the
  graph needs every ref to hang its labels, and `readRepoState` stays at **five** processes, inside
  `VIEW_CONCURRENCY = 6`; a sixth read would cost a second wave, measured at 1068 ms against 173 ms.
  The display name is the full name minus its namespace, not `%(refname:short)`, which turns into
  `heads/x` as soon as a tag of the same name exists. `<remote>/HEAD` is dropped (a pointer, not a
  branch: a second `origin/main` label on the same commit). An annotated tag is **peeled**
  (`%(*objectname)`), the tag object's own sha being on no row of the graph.
- **`GIT_GRAPH_LIMIT = 400`, and the cut is announced** at the bottom of the graph, for the reason the
  diff's 4000-line cap is: a graph that stops in silence reads like a repository that starts there.
- **`layoutGraph` (`shared/git-graph.ts`) is the whole graph, and it is pure.** The algorithm
  `git log --graph` uses: each open lane waits for a sha; a commit takes the leftmost lane waiting for
  it, and other lanes waiting for it converge and close; the **first parent always continues in the
  commit's own lane**, even when another lane already waits for it, so a branch stays straight down to
  its fork instead of jumping columns at its last commit; other parents join a lane already waiting or
  open one; a parent beyond the limit keeps its lane open to the bottom. **No compaction**: a lane keeps
  its column while it is open, so no line moves sideways for a reason unrelated to it. Every graph bug
  (a line that never closes, a merge landing in the wrong column) is a bug of this function, which is
  why it is tested on its own: linear, merge, octopus, criss-cross, lane reuse, parent out of range.
- **The working tree is a row of the graph** when it has changes: a pseudo-commit `WIP` whose parent
  is HEAD, laid out by the same function, drawn hollow and dashed. Clicking it is how the staging area
  and the commit form are reached.
- **The graph is windowed.** Four hundred rows with an SVG each, rebuilt on every poll, is the freeze
  the diff cap exists to avoid: only the visible rows plus a margin are built (`visibleWindow`, pure),
  absolutely placed in a canvas as tall as the list so the scrollbar is honest. A scroll repaints the
  graph's rows only, through `requestAnimationFrame`, and hands `scrollTop` to the app, because the
  panel is rebuilt whole and the next poll must land where the reader left it.
- **The lane colours are NOT brand values**, and `tokens.css` says so: eight hues are needed, the ramp
  has six and its red is `--primary`, the selection accent no lane may be mistaken for. Each clears
  3:1 (WCAG, graphical objects) on the raised surface and on the inset one of a selected row, in both
  themes. Colours reach the SVG through classes (`git__lane-stroke--N`), never inline.
- **Labels have a column of their own, left of the lanes**, as in any graph client. A local branch and
  its remote twin **on the same commit** are one chip with a `⇅` mark (the twin is in the tooltip);
  once they diverge they sit on different commits and get a chip each. One chip in full, then `+n`,
  the list in the tooltip: the subject is what the row is for, the rule the old refs badge learned when
  `HEAD -> main, origin/main, origin/HEAD` left a merge's subject one character wide.
- **A single click on a ref is a read**: it selects its commit and scrolls the graph to it, only as far
  as needed (`scrollToReveal`), so a row already on screen does not jump under the pointer.
- **Checkout is a double-click** (decided 2026-10-15, replacing the `Checkout` button), on a branch in
  the refs panel and on its chip in the graph, and also on the right-click menu so it can be found. A
  double-click is not made by accident while reading a list, which was the whole argument for the
  button. Still **no stash and no force**. `checkoutBranch` now passes a trailing `--` and refuses a
  name starting with `-`: without the `--`, a branch named like a file of the working tree makes git
  hesitate between switching branch and restoring that file. A **remote** branch is checked out as the
  local branch following it, `checkout -b <name> --track <ref>`, the ref re-read at click time; when
  that local branch already exists it is checked out **as it is**, bringing it up to date being Pull's
  job and not a second write hidden behind one gesture. A double-click on a commit row checks nothing
  out: a detached HEAD is not something to land in by accident.
- **Undo the last commit is `reset --soft HEAD~1`, and it has no dialog.** The branch moves back, the
  index and the files do not, so everything is staged again and nothing is lost; the panel puts the
  undone message back in the form (when the form is empty), so committing again is one click. That is
  what makes a dialog unnecessary, where discard has one. Refused, re-read at click time:
  - in the middle of an operation (git's markers would point at a history that just moved);
  - on the first commit (no `HEAD~1`);
  - on a merge (its first parent is half of what it joined, and the "undone" changes would be the whole
    other branch);
  - on a commit **any** remote-tracking branch contains (`for-each-ref --contains HEAD refs/remotes`),
    not only the upstream: a commit someone can fetch, under whatever branch, is one rewriting would
    pull from under them.
  The toolbar disables the button with the reason (`undoStateFor`, from the graph alone, no process);
  the main process asks git again, the graph being only as fresh as its last read.
- **Merging is a drag of a branch onto the current one, and the drop opens a menu.** It writes nothing
  by itself: a merge changes the branch, so the drop is a question and the menu the answer, Escape the
  way out. That is the difference with the Jira board, whose drop writes at once (a status field, not
  history).
  - **Only the current branch is a drop zone** (its row, its chip, the WIP row): `git merge` merges into
    HEAD, and any other target would mean a hidden checkout first. Tags are not drag sources.
  - **The menu is computed from the graph** (`mergeOptionsFor`): already merged (one disabled entry, so
    the drop does not look like a gesture that failed), fast-forward possible (`--ff-only` first, then
    `--no-ff` for a branch whose history should stay visible), or diverged (`merge`). `isAncestor`
    answering `false` can mean "beyond what was read": it is only used to offer, never to refuse.
  - **It runs in a terminal tab** (`git:merge`, a reserved action id like the commit's), for the reasons
    the commit does: hooks, and a conflict that has to be read. `--no-edit`, or git opens `core.editor`
    inside the pty. A conflict leaves `MERGE_HEAD`, which `sequencer` already reads: the badge, then
    `--abort` / `--continue` from the menu, and the `UU` files in the working tree's list, `Edit` on
    their right-click.
  - **The source is passed by its SHORT name**, verified on a real repository: git writes the merge
    message from what it is given, and the full `refs/heads/feat` produced `Merge branch
    'refs/heads/feat'`. A short name is safe on two checked conditions: it does not start with `-`, and
    no other ref has it, since git resolves a tag before a branch of the same name and would merge the
    tag. An ambiguous name is refused with "merge it from a terminal".
  - The drag carries the ref's full name in its own MIME type (`application/x-oxum-git-ref`) and the
    panel is **not rebuilt while it lasts** (`gitDragging`): replacing the element under the pointer
    cancels the drag, the trap the Jira board and the project table already record.
- **A commit's files are read with `git show --diff-merges=first-parent`, not `diff-tree`.** Verified
  on a real repository: `diff-tree -m --first-parent` **ignores** `--first-parent`, a revision-walk
  option, and lists the merge's files against both parents. Against the first parent is what a merge
  brought into its branch. `git show` also lists the root commit against the empty tree, where
  `diff-tree` needs `--root`. The file of a commit opens as a `commit-file` diff target, same option.
  Requires git 2.31 (2021). A stash, being a merge commit too, shows its tracked changes that way; its
  untracked files live in a third parent this view does not read, and its whole diff stays
  `stash show -p` from its menu.
- **The message and files of a commit are read when it is selected** (`git:commit-detail`), never with
  the graph: four hundred rows would be four hundred reads for the one somebody clicks. A detail that
  lands after the selection moved on is dropped.
- **The selection survives a poll while it still exists**: a commit still in the graph or still named
  by a ref, a stash still in the list. The working tree stays selected while it has changes; once
  clean (a commit was just made), the selection follows HEAD, so the reader lands on what they
  committed and not on an empty panel. The default is the working tree if it has changes, HEAD if not.
- **The working tree's two lists replace the checkbox.** Unstaged above, staged below, each half of
  what the commit form leaves; a `+` / `-` on hover stages one file, `Stage all` / `Unstage all` the
  list. A file staged then edited (`MM`) is in **both** lists, which is the rule below about never
  merging the two columns, made visible.
- **Tags are created, pushed one at a time, and deleted only locally** (added on 2026-10-15, on
  request: "a tag that stays local is not worth much").
  - **Created annotated** (`tag -a`, the message defaulting to the name), from a commit's right-click
    or the `+` of TAGS (HEAD). A tag that may become a release keeps who made it and when. The name is
    validated by `check-ref-format refs/tags/<name>`, and an existing name is **refused**, never
    passed `-f`: moving a tag others may have fetched is the tag version of a force push.
  - **Pushed ONE at a time**, `git push <remote> refs/tags/<name>`: never `--tags`, which publishes
    every local tag at once, test ones included, and the full ref so a branch of the same name is not
    pushed instead (tested). The remote is the current branch's, `origin` otherwise, re-read at click.
  - **Confirmed every time**, by the main process, Cancel by default, where a branch push never is.
    The difference is the point: a branch is pushed twenty times a day and a dialog nobody reads by
    the third is worse than none, whereas a tag is pushed rarely and is close to irreversible (others
    fetch it, and a `v*` tag starts `release.yml` on this very repository). The dialog names the
    commit (sha and subject, the one place a tag on the wrong commit gets caught), the remote, and
    the workflows the tag would start.
  - **The workflows are read narrowly, on purpose** (`tag-workflows.ts`): no YAML parser for this,
    only `on: push` and its `tags` / `tags-ignore` / `branches` filters, with GitHub's rule that a push
    filtered on branches only does not run for tags, and its pattern syntax (`*` stops at `/`, `**`
    does not, a later `!` excludes). Every doubtful case answers "may start". That narrowness is the
    reason the question is asked even when no workflow is found.
  - **Whether the remote has a tag** is a network read (`ls-remote --tags`): git keeps no
    remote-tracking ref for tags, there is no `origin/v1`. Read on Fetch, Pull and after a tag push,
    gestures that talk to the remote already, never on the poll; cached per project for the session.
    A tag is badged `local` only against an answer: unknown draws nothing, the rule the repository
    badges follow.
  - **Deleting is local only, and refused for a tag the remote has**: it would come back on the next
    fetch, a delete that looks like it worked. The remote is asked again before deleting, and a remote
    that cannot be reached refuses rather than guesses. Deleting on the remote is for a terminal, a
    release having possibly been built from the tag.
- **The stash form lives in the refs panel**, behind the `+` of STASHES (name, `--include-untracked`
  unticked by default); the toolbar's `Stash` is the quick one, tracked changes under git's own message,
  and `Pop` pops the newest entry, by sha like every stash write.

- **Reading is pulled, not pushed.** There is no monitor behind this tab: a single row is displayed at a
  time, and probing branches, history and status for every project would cost several times the strip's
  git poll for something nobody is looking at. The renderer asks when it shows the tab, when the
  selection changes, and after every write, which is to say exactly when the answer can have changed.
  The heartbeat, meanwhile, is the git poll's `RowsChanged`: it is the same working tree this tab
  describes.
- **Quick writes go through `execFile`, the commit goes through a terminal tab.** That is not an
  inconsistency, it is the only dividing line that holds: a checkout or a `git add` is instantaneous and
  its result is read in the strip, whereas a commit triggers `husky` and `lint-staged`, which can run for
  half a minute and print everything that explains a refusal. Run silently, that collapses into one
  failure line; run in a tab, it can be watched as if from a shell, which is what the "every action ends
  in a tab" rule demands anyway.
- **The commit message goes through a file, never through `-m`.** Two independent reasons: a message is
  multi-line by convention, so `-m` would let the form decide the message's shape; and the message
  reaches git as **bytes on disk**, so nothing inside it can be read as an option. A subject starting
  with `-` exists, and so does its test.
- **The message file is kept after the commit.** It costs nothing, and when a hook refuses the commit it
  is the only surviving copy of what was typed: deleting it would turn a failing hook into lost work.
- **Amend is a checkbox, armed then clicked.** The same judgement cherry-pick records: a gesture that
  rewrites history must not be one stray click away from the one that does not. Arming pre-fills the
  form with the whole HEAD message (`headMessage`, read via `%B`: `commits[0]` only has the subject,
  and dropping the body would lose the very text an amend edits), never over a draft already typed;
  disarming removes the pre-fill and only the pre-fill. It disarms after use and on every repository
  change, or the next commit would silently rewrite the wrong one. The empty-index rule bends for it
  (`--amend` with nothing staged is a reword), the tooltip names the sha about to be rewritten and
  warns when HEAD is already on the upstream, and the command runs in the same terminal tab with the
  same message file (`git commit --amend --cleanup=strip -F`): it fires the very same hooks.
- **The commit tab carries a reserved `actionId`, `git:`.** It is tied to a project but is **not** one of
  its configured actions: looked up in the action list it finds nothing, so without the exemption case in
  `isUnreachable` every settings save would kill a commit in the middle of a hook. The case is tested,
  like the four others in that function. The merge tab is `git:merge`, its own id so a merge never
  reuses a commit's tab; the exemption is on the prefix and covers it.
- **`run-git.ts` is the only place that calls git.** `execFile` with an argument array and **never a
  shell**: a branch name or a path therefore cannot be read as shell syntax. `git-service.ts` was folded
  onto it rather than keeping its own launcher, otherwise there would be two answers to "how do we call
  git here". Two budgets, not one: 8 s locally, 120 s for the network, a push over VPN not being an
  eight-second operation.
- **`git status --porcelain -z`, never without `-z`.** Without it git **escapes** every non-ASCII path
  (`"src/cr\303\251ation.ts"`) according to `core.quotepath`, which would have to be taken apart, and it
  separates records with newlines that a path can contain. With `-z` the paths are raw. A corollary not
  to lose: a rename occupies **two** fields, and failing to consume the second one adds a phantom file
  and shifts everything after it.
- **The index and working-tree columns are never merged.** `MM` (staged then modified again) is the case
  a single state would flatten, and it is the one where a single list would lie about what the commit
  contains: it appears in both lists. `isStaged` lives in `shared/git-changes.ts` because the renderer
  sorts the lists and the main process holds the commit: two definitions of "staged" would end up diverging, exactly like `verdictFor`
  on the checks side. And `?` is **not** a staged state, which a plain `!== ' '` misses.
- **In a diff, headers are tested before markers.** `---` and `+++` start with the deletion and addition
  characters: read as content they consume two line numbers and shift everything that follows. They are
  therefore recognised **with their trailing space**, which tells them apart from a `----` deleted in a
  Markdown file, a real and tested case.
- **`git diff --no-index` exits 1 as soon as it finds a difference.** That is documented and is not a
  failure: it is the only way to see the content of an untracked file, and treating that exit code as an
  error would show an error message for every new file.
- **`pull` is `--ff-only`, deliberately.** A pull that merges is a merge nobody chose; the merge is the
  drag (above), a gesture of its own with its own menu. A **rebase** stays out entirely: this tab has
  nothing to offer someone standing in the middle of one, and refusing to start it is the only outcome
  it can honestly explain. A diverged branch is merged by dropping its remote branch onto it, or
  rebased in a terminal.
- **`push` becomes `-u origin <branch>` when there is no upstream**, re-read at click time and not from
  what the renderer had seen: this is the first push of every new branch, and a stale answer would turn
  it into an incomprehensible refusal.
- **Fetch, pull and push say what they did, beside the branch.** They are the tab's only invisible
  writes: every other one repaints a list that is already on screen, whereas a push that succeeded and
  a push that was refused look exactly alike from the tab. The answer used to be the window header's
  four-second stamp, at the other end of the window from the button, which in use reads as a button
  that does nothing. `GitPanelState.notice` is that line, an `ok`/`error` pill in the toolbar, before the
  icons. A success clears itself after 8 s; a **failure stays** until it is clicked, being the one that
  must not be missed and the one whose text you want on screen while deciding what to do about it. The
  clearing timer is held on the app so a second push cannot have its line wiped by the first one's
  countdown. Deliberately **not** a confirmation dialog: that was offered and refused, a push being run
  twenty times a day, and a modal in front of each is a modal nobody reads by the third.
- **`Commit and push` lives in the chevron of a split `Commit` button** (since 2026-10-05), beside
  `Generate`, the buttons grouped at the right and the amend moved above the message, at its right:
  the row used to spread five controls over the whole width with `space-between`. It stays an entry
  of the menu, disabled with its reason, when an amend is already upstream, rather than vanishing.
  The chevron path is `CHEVRON_DOWN_ICON` in `icons.ts`, shared with the terminal's shell picker.
- **`Commit and push` is one action and two processes, chained on an exit code.** The commit runs in
  its tab as it always has, and the push runs from the main process **only** if that process exits 0,
  which is what makes a refusing pre-commit hook stop the whole thing. That is not the invented
  completion signal the Worktrees tab refuses to guess at: this process spawned the commit and node-pty
  hands it the exit, hence `runProjectCommand`'s `onExit`, which also fires when the command never
  launched (`-1`) so a chained caller is never left waiting forever. `stopped` is separate from the code
  because a killed process can still exit 0, and a tab the user closed did not finish.
  - The push lands **after** the invoke has answered with the tab, so it reports itself on `GitNotice`,
    a channel to the dashboard alone. A `GitResult` plus the project it is about, since by then the
    reader may be looking at another repository.
  - **Secondary next to a primary `Commit`.** The primary stays the one that touches the local
    repository only; the one that publishes to a branch other people read is named in full rather than
    inherited by muscle memory.
  - **Refused on an amend already upstream**, the one case where a plain push cannot work: git will
    refuse without `--force`, and a button whose only possible outcome is a refusal is a trap. The
    condition is the one the amend tooltip already computes (`hasUpstream && ahead === 0`), and forcing
    is not something a one-click button in this tab offers.
  - No dialog in front of it, on request. The guard is the hook, not a question.
- **No per-repository uncommitted count in this tab any more** (2026-10-22). The repository tabs
  carried one, read off the project poll, which already runs `git status --porcelain=v2` on every
  project; the picker shows names only (above). Should a count come back, three rules it learned:
  the selected repository counts from the on-demand read, so it agrees with the detail panel's lists;
  the others count `GitState.changed`, never `modified + staged + untracked`, which counts an `MM`
  file twice (tested); and a repository the poll has not answered for gets no count, never "clean".
- **Checkout stashes nothing and forces nothing.** A checkout blocked by local changes fails, and git
  itself says which files are in the way. An automatic stash would move work somewhere nobody asked
  for or looked at. It was a **button** until 11.0.0 so that changing the disk was never one stray
  click inside a list; it is a double-click now (above), which keeps that property.
- **A branch name is validated by `git check-ref-format`**, not by a regular expression of our own:
  git's rules are subtler than they look (no `..`, no trailing `.lock`, no `@{`) and an approximation
  either refuses a legal name or lets through an illegal one that git will reject later while talking
  about something else.
- **The panel is rebuilt whole on every poll**, so the message draft, the branch name being typed, the
  selection, the folded sections and the graph's scroll position live in `App`, not in the DOM. And
  refreshing is **suspended while a field has focus** (`gitEditing`), same guard and same reason as the
  table's inline rename, and while a ref is dragged (`gitDragging`). A field opened by a `+` takes the
  focus once, from the action that opened it: focusing it from the render would steal the focus back
  on every poll.
- **A path is truncated on the left, a subject on the right.** The end of
  `src/app/feature/x.component.ts` is what tells two files apart; the beginning of `PROJ-412-…` or of
  `feat: …` is what tells two branches or two commits apart. Hence two classes and not one.
  `direction: rtl` alone is not enough: without `unicode-bidi: plaintext`, the box's direction also
  governs the text and reorders leading or trailing punctuation.
- **The diff is capped at 4000 lines, and it says so.** A generated lockfile runs to tens of thousands of
  lines, and one element per line is what freezes the strip. A diff cut in silence reads like a complete
  diff, so the truncation is announced in the view.
- **No diff opens by itself** (since 11.0.0). The diff column used to open on the first modified file,
  that column being the reason the layout existed; the centre is the graph now, and a diff taking its
  place unasked would hide the very thing the tab is for.
- **`defaultTargetFor` decides which side is shown** from the right-click `See the diff`: the
  working tree when there is something there, the index otherwise. It is also the only choice that is
  never empty, `git diff` returning nothing for a file that is entirely staged. The index/disk button
  only appears for a file that is both at once, the only case where the question has two answers.
- **A menu opened on LEFT click must stop propagation.** `showContextMenu` closes on any `click`
  reaching `document`, which is correct for all its other callers: they open from `contextmenu`, and a
  right click emits no `click`. The `⋯` button is the first menu opened on left click, and without
  `event.stopPropagation()` the opening click travelled on to the dismissal listener and closed the menu
  in the same tick: a button perfectly dead in use, and invisible in tests.
- **The verbs are icons on the right of the toolbar, the status is text on its left.** Undo, fetch,
  pull, push, new branch, stash, pop, `⋯`, at the pane-strip size of the visual grammar (22 px, 13 px
  glyph), each named in `aria-label` and explained in its tooltip. The branch and its badges stay on
  the left: a status read at a glance, which four labelled buttons beside the branch once made
  unreadable.
- **An arrow head is sized against the RENDERED icon, not against the viewBox.** The first version of
  the fetch icon drew its head at 1.3 units in a 16-unit box, about one pixel per barb once rendered at
  14 px: it came out as a whisker and the icon read like a "C". Seen for real, under magnification,
  corrected to 2.2 units.
- **The repository actions are also a menu.** The sequencer's way out, fetch, pull, push, undo and
  "open a terminal here". Right click anywhere on the toolbar, plus a `⋯` button kept for the
  reason that kept the chevron next to the fold double-click: the expert gesture does not have to be the
  discoverable one, but there has to be one. The menu is **rebuilt on every open**, like the Jira
  transitions: its labels depend on the state (`Push` becomes "Push and publish the branch" with no
  upstream).
- **`gitPanelState()` and `gitPanelActions()` are extracted for that.** The menu needs exactly the same
  snapshot as the panel; two places assembling it would end up disagreeing, and the failure would be a
  menu offering a `Push` the panel has already disabled.
- **The graph/detail boundary is draggable, and it is the DETAIL panel's width that is stored**
  (`gitDetailWidth`, replacing `gitListWidth` in 11.0.0, the old value sizing the other side of a layout
  that is gone). The unstored column absorbs every window resize: spare width is worth something to a
  graph and its diffs and nothing to a column of paths and a form. The splitter writes a **custom property** on the grid and not a width on
  the column: a grid track cannot be sized from a drag, but the property that sizes it can. And unlike
  the app's two other splitters, this one **does not refit the terminal**: it moves a boundary *inside*
  the strip, the terminal's box does not move.
- **`git-split.ts` is a third splitter module, not a generalisation.** Same reasoning as for
  `side-resizer.ts`: different axes (height anchored at the top, widths anchored on the right), and a
  resizer's direction is precisely what gets written backwards, which has already happened here. This
  one changed side in 11.0.0 (it sized the list on the left), so its tests were rewritten, not edited.
  All of them are pure, tested functions.
- **`gitHeight` defaults to 460**, the largest of them all, and the redesign was made to fit it:
  this is the tab where you stop glancing and start working, and 250 px would show four graph rows.
- **The terminal icon opens a tab in the selected repository**, among the verbs, just before `⋯`. It
  is not disabled by `state.busy`, like the same entry in the repository menu: it runs no git command.
  When it hung beside each repository tab, it could open a terminal in a repository without selecting
  it; that went with the tabs, the repository menu and the Projects tab covering the case.
  `git__repo-line`, the container that kept that icon a sibling of its tab (a button inside a button
  being invalid HTML), stays for the Pull requests column, which uses it for the same reason.
- **Cherry-pick is on RIGHT CLICK on a commit, never a row button.** A cherry-pick changes **history**,
  so it must not be reachable at all without having been asked for. The graph is scrolled and clicked
  all day long to read commits. It is disabled on HEAD itself, which it would only replay onto itself. The menu is rebuilt on every open, like the repository one: the target branch is in the labels.
- **A sha is validated, for lack of a `--` to hide behind.** `cherry-pick` takes revisions and not paths,
  so there is no separator to neutralise a value starting with `-`: the guard is the hexadecimal pattern
  itself (`SHA_PATTERN`, shared by every command taking a revision, the commit detail included). It costs
  nothing, those shas coming from our own `git log`.
- **`GitRepoState.sequencer` is the mandatory other half of cherry-pick.** A conflicting cherry-pick
  stops with `CHERRY_PICK_HEAD` on disk, and from that state *every* other button in the tab fails for a
  reason that has nothing to do with what was clicked. The state is therefore read, shown as an `error`
  badge next to the branch, and the repository menu offers the way out (`--abort` before `--continue`:
  you open this menu because something went wrong, and `--abort` is the one that cannot make things
  worse). The markers are read through `git rev-parse --absolute-git-dir` and **never** by joining
  `.git/` to the repository path: in a worktree, `.git` is a *file*, so the naive version would answer
  "nothing in progress" for every worktree. Merge, revert and rebase are read at the same price, and a
  repository left in the middle of a rebase misleads exactly as much.
- **`--continue` runs with `GIT_EDITOR=true`.** Without it git opens `core.editor` to confirm the
  message, and an editor opened by a silent `execFile` is a command that never returns: the call would
  sit there until the timeout, the repository still mid-operation and nothing on screen to say so. The
  spelling of the flag varies by operation (`--no-edit` exists for some), the environment variable works
  for all of them.
- **A stash is designated by its SHA, never by `stash@{n}`.** The ref is a **position** in a list that
  renumbers on every `drop` and every `pop`: a ref read thirty seconds ago can name a different entry by
  the time of the click, and a `drop` on the wrong entry is lost work nothing here knows how to get back.
  `applyStash` therefore re-reads the list and looks the sha up in it; a vanished entry is **refused**,
  not approximated. The ref is still displayed because it is what `git stash` prints and what you would
  retype in a terminal.
- **`--include-untracked` is a choice, unchecked by default.** A checkout already refuses to overwrite
  tracked changes: those are the ones a stash exists to set aside. New files, a checkout carries along
  without complaint, so sweeping them up by default would move work nobody asked to move. A verified trap
  that goes with it: with **only** untracked files, `git stash` saves nothing at all and still exits 0, so
  "success" is not "something was stashed", and the message shown is git's own sentence.
- **A stash's diff goes through `git stash show -p`, not through `git show`.** A stash entry is a merge
  commit, and `git show` prints *nothing* for a merge unless asked for a combined diff: reusing the
  "commit" branch would show an empty diff for every stash, which reads as "nothing was stashed".
  Corollary: the `stash` diff target carries the sha, like the writes.
- **A stash's actions are a menu, not buttons.** `pop` and `drop` *remove* the entry, and `drop` removes
  it with nothing on screen able to bring it back: neither belongs on a row you also click to read a
  diff. And `drop`'s label says it is permanent: the reflog keeps the commit for a while, but **this tab**
  cannot find it again, and promising a recovery it does not offer would be worse than announcing the
  loss.
- **Discarding a change is a right-click on the file, and the only write here that is confirmed.**
  Three guards, and none of them is redundant. The **gesture** keeps it out of reach of a stray click
  in a list that is clicked all day to read diffs, exactly as cherry-pick and the stash operations
  are. The **dialog** is raised by the main process, on the window, before a single file is touched:
  it names the files (up to eight, then a count) because "3 files" is not enough to catch a selection
  that was one row off, and `defaultId` is Cancel so a stray Enter does nothing. A cancel comes back
  as `ok: false` with a message, which is what it is from the renderer's side; nothing there ever
  learns whether the dialog was answered or the command refused, and neither deserves a different
  line. The confirmation is in the main process for the reason every other question in this app is:
  a page under this CSP has no dialog worth the name, and a modal of our own is the pattern that got
  the settings modal removed.
- **A changed file opens in the Explorer's editor from its right-click** (added on 2026-10-07, on
  request): `Edit` shows the Explorer tab and opens it in the panel there, `Edit in a window` keeps
  this tab on screen beside the file. It is the Explorer's editor and not a second one, so the path
  goes through the same two gates, unsaved changes are tracked and a file is never open twice.
  Neither entry is held off by `busy` or a half-done cherry-pick, which the stage and discard entries
  are: opening a file runs no git command, and a conflicted file is the one most worth opening.
  `isDeletedOnDisk` greys them out for a file with nothing left on disk, reading the conflict
  columns first: `UD` and `DU` leave the surviving side's version in the working tree, only `DD`
  leaves nothing.
- **`discardPaths` re-reads the status, like `applyStash` re-reads the stash list.** The renderer's
  snapshot is up to a poll old, and in that window a file can have been staged, committed or created:
  acting on a stale classification would `clean` a path git now tracks. A path with no change left is
  **refused** with "refresh the list", never approximated. Two commands because git has two answers:
  `restore --staged --worktree` for a tracked path (the index half is not optional, `MM` being exactly
  the case where leaving it behind would put the discarded change straight into the next commit), and
  `clean -f` for an untracked one, which has no HEAD version to go back to and is therefore *deleted*.
  The menu label and the message say which of the two is happening, since they are not the same
  promise. A **rename** contributes both of its paths (`change.from` alongside `change.path`): git
  reports it as one record carrying the new name, and restoring only that leaves the old file deleted,
  which is the worse half of the change the reader asked to be rid of.
- **What this tab still does not do, and why**: no conflict resolution, no rebase of any kind, no force
  push, no moved or remotely deleted tag, no hunk-level staging. The reason has not changed: they leave the repository in an intermediate state this
  strip could neither show nor finish, and conflicts stay displayed as `error` in the list rather than
  drowned among the modifications, precisely to send you to the terminal. **Stash**, on the other hand,
  has left that list, and the argument deserves its epitaph: it was aimed at the *gesture* nobody wanted
  (an automatic stash behind a checkout) and not at the object. A stash is a named, listed, complete
  snapshot, and creating one leaves a clean tree. What had to come with the view is the outcome of a
  conflicting `pop`, hence `sequencer`.

## Worktrees tab

- **`git worktree list --porcelain` is the only authority.** A scan of a conventional worktrees folder
  cannot do two things this needs: it misses a worktree created somewhere else (there is one sitting
  next to its own clone in this very workspace), and it cannot tell a live checkout from an entry whose
  folder has been wiped. git answers both, and it answers `locked` and `prunable` for free. The same
  conclusion the shell helper reached before this tab existed.
- **The main checkout is excluded by comparing paths, normalised.** git prints `C:/repos/web-app` while
  a configured project holds `C:\repos\web-app`, so a raw comparison never matches and **every** project
  grows a phantom worktree row that is really itself. Separators folded, case folded (Windows only, and
  git spells the drive letter as it was stored). Pinned twice: once on a fixed string, once on a real
  temporary repository, because only the second proves the format git actually prints.
- **A record ends at the next `worktree` line or at the end of the output**, never at the blank line
  alone: an output that does not end with one would lose its last worktree. Unknown attributes are
  ignored rather than treated as the start of a record, so a future git can add one without breaking the
  parse.
- **`locked` and `prunable` arrive with or without a reason.** `locked` alone is a locked worktree, so
  reading only `locked <reason>` reports it as unlocked, which is the opposite of what it is. Hence
  `string | null` and not a boolean plus a message.
- **The row carries the branch from the registration, not from its `GitState`.** It is the only one that
  survives a folder that is gone: git still knows which branch a prunable worktree was on, while a
  `rev-parse` inside a missing directory can only fail.
- **The working tree is read with `readGitState`, the project table's own function.** It costs two git
  calls per worktree more than a narrower read would, and it is worth it: the alternative is a second
  definition of "modified", "clean" and "ahead" drifting next to the first, which is the failure
  `verdictFor` and `isStaged` already record. `presentGit` then paints these rows with no new presenter.
  Its `stashes` is deliberately not shown: the stash list belongs to the repository, so every worktree
  of one clone would report the same number while looking per-worktree.
- **A prunable worktree is not read at all**, and its terminal button is disabled. Reading it would
  produce an error saying less than the badge does, and a shell opened on a missing folder starts
  wherever the profile's own directory is, which looks like a button that aimed at the wrong row.
- **A flat list, no repository column.** The one tab of the strip that does not select a repository
  first, and that is its reason to exist: the question is the one that spans clones ("where are my
  checkouts, which one holds work I have not committed"), and a column to click through answers it one
  repository at a time, which is the laborious version it replaces.
- **The row is a grid with fixed tracks, and that is load-bearing.** Each row is its **own** grid, so an
  `auto` or `fr` track is sized from that row's content: the first version sized the name and the branch
  that way and no two lines agreed on where either began, which is the alignment a grid was chosen for.
  Only two tracks are free, and both are safe: the branch absorbs the leftover width and is left-aligned
  so its start still lines up, and the state column is `auto` but right-aligned against the terminal
  button so its badges line up on the edge that is read. Same answer as `.issue`, and the same reason.
- **The row IS the button, and clicking it opens a terminal.** A real `<button>` and not a `div`
  carrying one, which is what makes the whole line the target and keeps the row reachable with Tab and
  answerable with Enter. It goes through `openShell` with a `cwd` and no `projectId`, since a worktree is
  not a project and there is nothing for reuse to key on: every click therefore spawns a tab. That was
  the argument for keeping the gesture on a button until 5.2.0, and it lost to use, a whole-row target
  being what everything else in this strip taught the hand to expect. A prunable row is `disabled`, which
  is also the one state that keeps it out of the tab order without hiding it.
- **The life-cycle menu sits BESIDE the row, in a `.worktree-row` wrapper.** The row was a button
  precisely because it had a single gesture and therefore no second control to nest, and a `<button>`
  inside a `<button>` is invalid HTML that browsers silently rearrange. When the second gesture arrived,
  the answer was a **sibling** rather than the `div` a pull request row uses: the row keeps its
  keyboard reachability, and the wrapper's fixed 22px track keeps every row's dots on one vertical line,
  the same job the row's own tracks do for the names. The dots are visible at rest and not on hover,
  unlike `.icon-button--row`, and that is the point of the whole feature: these gestures moved out of
  the terminal because the command for them is easy to forget, and an affordance nobody sees until they
  hover the right line does not fix that.
- **No terminal glyph on the row, and it is not an oversight.** The row carried one until the life-cycle
  menu arrived, on the grounds that it would otherwise be a wide clickable strip with nothing on it
  saying what a click does. Two glyphs at the end of one line is the worse problem: they read as two
  buttons and only one of them is, and the one that is not was labelling a gesture the whole row already
  performs. The row's `title` and `aria-label` still name where the click leads, the hover highlight
  still says the line is one target, and a `prunable` row is told apart by its pill rather than by a
  dimmed drawing. `pull-list` keeps its glyph because there the terminal genuinely is a *second*
  gesture, on a row whose own click opens a browser.
- **`.worktree__menu` sets its own 22px, and that width is load-bearing.** `.icon-button` defaults to
  24px while the wrapper's track is 22px, so an icon button left at its default size overflows by two
  pixels; `.pulls__list` scrolls on one axis, CSS resolves the other from `visible` to `auto` when it
  does, and those pixels come back as a horizontal scrollbar under the whole tab. It does not take
  the `.icon-button--row` class that would size it, because that class's other half is the hover fade
  this button deliberately refuses. Anything given a fixed grid track here has to be measured, not
  assumed.
- **Read when the tab is shown, then on `RowsChanged`.** No monitor, like the Git tab, and for the same
  reason: it is the widest read of the strip (one `worktree list` per project, then a status per
  worktree), and doing it for a hidden tab is work for nobody. It needed no editing guard for as long as
  it held no field, and its own note said that was a property to remember before giving it state. It has
  state now: `worktreesEditing`, raised while the creation field or a rename field is open, because a
  poll landing mid-typing rebuilds the bar or the row the cursor is in. Skipping a read costs nothing
  here, the next poll being ten seconds away.
- **Projects with no worktree stay in the payload.** The summary says "eight across two of seven", and a
  project silently absent from a list cannot be told from one the tab forgot to look at. An unreadable
  project is counted apart for the same reason, and its error sits **above** the rows rather than
  replacing them: one broken project must not hide the worktrees of the six that answered.
- **The tab spawns the life cycle, it does not implement it.** Until 5.3.0 the rule was that the tab
  creates and removes nothing, and the reason was never "a list must not delete": it was that
  `git worktree add` and `remove` have rules a list would have to **reimplement** to be trustworthy (a
  shared `node_modules` junction to unlink *before* the removal, or it survives as an orphan; a refusal
  on a folder git no longer knows about; a stale registration to prune rather than delete), and getting
  one wrong deletes work. That reason still stands, and it is exactly why the gestures now run a shell
  helper (`wt new` / `mv` / `rm`) in a terminal tab instead: the rules live in one implementation, used
  from the terminal every day, and this app spawns it rather than racing it. Same choice as the Jira
  tab's `dev <TICKET>`, which does not create a branch either. Writing a second copy of those rules in
  TypeScript is the drift `verdictFor` and `isStaged` already record.
- **The helper is called bare, never by path**, and `resolveBashProfile` picks the shell. It is a shell
  **function** (a script's `cd` would die with its subshell), so it exists only in a sourced profile,
  and `bash -ic` is what expands it, exactly as it is what expands `dev`. A machine without it prints
  `wt: command not found` in the tab, which names what is missing where the command was going to run.
- **The renderer sends an intent, never a command line.** `WorktreeCommand` says "remove this label, and
  the branch with it"; `buildWorktreeCommand` in the main process turns that into arguments, and the
  repository comes from the **configured path's basename**, not from the payload and not from the
  project's label, which the user can rename. Labels go through a whitelist rather than an escape, like
  `ISSUE_KEY_PATTERN`: the one quoting bug that matters here removes the wrong folder. `-f` and `-d` are
  read with `=== true`, the string `"false"` being truthy and the flag it would arm being the one that
  throws work away.
- **The pattern is anchored**, `^label$`. The helper matches unanchored across labels, repositories and
  branches, so a bare `PROJ-12` also matches `PROJ-123` and the helper refuses on the ambiguity: safe,
  but it turns a click into a trip to the terminal. If the helper ever stopped treating the argument as
  a regular expression, an anchored pattern would match nothing and it would act on nothing, which is
  the direction worth being wrong in.
- **`--force` is on the menu of a dirty row and nowhere else.** That is the whole argument for these
  gestures being here rather than in the terminal: the list has just read whether the folder holds
  uncommitted work, so it can offer the destructive entry only where there is something to destroy, and
  label it with the count. A plain `Remove` never carries a flag, so git refusing it is a normal, useful
  outcome. `-d` stays a separate entry, and the helper still keeps an unmerged branch and says so.
- **A prunable row keeps its menu while its own button is disabled**, and the menu holds one entry.
  There is nothing to rename and nothing to discard; what is left is a registration git is waiting to be
  told to drop, which is precisely what such a row is for.
- **The tab is focused before the list is re-read, and that read is the only one.** The helper is still
  running at that point, so what it catches is the state before the command finished; the next git poll
  is what settles the row. Inventing a completion signal would mean this app deciding when a command it
  did not run is done. It is also why the tab is brought forward at all: the helper is the only thing
  that will say git refused, and silence after clicking `Remove` reads as success.

## Triage tab

> **The tab itself was replaced by the Decisions tab in 14.0.0.** What follows describes the
> analysis service and `triage-panel.ts`, which no tab mounts any more; the Tickets tab still runs a
> single-ticket analysis through the same service.

- **A headless Claude Code run, not a terminal tab.** This is the one deliberate exception to "every
  row action ends up in a terminal tab", and the dividing line is the same one the Git tab draws
  between a quick write and a commit: a tab is the right home for a command whose **output** is the
  point, whereas here the output is a payload the tab has to parse and group. It therefore sits with
  the services that call `gh` and Jira from the main process. What the rule protects, that no work
  happens where the app can neither show nor stop it, still holds: the run shows as a state on the
  sprint row and the process is killed on timeout.
- **The prompt goes in on stdin, never as an argument.** Twenty tickets with their descriptions is
  tens of kilobytes, past what a Windows command line accepts, and the failure mode would be a
  truncated prompt rather than an error.
- **The run may read, and only read** (`--allowedTools Read Grep Glob`, `cwd` on `projectsRoot`).
  Reading the code is the difference between "this needs the backend" and a guess from the title;
  an analysis is not a change, so nothing may write or execute.
- **No `--bare`.** That mode requires `ANTHROPIC_API_KEY`, while a normal install is signed in
  through OAuth: the run would fail on authentication for a reason foreign to the tab. Verified.
- **`stream-json`, not `json`.** The plain envelope arrives once, at the end, so a run of several
  minutes would have nothing to show while it worked. The streamed form emits every tool call as it
  happens, which is what the progress line is made of. It needs `--verbose` in print mode, and it is
  line-delimited: the output is split on newlines with the remainder carried over, because a pipe
  cuts wherever its buffer ended and an event routinely arrives in two pieces. Parsing per chunk
  would drop exactly those, silently, and the run would look frozen while it was working.
- **The closing `result` event's `is_error` is checked, not just the exit code.** A refusal or an API
  failure arrives with a successful exit and an error inside the JSON; trusting the code alone would
  show an empty triage as a successful one. A clean exit with no `result` event at all is reported as
  a failure rather than as an empty answer.
- **Sprints come from the Agile API, never from an issue's sprint field.** That field is a
  `customfield_xxxxx` whose number differs per site, which is exactly why story points are not shown
  in the Jira tab either. `/rest/agile/1.0/board/{id}/sprint` answers the same question by name. A
  Kanban board has no sprints and answers 400: that is skipped in silence, not reported.
- **A failed run keeps the previous verdicts and only carries the new error.** The stored result is
  the whole point of the tab, and an analysis costs a minute: wiping a usable answer because of a
  network blip would punish the reader for the weather. The error line sits above the old list,
  saying the list is the old one.
- **The result lives in `triage.json`, not in `settings.json`.** It is a result and not a
  preference, it is rewritten by a long-running job, and a settings save must never be able to drop
  it. Keyed by sprint id, which survives a rename.
- **A ticket the model forgot is added back as `unclear`, never dropped.** A ticket silently missing
  from a triage reads exactly like a sprint that does not contain it, which is the one failure
  nobody would notice. Same reasoning for an unknown verdict: it falls back to `unclear`, the honest
  statement being "this was not classified".
- **`readResult` normalises through the same functions a fresh answer goes through, and the cast is
  gone.** The verdict read off disk was `entry['verdict'] as TriageVerdict` with nothing but a
  `typeof` behind it, so the file could put any string into an exhaustive lookup and render
  `undefined` under a heading nobody computed. Disk and model answer are the same untrusted string,
  and validating them differently is how one of the two starts lying, which is the rule
  `nearestStoryPoints` had already recorded one line below. `readResult` is exported and tested for
  that reason, and it is the **only door** a stale shape comes through: `carried`, in an incremental
  run, reads a store nothing else fills.
- **A stored `"backend"` migrates itself, and writing a mapping for it would be the mistake.** After
  the split it is a verdict nobody defines, so it lands on `unclear` by the rule above, and its
  `reason` survives untouched, which is where the information actually was. `ready` plus a backend
  domain would claim a judgement no run ever made, and would drop those rows straight into the batch
  button; `blocked` would be right for the half of the population that was a blocker and invented for
  the half that was server work, and nothing on disk tells the two apart. The accepted cost is that
  those rows sit under `Unclear` until the sprint is analysed again, which is this tab's remedy for
  everything.
- **A row with no verdict is no longer dropped.** Only a missing `key` still removes it, a row with
  no key being one that cannot be worked, dismissed or refreshed. The verdict half of that guard was
  the same silent deletion the paragraph above forbids.
- **A finished ticket is never analysed, and never stays on screen.** Two halves of one rule, and
  both were missing. The selection skipped `done` nowhere, on the written grounds that "the sprint
  search already excludes it", and that was simply false: `readSprintIssues` calls the Agile API's
  `/sprint/{id}/issue`, which takes no status filter and hands back a sprint entire. Every run was
  paying a model to decide what could be started on tickets that were already closed. And a ticket
  finished **after** its analysis kept its row for good, since the live refresh updated its status
  and nothing else, so a `Ready` verdict sat in the counts and inside the batch button long after
  the work had shipped. Now `selectIssues` skips `done` with a count of its own, and
  `applyLiveToTickets` removes a row the refresh finds finished.
- **Removing beats greying out, and it is the only live change that removes.** The tab answers "what
  can I start"; a closed ticket has no answer left to give, so a row kept with a fresh status would
  still be counted, still be in `readyKeys` and still be inside an unattended batch. The verdict rule
  survives untouched, because nothing is rewritten: the row leaves. A reopened ticket comes back
  through the next analysis, the sprint search returning it and no stored verdict covering it any
  more.
- **Only an explicit `done` drops a row, never a key the search failed to return.** Absence is not a
  stage: a capped query, a permissions blip or a ticket moved out of the project all look the same
  from here, and the existing rule already says a missing key keeps what it had rather than being
  blanked. Deleting on absence would throw away a paid verdict for a network hiccup.
- **`applyLiveToTickets` is pure and exported, like `selectIssues`.** The store cannot be imported
  into a test without Electron behind it, and this is the second place where a mistake is silent: a
  row wrongly kept is a finished ticket in the batch button, a row wrongly dropped is an analysis
  gone. It returns `null` for "nothing moved" rather than an equal array, which is what stops the
  refresh rewriting `triage.json` every time the tab is shown.
- ⚠️ **A ticket past `LIVE_REFRESH_KEY_CAP` is never refreshed, so it is never dropped either.** The
  same staleness the status column has always had, except the consequence grew: it used to be one
  word out of date, it is now a row that outstays its usefulness.
- **A ticket already in progress is never analysed.** The tab answers "what can I start", and a
  ticket somebody is on has had that question answered by the fact of being started: paying a model
  to classify it buys a verdict nobody will act on, and it pushes what matters down a list capped by
  what a strip can show. Read from `statusCategory` and never from the status name, the same rule
  that makes `presentStage` what it is: "In review" and "Développement" are one stage under two
  words, and a filter matching the string "in progress" finds neither. `done` is deliberately **not**
  filtered here: the sprint search already excludes it, and a second authority on the same exclusion
  is how the two would drift.
- **A run reads the whole sprint, minus what is in progress. There is no scope.** An `All` / `Mine`
  pair of sub-tabs sat at the top of the sprint column until 5.8.1, matched on the token account's
  `accountId`, and it was **removed on request**: it did not behave as expected in use. The epitaph
  matters more than the feature, because the removal is not a verdict on the idea:
  - **No defect was found in the code**, and it was looked for. The scope was stored, repainted and
    travelled with the click; `assignee` was requested from the Agile API and `accountId` compared,
    never a display name or an email, which Jira Cloud hides behind a privacy setting.
  - **The likeliest explanation is not a bug at all**, and it is the one to check first if a scope is
    ever wanted again: in-progress tickets are skipped **before** any other rule, so a sprint whose
    tickets assigned to you are mostly started leaves `Mine` legitimately empty, which reads exactly
    like a filter that matches nothing. Two subtractive rules stacked on the same list is the shape
    that produced it, and any second rule added to `selectIssues` will have it too.
  - What went with it: `TriageScope`, `TriageResult.scope`, `TriageSkips.notMine`, the `myAccountId`
    read in the service, the scope parameter on the `TriageAnalyse` channel, and `.triage__scope`.
    `selectIssues` keeps its shape, returning a selection **and** its counts, which is what a
    narrowing rule needs: putting one back is a branch there rather than a change of contract.
- **Two run buttons, and the second one only ever adds.** `Analyse the tickets not yet analysed`
  (play + plus) sits to the LEFT of `Analyse`, so the full run keeps the end-of-row slot a cursor is
  already trained on. It is the everyday gesture: the PO drops three tickets into a running sprint,
  and re-reading the nine already classified costs minutes and tokens for verdicts nobody asked to
  change. What it skips comes from `triage.json` and **never from a creation date**: "added today"
  and "not yet analysed" only agree until a ticket created before a run is moved into the sprint
  after it, and a date would silently miss exactly that one. The stored analysis is the only record
  of what has actually been read.
  - **It is not the `mine` scope coming back.** That one narrowed what the tab was about and left the
    reader with a shorter list for an invisible reason. This one leaves the list a **superset** of
    what it was: an incremental run adds rows, and its only subtraction is a ticket that has left the
    sprint, which is a row about another sprint's ticket rather than an answer being deleted.
  - **The epitaph's warning still applies and is answered by the counts.** Two subtractive rules
    stacked on one list is what made `Mine` look broken, and `selectIssues` now has exactly that
    shape. Hence `TriageSkips.alreadyAnalysed`, the order being fixed (in progress first, so a ticket
    matching both is counted once and the two modes report the same `inProgress`), and the coverage
    line stating `9 kept from an earlier run`.
  - **A row that is now in progress is kept by a merge**, unlike by a full run which simply is not
    given it. This mode adds verdicts and does not delete them, and the live-field refresh is already
    what keeps such a row's status true.
  - **The mode travels with the click**, like the sprint id, and is **not** stored with the result.
    What a reader needs afterwards is what the run left out, and that is counted in `skipped` rather
    than inferred from a mode. Anything unrecognised on the channel becomes `full`: re-reading a
    ticket that already had a verdict costs minutes, while an unintended `new` would leave tickets
    unclassified and look like a sprint that holds fewer than it does.
  - **Both buttons are always drawn**, including on a sprint nobody has analysed, where they do the
    same thing. A button appearing once a result existed would shift the other sideways between two
    states of the same row, the reason every verdict keeps its sub-tab at zero.
- **A verdict carries its own `analysedAt`, because a merged list has no single age.**
  `TriageResult.analysedAt` is when the sprint was last **read**, which after an incremental run is
  not when most of its rows were concluded; the bar's "Analysed just now" over ten week-old rows is
  the lie the per-ticket stamp prevents. It is stamped in `parseTriage`, where a `TriagedTicket` is
  built, so a field added to the type cannot arrive empty from its one construction site. Shown by
  `describeTicketAge` in the overview and **only when it disagrees** with the bar: a line repeating
  the age above the list teaches nothing. A row stored before 5.11.0 has no stamp and is left
  undated rather than dated from the result, which is the exact claim the stamp exists to stop.
- **What was skipped is counted, stored and shown.** `TriageResult` carries a `skipped` count and the
  bar states it next to the age. This is the same rule that adds a forgotten ticket back as
  `unclear`: a shortened list and a short sprint are the same picture, so "No ticket in this sprint"
  over nine in-progress tickets is the tab lying about what it read. `describeCoverage` and
  `describeEmptyResult` are pure and tested, being the only places the difference is ever stated.
- **A stored analysis written before 5.8.1 carries a `scope` and a `notMine` count**, and they are
  simply not read: `triage.json` is parsed key by key, so an unknown one is dropped. An old analysis
  loses those two fields and keeps everything a reader acts on.
- **A row can be removed from a result, and that is the one deletion needing no confirmation.**
  Right-click on the ticket, plus a `Remove from the list` button in the overview: the expert gesture
  does not have to be the discoverable one, but one of them has to be, the same pairing as the Git
  tab's `...` button. It edits `triage.json` and touches nothing in Jira, and the next run on that
  sprint brings the row back, which is exactly why no dialog stands in front of it, unlike a stash
  `drop` or a discarded change. It is what a verdict cannot express, "this one is dealt with", and
  the reason that is a gesture rather than a sixth verdict: a verdict is what a run concluded, and
  only another run may replace one. The **empty result is kept** rather than deleted with its last
  ticket: `analysedAt` is what says a sprint was looked at, and dropping the entry would make a
  sprint you cleared look like one nobody ever ran.
- **The summary and assignee shown are Jira's, never the model's.** It is asked to classify, not to
  restate; letting it rewrite a summary would put text on screen that does not match the ticket.
- **One analysis at a time**, and every `Analyse` button is disabled while it runs: they share a
  single process and a single file.
- **One ticket can be analysed alone, from the Tickets tab** (`analyseTicket`, channel
  `TriageAnalyseTicket`, decided with Julio on 2026-11-04). The same run, prompt and model; the
  ticket and its open sprint are read in one call to the Agile API's issue resource
  (`readIssueForTriage`), which names the sprint where the platform API only has a site-specific
  customfield. The rules that differ from a sprint run, each on purpose:
  - **A ticket in progress is analysed.** The sprint rule above skips it because nobody asked; here
    somebody asked by name. A done ticket is refused: its row would be dropped at the next refresh.
  - **The verdict is merged, never a result rewritten** (`mergeTicketVerdict`): the row with the same
    key is replaced where it stood, a new key goes last, and the sprint's `analysedAt`, `skipped` and
    `error` are kept, because one ticket did not read the sprint. A sprint never read as a whole keeps
    `analysedAt: ''`, and its bar says "Sprint not analysed as a whole" (`describeSprintAge`).
  - **The stored result is read after the run, not before**, so a row dismissed meanwhile stays gone.
  - **A failure touches neither `triage.json` nor the tab's `error`.** One ticket failing says nothing
    about the sprint analysis on screen; the reason goes back to the Tickets tab's strip.
  - **Every refusal is answered**, unlike a sprint run started while another runs: the click comes from
    a tab that cannot see this one's state. That includes a sprint missing from `sprintList()`, refused
    rather than stored, since the Triage tab would never display it.
  - `running` holds the sprint id and `progress.key` the ticket, so that sprint's buttons grey out and
    the job card reads `Ticket analysis`.
- **`/browse/<KEY>` comes from `boardUrl`, shared with the Jira tab.** Two builders of the same URL
  would drift, and that form is the only one Jira Cloud resolves for every project style.
- **Four verdicts and a domain, where there used to be five verdicts.** `unclear` and `blocked` earn
  their place for the original reason: a ticket whose description is too thin to act on is a
  different problem from one nobody can move today, and merging them hides the one a single sentence
  would fix. `backend` did not. It was two facts wearing one label, "the front-end cannot build this
  because the endpoint does not exist" and "this work belongs to a server", and they pull in opposite
  directions: the first stops being true the day somebody ships an endpoint, the second never stops
  being true. A reader sorting on one of them was always sorting on the other by accident. The
  blocker is now `blocked`, with the missing field named in `reason`; the side of the stack is
  `TicketDomain`, on its own axis, and a specified server ticket is `ready` like any other. The
  sub-tabs stay the verdicts, because they answer "what can I act on today" and a domain never has.
- **The domain axis also stopped the tab saying "not for you".** `backend` was written when the
  reader only worked on the front. Both sides are in scope now, so what the domain decides is not
  whether the work is his but which workflow an unattended run would follow: a front-end ticket gets
  a dev server and a team announcement, a backend one gets neither. That is also why `unknown` blocks
  an unattended run rather than merely looking untidy.
- **`domain` has an `unknown` member and it draws nothing.** The same answer `unclear` already is for
  a verdict: "this was not classified" is a statement, not a hole. A member rather than `null`,
  because every lookup here is an exhaustive `Record` and that exhaustiveness is what turned removing
  a verdict into a compile error instead of a hunt; `null` would buy a conditional at every site and
  give it up. The chip is simply absent, one reading "unknown" being a word read to learn nothing.
- **The `100% agent` flag has two authors, and only one of them is stored.** The analysis answers
  `autonomous` against criteria spelled out in the prompt; the app then re-judges it against
  `canRunUnattended`, whose rules are ours. `claimsAutonomy` on disk is the **claim**, never the
  conclusion: storing the conclusion would leave a `true` asserting a rule set that no longer exists
  the moment a guardrail is tightened, with nothing on screen able to say so. Kept apart, a tightened
  rule takes effect on the next paint rather than on the next analysis. The verdict rule is untouched
  by this, the claim being what a paid run concluded and nothing editing it; what is derived is the
  app's own veto.
- **Four guardrails, and each one is a fact nobody has to interpret.** The verdict is `ready`, the
  rule `readyKeys` already records, that a batch of parked tickets asks an agent to decide for you
  and an unattended run is that batch with the human removed. The domain is known. The estimate is on
  the scale and at or under `AUTONOMY_MAX_POINTS`, **`null` included as a refusal**, because "end to
  end with nobody watching" plus "no idea how big" is a claim with nothing behind it. And the
  description was not truncated.
- **The truncation guardrail is the only one about our own prompt, and it is the cheapest.**
  `trimDescription` cuts at `DESCRIPTION_LIMIT` and says so, and a consolidated story's tail is where
  the acceptance criteria live. The model sees the marker and cannot know what is behind it, so this
  is the one rule it could never apply to itself. `DESCRIPTION_TRUNCATED_MARK` lives in
  `contracts.ts` and not beside the prompt: two copies is a guardrail that stops firing the day
  somebody rewords the prompt, with no error anywhere.
- **"The ticket has a resolvable repository" is not a guardrail, and it is the one that sounds like
  one.** This tab asks which repository and never guesses, so there is no ticket-to-repository
  mapping here to resolve against. The real precondition is "is any project configured", which the
  handoff menu has always answered. In the pure function it would have forced an argument every
  caller had to invent.
- **`AUTONOMY_MAX_POINTS` is quoted verbatim in the prompt**, and a test reads it back out of the
  built prompt. The model has to be judged by the rule it was given, or the app vetoes answers to a
  question it never asked and the reader watches a flag disappear with nothing saying why. Prompt and
  guardrail drifting apart is the one failure mode of the whole two-author design.
- **`autonomyBlock` returns the reason, not a boolean**, and the row says it. Every guardrail is one
  more silent way the flag vanishes; a chip reading `agent blocked` whose tooltip says "the analysis
  said yes, its description was cut short" is the difference between a rule and a mystery. The order
  of the rules is fixed and tested, being the order the reader is told about.
- **`triage-autonomy.ts` is in `shared/`, like `pull-review.ts`.** The renderer paints the chip and
  builds the batch today, and the unattended runner caps the same batch tomorrow: two answers to "may
  this run with nobody watching" would drift, and the drift would be an agent started on a ticket the
  tab had refused.
- **`Analyse` is a play triangle, and deliberately not `.icon-button--row`.** A magnifier was tried
  first and read as "search", which is what the button is not: it launches a job that takes minutes,
  and play is the one glyph nobody has to be taught. The terminal icons of the pull request and Git
  lists fade until their row is hovered, which is right for a secondary affordance beside a row
  whose main gesture is elsewhere; this one is the tab's primary action, and a button nobody sees
  until they hover the right row is a button nobody finds. Its two paths stay in `triage-panel.ts`
  rather than moving to `icons.ts`, the rule that keeps the sync arrows in `git-panel.ts`.
- **A run is watchable, not just "busy".** A pulsing 14px icon was the first attempt and it is far
  too quiet for an operation of several minutes. The tab now streams the run: an indeterminate bar,
  the line the model is currently on (`Reading schema.graphql`), the step count and the elapsed
  time. That combination is what tells a slow run from a stuck one, which is the only question being
  asked while you wait.
- **The bar is indeterminate, and that is a decision.** Nothing here knows how long a run takes, so
  a bar filling at an invented pace would be a promise the tab cannot keep, and the first slow sprint
  would make every later one untrustworthy. No `aria-valuenow` either: inventing one would tell a
  screen reader a percentage the sighted view is careful not to claim.
- **The bar is striped, not a travelling segment.** The first version slid one 40%-wide chunk from
  `left: -40%` to `left: 100%`, so the chunk sat entirely OUTSIDE the track at both ends of its
  cycle, and `ease-in-out` made it linger there: the track read as empty for a good part of every
  loop, which is exactly what a stopped run looks like. A repeating gradient fills it at every
  instant. `background-size` is one full horizontal period of the stripes (12px across a 45 degree
  gradient is 12 x sqrt(2) on the x axis) and the animation shifts by exactly that: any other value
  leaves a visible jump once per loop. Under `prefers-reduced-motion` the stripes stay and simply
  stop, since a flat fill reads as a finished bar and the elapsed clock beside it keeps counting.
- **`min-width: 0` on the status line.** A flex item refuses to shrink below its content, so without
  it the ellipsis never fires and a long file name pushes the elapsed clock out of the bar. Same
  trap as `.workspace`, which has to be allowed to shrink for the same reason.
- **The elapsed clock ticks in the renderer.** Progress is pushed on events, and those can be twenty
  seconds apart while a file is read: without a timer of its own the line would freeze and look
  exactly like a run that had died. It exists only while something runs.
- **Pressing `Analyse` selects that sprint first.** Otherwise starting a run on a sprint you are not
  looking at leaves the panel on another one, and the progress you asked for is on a screen you
  cannot see.
- **The running bar replaces the verdict counts, it does not sit beside them.** Those counts
  describe the *previous* analysis; next to a live status they would read as the one being produced.
- **One sub-tab per verdict, sharing `.subtab` with the Git and pull request tabs.** The list used
  to stack all five behind headings, which meant scrolling past what you cannot act on to reach what
  you can. The counts sit **on** the tabs for the reason they sit on `Mine` / `All`: a count you
  have to switch view to read makes choosing a tab a guess, and it is also what makes the split
  safe, since nothing is hidden silently. Sitting on `Backend` you can still see that four tickets
  are ready. Empty verdicts keep their tab: "Ready 0" is an answer, and a tab that comes and goes
  between two analyses moves the others under the cursor.
- **Tab labels are short, the full sentence is the tooltip and the `aria-label`.** Five full labels
  with their counts do not fit a strip's bar, and a tab row that scrolls sideways is a row whose
  last tab nobody finds. The accessible name keeps the sentence, since a screen reader gets no
  tooltip and "Backend" alone does not say those tickets are the ones the API cannot serve.
- **A third column: the overview of the selected ticket.** Same grammar as the Git tab, and it grew
  a third column for the same reason: the last one holds prose that cannot be read in the width a
  list leaves over. It carries the verdict spelled out in full, why it landed there, the question,
  what answering it triggers, and the ticket's own text. Without it, checking a verdict means
  opening Jira in a browser, which is the trip this tab exists to save. **No splitter**, unlike Git:
  a diff wants whatever width you can give it, a paragraph wants a readable measure, and the app's
  own notes warn against generalising its resizers into one more.
- **Clicking a ticket row SELECTS it; the browser is a button in the overview.** The opposite of the
  pull request tab, deliberately. Faced with a list of PRs the reflex is to go read the PR, because
  nothing local can show it; here the reason for the verdict is already on this machine, so reading
  it is the everyday gesture and Jira is the deliberate one.
- **The overview shows the text the model was given, not the full description.** It is trimmed once
  and used for both the prompt and the stored ticket. A column showing a whole description beside a
  verdict drawn from an extract would invite blaming the verdict for something the model never read.
- **The estimate sits with the status and the assignee, not in a block of its own.** It is a fact about
  the ticket in the same way those two are, and it has to be on screen **before** the button rather than
  only in its tooltip: `Work on this` writes that number to Jira. "no estimate" is stated rather than
  left blank, an absent line being indistinguishable from a tab that forgot to show one.
- **`next` is asked of the model alongside the question.** "Who does what once this is answered" is
  the half that makes a decision worth taking now rather than postponing, and it is what turns a
  list of questions into a list of moves.
- **The verdict selection is session-local, and reset when the sprint changes.** Unlike `pullScope`,
  reopening the app on `Blocked` because that is where you left it would answer a question nobody
  asked this morning; and a verdict worth reading on one sprint says nothing about the next. With
  nothing chosen it opens on the first verdict that holds tickets (`firstFilledVerdict`, pure and
  tested), so a finished analysis never lands on an empty tab.
- **The active marker is filled, every other glyph in the app is stroked.** That is what tells a
  state from an action at a glance. It is a `span[role="img"]` carrying its own `aria-label`:
  `createIcon` marks the drawing `aria-hidden`, which is correct inside a named button and leaves a
  bare icon mute, so the wrapper has to be the named thing.
- **`.icon-button:hover` is guarded by `:not(:disabled)`**, like `.button` already was. Chromium
  matches `:hover` on a disabled control, so without it a button that cannot be pressed still lights
  up under the cursor and invites the click it is about to swallow.

### Handing a ticket to Claude Code

- **Two handoffs, and the only difference is which skill is named.** `ask` builds `/ticket <KEY>`,
  the session that stops whenever the work needs a decision; `auto` builds `/ticket-auto <KEY>`,
  which runs to an open pull request without stopping. `TriageHandoff` travels **on the channel**
  rather than being re-derived in the main process from the stored verdict: the guardrails are
  evaluated where the button is drawn, and a second evaluation behind the click would be free to
  disagree with the label the reader just pressed. Anything that is not literally `auto` is read as
  `ask`, the unattended run being opted into by an exact word and never by a value that merely failed
  to be something else.
- **The app names the unattended run, it does not perform it.** It cannot: there is no `gh pr create`
  anywhere in this codebase, `gh-write.ts` being the single door to GitHub and holding none, and Mail
  and Teams were measured and dropped in V3 for reasons recorded in their own section. The last two
  steps of the workflow therefore belong to a session that carries the skills and the M365 connector.
  ⚠️ **The cost is real and is stated here rather than discovered**: the rest of this app is
  agent-agnostic by design, and the unattended run is not. A profile without those loses the pull
  request and the announcement in silence.
- **One `workActionId` for both handoffs, so the same ticket cannot run twice.** The id is keyed on
  the tickets, and two clicks on the same ticket land in the session already working it: that rule
  matters more with an unattended run, not less, a second agent on the same worktree being the one
  outcome worse than being blocked.
- **The handoff passes the key and the repository name, nothing else.** `TriageWork` takes issue keys,
  filters them through `ISSUE_KEY_PATTERN` and builds `/ticket <KEY> in the <repo> repository`. The
  verdict, the reason and the question stay in `triage.json`, where the session that picks the ticket
  up reads them itself: a copy pushed through a shell argument would be both fragile to quote and
  stale from the moment it was made, and the whole point of storing the analysis on disk is that any
  session can go and get it. The repository name is the exception, and it is there because the session
  no longer starts inside the repository (see below); it goes through `safeRepoName`, which strips
  anything a shell could read as syntax, since the value lands inside a double-quoted argument where
  bash expands `$` and backticks.
- **The session starts in the workspace, not in the repository, and that is the whole point.** Claude
  Code reads its instructions, skills and memory from the folder it is launched in and from that
  folder's ancestors, so a repository under a workspace starts with strictly **less** than the
  workspace does: it sees its own `CLAUDE.md` and nothing of the conventions, skills and knowledge
  several repositories share one level up. Launching at the workspace root and naming the repository
  in the prompt keeps both halves. The folder is `claudeContextRoot`, a `settings.json`-only key like
  `projectsRoot` and the poll cadences, and an **empty** value means "start in the repository", which
  is what every version before 5.2.0 did. `resolveClaudeContext` falls back to the repository when the
  configured root is not on disk: a pty spawned on a missing directory fails, and the failure would be
  a tab closing on an error about a path nobody typed today. The default is spelled out rather than
  derived with `dirname(projectsRoot)`, deliberately: the parent of a repository folder is only the
  workspace under this layout, and the same arithmetic on `C:\repos` yields the drive root, which is
  not a context but a folder whose ancestors nobody chose.
- **`runProjectCommand` takes an optional `cwd` for exactly that**, and it is the exception rather than
  the rule: a commit has to run where the repository is. The tab stays tied to the project either way,
  which is what keeps its title honest and its reserved `actionId` exempt from `reconcile`.
- **Permission prompts are off** (`--dangerously-skip-permissions`). The session is opened
  deliberately, on a ticket that was read, in a repository chosen from a menu, to do the one thing the
  tab exists for. The flag has **no `--allow-` prefix**, and a wrong spelling is not harmless: `claude`
  rejects an unknown option, so the tab would open, print a usage error and sit at a shell prompt,
  which reads exactly like a session that started and did nothing. Pinned by test for that reason.
- **The chips reuse `.tag`'s drawing and none of the project-tag plumbing.** The pill, the 7px dot
  and `--tag-colour` are this app's one way of saying "a word describing this row", and a second
  idiom would be one more to learn. What must **not** travel is `tagColorOf` and
  `AppSettings.tagColors`: those colours are assigned by the user per workspace, while a domain's has
  to be the same on every machine, and the two vocabularies share the literal word `backend`, so a
  user recolouring their project tag would repaint verdicts they never configured. The domain
  modifiers therefore reach the palette **tokens**, never the `tag--<colour>` classes, which is the
  weaker coupling and the one that survives a palette rename. `buildTicketChips` stays in
  `triage-panel.ts` for the reason the `Analyse` triangle does: one consumer.
- **The `100% agent` chip is painted in the `Ready` colour, and that is an argument rather than a
  choice.** The first guardrail is that the verdict is `ready`, so the chip can only ever appear on a
  row already in that group: sharing the colour says what it is, ready and more so, instead of
  opening a seventh vocabulary.
- **The chips sit before the summary, and the summary is what gives way.** The rule the dots on the
  other tabs already record: coloured marks starting on one edge are what makes a column of them
  scannable, and the cost, tagged and untagged rows no longer starting their text on the same pixel,
  is the same accepted cost with the same refusal to reserve a gutter. They also need
  `align-self: center`: both heads are `align-items: baseline` so the key and the summary share a
  line of text, and a `.tag` is an `inline-flex` whose first child is an empty dot, so a
  baseline-aligned chip hangs low. Centring the strip fixes it without moving what the baseline was
  for.
- **A chip carries its word as text, so it is not an icon-only span.** `role="img"` belongs to the
  sprint marker and the tag dots, where a `title` on a span with no text is announced by nothing;
  here it would replace readable text with a label. A future dot-only domain marker on a dense row
  *would* need it, and nothing else in the file would say so.
- **Two batch buttons, and the second one is not the primary.** The unattended set is a **subset** of
  the ready set, so the bar shows two counts that overlap and both tooltips say so, or the reader
  adds them. `Run N autonomously` takes the slot to the **left**, the rule the two `Analyse` buttons
  already set: the end-of-row slot belongs to the cursor trained on it. Plain `.button` beside the
  primary, for the reason `Commit and push` is: the heavier consequence does not inherit the muscle
  memory of the lighter one. The `margin-left: auto` moved onto `.triage__work-group` because either
  button can be absent, and on a button a sprint with no unattended ticket would push the other one
  against the tabs.
- **`countVerdicts` keeps a hand-built record literal.** Rebuilding it from `TRIAGE_VERDICTS` needs a
  cast, and a cast is exactly what stops the compiler from finding every site the day a verdict is
  added or removed, which is the only reason removing one was a morning's work.
- **Two buttons, two different promises.** `Work on this` in the overview starts the ticket you are
  reading, whatever its verdict; `Work N ready` beside the counts starts the `ready` group. Only the
  batch is limited to `ready` (`readyKeys`, pure and tested): a ticket parked on a question is one
  whose answer decides what gets built, so a batch of those would be asking an agent to choose for
  you. Refusing the single-ticket button on a non-`ready` verdict would be the opposite mistake, the
  tab overruling its reader on the strength of a language model reading a Jira description, which
  has no way of knowing the decision was taken in a corridor this morning.
- **Both ends cap at `WORK_BATCH_LIMIT`.** The main process caps because it must, the renderer caps
  so the label says the true number: a button offering `Work 12 ready` while four are silently
  dropped is worse than one saying `Work 8 ready`, and the tooltip says it is a first slice.
- **The repository is asked for, never guessed.** Same second-menu-at-the-cursor gesture as the Jira
  tab's `dev <TICKET>`, sharing `lastBranchProject` through `projectsByLastBranch()`: both gestures
  ask the same question about the same ticket, and two separate memories would each be wrong half
  the time. Jira never says which of the four repositories an issue touches, and a guess would put a
  worktree in the wrong clone.
- **It runs on the default profile, where the branch button needs interactive bash.** `dev` is a
  shell alias, which only exists once `~/.bashrc` has been read; `claude.exe` is a real executable on
  `PATH`, so `resolveDefaultProfile` is enough and the tab starts in whatever shell the user actually
  works in.
- ⚠️ **Git Bash turns a leading slash command into a Windows path, so each agent spawn excludes
  it.** MSYS converts an argument that looks like a POSIX path when bash starts a native program:
  `claude "/ticket PROJ-123 ..."` reached the agent as `C:/Program Files/Git/ticket PROJ-123 ...`,
  a sentence the model had to guess at, not a command. The four spawns whose prompt starts with a
  slash command (`Work on this`, a rule's `skill`, the feedback pass, `/schedule`) pass
  `slashCommandEnvironment`, which sets `MSYS2_ARG_CONV_EXCL` to that one prefix through the spawn's
  own `env` and extends a list already set. Not `MSYS_NO_PATHCONV`: the agent inherits the
  environment, and turning every conversion off would break the `/c/...` paths its own commands hand
  to native programs. Pinned by a real-pty test through Git Bash, which also shows the conversion
  happening without it.
- **The batch button is pushed to the far end with `margin-left: auto`.** Not an `order` value: the
  sub-tabs are what the bar is for, and a control that launches a run of agents has no business
  sitting against `Ready` where a mis-aimed click would land on it.
- **The handoff also records itself on the board: sprint, assignee, estimate, in progress.** Four
  writes, in that order, and the order is not cosmetic: a transition can sit behind a screen that
  requires an assignee, and a ticket left "In progress" while unassigned and outside the sprint is
  precisely the state a standup argues about, so the changes that describe the work come before the one
  that announces it. They live in `jira/jira-start.ts`, each step independent, every failure collected
  rather than thrown.
- **The writes live on their own channel, `TriageStartInJira`, called after the tab is focused.** Not
  folded into `TriageWork`, and the reason is measurable: four writes per ticket over the network is
  seconds for a batch of eight, and awaiting them inside the handoff would hold the tab back for
  exactly that long, which the tab's own rule forbids (it holds an agent that asks questions, and one
  waiting behind the current tab is one nobody answers). The renderer therefore opens, focuses, *then*
  records. Folding the two back into one channel is the change to refuse.
- **Nothing in Jira can stop the handoff.** A failed write stamps a message and touches nothing else;
  Jira not being configured is the same case, reported in one sentence, since this app works for
  someone who never entered a token. `ok` on that channel is about whether the bookkeeping ran, never
  about whether the handoff succeeded, and the session is running either way.
- **The estimate comes from the analysis, never from click time.** `TriagedTicket.estimate` is asked of
  the model alongside the verdict, snapped onto `STORY_POINT_SCALE` by `nearestStoryPoints`, and read
  back off disk by the handoff through `TriageStore.findTicket`. That is what lets the channel keep
  carrying nothing but keys while still writing a number somebody will plan against: the value was
  produced by the pass that actually read the description. A missing or unusable value stays `null` and
  the step is **skipped**, because there is no safe default for a number a human plans against, and a
  blank field at least reads as a question nobody answered. The rounding also runs on read, so a
  hand-edited or older `triage.json` cannot put a value off the scale into a ticket.
- **The story point field has to be discovered, and cannot be hardcoded.** There is no fixed id: a
  company-managed project calls it `Story Points`, a team-managed one `Story point estimate`, and the
  `customfield_xxxxx` behind either is allocated per site. That is the same fact that keeps story points
  out of the Jira tab's display. `pickStoryPointField` asks `/rest/api/3/field`, keeps only
  **number-typed** fields (a text field of the same name left by an import would accept a PUT and store
  something the board cannot sum) and prefers the team-managed built-in when a site carries both, since
  only one of them is the field the board adds up. Looked up once per handoff, not once per ticket.
- **The sprint move goes through the Agile API**, `POST /rest/agile/1.0/sprint/{id}/issue`, for the
  reason `listSprints` exists: an issue's sprint is another per-site `customfield_xxxxx`, and the Agile
  endpoint says the same thing by sprint id with nothing to discover. One key per call even though it
  takes a list, so a single rejected ticket cannot fail or hide behind the seven that were fine.
- **"Current sprint" means `state === 'active'`, read and never inferred from position.** `listSprints`
  sorts active first for display, and relying on that would make `pickActiveSprint` silently wrong the
  day the sort changes for a display reason, with a ticket landing in another iteration. A board between
  sprints has none, which is real and reported as skipped rather than falling back to the next future
  sprint: moving a ticket into a sprint nobody has started is not what was asked.
- **The in-progress transition is chosen by category, and the name is only a tiebreak.**
  `IssueTransition` now carries `stage`, from the destination's `statusCategory`, for the reason an
  issue's own stage does: status names are per-project and renamed at will, so matching the string "in
  progress" finds nothing on a board that calls it "Développement". The short word list in
  `pickStartTransition` only ranks the candidates when a workflow offers several in-progress
  destinations at once, and never decides alone. No in-progress move available is a **skip**: the common
  case is a ticket already in progress, which is the state that was asked for.
- **Transitions are read at the moment of the write**, like the tab's own context menu: a workflow
  decides which moves are legal from the current status, and the three writes above may have just
  changed it.
- **The writes are announced before they happen and reported after.** `describeWork` builds both
  buttons' tooltips and names the four writes, because a control that did not say it touches Jira is one
  whose consequences you discover at the next standup; the estimate is quoted when there is one and its
  absence stated when there is not, an unmentioned omission reading as a promise. `describeStart` is the
  account afterwards: failures named and counted, since "some writes failed" is useless when the point
  is knowing which ticket and which step, and skips collapsed to their distinct reasons, eight tickets
  missing the same field being one fact.
- **Each handoff gets its OWN tab**, `workActionId(keys)` and not one shared id. Reuse is right for a
  commit or a branch, where a second click means "do that again"; it is wrong for a tab holding a
  long-lived interactive session. Shared, `runProjectCommand` found the previous handoff still running
  and handed its tab straight back: the new prompt never ran, and the only symptom was a session
  ignoring you. Keyed on the tickets rather than unique per click, because two clicks on the **same**
  ticket must land in the session already working it, not start a second agent on one worktree. The
  reserved prefix survives the suffix, which is what keeps `isUnreachable` from closing it.
- **The tab statuses are re-read on refresh, the verdicts never are.** `status` and `assignee` used to
  be frozen at analysis time with everything else, so a ticket analysed as `Ready` still read `Ready`
  after `Work on this` had moved it, and long after it was done: the one column that has to be current
  was the only one that never changed. `applyLiveFields` refreshes those two and nothing else, because
  a verdict is what a paid run concluded and only another run may replace it. Queried by **key** and
  not by sprint: a stored analysis outlives its sprint, and a query scoped to open sprints would stop
  refreshing exactly the tickets that moved on.
- **Both buttons go through `bindWork`, which stops the click.** They open a menu on a **left** click,
  and they were shipped completely dead: `showContextMenu` dismissed on any `click` reaching
  `document`, so the opening click shut the menu in the same tick, with nothing on screen and nothing
  in the logs, the menu being created and removed before a frame was painted. **This no longer depends
  on the call site** (see the context menu section below): the `stopPropagation` here is kept because
  it also stops the click travelling past the row, not because the menu needs it.

## Watching an unattended run's pull request

- **The app watches and launches; the agent reads, fixes, replies and announces.** The same dividing
  line the unattended handoff draws, applied one step later. `gh-write.ts` holds no comment write and
  will not grow one, because the judgement each remark needs, apply it or say in the thread why it was
  not applied, is not a judgement a watcher can make. What the app contributes is a pull request
  number, a skill name, and the promise that it will not do it twice.
- **The pull request is found by a JOIN, never by a call.** Nothing here observes the agent running
  `gh pr create`, but `gh pr list` already returns `headRefName` and `authorLogin` for every open pull
  request of every followed repository, so the match is arithmetic on a payload the poll just produced.
  Same trick the Worktrees tab's `PR checks` column is built on: no call, no channel, no cost.
- **Matched on the ticket key plus its separator, not on the branch.** The app never learns the branch,
  the skill invents the kebab half of it, so the key is the only part of the name this side knows. The
  trailing dash is what makes the prefix safe, `TEC-12-` not being a prefix of `TEC-123-`. The branch is
  then **learned** from the match and stored, which is what the merge watcher will need. ⚠️ This is the
  weakest link in the chain and knowingly so: the convention is the skill's, so a renamed branch breaks
  the match in silence. That is why "not matched yet" is a stored state (`prMatchedAt`) and not an
  absent field.
- **One pass per pull request, and the PHASE holds that, never the head sha and never the comment
  ids.** Every fix the agent pushes mints a new head and every reply it posts mints a higher comment
  id, so both of the obvious keys degenerate into relaunching an agent on its own output. The phase
  leaves `watching` exactly once, and the gate refuses on `passing` and `done` alike, so the loop is
  closed at spawn time and never depends on the pty's exit arriving.
- **The phase is flushed to disk BEFORE the tab is spawned, and the write is awaited.** Recording
  afterwards leaves a window in which the file says `watching` while an agent runs, and the next poll
  is three minutes away: two agents on one worktree, which `workActionId`'s own note already calls the
  outcome worse than being blocked.
- **The watermark is a single max id, and it matters after the pass as much as before.** Comment ids
  are globally increasing, so "greater than what I have seen" is a total order that says exactly what a
  set of treated ids would say, in eight bytes rather than an unbounded list that would need pruning.
  Without it the row would report the same three comments at every poll for the rest of its life. The
  one case it misses, a pending review whose comment id predates the mark, costs a **notification** and
  never a fix, because nothing can start once the phase is `done`.
- **The agent's own replies are excluded by the viewer login, so an empty login blocks the feature.**
  The token is Julio's, so everything the agent posts comes back authored by the viewer, and one
  comparison is the entire exclusion: no marker, no HTML comment, no convention to keep in step.
  With an empty login that comparison is false for every row, the pass reads its own replies as
  feedback, and the loop the phase exists to prevent returns through the other door. Refused in the
  gate **and** in `newFeedback`, belt and braces, because a future caller that forgets the gate must
  still not be able to start it. Accepted corollary, stated rather than discovered: a comment **you**
  type on your own pull request is indistinguishable from one the agent posted, and starts nothing.
- **`readViewerLogin` caches a success and no longer caches a failure.** An empty login held for the
  life of the process used to be a refusal you noticed on a click; it is now a silent refusal every
  poll, so one slow `gh` at start-up would have turned the feature off until the app was restarted.
- **Inline comments only, and `/issues/{n}/comments` is still never called.** One endpoint, one call
  per tracked pull request per poll, with the bot's subset obtained by filtering rather than by asking
  twice. ⚠️ **The named blind spot**: a reviewer who submits `CHANGES_REQUESTED` with a body and no
  inline comment produces zero rows here, and that is the strongest feedback there is. Out of scope
  deliberately, reading the reviews as well would double the cost and add a second watermark axis, and
  written down because the miss is silent and reads as a broken watcher.
- **`ReviewComment` is a sibling of `BotFinding`, not a widening of it.** `BotFinding` is persisted in
  `pull-reviews.json` and parsed back with the rule that an incomplete row is dropped rather than
  repaired, so four new required fields would quietly empty the bot findings of every review ever
  stored. The deeper reason is that they are about different things: a finding is input to a prompt and
  anonymous on purpose, a comment is an identity to watermark against. `sameLogin` is shared, though,
  and `isBotLogin` now calls it: two copies of the `[bot]`-folding rule would drift, and the drift would
  be a watcher reading its own replies as somebody else's.
- **A comment with no numeric id is skipped, and an absent `in_reply_to_id` reads `null` and never
  `0`.** The first because a comment that cannot be watermarked is one the watcher rediscovers as new
  for ever; the second because 0 is a legal watermark, so a thread root reported as 0 would read as a
  reply to whatever was seen first.
- **An unknown phase on disk reads `done`, which is the opposite of the house fallback.** An unknown
  verdict reads `unclear` because a verdict only describes; a phase **authorises**, so its safe reading
  is the one that authorises least. Dropping the row instead would be worse twice over: the merge
  watcher loses its port and branch, and the pull request goes untracked until the join re-creates it
  in `watching`, which is a corrupt byte re-arming a pass.
- **`feedbackPassEnabled` gates this, and `reviewWritesEnabled` deliberately does not.** That switch
  means "may this app write to GitHub as you", and on this path the app writes nothing at all. What is
  granted here is larger and of another kind: an agent starting **by itself**, on a poll, with no click
  anywhere. Every other agent run in this app begins with a button; this is the one that does not,
  which is the whole argument for its own line. Off by default, and the settings rail says "starts
  agents on its own" the moment it is ticked.
- **The watcher rides the pull request poll and has no timer.** The payload is the authority on whether
  a pull request is still open, so one that has left it must stop being watched; a second cadence would
  be free to disagree with the state it depends on. A plain `busy` flag rather than `singleFlight`,
  whose trailing re-run would start a second agent, the same reason `PullReviewService` keeps a bare
  `running` boolean. It never throws either: it rides another feature's poll, and a throw here would
  take the pull request list down with it.
- **`advanceRun` returns `null` for "nothing moved"**, the rule `applyLiveToTickets` set, so a spent
  pull request does not rewrite `auto-runs.json` every three minutes. It also refuses to advance the
  watermark while a pass is in flight: a pass that has not finished has accounted for nothing, and
  moving the mark under it would lose the very comments it was started for.
- **Two refusals from `review-gate.ts` are deliberately absent, and both will tempt the next reader.**
  `postable` is **inverted** here: the review refuses your own pull request because GitHub rejects the
  write, whereas this feature exists precisely for the pull requests an unattended run opened under
  your name. And `headMoved` has no meaning: a fix push is the expected outcome of a pass, not a race.
  Both are pinned by test, the first by name.
- **A pass that failed is re-runnable by a gesture and never by a rule.** The phase is what stops the
  loop, so nothing may clear it automatically; but a tab closed by mistake, or a profile without the
  skill, would otherwise burn the pull request for good, and the first failure would be
  indistinguishable from a feature that does not work. `runFeedbackPass` is that gesture, and it goes
  through the same gate the watcher uses, so a click cannot do what a poll is refused.
- **Thread resolution is the skill's business if it is anybody's**, and the skill is told not to.
  Resolving asserts the matter is settled, which is the same class of act as approving, and it is
  exactly the assertion the escalation rule forbids for the remarks the agent must not decide alone. It
  would also be the first GraphQL in this codebase, the REST payload carrying a comment's node id and
  not a thread's. The recap says how many threads were left open on purpose, which is the information
  resolution would have carried, for nothing.
- **The row says what the watcher decided, faintly and before the pills.** Every refusal this feature
  can produce is a way for a row to sit there doing nothing, and a fact recorded on disk that nobody
  can read is the failure this whole section argues against. `describeRun` puts the notice first and
  the refusal only in its absence: a row showing both would ask its reader to work out which of the
  two is current. Uncoloured, unlike the pills after it, because those claim something about the pull
  request while this one reports what this app did.
- **A merge is detected by absence, and confirmed by one call.** `gh pr list --state open` fills the
  payload, so a pull request that was in it and is not any more has been merged or closed. The poll
  cannot say which, and the difference decides whether a ticket is marked done on a board the whole
  team reads, so GitHub is asked once before anything is written anywhere. A read that fails changes
  nothing and is retried at the next poll: waiting three minutes costs nothing next to closing a
  ticket somebody abandoned on purpose.
- **The guard is the REPOSITORY, not the pull request, and this is the one to get right.** A poll that
  failed for one repository hands back an empty list with an `error`, which looks **exactly** like
  every pull request of that repository having been merged at once. Reading that as gone would close a
  sprint's worth of tickets on a network blip, so `looksGone` answers `false` for a repository that is
  absent or errored, and the watcher takes whole `RepoPulls` rows rather than the flattened pulls for
  that reason alone.
- **`mergedAt` is what retires a record.** Without it the closing errand would run at every poll for
  the rest of the app's life, and the first thing that errand does is write to the board.
- **Jira is closed by `statusCategory`, never by name**, the rule `pickStartTransition` already
  records, and it matters more at this end: a missed start leaves a ticket in To Do while somebody
  works on it, which the next standup catches, while a missed close leaves a merged ticket open for
  ever because nothing downstream looks at it again. Best effort throughout: the merge happened
  whatever Jira answers, so an unreachable board is a sentence on the row and never a failure.
- **The server is stopped and the worktree is NOT removed.** The order is the `finish` skill's, and
  the first half is not arrangement: a running dev server holds file locks that make
  `git worktree remove` fail on Windows. The second half is a refusal. Removing a worktree is the one
  irreversible act in this chain, on a directory that can still hold uncommitted work, and the
  Worktrees tab already owns that gesture and already shows whether the checkout is clean. A second
  judgement here would be a second answer to "is this safe to delete", free to disagree with the one
  on screen. The row says the worktree is still there instead.
- **The records travel on their own channel, and are read once at start-up.** `AutoRunsChanged` fires
  after the watcher's tick, never before, so the list paints the poll and then what the tick made of
  it. `AutoRunsRefresh` exists because the first poll is up to three minutes away, and a row that says
  nothing for three minutes reads as a feature that is off.

## Servers window: removed in 10.0.0

The dev servers could be moved into a window of their own, a grid of live terminals meant for a
second monitor. Removed on 2026-10-05, for two reasons:

- **The Cards board took over what it was for.** A server's card shows its phase (`serving`,
  `lint failed`, `crashed`) through the same `presentServer`, which was the window's first job. What
  it alone did was several live outputs at once, and output is only opened when a phase turns red,
  when one terminal in the Cards sidebar is enough.
- **It cost a second owner for every session.** `TerminalManager` kept `detachedIds` and filtered the
  layout through it, output and session lists were routed per window, and a returning session needed
  its replay flag cleared. Each of those produced a bug once. Removing the window removed all of it:
  every session belongs to the dashboard again, output goes to it alone, and `settings.json` drops
  `serversDetached` on its next save.

If a second window ever comes back, `createTerminalView` (`terminal-view.ts`) is still the seam it
would plug into: it builds the xterm and knows nothing about panes.

## Agent runs: four of them, four models, one profile

### The app drives a CLI agent, not Claude Code

Changed on 2026-09-19. Until then the binary, its flags, the way the prompt got in and the way the
answer came out were constants, and they were Claude Code's. They are now a **profile**, because the
app has to run whichever agent its user has.

- **"Run the agent" is not an operation that exists.** What exists is "run this binary with these
  flags, feed it this way, read its answer that way", and all four differ between agents. Three of
  the four fail in **silence** when wrong, which is why they are settings rather than assumptions:
  a missing "answer and exit" flag spawns an interactive UI into a pipe and the run sits there until
  its timeout; a prompt sent the wrong way arrives truncated rather than refused, a sprint prompt
  being tens of kilobytes; and a template without a read-only restriction runs a pull request review
  with an agent that can write to the repository it is reviewing.
- **A command template, not a field per flag.** This app cannot anticipate the options of a CLI it
  has never seen, so the profile carries one line the user copies from their agent's documentation
  rather than ten checkboxes each guessing at a spelling. `{model}` is the one substitution, and it
  expands through the profile's **own** model flag because `--model X` and `-m X` are both common
  and some agents take none.
- **The template is not a shell.** `splitCommand` keeps quoted sections whole and does nothing else:
  no expansion, no globbing, no substitution. A setting that went through a shell would be an
  injection with extra steps, and `spawn` is still called with an argument array and `shell: false`.
- **Claude Code is the only verified profile, and that is stated rather than hidden.** Every flag in
  `CLAUDE_CODE_PROFILE` was exercised against the real CLI. Any other profile is the user's, written
  against their own agent's documentation, which is why the settings section leads with `Test`
  rather than with a dropdown of agents nobody here could try.
- **`Test` is the only thing that proves a profile.** One run, a one-word prompt, thirty seconds, and
  the answer carries the **command line** either way. It exists because a headless run has no
  terminal tab by design: without it a wrong flag reads as thirty seconds of nothing, and at the
  analysis budget it would read as a quarter of an hour of nothing. Same reasoning as `JiraTest`,
  where one real query is the only proof the credentials are good.
- **Every failure names the command.** `runAgent` appends it to each message it writes. This is the
  single most useful line in the refactor, and it is a consequence of the design rather than a
  decoration: the three headless runs are invisible on purpose, so the only way to diagnose them is
  to say what was launched.
- **`stream-json` is a capability, not a requirement.** An agent whose format the app can read gets
  the live progress line, the file being opened and the step count; one whose format it cannot gets
  an elapsed clock and nothing invented. Refusing the second would refuse most CLIs, and flattening
  the first to match it would pay a daily cost on runs of several minutes for the benefit of an
  agent that may not even be installed. There is a real second difference: the `stream-json` closing
  event carries `is_error`, so a refusal that exits 0 is caught, while the plain path can only read
  the exit code.
- **An agent that cannot open a second directory is not refused.** Only the pull request review needs
  it, to read the standards in the workspace and the conventions in the repository at once. Without
  the flag the review runs **in the repository**, which of the two is the one a code review cannot do
  without.
- **The settings keys were renamed and the old ones are still read.** `claudeAnalysisModel` and its
  three siblings became `agent*`, and `claudeContextRoot` became `workspaceRoot`. A settings file
  written before the rename is the normal case, not an edge one: without the fallback, the update
  that renamed them would silently empty four pinned models and move every session's starting folder.
  Read once, rewritten under the new name on the next save. `workspaceRoot` cannot go through
  `asString`, because an explicitly empty value is a real answer there meaning "start in the
  repository", and only an **absent** key may take the default.
- **`AGENTS.md` is this repository's instructions file, and `CLAUDE.md` only imports it** (on
  Julio's request, 2026-11-17). Codex reads `AGENTS.md` and Claude Code reads `CLAUDE.md`, so both
  names have to exist. They used to be two full copies, and the copy missed three changes (the
  Agents tab's removal, the Today tab, `saveBlocker`) before anyone noticed. There is now one text,
  this one, and `CLAUDE.md` holds `@AGENTS.md`, Claude Code's import syntax, which loads it at the
  start of a session. Edit this file: a rule written into `CLAUDE.md` would reach one agent out of
  two. This replaces "`CLAUDE.md` keeps its name", which refused a rename for a symbolic gain;
  nothing is renamed here, Claude Code still finds its file where it looks.


- **Four settings and not one, and the reason is not configurability for its own sake.** These are
  four different jobs: classifying a sprint is bulk reading where speed and cost dominate,
  implementing a ticket wants the strongest model there is, writing a commit message from a diff is
  short and frequent, and reviewing a pull request is bulk reading against a written standard with a
  consequence at the end. A single field would be right for one of them and wrong for the other
  three, and the two that suffer most are the ones nobody can intervene in once they start: the
  sprint analysis and the review.
- **Empty means "whatever Claude Code is set to", and it is spelled by the ABSENCE of the flag.** The
  CLI rejects a blank model, so `--model ""` is a run that fails before it starts, not a default. That
  is why `modelArgs` returns `[]` and `modelFlag` returns `''` rather than either producing an empty
  option.
- **One whitelist, in `shared/agent-model.ts`, applied to all four. It decides what a model NAME may look like; what the flag is CALLED lives in the profile.** Only the `Work on this` handoff
  actually reaches a shell (`bash -ic`), where brackets are glob characters and `$` expands; the two
  headless runs go through `spawn` with an argument array and would have been safe either way. The rule
  is uniform because two rules eventually get applied to the wrong call site. `claude-opus-5[1m]` is a
  legitimate pinned name, hence the brackets in the pattern and the double quotes in `modelFlag`.
- **A well-formed model name is not an existing one, and the CLI does not help.** Verified rather than
  assumed: `claude --model does-not-exist-xyz` starts, and reports that name back in its own `init`
  event; it fails at the API call, or not visibly at all. So the form can mark `sonnet 4` and cannot
  mark `sonnett`, and saying otherwise would be a promise this app cannot keep. The same `init` event
  is where the resolved model could be read back, if it ever becomes worth showing which one ran.
- **The settings form marks an invalid value as you type.** The store normalises anything that is not a
  model name to empty, so without the mark, typing `sonnet 4` would look accepted, save, and come back
  as the default with nothing said. That is the failure `asPatch` already records in its own comment: a
  setting failing in complete silence. `asPatch` itself passes the value on **as typed** and leaves the
  judgement to the store, one question having one answer.
- **`runClaude` is no longer triage's.** Its `model`, `timeoutMs` and `label` options exist because a
  second caller arrived: fifteen minutes is right for a sprint and absurd for a commit message, and
  "the analysis timed out" in front of a commit form describes something nobody asked for. It still
  lives under `triage/` only because moving it would be churn in every importer for a folder name.

## Generate: a commit message from the staged diff

- **The diff goes IN the prompt; the run does not fetch it.** `runClaude` allows `Read`, `Grep` and
  `Glob` and nothing else, because an analysis is not a change. Letting it call `git diff` itself would
  mean granting `Bash`, and a run that can call git can call git for things nobody asked for. Handing
  the diff over also makes the prompt a string a test can hold.
- **The run starts in the repository, and that is the load-bearing part.** Claude Code reads
  `CLAUDE.md` from the folder it starts in and from its ancestors, so it follows **that repository's
  own** commit convention without this app ever having read one. That is the whole reason this beats a
  format string here. It is deliberately the opposite of `Work on this`, which starts one level up:
  that one needs what several repositories share, this one needs one repository's convention and would
  be actively misled by a sibling's. `claudeContextRoot` is therefore not used here.
- **It fills the form and never commits.** The answer is a draft like anything typed in that textarea,
  and the commit stays the separate, deliberate click it already was. A button that generated *and*
  committed would write history from a diff nobody re-read.
- **An amend reads `git diff --cached HEAD~1`, not the index.** An amend describes the last commit
  *plus* whatever is staged on top of it; reading only the index would produce a message about the
  fixup while throwing away the commit it is being folded into. `HEAD~1` does not exist on a root
  commit, so that falls back to the whole of HEAD rather than making the feature unavailable on the one
  commit where there is no convention to read yet. Recent subjects are read with `--skip=1` when
  amending: offering HEAD's own subject as an example of the form invites rewriting it back.
- **An empty diff is caught before the model starts.** A run on nothing takes the same minute as a run
  on something and comes back with an invented message, and "nothing is staged" is a sentence this app
  can write itself.
- **`gitGenerating` is not `gitBusy`.** `busy` means a write is touching the repository and greys the
  whole form; a generation touches nothing and only has to stop a second run from starting. Folded into
  `busy` it would grey out the very textarea the answer is headed for, which is also still worth typing
  in while the run takes its minute.
- **`renderGit` at the end, never `loadGit`.** Nothing about the repository changed, and re-reading it
  would let the poll's refresh carry the fresh message away. `gitEditing` guards that field only while
  it has focus, which it does not during a click on a button.
- **The answer is unwrapped, not cleaned up.** A code fence surrounding the *whole* answer is stripped,
  because it is the one wrapper a model adds even when told not to and it would otherwise become the
  subject line. A preamble is deliberately left in: the rules that catch "Here is the commit message:"
  also catch a legitimate subject ending in a colon, and one stray line at the top of a textarea is
  deleted in a second, whereas a subject eaten by a cleanup rule is not. An empty or essay-length
  answer is reported rather than pasted, the textarea possibly holding something worth keeping.

## Context menu: it forgives its own opening click

- **The dismissal ignores exactly one click, the one that opened the menu.** Without it, a menu opened
  from a **left**-click handler is closed by that same click as it reaches the `document` listener, in
  the same tick, before a frame is painted: nothing on screen, nothing in the console, a button that
  looks dead. Right-click openers were never affected, `contextmenu` firing no `click` at all.
- **It is a mechanism now because the note was not one.** The rule used to be "call `stopPropagation`
  at every left-click opener", written into this file after the Triage tab shipped both its buttons
  dead. It then happened again, to the Worktrees tab's two openers, with the note sitting right there.
  Twice is a design problem, not an attention problem.
- **A flag set by `showContextMenu` itself, not the identity of the opening event.** Recognising the
  event was the first attempt and is subtly wrong: it needs a capture-phase listener on `document`, and
  `bindDismissal` is lazy, so on the very first menu of a session that listener is registered while the
  opening click is already past document's capture phase. The first menu after launch would close on
  its own and every later one would work, which is an intermittent version of the bug being fixed. A
  flag set inside `showContextMenu` has no ordering dependency at all.
- **It is cleared twice over, and both matter.** The dismissal consumes it, so the next click dismisses
  normally; a `setTimeout` also clears it, for a menu opened from something that is not a click, whose
  flag would otherwise sit armed and swallow the first genuine dismissal. A real click always lands in
  a later task than the open, so the timeout can never disarm a flag still in use.
- **Not covered by a test, and that is the whole shape of this bug.** The tests run under
  `environment: 'node'` with no jsdom, on purpose: renderer modules here stay importable without a DOM,
  and this file avoids import-time listeners for exactly that reason. So the menu's *contents* are pure
  and tested while its *opening* is not, and both times this shipped broken it was the opening.
- **Every menu in the app goes through it, including the ones that do not look like context menus.**
  The shell picker behind the tab strip's chevron was its own `position: absolute` list until
  2026-09-11, and it was invisible: the strip is a grid cell of `.terminal__surface`, which is
  `overflow: hidden`, so a menu opening upwards from there was drawn outside that box and clipped. It
  read as "hidden behind the projects table". **No `z-index` can fix an overflow clip**, which is the
  part worth remembering, and flipping it downwards would only have moved the trap to the next short
  pane. `showContextMenu` is `position: fixed` on `document.body`, so no ancestor can clip it, it
  folds back inside the window near an edge, and it already carries the dismissal rules that the
  terminal pane had reimplemented on its own. A dropdown anchored to a control is
  `showContextMenu(box.left, box.bottom + 4, items)`, not a new list.

## Decisions tab: what the agents are waiting on you for

Added in 14.0.0, in the place of the Triage tab, on request (2026-11-30). Its owner had stopped
using the sprint analysis, and wanted instead one place listing what his agents need from him, read
when he chooses rather than when an agent decides, with a count on the tab and **no notification**.

- **The protocol is a folder of files, and the app is only its reader.** An agent writes one JSON
  file per card into `AppPaths.decisions()`, waits on that file from a background process, and wakes
  when the answer is written into it. Nothing else connects the two: no IPC, no port, no knowledge
  of which skill or CLI asked. Any agent that can write a file can use the tab, and the tab works
  for whoever sends cards, which is what keeps it distributable. The shape is `shared/decisions.ts`
  (`version: 1`); the writer the author uses lives outside this repository.
- **`OXUM_DECISIONS_DIR` is set on `process.env` right after `whenReady`**, before the first pty, so
  every terminal inherits it, restored agents included. That variable is the whole of what an agent
  is told. Set there rather than through `environmentFor`: it is the same for every project, and the
  environment hook is per project.
- **One file per card, and never a shared file.** Several agents write at once, from processes that
  know nothing of each other; a single file would need a lock between them. The id is the file
  name and is whitelisted (`DECISION_ID_PATTERN`) at the IPC boundary and in the parser, so an id
  from the renderer can never name a path outside the folder, and a card whose `id` disagrees with
  its file name is not shown.
- **Every write re-reads the card first, and refuses one that is no longer open.** The agent may
  have closed its card meanwhile (the ticket was finished, its owner answered in the terminal), and
  an answer written over that would be read by nobody while looking delivered. The write goes
  through `atomicWriteFile`, and the agent's own writer renames over the file the same way, so
  neither side ever reads half a card.
- **The badge counts open `validate` and `question` cards, never `info`** (`countAwaiting`). A
  count that also rose for things with nothing to do is one the reader learns to ignore. It sits on
  the tab, whose row never folds, and **in the window title** (`titleWithCount`): the title is the
  one surface that reaches the taskbar and the alt-tab list while the window is behind another,
  which is exactly where a count read without being interrupted has to be. `baseTitle` keeps the
  version, so the title still answers "am I running the new one".
- **Read at launch and pushed live, whichever tab is shown.** Unlike the other on-demand tabs, the
  count is visible from everywhere, so a state read only when the tab opened would be a count of
  what was waiting the last time somebody looked. `fs.watch` with a debounce, plus a 30 s rescan for
  what the watcher misses on Windows; a push only when what the tab shows has changed.
- **No notification, deliberately.** The rule the Notifications section sets holds here more than
  anywhere: the whole point of the tab is that the reader comes to it. An agent that needs an
  access restored still notifies on its own, outside this app; a decision never does.
- **Nothing repaints under an answer being typed.** The fourth instance of the editing guard: a
  focused field holds the repaint, the drafts are kept per card across rebuilds, and the held
  repaint runs on blur. The option and Answer buttons swallow their `mousedown`, or the blur it
  causes would release a repaint that destroys the button before its click lands.
- **One click on an option answers.** The options are the closed answers the agent proposed, and a
  confirmation on each would be a dialog answered twenty times a day. A wrong answer is corrected
  the same way it would be in the terminal: by telling the agent.
- **"Open its tab" is found by conversation, never by title.** `card.source.session` is the
  conversation id the agent's CLI exposes to its commands; the tab is the session whose
  `SessionAgent.conversation.id` matches. A card no tab here holds says so instead of hiding the
  link: an answer to a card nobody is watching is read by nobody until that agent is resumed.
- **A card whose ticket Jira reports done is closed, and only then.** `cardsForDoneTickets` runs
  after every Jira poll on an explicit `done` only, the rule the triage refresh set: absence from a
  poll is not a stage.
- **Answered and closed cards stay a week, then go** (`pruneSettled`, at launch). An open card is
  never pruned: it is a question somebody still has to answer.
- **A restored agent is told to wait again.** Its waiting process died with the app, so
  `restoreAgentSessions` takes a `resumePrompt` and passes one generic sentence naming the card,
  which Claude Code accepts as a positional prompt beside `--resume`. Worded for any agent: the app
  knows the conversation wrote the card, not how.
- **What went with the Triage tab, and what did not.** The panel and its markup are gone, and a
  stored `activeStrip: 'triage'` or `triageHeight` reopens on this tab at the same height. The
  analysis service, `triage.json`, the Tickets tab's `Analyse this ticket` and the job card it
  shows are still there, and still described under "Triage tab" below; their removal is a separate
  change.

## Today tab: what is waiting, one card per source

Added after 11.0.0, on request: one tab answering "what is waiting for me" across pull requests,
tickets, calendar, mail, Teams and time tracking, each card switched on per machine
(`todayChannels`, never part of a team configuration), because a home computer and a work one do
not reach the same accounts. WhatsApp was asked for and left out: there is no API for a personal
account, and the unofficial libraries break its terms and risk a ban of the number.

- **Pull requests and tickets cost no request.** The cards read `this.pulls` and the merged Jira
  state the other tabs already hold. A review request wins over authorship in `needOf`: GitHub drops
  a reviewer from the requested list once they have reviewed, so `isReviewer` on somebody else's
  pull request means the review is still owed.
- **Mail, calendar and Teams go through Claude Code, not Microsoft Graph.** Graph needs an app
  registration, which many tenants refuse (`allowedToCreateApps = false`, no user consent), and
  classic Outlook over COM is gone when the new Outlook is active (`CO_E_SERVER_EXEC_FAILURE` after
  thirty seconds). The claude.ai Microsoft 365 connector carries its own consented app, and it is
  only reachable from inside Claude Code, so `DigestService` runs one headless `claude -p` that
  makes five read calls, the routines reader's pattern. The cost is a dependency on a claude.ai
  account with that connector, which the card states rather than hides.
- ⚠️ **Every flag of `digestArgs` was measured against the real CLI, and the obvious ones are
  wrong.** `--strict-mcp-config`, `--restricted` and `--tools` (even `--tools ToolSearch`) all
  remove the claude.ai connectors: the tools are not found, and the run still exits 0.
  `--allowedTools` alone restricts nothing for a user whose own settings say `defaultMode: auto`:
  a tool outside the list was called. `--permission-mode dontAsk` is what makes the list binding,
  and `--setting-sources project`, from an empty folder, keeps the user's hooks and mode out. The
  writing tools of the connector and the shell are refused by name on top, as a second lock.
- ⚠️ **The data is read from the `tool_result` events, never from the reply.** Given no tool, Haiku
  was measured writing a call and a plausible result as plain text, a made-up user id included.
  `readToolCalls` pairs each result with its `tool_use` by id; a run with no Microsoft 365 call at
  all is reported as such, with the command line.
- **Run on demand, not on a poll.** At the first look of the day (`refreshIfStale`, which also
  remembers a failed attempt, or every tab switch would start a run) and on Refresh. A run is about
  ten seconds and a cent; a poll would multiply that by the hours the app is open with nobody
  looking. The answer is cached in `today-digest.json` and re-read through the same parser, so a
  hand-edited file is held to the rules of a fresh answer.
- **Teams says "waiting for your reply", never "unread".** The connector exposes no read state,
  checked on the search and on a full message read (no `isRead`, no `viewpoint`), and the activity
  bell has no read API at all. What it does give is who wrote last, so the card lists the
  conversations where somebody else wrote after my last message, chosen on 2026-10-22 over "not
  seen in this app", which would keep showing what was read in Teams itself. A reply of mine older
  than the search window does not count, so within it the whole conversation is waiting. Mail does
  carry `isRead`, but the search cannot filter on it: the unread are those among the newest, and
  the card says when the search matched more.
- **Calendar times are wall clock.** `start` and `end` come as a wall-clock string plus the
  mailbox's zone; they are kept as written and compared as local time, never reinterpreted as UTC.
  The search returns everything overlapping the day, so a whole-day event that ended at midnight
  comes back too and is filtered out in `onDay`.
- **A status dashboard, laid out on request after a reference design**: the day timeline first
  (moved above the numbers on request), then headline numbers, the two pull request queues, a stacked sprint bar, unread mail and the Teams
  conversations waiting for a reply, then the lists. Meters and conversation bars were tried and
  removed on request: the reader wanted the messages, not their counts. The charts are
  divs placed in percent, not a scaled SVG, which would stretch its labels. The categorical slots
  are their own tokens, `--chart-1..3`, validated as a set in both themes (lightness band, chroma,
  colour-blind separation, 3:1 on the raised surface); the git lanes were tried and their dark steps
  are too light for a fill. Every value drawn is also written, on the chart or in the lists. A tile
  says `?` for what could not be read and never 0, which would claim an inbox nobody checked. The
  day timeline sits outside the chart grid: a card spanning every track keeps the empty `auto-fit`
  tracks from collapsing, and the other charts then stop stretching. `--font-display` is the one
  step above the ladder, for those figures only.
- **Three lines, each a chart and its three numbers** (on request, 2026-10-22, replacing a layout
  of four scrolling panels): the day with unread mail, Teams to answer and the clock; the sprint
  with my tickets by stage; the pull requests by age with what needs me, mine waiting and mine
  approved. A tile is a whole button leading to its source. The pull request chart is a bar per
  pull request from `createdAt` to now, read for "what has waited longest", which the lists sorted
  by update time hid; `createdAt` rides the `gh pr list` call the tab already makes. The ticket
  numbers come from the sprint view and `isMine`, never from "my issues", so a ticket outside the
  sprint does not count.
- **The cards stand on a recessed ground** (`--surface-inset` behind, `--surface-raised` cards,
  `--border-strong` edges, `--card-shadow`). On the strip's own surface a raised card was #1b1b1b
  on #131313 in the dark theme and #fafafa on white in the light one, with a 1.3:1 border: no edge
  could be seen, and the text of neighbouring cards read as one stacked column. `--card-shadow` is
  one token per theme because a shadow alone vanishes on a dark ground; there it adds a top
  hairline of light.
- ⚠️ **The digest file carries a `version`** (`DIGEST_VERSION`), raised whenever a field the cards
  read is added. A file of an older shape is refused, so the first look of the day reads again;
  without it, a digest cached before the change shows its cards with the new field empty all day,
  which is what happened to the message text.
- **Teams messages lose the sender the search puts in front of some summaries** (`lineText`), and a
  message with no text says `(attachment or card)` rather than drawing an empty line.
- **Tipee is read, never written.** Its API is the private one its web app uses (form login with a
  CSRF token, session cookies, `resources.show-status` and `workdays.show` filtered on the person's
  own id, since an unfiltered list was seen returning colleagues). Clocking stays with the web app
  and with any dedicated tool. The password is in its own `SecretStore` file like the Jira token,
  the address is reduced to an https origin, and nothing is polled until the card is on and all
  three are set.

## Notifications: saying it to somebody who is not looking

- **Only the unattended chain notifies, and that is the whole justification.** Everything else this
  app has to say is a sentence on a row, which is enough because the reader is looking at the row.
  The unattended chain is the exception: it runs on a poll, it finishes minutes after the tab was
  last open, and its interesting moments all happen with nobody watching.
- ⚠️ **It rests entirely on the AppUserModelID, and it fails in silence.** Windows delivers a toast to
  a process whose AUMID matches a shortcut on the Start Menu. Without that pairing `show()` returns
  normally and nothing appears: no error, no log, nothing to debug. `registerNotificationIdentity` is
  therefore called **before `whenReady`** with the same `appId` electron-builder writes into the
  shortcut, and the release ships an installer for no other reason.
- ⚠️ **`npm run dev` is not a place to test this, and probably cannot deliver a toast at all.** Setting
  the packaged `appId` is what makes the installed build work, and in dev no shortcut carries that id,
  so the pairing Windows looks for does not exist. Judge the feature from an installed build; from
  source, the taskbar flash is the only half that can be trusted to fire.
- **The taskbar flash is not a fallback, it fires every time.** A toast can be swallowed without trace
  by Focus Assist, by a Do Not Disturb window, by settings the user changed months ago or by a missing
  shortcut; `flashFrame` depends on none of that. It is the only half that cannot silently do nothing,
  it costs one line, and it removes the failure mode where the feature looks broken because Windows
  decided not to show it. The click clears it: a taskbar still asking for attention it already got is
  worse than none.
- **No setting, deliberately.** Once the AUMID is registered Windows lists the app in its own
  notification settings, which is where somebody already goes to silence an application. A second
  switch here would be a second answer to one question, and the loser would be whichever one the
  reader did not think to look at.
- **`notify` is a port on the watcher, not an import.** Same reason every other one there is: a test
  that cannot assert "this tick said nothing" is not a test of a feature whose whole job is to speak
  up on its own. Three moments say something, and only three: a pass starting, a pass finishing, and a
  merge. A poll that decided nothing says nothing.
- **Save in the settings window answers with a toast, inside that window, and that is not a
  notification.** The reader is looking at the window they just clicked in, so the rule above holds:
  no OS toast. The footer sentence was not enough on its own, `changes saved` in `--text-faint` at the
  far end of the footer from Save. The toast sits right above the button (`saveToast`): a success
  leaves after 4 s, an error stays until dismissed or the next edit, since it is the one outcome that
  asks for action. The footer keeps the state (`Not saved`) and the toast the reason, stripped of
  Electron's `Error invoking remote method` wrapper (`saveErrorMessage`): the same sentence twice was
  noise. A Tipee password that fails to save while the settings did is reported as an error too. The
  live region is in the page from load and stays empty at rest, because a region inserted together
  with its message is not reliably read out.

## Workflows column: is CI busy on this project

- **It answers "is something running", never "what is running".** No workflow name, no branch, no run
  number: the column is read from across the table while the eye is in the terminal below, and a name
  would need room the strip does not have. Whoever wants the name has the repository one click away.
  Resist widening it — the day it lists workflows it stops being glanceable, which is the only thing it
  is for.
- **Repository-wide, and deliberately not branch-scoped.** The Checks column beside it already answers
  "is *my branch* green"; a run started by someone else's merge to the trunk keeps this project busy
  just as much, and hiding it would make the column lie on exactly the mornings it matters.
- **Running and queued are one figure on screen, two in the tooltip.** They are one answer — CI is busy
  — but "3 queued, none started" is a different morning from "3 running" for anyone waiting on a result.
- **`no-runs` is not `idle`.** A repository that never ran a workflow has no pipeline to be idle, and
  painting the two alike would claim a CI setup that does not exist. Same rule, same reason, as
  `no-checks` not being `passing`.
- **Only the quiet states share a tone.** `idle`, `no-runs`, `no-repo` and `?` are all neutral, so the
  one amber pill in the table is the whole message; their four labels stay distinct all the same, since
  a column saying the same thing in four different situations has to be checked somewhere else.
- **`gh run list --repo <slug>`, not the working directory.** The answer is a property of the repository
  on GitHub, so nothing here depends on which folder it was cloned into — the pull requests are read the
  same way, from the same slug. `ProjectMonitor` caches the slug per project like `PullMonitor` does,
  and the two caches are **not** shared on purpose: both monitors are rebuilt when the project list
  changes, and a cache outliving them would be the only thing left holding a dead project.
- **A project with no GitHub remote is a state, not a failed lookup.** `readWorkflowsState(null)`
  returns `no-repo` without calling `gh`, which would otherwise fail at every poll, forever.
- **It rides `checksPollSeconds`, without a setting of its own.** Same cost class — one `gh` call per
  project over the network — and same subject; a second cadence would only offer a way to make the two
  GitHub columns disagree about how stale they are.
- **An unknown `status` is ignored, never counted as running.** GitHub has added values to that field
  before and the failure modes are not symmetrical: a wrong "running" lights the column up for good,
  and a column that is always on says nothing.

## Configurable projects

- **Projects are configuration, not code.** `ProjectId` is a free string and the list lives in
  `settings.json`. Do not reintroduce a hardcoded list, and that includes a seeding one: a
  `SEED_FOLDERS` pass over three placeholder names existed until 5.8.2 and matched **nothing on any
  machine**, so the empty table was already every user's first launch. Auto-detecting instead is
  refused on a measured ground, not a stylistic one: each project costs a `git` process per poll, so a
  first launch that adopted twenty-five repositories would hand the user a freeze nobody chose.
  `Detect repositories` offers that list on demand, and the table's **empty state** carries the first
  launch with the two routes in as real buttons.
- **`kind` and `expectedPort` stay `null` by default** so they follow the repository's `package.json`.
  Filling them in by force would let the configuration drift from the real project.
- **The id is derived from the folder, the label is editable.** A rename must never change the id, or the
  running terminal becomes an orphan.
- **A project is a folder, not necessarily an npm project.** Only an empty or non-existent path is a
  validation `error`; a missing `package.json`, or a missing script an action points at, is a `warning`.
  Those cases break one button, while git status, the terminal and `commit` all work. As an `error`, a
  single row of that kind blocked the "Save" button for the whole settings dialog.
- **What blocks Save is `saveBlocker`, and it says so beside the button.** The window scoped to one
  project ("Edit only this project") counts that project's errors only: the others are saved exactly
  as already stored, so a missing folder elsewhere must not lock a window that does not show it. The
  reason used to be a tooltip on a greyed button, which nobody hovers. The footer is drawn again once
  the scope is applied, since the load drew it before. The scope is checked against the stored
  configuration, not the live project list, which drops a disabled project and one whose folder is
  gone: the window edits both.
- **The renderer does not build a project configuration.** `buildProjectConfig` (IPC) builds it in the
  main process, so a project added from the table and a project added from the settings are identical:
  same id derivation, same label, same default actions. It used to be duplicated in both places, and
  already with two diverging label rules.
- **Changing the list rebuilds the monitor** and closes the terminals that have become unreachable
  (`reconcile`). The monitor keys its state by project, so mutating it in place would leave phantom rows.
  **Adding or removing** a project, that is: since 2026-08-24 a save that leaves the set untouched (a
  reorder, a rename) makes the monitors adopt the new list instead, keeping every state they hold. See
  the invariant on `sameProjectSet`.
- **The order of the table is a drag away**, and the gesture is the tabs' gesture: the row carries
  `draggable`, the drop marker is an inset shadow so nothing shifts under the cursor, the insertion
  point is named by the **neighbour** it lands in front of rather than by an index, and **nothing
  re-renders while a drag is in flight** (`draggingRow` in the renderer, the twin of `editingRow`),
  Chromium cancelling a drag whose element is replaced. A row stops being draggable while its rename
  input is up, or selecting text in the field would start a drag instead.
- **`expectedPort` no longer drives anything** since the probe was removed: it only serves the settings
  display. The port shown by the `serving :4201` badge comes from the process output, not from that setting.
  Still to decide: remove it or make it read-only.

## Tags on a project

Added on 2026-09-01, when the table grew past what a strip can be read at: with the backend services
watched alongside the fronts, the answer to "which stack am I looking at" had to be on the row. The
Projects tab filters on them since 2026-10-13 (see the filter bullets below).

- **A tag is a string a project carries, not an entity with an id.** There is no registry of tag
  *entities* in `settings.json` and there must not be one: it would mean a second shape to sanitise,
  orphans to collect when a project leaves, and two records able to disagree about which tags exist.
  The vocabulary is **derived** from usage (`tagVocabulary`), which feeds the suggestions and will
  feed the filter, and nothing can be out of sync with usage because usage is the only record.
- **The colour is the one exception, and it is a flat map, not a registry.** `AppSettings.tagColors`
  is `tagKey -> colour name`. It does **not** say which tags exist, so it cannot contradict the
  projects about the vocabulary; it only answers "what colour is this word". The distinction is what
  keeps the paragraph above true.
- **The colour belongs to the TAG, never to the project.** Stored per project, `backend` would be
  blue on one row and green on the next, which destroys the only thing the colour is for. That is why
  `onRecolorTag` takes no project id: a signature that took one would invite the wrong storage.
- **A tag's colour is a border and a dot, never text on a coloured ground.** The status pills of the
  columns to the right carry their colour in the **text**; two kinds of statement sitting side by side
  in one row need two kinds of paint, or a tag reads as a sixth pill state. The dot is the same 7px
  circle as `.pill__dot` on purpose: the app already says "which family is this" with a dot, and a
  second idiom for the same statement would be one more thing to learn. It does not inherit
  `currentColor` the way the pill's does, the tag's text staying neutral.
  *(This replaces the rule that stood here until 5.8.0, which refused tag colours outright on the
  grounds that colour in this interface only ever claims something is wrong. Overruled deliberately:
  with the backend services watched alongside the fronts, telling two stacks apart at a glance is
  worth a second colour vocabulary, and keeping it out of the text is what stops the two from
  colliding.)*
- **Six colours, from the ramp and nowhere else**, so `tokens.css` keeps its claim that every colour
  in it is a palette value. Each steps up to its lighter sibling in the dark theme, the same reasoning
  the status colours already record. A seventh tag reuses a colour rather than getting a shade nobody
  can name.
- **The colour is ASSIGNED and stored, not derived on read**, and both cheaper options were tried on
  paper and are worse. Deriving from the tag's rank in the sorted vocabulary never collides and
  repaints every tag after an insertion, so the association it exists to build is destroyed by adding
  a word. Deriving from a hash of the name is stable and collides constantly: five tags over six
  colours is better than even odds of two chips sharing one. Storing is the only option that is both
  stable and collision-free while the palette lasts. `withAssignedTagColors` picks the **least used**
  colour, so the first six tags of a workspace are six different colours with nobody having chosen
  anything.
- **Assignment happens in `sanitizeSettings`**, which is the choke point every write passes through:
  the settings form, the table's chip menu, and a file edited by hand. It reads the **sanitised**
  project list, or a tag the guards had just dropped would still be given a colour. Nothing is ever
  pruned: an entry for a vanished tag is a few bytes and it is what makes a tag deleted by mistake
  come back the colour it had.
- **`tagColors` passes TWO gates, like every settings key**, `asPatch` and the store, and it is
  sanitised in **both**, which is the exception to the rule the model names record. A model name is a scalar
  passed on as typed so that one place decides what a valid name is; a colour map is a whole object,
  so an unchecked one would put malformed entries into a patch that `update()` spreads over the cache,
  replacing the stored map before the store ever looked at it. Locked by `test/settings-patch.test.ts`
  and `test/settings-store.test.ts`.
- **The form's signature completes the map the way the store will.** `baseline` is recorded *before*
  the writes, because each one broadcasts and the echo has to be recognised when it lands. The store
  assigns colours to tags added in that very session, so comparing the raw draft would make every save
  look like an external change: the form would reload and wipe the confirmation it had just shown,
  which is precisely the failure the signature exists to prevent. `signature()` therefore runs
  `withAssignedTagColors` itself: the same pure function on the same inputs.
- **Two surfaces, and they are not redundant.** A right click on a chip in the table is the fast path:
  two levels, and the tag is named by what was aimed at. The `Tag colours` block in the settings is
  the complete one: keyboard-reachable, one row per tag with the count of projects it reaches, and the
  only place the whole vocabulary is visible at once. Same pairing as the Git tab's `...` button
  beside its right click. A third level under the row's menu (pick a tag, then pick a colour) was the
  alternative, and a three-deep chain of context menus for a choice among six words is the version
  nobody uses twice.
- **The current colour is skipped in the chip menu, not shown ticked.** `MenuItem` has no checked
  state, a disabled entry among six would read as a colour that is unavailable, and the chip that was
  right-clicked is already painted in it.
- **The rules live in `shared/project-tags.ts`, pure and tested**, because three sides apply them: the
  store sanitises on the way in, the settings form edits drafts, and the filter will read the
  vocabulary. Case is **preserved** for display and **folded** for comparison (`tagKey`), so `Backend`
  and `backend` are one tag spelled the way it was first written. Caps on the length (24) and the
  count (8) are layout constraints, not storage ones, and they are enforced at the boundary rather
  than in the editor alone: a hand-edited `settings.json` reaches the table without passing a form.
- **A comma separates, a space does not.** `design system` is one tag; a dashboard whose tags cannot
  hold a space pushes the user to invent an encoding. That is also why the comma is stripped from a
  tag rather than kept: the editor splits on it, so a tag holding one would not survive a round trip.
- **An absent list becomes no tags, never an inferred one.** A wrong tag is worse than none precisely
  because the field exists to filter on: a migration that guessed a tag from a folder name would put
  a project under a filter it does not belong to.
- **The tag filter is in the `Project` heading, not a bar** (written on 2026-10-13, on request). The
  strip must show every project without scrolling at its default height, and a bar of its own would
  take a row from it; the heading cell may wrap, alone in the table, so a long vocabulary costs a
  second heading line. One toggle per tag in the tag's colours, and nothing else: an `Untagged` chip
  and a "N hidden · show all" link shipped with it and were removed the same day, on request. A
  filter is cleared by clicking its lit chips again. `matchesTagFilter` and `pruneTagFilter` hold
  the rules.
- **Several tags show the projects carrying ANY of them**, decided over "all of them": picking two
  families adds them to the view, and an intersection empties as fast as tags are added.
- **An untagged project is hidden while a filter is on**, decided over the earlier intent of keeping
  them under every filter: a filter shows exactly what it says.
- **Session-local, never stored**, decided like the Jira assignee filter: a filter that comes back
  at the next launch hides rows for a reason nobody remembers choosing. The selection is pruned on
  every render, so a tag that left every project cannot keep hiding rows behind a chip no longer
  drawn, and a filter hiding every row says so ("No project carries the selected tags") instead of
  the first-launch greeting. It filters the view only: a hidden project keeps its server and polls.
- **The tag editor repaints itself and never calls `render()`.** It is the only block of that form
  that does: every other edit is a keystroke in a field that survives its own handler, whereas adding
  a chip replaces a list of elements, and a full render would destroy the input mid-sentence. Tagging
  a workspace is a dozen tags typed one after another. Suggestions are a native `<datalist>` rather
  than a popup of our own, the same judgement that keeps this app on context menus rather than modals.
- **The chips share the project name's line**, they are not a second line. A line per row would nearly
  double the height of a list this strip has to show without scrolling, and it would do it for a word
  that is context rather than state. The chips shrink before the name does, the name being what
  identifies the row.

### The row's context menu

Right click on a project row opens everything that row can do: its configured actions (the server one
reading `Stop` while it runs), a terminal, the folder, the rename, and the two tag gestures. The
buttons stay, and that is the point: they are the discoverable half, the menu is the fast one, exactly
the pairing the Git tab's `...` button and the fold's double-click already record.

- **It exists because of the tags.** The settings window is the right place to *configure* a project
  and the wrong place to tag twenty of them, which is a pass over the table. Everything else in the
  menu was already reachable and is there because a menu that only held tags would be a menu nobody
  opens for anything else.
- **Built on every open**, like the Jira transitions and the Git tab's repository menu: half its
  entries depend on state that moves under it, and a remembered list would offer a `Run` the row has
  already turned into `Stop`.
- **Flat, no separator.** `MenuItem` has none, and adding one to a shared widget for one caller is the
  change to refuse. Ordered by use rather than by kind: the actions first, the tag entries last, being
  the ones that edit configuration rather than run something.
- **The tag entries open a SECOND menu at the same spot**, the app's standing answer to a submenu
  (the Jira repository picker and the Triage handoff both do it). A real submenu means hover timers,
  edge flipping and a keyboard model, which is a menu framework for a list of five words.
- **`Add a tag` goes straight to the field when the vocabulary is empty.** A second menu holding a
  single `New tag` entry is a click spent asking a question with one answer. That is the state of a
  fresh install and of the first project ever tagged.
- **`Add a tag` is disabled at the cap, and `Remove a tag` is absent when there is nothing to remove.**
  Past `MAX_TAGS_PER_PROJECT` the save is a no-op, so a live entry would accept a click and change
  nothing, which is the failure the distributable-feature rule names outright. Absent rather than
  disabled for the other one: a permanently dead entry in a menu this short is noise, and the row's
  chips already say there is nothing there.
- **The inline tag field is the rename input's twin, guards included**: `onEditingChange` so a git poll
  does not delete it mid-word, and `draggable` cleared so selecting text does not start a drag. It
  closes on Enter as a **consequence**, not a choice: an accepted tag is saved, the save comes back as
  a broadcast, and the table is rebuilt from it, so the field would be destroyed under the caret
  whatever the handler did. Hence `close()` **before** the save, or that very rebuild is the one the
  editing guard skips.
- **A right click inside a field is left to the browser.** The rename input and the tag input are the
  only ones in this table, and taking their native menu away would remove the paste that puts a path
  or a ticket key in there.
- **The vocabulary comes from the stored configuration, not from the rows.** `resolveProjects` drops a
  disabled project and one whose folder is gone, and a suggestion list shrinking with them would lose a
  word the user had introduced.

### Grouping the table by tag

- **It is a REORDER, never a sort key**, and that is the invariant on the stored order applied rather
  than bent. `sortProjectsByTag` permutes the configuration and the settings window saves it, so the
  grouping reaches the table and the new-tab menu the way a drag does. A sort held
  in the view would make the table disagree with the other two, and a drag would then be arithmetic
  on a list nobody displays. Corollary, and the reason it needs no toggle: there is nothing to turn
  off, and a drag afterwards refines the result instead of fighting it.
- **The Jira tab's column sort is not a precedent against this.** That list is *fetched*, so it has no
  stored order to contradict and a sort there is the only order it has. This one has one, and it is
  the configuration.
- **A project is grouped by its FIRST tag.** A project has to land in one group; the chips are in
  insertion order and the user controls that order, so the key is something they can change rather
  than something derived behind their back.
- **Untagged projects go last**, being the residue and not a group: first, they would push every
  grouped project below the fold.
- **The order inside a group is the order it already had**, which is `Array.prototype.sort` being
  stable since ES2019. That is a reliance and not a coincidence, hence its own test: a group is
  arranged by drags, and reshuffling it on every click would throw that arrangement away.
- **The command lives in the settings window, beside `Add` and `Detect`.** It edits the **draft**, so
  the result is on screen before anything is written and closing without saving undoes it, which the
  table could not offer: there, every gesture saves immediately. Disabled while nothing is tagged,
  same rule as `Add a tag` at its cap.
- **A grouping click must not disturb a running server**, and nothing was needed for that: the result
  is a permutation, so `sameProjectSet` holds and the monitors adopt the new order instead of being
  rebuilt. Pinned by a test in `test/project-order.test.ts`, because it is the property that would
  break silently if grouping ever started dropping or adding an entry.

### The Worktrees tab's `PR checks` column

Added on 2026-09-04, the projects table's `Checks` column asked for on a tab whose rows are branches.

- **It is a JOIN, not a query, and that is the whole design.** The obvious build was
  `readChecksState(worktree.path, ...)`: that function runs `gh pr view` in a folder and reads the pull
  request of whatever is checked out there, which is exactly the question, and a worktree is exactly a
  folder with its own branch. Refused on cost. `gh --version` alone measures 79 ms here (see the
  performance section below), a `gh pr view` is that plus a network round trip, and this would be one
  per worktree on every poll, on the tab whose read is already the widest in the strip. Meanwhile
  `gh pr list` runs once per followed repository and already returns `headRefName` and
  `statusCheckRollup` for every open pull request, because the pull request tab needs both. So the
  answer is in a payload the renderer holds, and `presentWorktreeChecks` matches a branch name against
  it. No new IPC, no new service, no new spawn.
- **`presentWorktreeChecks` takes a branch and a repository's pulls, not a row.** What it does is match
  a name against a list; handing it the whole worktree would hide that and invite it to grow a
  dependency on the tab.
- **Five silent states, and none of them may be flattened.** `not followed` (this project does not
  follow pull requests, so nothing was ever asked, and it is the one state with a fix, named in the
  title), `?` (gh failed, with the reason), `not pushed` (no upstream, so no pull request can exist),
  `…` (followed, not read yet) and `no PR` (pushed, read, nothing open). Reporting the first as `no PR`
  would answer a question nobody asked, which is the failure `no-checks` versus `passing` already
  records. The upstream test comes **before** the lookup for the same reason: a miss there would come
  back as `no PR` and read as an answer rather than as a precondition.
- **A detached worktree needs no special case.** `detached@<sha>` is not a branch name, matches
  nothing, and lands on `no PR`, which is the right answer. Pinned by a test so nobody adds a branch
  for it.
- **Only OPEN pull requests are listed**, so a merged branch whose worktree is still around reads
  `no PR`. That is the correct answer to "is anything waiting on this branch" and it is worth knowing
  it is not the same sentence as "this was never reviewed".
- **The column sits BEFORE the branch, which is not where it would be read.** Measured, having put it
  between the branch and the state first: the verdicts landed on **six different x positions across
  nine rows**. The state track is `auto`, so it is sized by its own row's badges, and what it takes
  comes out of the `1fr` branch; anything after that `1fr` therefore moves with the width of the badges
  two columns along. Before it, the offset is two fixed tracks and two gaps, identical on every row.
  This is the rule `.worktree` already stated for its other tracks, applied to one more: the `1fr` has
  to be the last flexible thing before the right-aligned end. Verified after the move: one x per
  column, at 980px and at 760px.
- **112px, because `not followed` measures 102px** in a pill at `--font-xs` 600 with its dot. Fixed and
  not `auto`, since each row is its own grid and an `auto` track would be sized per row, which is the
  thing a column is not.
- **A prunable row gets an empty cell, not a verdict.** Its folder is gone, so `hasUpstream` was never
  read and the branch's pull request is beside the point: the one thing to do with that row is prune
  it, which its own pill says. The cell is still emitted, or the tracks after it would shift up a
  column on that line.
- **Unreadable git counts as "not pushed", not as pushed.** It is the branch of a folder this tab could
  not read, and claiming an upstream would send the join looking for a pull request on a branch name
  nothing confirmed.
- **Nothing was added to keep it fresh, and that is deliberate.** The tab already re-renders on the git
  poll while it is visible (10 s by default) and the pulls arrive every 180 s, so the column trails a
  new payload by at most one git poll. A repaint hung off `onPullsChanged` would be a second trigger
  racing the slower source for no gain.

### The header row

Added on 2026-09-04, the tab having had five columns and no way to know what any of them was.

- **It reuses the row's own grid CLASSES, not a copy of its tracks.** `.worktree-row worktree-row--head`
  wrapping `.worktree worktree--head`, which is the only way a label can sit over the column it names:
  one grid definition, so a width changed on the row cannot leave the header pointing at the wrong
  thing. This is `.issue--head` in the Jira tab, down to the reason for each override. The **outer**
  wrapper matters as much as the inner grid: it carries the 22px track of the life-cycle menu, and
  without it the five headings would spread over a row 24px wider than every line below.
- **Sticky, and INSIDE the scroller.** Hoisted into the bar above, it would be a box of its own and
  would drift by exactly the width of the scrollbar the moment the list overflows, which on this tab is
  most of the time. Measured with a scrollbar present: 877px of header over 877px of row, and columns
  1 to 4 aligned to the pixel.
- **`top: 0`, and a negative offset is the trap.** It was tried first, to cover the 6px grid gap between
  the bar and the list, and it is wrong twice: that gap is outside the scroller and never shows
  anything, and content placed above a scrollport is **clipped** by the very `overflow` that makes
  sticky work. It only sliced the top off the headings.
- **`background: var(--surface)`, and there is no `--bg` token.** The first version used one, which
  resolved to nothing and left the header transparent, so the rows scrolled visibly through it. It has
  to be opaque, and `--surface` is what `body` is painted with and what `.issue--head` uses.
- **`.worktree` is a class, not an element selector**, so a `div` wearing it inherits the row's hover
  rule as well as its grid. The heading needs the same three overrides `.issue--head` needs: no
  pointer, no hover highlight, and the border reduced to its bottom edge.
- **The `State` heading is right-aligned, and that is forced rather than chosen.** Its track is `auto`,
  so it is sized by its own row's badges and the header's is sized by the word itself: their left edges
  cannot agree and their right edges always do, that being the edge the badges themselves line up on.
  Measured: 6px apart on the left, 0 on the right.
- **Not sortable, unlike the Jira header it copies.** This tab's order is the configured project order
  and then the folder name with numeric collation, a decision recorded in `flattenWorktrees`, and a
  click that reshuffled it would be the sort-held-in-the-view that the grouping rule already refuses.
  So plain labels, and the hint of each column in its `title`.
- **Emitted only with rows behind it, and after the per-project errors.** A header over "No worktree in
  these projects" is five words explaining an empty box, and a project whose `git worktree list` failed
  is not a column of anything.
- **`WORKTREE_COLUMNS` holds the labels in track order**, one list so a label and its track cannot drift
  apart, the same reason `JIRA_COLUMNS` exists. The type is `.table th`'s: uppercase, `--font-2xs`,
  600, letter-spaced. Two tabs of one app naming their columns in two different types would read as two
  applications.
- **No `role` at all, deliberately.** These rows are buttons in a list, not cells in a table, so
  `columnheader` would be a promise with no `table` or `grid` behind it to keep. (The Jira header does
  set `role="row"` on a div with no table ancestor, which is a half-pattern worth not copying.) The
  labels stay readable as plain text, which is what a sighted reader gets too, and each row's own
  `aria-label` already names the worktree it opens.

### The tags on the OTHER tabs: dots, not chips

Added on 2026-09-03. Two surfaces name a project outside the projects table, and both show its tags:
the pull request tab's repository column and the project cell of every worktree row. The Git tab
showed them on its repository tabs until those became a `<select>` (2026-10-22), whose options hold
text only. Jira lists issues, so there is nothing to tag there. Triage is no longer in that list, and what it
shows is not this vocabulary: a ticket's domain and its `100% agent` flag are chips a run produced,
closed and fixed, reaching the same palette **tokens** through their own modifiers. They borrow the
drawing and share none of the plumbing, deliberately, `AppSettings.tagColors` being the user's, keyed
by word, and the word `backend` existing in both.

- **The chip does not travel; the dot does.** Both surfaces are fixed-width and read down their
  length: 190px for the pull request repositories, a 104px grid track for a
  worktree's project. A labelled chip in either of them has to be paid for by widening the column the
  strip is actually read in, and the question these rows ask is "which stack is this line", not "what
  is this tag called". So the word stays in the projects table, which is the permanent legend, and what
  travels is the half of a chip the eye was scanning anyway. `shared/project-tags.ts` already said the
  dot is the thing the eye scans; this is that sentence applied.
- **Both densities live in `renderer/ui/tags.ts`**, `buildTagChips` and `buildTagDots`, and the chip
  builder moved out of `project-table.ts` to get there. They reach `--tag-colour` through the same
  `tag--<colour>` class, and that shared class name is the drift surface: a palette entry renamed in
  one file and not the other paints nothing, with no error anywhere. The settings window keeps its own
  two variants (an editable chip with a remove button, a preview chip beside a colour select) because
  they are different drawings, not the same one at another size.
- **Read-only there, and that is not laziness.** A tag is configuration in the projects table and
  *context* on these rows, so both gestures stay where the tag is edited.
- **`RepoPulls` and `RepoWorktrees` are NOT widened with a `tags` field**, and the reason is freshness
  rather than tidiness. Those two payloads arrive from **polls**; a tag change arrives as a settings
  broadcast. A tag carried on them would appear in the projects table at once and in the pull request
  column at the next GitHub poll, which is up to a minute of two tabs disagreeing about one word.
  `TagPalette` is assembled in the renderer from `this.projects`, the list the main process built those
  payloads from, so the lookup always hits and can never be stale.
- **The dots come BEFORE the name**, so the coloured marks of a whole column start on one edge, which
  is what makes a column of them scannable at all. The cost is accepted and it is real: an untagged row
  starts at the left edge while a tagged one is indented, so the *names* no longer align perfectly. No
  gutter is reserved to fix that, an empty 41px column being paid for by every row to align a handful.
- **Four dots, and the fifth is clipped rather than dropped.** `MAX_TAGS_PER_PROJECT` is eight, which
  at ten pixels each is eighty of a hundred and ninety: at the cap the strip would leave the project's
  name a stub, and eight dots answer the question no better than four. `max-width: 41px` on
  `.tag-dots` shows four whole dots and a sliver of a fifth, and that sliver **is** the cue, the
  ellipsis of a name said in the only vocabulary a strip of dots has. Nothing is lost: the `title`
  names every tag whatever the width shows.
- **The strip is one `role="img"` with the tag list as its label**, the pattern the Triage tab's state
  marker already uses. A `title` on a span holding no text is announced by nothing, so without it the
  dots would be a statement that exists for a sighted reader only. One image and not one per dot, for
  the same reason there is one tooltip: the fact is the set, and five images announcing a colour each
  is a row nobody can listen to.
- **Two CSS rules stopped being scoped, and both were latent bugs.** `.pulls__repo-name` now truncates
  in every column rather than only inside `.git__repo-line`: the pull request column wrapped a long
  name over three lines, and the dots beside it are what made that visible. And it takes `flex: 1`,
  because `justify-content: space-between` kept the count on the right edge only while the row had
  exactly two children; with three it spread them evenly and left the name floating in the middle.
  Stated on the name rather than left to the distribution, so the row survives the next thing added.
- **The worktree row grew no fifth track.** The dots share the existing 104px project cell, which is a
  flex row now: a track wide enough for the dots would be a track most rows leave empty, on a grid
  whose minimum width is the sum of its fixed columns. The truncation moved from `.worktree__project`
  onto `.worktree__project-label`, the cell now being the row rather than the text.

## Running on a machine that is not the author's

Added on 2026-10-02, to hand the app to colleagues. Every rule here exists because the app worked
on exactly one machine: the defaults, two helpers and three skills were the author's own.

- **No default names a folder.** `projectsRoot` and `workspaceRoot` default to empty, editable in
  the settings (Repositories folder, Agent workspace folder). They were `~/oxum/projects` and
  `~/oxum`, a layout no other machine has: Detect scanned a missing folder and every headless run
  was spawned in it. A stored value is kept, so an install that had the old defaults explicitly
  moves nothing. Detect scans the folder in the field, saved or not, and asks for one when empty.
- **A headless run starts in a folder that exists** (`runFolder`: the configured one, else the
  home folder), and `runAgent` checks its working directory first. Node reports a missing cwd as
  ENOENT, the code a missing binary gets, so a fresh install used to blame Claude Code for a path.
- **`runAgent` runs a `.cmd` shim** through `cmd.exe`, with `main/spawn/command-resolve.ts`, the
  resolver the Extensions tab already used (`where.exe`, an `.exe` wins, the line quoted by
  `cmdLine`). An npm-installed Claude Code is a `claude.cmd`, which `spawn` refuses without a shell.
- **Worktrees are the app's own by default** (`git/native-worktree.ts`). The author's `wt` shell
  function did it, and on Windows 11 `wt` without it is Windows Terminal, so a colleague's click
  opened a terminal window instead of failing. Its rules are ported, not reinvented: a branch from
  `origin/HEAD`, `<KEY>-<repo>` or `wip-<slug>-<repo>` folders with `<KEY>-<slug>` or `wip/<slug>`
  branches, a `node_modules` junction to the main checkout, the junction taken out **before**
  `git worktree remove`, a fork's pull request fetched from `refs/pull/<n>/head` and checked out
  detached, a locked folder told apart from a dirty one. `worktreesRoot` (empty = a `worktrees`
  folder beside the repository) says where; `worktreeHelper` set to a name keeps a helper doing it
  in a terminal tab, as before. Pinned by a test on a real repository with a real origin.
- **Handoffs have a built-in prompt, and a skill as an override.** `handoffAsk`, `handoffAuto` and
  `handoffFeedback` name a slash command (`/ticket`); empty is the app's own sentence, which says
  what to do and where `triage.json` is, so the session reads the notes from it. It holds only
  this app's text, because it lands in a double-quoted shell argument. `migrateHandoffs` fills a
  key that was never stored with the skill of the old name when one is installed, once, so an
  install that used `/ticket` keeps it; an empty key that was saved stays empty.
- **Plan mode is a profile field, `planArgs`, not a second command.** A plan session runs the
  interactive command's program followed by those arguments (`buildPlanCommand`), so the two can
  never name different binaries, and any later feature that opens a session in plan mode builds it
  the same way. Claude Code's default plans first and only *allows* skipping permissions once the
  plan is accepted. A profile stored before the field gets that default only if it runs the same
  program: Claude's flags on a Codex profile would be an unknown option. Empty means no plan mode,
  and the handoff says where to set it instead of launching a guess. `Work on this in plan mode`
  is the asking handoff started differently, so it names the same skill and records the same Jira
  writes.
- **Git Bash is also found in a per-user install** (`%LOCALAPPDATA%\Programs\Git`).
- **A notice, never a silent update.** `updates/update-check.ts` asks the public releases API
  (`net.fetch`, no `gh`, which a colleague may not have signed in) 15 s after launch and every six
  hours, and the header shows **Version X is available**, downloading the installer. An unsigned
  build replacing itself is what antivirus and IT policies stop; a button leaves the reader in
  charge. Any failure is no notice and a log line. `updateCheck` turns it off.
- **A team configuration is a file one person exports and another imports** (`shared/team-config.ts`).
  It carries what a team shares: projects with paths written `~/...`, actions, tags and colours, the
  Jira site and keys, the agent profile and models. Never a secret, an email, a window size, a
  personal skill or `enabled`, which is one person's choice of what to watch. An import **adds**
  projects whose folder exists here, lists the missing ones, skips what is already configured,
  replaces the agent and Jira site after a confirmation in main that lists all of it, and is
  refused while the settings form holds unsaved changes.
- **The user documentation is `docs/`, and it moves with the code.** The README is one page
  (install, prerequisites, a link); `docs/` holds getting started, the settings, the terminal, one
  page per tab, troubleshooting and development. It says what a reader sees and does, never why it
  was built that way: the reasons stay here, so a fact lives in one place. **A change to something
  a user sees updates its page in the same commit**, and a new tab gets a page and a line in
  `docs/README.md`. Examples use made-up names, the repository being public.
- **`appId` and `APP_USER_MODEL_ID` keep the author's identity on purpose.** Changing them would
  install a second app beside the first and orphan the Start Menu shortcut toasts depend on.

## Performance: a spawn is cheap nine times out of ten and catastrophic the tenth

Measured on 2026-09-02 after visible micro-freezes while typing, and **re-measured on 2026-09-09
because the first analysis was aimed at the wrong statistic and the freezes carried on**. Keep the
correction in mind before optimising anything here: the renderer was innocent both times (0.39 CPU
seconds over a 30 s idle window against 3.73 for the main process).

- **`uv_spawn` calls `CreateProcessW` synchronously on the event loop thread of whoever calls it.**
  A spawn is therefore not work the loop has to get through, it is time the loop is not running. A
  keystroke's echo travels renderer to main to pty to main to renderer, so a blocked main process is
  literally a terminal that has stopped echoing. This part was right the first time and is the whole
  mechanism.
- **The cost is bimodal, and the median hides it.** The 2026-09-02 figures (31 ms for `cmd /c exit`,
  37 ms for `git --version`, 79 ms for `gh --version`) are median wall times of the whole call, which
  is neither the blocking part nor typical. Separating the synchronous part over 150 sequential
  spawns:

  | command | sync p50 | sync p90 | sync p99 | sync max | blocks >100 ms |
  |---|---|---|---|---|---|
  | `cmd /c exit` | 8 ms | 22 ms | 851 ms | 1653 ms | 9 % |
  | `git status --porcelain=v2` | 8 ms | 11 ms | 833 ms | 846 ms | 6 % |

  Roughly **one spawn in thirteen holds the thread for over 100 ms**, and the distribution is
  identical for a process that does nothing at all, which is what proves it is process creation being
  hooked by two real-time scanners rather than git working. Their exclusion list is locked by policy.
- **A concurrency limit cannot fix a tail.** The pool spreads the median and leaves every ticket in
  the same lottery. The projects table's poll, already one call per project and already pooled at
  four, still blocked the main process for **429 to 468 ms on four passes out of five**. That is what
  5.9.0 shipped, and it is why "we already pooled it" was not an answer.
- **Two levers work. Both are applied.**
  1. **Spawn fewer times**, which scales the number of tickets. `readGitState` is one call, not four.
     The Git tab's read is four, not seven (`readUpstream` was redundant with the `%(upstream:track)`
     `readBranches` already asks for, and `readSequencer`'s `rev-parse` became a `readFileSync` of
     `.git`). The table's `Checks` column is a **join** against the pull requests already read, not a
     `gh pr view` per project, which is eleven `gh` processes a minute: same argument the Worktrees
     tab's `PR checks` column was built on, finally applied to the column it was copied from.
  2. **Do not spawn on the main thread.** `main/spawn/spawn-pool.ts` runs every `execFile` in the app
     on one of four worker threads. Same eleven calls, same pool of four, worst **main**-loop lag:

     | where the spawn happens | worst main-loop lag | mean wall |
     |---|---|---|
     | main thread | 529 ms | 496 ms |
     | worker thread | **27 ms** | 1825 ms |

     The wall time gets worse and that is the trade: this serves background polls and reads behind a
     tab, never anything a user waits on, since everything interactive is a pty and ptys never came
     through here. **Any new `execFile` in the main process is a bug**: go through the pool.
- **`RowsChanged` is not a heartbeat**, and using it as one was the worst offender of the lot. It is
  pushed by the git poll, the checks poll, the workflows poll, a reorder **and every server-output
  patch**, so hanging the Worktrees tab's read off it meant a dev server printing `Building` fired
  eighteen child processes. `GitPolled` exists for that and fires once per finished git poll. Two
  supporting rules: `patchServer` compares before pushing (which is why `ServerState.lastSuccessAt`
  was deleted, a fresh timestamp per success marker being the one field able to defeat the
  comparison), and both git-backed reads go through `singleFlight`, which coalesces overlapping calls
  but always runs one more pass afterwards so a gesture is never answered with pre-gesture state.
- **A pool has to see every spawn of a read.** `readAllWorktrees` was a `Promise.all` over the
  projects with a pool of four *inside* each one, which bounds nothing: eleven `worktree list`
  processes in the same tick, then up to forty-four status reads, and **2343 ms** of blocked loop in
  one go. It is now two passes through one pool, because the second pass's items are what the first
  pass discovers.
- **A field nothing displays still costs something.** `GitState.stashes` cost a `git stash list` per
  project per poll with no consumer at all; `ServerState.lastSuccessAt` cost a full row push per
  build marker, also with no consumer. Before adding a field to a polled shape, name what shows it.
- **The pty scrollback is a ring of chunks** (`main/terminal/scrollback.ts`), not a string. The
  obvious `buffer = (buffer + chunk).slice(-LIMIT)` recopies all 200 000 characters on every chunk a
  pty emits: 3000 chunks of 400 bytes measured **168 ms and 9 MB of garbage against 0.4 ms and none**.
  Never the cause of a freeze at 56 microseconds a chunk, and unbounded allocation churn on the one
  thread that must not stop. Trimming drops whole chunks, so a replayed tab can never open on half an
  ANSI escape.
- **The portable build is not the cause and was suspected.** It unpacks to a fresh temporary folder
  on each launch, which the scanner has never seen, so the launch and the first poll are slower.
  Steady-state typing is identical.

## Verified traps

- **`stripAnsi` must be anchored on `\x1b`.** Without the anchor, the pattern eats `[ERROR]` itself.
- **`gh pr checks --watch` blocks.** Use `gh pr view --json statusCheckRollup`.
- **An empty rollup is not a success.** The `no-checks` verdict is distinct from `passing`.
- **`gh run list` answers `[]` with exit code 0** on a repository that has no workflow at all, exactly
  like one whose runs have all finished. Verified on a real repository with no `.github/workflows`. The
  two are told apart in `parseRunsPayload`, hence the `no-runs` verdict.
- **The pty is a prebuilt Node-API binary** (`@lydell/node-pty`), so it loads into Electron without
  recompilation. The machine has no Visual Studio C++ workload: do not introduce a native dependency
  that would require `node-gyp`.
- **node-pty does NOT append `.exe`, and it is the only spawner here that does not.**
  `pty.spawn('git', ...)` throws `File not found`; `pty.spawn('git.exe', ...)` resolves it from `PATH`
  and runs. `execFile` and `CreateProcessW` both add the extension themselves, which is why `git` is
  enough for every other call in the app and why this one looked right. It shipped broken: the Git
  tab's commit **and** amend opened a tab whose only content was `Could not launch git`, which reads
  as git being absent from the machine. Hence `GIT_PTY_FILE` in `run-git.ts`, next to the runner that
  already owns "how git is called here", and a real-pty test in `test/terminal-manager.test.ts` that
  pins **both** directions: no type and no lint rule can tell that one spawner needs an extension the
  other does not.
- **ConPTY splits the first character of a program's output from the rest.** It emits that character,
  then the window-title OSC sequence, then the remainder, so a raw buffer reads
  `g<title escape>it version`. Any test or parser matching a word at the start of a pty's output has
  to go through `stripAnsi` first, whose OSC branch closes the word back up.
- **Packaging**: `**/*.node` must be in `asarUnpack`. Two targets are produced, NSIS and portable, and
  the portable one needs its own `artifactName`: both emit a `.exe` and would fight over the same file
  name. They deliberately share the `appId`, and therefore the same `userData` and the same
  single-instance lock.
- **The test suite is not all pure units.** Around 60 tests fork a real `git` against a temporary
  repository and a few drive a real pty, so their duration follows process spawning and disk rather
  than the code under test: `test/git-commands.test.ts` measured 12.5 s here and 8.9 s on a CI
  runner, a spread of about 2 in either direction. Hence `testTimeout: 30_000` in `vitest.config.ts`,
  Vitest's 5 s default having no room for the bad side of that. The two pty tests keep their own
  explicit 15 s, lower and deliberate.
- **git answers with the physical path.** Handed a junction, or an 8.3 short name such as the
  `C:\Users\RUNNER~1\...` a CI runner's TEMP carries, `git worktree list --porcelain` prints the
  resolved target instead. Both verified on Windows. So the main checkout can only be excluded once
  `canonicalPath` (`realpathSync.native`) has resolved the configured path: folding separators and
  case cannot see through an alias, and no string rule can. This is what a first CI run found, on a
  test that had passed on this machine for weeks.
- **The icon is `resources/icon.ico`**, multi-size (16 to 256), generated rather than drawn by hand:
  each size is traced at its own resolution, with a proportionally thicker stroke below 32 px where
  downscaling turns the glyph to mush. `windowIcon()` only passes it to windows **in dev**: a packaged
  exe already carries its icon, and the file is not in the bundle.
- **No `DEFAULT_SETTINGS` constant may come from a module that imports others.** When `settings-store`
  imported `DEFAULT_PROJECTS_ROOT` from `registry`, the constant was `undefined` when `DEFAULT_SETTINGS`
  was evaluated: `projectsRoot` went out empty, the seeding scanned a non-existent path, and the
  dashboard started with an empty table and not a single error. Those values live in
  `projects/project-id.ts`, which imports nothing.

## Visual grammar

Set on 2026-10-13 by a design pass over every surface, on request, after an audit found the colours
held (no literal colour, every size a token) while the grammar had drifted: six ways to say
"selected", three hover gestures, five row heights, three button heights. What follows is the
grammar; a new surface follows it rather than inventing a seventh way.

- **One keyboard ring, everywhere**: a 2px `--primary` outline at 1px offset, on a zero-specificity
  `:where(...)` rule at the top of `app.css`. It existed in the settings window only. A control with
  a deliberate indicator of its own (a resizer that lights up, a rename field) keeps it by being more
  specific, and the xterm is left out, its pane frame already saying where the keyboard is.
- **`color-scheme` follows the theme** (`tokens.css`), so native scrollbars, select popups and
  checkboxes are dark in the dark theme.
- **Two corners**: controls (buttons, inputs, selects, tabs, icon buttons) take `--radius-sm`,
  containers (cards, group frames, panels, menus) take `--radius`. Dots are `50%`, pills `999px`.
- **Icon buttons come in three sizes, by place**: 24px square in the chrome and the board toolbar,
  22px with a 13px glyph in a pane's strip (surface controls, zoom and note alike), 22px faded until
  hovered on a list row (`.icon-button--row`, which now also wakes on its own hover and on the Vault
  card and Activity column it sits in).
- **Disabled is 0.45 opacity**, for buttons, icon buttons and day toggles alike.
- **`.button + .button` adds 4px only in inline flow**: the rows that space their children with a
  flex `gap` reset it, or the two spacings added up.
- **A list says "hovered" with the ground and "selected" with the ground plus a 2px `--primary` edge**
  on its leading side: `--surface-hover` for the first, `--surface-inset` and an inset box-shadow for
  the second, never a border and never a weight change, so a row's text does not move when it is
  picked. The settings rail and a selected board card already said "this one" on that edge.
- **Nothing changes weight on becoming active**: tabs, suggestion buttons and filter chips keep their
  weight, and an active tab keeps its look under the cursor.
- **Two row heights**: 3px vertical padding for the dense lists (Git files, Explorer), 5px for every
  other list. Rails are 190px.
- **One column heading recipe**, the table's: `--font-2xs`, 600, 0.06em, uppercase, `--text-faint`.
  The settings window is the exception on purpose: its labels are sentences.
- **One empty-state look** (`--text-faint`, `--font-sm`, line height 1.5) and one loading spelling,
  `Reading…` with the ellipsis character.
- **`--text-faint` is darker in the light theme** (#6b6b6b, 5.3:1 on white) and is not a palette
  value: grey-500 was 3.6:1 and sets most of the small print. The dark theme keeps grey-500.
- **A healthy pill is green on a green tint**; it was green on the primary's red tint.
- **On the board**, the badge keeps the accent for an agent only (a server's and a watch's are
  neutral), a quiet session is a filled faint dot and an ended one an empty ring, and a card has the
  same corner as a group frame.

## Typography

- **No hardcoded font size in the CSS.** All 64 `font-size` declarations go through seven tokens
  (`--font-3xs` to `--font-xl`) which are **ratios** of `--ui-font-size`, written on the root element
  from `uiFontSize`. Ratios and not absolute sizes, for a measurable reason: subtracting a fixed pixel
  amount from a variable base flattens the scale as the base grows, and a configurable typographic scale
  then becomes seven sizes that all look alike.
- **The ratios are the historical sizes divided by 12**, the middle step. At the default base nothing
  moves by a fraction of a pixel: this was a refactor, not a redesign. Adding a rule means `--font-md`
  unless there is an explicit reason; the extremes exist because the design already used them (uppercase
  column headers, badges).
- **The terminal is NOT on that scale.** xterm carries its size as an option, fed by `terminalFontSize`:
  two separate settings because they answer two different questions ("can I read the app" versus "how
  much output fits in a pane"). Do not merge them.
- **`applyUiFontSize` is called in BOTH renderers.** The dashboard and the settings window are two pages
  of the same chrome; a setting that resized one and not the other would read as a bug, all the more so
  since the form that changes it is in the window that would not follow. In `settings.ts` it is called
  **before** the guards in `onSettingsChanged`, otherwise the echo of its own save, which is the exact
  case that resizes this form, would be discarded.
- **Changing the interface size refits the terminal.** Larger text makes the tab row and the strip's
  chrome taller, so the box left to the terminal changes size without the window having moved: `resize`
  does not fire.
- **The bounds (`UI_FONT_SIZE`, 11 to 17) are tighter than the terminal's**, and that is deliberate:
  this size draws text inside boxes whose padding is fixed, and beyond that a tab row or a badge presses
  against its own borders. The clamp is duplicated on the renderer side (`clampUiFontSize`) because a
  hot-reloaded renderer can read a bootstrap from an older main process, and because a `NaN` passed to
  `setProperty` produces an invalid declaration: every token then falls back to its default, which
  changes the whole interface with nothing to signal it.

## Commands

```bash
npm run dev        # run the dashboard from source
npm test           # Vitest on the pure units
npm run lint       # ESLint, zero warnings tolerated
npm run typecheck  # tsc on the node, web and test projects
npm run dist       # installer, zip and portable build in release/
npm run dist:zip   # only the zip, under the name the GitHub release carries
npm run dist:setup # only the NSIS installer, under the versioned name the GitHub release carries
```

## Versioning

**SemVer, and the major is the one that needs a rule** because this is an application and not a
library: there is no API for a caller to break, so "breaking" has to be defined against the
person running it. It is, and these are the cases:

- **MAJOR** when an upgrade does not leave the app as its owner left it. Stored state that can no
  longer be read or that loses a value (`settings.json`, `triage.json`, `auto-runs.json`,
  `pull-reviews.json`, `automations.json`), a setting that has to be filled in again, or a
  feature that is **removed** rather than changed. A visible affordance disappearing counts:
  somebody had it yesterday and does not today, which is exactly what a major number is for
  warning about.
- **MINOR** for a feature that adds. A new tab, a new column, a new setting with a default, a new
  file the app writes for itself. Nothing an existing install has to be told about.
- **PATCH** for a fix, and for anything invisible: a refactor, a comment, a test, a dependency
  that changes nothing on screen.

Two consequences worth stating, because both have come up:

- **A settings key renamed with a fallback is MINOR, not major.** `claudeAnalysisModel` becoming
  `agent*` read the old name for a version, so nobody had to do anything, which is the whole
  test above. Dropping that fallback later would be the major.
- ⚠️ **The number is also the only way to tell three builds apart**, since the installer, the
  portable and the zip are identical on screen and share one `userData`. That job is served by
  the version changing at all, not by which digit changed, so it is never an argument for
  choosing one over another. Pick the digit by the rule above and nothing else.

## Release

Pushing a `v*` tag runs `.github/workflows/release.yml`: the gates (lint, tests, typecheck), the zip
and installer builds, then the publication. It is the only workflow and therefore the only gate, so a breakage only
shows up at tag time, and a failure means moving the tag rather than re-running the job: Actions
resolves the workflow and the code from the pushed ref, so a re-run rebuilds the same broken commit.
Three rules the workflow enforces and that a change must not break silently:

- **The tag has to equal the `package.json` version**, or the job fails early and on purpose. The
  title bar is the only way to tell which build is running, and all the artifacts share one
  `userData`, so a tag lying about the version would make that reading useless.
- **One release lives at a time.** The earlier ones are deleted after the new one is published, in
  that order, so a failure never leaves zero releases. **Tags are kept**: they are the only link
  from a version to a commit.
- **Two assets now, and the installer is the one the notifications need.** `dist:zip` and
  `dist:setup` both run, and the release carries `oxum-dev-dashboard-win-x64.zip` and
  `oxum-dev-dashboard-<version>-win-x64-setup.exe`. The zip stays because its permanent URL is already in use
  and because it is the install-free way in; the installer exists because a Windows toast is only
  delivered to a process whose AppUserModelID matches a **shortcut installed on the Start Menu**, and
  a zip installs no shortcut. A build that only shipped the zip could never notify, however correct
  `notify.ts` is.
- **Every `dist` script passes `--publish never`, and the one that did not is what broke 5.13.0.**
  electron-builder **publishes by itself** when it sees a git tag, and NSIS is an updatable target, so
  it generates an update descriptor and goes looking for a token: `GitHub Personal Access Token is not
  set`, exit 1, after the installer had already been built correctly. The zip alone never hit it, which
  is why the trap sat there unseen through every earlier release. It does not reproduce locally either,
  and that is the nastiest half: a local build runs **before** the tag exists, so the same command
  passes on the machine and fails on the runner. Publishing here is `gh release create`'s job, in the
  workflow, where the assets and the notes are chosen.
- **The installer's name is versioned, on `nsis.artifactName`, and that was decided (2026-10-06).** A
  downloaded `oxum-dev-dashboard-10.1.0-win-x64-setup.exe` says which build it installs; the stable
  name it replaced did not. The price is the permanent `releases/latest/download/...-setup.exe` URL,
  so the README and `docs/getting-started.md` link the `releases/latest` page instead, and three
  places have to agree on the pattern: `nsis.artifactName`, the asset path in `release.yml` (built
  from the tag, which the first step already holds equal to `package.json`), and `SETUP_ASSET` in
  `update-check.ts`. The last one is a **regex** that also accepts the old unversioned name: an
  installed build looks for the installer on whatever the latest release is, and a build from before
  this change that misses it falls back to the release page rather than failing.
- **The zip's stable name is a command-line override, and it has to be.** `-c.win.artifactName` on
  the `dist:zip` line, because a **zip** target is a `TargetConfiguration`, which carries no
  `artifactName` of its own; `nsis` is a config block and does, which is the whole asymmetry between
  the two lines above. Putting `${version}` on the zip would break the permanent URL
  `releases/latest/download/oxum-dev-dashboard-win-x64.zip`, which stays in use.
- **The uninstaller is NSIS's own, extended by `resources/installer.nsh`.** electron-builder already
  writes `Uninstall Oxum Dev Dashboard.exe` into the install folder and registers it under Installed
  apps, so there is no separate uninstaller to ship. The include adds a Start menu shortcut to it and
  asks, on a hand-run uninstall only, whether to delete the app data. ⚠️ **An update runs the
  previous uninstaller** with `/S --updated` before installing, so the question and the deletion sit
  behind `${Silent}` and `${isUpdated}`: without that guard, every update would wipe `settings.json`.
  The default answer is No, so a reinstall finds the data it left.

A repository with no workflow at all reads `no-runs` in the Workflows column, and this one now has
one: if the dashboard watches its own repository, that cell moves to a real pipeline state while a
release is building.

## Conventions

- Strict TypeScript, `noUncheckedIndexedAccess`, no `any`.
- Code, comments, documentation and **displayed text all in English**. The interface was in
  French until 4.3.0 and was translated wholesale: a dashboard whose repository, docs and
  commits are English had no reason to answer in another language. No string is translated at
  runtime, there is no i18n layer, and adding one would be a feature nobody has asked for.
- **Commit messages in English**, present tense and imperative (`Add`, `Fix`, `Refactor`), first
  letter capitalised, no trailing period, no emoji. The history was rewritten on 2026-08-12 to apply
  this rule, so do not take an old commit's style as licence to break it.
- Comments explain the *why* of a non-obvious choice.
- Presentation logic lives in `presenters.ts`, pure and tested, separate from the DOM.
