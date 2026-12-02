import type {
  ProjectKind,
  ProjectRow,
  ShellProfile,
  TerminalId,
  TerminalSession,
} from '@shared/contracts.js';
import { showContextMenu, type MenuItem } from './context-menu.js';
import type { TagColor } from '@shared/contracts.js';
import {
  cleanName,
  groupAt,
  groupOf,
  memberKeyOf,
  moveToGroup,
  newGroup,
  nextGroupColor,
  type BoardGroup,
  type GroupRect,
  type MemberKey,
} from '@shared/board-groups.js';
import { TAG_COLORS } from '@shared/project-tags.js';
import { fileInRulesGroup, isRuleSession } from '@shared/rule-sessions.js';
import { describeWaitReason } from '@shared/agent-state.js';
import { clearChildren, createElement, createIcon } from './dom.js';
import { AGENT_ICON, RERUN_ICON } from './icons.js';
import type { JobKind, JobRun } from '@shared/job-run.js';
import { describeElapsed } from '@shared/job-run.js';
import { NOTE_LIMIT } from '@shared/session-note.js';
import { canRerunSession } from '@shared/session-actions.js';
import { buildPill } from './project-table.js';
import { presentServer } from './presenters.js';

/**
 * The sessions as cards on a canvas, instead of as terminals in a grid.
 *
 * The other half of the terminal surface, and a different question. The grid answers "what is this
 * session saying"; the board answers "what have I got running, and which one needs me", which the
 * grid answers badly past four panes and not at all for a session whose pane is not on screen.
 *
 * **No terminal is drawn here, and none is moved.** Board mode hides the grid's host wholesale, so
 * every xterm keeps the element it was opened on, untouched and still collecting output. That is the
 * one invariant this surface has, and a board that embedded live terminals would break it on the
 * first drag.
 */

/** How lively a session is, as far as its output can say. */
export type SessionActivity = 'working' | 'quiet' | 'exited';

/**
 * Silence after which a live session is called quiet.
 *
 * Two and a half seconds, and the number is a compromise rather than a measurement. Claude Code goes
 * quiet for a beat between a tool result and its next sentence, so a shorter window makes a working
 * session flicker; much longer and a session that has been waiting for you still claims to be busy.
 */
export const QUIET_AFTER_MS = 2500;

/**
 * What a session's output says it is doing.
 *
 * **Derived from timing and not from reading the output**, which is the decision worth recording.
 * Matching strings would let this say "waiting for your answer" instead of merely "quiet", and it
 * would be wrong the first time Claude Code reworded a prompt or a program printed something that
 * looked like one. Bytes arriving is a fact about any process whatsoever.
 *
 * What it therefore cannot do is tell a session waiting for an answer from one that has finished and
 * is sitting at its prompt. Both are quiet. That distinction needs a signal from the program itself,
 * which on Claude Code means its hooks: `TerminalSession.waiting`, read off the agent-state folder,
 * and drawn over this word when a hook has said something.
 *
 * A session that has never been heard from reads quiet rather than working: at boot the renderer
 * adopts sessions it has not seen a byte of, and "busy" would be a claim made about nothing.
 */
export function activityOf(
  running: boolean,
  lastOutputAt: number | undefined,
  now: number,
): SessionActivity {
  if (!running) {
    return 'exited';
  }
  if (lastOutputAt === undefined) {
    return 'quiet';
  }
  return now - lastOutputAt < QUIET_AFTER_MS ? 'working' : 'quiet';
}

/** The word on the card, and the class that colours its dot. */
export function describeActivity(activity: SessionActivity): string {
  switch (activity) {
    case 'working':
      return 'working';
    case 'quiet':
      return 'quiet';
    case 'exited':
      return 'exited';
  }
}

export type SessionCardKind = 'terminal' | 'agent' | 'server' | 'build';

/** The visual family of a session card, derived from facts already carried by the session. */
export function sessionCardKind(
  session: Pick<TerminalSession, 'agent' | 'role'>,
  projectKind: ProjectKind | null,
): SessionCardKind {
  if (session.agent !== null) {
    return 'agent';
  }
  if (session.role === 'server') {
    return projectKind === 'watch' ? 'build' : 'server';
  }
  return 'terminal';
}

/**
 * Removes the project subtitle when the title already starts with that exact project name.
 *
 * Action titles are born as `project · action`, so repeating `project` on the next line buys no
 * information. A renamed title keeps the subtitle because the rename may no longer identify the
 * repository at all.
 */
export function projectSubtitle(title: string, projectLabel: string): string | null {
  const foldedTitle = title.trim().toLocaleLowerCase();
  const foldedProject = projectLabel.trim().toLocaleLowerCase();
  if (foldedTitle === foldedProject || foldedTitle.startsWith(`${foldedProject} ·`)) {
    return null;
  }
  return projectLabel;
}

/**
 * What a card is about: a terminal session, or a headless run that has no session.
 *
 * A `TerminalId` for the first, a `JobRun.id` for the second, and both are strings, so the map of
 * dragged positions needs no second home. The two namespaces cannot collide: a job id is minted by
 * `job-run.ts` with a `job:` prefix while a terminal id comes from the manager's own counter.
 */
export type CardId = string;

/** A card's position on the canvas, in canvas units (before pan and zoom). */
export interface CardPoint {
  readonly x: number;
  readonly y: number;
}

export const CARD_WIDTH = 240;
const CARD_GAP = 20;
const CARD_HEIGHT = 112;
const COLUMNS = 3;
export const ZOOM_MIN = 0.4;
export const ZOOM_MAX = 1.6;

/**
 * Where a card with no remembered position goes.
 *
 * A grid by index rather than a free scatter, so a fresh board is readable before anything has been
 * dragged and two new sessions never land on top of each other. Once dragged, a card keeps what it
 * was given; this only answers the first frame.
 */
export function defaultPoint(index: number): CardPoint {
  return {
    x: CARD_GAP + (index % COLUMNS) * (CARD_WIDTH + CARD_GAP),
    y: CARD_GAP + Math.floor(index / COLUMNS) * (CARD_HEIGHT + CARD_GAP),
  };
}

/** A rectangle, in canvas units for cards and in screen pixels for the viewport. */
export interface BoardRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/**
 * The pan and zoom that bring every card on screen.
 *
 * Never above 100%: fitting three cards would otherwise blow them up to the maximum, which reads as
 * a different board rather than the same one found again. When even the minimum zoom cannot hold
 * them, the top left of the cards is kept in view, where the first sessions sit.
 */
export function fitView(
  cards: BoardRect,
  viewport: BoardRect,
): { pan: CardPoint; zoom: number } {
  const zoom = clampZoom(
    Math.min(1, viewport.width / Math.max(cards.width, 1), viewport.height / Math.max(cards.height, 1)),
  );
  const offset = (room: number, size: number): number => Math.max(0, (room - size * zoom) / 2);
  return {
    zoom,
    pan: {
      x: viewport.x + offset(viewport.width, cards.width) - cards.x * zoom,
      y: viewport.y + offset(viewport.height, cards.height) - cards.y * zoom,
    },
  };
}

/**
 * Whether a card is entirely on screen, given where the plane is: card in canvas units, viewport in
 * screen pixels, as `centreCardView` takes them.
 */
export function cardInView(card: BoardRect, viewport: BoardRect, pan: CardPoint, zoom: number): boolean {
  const left = pan.x + card.x * zoom;
  const top = pan.y + card.y * zoom;
  return (
    left >= viewport.x &&
    top >= viewport.y &&
    left + card.width * zoom <= viewport.x + viewport.width &&
    top + card.height * zoom <= viewport.y + viewport.height
  );
}

/** The pan that puts one card at the centre of the part of the board that is actually visible. */
export function centreCardView(card: BoardRect, viewport: BoardRect, zoom: number): CardPoint {
  return {
    x: viewport.x + viewport.width / 2 - (card.x + card.width / 2) * zoom,
    y: viewport.y + viewport.height / 2 - (card.y + card.height / 2) * zoom,
  };
}

