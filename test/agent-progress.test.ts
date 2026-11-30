import { describe, expect, it } from 'vitest';
import { readProgress, splitLines } from '../src/main/agent/agent-progress.js';

describe('readProgress', () => {
  it('names the file a tool call is opening, not the tool', () => {
    // "Reading schema.graphql" says why the run is taking its time; "Read" says nothing.
    const step = readProgress({
      type: 'assistant',
      message: {
        content: [{ type: 'tool_use', name: 'Read', input: { file_path: 'C:/repo/src/schema.graphql' } }],
      },
    });

    expect(step).toEqual({ phase: 'reading', detail: 'Reading schema.graphql', counts: true });
  });

  it('names a search by its pattern', () => {
    const step = readProgress({
      type: 'assistant',
      message: { content: [{ type: 'tool_use', name: 'Grep', input: { pattern: 'FilterInput' } }] },
    });

    expect(step?.detail).toBe('Searching FilterInput');
  });

  it('treats the first prose as the answering phase', () => {
    // The model only writes once it has finished looking, and that stretch is where a silent screen
    // looks broken while it is in fact producing the verdicts.
    const step = readProgress({
      type: 'assistant',
      message: { content: [{ type: 'text', text: '[{"key":"PROJ-1"' }] },
    });

    expect(step).toEqual({ phase: 'answering', detail: 'Writing the verdicts', counts: false });
  });

  it('ignores the hook chatter around a session', () => {
    // Those events describe the dashboard's own hooks, not the work.
    expect(readProgress({ type: 'system', subtype: 'hook_started' })).toBeNull();
    expect(readProgress({ type: 'system', subtype: 'init' })?.phase).toBe('starting');
  });

  it('survives anything that is not an event', () => {
    expect(readProgress(null)).toBeNull();
    expect(readProgress('nonsense')).toBeNull();
    expect(readProgress({ type: 'assistant' })).toBeNull();
  });
});

describe('splitLines', () => {
  it('keeps a half-received object for the next chunk', () => {
    // A pipe cuts wherever its buffer ended, so an event routinely arrives in two pieces. Parsing
    // per chunk would drop exactly those, and the run would look frozen while it was working.
    const first = splitLines('{"a":1}\n{"b":2}\n{"c":');
    expect(first.lines).toEqual(['{"a":1}', '{"b":2}']);
    expect(first.rest).toBe('{"c":');

    const second = splitLines(`${first.rest}3}\n`);
    expect(second.lines).toEqual(['{"c":3}']);
    expect(second.rest).toBe('');
  });
});
