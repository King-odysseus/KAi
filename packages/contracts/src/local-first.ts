import type { ApiConnection } from './architect';
import type { AppSettings } from './domain';
import { directProviderPreset } from './direct-providers';

export type LocalFirstSurface = 'workspace' | 'lead' | 'studio' | 'learn' | 'crew';

/** The single default route table shared by every local-first surface. */
export const LOCAL_FIRST_POLICY: Readonly<Record<LocalFirstSurface, { model: 'gateway/coding' | 'gateway/general'; purpose: 'tools' | 'structured-output' }>> = {
  workspace: { model: 'gateway/coding', purpose: 'tools' },
  lead: { model: 'gateway/coding', purpose: 'tools' },
  studio: { model: 'gateway/general', purpose: 'structured-output' },
  learn: { model: 'gateway/general', purpose: 'structured-output' },
  crew: { model: 'gateway/coding', purpose: 'tools' },
};

/** A saved per-surface connection always wins; a local route is only a default for an unset role. */
export function localFirstConnection(
  settings: AppSettings,
  surface: LocalFirstSurface,
  saved: ApiConnection | null | undefined,
): ApiConnection | null {
  if (saved || !settings.localFirst || !settings.gatewayOwnHardware) return saved ?? null;
  const baseUrl = settings.gatewayAwayUrl ?? settings.gatewayHomeUrl
    ?? (settings.directApi.provider === 'openai-compatible' ? settings.directApi.baseUrl : null);
  if (!baseUrl) return null;
  return {
    provider: 'openai-compatible',
    baseUrl,
    // Never another provider's key: without a gateway credential of its own, it is the OpenAI-compatible one.
    credentialId: settings.gatewayCredentialId
      ?? (settings.directApi.provider === 'openai-compatible' ? settings.directApi.credentialId : directProviderPreset('openai-compatible').credentialId),
    model: LOCAL_FIRST_POLICY[surface].model,
  };
}

/** Returns a helper connection only while its profile still follows Local first. */
export function localFirstHelperConnection(
  settings: AppSettings,
  surface: 'studio' | 'learn',
): AppSettings['promptGuide'] | AppSettings['learningTutor'] {
  const key = surface === 'studio' ? 'promptGuide' : 'learningTutor';
  const saved = settings[key];
  if (settings.localFirstHelperChoices?.includes(key)) return saved;
  const connection = localFirstConnection(settings, surface, null);
  return connection ? { ...saved, ...connection } : saved;
}

/**
 * The settings as a Studio helper should see them. A copy: the store's own object must never pick up a default, or the
 * next save would record it as the person's choice.
 */
export function withStudioHelper(settings: AppSettings): AppSettings {
  return { ...settings, promptGuide: localFirstHelperConnection(settings, 'studio') as AppSettings['promptGuide'] };
}
