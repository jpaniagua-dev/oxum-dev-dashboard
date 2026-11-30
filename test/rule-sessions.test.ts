import { describe, expect, it } from 'vitest';
import type { BoardGroup } from '../src/shared/board-groups.js';
import { RESERVED_ACTION_PREFIX } from '../src/shared/contracts.js';
import {
  RULES_GROUP_ID,
  RULES_GROUP_NAME,
  fileInRulesGroup,
  isRuleSession,
} from '../src/shared/rule-sessions.js';

const frame = (id: string, members: string[]): BoardGroup => ({
  id,
  name: id,
  color: 'blue',
  x: 0,
  y: 0,
  members,
});

describe('isRuleSession', () => {
  it('recognises the tab id a rule mints, and nothing else reserved', () => {
    expect(isRuleSession({ actionId: `${RESERVED_ACTION_PREFIX}auto:review-prs` })).toBe(true);
    expect(isRuleSession({ actionId: `${RESERVED_ACTION_PREFIX}commit` })).toBe(false);
    expect(isRuleSession({ actionId: 'dev' })).toBe(false);
    expect(isRuleSession({ actionId: null })).toBe(false);
  });
});

describe('fileInRulesGroup', () => {
  it('creates the Rules frame at the point given and files the card in it', () => {
    const result = fileInRulesGroup([], ['agent:c1'], { x: 400, y: 20 }, 'green');
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      id: RULES_GROUP_ID,
      name: RULES_GROUP_NAME,
      color: 'green',
      x: 400,
      y: 20,
      members: ['agent:c1'],
    });
  });

  it('adds to the existing frame, even renamed, rather than making a second one', () => {
    const rules = { ...frame(RULES_GROUP_ID, ['agent:c1']), name: 'Bots' };
    const result = fileInRulesGroup([rules], ['agent:c2'], { x: 0, y: 0 }, 'green');
    expect(result).toEqual([{ ...rules, members: ['agent:c1', 'agent:c2'] }]);
  });

  it('leaves a card filed elsewhere where it is, and changes nothing then', () => {
    const groups = [frame('mine', ['agent:c1'])];
    expect(fileInRulesGroup(groups, ['agent:c1'], { x: 0, y: 0 }, 'green')).toBe(groups);
  });
});
