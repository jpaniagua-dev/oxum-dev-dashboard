import { PANE_COLUMNS_AUTO, PANE_COLUMNS_MAX, type TerminalGroup, type TerminalId } from './contracts.js';

/**
 * The arithmetic of the pane groups.
 *
 * Every gesture on the surface is "the same groups, differently": opening a tab, splitting, dragging
 * a tab into another pane, closing a pane. All of it is list surgery on a structure with two
 * invariants that are easy to break in opposite directions and impossible to see once broken:
 *
 * - **a group is never empty** (an empty pane is a blank rectangle with no gesture left to fix it);
 * - **a session appears in exactly one group** (it owns a single xterm element, so showing it twice
 *   would mean detaching that element, which kills it for good).
 *
 * Shared rather than renderer-only: the renderer computes a layout and the main process validates
 * the same shape with the same rules, and two implementations of "is this layout sane" would end up
 * disagreeing. Pure, and therefore tested rather than eyeballed.
 */

/** Index of the group holding a session, or `-1`. */
export function groupIndexOf(groups: readonly TerminalGroup[], id: TerminalId): number {
  return groups.findIndex((group) => group.tabs.includes(id));
}

/**
 * The tabs sitting to the right of one, in its **own** pane.
 *
 * Scoped to the group on purpose: with a tab strip per pane, "to the right of this tab" is a statement
 * about that strip and nothing else. Tabs of a neighbouring pane are not further right in any order
 * the user can see — they are somewhere else entirely — and sweeping them up would make a routine
 * cleanup gesture reach into a pane nobody was looking at.
 *
 * Returns `[]` for an unknown id and for the last tab of a strip, which is what makes the caller's
 * "nothing to close" case a plain empty list rather than a special case.
 */
export function tabsAfter(groups: readonly TerminalGroup[], id: TerminalId): TerminalId[] {
  const group = groups[groupIndexOf(groups, id)];
  if (group === undefined) {
    return [];
  }
  return group.tabs.slice(group.tabs.indexOf(id) + 1);
}

/**
 * Drops empty groups and repairs any `active` that no longer names one of its group's tabs.
 *
 * The last tab is what an orphaned `active` falls back to, rather than the first: a tab is appended
 * on the right, so the rightmost is the most recently opened and the one the user was heading for.
 */
function tidy(groups: readonly TerminalGroup[]): TerminalGroup[] {
  const next: TerminalGroup[] = [];
  for (const group of groups) {
    const fallback = group.tabs[group.tabs.length - 1];
    if (fallback === undefined) {
      continue;
    }
    next.push({
      tabs: [...group.tabs],
      active: group.tabs.includes(group.active) ? group.active : fallback,
    });
  }
  return next;
}

/**
 * Makes a proposed layout coherent with the sessions that actually exist.
 *
 * This is the one gate every layout passes through, whichever side computed it, and it answers four
 * ways a layout can be wrong:
 *
 * - it names a session that has died (a tab can close between a gesture and its round trip);
 * - it names one twice, across groups or within one (one xterm element, one place);
 * - it leaves a group empty;
 * - it **forgets** a live session. That last one is the dangerous one: a session in no group has no
 *   tab anywhere, so it is unreachable and unkillable while its process keeps running. Orphans are
 *   appended to the last group rather than dropped, which is also what makes a freshly spawned
 *   session visible before the renderer has said where it wants it.
 *
 * An orphan in `background` is appended without becoming the active tab: a rule fires while
 * somebody is typing, and making its tab active would hide the terminal they are typing in.
 */
export function normalizeGroups(
  groups: readonly TerminalGroup[],
  live: readonly TerminalId[],
  background: ReadonlySet<TerminalId> = new Set(),
): TerminalGroup[] {
  const liveIds = new Set(live);
  const placed = new Set<TerminalId>();

  const kept = groups.map((group) => ({
    tabs: group.tabs.filter((id) => {
      if (!liveIds.has(id) || placed.has(id)) {
        return false;
      }
      placed.add(id);
      return true;
    }),
    active: group.active,
  }));

  const next = tidy(kept);
  const orphans = live.filter((id) => !placed.has(id));
  if (orphans.length === 0) {
    return next;
  }

  const last = next[next.length - 1];
  const shown = orphans.filter((id) => !background.has(id)).at(-1);
  if (last === undefined) {
    // Nothing else to show: a background tab alone on the surface is still the one on screen.
    const active = shown ?? orphans.at(-1);
    return active === undefined ? next : [{ tabs: [...orphans], active }];
  }
  next[next.length - 1] = { tabs: [...last.tabs, ...orphans], active: shown ?? last.active };
  return next;
}

