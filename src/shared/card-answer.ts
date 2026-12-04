import type { TerminalId, TerminalSession } from './contracts.js';
import { isPullReviewCard, type DecisionCard } from './decisions.js';

/**
 * A card answered in the Decisions tab, typed into the terminal of the agent that left it.
 *
 * The answer is written into the card file either way, and the agent's waiting process reads it from
 * there. That channel alone was not enough: an agent took the text a tool read from a file for data,
 * not for its owner's reply, and asked for the go-ahead again in the conversation. Typed into its own
 * prompt, the same words arrive the way every other word from its owner does.
 *
 * Pure: which tab and which bytes are decided here, and the one pty write stays at the edge.
 */

/** Opens and closes a bracketed paste, which Claude Code reads as one block of text. */
const PASTE_START = '\x1b[200~';
const PASTE_END = '\x1b[201~';

/**
 * The only tab a card's answer may be typed into, or `null`.
 *
 * A live agent tab whose conversation is exactly the one that wrote the card. A shell has no agent
 * and never matches. Two tabs on one conversation match nothing: typing into either would be a
 * guess, and the answer still stands in the card.
 */
export function answeringTab(
  sessions: readonly TerminalSession[],
  conversationId: string | null,
): TerminalId | null {
  if (conversationId === null || conversationId.length === 0) {
    return null;
  }
  const matches = sessions.filter(
    (session) => session.running && session.agent?.conversation?.id === conversationId,
  );
  return matches.length === 1 ? (matches[0]?.id ?? null) : null;
}

/**
 * Text with every control character gone except line breaks and tabs.
 *
 * Above all ESC: the answer is pasted between two markers, and an ESC in it could end the paste
 * early and send the rest as keystrokes. A carriage return becomes a line break, so a pasted line
 * never reads as a key press.
 */
function printable(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '');
}

/**
 * The words as typed, then one line saying where they come from.
 *
 * The answer comes FIRST and the line asks for a reply in the owner's language. Opened by the
 * English line, a French answer was replied to in English (2026-12-04): an agent mirrors the start
 * of the turn it reads, even against instructions that set its language.
 */
export function answerMessage(title: string, answer: string): string {
  const oneLine = printable(title).replace(/\s+/g, ' ').trim();
  return (
    `${printable(answer).trim()}\n\n` +
    `(My answer on the card "${oneLine}". Reply in the language I use with you.)`
  );
}

/**
 * What to write into the agent's pty for a card just answered, or `null` when nothing should be.
 *
 * Only an answer given in this app (`via: 'dashboard'`): one an agent's own command wrote came from
 * the terminal already. The message goes as one bracketed paste followed by a carriage return:
 * measured on Claude Code 2.1.334 under ConPTY, that submits a multi-line answer as a single turn,
 * and queues it when the agent is busy. Plain text and a carriage return in one write do NOT
 * submit: the burst is taken for a paste and the return becomes a line break.
 */
export function answerKeystrokes(card: DecisionCard): string | null {
  if (card.state !== 'answered' || card.answer === null || card.answer.via !== 'dashboard') {
    return null;
  }
  // The pull request review's own cards are answered by the review, in the main process. Refused
  // here as well as by their missing conversation, since this is the function that makes keys.
  if (isPullReviewCard(card)) {
    return null;
  }
  if (card.answer.text.trim().length === 0) {
    return null;
  }
  return `${PASTE_START}${answerMessage(card.title, card.answer.text)}${PASTE_END}\r`;
}

/** What to type now from the answers held per tab, and what to keep holding. */
export interface ReleasedAnswers {
  readonly type: readonly { readonly terminalId: TerminalId; readonly keys: string }[];
  readonly keep: ReadonlyMap<TerminalId, readonly string[]>;
}

/**
 * The held answers that may be typed now, in the order they were given.
 *
 * Held while the tab's hook says the agent waits on a permission prompt: there, a carriage return
 * picks the highlighted option, which would approve a tool call its owner never saw. Typed as soon
 * as the hook says anything else, or says nothing. Dropped when the tab has ended or closed: the
 * answer still stands in the card.
 */
export function releaseAnswers(
  held: ReadonlyMap<TerminalId, readonly string[]>,
  sessions: readonly TerminalSession[],
): ReleasedAnswers {
  const type: { terminalId: TerminalId; keys: string }[] = [];
  const keep = new Map<TerminalId, readonly string[]>();
  for (const [terminalId, answers] of held) {
    const session = sessions.find((entry) => entry.id === terminalId);
    if (session === undefined || !session.running) {
      continue;
    }
    if (session.waiting?.reason === 'permission') {
      keep.set(terminalId, answers);
      continue;
    }
    type.push(...answers.map((keys) => ({ terminalId, keys })));
  }
  return { type, keep };
}