/**
 * The pan that keeps the canvas point under `anchor` where it is when the zoom changes.
 *
 * What makes a wheel zoom feel like pointing at something: zooming about the plane's origin instead
 * slides the card under the cursor away from it.
 */
export function zoomAbout(
  anchor: CardPoint,
  pan: CardPoint,
  from: number,
  to: number,
): CardPoint {
  return {
    x: anchor.x - ((anchor.x - pan.x) / from) * to,
    y: anchor.y - ((anchor.y - pan.y) / from) * to,
  };
}

/** Keeps a zoom inside the range the buttons offer, wherever it came from. */
export function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) {
    return 1;
  }
  return Math.min(Math.max(zoom, ZOOM_MIN), ZOOM_MAX);
}

export interface TerminalBoardActions {
  /** Shows this session in the board's terminal sidebar, which is what a click on a card means. */
  onOpen: (terminalId: TerminalId) => void;
  /** Right-click, so a card offers what its tab offers. */
  onMenu: (session: TerminalSession, x: number, y: number) => void;
  /** Restarts a configured Watch/Server without going back through Projects. */
  onRerun: (session: TerminalSession) => void;
  /**
   * Opens a new shell, without leaving the board.
   *
   * The board was a dead end without it: the `+` that starts a session lives in a pane's tab strip,
   * and board mode hides every strip. Same callback the strip uses, so the two cannot drift on what
   * opening a shell means.
   */
  onNewShell: (profileId: string) => void;
  /**
   * Opens the configured coding agent, without leaving the board.
   *
   * The board could start a shell and not an agent, which on a surface whose whole subject is
   * running agents was the wrong way round. Same callback the tab strip is given, so the two cannot
   * grow different ideas of what starting an agent means.
   */
  onNewAgent: () => void;
  /**
   * Shows the tab that owns a headless run, which is what a click on a job card means.
   *
   * Not `onOpen`: there is no session to show in the grid, and the run's own tab is the only place
   * its result will ever land. The board stays on screen, the strip above it changes.
   */
  onOpenJob: (kind: JobKind) => void;
  /**
   * Writes what a session is for, or clears it when the text is empty.
   *
   * The board is the only surface that edits a note, and that is a scope decision rather than an
   * oversight: a note is three lines, a tab strip is twenty-four pixels tall, and the grid already
   * shows the note as a tab tooltip. One editor, in the one place with room for it.
   */
  onNote: (terminalId: TerminalId, text: string) => void;
  onRename: (terminalId: TerminalId, title: string) => void;
  /**
   * The groups after a gesture changed them: a frame created, renamed, recoloured, moved or deleted,
   * a card filed or taken out. Reported once the gesture is over, never per pointer move, since the
   * caller stores them.
   */
  onGroupsChange: (groups: BoardGroup[]) => void;
}

/** What the board needs to know about the world, handed in on every render. */
export interface TerminalBoardState {
  readonly sessions: readonly TerminalSession[];
  /**
   * The headless agent runs going right now, which have no session to be found under.
   *
   * They arrive already shaped by `job-run.ts` rather than as the two service states, so this
   * surface never learns what a sprint or a pull request review is. It draws a run.
   */
  readonly jobs: readonly JobRun[];
  /** Project rows, for the server phase of a session that runs one. */
  readonly rows: readonly ProjectRow[];
  /** When each session was last heard from, by id. Absent means never. */
  readonly lastOutputAt: ReadonlyMap<TerminalId, number>;
  /** The shells that can be started, for the `+` and its picker. */
  readonly profiles: readonly ShellProfile[];
  /** Session currently shown in the terminal sidebar. */
  readonly selectedId: TerminalId | null;
  /** The frames, from the settings. */
  readonly groups: readonly BoardGroup[];
}

/** One colour entry of a frame's menu, by the name the tags use. */
const COLOUR_LABELS: Record<TagColor, string> = {
  blue: 'Blue',
  green: 'Green',
  yellow: 'Yellow',
  orange: 'Orange',
  red: 'Red',
  grey: 'Grey',
};

const SERVER_ICON = 'M2.5 3h11v4h-11zM2.5 9h11v4h-11zM4.5 5h.1M4.5 11h.1M7 5h4.5M7 11h4.5';
const BUILD_ICON = 'M2.5 2.5h4.5v4.5h-4.5zM9 2.5h4.5v4.5h-4.5zM5.75 9h4.5v4.5h-4.5z';

/**
 * The board surface: a pannable, zoomable plane of cards.
 *
 * A class and not a render function, unlike the rest of this folder, for one reason: pan, zoom and
 * the dragged positions are state that must survive a repaint, and a repaint happens on every poll.
 * A function would have to be handed all of it and hand it all back, which is the same object with
 * more steps.
 */
export class TerminalBoard {
  /** Dragged positions, by card. Lost on reload, exactly like the sessions themselves. */
  private readonly points = new Map<CardId, CardPoint>();
  private pan: CardPoint = { x: 0, y: 0 };
  private zoom = 1;
  private state: TerminalBoardState = {
    sessions: [],
    jobs: [],
    rows: [],
    lastOutputAt: new Map(),
    profiles: [],
    selectedId: null,
    groups: [],
  };
  private readonly content: HTMLElement;
  private readonly toolbar: HTMLElement;
  private readonly zoomLabel: HTMLElement;
  /** Set while the plane itself is being dragged, so a click on the background opens no card. */
  private panning = false;
  /**
   * The card whose title or note is being written, or `null`.
   *
   * It is also what holds the repaint off. A note editor destroyed under the caret by the one-second
   * tick is the failure this app has already paid for three times, on the tab rename, the table's
   * inline rename and the commit draft, and a `<textarea>` loses more than a field does: everything
   * typed since the last poll.
   */
  private editing: TerminalId | null = null;
  /** The group whose name is being typed, which holds repaints off exactly like `editing`. */
  private editingGroup: string | null = null;
  /** The last plain click on a frame's title, to recognise a double click the way a card does. */
  private lastGroupClick: { id: string; at: number } | null = null;
  /**
   * The last plain click on a card title, which is how a double click is recognised.
   *
   * Held on the board and not left to the native `dblclick`: the first click opens the sidebar,
   * which repaints the board, so the second click lands on a card element the first never saw.
   */
  private lastTitleClick: { id: CardId; at: number } | null = null;

  /** The separator drawn before the surface controls, built once and relocated with them. */
  private readonly controlsRule: HTMLElement;
  /** The chevron beside `+`. Hidden when there is only one shell to choose from. */
  private pickShell: HTMLElement | null = null;
  /**
   * Set while a card is being carried, and it is what stops the board repainting under the pointer.
   *
   * A repaint rebuilds every card, so the element being dragged is destroyed and the pointer capture
   * dies with it: the card stops following the mouse with the button still down, seconds into the
   * gesture and for no reason the user can see. The poll repaints, and so does the once-a-second
   * tick that ages `working` into `quiet`, which is why this bites here and not on a surface that
   * only redraws when something is clicked. Same invariant as the tab strip's: nothing re-renders
   * during a drag.
   */
  private carrying = false;
  /**
   * What the last paint drew, as a string.
   *
   * The tick asks for a repaint every second and almost always has nothing new to say. Rebuilding
   * the cards anyway throws away any text selection on them and makes a hovered card flicker once a
   * second, for no change at all.
   */
  private painted = '';
  /** The first state adopts an existing board; only later additions count as newly opened cards. */
  private hasRenderedState = false;

