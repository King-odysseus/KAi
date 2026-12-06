import type { ProviderModelCatalog } from '@kai/contracts';

/** How long a live list is reused. The gateway has its own limit for listing models; menus and runs ask often. */
export const MODEL_LIST_TTL_MS = 60_000;
/** After a failed ask the next one waits this long, growing with each failure in a row. */
export const MODEL_LIST_BACKOFF_MS: readonly number[] = [5_000, 10_000, 30_000, 60_000];

export interface ModelListFailure {
  status?: number;
  /** What the server's Retry-After asked for, in milliseconds. */
  retryAfterMs?: number;
}

interface Entry {
  catalog?: ProviderModelCatalog;
  at: number;
  /** Failures in a row; zero after a live answer. */
  failures: number;
  retryAt: number;
  pending?: Promise<ProviderModelCatalog>;
}

/** Retry-After as milliseconds: whole seconds, or an HTTP date. Undefined when absent or unreadable. */
export function retryAfterMs(header: string | null | undefined, now: number = Date.now()): number | undefined {
  if (!header) return undefined;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1_000, 10 * 60_000);
  const date = Date.parse(header);
  return Number.isNaN(date) ? undefined : Math.min(Math.max(date - now, 0), 10 * 60_000);
}

/**
 * Remembers each server's model list. One ask per server at a time (callers share it), a live answer reused for a
 * minute, and a failing server left alone for 5 s, 10 s, 30 s and then 60 s between tries, or as long as its Retry-After
 * says. A different address, provider or key name is a different server, so changing settings asks again at once.
 */
export class ModelListCache {
  private readonly entries = new Map<string, Entry>();

  constructor(private readonly now: () => number = Date.now) {}

  async get(
    key: string,
    load: (observe: (failure: ModelListFailure) => void) => Promise<ProviderModelCatalog>,
    options: { refresh?: boolean } = {},
  ): Promise<ProviderModelCatalog> {
    const entry = this.entries.get(key) ?? { at: 0, failures: 0, retryAt: 0 };
    this.entries.set(key, entry);
    if (entry.pending) return entry.pending;
    const now = this.now();
    if (!options.refresh) {
      if (entry.catalog?.source === 'live' && entry.failures === 0 && now - entry.at < MODEL_LIST_TTL_MS) return entry.catalog;
      if (entry.catalog && entry.failures > 0 && now < entry.retryAt) return entry.catalog;
    }
    let failure: ModelListFailure | undefined;
    entry.pending = load((observed) => { failure = observed; })
      .then((catalog) => {
        const done = this.now();
        entry.catalog = catalog;
        entry.at = done;
        if (catalog.source === 'live') {
          entry.failures = 0;
          entry.retryAt = 0;
        } else {
          entry.failures += 1;
          const wait = MODEL_LIST_BACKOFF_MS[Math.min(entry.failures - 1, MODEL_LIST_BACKOFF_MS.length - 1)]!;
          entry.retryAt = done + Math.max(wait, failure?.retryAfterMs ?? 0);
        }
        return catalog;
      })
      .finally(() => { entry.pending = undefined; });
    return entry.pending;
  }

  clear(): void {
    this.entries.clear();
  }
}
