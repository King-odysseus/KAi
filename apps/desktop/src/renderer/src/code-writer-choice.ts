import type { AgentId, ApiConnection, CodeWriterChoice, CodeWriterTarget } from '@kai/contracts';
import type { LeadApiProviderChoice, LeadCliAgentChoice } from './components/lead-model-selection';
import { providerChoiceKey } from './conversation-api-provider';

export const CODE_WRITER_KEY = 'kai.codeWriter.v1';

/** The writer a new chat starts with: the one last chosen, or none. */
export function loadLastCodeWriter(): string {
  try { return window.localStorage.getItem(CODE_WRITER_KEY) ?? ''; } catch { return ''; }
}

export interface WriterOption { value: string; label: string; triggerLabel: string; description?: string; disabled?: boolean }

/** A choice is stored as who writes, then `|` and the model when it is not that one's default. */
export const writerKeyOf = (value: string): string => value.split('|')[0]!;
const writerModelOf = (value: string): string => value.split('|').slice(1).join('|');
const cliKey = (agent: AgentId): string => `cli:${agent}`;

/** The person's own gateway: the one OpenAI-compatible connection that counts as local. */
const isOwnGateway = (choice: LeadApiProviderChoice): boolean => choice.provider === 'openai-compatible' && choice.tier === 'Local';
const nameOf = (choice: LeadApiProviderChoice): string => isOwnGateway(choice) ? 'My gateway' : choice.label;
/** The own gateway first, then other models on the person's machine, then paid ones. */
const rank = (choice: LeadApiProviderChoice): number => isOwnGateway(choice) ? 0 : choice.tier === 'Local' ? 1 : 2;
const ordered = (providers: readonly LeadApiProviderChoice[]): LeadApiProviderChoice[] =>
  [...providers].sort((left, right) => rank(left) - rank(right) || left.label.localeCompare(right.label));

export function writerTarget(choice: LeadApiProviderChoice, model = ''): CodeWriterTarget {
  const chosen = model || choice.defaultModel;
  const connection: ApiConnection = {
    provider: choice.provider,
    credentialId: choice.credentialId,
    ...(choice.baseUrl ? { baseUrl: choice.baseUrl } : {}),
    ...(chosen ? { model: chosen } : {}),
  };
  return { connection, label: model ? `${nameOf(choice)} (${model})` : nameOf(choice) };
}

const cliTarget = (choice: LeadCliAgentChoice, model: string): CodeWriterTarget =>
  ({ agent: choice.agent, ...(model ? { model } : {}), label: model ? `${choice.label} (${model})` : choice.label });

/** Everything that can write code here: the person's own models, then command-line agents, then cloud APIs. */
export function writerOptions(providers: readonly LeadApiProviderChoice[], agents: readonly LeadCliAgentChoice[] = []): WriterOption[] {
  const api = (item: LeadApiProviderChoice): WriterOption => ({
    value: providerChoiceKey(item),
    label: nameOf(item),
    triggerLabel: `Writer: ${nameOf(item)}`,
    description: !item.available ? item.unavailableReason ?? 'Not available right now' : `${item.defaultModel || 'Default model'}${item.tier === 'Local' ? ' · yours, no usage' : ' · cloud API, paid'}`,
    disabled: !item.available,
  });
  const sorted = ordered(providers);
  return [
    { value: '', label: 'Off', triggerLabel: 'Writer: off', description: 'The model you chat with writes the code itself.' },
    ...sorted.filter((item) => item.tier === 'Local').map(api),
    ...agents.map((item) => ({
      value: cliKey(item.agent),
      label: /\bCLI$/.test(item.label) ? item.label : `${item.label} (CLI)`,
      triggerLabel: `Writer: ${item.label}`,
      description: item.available ? 'Command-line agent · uses its own sign-in and plan' : item.unavailableReason ?? 'Not available right now',
      disabled: !item.available,
    })),
    ...sorted.filter((item) => item.tier !== 'Local').map(api),
  ];
}

/** The models the chosen writer can be asked for. Empty when there is nothing to choose between. */
export function writerModelOptions(providers: readonly LeadApiProviderChoice[], agents: readonly LeadCliAgentChoice[], value: string): WriterOption[] {
  const key = writerKeyOf(value);
  const agent = agents.find((item) => cliKey(item.agent) === key);
  const provider = providers.find((item) => providerChoiceKey(item) === key);
  const models = (agent?.models ?? provider?.models ?? []).filter((model) => model && model !== provider?.defaultModel);
  if (models.length === 0) return [];
  const usual = provider?.defaultModel || 'Default model';
  return [
    { value: key, label: usual, triggerLabel: usual },
    ...models.map((model) => ({ value: `${key}|${model}`, label: model, triggerLabel: model })),
  ];
}

/**
 * What a chat run is told about the code writer. With one chosen, writing goes to it. With none, the person's own model
 * is still mentioned, so "use the gateway to write this" works for a single message. The backup is only ever offered.
 */
export function codeWriterFor(providers: readonly LeadApiProviderChoice[], value: string, agents: readonly LeadCliAgentChoice[] = []): CodeWriterChoice | undefined {
  const key = writerKeyOf(value);
  const model = writerModelOf(value);
  const agent = key ? agents.find((item) => cliKey(item.agent) === key) : undefined;
  const chosen = key ? providers.find((item) => providerChoiceKey(item) === key) : undefined;
  const own = key ? undefined : ordered(providers).find((item) => item.tier === 'Local' && item.available && Boolean(item.defaultModel));
  const writer = chosen ?? own;
  const target = agent ? cliTarget(agent, model) : writer ? writerTarget(writer, chosen ? model : '') : undefined;
  if (!target) return undefined;
  const paid = providers.filter((item) => item !== writer && item.tier === 'Paid API' && item.available && Boolean(item.defaultModel));
  const backup = paid.find((item) => item.provider === 'deepseek') ?? paid[0];
  return { mode: key ? 'on' : 'available', target, ...(backup ? { backup: writerTarget(backup) } : {}) };
}