  constructor(
    private readonly host: HTMLElement,
    private readonly actions: TerminalBoardActions,
  ) {
    this.host.classList.add('board-canvas');
    const toolbar = createElement('div', { className: 'board-canvas__toolbar' });
    this.toolbar = toolbar;
    this.controlsRule = this.rule();
    this.zoomLabel = createElement('span', { className: 'board-canvas__zoom', text: '100%' });

    /*
     * Creating comes first, then the view controls, separated by a rule.
     *
     * The same pair as the tab strip, and deliberately: an agent in one click, a terminal through a
     * menu that names what it opens. A surface whose subject is running agents could start a shell
     * and not an agent until this was added, which was the wrong way round.
     *
     * Reading the profile list at click time rather than at construction is what makes a profile
     * added in the settings appear here without the board being rebuilt.
     */
    toolbar.append(
      this.toolbarButton('Start the configured coding agent (Ctrl+N)', AGENT_ICON, () => {
        this.actions.onNewAgent();
      }),
    );

    const pick = this.toolbarButton(
      'New terminal (Ctrl+Shift+N opens the default profile)',
      'M2.5 3.5h11v9h-11zM5 6.6l1.7 1.4L5 9.4M8.6 9.8h3.2',
      (event) => {
        const box = (event.currentTarget as HTMLElement).getBoundingClientRect();
        showContextMenu(
          box.left,
          box.bottom + 4,
          this.state.profiles.map((profile) => ({
            label: profile.label,
            hint: profile.file,
            run: () => this.actions.onNewShell(profile.id),
          })),
        );
      },
    );
    /*
     * Two glyphs in one button, so it cannot keep the plain `.icon-button` shape.
     *
     * That class is a 26px grid cell with one column: a second child lands on a second ROW, which is
     * how this came out as a terminal with a chevron underneath it. The modifier makes it a row and
     * lets it be as wide as it needs.
     */
    pick.classList.add('board-canvas__pick');
    pick.append(createIcon('M3.5 6l4.5 4.5L12.5 6', { paint: 'stroke' }));
    this.pickShell = pick;
    toolbar.append(pick);
    /*
     * The visible door to groups. Right-clicking a card and dragging it onto a frame are the quick
     * gestures, and neither tells anyone that frames exist.
     */
    toolbar.append(
      this.toolbarButton('New group of cards (Ctrl+Shift+G)', 'M2.5 4.5h4l1.5 1.5h5.5v7h-11zM8 8.5v3M6.5 10h3', () => {
        this.createGroup(null);
      }),
    );
    toolbar.append(this.rule());

    toolbar.append(
      this.toolbarButton('Zoom out', 'M3 8h10', () => this.setZoom(this.zoom - 0.1)),
      this.zoomLabel,
      this.toolbarButton('Zoom in', 'M8 3v10M3 8h10', () => this.setZoom(this.zoom + 0.1)),
      this.toolbarButton(
        'Bring every card into view',
        'M2.5 5.5v-3h3M10.5 2.5h3v3M13.5 10.5v3h-3M5.5 13.5h-3v-3M6 6h4v4H6z',
        () => this.fitCards(),
      ),
    );
    this.host.append(toolbar);

    this.content = createElement('div', { className: 'board-canvas__content' });
    this.host.append(this.content);

    this.attachPan();
  }

  /**
   * Takes in the surface-wide controls while the board is the surface on screen.
   *
   * The same element the tab strip holds the rest of the time, moved and never copied. It has to
   * follow: the toggle that leaves the board lives in it, and the strips are hidden here, so a board
   * without it is a room with no door. That is exactly what shipped when those controls moved from a
   * bar of their own into the first pane's strip.
   */
  adoptControls(element: HTMLElement): void {
    // The same rule element every time, never a fresh one: `append` MOVES a node that is already in
    // the document, so reusing it survives any number of toggles, while building one per call would
    // stack a separator on the toolbar each time the board is opened.
    this.toolbar.append(this.controlsRule, element);
  }

  /** Repaints from the state it is handed. Cheap enough to call on every poll. */
  render(state: TerminalBoardState): void {
    const previousIds = new Set([
      ...this.state.sessions.map((session) => session.id),
      ...this.state.jobs.map((job) => job.id),
    ]);
    const nextIds = [
      ...state.sessions.map((session) => session.id),
      ...state.jobs.map((job) => job.id),
    ];
    // A rule's card is not revealed: it fires while somebody is working, and the canvas stays put.
    const rules = new Set(state.sessions.filter(isRuleSession).map((session) => session.id));
    const added = this.hasRenderedState
      ? nextIds.filter((id) => !previousIds.has(id) && !rules.has(id)).at(-1)
      : undefined;
    const selected =
      this.hasRenderedState && state.selectedId !== null && state.selectedId !== this.state.selectedId
        ? state.selectedId
        : null;
    this.state = state;
    this.paint();
    this.hasRenderedState = true;

    // Selecting a freshly opened session adds the sidebar before this render. Measuring now means
    // the viewport is the canvas that remains beside it, not the full window it had one frame ago.
    const reveal = selected ?? added;
    if (reveal !== undefined && reveal !== null) {
      this.revealCard(reveal);
    }
  }

  /**
   * Repaints from the state it already has, which is how a card goes quiet as time passes.
   *
   * It is also what makes a job card's clock tick, the only thing on this board that changes with
   * time rather than with an event.
   */
  refresh(): void {
    this.paint();
  }

  /**
   * What the cards would show right now, as a string.
   *
   * Everything a card draws and nothing else, so a repaint is skipped exactly when it would produce
   * the same pixels. The activity is in it, which is the point: that is the one field that changes
   * with the clock rather than with an event.
   */
  private signature(now: number): string {
    return this.state.sessions
      .map((session) => {
        const activity = activityOf(session.running, this.state.lastOutputAt.get(session.id), now);
        const project = this.state.rows.find((row) => row.project.id === session.projectId);
        const phase = session.role === 'server' ? (project?.server.phase ?? '') : '';
        const point = this.points.get(session.id);
        return [
          session.id,
          session.title,
          activity,
          project?.project.label ?? '',
          phase,
          // The panel groups on these two, so a session that failed while the card looked the same
          // still has to repaint.
          String(session.exitCode),
          String(session.stoppedOnPurpose),
          String(session.agent !== null),
          // The hook's word on the card, without its age, so the board does not rebuild every minute.
          session.running ? (session.waiting?.reason ?? '') : '',
          // The text alone. It carried the age as rendered while the card drew one, which was what
          // made a card repaint on the minute; with the age gone a note only changes when it is
          // written, and a signature that made the board rebuild every minute for nothing would be
          // the tick's flicker back again.
          session.note?.text ?? '',
          String(this.state.selectedId === session.id),
          point === undefined ? '' : `${point.x},${point.y}`,
        ].join('\u0001');
      })
      .join('\u0002');
  }

  /**
   * What the job cards would show right now, as a string.
   *
   * The elapsed clock is in it as SECONDS and not as a timestamp, which is the whole reason this is
   * written out rather than folded into the one above: a job card is the one thing on this board
   * that has to repaint on the tick with nothing having happened, and a signature carrying
   * `Date.now()` would defeat the guard entirely by never matching itself.
   */
  private jobSignature(now: number): string {
    const at = new Date(now);
    return this.state.jobs
      .map((job) => {
        const point = this.points.get(job.id);
        return [
          job.id,
          job.subject,
          job.detail,
          job.progress ?? '',
          String(job.steps),
          describeElapsed(job.startedAt, at),
          point === undefined ? '' : `${point.x},${point.y}`,
        ].join('\u0001');
      })
      .join('\u0002');
  }

