import {
  DECISION_ANSWER_MAX,
  DECISION_GROUPS,
  describeWaited,
  isPullReviewCard,
  linkLabel,
  titleWithoutTicket,
  type DecisionCard,
  type DecisionResult,
  type DecisionsState,
  type DismissMode,
} from '@shared/decisions.js';
import { clearChildren, createElement } from './dom.js';

export interface DecisionsActions {
  /** Writes the answer into the card; the agent watching it wakes up with the text. */
  readonly onAnswer: (id: string, text: string) => Promise<DecisionResult>;
  /**
   * Closes the card without an answer. `stop`: the agent waiting on it stops. `hide`: you answered
   * in its terminal, and it carries on.
   */
  readonly onDismiss: (id: string, how: DismissMode) => Promise<DecisionResult>;
  /** Shows the tab holding the session that wrote the card. */
  readonly onOpenTab: (terminalId: string) => void;
  /** Opens a card's link, through the main process and its http(s) check. */
  readonly onOpenUrl: (url: string) => void;
}

export interface DecisionsView {
  readonly state: DecisionsState | null;
  /** The tab whose agent writes this conversation, when one of this window's tabs does. */
  readonly tabFor: (session: string | null) => string | null;
  readonly now: Date;
}

/**
 * The Decisions tab: every card an agent left, grouped by what it asks, oldest first.
 *
 * The cards come from files agents write, so every string on screen is set with `textContent`. The
 * panel is rebuilt whole on every push, like the other on-demand tabs, with one exception that is
 * the reason this class keeps state at all: an answer being typed. A rebuild under a focused field
 * would drop the caret, and a poll does not wait for anybody to finish a sentence, so a repaint is
 * held while a field has focus and the drafts outlive every rebuild, keyed by card.
 */
export class DecisionsPanel {
  private readonly drafts = new Map<string, string>();
  private readonly messages = new Map<string, string>();
  private readonly busy = new Set<string>();
  private deferred: DecisionsView | null = null;
  private last: DecisionsView | null = null;

  constructor(
    private readonly host: HTMLElement,
    private readonly actions: DecisionsActions,
  ) {}

  render(view: DecisionsView): void {
    this.last = view;
    if (this.typing()) {
      this.deferred = view;
      return;
    }
    this.deferred = null;
    this.paint(view);
  }

  private typing(): boolean {
    const active = document.activeElement;
    return active instanceof HTMLTextAreaElement && this.host.contains(active);
  }

  private paint(view: DecisionsView): void {
    clearChildren(this.host);
    const state = view.state;
    if (state === null) {
      this.host.append(createElement('p', { className: 'decisions__empty', text: 'Reading the cards…' }));
      return;
    }
    // Drafts of cards that have left the folder are dropped, so a reused id never inherits text.
    const ids = new Set(state.cards.map((card) => card.id));
    for (const id of [...this.drafts.keys()]) {
      if (!ids.has(id)) this.drafts.delete(id);
    }
    if (state.cards.length === 0) {
      this.host.append(
        createElement('p', { className: 'decisions__empty', text: 'No decision is waiting for you.' }),
        createElement('p', {
          className: 'decisions__hint',
          text: `Agents leave their questions as cards in ${state.folder}.`,
        }),
      );
    }
    for (const group of DECISION_GROUPS) {
      const cards = state.cards.filter((card) => card.kind === group.kind);
      if (cards.length === 0) {
        continue;
      }
      const section = createElement('section', { className: 'decisions__group' });
      const grid = createElement('div', { className: 'decisions__cards' });
      grid.append(...cards.map((card) => this.card(card, view)));
      section.append(
        createElement('h3', {
          className: 'decisions__heading',
          text: `${group.heading} · ${String(cards.length)}`,
        }),
        grid,
      );
      this.host.append(section);
    }
    if (state.unreadable.length > 0) {
      this.host.append(
        createElement('p', {
          className: 'decisions__hint',
          text: `Not shown, not a card this version can read: ${state.unreadable.join(', ')}`,
        }),
      );
    }
  }

  /**
   * One card, in two zones: what the agent says, then what it asks of you.
   *
   * The question used to sit between the body and the links, two lines above the field that answers
   * it; it now opens the zone that holds the options and the field, so the ask and the means to
   * answer it read as one thing. An `info` card has no ask, only its `Seen` in that zone.
   */
  private card(card: DecisionCard, view: DecisionsView): HTMLElement {
    const article = createElement('article', { className: `decision decision--${card.kind}` });
    const head = createElement('header', { className: 'decision__head' });
    if (card.ticket !== null) {
      head.append(createElement('span', { className: 'decision__ticket', text: card.ticket }));
    }
    head.append(
      createElement('span', { className: 'decision__title', text: titleWithoutTicket(card.title, card.ticket) }),
      createElement('span', { className: 'decision__age', text: describeWaited(card.createdAt, view.now) }),
    );
    article.append(head, this.links(card, view));

    if (card.body.length > 0) {
      article.append(createElement('p', { className: 'decision__body', text: card.body }));
    }
    if (card.next !== null) {
      article.append(createElement('p', { className: 'decision__next', text: `Then: ${card.next}` }));
    }
    article.append(this.ask(card));
    return article;
  }

