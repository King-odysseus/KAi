import type { RoleTarget } from './architect';
import type { AppSettings } from './domain';
import { localFirstConnection } from './local-first';
import { modelHostOf } from './model-host';

/**
 * "Build with me" has two jobs, a Planner and a Worker, and one switch saying where their models run. These are the
 * rules behind the switch; see docs/desktop/BUILD_WITH_ME_PLAN.md, section 4.1.
 */
export const BUILD_MODES = ['own', 'own-with-cloud', 'cloud'] as const;
export type BuildMode = (typeof BUILD_MODES)[number];

export interface BuildRoles {
  planner: RoleTarget;
  worker: RoleTarget;
  /** Steps in after the Worker has failed a task twice. Null sets the task aside instead. */
  rescue: RoleTarget | null;
}

export type BuildChoice = { roles: BuildRoles } | { unavailable: string };

export interface BuildModels {
  settings: AppSettings;
  /** A model chosen for your own hardware, when it is not the gateway in Settings. */
  own?: RoleTarget | null;
  /** The cloud provider or command-line agent chosen for paid work. */
  cloud?: RoleTarget | null;
}

const NO_OWN = 'No model on your own hardware is set up. Add your gateway or a local model server in Settings.';
const NO_CLOUD = 'No cloud model is chosen. Pick a provider or a command-line agent.';

/** True only for a model that answers on this computer or on the person's own hardware. A command-line agent does not. */
export function runsOnOwnHardware(target: RoleTarget, settings: AppSettings): boolean {
  if (target.execution !== 'api' || !target.api) return false;
  const { provider } = target.api;
  const host = modelHostOf(target.api, settings);
  // A paid provider reached through an address on this computer is a relay to the cloud.
  if (host === 'this-computer') return provider === 'lmstudio' || provider === 'ollama' || provider === 'llamacpp' || provider === 'vllm';
  return host === 'own-hardware';
}

/** The own-hardware model to use: the one asked for, else the gateway, else a local server chosen in Settings. */
function ownTarget(input: BuildModels): RoleTarget | null {
  const { settings } = input;
  const gateway = localFirstConnection({ ...settings, localFirst: true }, 'workspace', null);
  const candidates: Array<RoleTarget | null | undefined> = [
    input.own,
    gateway ? { execution: 'api', api: gateway } : null,
    {
      execution: 'api',
      api: { provider: settings.directApi.provider, baseUrl: settings.directApi.baseUrl, credentialId: settings.directApi.credentialId, model: settings.directApi.model },
    },
  ];
  return candidates.find((target): target is RoleTarget => Boolean(target) && runsOnOwnHardware(target!, settings)) ?? null;
}

/** Whoever is asked for as the cloud model must really be one, so "cloud" never quietly means your own hardware. */
function cloudTarget(input: BuildModels): RoleTarget | null {
  return input.cloud && !runsOnOwnHardware(input.cloud, input.settings) ? input.cloud : null;
}

/**
 * Who plans, who builds and who rescues in a mode. "own" is a promise that nothing goes to a paid or outside service,
 * so it is built only from models that pass `runsOnOwnHardware`, whatever was chosen for cloud work.
 */
export function buildChoice(mode: BuildMode, input: BuildModels): BuildChoice {
  const own = ownTarget(input);
  const cloud = cloudTarget(input);
  if (mode === 'own') return own ? { roles: { planner: own, worker: own, rescue: null } } : { unavailable: NO_OWN };
  if (!cloud) return { unavailable: NO_CLOUD };
  if (mode === 'cloud') return { roles: { planner: cloud, worker: cloud, rescue: cloud } };
  return own ? { roles: { planner: cloud, worker: own, rescue: cloud } } : { unavailable: NO_OWN };
}

/** The mode a new conversation starts in: both together when both are set up, otherwise whichever there is. */
export function defaultBuildMode(input: BuildModels): BuildMode {
  const own = ownTarget(input) !== null;
  if (own && cloudTarget(input)) return 'own-with-cloud';
  return own ? 'own' : 'cloud';
}
