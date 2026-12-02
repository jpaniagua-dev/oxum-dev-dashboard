import {
  PULL_VERDICTS,
  type PullFinding,
  type PullVerdict,
} from '@shared/contracts.js';
import { findingId } from './review-body.js';
import { hunkHolding, type HunkRange } from './review-diff.js';
import { MAX_QUESTIONS, MAX_SUGGESTION_LINES } from './review-limits.js';

/**
 * Turns a model answer into a verdict and its findings, and never throws.
 *
 * An answer is untrusted text, read defensively, plus one rule this feature adds because it writes
 * to a third party: **a finding naming a file the pull request does not touch is dropped.** The
 * diff's own file list is the authority. Without it, a hallucinated path becomes a confident public
 * remark about a file nobody changed.
 *
 * The hunks are the second authority, for where a remark is posted: a finding goes on its line only
 * when every line it names is one the diff shows, in one hunk. Anything else stays in the review
 * body, where a wrong line number costs a confusing pointer instead of a review GitHub refuses.
 */

export interface ParsedReview {
  readonly verdict: PullVerdict;
  readonly summary: string;
  readonly findings: PullFinding[];
  readonly questions: string[];
  /** Set when the answer could not be read at all, so the caller can keep it out of every write. */
  readonly error: string | null;
}

export interface ReviewParseInput {
  /** Raw text the model returned. */
  readonly answer: string;
  /** Paths the patch touches. The authority on what this pull request changes. */
  readonly changedPaths: readonly string[];
  /**
   * New-file lines each path's hunks show (`commentableRanges`). Absent, nothing goes on a line and
   * every finding stays in the body, which is what a review read without its patch can honestly do.
   */
  readonly commentable?: ReadonlyMap<string, readonly HunkRange[]>;
}

export function parseReview(input: ReviewParseInput): ParsedReview {
  const raw = readObject(input.answer);
  if (raw === null) {
    return {
      verdict: 'unclear',
      summary: '',
      findings: [],
      questions: [],
      error: 'The review did not come back as readable JSON',
    };
  }

  const known = new Set(input.changedPaths);
  const ranges = input.commentable ?? new Map<string, readonly HunkRange[]>();
  const findings: PullFinding[] = [];
  for (const entry of Array.isArray(raw.findings) ? raw.findings : []) {
    if (!isObject(entry)) {
      continue;
    }
    const item = entry as RawFinding;
    const path = typeof item.path === 'string' ? item.path.trim() : '';
    const body = typeof item.body === 'string' ? item.body.trim() : '';
    if (body.length === 0) {
      continue;
    }
    // A path the patch does not carry is a file the run did not read a change to. Dropped rather
    // than posted about, and dropped silently: the alternative is a public remark whose subject is
    // a file the author never touched.
    if (path.length > 0 && !known.has(path)) {
      continue;
    }
    const title = typeof item.title === 'string' && item.title.trim().length > 0 ? item.title.trim() : body;
    const line = toLine(item.line);
    const start = toLine(item.startLine);
    // A start equal to the line is a single line; a start past it is a range nobody can place.
    const startLine = start !== null && line !== null && start < line ? start : null;
    const unplaceable = start !== null && line !== null && start > line;
    const inline =
      path.length > 0 && line !== null && !unplaceable && hunkHolding(ranges, path, startLine ?? line, line) !== null;
    findings.push({
      id: findingId(path, title),
      path,
      line,
      startLine,
      // Unknown reads as blocking, never as harmless. Same direction as `unclear`: the pessimistic
      // value is the honest one when the answer did not say.
      blocking: item.blocking !== false,
      body,
      inline,
      suggestion: inline && line !== null ? toSuggestion(item.suggestion, startLine ?? line, line) : null,
    });
  }

  const verdict = toVerdict(raw.verdict);
  return {
    verdict,
    summary: typeof raw.summary === 'string' ? raw.summary.trim() : '',
    findings,
    questions: toQuestions(raw.questions),
    error: null,
  };
}

interface RawFinding {
  path?: unknown;
  line?: unknown;
  startLine?: unknown;
  blocking?: unknown;
  title?: unknown;
  body?: unknown;
  suggestion?: unknown;
}

interface RawReview {
  verdict?: unknown;
  summary?: unknown;
  findings?: unknown;
  questions?: unknown;
}

/**
 * Pulls the JSON object out of the answer.
 *
 * From the first `{` to the last `}` rather than parsing the whole string, because a model that adds
 * one polite sentence or a code fence around its JSON is common and its answer is otherwise
 * perfectly usable. `null` rather than a throw when there is no object at all: the caller turns that
 * into `unclear`, which posts nothing.
 */
function readObject(answer: string): RawReview | null {
  const start = answer.indexOf('{');
  const end = answer.lastIndexOf('}');
  if (start === -1 || end <= start) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(answer.slice(start, end + 1));
    return isObject(parsed) ? (parsed as RawReview) : null;
  } catch {
    return null;
  }
}

function isObject(value: unknown): boolean {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * An unrecognised verdict becomes `unclear`.
 *
 * Which is the one verdict that cannot write. Falling back to `request-changes` would let a
 * garbled answer block a colleague's merge.
 */
function toVerdict(value: unknown): PullVerdict {
  if (typeof value !== 'string') {
    return 'unclear';
  }
  const normalised = value.trim().toLowerCase();
  return PULL_VERDICTS.find((verdict) => verdict === normalised) ?? 'unclear';
}

/** A line number, or `null` for a finding about the change as a whole, which is a real answer. */
function toLine(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null;
}

/**
 * The replacement text of a suggestion, or `null` when it is not one to offer.
 *
 * A backtick fence inside it would close the `suggestion` block early and post the rest as prose.
 * An empty one would DELETE the lines on one click, which no remark asked for in those words. And a
 * long one is no longer a small exact fix (`MAX_SUGGESTION_LINES`). Trailing line breaks go: the
 * block adds its own, and an extra one would insert a blank line into the code.
 */
function toSuggestion(value: unknown, first: number, last: number): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const text = value.replace(/(\r?\n)+$/, '');
  if (text.trim().length === 0 || text.includes('```')) {
    return null;
  }
  if (last - first + 1 > MAX_SUGGESTION_LINES || text.split('\n').length > MAX_SUGGESTION_LINES) {
    return null;
  }
  return text;
}

/** The questions the run could not answer itself, trimmed, de-duplicated and capped. */
function toQuestions(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const questions = value
    .filter((entry): entry is string => typeof entry === 'string')
    .map((entry) => entry.replace(/\s+/g, ' ').trim().slice(0, 500))
    .filter((entry) => entry.length > 0);
  return [...new Set(questions)].slice(0, MAX_QUESTIONS);
}
