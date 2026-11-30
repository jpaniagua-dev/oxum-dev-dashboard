import { describe, expect, it, vi } from 'vitest';
import { STRIP_TABS, type StripTab } from '../src/shared/contracts.js';
import {
  loadRestoredStrip,
  type RestoredStripLoaders,
} from '../src/renderer/ui/strip-tabs.js';

function loaders(): Record<keyof RestoredStripLoaders, ReturnType<typeof vi.fn>> {
  return {
    automations: vi.fn(),
    vault: vi.fn(),
    decisions: vi.fn(),
    worktrees: vi.fn(),
    git: vi.fn(),
    extensions: vi.fn(),
    explorer: vi.fn(),
    today: vi.fn(),
  };
}

describe('loadRestoredStrip', () => {
  const onDemand: Readonly<Partial<Record<StripTab, keyof RestoredStripLoaders>>> = {
    automations: 'automations',
    vault: 'vault',
    decisions: 'decisions',
    worktrees: 'worktrees',
    git: 'git',
    extensions: 'extensions',
    explorer: 'explorer',
    today: 'today',
  };

  for (const tab of STRIP_TABS) {
    it(`${tab} dispatches only its startup read when one is required`, () => {
      const reads = loaders();

      loadRestoredStrip(tab, reads);

      for (const [name, read] of Object.entries(reads)) {
        expect(read).toHaveBeenCalledTimes(onDemand[tab] === name ? 1 : 0);
      }
    });
  }
});
