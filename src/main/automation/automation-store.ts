import { copyFile, readFile, rename } from 'node:fs/promises';
import { basename, join, parse } from 'node:path';
import type { AutomationRule, TriggerKind } from '@shared/automation.js';
import { sanitizeSkillName, sanitizeWeekdays, TRIGGER_KINDS } from '@shared/automation.js';
import { atomicWriteFile } from '../store/atomic-write.js';

/**
 * The rules, their ledgers and when each scheduled one last ran.
 *
 * Its own file for the reason `auto-runs.json` has one: this is a result and a
 * record, not a preference, and a settings save must never be able to drop it. Losing it here would
 * not lose a setting, it would re-arm every rule and replay a morning's worth of notifications.
 */

export interface AutomationData {
  readonly rules: readonly AutomationRule[];
  /** Per rule, the target ids currently true and already acted on. */
  readonly ledger: Readonly<Record<string, readonly string[]>>;
  /** Per scheduled rule, when it last ran, as an ISO instant. */
  readonly lastRun: Readonly<Record<string, string>>;
}

const EMPTY: AutomationData = { rules: [], ledger: {}, lastRun: {} };

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function asPositive(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value) : null;
}

function asTrigger(value: unknown): TriggerKind | null {
  return TRIGGER_KINDS.find((kind) => kind === value) ?? null;
}

/**
 * Reads one rule, or `null` for a row that cannot be acted on.
 *
 * Dropped rather than repaired, the house rule, and here it earns its place twice over: a rule is a
 * thing that STARTS AN AGENT on its own, so a half-understood row is not something to guess at. A
 * missing id or an unknown trigger is unrunnable; everything else falls back to something inert.
 */
export function parseRule(payload: unknown): AutomationRule | null {
  if (typeof payload !== 'object' || payload === null) {
    return null;
  }
  const row = payload as Record<string, unknown>;
  const id = asString(row['id']);
  const trigger = asTrigger(row['trigger']);
  if (id.length === 0 || trigger === null) {
    return null;
  }
  const action = typeof row['action'] === 'object' && row['action'] !== null
    ? (row['action'] as Record<string, unknown>)
    : {};
  const kind = action['kind'];
  return {
    id,
    name: asString(row['name'], 'Rule'),
    /*
     * Disabled unless the file says `true`.
     *
     * The direction to be wrong in, and the only one: a rule read from a file this app did not write
     * this version of is a rule whose meaning may have drifted, and one that starts agents by itself
     * must not be switched on by a value that merely failed to be `false`.
     */
    enabled: row['enabled'] === true,
    trigger,
    atMinute: asPositive(row['atMinute']),
    everyMinutes: asPositive(row['everyMinutes']),
    weekdays: sanitizeWeekdays(row['weekdays']),
    action: {
      kind: kind === 'agent' || kind === 'shell' || kind === 'skill' || kind === 'review' ? kind : 'notify',
      text: asString(action['text']),
      projectId: typeof action['projectId'] === 'string' ? action['projectId'] : null,
      skill: sanitizeSkillName(action['skill']),
    },
    /*
     * Unarmed unless the file says otherwise, which is also the safe direction.
     *
     * An unarmed rule spends one tick adopting what is already true and says nothing. A wrongly
     * armed one announces everything that is true the moment it is read, which after a corrupted
     * file would be a burst of notifications about a week-old state.
     */
    armed: row['armed'] === true,
  };
}

function parseLedger(payload: unknown): Record<string, readonly string[]> {
  if (typeof payload !== 'object' || payload === null) {
    return {};
  }
  const out: Record<string, readonly string[]> = {};
  for (const [key, value] of Object.entries(payload as Record<string, unknown>)) {
    if (Array.isArray(value)) {
      out[key] = value.filter((entry): entry is string => typeof entry === 'string');
    }
  }
  return out;
}

function parseLastRun(payload: unknown): Record<string, string> {
  if (typeof payload !== 'object' || payload === null) {
    return {};
  }
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(payload as Record<string, unknown>)) {
    if (typeof value === 'string') {
      out[key] = value;
    }
  }
  return out;
}

export function parseAutomations(payload: unknown): AutomationData {
  if (typeof payload !== 'object' || payload === null) {
    return EMPTY;
  }
  const root = payload as Record<string, unknown>;
  const rules = Array.isArray(root['rules'])
    ? root['rules'].map(parseRule).filter((rule): rule is AutomationRule => rule !== null)
    : [];
  return { rules, ledger: parseLedger(root['ledger']), lastRun: parseLastRun(root['lastRun']) };
}

/**
 * The record a file holds, or `null` when it is not one this app wrote.
 *
 * Stricter than `parseAutomations` on purpose: an object without a `rules` array is not an empty
 * record, it is something else, and reading it as empty is what let one bad read be written back
 * as `{"rules": []}` over every rule.
 */
