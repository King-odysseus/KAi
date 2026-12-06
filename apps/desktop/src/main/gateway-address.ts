import { LOCAL_PROVIDER_PLACEHOLDER_KEY, modelHostOf, type ApiConnection, type AppSettings } from '@kai/contracts';

export interface GatewayAddress {
  baseUrl: string;
  label: 'home' | 'away' | 'direct';
  statusRoot?: string;
}

/** How long a home check is trusted. Every run and helper step asks for the address, and each ask used to be two requests. */
const HOME_CHECK_TTL_MS = 60_000;
/** A failed check is repeated sooner, so coming home is noticed, but not on every step. */
const HOME_CHECK_FAILED_TTL_MS = 15_000;

interface HomeCheck { at: number; ttl: number; address: GatewayAddress; }
const checked = new Map<string, HomeCheck>();
const inFlight = new Map<string, Promise<GatewayAddress>>();
/** Home addresses that have already answered as the gateway. A key is only ever sent to one of these. */
const verified = new Set<string>();

/** For tests, and for a settings change that should be looked at again at once. */
export function resetGatewayAddressCache(): void {
  checked.clear();
  inFlight.clear();
  verified.clear();
}

/** Prefer the Mac gateway at home; use the configured relay when home cannot be reached. */
export async function resolveGatewayAddress(
  connection: ApiConnection,
  settings: AppSettings,
  apiKey?: string,
): Promise<GatewayAddress> {
  const ownHardware = connection.provider === 'openai-compatible' && modelHostOf(connection, settings) === 'own-hardware';
  const configured = ownHardware
    ? settings.gatewayAwayUrl ?? (settings.directApi.provider === 'openai-compatible' ? settings.directApi.baseUrl : connection.baseUrl ?? settings.directApi.baseUrl)
    : connection.baseUrl ?? settings.directApi.baseUrl;
  const homeBase = settings.gatewayHomeUrl?.replace(/\/+$/, '');
  if (!ownHardware) {
    return { baseUrl: configured, label: 'direct' };
  }
  if (!homeBase) return { baseUrl: configured, label: 'away' };
  if (!/\/v1$/i.test(homeBase) || /:1234(?:\/|$)/.test(homeBase)) return { baseUrl: configured, label: 'away' };
  const key = `${homeBase}|${configured}`;
  const recent = checked.get(key);
  if (recent && Date.now() - recent.at < recent.ttl) return recent.address;
  const pending = inFlight.get(key);
  if (pending) return pending;
  const started = checkHome(homeBase, configured, apiKey)
    .then((address) => {
      checked.set(key, { at: Date.now(), ttl: address.label === 'home' ? HOME_CHECK_TTL_MS : HOME_CHECK_FAILED_TTL_MS, address });
      return address;
    })
    .finally(() => { inFlight.delete(key); });
  inFlight.set(key, started);
  return started;
}

async function checkHome(homeBase: string, configured: string, apiKey: string | undefined): Promise<GatewayAddress> {
  const statusRoot = homeBase.replace(/\/v1$/i, '');
  // The first contact with an address is made without the key: the gateway's own "credentials were not provided" answer
  // is what proves it is the gateway, and the key must not go to any other server. Once an address has answered that
  // way, later checks send the key, so they are not a stream of refused requests in the gateway's log.
  const withKey = verified.has(homeBase) && Boolean(apiKey) && apiKey !== LOCAL_PROVIDER_PLACEHOLDER_KEY;
  const headers: Record<string, string> = withKey ? { Authorization: `Bearer ${apiKey}` } : {};
  try {
    const response = await fetch(`${homeBase}/models`, {
      method: 'GET',
      redirect: 'manual',
      headers,
      signal: AbortSignal.timeout(1_500),
    });
    const body = await response.text();
    const isGatewayAuthChallenge = response.status === 401 && /authentication credentials were not provided/i.test(body);
    // An address that has already answered as the gateway needs no proof again; its answer to a keyed ask is enough.
    const isGatewayModelList = response.ok && (withKey || /gateway\/(?:coding|general|vision|research)/i.test(body));
    if ((!response.url || response.url === `${homeBase}/models`) && (isGatewayAuthChallenge || isGatewayModelList)) {
      const queueCheck = await fetch(`${statusRoot}/api/routing/queue/`, {
        method: 'GET',
        redirect: 'manual',
        headers,
        signal: AbortSignal.timeout(1_500),
      });
      const queueBody = await queueCheck.text();
      const hasStatusRoutes = (queueCheck.status === 401 && /authentication credentials were not provided/i.test(queueBody)) || (withKey && queueCheck.ok);
      verified.add(homeBase);
      return { baseUrl: homeBase, label: 'home', ...(hasStatusRoutes ? { statusRoot } : {}) };
    }
  } catch { /* A home health-check failure falls through to the existing relay. */ }
  return { baseUrl: configured, label: 'away' };
}