/**
 * Opens a session as a new tab of one pane, and shows it.
 *
 * Appended on the right rather than next to the current tab: that is where every tab of this app has
 * appeared since the first version, and a tab that materialises mid-strip is disorienting when the
 * strip is also the history of what you launched.
 *
 * An out-of-range group index resolves to the last group instead of failing: the caller's idea of
 * which pane is focused can be one round trip behind the truth.
 */
export function addTab(
  groups: readonly TerminalGroup[],
  groupIndex: number,
  id: TerminalId,
): TerminalGroup[] {
  if (groupIndexOf(groups, id) !== -1) {
    return activateTab(groups, id);
  }
  if (groups.length === 0) {
    return [{ tabs: [id], active: id }];
  }
  const at = groupIndex >= 0 && groupIndex < groups.length ? groupIndex : groups.length - 1;
  return groups.map((group, index) =>
    index === at ? { tabs: [...group.tabs, id], active: id } : { ...group, tabs: [...group.tabs] },
  );
}

/**
 * Splits: a brand new pane, holding one session, beside the one being split.
 *
 * The session is removed from wherever it was first. In practice a split always carries a freshly
 * spawned shell so there is nothing to remove, but "the same session in two panes" is the one state
 * that cannot be allowed to exist, and a rule that only holds for the expected caller is not a rule.
 */
export function splitGroup(
  groups: readonly TerminalGroup[],
  afterIndex: number,
  id: TerminalId,
): TerminalGroup[] {
  const without = tidy(
    groups.map((group) => ({ ...group, tabs: group.tabs.filter((tab) => tab !== id) })),
  );
  const fresh: TerminalGroup = { tabs: [id], active: id };
  if (without.length === 0) {
    return [fresh];
  }
  const at = Math.min(Math.max(afterIndex, 0), without.length - 1);
  return [...without.slice(0, at + 1), fresh, ...without.slice(at + 1)];
}

/** Shows a tab in whichever pane already holds it. Clicking a tab never moves it. */
export function activateTab(groups: readonly TerminalGroup[], id: TerminalId): TerminalGroup[] {
  return groups.map((group) => ({
    tabs: [...group.tabs],
    active: group.tabs.includes(id) ? id : group.active,
  }));
}

/**
 * Moves a tab, inside its pane or into another one. This is what a drag lands on.
 *
 * `before` is the tab to land in front of, `null` to land last, and it must be read from the target
 * group's tabs **with `moved` already taken out**. Naming the neighbour rather than passing an index
 * is what removes the off-by-one that a rightwards move otherwise has: an index computed on a list
 * that still contains the dragged tab points one slot short once it leaves.
 *
 * The pane the tab came from disappears when it was its last tab, which is what makes "drag the only
 * tab of a pane elsewhere" close that pane instead of leaving a blank rectangle.
 */
export function moveTab(
  groups: readonly TerminalGroup[],
  moved: TerminalId,
  toGroup: number,
  before: TerminalId | null,
): TerminalGroup[] {
  const copy = groups.map((group) => ({ tabs: [...group.tabs], active: group.active }));
  if (groupIndexOf(groups, moved) === -1 || toGroup < 0 || toGroup >= groups.length) {
    return tidy(copy);
  }

  // Emptied groups are kept until the insertion is done, so `toGroup` still indexes the group the
  // caller aimed at even when the drag emptied one to its left.
  const stripped = copy.map((group) => ({
    tabs: group.tabs.filter((tab) => tab !== moved),
    active: group.active,
  }));
  const target = stripped[toGroup];
  if (target === undefined) {
    return tidy(copy);
  }

  const found = before === null ? -1 : target.tabs.indexOf(before);
  const at = found === -1 ? target.tabs.length : found;
  stripped[toGroup] = {
    tabs: [...target.tabs.slice(0, at), moved, ...target.tabs.slice(at)],
    active: moved,
  };
  return tidy(stripped);
}

/**
 * Closes a pane without killing anything.
 *
 * Its tabs move to a neighbour instead of being dropped: a pane is a view, a terminal is a process,
 * and taking a rectangle off the screen must never be able to stop a dev server. The neighbour is
 * the one to the left, or the one to the right for the first pane, and it adopts the closed pane's
 * active tab since that is what the user was looking at.
 *
 * The last remaining pane is not closable: there would be nowhere for its tabs to go and nothing on
 * screen afterwards.
 */
