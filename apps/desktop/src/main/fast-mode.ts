import type { AppSettings } from '@kai/contracts';

type FastModeSettings = Pick<AppSettings, 'fastMode' | 'fastModel'>;

/** True when fast mode is on and a fast model has been chosen (so there is something to override with). */
export function fastModeActive(settings: FastModeSettings): boolean {
  return Boolean(settings.fastMode && settings.fastModel);
}

/**
 * The model a run should use: the chosen fast model when fast mode is active, otherwise the requested model unchanged.
 * Never invents a model — if fast mode is on but no fast model is set, the requested model stands.
 */
export function resolveFastModel(settings: FastModeSettings, requestedModel: string | undefined): string | undefined {
  return fastModeActive(settings) ? settings.fastModel ?? requestedModel : requestedModel;
}