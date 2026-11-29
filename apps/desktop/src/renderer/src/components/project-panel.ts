import type { ProjectFeature, ProjectFeaturesInput, ProjectStart, ProjectView } from '@kai/contracts';

export type EditableFeature = Omit<ProjectFeature, 'id' | 'state' | 'note' | 'commits' | 'costUsd' | 'startedAt' | 'finishedAt'> & { id?: string };

export function parseProjectAmount(text: string): number | null | undefined {
  const value = text.trim();
  if (!value) return null;
  const amount = Number(value);
  return Number.isFinite(amount) && amount >= 0 ? amount : undefined;
}

export function moveFeature<T>(features: T[], index: number, offset: -1 | 1): T[] {
  const target = index + offset;
  if (index < 0 || index >= features.length || target < 0 || target >= features.length) return features;
  const moved = [...features];
  [moved[index], moved[target]] = [moved[target]!, moved[index]!];
  return moved;
}

export function startDisabledReason(view: ProjectView, folder: ProjectStart | null, features: EditableFeature[], unsaved: boolean): string | null {
  if (view.run?.state === 'running' || view.run?.state === 'waiting') return null;
  if (unsaved) return 'Save or discard the list first.';
  if (folder?.state !== 'ready') return 'Set up the folder first.';
  const states = features.map((feature) => view.plan.features.find((item) => item.id === feature.id)?.state);
  // A feature with no state yet is new, and so ready once the list is saved.
  if (states.some((state) => !state || state === 'planned' || state === 'building')) return null;
  return states.includes('set-aside') ? 'Answer the question that is waiting first.' : 'There is nothing to build.';
}

export function projectFeatureInput(features: EditableFeature[]): ProjectFeaturesInput['features'] {
  return features.map(({ id, ...feature }) => ({ ...(id ? { id } : {}), ...feature }));
}
