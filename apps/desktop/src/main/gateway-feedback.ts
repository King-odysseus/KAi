import type { AppSettings, GatewayFeedbackInput, GatewayFeedbackResult } from '@kai/contracts';
import { resolveGatewayAddress } from './gateway-address';
import { visionConnection } from './vision-route';

const TIMEOUT_MS = 15_000;

/**
 * Tells the person's gateway whether a finished answer was any good. Sent once and never retried: feedback is a nicety,
 * so only a clear refusal is raised; anything else comes back with a short reason it was not saved.
 */
export async function sendGatewayFeedback(
  input: GatewayFeedbackInput,
  settings: AppSettings,
  getKey: (credentialId: string) => Promise<string | undefined>,
  options: { fetch?: typeof fetch; resolveAddress?: typeof resolveGatewayAddress } = {},
): Promise<GatewayFeedbackResult> {
  try {
    // The same address and key as the gateway profile that serves every route on it.
    const connection = visionConnection(settings);
    if (!connection) return notSaved('no gateway of your own is set up.');
    const apiKey = await getKey(connection.credentialId);
    if (!apiKey) return notSaved('no gateway key is saved.');
    const address = await (options.resolveAddress ?? resolveGatewayAddress)(connection, settings, apiKey);
    const response = await (options.fetch ?? fetch)(feedbackUrl(address.baseUrl), {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ request_id: input.requestId, good: input.good, ...(input.note ? { note: input.note } : {}) }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const body = await response.json().catch(() => null) as { outcome?: unknown; error?: unknown; detail?: unknown } | null;
    if (response.ok) return { state: 'recorded', outcome: body?.outcome === 'bad' ? 'bad' : body?.outcome === 'good' ? 'good' : input.good ? 'good' : 'bad' };
    const error = body?.error && typeof body.error === 'object' ? (body.error as { message?: unknown }).message : body?.error ?? body?.detail;
    if (response.status === 404) {
      // The gateway's own 404 names the run; any other one means the address does not serve this route at all.
      return typeof error === 'string' && /no such run/i.test(error)
        ? notSaved('the gateway has no record of this run. Is “Learn from good runs” on?', 404)
        : notSaved(`the ${address.label} gateway address has no feedback route.`, 404);
    }
    if (response.status !== 409) return notSaved(`the gateway answered ${response.status}.`, response.status);
    return { state: 'refused', message: (typeof error === 'string' && error ? error : 'The gateway would not record this.').slice(0, 300) };
  } catch {
    return notSaved('the gateway could not be reached.');
  }
}

function notSaved(why: string, status?: number): GatewayFeedbackResult {
  return { state: 'ignored', reason: `Not saved: ${why}`, ...(status ? { status } : {}) };
}

export function feedbackUrl(baseUrl: string): string {
  const clean = baseUrl.replace(/\/+$/, '').replace(/\/chat\/completions$/i, '');
  return `${/\/v1$/i.test(clean) ? clean : `${clean}/v1`}/gateway/feedback`;
}
