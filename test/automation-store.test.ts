import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as atomicWrite from '../src/main/store/atomic-write.js';
import {
  AutomationStore,
  parseRule,
  readAutomationsText,
  type AutomationData,
} from '../src/main/automation/automation-store.js';

/*
 * The real atomic write, observed. Vitest hoists the mock above the imports, so the store under test
 * receives this spy and the files still land on disk.
 */
vi.mock('../src/main/store/atomic-write.js', async (importOriginal) => {
  const actual = await importOriginal<typeof atomicWrite>();
  return { ...actual, atomicWriteFile: vi.fn(actual.atomicWriteFile) };
});

const NOW = new Date('2026-12-02T10:15:00.000Z');
const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map(async (root) => rm(root, { recursive: true, force: true })));
});

beforeEach(() => {
  vi.mocked(atomicWrite.atomicWriteFile).mockClear();
});

async function folder(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'oxum-automation-store-'));
  roots.push(root);
  return root;
}

function record(name: string): AutomationData {
  const rule = parseRule({
    id: `rule-${name}`,
    name,
    enabled: true,
    armed: true,
    trigger: 'schedule',
    atMinute: 540,
    action: { kind: 'notify', text: 'Stand-up' },
  });
  if (rule === null) throw new Error('Invalid test fixture');
  return { rules: [rule], ledger: { [rule.id]: ['PROJ-1'] }, lastRun: {} };
}

describe('readAutomationsText', () => {
  it('refuses what this app did not write, rather than reading it as no rules', () => {
    expect(readAutomationsText('')).toBeNull();
    expect(readAutomationsText('{"rules": [')).toBeNull();
    expect(readAutomationsText('[]')).toBeNull();
    expect(readAutomationsText('{}')).toBeNull();
    expect(readAutomationsText('{"rules": {}}')).toBeNull();
    expect(readAutomationsText('{"rules": []}')).toEqual({ rules: [], ledger: {}, lastRun: {} });
  });
});

describe('AutomationStore', () => {
  it('writes through the atomic write, never a truncating one', async () => {
    const root = await folder();
    const file = join(root, 'automations.json');
    const store = new AutomationStore(file, () => NOW);
    await store.save(record('Morning'));
    expect(atomicWrite.atomicWriteFile).toHaveBeenCalledWith(file, expect.any(String));
    expect(readAutomationsText(await readFile(file, 'utf-8'))).toEqual(record('Morning'));
  });

  it('starts empty on a first launch and leaves no file behind', async () => {
    const root = await folder();
    const store = new AutomationStore(join(root, 'automations.json'), () => NOW);
    expect(await store.load()).toEqual({ rules: [], ledger: {}, lastRun: {} });
    expect(store.recovery()).toBeNull();
    expect(await readdir(root)).toEqual([]);
  });

  it('keeps a copy of a file it read whole', async () => {
    const root = await folder();
    const file = join(root, 'automations.json');
    await writeFile(file, JSON.stringify(record('Morning')), 'utf-8');
    const store = new AutomationStore(file, () => NOW);
    expect(await store.load()).toEqual(record('Morning'));
    expect(await readFile(store.lastGoodFile, 'utf-8')).toBe(JSON.stringify(record('Morning')));
  });

  it('moves an unreadable file aside, and the next save does not touch it', async () => {
    const root = await folder();
    const file = join(root, 'automations.json');
    const truncated = '{\n  "rules": [\n    {\n      "id": "rule-mor';
    await writeFile(file, truncated, 'utf-8');
    const store = new AutomationStore(file, () => NOW);

    expect(await store.load()).toEqual({ rules: [], ledger: {}, lastRun: {} });
    const aside = join(root, 'automations.unreadable-2026-12-02T10-15-00-000Z.json');
    expect(await readFile(aside, 'utf-8')).toBe(truncated);
    expect(store.recovery()).toBe(
      'automations.json could not be read. It was kept as automations.unreadable-2026-12-02T10-15-00-000Z.json, and the rule list starts empty.',
    );

    await store.save(record('Evening'));
    expect(await readFile(aside, 'utf-8')).toBe(truncated);
    expect(readAutomationsText(await readFile(file, 'utf-8'))).toEqual(record('Evening'));
  });

  it('falls back to the copy of the last launch that read the file whole', async () => {
    const root = await folder();
    const file = join(root, 'automations.json');
    await writeFile(file, JSON.stringify(record('Morning')), 'utf-8');
    await new AutomationStore(file, () => NOW).load();
    // What a kill between the truncation and the write of a plain `writeFile` leaves behind.
    await writeFile(file, '', 'utf-8');

    const store = new AutomationStore(file, () => NOW);
    expect(await store.load()).toEqual(record('Morning'));
    expect(store.recovery()).toBe(
      'automations.json could not be read. It was kept as automations.unreadable-2026-12-02T10-15-00-000Z.json, and the rules come from the copy taken when they last loaded.',
    );
    // The copy is the fallback, not something a recovered launch rewrites.
    expect(await readFile(store.lastGoodFile, 'utf-8')).toBe(JSON.stringify(record('Morning')));
    // Written back as the file, so a launch that saves nothing does not read a first launch next.
    expect(await new AutomationStore(file, () => NOW).load()).toEqual(record('Morning'));
  });
});
