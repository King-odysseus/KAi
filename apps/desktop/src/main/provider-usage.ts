import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import type { ProviderUsageSnapshot, ProviderUsageWindow } from '@kai/contracts';
import { WARNING_RATIO } from './usage-budget';

const BALANCE_TIMEOUT_MS = 10_000;
const SESSION_DAY_FOLDERS = 7;

/** Where readings go when the main process has a store; runs report without holding a reference to it. */
type ProviderUsageSink = (partial: Omit<ProviderUsageSnapshot, 'level'>) => void;

let providerUsageSink: ProviderUsageSink | undefined;

/** Installs the process-wide sink, or removes it with undefined. */
export function setProviderUsageSink(fn: ProviderUsageSink | undefined): void {
  providerUsageSink = fn;
}

/** Hands one reading (full snapshots are fine; the level is recomputed) to the sink. Never throws. */
export function reportProviderUsage(partial: Omit<ProviderUsageSnapshot, 'level'>): void {
  try {
    providerUsageSink?.(partial);
  } catch {
    // A broken sink must not break the run that reported to it.
  }
}

/** The worst window decides. A spent balance is an overrun too, whatever the windows say. */
export function usageLevel(windows: ProviderUsageWindow[], balance?: { amount: number; currency: string }): ProviderUsageSnapshot['level'] {
  let worst = 0;
  for (const window of windows) {
    // A window whose reset already passed has reopened, so it counts as nothing.
    if (window.resetPassed) continue;
    let share: number;
    if (typeof window.usedPercent === 'number') share = window.usedPercent / 100;
    else if (typeof window.limit === 'number' && typeof window.remaining === 'number' && window.limit > 0)
      share = (window.limit - window.remaining) / window.limit;
    else continue;
    worst = Math.max(worst, share);
  }
  if (worst >= 1) return 'exceeded';
  if (worst >= WARNING_RATIO) return 'warning';
  if (balance && balance.amount <= 0) return 'exceeded';
  return 'ok';
}

/** Codex labels its windows by length in minutes; anything else is shown in hours or minutes. */
function codexWindowLabel(minutes: number): string {
  if (minutes === 300) return '5h';
  if (minutes === 10080) return 'Week';
  if (minutes === 1440) return 'Day';
  return minutes % 60 === 0 ? `${minutes / 60}h` : `${minutes}m`;
}

function codexWindow(id: string, value: unknown): ProviderUsageWindow | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  if (typeof raw.used_percent !== 'number' || !Number.isFinite(raw.used_percent)) return null;
  const window: ProviderUsageWindow = {
    id,
    label: id,
    usedPercent: Math.min(Math.max(raw.used_percent, 0), 100),
    unit: 'percent',
  };
  if (typeof raw.window_minutes === 'number' && raw.window_minutes > 0) window.label = codexWindowLabel(raw.window_minutes);
  if (typeof raw.resets_at === 'number' && Number.isFinite(raw.resets_at)) window.resetsAt = raw.resets_at * 1000;
  return window;
}

/** Reads Codex's `rate_limits` object (from `status` or session logs) into a snapshot, or null when unreadable. */
export function parseCodexRateLimits(rateLimits: unknown, observedAt: number): ProviderUsageSnapshot | null {
  if (!rateLimits || typeof rateLimits !== 'object') return null;
  const raw = rateLimits as Record<string, unknown>;
  const windows = [codexWindow('primary', raw.primary), codexWindow('secondary', raw.secondary)].filter(
    (window): window is ProviderUsageWindow => window !== null,
  );
  if (windows.length === 0) return null;
  return { key: 'cli:codex', source: 'cli', label: 'Codex', windows, observedAt, level: usageLevel(windows) };
}

/** Where Codex writes its session rollouts, unless CODEX_HOME points elsewhere. */
export function codexSessionsRoot(env: NodeJS.ProcessEnv = process.env): string {
  return `${env.CODEX_HOME || path.join(os.homedir(), '.codex')}/sessions`;
}

async function listRolloutFiles(sessionsRoot: string): Promise<string[]> {
  const out: string[] = [];
  // Codex nests rollouts as sessions/YYYY/MM/DD/rollout-*.jsonl. Walk the last 7 days, newest first.
  const today = new Date();
  for (let back = 0; back < SESSION_DAY_FOLDERS; back += 1) {
    const day = new Date(today.getFullYear(), today.getMonth(), today.getDate() - back);
    const iso = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;
    const dir = path.join(sessionsRoot, iso.slice(0, 4), iso.slice(5, 7), iso.slice(8, 10));
    try {
      for (const entry of await fs.readdir(dir)) {
        if (entry.startsWith('rollout-') && entry.endsWith('.jsonl')) out.push(path.join(dir, entry));
      }
    } catch {
      // A folder that cannot be read holds no rollouts.
    }
  }
  return out;
}

