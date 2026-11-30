import { describe, expect, it } from 'vitest';
import { NOTE_LIMIT, trimNote } from '../src/shared/session-note.js';

/**
 * The one field on a session that a human wrote.
 *
 * Clearing a note IS deleting it, so there is never a stored blank and a card never carries an
 * empty box.
 */

describe('trimNote', () => {
  it('reads an empty note as no note, which is how one is deleted', () => {
    // There is no separate delete channel, so this is the whole removal path. A stored blank would
    // be a second way to say "no note" and the two would drift.
    expect(trimNote('')).toBeNull();
    expect(trimNote('   \n  ')).toBeNull();
  });

  it('keeps the line breaks inside a note', () => {
    expect(trimNote('  first line\nsecond  ')).toBe('first line\nsecond');
  });

  it('caps a note at the limit, and trims again after cutting', () => {
    // Cutting mid-sentence can leave a trailing space, and a note ending in whitespace would differ from
    // the same note typed without it, so the comparison that skips a pointless broadcast would fail.
    const long = `${'a'.repeat(NOTE_LIMIT - 1)}   tail`;
    const note = trimNote(long);
    expect(note).not.toBeNull();
    expect((note ?? '').length).toBeLessThanOrEqual(NOTE_LIMIT);
    expect(note).toBe('a'.repeat(NOTE_LIMIT - 1));
  });
});
