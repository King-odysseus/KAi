import type { ApiConnection } from './architect';
import type { AppSettings } from './domain';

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
    credentialId: settings.gatewayCredentialId ?? settings.directApi.credentialId,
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
  if (settings.localFirstHelperChoices.includes(key)) return saved;
  const connection = localFirstConnection(settings, surface, null);
  return connection ? { ...saved, ...connection } : saved;
}