function readLastRateLimits(text: string): Record<string, unknown> | null {
  let found: Record<string, unknown> | null = null;
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (!parsed || typeof parsed !== 'object') continue;
    const payload = (parsed as Record<string, unknown>).payload;
    if (!payload || typeof payload !== 'object') continue;
    const limits = (payload as Record<string, unknown>).rate_limits;
    if (limits && typeof limits === 'object') found = limits as Record<string, unknown>;
  }
  return found;
}

/** Reads the newest rate-limit reading from a Codex session log, matched by thread id or taken from the newest file. */
export async function readCodexSessionUsage(sessionsRoot: string, threadId?: string): Promise<ProviderUsageSnapshot | null> {
  try {
    const files = await listRolloutFiles(sessionsRoot);
    if (files.length === 0) return null;
    const withMtimes: Array<{ file: string; mtimeMs: number }> = [];
    for (const file of files) {
      try {
        const stat = await fs.stat(file);
        withMtimes.push({ file, mtimeMs: stat.mtimeMs });
      } catch {
        // A vanished file cannot hold a reading.
      }
    }
    withMtimes.sort((a, b) => b.mtimeMs - a.mtimeMs);
    const chosen = threadId ? withMtimes.find((entry) => entry.file.includes(threadId)) ?? withMtimes[0] : withMtimes[0];
    if (!chosen) return null;
    const text = await fs.readFile(chosen.file, 'utf8');
    const limits = readLastRateLimits(text);
    if (!limits) return null;
    return parseCodexRateLimits(limits, chosen.mtimeMs);
  } catch {
    return null;
  }
}

const CLAUDE_RATE_TYPES: Record<string, string> = {
  five_hour: '5h',
  seven_day: 'Week',
  seven_day_opus: 'Week (Opus)',
  seven_day_sonnet: 'Week (Sonnet)',
};

function claudeResetsAt(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value < 1e12 ? value * 1000 : value;
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

/** One window from the unifiedWindows object: a fraction or percent utilization, an ISO, seconds or ms reset. */
function claudeUnifiedWindow(key: string, entry: unknown): ProviderUsageWindow | null {
  if (!entry || typeof entry !== 'object') return null;
  const raw = entry as Record<string, unknown>;
  const window: ProviderUsageWindow = { id: key, label: CLAUDE_RATE_TYPES[key] ?? key, unit: 'percent' };
  if (typeof raw.utilization === 'number' && Number.isFinite(raw.utilization)) {
    window.usedPercent = Math.min(Math.max(raw.utilization <= 1 ? raw.utilization * 100 : raw.utilization, 0), 100);
  } else if (raw.status === 'rejected') {
    window.usedPercent = 100;
  }
  const resets = claudeResetsAt(raw.resetsAt ?? raw.resets_at);
  if (resets !== undefined) window.resetsAt = resets;
  return window;
}

/** Reads Claude CLI's `rate_limit_event` stream line into a snapshot, or null when it is not one.
 * The real events carry a unifiedWindows object with one entry per window; without it there is one window. */
export function parseClaudeRateLimitEvent(value: unknown, observedAt: number): ProviderUsageSnapshot | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  if (raw.type !== 'rate_limit_event') return null;
  const info = raw.rate_limit_info;
  if (!info || typeof info !== 'object') return null;
  const inner = info as Record<string, unknown>;

  let windows: ProviderUsageWindow[];
  const unified = inner.unifiedWindows;
  if (unified && typeof unified === 'object' && !Array.isArray(unified)) {
    windows = Object.entries(unified as Record<string, unknown>)
      .map(([key, entry]) => claudeUnifiedWindow(key, entry))
      .filter((window): window is ProviderUsageWindow => window !== null);
  } else {
    const id = typeof inner.rateLimitType === 'string' ? inner.rateLimitType : typeof inner.rate_limit_type === 'string' ? inner.rate_limit_type : '';
    const window: ProviderUsageWindow = { id: id || 'unknown', label: CLAUDE_RATE_TYPES[id] ?? id, unit: 'percent' };
    if (typeof inner.utilization === 'number' && Number.isFinite(inner.utilization)) {
      window.usedPercent = Math.min(Math.max(inner.utilization <= 1 ? inner.utilization * 100 : inner.utilization, 0), 100);
    } else if (inner.status === 'rejected') {
      window.usedPercent = 100;
    }
    const resets = claudeResetsAt(inner.resetsAt ?? inner.resets_at);
    if (resets !== undefined) window.resetsAt = resets;
    windows = [window];
  }

  return { key: 'cli:claude', source: 'cli', label: 'Claude Code', windows, observedAt, level: usageLevel(windows) };
}

