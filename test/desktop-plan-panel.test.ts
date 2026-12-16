import { describe, expect, it } from 'vitest';
import type { PersistedEvent } from '@kai/contracts';
import { latestPlanItems } from '../apps/desktop/src/renderer/src/plan-items';

function planEvent(plan: unknown, id = 'plan-1'): PersistedEvent {
  return {
    schemaVersion: 1,
    id,
    taskId: 'task-1',
    timestamp: '2026-12-16T12:00:00.000Z',
    type: 'plan.update',
    plan,
  } as PersistedEvent;
}

const notice: PersistedEvent = {
  schemaVersion: 1,
  id: 'notice-1',
  taskId: 'task-1',
  timestamp: '2026-12-16T12:00:01.000Z',
  type: 'notice',
  message: 'Working',
};

describe('latestPlanItems', () => {
  it('uses the last plan update, ignoring other events', () => {
    const items = [{ text: 'Read the code', state: 'done' }, { text: 'Implement', state: 'active' }];
    expect(latestPlanItems([
      planEvent({ items: [{ text: 'Read the code', state: 'pending' }] }),
      notice,
      planEvent({ items }, 'plan-2'),
      notice,
    ])).toEqual(items);
  });

  it('returns no items without a plan update', () => {
    expect(latestPlanItems([])).toEqual([]);
    expect(latestPlanItems([notice])).toEqual([]);
  });

  it.each([null, undefined, 'invalid', {}, { items: null }, { items: {} }, { items: 'invalid' }])(
    'returns no items for a malformed latest plan: %j',
    (plan) => {
      expect(latestPlanItems([
        planEvent({ items: [{ text: 'Old plan', state: 'done' }] }),
        planEvent(plan, 'plan-2'),
      ])).toEqual([]);
    },
  );

  it('defaults unknown states to pending and skips malformed items', () => {
    expect(latestPlanItems([planEvent({ items: [
      null, 7, 'invalid', {}, { text: 42 },
      { text: 'Unknown state', state: 'waiting' },
      { text: 'Missing state' },
      { text: 'Pending', state: 'pending' },
    ] })])).toEqual([
      { text: 'Unknown state', state: 'pending' },
      { text: 'Missing state', state: 'pending' },
      { text: 'Pending', state: 'pending' },
    ]);
  });

  it('clears the previous plan when the latest items are empty', () => {
    expect(latestPlanItems([
      planEvent({ items: [{ text: 'Old plan', state: 'done' }] }),
      planEvent({ items: [] }, 'plan-2'),
    ])).toEqual([]);
  });

  it('keeps the plan when it falls outside the recent activity window', () => {
    const items = [{ text: 'Keep working', state: 'active' }];
    expect(latestPlanItems([planEvent({ items }), ...Array.from({ length: 50 }, () => notice)])).toEqual(items);
  });
});
