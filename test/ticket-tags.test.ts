import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it } from 'vitest';
import { TicketTagWatcher } from '../src/main/jira/ticket-tag-watcher.js';
import { tagPill } from '../src/renderer/ui/jira-board.js';
import { describeTag, readTicketTag, sideLabel, verdictLabel, type TicketTagsState } from '../src/shared/ticket-tags.js';

/**
 * The verdict an agent writes on a ticket, read by the app and drawn on the ticket's row.
 *
 * The app never writes one, so what these pin is the reading: a file is believed only when it is
 * whole and names the ticket its file name names, and nothing is pushed while nothing changed.
 */

const TAG = {
  version: 1,
  key: 'PROJ-12',
  agent: 'full',
  side: 'front',
  estimate: 3,
  repo: 'web-app',
  why: 'One column to add,\n  the data is already exposed',
  at: '2026-12-02T14:00:00Z',
};

describe('readTicketTag', () => {
  it('reads a whole file and folds its sentence onto one line', () => {
    expect(readTicketTag(TAG, 'PROJ-12')).toEqual({
      key: 'PROJ-12',
      agent: 'full',
      side: 'front',
      estimate: 3,
      repo: 'web-app',
      why: 'One column to add, the data is already exposed',
      at: '2026-12-02T14:00:00Z',
    });
  });

  it('refuses a file that names another ticket than its file name', () => {
    // Copied under another name, it would put one ticket's verdict on another's row.
    expect(readTicketTag(TAG, 'PROJ-13')).toBeNull();
  });

  it('refuses an unknown version, verdict or side', () => {
    expect(readTicketTag({ ...TAG, version: 2 }, 'PROJ-12')).toBeNull();
    expect(readTicketTag({ ...TAG, agent: 'maybe' }, 'PROJ-12')).toBeNull();
    expect(readTicketTag({ ...TAG, side: 'mobile' }, 'PROJ-12')).toBeNull();
    expect(readTicketTag([TAG], 'PROJ-12')).toBeNull();
  });

  it('keeps a tag whose optional facts are missing or wrong', () => {
    const tag = readTicketTag({ ...TAG, estimate: -1, repo: 7, why: undefined }, 'PROJ-12');
    expect(tag?.estimate).toBeNull();
    expect(tag?.repo).toBe('');
    expect(tag?.why).toBe('');
  });
});

describe('labels', () => {
  it('names every verdict and side, and leaves an unknown side unsaid', () => {
    expect(verdictLabel('full')).toBe('Agent 100%');
    expect(verdictLabel('with-you')).toBe('Needs you');
    expect(sideLabel('full-stack')).toBe('Full stack');
    expect(sideLabel('unknown')).toBe('');
  });

  it('tells the agent sentence first, then the facts', () => {
    const tag = readTicketTag(TAG, 'PROJ-12');
    expect(tag === null ? '' : describeTag(tag)).toBe(
      'One column to add, the data is already exposed\nweb-app · estimate 3 · tagged 2026-12-02',
    );
  });

  it('paints "Agent 100%" green and "Needs you" in the colour of the reader', () => {
    const full = readTicketTag(TAG, 'PROJ-12');
    const withYou = readTicketTag({ ...TAG, agent: 'with-you' }, 'PROJ-12');
    expect(full === null ? '' : tagPill(full).tone).toBe('ok');
    expect(withYou === null ? '' : tagPill(withYou).tone).toBe('info');
  });
});

describe('TicketTagWatcher', () => {
  let folder = '';

  afterEach(async () => {
    if (folder !== '') {
      await rm(folder, { recursive: true, force: true });
    }
  });

  it('reads the tags by key, skips what is not one, and pushes only a change', async () => {
    folder = await mkdtemp(join(tmpdir(), 'ticket-tags-'));
    await writeFile(join(folder, 'PROJ-12.json'), JSON.stringify(TAG), 'utf8');
    await writeFile(join(folder, 'PROJ-13.json'), JSON.stringify(TAG), 'utf8');
    await writeFile(join(folder, 'notes.txt'), 'not a tag', 'utf8');
    await writeFile(join(folder, 'PROJ-14.json'), '{ half a file', 'utf8');
    const pushed: TicketTagsState[] = [];
    const watcher = new TicketTagWatcher(folder, (state) => pushed.push(state));

    const first = await watcher.tick();
    expect(Object.keys(first.tags)).toEqual(['PROJ-12']);
    await watcher.tick();
    expect(pushed).toHaveLength(1);

    await writeFile(join(folder, 'PROJ-12.json'), JSON.stringify({ ...TAG, agent: 'blocked' }), 'utf8');
    expect((await watcher.tick()).tags['PROJ-12']?.agent).toBe('blocked');
    expect(pushed).toHaveLength(2);
  });

  it('reads a missing folder as no tag at all', async () => {
    const watcher = new TicketTagWatcher(join(tmpdir(), 'no-such-ticket-tags-folder'), () => undefined);
    expect((await watcher.tick()).tags).toEqual({});
  });
});
