import { runsOnOwnHardware, type AgentCapability, type AppSettings, type BuildBrief, type BuildQuestion, type RoleTarget } from '@kai/contracts';
import { providerChoiceKey, workspaceProviders } from '../conversation-api-provider';
import { buildLeadModelInventory } from './lead-model-selection';

export interface CloudChoice {
  key: string;
  label: string;
  target: RoleTarget;
}

/** Who can do the cloud work: every ready provider that is not your own hardware, and every ready command-line agent. */
export function cloudChoices(settings: AppSettings, credentialIds: readonly string[], agents: readonly AgentCapability[]): CloudChoice[] {
  const inventory = buildLeadModelInventory({ settings, credentialIds, agents });
  const api = workspaceProviders(inventory.apiProviders, settings.directApi, null)
    .filter((item) => item.available)
    .flatMap((item): CloudChoice[] => [...new Set([item.defaultModel, ...item.models])].filter(Boolean).slice(0, 8).map((model) => ({
      key: `${providerChoiceKey(item)}:${model}`,
      label: `${item.label} · ${model}`,
      target: { execution: 'api', api: { provider: item.provider, credentialId: item.credentialId, ...(item.baseUrl ? { baseUrl: item.baseUrl } : {}), model } },
    })))
    .filter((choice) => !runsOnOwnHardware(choice.target, settings));
  // The provider in Settings comes first, because it is the one the person already works with.
  const preferred = `${settings.directApi.provider}:${settings.directApi.credentialId}`;
  api.sort((left, right) => Number(right.key.startsWith(`${preferred}:`)) - Number(left.key.startsWith(`${preferred}:`)));
  const cli = inventory.cliAgents.filter((item) => item.available)
    .map((item): CloudChoice => ({ key: `cli:${item.agent}`, label: `${item.label} (command line)`, target: { execution: 'cli', agent: item.agent } }));
  return [...api, ...cli];
}

export function cloudKey(target: RoleTarget | null): string {
  if (!target) return '';
  if (target.execution === 'cli') return `cli:${target.agent}`;
  return target.api ? `${providerChoiceKey({ provider: target.api.provider, credentialId: target.api.credentialId })}:${target.api.model ?? ''}` : '';
}

/** The answers as the message the Planner reads. Nothing is sent for a question left blank. */
export function answersText(questions: readonly BuildQuestion[], answers: Readonly<Record<number, string>>): string {
  return questions.flatMap((question, index) => {
    const answer = answers[index]?.trim();
    return answer ? [`${question.text}\n${answer}`] : [];
  }).join('\n\n');
}

const lines = (text: string): string[] => text.split('\n').map((item) => item.replace(/^\s*[-*]\s*/, '').trim()).filter(Boolean).slice(0, 20).map((item) => item.slice(0, 500));

export interface BriefDraft { title: string; building: string; included: string; excluded: string; works: string }

export const draftOfBrief = (brief: BuildBrief): BriefDraft => ({
  title: brief.title, building: brief.building, included: brief.included.join('\n'), excluded: brief.excluded.join('\n'), works: brief.works.join('\n'),
});

export const briefOfDraft = (draft: BriefDraft): BuildBrief => ({
  title: draft.title.trim().slice(0, 120),
  building: draft.building.trim().slice(0, 2_000),
  included: lines(draft.included),
  excluded: lines(draft.excluded),
  works: lines(draft.works),
});

/** Amounts offered for the most cloud help may cost in a build. Any other amount can be typed. */
const HELP_AMOUNTS = ['1', '3', '10', '25'];
export const OTHER_AMOUNT = 'other';
export const NO_LIMIT = 'none';

export function helpLimitOptions(current: string): Array<{ value: string; label: string; description?: string }> {
  const amounts = [...new Set([...HELP_AMOUNTS, ...(current === NO_LIMIT ? [] : [current])])].sort((left, right) => Number(left) - Number(right));
  return [
    ...amounts.map((value) => ({ value, label: `Help up to $${value}` })),
    { value: NO_LIMIT, label: 'No limit', description: 'Cloud help carries on as long as it is needed. A long build left running can cost a lot.' },
    { value: OTHER_AMOUNT, label: 'Other amount…' },
  ];
}

/** The chosen option as it is sent: null for no limit. */
export const limitValue = (choice: string): number | null => (choice === NO_LIMIT ? null : Number(choice));

/** A typed amount as it is kept, or null when it is not an amount of money. */
export function typedAmount(text: string): string | null {
  const value = text.trim().replace(/^\$/, '').replace(/,/g, '');
  return /^\d+(?:\.\d{1,2})?$/.test(value) ? String(Number(value)) : null;
}

/** A command-line agent other than Claude reports no cost, so a spending limit has nothing to count. */
export function limitCannotCount(role: { execution?: string; agent?: string } | null | undefined): boolean {
  return role?.execution === 'cli' && role.agent !== 'claude';
}
