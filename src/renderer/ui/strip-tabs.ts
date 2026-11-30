import { STRIP_TABS, type StripTab } from '@shared/contracts.js';
import { requireElement } from './dom.js';

export interface StripTabsActions {
  /** The tab changed: apply its remembered height and persist the choice. */
  onChange: (tab: StripTab) => void;
  /** The active tab was clicked again: fold the strip, or unfold it. */
  onReselect: (tab: StripTab) => void;
}

export interface RestoredStripLoaders {
  readonly automations: () => void;
  readonly vault: () => void;
  readonly decisions: () => void;
  readonly worktrees: () => void;
  readonly git: () => void;
  readonly extensions: () => void;
  readonly explorer: () => void;
  readonly today: () => void;
}

/** Runs the on-demand read that `adopt` deliberately does not report as a user tab change. */
export function loadRestoredStrip(tab: StripTab, loaders: RestoredStripLoaders): void {
  switch (tab) {
    case 'automations':
      loaders.automations();
      break;
    case 'vault':
      loaders.vault();
      break;
    case 'decisions':
      loaders.decisions();
      break;
    case 'worktrees':
      loaders.worktrees();
      break;
    case 'git':
      loaders.git();
      break;
    case 'extensions':
      loaders.extensions();
      break;
    case 'explorer':
      loaders.explorer();
      break;
    case 'today':
      loaders.today();
      break;
    case 'projects':
    case 'pulls':
    case 'jira':
      break;
  }
}

/**
 * The two views of the top strip.
 *
 * Only the strip's content switches. The terminal below is untouched by design: it is the centre of this
 * window, and a tab that stole its space would defeat the point of having it always there.
 */
export class StripTabs {
  private current: StripTab = 'projects';

  private readonly buttons: Record<StripTab, HTMLButtonElement> = {
    projects: requireElement<HTMLButtonElement>('strip-tab-projects'),
    pulls: requireElement<HTMLButtonElement>('strip-tab-pulls'),
    jira: requireElement<HTMLButtonElement>('strip-tab-jira'),
    git: requireElement<HTMLButtonElement>('strip-tab-git'),
    decisions: requireElement<HTMLButtonElement>('strip-tab-decisions'),
    worktrees: requireElement<HTMLButtonElement>('strip-tab-worktrees'),
    automations: requireElement<HTMLButtonElement>('strip-tab-automations'),
    vault: requireElement<HTMLButtonElement>('strip-tab-vault'),
    extensions: requireElement<HTMLButtonElement>('strip-tab-extensions'),
    explorer: requireElement<HTMLButtonElement>('strip-tab-explorer'),
    today: requireElement<HTMLButtonElement>('strip-tab-today'),
  };

  private readonly panels: Record<StripTab, HTMLElement> = {
    projects: requireElement('strip-panel-projects'),
    pulls: requireElement('strip-panel-pulls'),
    jira: requireElement('strip-panel-jira'),
    git: requireElement('strip-panel-git'),
    decisions: requireElement('strip-panel-decisions'),
    worktrees: requireElement('strip-panel-worktrees'),
    automations: requireElement('strip-panel-automations'),
    vault: requireElement('strip-panel-vault'),
    extensions: requireElement('strip-panel-extensions'),
    explorer: requireElement('strip-panel-explorer'),
    today: requireElement('strip-panel-today'),
  };

  constructor(private readonly actions: StripTabsActions) {
    for (const tab of STRIP_TABS) {
      this.buttons[tab].addEventListener('click', () => this.click(tab));
    }
  }

  // Only a click toggles the fold: `select` is also called by code that wants a tab shown, and
  // folding the strip on it would hide the very tab it was asked to show.
  private click(tab: StripTab): void {
    if (tab === this.current) {
      this.actions.onReselect(tab);
      return;
    }
    this.select(tab);
  }

  get active(): StripTab {
    return this.current;
  }

  /** Selects a tab. Silent when it is already the active one, so no height is reapplied for nothing. */
  select(tab: StripTab): void {
    if (tab === this.current) {
      return;
    }
    this.current = tab;
    this.render();
    this.actions.onChange(tab);
  }

  /** Applies a tab without reporting it, for the initial state read from the settings. */
  adopt(tab: StripTab): void {
    this.current = tab;
    this.render();
  }

  private render(): void {
    for (const tab of STRIP_TABS) {
      const active = tab === this.current;
      this.panels[tab].hidden = !active;
      this.buttons[tab].classList.toggle('strip__tab--active', active);
      this.buttons[tab].setAttribute('aria-selected', String(active));
    }
  }
}