  private ask(card: DecisionCard): HTMLElement {
    const zone = createElement('div', { className: 'decision__ask' });
    const busy = this.busy.has(card.id);
    if (card.kind === 'info') {
      const row = createElement('div', { className: 'decision__actions' });
      row.append(this.button('Seen', 'Removes the card from the list', busy, () => this.dismiss(card, 'stop')));
      zone.append(row);
    } else {
      if (card.question !== null) {
        zone.append(createElement('p', { className: 'decision__question', text: card.question }));
      }
      if (card.options.length > 0) {
        const options = createElement('div', { className: 'decision__options' });
        for (const option of card.options) {
          options.append(
            this.button(option, 'Answers with these words', busy, () => void this.answer(card, option), true),
          );
        }
        zone.append(options);
      }
      // The review acts on its closed answers only, so a free one would be read by nobody.
      if (!isPullReviewCard(card)) {
        zone.append(...this.answerRow(card, busy));
      }
    }
    const message = this.messages.get(card.id);
    if (message !== undefined) {
      zone.append(createElement('p', { className: 'decision__message', text: message }));
    }
    return zone;
  }

  private links(card: DecisionCard, view: DecisionsView): HTMLElement {
    const row = createElement('div', { className: 'decision__links' });
    if (card.url !== null && /^https?:\/\//i.test(card.url)) {
      const url = card.url;
      const link = createElement('button', { className: 'decision__link', text: linkLabel(url), title: `Open ${url}` });
      link.type = 'button';
      link.addEventListener('click', () => this.actions.onOpenUrl(url));
      row.append(link);
    }
    // Left by the pull request review, which answers it itself: there is no agent tab to point at.
    if (isPullReviewCard(card)) {
      row.append(createElement('span', { className: 'decision__orphan', text: 'From the pull request review' }));
      return row;
    }
    const terminalId = view.tabFor(card.source.session);
    if (terminalId !== null) {
      const open = createElement('button', {
        className: 'decision__link',
        text: 'Open its tab',
        title: 'Shows the agent that left this card',
      });
      open.type = 'button';
      open.addEventListener('click', () => this.actions.onOpenTab(terminalId));
      row.append(open);
    } else {
      // Said rather than hidden: an answer to a card nobody is watching is read by nobody until
      // the agent is resumed, and that is worth knowing before typing one.
      row.append(
        createElement('span', {
          className: 'decision__orphan',
          text: 'No tab here holds the agent that left this card',
        }),
      );
    }
    return row;
  }

  /** The field on the card's whole width, then Dismiss and Answer under it, Answer last. */
  private answerRow(card: DecisionCard, busy: boolean): HTMLElement[] {
    const row = createElement('div', { className: 'decision__answer' });
    const field = createElement('textarea', { className: 'decision__field' });
    field.rows = 2;
    field.maxLength = DECISION_ANSWER_MAX;
    field.placeholder = card.kind === 'validate' ? 'A correction, or OK' : 'Your answer';
    field.setAttribute('aria-label', `Answer to ${card.title}`);
    field.value = this.drafts.get(card.id) ?? '';
    field.disabled = busy;
    const send = this.button('Answer', 'Sends the text to the agent (Ctrl+Enter)', busy || field.value.trim() === '', () => {
      void this.answer(card, field.value);
    }, true);
    send.classList.add('button--primary');
    field.addEventListener('input', () => {
      this.drafts.set(card.id, field.value);
      send.disabled = field.value.trim() === '';
    });
    field.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && event.ctrlKey && field.value.trim() !== '') {
        event.preventDefault();
        void this.answer(card, field.value);
      }
    });
    // The repaint held while this field had focus is the one that runs when it loses it.
    field.addEventListener('blur', () => {
      window.setTimeout(() => {
        if (this.deferred !== null && !this.typing()) {
          const view = this.deferred;
          this.deferred = null;
          this.paint(view);
        }
      }, 0);
    });
    // The refusal stands apart on the left; the two ways of having answered sit together on the right.
    const dismiss = this.button('Dismiss', 'Closes the card without answering: the agent stops', busy, () =>
      this.dismiss(card, 'stop'),
    );
    dismiss.classList.add('button--quiet', 'decision__dismiss');
    const hide = this.button(
      'Answered in terminal',
      'Removes the card: you answered in the agent’s terminal, and it carries on with that answer',
      busy,
      () => this.dismiss(card, 'hide'),
    );
    hide.classList.add('button--quiet');
    row.append(dismiss, hide, send);
    return [field, row];
  }

  private button(
    label: string,
    title: string,
    disabled: boolean,
    run: () => void,
    keepsFocus = false,
  ): HTMLButtonElement {
    const button = createElement('button', { className: 'button', text: label, title });
    button.type = 'button';
    button.disabled = disabled;
    if (keepsFocus) {
      // A mousedown would blur the answer field first, and the repaint that blur releases would
      // destroy this button before its click lands.
      button.addEventListener('mousedown', (event) => event.preventDefault());
    }
    button.addEventListener('click', run);
    return button;
  }

  private async answer(card: DecisionCard, text: string): Promise<void> {
    if (text.trim() === '' || this.busy.has(card.id)) {
      return;
    }
    await this.write(card, () => this.actions.onAnswer(card.id, text));
  }

  private dismiss(card: DecisionCard, how: DismissMode): void {
    void this.write(card, () => this.actions.onDismiss(card.id, how));
  }

  /**
   * One write at a time per card, and the result said on the card itself.
   *
   * A success clears the draft and lets the card leave on the push that follows; a refusal (the
   * agent closed the card meanwhile, the file went) keeps the text where it was typed.
   */
  private async write(card: DecisionCard, call: () => Promise<DecisionResult>): Promise<void> {
    this.busy.add(card.id);
    this.messages.delete(card.id);
    this.repaintNow();
    let result: DecisionResult;
    try {
      result = await call();
    } catch (error) {
      result = { ok: false, message: String(error) };
    }
    this.busy.delete(card.id);
    if (result.ok) {
      this.drafts.delete(card.id);
    } else {
      this.messages.set(card.id, result.message);
    }
    this.repaintNow();
  }

  private repaintNow(): void {
    const view = this.deferred ?? this.last;
    if (view !== null) {
      this.deferred = null;
      this.paint(view);
    }
  }
}
