import type { AppSettings, GatewayFeedbackInput, GatewayFeedbackResult } from '@kai/contracts';
import { resolveGatewayAddress } from './gateway-address';
import { visionConnection } from './vision-route';

const TIMEOUT_MS = 15_000;

/**
 * Tells the person's gateway whether a finished answer was any good. Sent once and never retried: feedback is a nicety,
 * so anything but a clear refusal is dropped without bothering anyone.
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
    if (!connection) return { state: 'ignored' };
    const apiKey = await getKey(connection.credentialId);
    if (!apiKey) return { state: 'ignored' };
    const address = await (options.resolveAddress ?? resolveGatewayAddress)(connection, settings, apiKey);
    const response = await (options.fetch ?? fetch)(feedbackUrl(address.baseUrl), {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ request_id: input.requestId, good: input.good, ...(input.note ? { note: input.note } : {}) }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const body = await response.json().catch(() => null) as { outcome?: unknown; error?: unknown; detail?: unknown } | null;
    if (response.ok) return { state: 'recorded', outcome: body?.outcome === 'bad' ? 'bad' : body?.outcome === 'good' ? 'good' : input.good ? 'good' : 'bad' };
    if (response.status !== 409) return { state: 'ignored' };
    const error = body?.error && typeof body.error === 'object' ? (body.error as { message?: unknown }).message : body?.error ?? body?.detail;
    return { state: 'refused', message: (typeof error === 'string' && error ? error : 'The gateway would not record this.').slice(0, 300) };
  } catch {
    return { state: 'ignored' };
  }
}

export function feedbackUrl(baseUrl: string): string {
  const clean = baseUrl.replace(/\/+$/, '').replace(/\/chat\/completions$/i, '');
  return `${/\/v1$/i.test(clean) ? clean : `${clean}/v1`}/gateway/feedback`;
}