  private paint(force = false): void {
    // Never under a pointer that is carrying a card, and never under an open editor: the first
    // drops the pointer capture mid-gesture, the second throws away what is being typed.
    if (this.carrying || this.editing !== null || this.editingGroup !== null) {
      return;
    }
    const now = Date.now();
    const next = `${this.signature(now)}\u0003${this.jobSignature(now)}\u0003${JSON.stringify(this.state.groups)}`;
    if (!force && next === this.painted) {
      return;
    }
    this.painted = next;

    clearChildren(this.content);
    this.applyTransform();
    // Never hidden any more: it is the only way to open a terminal from here, so a machine with a
    // single shell profile would otherwise have none. Same correction the tab strip needed.

    if (this.state.sessions.length === 0 && this.state.jobs.length === 0) {
      this.content.append(
        createElement('p', {
          className: 'board-canvas__empty',
          text: 'Nothing running. Open a terminal and it appears here.',
        }),
      );
      return;
    }

    /*
     * Frames first, so a free card dragged over one is drawn above it, then the cards that are in no
     * group. A card filed in a group is drawn INSIDE its frame and laid out by it: free positions
     * inside a frame would let cards overlap its edge and the frame would have to chase them.
     */
    const filed = new Set<TerminalId>();
    for (const group of this.state.groups) {
      const members = group.members
        .map((key) => this.state.sessions.find((session) => memberKeyOf(session) === key))
        .filter((session): session is TerminalSession => session !== undefined);
      for (const member of members) {
        filed.add(member.id);
      }
      this.content.append(this.buildGroup(group, members, now));
    }

    const free = this.state.sessions.filter((session) => !filed.has(session.id));
    free.forEach((session, index) => {
      const point = this.points.get(session.id) ?? defaultPoint(index);
      this.content.append(this.buildCard(session, point, now));
    });

    // After the sessions in the default layout, so a run starting while four terminals are open
    // lands in the next free slot rather than on top of one of them.
    this.state.jobs.forEach((job, index) => {
      const point = this.points.get(job.id) ?? defaultPoint(free.length + index);
      this.content.append(this.buildJobCard(job, point, now));
    });
  }

  /* ---------------------------------------------------------------- groups */