export function readAutomationsText(text: string): AutomationData | null {
  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch {
    return null;
  }
  if (
    typeof payload !== 'object' ||
    payload === null ||
    Array.isArray(payload) ||
    !Array.isArray((payload as Record<string, unknown>)['rules'])
  ) {
    return null;
  }
  return parseAutomations(payload);
}

type StoredFile =
  | { readonly kind: 'missing' }
  | { readonly kind: 'unreadable' }
  | { readonly kind: 'read'; readonly data: AutomationData; readonly text: string };

async function readStored(file: string): Promise<StoredFile> {
  let text: string;
  try {
    text = await readFile(file, 'utf-8');
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? { kind: 'missing' } : { kind: 'unreadable' };
  }
  const data = readAutomationsText(text);
  return data === null ? { kind: 'unreadable' } : { kind: 'read', data, text };
}

/** `automations.json` beside itself as `automations.<suffix>.json`, so both sort together. */
function sibling(file: string, suffix: string): string {
  const { dir, name, ext } = parse(file);
  return join(dir, `${name}.${suffix}${ext}`);
}

export class AutomationStore {
  private data: AutomationData = EMPTY;
  /**
   * Set when the file could not be read AND could not be moved aside. Every write is then held in
   * memory for the rest of the run, the vault's rule: bytes this app cannot read are still bytes
   * somebody may recover, and the runner rewrites this file on every tick.
   */
  private frozen = false;
  private notice: string | null = null;

  constructor(
    private readonly file: string,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** The copy taken at each launch that read the file whole, which an unreadable file falls back to. */
  get lastGoodFile(): string {
    return sibling(this.file, 'last-good');
  }

  /**
   * Reads the record, and never lets a bad read become a write.
   *
   * Missing is "no rules yet", which is every first launch. Unreadable (half a file, not JSON, not
   * this app's shape) is never read as empty: the file is moved aside under a dated name before the
   * next tick can write over it, and the rules come from the last good copy when there is one.
   */
  async load(): Promise<AutomationData> {
    this.frozen = false;
    this.notice = null;
    const stored = await readStored(this.file);
    if (stored.kind === 'missing') {
      this.data = EMPTY;
      return this.data;
    }
    if (stored.kind === 'read') {
      this.data = stored.data;
      await atomicWriteFile(this.lastGoodFile, stored.text).catch((error: unknown) => {
        console.warn(`[automations] could not refresh the last good copy: ${String(error)}`);
      });
      return this.data;
    }
    const aside = await this.moveAside();
    const fallback = await readStored(this.lastGoodFile);
    this.data = fallback.kind === 'read' ? fallback.data : EMPTY;
    this.frozen = aside === null;
    // Written back at once: with the rules switched off nothing saves, and the next launch would
    // find no file at all, which reads as a first launch.
    if (fallback.kind === 'read' && !this.frozen) {
      await atomicWriteFile(this.file, fallback.text).catch((error: unknown) => {
        console.warn(`[automations] could not write the recovered rules back: ${String(error)}`);
      });
    }
    this.notice = describeRecovery(basename(this.file), aside, fallback.kind === 'read');
    console.error(`[automations] ${this.notice}`);
    return this.data;
  }

  all(): AutomationData {
    return this.data;
  }

  /** What the last load had to do to an unreadable file, in one sentence, or `null` when nothing. */
  recovery(): string | null {
    return this.notice;
  }

  /**
   * Replaces the whole record and writes it.
   *
   * Awaited by every caller that then spawns something, which is the ordering the feedback pass
   * already records: recording after the spawn leaves a window where the file says a rule has not
   * fired while it is firing, and the next tick is seconds away. Atomic because this runs on every
   * tick: a plain write truncates first, and a kill in between (an installer closing the app) left
   * an empty file that the next launch read as no rules at all.
   */
  async save(next: AutomationData): Promise<AutomationData> {
    this.data = next;
    if (!this.frozen) {
      await atomicWriteFile(this.file, JSON.stringify(next, null, 2));
    }
    return this.data;
  }

  /** Moves the unreadable file to a dated name, or copies it there; `null` when neither worked. */
  private async moveAside(): Promise<string | null> {
    const stamp = this.now().toISOString().replace(/[:.]/g, '-');
    const aside = sibling(this.file, `unreadable-${stamp}`);
    try {
      await rename(this.file, aside);
      return basename(aside);
    } catch {
      // A rename refused by a handle somebody else holds; a copy still keeps the bytes.
    }
    try {
      await copyFile(this.file, aside);
      return basename(aside);
    } catch {
      return null;
    }
  }
}

function describeRecovery(name: string, aside: string | null, fromCopy: boolean): string {
  const rules = fromCopy
    ? 'the rules come from the copy taken when they last loaded'
    : 'the rule list starts empty';
  return aside === null
    ? `${name} could not be read nor moved aside, so nothing is written over it until the next launch, and ${rules}.`
    : `${name} could not be read. It was kept as ${aside}, and ${rules}.`;
}
