import { groupOf, moveToGroup, newGroup, type BoardGroup, type MemberKey } from './board-groups.js';
import { RESERVED_ACTION_PREFIX, type TagColor, type TerminalSession } from './contracts.js';

/**
 * The tabs a rule opens, and where their cards go.
 *
 * A rule fires while somebody is working, so its tab opens in the background and its card is filed
 * in one frame on the board rather than wherever a new card lands.
 */

/**
 * The action id prefix of a rule's tab. `startAutomationAgent` and `startAutomationShell` in
 * `main/index.ts` mint these ids, and both sides must agree for a rule tab to be recognised.
 */
export const RULE_ACTION_PREFIX = `${RESERVED_ACTION_PREFIX}auto:`;

/** The frame rule cards are filed in. A fixed id, so a renamed frame is still the one. */
export const RULES_GROUP_ID = 'rules';
export const RULES_GROUP_NAME = 'Rules';

export function isRuleActionId(actionId: string | null): boolean {
  return actionId?.startsWith(RULE_ACTION_PREFIX) === true;
}

export function isRuleSession(session: Pick<TerminalSession, 'actionId'>): boolean {
  return isRuleActionId(session.actionId);
}

/**
 * Files the keys of freshly opened rule cards in the Rules frame, creating it at `at` when it is
 * missing.
 *
 * A key already in a frame stays where it is: a card somebody filed elsewhere is a choice. Returns
 * the groups unchanged when there is nothing to file, so a caller can skip saving.
 */
export function fileInRulesGroup(
  groups: readonly BoardGroup[],
  keys: readonly MemberKey[],
  at: { x: number; y: number },
  color: TagColor,
): readonly BoardGroup[] {
  const loose = keys.filter((key) => groupOf(groups, key) === undefined);
  if (loose.length === 0) {
    return groups;
  }
  let next: BoardGroup[] = groups.some((group) => group.id === RULES_GROUP_ID)
    ? [...groups]
    : [...groups, { ...newGroup(groups, at, color), id: RULES_GROUP_ID, name: RULES_GROUP_NAME }];
  for (const key of loose) {
    next = moveToGroup(next, key, RULES_GROUP_ID);
  }
  return next;
}
