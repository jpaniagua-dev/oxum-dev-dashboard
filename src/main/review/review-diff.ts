/**
 * The patch read the way GitHub reads it for a review comment.
 *
 * Two answers come out of one walk over the unified diff: which new-file lines of which path a
 * comment may land on, and the same patch with those lines numbered for the model. Both exist for
 * the same reason. GitHub refuses the whole review (HTTP 422, nothing created) when one comment
 * names a line outside the diff, and a model asked to count lines from `@@ -12,7 +12,9 @@` gets it
 * wrong often enough to matter. So the model is handed the numbers instead of the arithmetic, and
 * what it answers is checked against the hunks before anything is posted.
 *
 * Pure: the patch is the only input, so the parser can be pinned on hand-written diffs.
 */

/** A run of new-file lines one hunk shows, both ends included. Added and unchanged lines alike. */
export interface HunkRange {
  readonly start: number;
  readonly end: number;
}

/** Width of the line number column in the annotated patch. A longer number simply widens it. */
const NUMBER_WIDTH = 5;

const HUNK_HEADER = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

type PatchLine =
  /** A file header, a hunk header, or anything else outside a hunk. */
  | { readonly kind: 'header'; readonly text: string }
  /** An added or unchanged line, which exists in the new file at `line`. */
  | { readonly kind: 'right'; readonly text: string; readonly line: number }
  /** A deleted line, or git's `\ No newline at end of file`: nothing in the new file to point at. */
  | { readonly kind: 'left'; readonly text: string };

/**
 * Walks a unified diff line by line, keeping count of where each hunk line lands in the new file.
 *
 * A hunk is read by its **counts**, never by the look of its lines: a deleted line whose content
 * starts with `-- ` prints as `--- …`, which is exactly a file header. Inside a hunk the counts say
 * how many lines remain, so such a line is content; once both are spent, the walk is between hunks
 * and reads headers again.
 */
function walkPatch(patch: string, visit: (line: PatchLine, path: string | null) => void): void {
  let path: string | null = null;
  let oldLeft = 0;
  let newLeft = 0;
  let newLine = 0;

  for (const text of patch.split('\n')) {
    const bare = text.endsWith('\r') ? text.slice(0, -1) : text;
    if (oldLeft > 0 || newLeft > 0) {
      const mark = bare.charAt(0);
      // An empty line inside a hunk is an unchanged empty line whose leading space was stripped by
      // whatever carried the patch; git itself prints the space.
      if (mark === ' ' || bare.length === 0) {
        visit({ kind: 'right', text, line: newLine }, path);
        newLine += 1;
        oldLeft = Math.max(0, oldLeft - 1);
        newLeft = Math.max(0, newLeft - 1);
        continue;
      }
      if (mark === '+') {
        visit({ kind: 'right', text, line: newLine }, path);
        newLine += 1;
        newLeft = Math.max(0, newLeft - 1);
        continue;
      }
      if (mark === '-') {
        visit({ kind: 'left', text }, path);
        oldLeft = Math.max(0, oldLeft - 1);
        continue;
      }
      if (mark === '\\') {
        visit({ kind: 'left', text }, path);
        continue;
      }
      // A hunk whose counts lied: stop trusting them and read this line as a header.
      oldLeft = 0;
      newLeft = 0;
    }

    const hunk = HUNK_HEADER.exec(bare);
    if (hunk !== null) {
      oldLeft = hunk[1] === undefined ? 1 : Number(hunk[1]);
      newLine = Number(hunk[2]);
      newLeft = hunk[3] === undefined ? 1 : Number(hunk[3]);
      visit({ kind: 'header', text }, path);
      continue;
    }
    if (bare.startsWith('diff --git ')) {
      path = null;
    } else if (bare.startsWith('+++ ')) {
      path = bare.startsWith('+++ b/') ? bare.slice('+++ b/'.length).trim() : null;
    }
    // The newline marker right after a hunk's last line arrives once its counts are spent.
    visit(bare.startsWith('\\') ? { kind: 'left', text } : { kind: 'header', text }, path);
  }
}

/**
 * The new-file lines each path's hunks show, which are the only lines a review comment may name.
 *
 * Read from the hunk headers, which are what GitHub itself resolves `line` against: a hunk
 * `+c,d` shows new lines `c` to `c + d - 1`, added and unchanged alike, and nothing else of that
 * file can carry a comment. A deleted file, a binary one, or a pure deletion hunk shows none.
 */
export function commentableRanges(patch: string): Map<string, HunkRange[]> {
  const ranges = new Map<string, HunkRange[]>();
  walkPatch(patch, (line, path) => {
    if (line.kind !== 'header' || path === null) {
      return;
    }
    const hunk = HUNK_HEADER.exec(line.text.endsWith('\r') ? line.text.slice(0, -1) : line.text);
    if (hunk === null) {
      return;
    }
    const start = Number(hunk[2]);
    const count = hunk[3] === undefined ? 1 : Number(hunk[3]);
    if (count <= 0) {
      return;
    }
    ranges.set(path, [...(ranges.get(path) ?? []), { start, end: start + count - 1 }]);
  });
  return ranges;
}

/**
 * The hunk of `path` holding every line from `first` to `last`, or `null`.
 *
 * One hunk, not two adjacent ones: a multi-line comment spanning a gap in the diff names lines
 * GitHub never showed, and is refused like a single line outside it.
 */
export function hunkHolding(
  ranges: ReadonlyMap<string, readonly HunkRange[]>,
  path: string,
  first: number,
  last: number,
): HunkRange | null {
  return (ranges.get(path) ?? []).find((range) => range.start <= first && last <= range.end) ?? null;
}

/**
 * The patch with each hunk line prefixed by its number in the new file.
 *
 * `   44 | +const a = 1;` for an added or unchanged line, a blank number for a deleted one, which no
 * longer exists in the new file and cannot carry a comment. Headers are left exactly as git printed
 * them, so the model still reads a diff it knows.
 */
export function annotatePatch(patch: string): string {
  const out: string[] = [];
  const blank = ' '.repeat(NUMBER_WIDTH);
  walkPatch(patch, (line) => {
    switch (line.kind) {
      case 'header':
        out.push(line.text);
        break;
      case 'right':
        out.push(`${String(line.line).padStart(NUMBER_WIDTH)} | ${line.text}`);
        break;
      case 'left':
        out.push(`${blank} | ${line.text}`);
        break;
    }
  });
  return out.join('\n');
}
