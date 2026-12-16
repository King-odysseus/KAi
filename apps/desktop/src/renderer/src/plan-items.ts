import type { PersistedEvent } from '@kai/contracts';
import type { PlanPanelItem } from './components/PlanPanel';

export function latestPlanItems(events: readonly PersistedEvent[]): PlanPanelItem[] {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]!;
    if (event.type !== 'plan.update') continue;
    const plan = event.plan;
    if (!plan || typeof plan !== 'object' || !Array.isArray(plan.items)) return [];
    return plan.items.flatMap((item): PlanPanelItem[] => {
      if (!item || typeof item !== 'object' || typeof item.text !== 'string') return [];
      return [{ text: item.text, state: item.state === 'active' || item.state === 'done' ? item.state : 'pending' }];
    });
  }
  return [];
}
