import { randomUUID } from 'node:crypto';
import type { BoardCard, CrewTask, ProjectFeaturesInput } from '@kai/contracts';

type Features = ProjectFeaturesInput['features'];

interface Item {
  id: string;
  title: string;
  /** Items with the same group become one feature. */
  group: string;
  lines: string[];
  dependsOn: readonly string[];
  done: boolean;
}

/**
 * Studio's board as a feature list. Cards that implement the same story are one feature, because a feature is
 * something a person can try; a card with no story is a feature of its own. Finished cards are left out.
 */
export function featuresFromCards(cards: readonly BoardCard[]): Features {
  return features(cards.map((card) => ({
    id: card.id,
    title: card.story.trim().split('\n')[0]?.replace(/^#+\s*/, '').trim() || card.title,
    group: card.story.trim() || card.id,
    lines: [
      `- ${card.title}`,
      ...card.acceptance.map((line) => `  Must: ${line}`),
      ...(card.route ? [`  Screen: ${card.route}`] : []),
      ...(card.prompt.trim() ? [`  ${card.prompt.trim().replace(/\n+/g, ' ').slice(0, 600)}`] : []),
    ],
    dependsOn: card.dependsOn,
    done: card.status === 'done',
  })));
}

/** What a Crew run had left to do, as a feature list, so a paused run can carry on with the new method. */
export function featuresFromCrewTasks(tasks: readonly CrewTask[]): Features {
  return features(tasks.map((task) => ({
    id: task.id,
    // A run split into parts keeps its parts as features.
    title: task.phase?.trim() || task.title,
    group: task.phase?.trim() || task.id,
    lines: [
      `- ${task.title}`,
      ...(task.description.trim() ? [`  ${task.description.trim().replace(/\n+/g, ' ').slice(0, 600)}`] : []),
      ...task.acceptance.map((line) => `  Must: ${line}`),
    ],
    dependsOn: task.dependsOn,
    done: task.status === 'accepted' || task.status === 'skipped',
  })));
}

/**
 * Groups unfinished items into at most sixty features, in their first order. A need on a finished item is met already.
 * A need that would close a circle is dropped, so the list can always be worked through.
 */
function features(items: readonly Item[]): Features {
  const open = items.filter((item) => !item.done);
  const groups = new Map<string, Item[]>();
  for (const item of open) groups.set(item.group, [...groups.get(item.group) ?? [], item]);
  const list = [...groups.values()].slice(0, 60).map((members) => ({ id: `feature_${randomUUID()}`, members }));
  const featureOf = new Map(list.flatMap((entry) => entry.members.map((member) => [member.id, entry.id] as const)));
  const needs = new Map(list.map((entry) => [entry.id, [...new Set(entry.members.flatMap((member) => member.dependsOn.map((id) => featureOf.get(id)).filter((id): id is string => Boolean(id) && id !== entry.id)))]]));
  const placed = new Set<string>();
  const ordered: Features = [];
  while (placed.size < list.length) {
    let next = list.find((entry) => !placed.has(entry.id) && needs.get(entry.id)!.every((id) => placed.has(id)));
    if (!next) {
      // What is left depends on itself: the first of it goes in without the needs that cannot be met.
      next = list.find((entry) => !placed.has(entry.id))!;
      needs.set(next.id, needs.get(next.id)!.filter((id) => placed.has(id)));
    }
    placed.add(next.id);
    ordered.push({
      id: next.id,
      title: next.members[0]!.title.slice(0, 120),
      summary: next.members.flatMap((member) => member.lines).join('\n').slice(0, 2_000),
      dependsOn: needs.get(next.id)!.slice(0, 30),
    });
  }
  return ordered;
}