export function closeGroup(groups: readonly TerminalGroup[], index: number): TerminalGroup[] {
  const closed = groups[index];
  if (closed === undefined || groups.length <= 1) {
    return tidy(groups.map((group) => ({ tabs: [...group.tabs], active: group.active })));
  }
  const into = index === 0 ? 1 : index - 1;
  return tidy(
    groups
      .map((group, at) =>
        at === into
          ? { tabs: [...group.tabs, ...closed.tabs], active: closed.active }
          : { tabs: [...group.tabs], active: group.active },
      )
      .filter((_group, at) => at !== index),
  );
}

/* ------------------------------------------------------------------ *
 * The shape of the grid
 *
 * One stored number, `columns`, and everything else derived from it and from how many panes exist.
 * Pure and shared for the reason the group surgery above is: the main process clamps what it is
 * handed with `sanitizeColumns` and the renderer lays out with `paneGrid`, and two implementations
 * of "how many rows is that" would disagree the moment the pane count stops dividing evenly.
 * ------------------------------------------------------------------ */

/**
 * Coerces anything into a usable column count.
 *
 * Out-of-range and non-integer values fall back to `PANE_COLUMNS_AUTO` rather than being clamped to
 * the nearest legal number: this value arrives from a hand-edited settings file and from an IPC
 * boundary, and a `7` read as `3` is a layout nobody asked for, whereas reading it as "the default"
 * is at least a shape the user recognises.
 */
export function sanitizeColumns(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    return PANE_COLUMNS_AUTO;
  }
  if (value === PANE_COLUMNS_AUTO || (value >= 1 && value <= PANE_COLUMNS_MAX)) {
    return value;
  }
  return PANE_COLUMNS_AUTO;
}

/** A resolved grid: how many columns are actually drawn, and how many rows that needs. */
export interface PaneGrid {
  readonly columns: number;
  readonly rows: number;
}

/**
 * Turns the stored column count into the grid actually drawn for a given number of panes.
 *
 * Two clamps, and both matter. `PANE_COLUMNS_AUTO` resolves to the pane count, which is the
 * pre-grid behaviour: every pane on one row. And a fixed count is capped by the pane count too, so
 * three columns holding two panes draws two half-width cells rather than two thirds of a row and an
 * empty third: an empty cell is a rectangle with no gesture in it, and the user reads it as a pane
 * that failed to open.
 *
 * Answers a 1x1 grid for zero panes rather than a zero-track one, a grid template with no tracks
 * being a surface that collapses to nothing on the frame before the first session lands.
 */
export function paneGrid(columns: number, paneCount: number): PaneGrid {
  if (paneCount <= 0) {
    return { columns: 1, rows: 1 };
  }
  const wanted = columns === PANE_COLUMNS_AUTO ? paneCount : columns;
  const resolved = Math.max(1, Math.min(wanted, paneCount));
  return { columns: resolved, rows: Math.ceil(paneCount / resolved) };
}

/**
 * Where one pane sits in the grid, and how many columns it takes.
 *
 * The **last pane stretches to the end of its row** when the row is short, which is what stops a
 * five-pane 3-column grid from drawing a hole next to the fifth. Stretching rather than rebalancing
 * the row into two equal cells: rebalancing would mean per-row column tracks, which a CSS grid
 * cannot express, and the hole is the only alternative left.
 */
export function panePlacement(
  index: number,
  paneCount: number,
  grid: PaneGrid,
): { readonly row: number; readonly column: number; readonly span: number } {
  const row = Math.floor(index / grid.columns);
  const column = index % grid.columns;
  const last = index === paneCount - 1;
  return { row, column, span: last ? grid.columns - column : 1 };
}

/**
 * Gives every session a pane of its own, keeping the order they are read in.
 *
 * What makes a column count mean anything. A pane is a **group of tabs**, and every session opens
 * into the pane that was focused, so a surface left alone has exactly one pane however many sessions
 * are running. Asking for two columns then resolves to one (`paneGrid` never draws a column with no
 * pane in it) and the picker looks broken while behaving exactly as written. It was: the shape was
 * about panes, and the question it is asked is about sessions.
 *
 * Applied only when a shape is **explicitly picked**, never at boot and never on a poll. Picking a
 * shape is a request to rearrange, so rearranging is the answer; doing it on its own would undo a
 * grouping the user built by dragging tabs together, and the way back is the pane menu's "Merge into
 * a single pane".
 *
 * The order is the current reading order, pane by pane and tab by tab, rather than the order the
 * sessions were created in: what is on the left stays on the left.
 */
export function spreadTabs(groups: readonly TerminalGroup[]): TerminalGroup[] {
  return groups.flatMap((group) => group.tabs).map((id) => ({ tabs: [id], active: id }));
}