/** Reads "6m0s", "1h2m3.5s", "120ms", "1s" into milliseconds. Null when it does not parse. */
function parseDurationMs(value: string): number | null {
  const units: Record<string, number> = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 };
  const parts = value.trim().match(/(\d+(?:\.\d+)?)(ms|s|m|h|d)/g);
  if (!parts || parts.join('').replace(/\s/g, '') !== value.trim()) return null;
  let total = 0;
  for (const part of parts) {
    const match = /^(\d+(?:\.\d+)?)(ms|s|m|h|d)$/.exec(part);
    if (!match) return null;
    total += Number(match[1]) * units[match[2]];
  }
  return total;
}

function headerNumber(headers: Headers, name: string): number | undefined {
  const raw = headers.get(name);
  if (raw === null) return undefined;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/** Turns Anthropic and OpenAI rate-limit response headers into a snapshot, or null when neither shape is present. */
export function parseRateLimitHeaders(headers: Headers, provider: string, label: string, observedAt: number): ProviderUsageSnapshot | null {
  const windows: ProviderUsageWindow[] = [];
  const anthropicKinds: Array<[string, string, 'requests' | 'tokens']> = [
    ['requests', 'Requests', 'requests'],
    ['tokens', 'Tokens', 'tokens'],
    ['input-tokens', 'Input tokens', 'tokens'],
    ['output-tokens', 'Output tokens', 'tokens'],
  ];
  for (const [kind, windowLabel, unit] of anthropicKinds) {
    const limit = headerNumber(headers, `anthropic-ratelimit-${kind}-limit`);
    const remaining = headerNumber(headers, `anthropic-ratelimit-${kind}-remaining`);
    if (typeof limit !== 'number' && typeof remaining !== 'number') continue;
    const window: ProviderUsageWindow = { id: kind, label: windowLabel, unit };
    if (typeof limit === 'number') window.limit = limit;
    if (typeof remaining === 'number') window.remaining = remaining;
    if (typeof limit === 'number' && typeof remaining === 'number' && limit > 0) {
      window.usedPercent = Math.min(Math.max(((limit - remaining) / limit) * 100, 0), 100);
    }
    const reset = headers.get(`anthropic-ratelimit-${kind}-reset`);
    if (reset) {
      const parsed = Date.parse(reset);
      if (Number.isFinite(parsed)) window.resetsAt = parsed;
    }
    windows.push(window);
  }
  const openAiKinds: Array<[string, string, 'requests' | 'tokens']> = [
    ['requests', 'Requests', 'requests'],
    ['tokens', 'Tokens', 'tokens'],
  ];
  for (const [kind, windowLabel, unit] of openAiKinds) {
    const limit = headerNumber(headers, `x-ratelimit-limit-${kind}`);
    const remaining = headerNumber(headers, `x-ratelimit-remaining-${kind}`);
    if (typeof limit !== 'number' && typeof remaining !== 'number') continue;
    const window: ProviderUsageWindow = { id: kind, label: windowLabel, unit };
    if (typeof limit === 'number') window.limit = limit;
    if (typeof remaining === 'number') window.remaining = remaining;
    if (typeof limit === 'number' && typeof remaining === 'number' && limit > 0) {
      window.usedPercent = Math.min(Math.max(((limit - remaining) / limit) * 100, 0), 100);
    }
    const reset = headers.get(`x-ratelimit-reset-${kind}`);
    if (reset) {
      const durationMs = parseDurationMs(reset);
      if (durationMs !== null) window.resetsAt = observedAt + durationMs;
    }
    windows.push(window);
  }
  if (windows.length === 0) return null;
  return { key: `api:${provider}`, source: 'api', label, windows, observedAt, level: usageLevel(windows) };
}

export interface ProviderBalance {
  amount: number;
  currency: string;
}

/** DeepSeek's balance endpoint. Amounts arrive as strings; the USD entry is preferred when present. */
export async function fetchDeepSeekBalance(apiKey: string, fetchImpl: typeof fetch): Promise<ProviderBalance | null> {
  try {
    const response = await fetchImpl('https://api.deepseek.com/user/balance', {
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(BALANCE_TIMEOUT_MS),
    });
    if (!response.ok) return null;
    const body = (await response.json()) as { balance_infos?: Array<{ currency?: unknown; total_balance?: unknown }> };
    const infos = Array.isArray(body.balance_infos) ? body.balance_infos : [];
    const chosen = infos.find((info) => info && info.currency === 'USD') ?? infos[0];
    if (!chosen || typeof chosen.total_balance !== 'string') return null;
    const amount = Number(chosen.total_balance);
    if (!Number.isFinite(amount)) return null;
    return { amount, currency: typeof chosen.currency === 'string' ? chosen.currency : 'CNY' };
  } catch {
    return null;
  }
}

/** OpenRouter's key endpoint. A key with no limit (null) has no balance to report. */
export async function fetchOpenRouterBalance(apiKey: string, fetchImpl: typeof fetch): Promise<ProviderBalance | null> {
  try {
    const response = await fetchImpl('https://openrouter.ai/api/v1/key', {
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(BALANCE_TIMEOUT_MS),
    });
    if (!response.ok) return null;
    const body = (await response.json()) as { data?: { limit_remaining?: unknown } };
    const remaining = body.data?.limit_remaining;
    if (typeof remaining !== 'number' || !Number.isFinite(remaining)) return null;
    return { amount: remaining, currency: 'USD' };
  } catch {
    return null;
  }
}

/** Which balance endpoint a configured base URL belongs to, or null for anything else. */
export function balanceProviderFor(baseUrl: string): 'deepseek' | 'openrouter' | null {
  try {
    const host = new URL(baseUrl).hostname.toLowerCase();
    if (host === 'api.deepseek.com') return 'deepseek';
    if (host === 'openrouter.ai') return 'openrouter';
    return null;
  } catch {
    return null;
  }
}

/**
 * Keeps the last reading per agent on disk. Windows merge by id so a CLI that reports one window per event
 * accumulates its full set. Listings flag windows whose reset has passed: the window has reopened, so their
 * share reads 0 and they show the moment the window reopens instead.
 */
export class ProviderUsageStore {
  private snapshots: ProviderUsageSnapshot[] = [];
  private loading: Promise<void> | undefined;
  private writeQueue: Promise<void> = Promise.resolve();
  private readonly listeners = new Set<(snapshots: ProviderUsageSnapshot[]) => void>();

  constructor(
    private readonly filePath: string,
    private readonly now: () => number = () => Date.now(),
  ) {}

  /** Reads the file once. Every caller shares the same read, so two early readings cannot overwrite each other. */
  load(): Promise<void> {
    this.loading ??= this.readFile();
    return this.loading;
  }

  private async readFile(): Promise<void> {
    try {
      const parsed = JSON.parse(await fs.readFile(this.filePath, 'utf8')) as unknown;
      if (Array.isArray(parsed)) {
        this.snapshots = parsed.filter(
          (entry): entry is ProviderUsageSnapshot => Boolean(entry) && typeof entry === 'object' && typeof (entry as ProviderUsageSnapshot).key === 'string',
        );
      }
    } catch {
      // Missing or corrupt file: start empty.
    }
  }

  async record(partial: Omit<ProviderUsageSnapshot, 'level'>): Promise<void> {
    await this.load();
    const existing = this.snapshots.find((snapshot) => snapshot.key === partial.key);
    const windows = existing ? [...existing.windows] : [];
    for (const incoming of partial.windows) {
      const at = windows.findIndex((window) => window.id === incoming.id);
      if (at >= 0) windows[at] = incoming;
      else windows.push(incoming);
    }
    const balance = partial.balance ?? existing?.balance;
    const merged: ProviderUsageSnapshot = { ...partial, windows, observedAt: this.now(), level: usageLevel(windows, balance) };
    if (balance) merged.balance = balance;
    const rest = this.snapshots.filter((snapshot) => snapshot.key !== partial.key);
    this.snapshots = [...rest, merged];
    this.notify();
    this.writeQueue = this.writeQueue.then(() => this.persist()).catch(() => undefined);
    await this.writeQueue;
  }

  /** Snapshots sorted by label. A window whose reset passed is kept and flagged resetPassed, so the UI can
   * still show when the window reopens; nothing is dropped here. */
  list(): ProviderUsageSnapshot[] {
    const now = this.now();
    return this.snapshots
      .map((snapshot) => {
        const windows = snapshot.windows.map((window) => {
          if (typeof window.resetsAt !== 'number' || window.resetsAt > now) return window;
          if (window.resetPassed) return window;
          const passed: ProviderUsageWindow = { ...window, resetPassed: true, resetsAt: window.resetsAt };
          if (typeof passed.usedPercent === 'number') passed.usedPercent = 0;
          if (typeof passed.limit === 'number') passed.remaining = passed.limit;
          return passed;
        });
        return { ...snapshot, windows, level: usageLevel(windows, snapshot.balance) };
      })
      .sort((a, b) => a.label.localeCompare(b.label));
  }

  get(key: string): ProviderUsageSnapshot | undefined {
    return this.snapshots.find((snapshot) => snapshot.key === key);
  }

  onChange(listener: (snapshots: ProviderUsageSnapshot[]) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify(): void {
    const listing = this.list();
    for (const listener of this.listeners) listener(listing);
  }

  private async persist(): Promise<void> {
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(this.snapshots, null, 2), 'utf8');
    await fs.rename(tmp, this.filePath);
  }
}