  /**
   * One frame: a header holding its name, and its cards laid out two by two.
   *
   * Coloured through the tag classes, so a frame and a project tag of the same colour are the same
   * colour by construction. On the border and the header only: the cards inside keep their own
   * status colours, and a filled frame would wash them out.
   */
  private buildGroup(group: BoardGroup, members: readonly TerminalSession[], now: number): HTMLElement {
    const frame = createElement('section', { className: `board-group tag--${group.color}` });
    frame.dataset['group'] = group.id;
    frame.style.left = `${group.x}px`;
    frame.style.top = `${group.y}px`;
    frame.setAttribute('aria-label', `Group ${group.name}`);

    const head = createElement('div', {
      className: 'board-group__head',
      title: `${group.name}\n(drag to move the group, double-click to rename, right click for its colour)`,
    });
    head.append(createElement('span', { className: 'board-group__dot' }));
    head.append(createElement('span', { className: 'board-group__title', text: group.name }));
    head.append(createElement('span', { className: 'board-group__count', text: String(members.length) }));
    frame.append(head);

    const cards = createElement('div', { className: 'board-group__cards' });
    if (members.length === 0) {
      cards.append(
        createElement('p', {
          className: 'board-group__empty',
          text: 'Drop cards here, or right click a card and move it to this group.',
        }),
      );
    }
    for (const session of members) {
      cards.append(this.buildCard(session, null, now));
    }
    frame.append(cards);

    head.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.openGroupMenu(group, event.clientX, event.clientY);
    });
    this.attachGroupDrag(head, frame, group);
    return frame;
  }

  /** Moving a frame by its header, renaming it on a double click. Same guards as a card's drag. */
  private attachGroupDrag(head: HTMLElement, frame: HTMLElement, group: BoardGroup): void {
    const THRESHOLD = 4;
    const DOUBLE_CLICK_MS = 400;
    let origin: CardPoint | null = null;
    let moved = false;

    head.addEventListener('pointerdown', (event) => {
      // The primary button only, for the reason a card checks it: a right click captured here would
      // read its `pointerup` as a click.
      if (event.button !== 0 || (event.target as HTMLElement).closest('input') !== null) {
        return;
      }
      origin = { x: event.clientX, y: event.clientY };
      moved = false;
      head.setPointerCapture(event.pointerId);
      event.stopPropagation();
    });

    head.addEventListener('pointermove', (event) => {
      if (origin === null) {
        return;
      }
      const dx = event.clientX - origin.x;
      const dy = event.clientY - origin.y;
      if (!moved && Math.abs(dx) < THRESHOLD && Math.abs(dy) < THRESHOLD) {
        return;
      }
      if (!moved) {
        moved = true;
        this.carrying = true;
        frame.classList.add('board-group--dragging');
      }
      frame.style.left = `${group.x + dx / this.zoom}px`;
      frame.style.top = `${group.y + dy / this.zoom}px`;
    });

    const end = (event: PointerEvent): void => {
      if (origin === null) {
        return;
      }
      const dx = event.clientX - origin.x;
      const dy = event.clientY - origin.y;
      origin = null;
      this.carrying = false;
      frame.classList.remove('board-group--dragging');
      if (head.hasPointerCapture(event.pointerId)) {
        head.releasePointerCapture(event.pointerId);
      }
      if (moved) {
        this.updateGroups(
          this.state.groups.map((entry) =>
            entry.id === group.id
              ? { ...entry, x: Math.round(group.x + dx / this.zoom), y: Math.round(group.y + dy / this.zoom) }
              : entry,
          ),
        );
        return;
      }
      const last = this.lastGroupClick;
      if (last !== null && last.id === group.id && event.timeStamp - last.at < DOUBLE_CLICK_MS) {
        this.lastGroupClick = null;
        this.renameGroup(group.id);
        return;
      }
      this.lastGroupClick = { id: group.id, at: event.timeStamp };
    };
    head.addEventListener('pointerup', end);
    head.addEventListener('pointercancel', end);
  }

  /** Rename, colour and delete: everything a frame offers, on its header's right click. */
  private openGroupMenu(group: BoardGroup, x: number, y: number): void {
    showContextMenu(x, y, [
      { label: 'Rename', run: () => this.renameGroup(group.id) },
      {
        label: 'Colour',
        hint: `${COLOUR_LABELS[group.color]} now`,
        // A second menu at the same spot, the app's standing answer to a submenu. The current colour
        // is left out rather than shown disabled, which would read as a colour that is unavailable.
        run: () =>
          showContextMenu(
            x,
            y,
            TAG_COLORS.filter((color) => color !== group.color).map((color) => ({
              label: COLOUR_LABELS[color],
              run: () =>
                this.updateGroups(
                  this.state.groups.map((entry) => (entry.id === group.id ? { ...entry, color } : entry)),
                ),
            })),
          ),
      },
      {
        label: 'Delete the group',
        hint: 'Its cards stay on the board and every session keeps running',
        run: () => this.updateGroups(this.state.groups.filter((entry) => entry.id !== group.id)),
      },
    ]);
  }

  /**
   * The entries a card's menu offers about groups, for the shared session menu to append.
   *
   * Built here because the board is what knows the frames; the menu belongs to the pane, and the
   * app keeps one menu for a card and its tab.
   */
  groupMenuItems(session: TerminalSession, x: number, y: number): MenuItem[] {
    const key = memberKeyOf(session);
    const current = groupOf(this.state.groups, key);
    const items: MenuItem[] = [
      {
        label: 'Move to a group',
        hint: current === undefined ? 'Groups this card with others in a frame' : `In ${current.name} now`,
        run: () =>
          showContextMenu(x, y, [
            ...this.state.groups
              .filter((group) => group.id !== current?.id)
              .map((group) => ({
                label: group.name,
                run: () => this.updateGroups(moveToGroup(this.state.groups, key, group.id)),
              })),
            {
              label: 'New group',
              shortcut: 'Ctrl+Shift+G',
              hint: 'Ctrl+Shift+G puts the card open in the sidebar in a new group',
              run: () => this.createGroup(key),
            },
          ]),
      },
    ];
    if (current !== undefined) {
      items.push({
        label: 'Remove from the group',
        hint: `Takes it out of ${current.name}; the session keeps running`,
        run: () => {
          this.placeFreed(session.id);
          this.updateGroups(moveToGroup(this.state.groups, key, null));
        },
      });
    }
    return items;
  }

  /**
   * Files the cards rules just opened in the Rules frame, creating it to the right of everything when
   * it is missing. Unlike `createGroup`, the canvas is not moved to show it.
   */
  fileRuleCards(ids: readonly TerminalId[]): void {
    const keys = ids
      .map((id) => this.state.sessions.find((session) => session.id === id))
      .filter((session): session is TerminalSession => session !== undefined)
      .map(memberKeyOf);
    const bounds = this.contentBounds();
    const at = bounds === null ? { x: 20, y: 20 } : { x: bounds.x + bounds.width + 40, y: bounds.y };
    const groups = fileInRulesGroup(this.state.groups, keys, at, nextGroupColor(this.state.groups, TAG_COLORS));
    if (groups !== this.state.groups) {
      this.updateGroups([...groups]);
    }
  }

  /** `Ctrl+Shift+G`: a new group holding the card open in the sidebar, or an empty one without it. */
  createGroupWith(previewed: TerminalId | null): void {
    const session =
      previewed === null ? undefined : this.state.sessions.find((entry) => entry.id === previewed);
    this.createGroup(session === undefined ? null : memberKeyOf(session));
  }

  /**
   * Adds a frame to the right of everything on the canvas, holding one card when given one, and
   * brings it into view. To the right rather than where the reader is looking, so a new frame never
   * lands over cards it does not hold, which would read as cards it does.
   */
  private createGroup(first: MemberKey | null): void {
    const bounds = this.contentBounds();
    const at = bounds === null ? { x: 20, y: 20 } : { x: bounds.x + bounds.width + 40, y: bounds.y };
    const group = newGroup(this.state.groups, at, nextGroupColor(this.state.groups, TAG_COLORS));
    const groups = [...this.state.groups, group];
    this.updateGroups(first === null ? groups : moveToGroup(groups, first, group.id));
    this.revealElement(this.content.querySelector<HTMLElement>(`[data-group="${group.id}"]`));
  }

  /** Applies groups at once and reports them, so the frame is drawn before the setting comes back. */
  private updateGroups(groups: BoardGroup[]): void {
    this.state = { ...this.state, groups };
    this.paint(true);
    this.actions.onGroupsChange(groups);
  }

  /**
   * Gives a card leaving a frame through the menu a free spot just right of that frame, level with
   * where it was, instead of a grid slot nobody chose. Outside the frame on purpose: a free card
   * drawn over a frame reads as one of its cards.
   */
  private placeFreed(id: TerminalId): void {
    const card = this.content.querySelector<HTMLElement>(`[data-card="${id}"]`);
    const frame = card?.closest<HTMLElement>('.board-group') ?? null;
    if (card === null || frame === null) {
      return;
    }
    const cardRect = this.canvasRect(card);
    const frameRect = this.canvasRect(frame);
    this.points.set(id, { x: frameRect.x + frameRect.width + 20, y: cardRect.y });
  }

  private renameGroup(id: string): void {
    const frame = this.content.querySelector<HTMLElement>(`[data-group="${id}"]`);
    const title = frame?.querySelector('.board-group__title');
    const group = this.state.groups.find((entry) => entry.id === id);
    if (frame === null || frame === undefined || title === null || title === undefined || group === undefined) {
      return;
    }
    this.editingGroup = id;
    const field = document.createElement('input');
    field.className = 'board-group__rename';
    field.value = group.name;
    field.setAttribute('aria-label', 'Rename this group');
    field.addEventListener('pointerdown', (event) => event.stopPropagation());
    let done = false;
    const finish = (commit: boolean): void => {
      if (done) {
        return;
      }
      done = true;
      this.editingGroup = null;
      const name = cleanName(field.value);
      if (commit && name !== group.name) {
        this.updateGroups(this.state.groups.map((entry) => (entry.id === id ? { ...entry, name } : entry)));
        return;
      }
      this.paint(true);
    };
    field.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        finish(false);
      } else if (event.key === 'Enter') {
        event.preventDefault();
        finish(true);
      }
    });
    field.addEventListener('blur', () => finish(true));
    title.replaceWith(field);
    void Promise.resolve().then(() => {
      field.focus();
      field.select();
    });
  }

  /** The frames on screen, in canvas units, for dropping a card on one. */
  private frameRects(): { id: string; rect: GroupRect }[] {
    return [...this.content.querySelectorAll<HTMLElement>('.board-group')].map((frame) => ({
      id: frame.dataset['group'] ?? '',
      rect: { x: frame.offsetLeft, y: frame.offsetTop, width: frame.offsetWidth, height: frame.offsetHeight },
    }));
  }

  /**
   * An element's box in canvas units, wherever it is nested.
   *
   * From the screen rather than from `offsetLeft`, which is relative to the nearest positioned
   * ancestor: a card inside a frame would read its offset in the frame. The content box's own top
   * left is the canvas origin under any pan and zoom, which is what makes the subtraction exact.
   */
  private canvasRect(element: HTMLElement): BoardRect {
    const origin = this.content.getBoundingClientRect();
    const box = element.getBoundingClientRect();
    return {
      x: (box.left - origin.left) / this.zoom,
      y: (box.top - origin.top) / this.zoom,
      width: box.width / this.zoom,
      height: box.height / this.zoom,
    };
  }

  /** The box around every card and frame, in canvas units, or null on an empty board. */
  private contentBounds(): BoardRect | null {
    const items = [...this.content.querySelectorAll<HTMLElement>('.board-card, .board-group')];
    if (items.length === 0) {
      return null;
    }
    let left = Infinity;
    let top = Infinity;
    let right = -Infinity;
    let bottom = -Infinity;
    for (const item of items) {
      const rect = this.canvasRect(item);
      left = Math.min(left, rect.x);
      top = Math.min(top, rect.y);
      right = Math.max(right, rect.x + rect.width);
      bottom = Math.max(bottom, rect.y + rect.height);
    }
    return { x: left, y: top, width: right - left, height: bottom - top };
  }

  /**
   * One headless run, as a card.
   *
   * Deliberately NOT a session card with fields left out, and every difference is the same fact
   * restated: this is a process with no pty behind it.
   *
   * - **It cannot unfold.** There is no scrollback to tail, so the detail line the run reports IS
   *   the preview, and it is already on the folded card. A card that opened to show nothing would
   *   be worse than one that does not open.
   * - **It has no context menu.** Everything a session's menu offers acts on a tab, and there is no
   *   tab. Clicking it brings up the tab that owns the run instead.
   * - **It is always `working`, and it LEAVES when the run ends.** `activityOf` reads the time since
   *   the last byte of output and there are no bytes here; what there is is a run that exists while
   *   it runs. So there is no `exited` job card and no dismissal gesture: the result lands in the
   *   run's own tab, which is where a reader goes for it, and a finished card would need a way to
   *   clear it that nothing else on this board has.
   */
  private buildJobCard(job: JobRun, point: CardPoint, now: number): HTMLElement {
    const card = createElement('div', {
      className: 'board-card board-card--working board-card--agent board-card--job',
    });
    card.dataset['boardId'] = job.id;
    card.style.left = `${point.x}px`;
    card.style.top = `${point.y}px`;
    card.title = `${job.title}: ${job.subject}\n(drag to move it, click to show the tab that owns it)`;

    const avatar = createElement('span', { className: 'board-card__avatar' });
    avatar.setAttribute('role', 'img');
    avatar.setAttribute('aria-label', `${job.title}, a headless agent run`);
    avatar.append(createIcon(AGENT_ICON, { paint: 'stroke' }));
    card.append(avatar);

    const body = createElement('div', { className: 'board-card__body' });
    const head = createElement('div', { className: 'board-card__head' });
    head.append(createElement('span', { className: 'board-card__dot' }));
    head.append(createElement('span', { className: 'board-card__title', text: job.title }));
    body.append(head);

    body.append(createElement('span', { className: 'board-card__activity', text: job.subject }));

    /*
     * The line the run is on, and it is why this card exists at all.
     *
     * Clamped to two lines by the stylesheet rather than cut here: a detail reads
     * `web-app#588: reading list.component.ts`, and truncating it at the width of a card would take
     * the file name, which is the half that changes and therefore the half that proves it is alive.
     */
    if (job.detail.length > 0) {
      body.append(createElement('span', { className: 'board-card__detail', text: job.detail }));
    }

    const counts = [
      job.progress,
      job.steps > 0 ? `${job.steps} steps` : null,
      describeElapsed(job.startedAt, new Date(now)),
    ].filter((part): part is string => part !== null);
    body.append(
      createElement('span', { className: 'board-card__counts', text: counts.join(' · ') }),
    );
    card.append(body);

    this.attachCardDrag(card, job.id, point, () => {
      this.actions.onOpenJob(job.kind);
    });
    return card;
  }

  /**
   * One session, as a card.
   *
   * It says who it is and what it is doing, and it carries no buttons at all: clicking it shows the
   * session in the grid, right-clicking opens the tab's own menu.
   *
   * It does not unfold, and it did for one version. The unfolded card tailed the last fifteen lines
   * of the pty through `readTerminalBuffer`, which is text a terminal emulator was going to render:
   * a coding agent redraws a framed box in place with carriage returns and cursor moves, so what a
   * `<pre>` showed was every frame of that redraw stacked on top of each other. Honouring those is
   * implementing a terminal, which is what the grid one click away already is.
   */
  private buildCard(session: TerminalSession, point: CardPoint | null, now: number): HTMLElement {
    const activity = activityOf(session.running, this.state.lastOutputAt.get(session.id), now);
    // The program's own word outranks the timing guess: typing a reply makes output too.
    const waiting = session.running ? session.waiting : null;
    const project = this.state.rows.find((row) => row.project.id === session.projectId);
    const kind = sessionCardKind(session, project?.project.kind ?? null);
    const selected = this.state.selectedId === session.id;
    const card = createElement('div', {
      className: [
        'board-card',
        `board-card--${activity}`,
        waiting === null ? '' : `board-card--${waiting.reason === 'permission' ? 'permission' : 'waiting'}`,
        `board-card--${kind}`,
        selected ? 'board-card--selected' : '',
        // In a frame, which lays it out: no position of its own.
        point === null ? 'board-card--grouped' : '',
      ]
        .filter(Boolean)
        .join(' '),
    });
    card.dataset['card'] = session.id;
    card.dataset['boardId'] = session.id;
    card.setAttribute('aria-current', selected ? 'true' : 'false');
    if (point !== null) {
      card.style.left = `${point.x}px`;
      card.style.top = `${point.y}px`;
    }
    card.title = `${session.title}\n${session.cwd}\n(drag to move it, click to preview it, right click to act)`;

    /*
     * A coding agent wears its badge, a shell does not.
     *
     * The one distinction on this board that changes how you read everything else on the card: a
     * shell going quiet means nothing, an agent going quiet means it is waiting or it is finished.
     * Drawn large and to the left rather than as another small mark in the header, because the header
     * already carries a status dot and a name and a third thing there is a row nobody parses.
     */
    const body = createElement('div', { className: 'board-card__body' });
    if (kind !== 'terminal') {
      const icon = kind === 'agent' ? AGENT_ICON : kind === 'server' ? SERVER_ICON : BUILD_ICON;
      const label =
        kind === 'agent'
          ? `${session.agent?.label ?? 'Agent'} session`
          : kind === 'server'
            ? 'Server session'
            : 'Build watcher session';
      const avatar = createElement('span', { className: 'board-card__avatar' });
      avatar.setAttribute('role', 'img');
      avatar.setAttribute('aria-label', label);
      avatar.append(createIcon(icon, { paint: 'stroke' }));
      card.append(avatar);
    }

    const head = createElement('div', { className: 'board-card__head' });
    head.append(createElement('span', { className: 'board-card__dot' }));
    head.append(createElement('span', { className: 'board-card__title', text: session.title }));
    if (canRerunSession(session)) {
      const rerun = createElement('button', {
        className: 'board-card__rerun',
        title: 'Run this action again',
      });
      rerun.type = 'button';
      rerun.setAttribute('aria-label', `Rerun ${session.title}`);
      rerun.append(createIcon(RERUN_ICON, { paint: 'stroke' }));
      rerun.addEventListener('click', (event) => {
        event.stopPropagation();
        this.actions.onRerun(session);
      });
      head.append(rerun);
    }
    body.append(head);

    // A server or build has a more precise phase below. "working" immediately above "building"
    // was two lines saying the same thing, while a terminal and an agent still need the activity.
    if (kind === 'terminal' || kind === 'agent' || project === undefined) {
      body.append(
        createElement('span', {
          className: 'board-card__activity',
          text: waiting === null ? describeActivity(activity) : describeWaitReason(waiting.reason),
        }),
      );
    }

    if (project !== undefined) {
      const subtitle = projectSubtitle(session.title, project.project.label);
      if (subtitle !== null) {
        body.append(createElement('span', { className: 'board-card__project', text: subtitle }));
      }
    }

    /*
     * The server phase, and it is the one real status this app already holds.
     *
     * Only for a session whose action is a server: a `task` or a shell shares its project's row but
     * has nothing to do with whatever `ng serve` is up to, and painting that row's phase on it would
     * be a card claiming something about a process it does not own.
     */
    if (session.role === 'server' && project !== undefined) {
      const phase = createElement('span', { className: 'board-card__phase' });
      phase.append(buildPill(presentServer(project.server)));
      body.append(phase);
    }

    /*
     * The note, and its age, which is the only pairing on this card that is not decoration.
     *
     * Everything else here is a fact the app observed a second ago. This is a sentence a human typed
     * once and did not come back to, so it is the one thing that can be confidently wrong, and the
     * age is what lets the reader discount it. Drawn last, under the derived fields, so a card is
     * still read the same way whether it carries one or not.
     */
    if (session.note !== null) {
      const note = createElement('div', { className: 'board-card__note' });
      note.append(
        createElement('p', { className: 'board-card__note-text', text: session.note.text }),
      );
      body.append(note);
    }
    card.append(body);

    card.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.actions.onMenu(session, event.clientX, event.clientY);
    });
    this.attachCardDrag(
      card,
      session.id,
      point,
      () => {
        this.actions.onOpen(session.id);
      },
      () => {
        this.rename(session.id);
      },
      memberKeyOf(session),
    );
    return card;
  }

  /**
   * Dragging one card.
   *
   * Pointer events and not HTML5 drag and drop, unlike the tab strip and the Jira board: those two
   * move a thing **into** another thing, which is what a drop target is for, while this one is free
   * positioning and needs a delta on every frame. Pointer capture is what makes a fast drag survive
   * leaving the card.
   *
   * The threshold is why a card is still clickable: below it the gesture stays a click, so a card
   * nudged by two pixels opens instead of drifting.
   *
   * `onClick` is handed in rather than decided here, because a click means two different things on
   * this board: unfold a session, or show the tab that owns a headless run. Branching inside on
   * which kind of card it is would put the two cards' behaviour in a third place.
   *
   * `onTitleDoubleClick` is the same idea: only a session card has a title that can be renamed.
   * The first click of the pair still opens the card, so a double click shows the terminal and
   * puts the caret in its title.
   */
  private attachCardDrag(
    card: HTMLElement,
    id: CardId,
    from: CardPoint | null,
    onClick: () => void,
    onTitleDoubleClick?: () => void,
    /** What a session card is filed under; a job card has none and cannot join a frame. */
    memberKey?: MemberKey,
  ): void {
    const THRESHOLD = 4;
    const DOUBLE_CLICK_MS = 400;
    let origin: CardPoint | null = null;
    let moved = false;
    let onTitle = false;

    card.addEventListener('pointerdown', (event) => {
      /*
       * Insurance, and deliberately kept though a card carries no button today.
       *
       * Capturing the pointer here retargets the `pointerup`, so a button added to a card without
       * this would fire its `click` on the card instead of on itself and look inert. That exact
       * failure was paid for three times on this surface already, twice on the plane behind and once
       * on the panel beside it, so the guard stays where the next button will land.
       */
      if ((event.target as HTMLElement).closest('button') !== null) {
        return;
      }
      /*
       * The primary button only, and this shipped broken.
       *
       * `pointerdown` fires for the right button too, so a right click captured the pointer, opened
       * the context menu on `contextmenu`, and then took the `pointerup` here: `moved` was false, so
       * the gesture was read as a plain click and the card was opened in the grid. The menu appeared
       * and the surface changed underneath it in the same gesture, which reads as a right click that
       * does nothing at all.
       *
       * The fourth pointer-capture failure on this surface, and the first one caused by the BUTTON
       * rather than by the target. A guard on the target could never have caught it.
       */
      if (event.button !== 0) {
        return;
      }
      origin = { x: event.clientX, y: event.clientY };
      moved = false;
      // Read here because the capture below retargets `pointerup` to the card itself.
      onTitle = (event.target as HTMLElement).closest('.board-card__title') !== null;
      card.setPointerCapture(event.pointerId);
      // Stops the canvas underneath from panning at the same time.
      event.stopPropagation();
    });

    card.addEventListener('pointermove', (event) => {
      if (origin === null) {
        return;
      }
      const dx = event.clientX - origin.x;
      const dy = event.clientY - origin.y;
      if (!moved && Math.abs(dx) < THRESHOLD && Math.abs(dy) < THRESHOLD) {
        return;
      }
      if (!moved) {
        moved = true;
        // Held from the first real movement rather than from the press, so a click never freezes the
        // board for the time it takes to release the button.
        this.carrying = true;
        card.classList.add('board-card--dragging');
      }
      // Divided by the zoom: a card has to follow the pointer on screen, and the canvas it lives on
      // is scaled, so screen pixels and canvas units are not the same length.
      if (from === null) {
        // In a frame: it follows the pointer by a transform and stays a child of its frame. Moving
        // the node out would end the pointer capture, which dies with a node leaving the document.
        card.style.transform = `translate(${dx / this.zoom}px, ${dy / this.zoom}px)`;
        return;
      }
      this.points.set(id, { x: from.x + dx / this.zoom, y: from.y + dy / this.zoom });
      card.style.left = `${from.x + dx / this.zoom}px`;
      card.style.top = `${from.y + dy / this.zoom}px`;
    });

    const end = (event: PointerEvent): void => {
      if (origin === null) {
        return;
      }
      origin = null;
      this.carrying = false;
      card.classList.remove('board-card--dragging');
      if (card.hasPointerCapture(event.pointerId)) {
        card.releasePointerCapture(event.pointerId);
      }
      if (!moved) {
        const now = event.timeStamp;
        const last = this.lastTitleClick;
        if (
          onTitleDoubleClick !== undefined &&
          onTitle &&
          last !== null &&
          last.id === id &&
          now - last.at < DOUBLE_CLICK_MS
        ) {
          this.lastTitleClick = null;
          onTitleDoubleClick();
          return;
        }
        this.lastTitleClick = onTitle ? { id, at: now } : null;
        onClick();
        return;
      }
      if (memberKey !== undefined && this.dropCard(card, id, memberKey, event)) {
        return;
      }
      // Forced: the card was moved by writing to its style, so the signature of what is on screen
      // and the signature of what should be on screen have drifted. Also catches every change the
      // poll wanted to draw while the pointer was down.
      this.paint(true);
    };
    card.addEventListener('pointerup', end);
    card.addEventListener('pointercancel', end);
  }

  /**
   * Files a dropped card by where the POINTER is: in the frame under it, or in none.
   *
   * The pointer and not the card's box, because the pointer is what the reader aimed: a card is wide
   * and half of it can hang over a frame it was not meant for. Returns false when nothing changed
   * (dropped back in its own frame, or a free card dropped on the open canvas), and the caller then
   * repaints as for any drag. A card leaving a frame stays where it was let go.
   */
  private dropCard(card: HTMLElement, id: CardId, key: MemberKey, event: PointerEvent): boolean {
    const origin = this.content.getBoundingClientRect();
    const pointer = { x: (event.clientX - origin.left) / this.zoom, y: (event.clientY - origin.top) / this.zoom };
    const target = groupAt(pointer, this.frameRects());
    const current = groupOf(this.state.groups, key)?.id ?? null;
    if (target === current) {
      return false;
    }
    if (target === null) {
      const rect = this.canvasRect(card);
      this.points.set(id, { x: rect.x, y: rect.y });
    }
    this.updateGroups(moveToGroup(this.state.groups, key, target));
    return true;
  }

  /**
   * Opens the note editor on a card, replacing whatever that card was showing.
   *
   * Public, because the menu that offers it is the pane's: a card and a tab are two drawings of one
   * session, and the app already refuses to keep two menus for them. The board is the only surface
   * that can host the editor, so the pane's menu entry reaches in here.
   *
   * Returns quietly when the session has no card, which is every session while the grid is the
   * surface on screen. A menu entry that silently does nothing would be the failure this app names
   * outright, so the caller is what decides whether to offer it.
   */
  editNote(id: TerminalId): void {
    this.beginEdit(id, 'note');
  }

  /** Edits the visible card title while the tab strips are hidden in Cards mode. */
  rename(id: TerminalId): void {
    this.beginEdit(id, 'title');
  }

  private beginEdit(id: TerminalId, kind: 'note' | 'title'): void {
    if (!this.state.sessions.some((session) => session.id === id)) {
      return;
    }
    // Repaint BEFORE the guard goes up, and forced: an editor may be open on another card, and
    // `paint` refuses once `editing` is set, so the order here is the whole correctness of it.
    this.editing = null;
    this.paint(true);
    this.editing = id;
    this.openEditor(id, kind);
  }

  /**
   * Edits the title or note in place, sharing the repaint and pointer guards.
   * Enter and blur commit, Escape cancels; only notes accept Shift+Enter for a new line.
   */
  private openEditor(id: TerminalId, kind: 'note' | 'title'): void {
    const card = this.content.querySelector<HTMLElement>(`[data-card="${id}"]`);
    if (card === null) {
      this.editing = null;
      return;
    }
    const session = this.state.sessions.find((entry) => entry.id === id);
    const field = document.createElement(kind === 'note' ? 'textarea' : 'input');
    field.className = kind === 'note' ? 'board-card__editor' : 'board-card__rename';
    field.value = (kind === 'note' ? session?.note?.text : session?.title) ?? '';
    if (field instanceof HTMLTextAreaElement) {
      field.maxLength = NOTE_LIMIT;
      field.rows = 3;
    }
    field.setAttribute('aria-label', kind === 'note' ? 'Note about this session' : 'Rename this card');
    // Stops the card's own drag from starting on a press inside the field, which would otherwise
    // capture the pointer and make selecting text move the card.
    field.addEventListener('pointerdown', (event) => {
      event.stopPropagation();
    });

    let done = false;
    const finish = (commit: boolean): void => {
      if (done) {
        return;
      }
      done = true;
      const text = field.value;
      this.editing = null;
      if (commit) {
        if (kind === 'note') {
          this.actions.onNote(id, text);
        } else {
          this.actions.onRename(id, text);
        }
      }
      // Forced, because the session list may come back identical: clearing a note that was already
      // empty changes nothing in the main process, so nothing is broadcast, and without this the
      // card would keep the textarea on it.
      this.paint(true);
    };

    field.addEventListener('keydown', (event) => {
      if (!(event instanceof KeyboardEvent)) {
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        finish(false);
        return;
      }
      if (event.key === 'Enter' && (kind === 'title' || !event.shiftKey)) {
        event.preventDefault();
        finish(true);
      }
    });
    field.addEventListener('blur', () => {
      finish(true);
    });

    if (kind === 'note') {
      card.querySelector('.board-card__note')?.remove();
      card.querySelector('.board-card__body')?.append(field);
    } else {
      card.querySelector('.board-card__title')?.replaceWith(field);
    }
    // A microtask and not an animation frame, the correction the tab rename already carries: a frame
    // is throttled in an occluded window and loses the race against the next broadcast.
    void Promise.resolve().then(() => {
      field.focus();
      field.select();
    });
  }

  /** Dragging the background moves the whole plane. */
  private attachPan(): void {
    let origin: CardPoint | null = null;
    let from: CardPoint = { x: 0, y: 0 };

    this.host.addEventListener('pointerdown', (event) => {
      /*
       * Pan only from a press that landed on the PLANE ITSELF, and never from one that landed on
       * something drawn over it.
       *
       * A whitelist, after a blacklist of selectors failed twice for the same reason. Capturing the
       * pointer here **retargets the `pointerup` to this element**, so the browser fires the `click`
       * on the nearest common ancestor of the two, which is the plane and not the button that was
       * pressed: every control floating above the plane silently stops working. It was the cards'
       * buttons first, then the activity panel's fold, and naming one more selector each time is a
       * fix that is always one control behind.
       *
       * The host and the content div are the only two elements that ARE the plane. Cards live inside
       * the content and answer for their own drag; the toolbar and the panel are siblings. Anything
       * added later is a control until it says otherwise, which is the right default.
       *
       * The primary button only, for the reason a card's own drag checks it: a right click that
       * captured the pointer here would swallow the `contextmenu` gesture the same way.
       */
      if (event.button !== 0) {
        return;
      }
      const target = event.target;
      if (target !== this.host && target !== this.content) {
        return;
      }
      origin = { x: event.clientX, y: event.clientY };
      from = this.pan;
      this.panning = false;
      this.host.setPointerCapture(event.pointerId);
    });

    this.host.addEventListener('pointermove', (event) => {
      if (origin === null) {
        return;
      }
      this.panning = true;
      this.pan = { x: from.x + (event.clientX - origin.x), y: from.y + (event.clientY - origin.y) };
      this.applyTransform();
    });

    const end = (event: PointerEvent): void => {
      origin = null;
      this.panning = false;
      if (this.host.hasPointerCapture(event.pointerId)) {
        this.host.releasePointerCapture(event.pointerId);
      }
    };
    this.host.addEventListener('pointerup', end);
    this.host.addEventListener('pointercancel', end);

    /*
     * The wheel zooms, with or without Ctrl, about the point under the cursor.
     *
     * A bare wheel used to be left alone for the trackpad's sake, but nothing on this plane scrolls:
     * it pans by dragging, so the wheel had no meaning to protect. Proportional to `deltaY` rather
     * than a fixed step per event, because a trackpad sends dozens of small deltas where a mouse
     * sends one notch of about 100, and a fixed step made the trackpad zoom uncontrollably fast.
     */
    this.host.addEventListener(
      'wheel',
      (event) => {
        // A note being written scrolls its own text.
        if ((event.target as HTMLElement).closest('textarea') !== null) {
          return;
        }
        event.preventDefault();
        const box = this.host.getBoundingClientRect();
        this.zoomTo(this.zoom * Math.exp(-event.deltaY * 0.0015), {
          x: event.clientX - box.left,
          y: event.clientY - box.top,
        });
      },
      { passive: false },
    );
  }

  /** The buttons' zoom, about the centre of the visible plane and on round percentages. */
  private setZoom(next: number): void {
    this.zoomTo(Math.round(next * 100) / 100, {
      x: this.host.clientWidth / 2,
      y: this.host.clientHeight / 2,
    });
  }

  /**
   * Brings a card on screen when it is not, by moving the plane and never the card, so a layout
   * arranged by hand survives.
   *
   * ⚠️ **Only when it is not already entirely visible.** It centred on every change of selection, so a
   * click on a card in plain sight slid the whole canvas under the pointer to put that card in the
   * middle (reported 2026-10-07). A card that is visible stays where it is; one that is off screen,
   * or hidden behind the sidebar that opening it just added, is centred in what remains.
   */
  private revealCard(id: CardId): void {
    const card = [...this.content.querySelectorAll<HTMLElement>('.board-card')].find(
      (entry) => entry.dataset['boardId'] === id,
    );
    this.revealElement(card ?? null);
  }

  /** Brings a card or a frame on screen when it is not entirely, by moving the plane. */
  private revealElement(card: HTMLElement | null): void {
    if (card === null) {
      return;
    }

    const margin = 24;
    // The toolbar floats above the canvas and is therefore not part of its usable area.
    const head = this.toolbar.offsetTop + this.toolbar.offsetHeight + 12;
    // From the screen, since a card in a frame has its offsets in the frame.
    const rect = this.canvasRect(card);
    const viewport: BoardRect = {
      x: margin,
      y: head,
      width: Math.max(1, this.host.clientWidth - 2 * margin),
      height: Math.max(1, this.host.clientHeight - head - margin),
    };
    if (cardInView(rect, viewport, this.pan, this.zoom)) {
      return;
    }
    this.pan = centreCardView(rect, viewport, this.zoom);
    this.applyTransform();
  }

  private zoomTo(next: number, anchor: CardPoint): void {
    const zoom = clampZoom(next);
    this.pan = zoomAbout(anchor, this.pan, this.zoom, zoom);
    this.zoom = zoom;
    this.applyTransform();
  }

  /**
   * Frames every card in the visible part of the plane.
   *
   * Pan and zoom only: the cards keep where they were put. Tidying them as well would be two
   * gestures on one button, and the one nobody asked for is the destructive one. Measured from the
   * DOM because a card's height depends on its note, and the host's size because the sidebar takes
   * a share of the width that changes as it is dragged.
   */
  private fitCards(): void {
    // Every card, a running job included, and every frame, an empty one too.
    const bounds = this.contentBounds();
    if (bounds === null) {
      this.pan = { x: 0, y: 0 };
      this.zoom = 1;
      this.applyTransform();
      return;
    }
    const margin = 24;
    // The toolbar floats over the top of the plane, so the frame starts below it.
    const head = this.toolbar.offsetTop + this.toolbar.offsetHeight + 12;
    const view = fitView(
      bounds,
      {
        x: margin,
        y: head,
        width: Math.max(1, this.host.clientWidth - 2 * margin),
        height: Math.max(1, this.host.clientHeight - head - margin),
      },
    );
    this.pan = view.pan;
    this.zoom = view.zoom;
    this.applyTransform();
  }

  private applyTransform(): void {
    this.content.style.transform = `translate(${this.pan.x}px, ${this.pan.y}px) scale(${this.zoom})`;
    this.zoomLabel.textContent = `${Math.round(this.zoom * 100)}%`;
    this.host.classList.toggle('board-canvas--panning', this.panning);
  }

  /** The hairline between two groups of the toolbar. */
  private rule(): HTMLElement {
    return createElement('span', { className: 'board-canvas__rule' });
  }

  private toolbarButton(
    label: string,
    path: string,
    run: (event: MouseEvent) => void,
  ): HTMLElement {
    const button = createElement('button', { className: 'icon-button' });
    button.type = 'button';
    button.title = label;
    button.setAttribute('aria-label', label);
    button.append(createIcon(path, { paint: 'stroke' }));
    button.addEventListener('click', (event) => {
      event.stopPropagation();
      run(event);
    });
    return button;
  }
}
