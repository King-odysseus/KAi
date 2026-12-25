import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parseAgentLine } from '../apps/desktop/src/main/agent-runtime';
import {
  balanceProviderFor,
  codexSessionsRoot,
  fetchDeepSeekBalance,
  fetchOpenRouterBalance,
  parseClaudeRateLimitEvent,
  parseCodexRateLimits,
  parseRateLimitHeaders,
  ProviderUsageStore,
  readCodexSessionUsage,
  reportProviderUsage,
  setProviderUsageSink,
  usageLevel,
} from '../apps/desktop/src/main/provider-usage';

const CODEX_EXAMPLE = {
  limit_id: 'codex',
  limit_name: null,
  primary: { used_percent: 12.0, window_minutes: 300, resets_at: 1798147348 },
  secondary: { used_percent: 14.0, window_minutes: 10080, resets_at: 1798444725 },
};

const tempDirs: string[] = [];
afterEach(async () => {
  while (tempDirs.length) {
    const dir = tempDirs.pop();
    if (dir) await fs.rm(dir, { recursive: true, force: true });
  }
});

async function tempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'kai-provider-usage-'));
  tempDirs.push(dir);
  return dir;
}

describe('usageLevel', () => {
  it('warns at 80 percent and exceeds at 100', () => {
    expect(usageLevel([{ id: 'a', label: 'A', usedPercent: 12 }])).toBe('ok');
    expect(usageLevel([{ id: 'a', label: 'A', usedPercent: 80 }])).toBe('warning');
    expect(usageLevel([{ id: 'a', label: 'A', usedPercent: 99 }])).toBe('warning');
    expect(usageLevel([{ id: 'a', label: 'A', usedPercent: 100 }])).toBe('exceeded');
  });

  it('derives the share from limit and remaining', () => {
    expect(usageLevel([{ id: 'r', label: 'R', limit: 100, remaining: 25 }])).toBe('ok');
    expect(usageLevel([{ id: 'r', label: 'R', limit: 100, remaining: 15 }])).toBe('warning');
    expect(usageLevel([{ id: 'r', label: 'R', limit: 100, remaining: 0 }])).toBe('exceeded');
    expect(usageLevel([{ id: 'r', label: 'R', limit: 100, remaining: 90 }])).toBe('ok');
  });

  it('treats a spent balance as exceeded', () => {
    expect(usageLevel([], { amount: 0, currency: 'USD' })).toBe('exceeded');
    expect(usageLevel([{ id: 'a', label: 'A', usedPercent: 10 }], { amount: 1, currency: 'USD' })).toBe('ok');
  });
});

describe('parseCodexRateLimits', () => {
  it('reads the real rate_limits object with seconds-based resets', () => {
    const snapshot = parseCodexRateLimits(CODEX_EXAMPLE, 1_700_000_000_000);
    expect(snapshot).not.toBeNull();
    expect(snapshot!.key).toBe('cli:codex');
    expect(snapshot!.source).toBe('cli');
    expect(snapshot!.label).toBe('Codex');
    expect(snapshot!.windows.map((window) => window.label)).toEqual(['5h', 'Week']);
    expect(snapshot!.windows[0].id).toBe('primary');
    expect(snapshot!.windows[0].resetsAt).toBe(1_798_147_348_000);
    expect(snapshot!.windows[1].resetsAt).toBe(1_798_444_725_000);
    expect(snapshot!.level).toBe('ok');
  });

  it('labels other window lengths and returns null when nothing is readable', () => {
    const snapshot = parseCodexRateLimits({ primary: { used_percent: 50, window_minutes: 60, resets_at: 1 } }, 1);
    expect(snapshot!.windows[0].label).toBe('1h');
    expect(parseCodexRateLimits({ primary: { no_number: true } }, 1)).toBeNull();
    expect(parseCodexRateLimits(null, 1)).toBeNull();
    expect(parseCodexRateLimits('codex', 1)).toBeNull();
  });
});

describe('readCodexSessionUsage', () => {
  /** A rollout folder for a day `back` days ago, inside the 7-day search window whenever the test runs. */
  async function dayFolder(root: string, back: number): Promise<{ dir: string; day: string }> {
    const day = new Date(Date.now() - back * 86_400_000);
    const iso = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;
    const dir = path.join(root, iso.slice(0, 4), iso.slice(5, 7), iso.slice(8, 10));
    await fs.mkdir(dir, { recursive: true });
    return { dir, day: iso };
  }

  it('finds the rollout by thread id and tolerates malformed lines', async () => {
    const root = await tempDir();
    const { dir } = await dayFolder(root, 2);
    const line = (percent: number) =>
      JSON.stringify({ type: 'event_msg', payload: { type: 'token_count', info: { total: 1 }, rate_limits: { primary: { used_percent: percent, window_minutes: 300, resets_at: 1798147348 } } } });
    const oldFile = path.join(dir, 'rollout-2026-12-20T10-00-00-aaa-1111.jsonl');
    await fs.writeFile(
      oldFile,
      ['not json at all', '{"half":"line'].concat(Array.from({ length: 3 }, (_, index) => line(index + 1))).join('\n'),
      'utf8',
    );
    const newestFile = path.join(dir, 'rollout-2026-12-20T11-00-00-bbb-2222.jsonl');
    await fs.writeFile(newestFile, `${line(20)}\n${line(90)}\n`, 'utf8');
    await fs.utimes(newestFile, new Date(), new Date());
    await fs.utimes(oldFile, new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));

    const byThread = await readCodexSessionUsage(root, 'bbb-2222');
    expect(byThread!.windows[0].usedPercent).toBe(90);
    expect(byThread!.level).toBe('warning');
    expect(byThread!.observedAt).toBeGreaterThan(Date.now() - 60_000);
  });

  it('falls back to the most recently modified rollout', async () => {
    const root = await tempDir();
    const { dir } = await dayFolder(root, 1);
    const line = JSON.stringify({ payload: { rate_limits: { primary: { used_percent: 5, window_minutes: 10080 } } } });
    const oldFile = path.join(dir, 'rollout-2026-12-20T10-00-00-old.jsonl');
    await fs.writeFile(oldFile, `${line}\n`, 'utf8');
    const freshFile = path.join(dir, 'rollout-2026-12-20T11-00-00-new.jsonl');
    await fs.writeFile(freshFile, `${line}\n`, 'utf8');
    await fs.utimes(oldFile, new Date(Date.now() - 600_000), new Date(Date.now() - 600_000));

    const snapshot = await readCodexSessionUsage(root, 'zzz-not-present');
    expect(snapshot!.windows[0].usedPercent).toBe(5);
    expect(snapshot!.observedAt).toBeGreaterThan(Date.now() - 120_000);
  });

  it('returns null for a missing folder or a file with no rate limits', async () => {
    expect(await readCodexSessionUsage(path.join(await tempDir(), 'nope'))).toBeNull();
    const root = await tempDir();
    const { dir } = await dayFolder(root, 0);
    await fs.writeFile(path.join(dir, 'rollout-2026-12-20T10-00-00-empty.jsonl'), '{"payload":{"type":"other"}}\n', 'utf8');
    expect(await readCodexSessionUsage(root)).toBeNull();
  });

  it('defaults the sessions root to the home directory unless CODEX_HOME is set', () => {
    expect(codexSessionsRoot({})).toBe(`${path.join(os.homedir(), '.codex')}/sessions`);
    expect(codexSessionsRoot({ CODEX_HOME: 'C:/tools/codex' })).toBe('C:/tools/codex/sessions');
  });
});

describe('parseClaudeRateLimitEvent', () => {
  it('reads a fraction utilization and camelCase fields', () => {
    const snapshot = parseClaudeRateLimitEvent(
      { type: 'rate_limit_event', rate_limit_info: { rateLimitType: 'five_hour', utilization: 0.42, resetsAt: 1798147348 } },
      1_700_000_000_000,
    );
    expect(snapshot).not.toBeNull();
    expect(snapshot!.key).toBe('cli:claude');
    expect(snapshot!.label).toBe('Claude Code');
    expect(snapshot!.windows).toHaveLength(1);
    expect(snapshot!.windows[0].id).toBe('five_hour');
    expect(snapshot!.windows[0].label).toBe('5h');
    expect(snapshot!.windows[0].usedPercent).toBeCloseTo(42);
    expect(snapshot!.windows[0].resetsAt).toBe(1_798_147_348_000);
    expect(snapshot!.level).toBe('ok');
  });

  it('reads an already-percent utilization, snake_case fields and ms resets', () => {
    const snapshot = parseClaudeRateLimitEvent(
      { type: 'rate_limit_event', rate_limit_info: { rate_limit_type: 'seven_day_sonnet', utilization: 85, resets_at: 1798444725000 } },
      1,
    );
    expect(snapshot!.windows[0].label).toBe('Week (Sonnet)');
    expect(snapshot!.windows[0].usedPercent).toBe(85);
    expect(snapshot!.windows[0].resetsAt).toBe(1798444725000);
    expect(snapshot!.level).toBe('warning');
  });

  it('treats a rejected event with no utilization as fully used, and reads ISO resets', () => {
    const snapshot = parseClaudeRateLimitEvent(
      { type: 'rate_limit_event', rate_limit_info: { rateLimitType: 'seven_day', status: 'rejected', resetsAt: '2026-12-30T00:00:00Z' } },
      1,
    );
    expect(snapshot!.windows[0].usedPercent).toBe(100);
    expect(snapshot!.level).toBe('exceeded');
    expect(snapshot!.windows[0].resetsAt).toBe(Date.parse('2026-12-30T00:00:00Z'));
  });

  it('builds one window per unifiedWindows entry from a real event', () => {
    const snapshot = parseClaudeRateLimitEvent(
      {
        type: 'rate_limit_event',
        rate_limit_info: {
          status: 'allowed',
          resetsAt: 1798230000,
          rateLimitType: 'five_hour',
          overageStatus: 'rejected',
          isUsingOverage: false,
          unifiedWindows: {
            five_hour: { utilization: 0.31, resetsAt: 1798230000, status: 'allowed' },
            seven_day: { utilization: 0.44, resetsAt: 1798272000, status: 'allowed' },
          },
          usageScopes: { others: {} },
        },
      },
      1_700_000_000_000,
    );
    expect(snapshot).not.toBeNull();
    expect(snapshot!.key).toBe('cli:claude');
    expect(snapshot!.label).toBe('Claude Code');
    expect(snapshot!.windows).toHaveLength(2);
    expect(snapshot!.windows[0]).toMatchObject({ id: 'five_hour', label: '5h', usedPercent: 31, resetsAt: 1_798_230_000_000 });
    expect(snapshot!.windows[1]).toMatchObject({ id: 'seven_day', label: 'Week', usedPercent: 44, resetsAt: 1_798_272_000_000 });
    expect(snapshot!.level).toBe('ok');
  });

  it('falls back to one window when unifiedWindows is absent', () => {
    const snapshot = parseClaudeRateLimitEvent(
      { type: 'rate_limit_event', rate_limit_info: { rateLimitType: 'five_hour', utilization: 0.31, resetsAt: 1798230000 } },
      1,
    );
    expect(snapshot!.windows).toHaveLength(1);
    expect(snapshot!.windows[0].id).toBe('five_hour');
  });

  it('returns null for anything that is not a rate_limit_event', () => {
    expect(parseClaudeRateLimitEvent(null, 1)).toBeNull();
    expect(parseClaudeRateLimitEvent({ type: 'assistant' }, 1)).toBeNull();
    expect(parseClaudeRateLimitEvent({ type: 'rate_limit_event' }, 1)).toBeNull();
  });
});

describe('parseRateLimitHeaders', () => {
  it('reads Anthropic headers with an RFC 3339 reset', () => {
    const headers = new Headers({
      'anthropic-ratelimit-requests-limit': '1000',
      'anthropic-ratelimit-requests-remaining': '750',
      'anthropic-ratelimit-requests-reset': '2026-12-25T12:00:00Z',
      'anthropic-ratelimit-input-tokens-limit': '30000',
      'anthropic-ratelimit-input-tokens-remaining': '15000',
    });
    const snapshot = parseRateLimitHeaders(headers, 'anthropic', 'Anthropic API', 1_700_000_000_000);
    expect(snapshot).not.toBeNull();
    expect(snapshot!.key).toBe('api:anthropic');
    expect(snapshot!.label).toBe('Anthropic API');
    expect(snapshot!.windows.map((window) => window.id)).toEqual(['requests', 'input-tokens']);
    expect(snapshot!.windows[0]).toMatchObject({ label: 'Requests', unit: 'requests', limit: 1000, remaining: 750 });
    expect(snapshot!.windows[0].resetsAt).toBe(Date.parse('2026-12-25T12:00:00Z'));
    expect(snapshot!.windows[1].usedPercent).toBe(50);
    expect(snapshot!.level).toBe('ok');
  });

  it('reads OpenAI-style headers with a duration reset like 6m0s', () => {
    const observedAt = 1_700_000_000_000;
    const headers = new Headers({
      'x-ratelimit-limit-requests': '60',
      'x-ratelimit-remaining-requests': '0',
      'x-ratelimit-reset-requests': '6m0s',
      'x-ratelimit-limit-tokens': '90000',
      'x-ratelimit-remaining-tokens': '22500',
      'x-ratelimit-reset-tokens': '1h2m3.5s',
    });
    const snapshot = parseRateLimitHeaders(headers, 'openai', 'OpenAI API', observedAt);
    expect(snapshot!.windows.map((window) => window.id)).toEqual(['requests', 'tokens']);
    expect(snapshot!.windows[0].resetsAt).toBe(observedAt + 360_000);
    expect(snapshot!.level).toBe('exceeded');
    expect(snapshot!.windows[1].resetsAt).toBe(observedAt + 3_723_500);
    expect(snapshot!.windows[1].usedPercent).toBe(75);
  });

  it('reads short durations such as 1s and 120ms', () => {
    const snapshot = parseRateLimitHeaders(
      new Headers({ 'x-ratelimit-limit-requests': '10', 'x-ratelimit-remaining-requests': '9', 'x-ratelimit-reset-requests': '1s' }),
      'openai',
      'OpenAI',
      1000,
    );
    expect(snapshot!.windows[0].resetsAt).toBe(2000);
    const ms = parseRateLimitHeaders(
      new Headers({ 'x-ratelimit-limit-tokens': '10', 'x-ratelimit-remaining-tokens': '9', 'x-ratelimit-reset-tokens': '120ms' }),
      'openai',
      'OpenAI',
      1000,
    );
    expect(ms!.windows[0].resetsAt).toBe(1120);
  });

  it('returns null when no rate-limit headers are present', () => {
    expect(parseRateLimitHeaders(new Headers({ 'content-type': 'application/json' }), 'anthropic', 'X', 1)).toBeNull();
  });
});

describe('balances', () => {
  const jsonResponse = (body: unknown, ok = true): typeof fetch =>
    (() => Promise.resolve({ ok, status: ok ? 200 : 500, json: async () => body }) as unknown as Promise<Response>) as typeof fetch;

  it('reads the DeepSeek balance and prefers USD', async () => {
    const seen: Array<{ url: string; init?: RequestInit }> = [];
    const fetchImpl = ((input: RequestInfo | URL, init?: RequestInit) => {
      seen.push({ url: String(input), init });
      return Promise.resolve({
        ok: true,
        status: 200,
        json: async () => ({
          is_available: true,
          balance_infos: [
            { currency: 'CNY', total_balance: '110.00', total_granted_balance: '0.00' },
            { currency: 'USD', total_balance: '15.25', total_granted_balance: '0.00' },
          ],
        }),
      }) as unknown as Promise<Response>;
    }) as typeof fetch;
    expect(await fetchDeepSeekBalance('sk-key', fetchImpl)).toEqual({ amount: 15.25, currency: 'USD' });
    expect(seen[0].url).toBe('https://api.deepseek.com/user/balance');
    expect((seen[0].init?.headers as Record<string, string>).Authorization).toBe('Bearer sk-key');
  });

  it('falls back to the first DeepSeek entry and to null on failure', async () => {
    const fetchImpl = jsonResponse({ balance_infos: [{ currency: 'CNY', total_balance: '110.00' }] });
    expect(await fetchDeepSeekBalance('k', fetchImpl)).toEqual({ amount: 110, currency: 'CNY' });
    expect(await fetchDeepSeekBalance('k', jsonResponse({ balance_infos: [] }))).toBeNull();
    expect(await fetchDeepSeekBalance('k', jsonResponse({}, false))).toBeNull();
    const throwing = (async () => {
      throw new Error('network down');
    }) as unknown as typeof fetch;
    expect(await fetchDeepSeekBalance('k', throwing)).toBeNull();
  });

  it('reads the OpenRouter key limit and treats an unlimited key as null', async () => {
    const fetchImpl = jsonResponse({ data: { limit: 50, limit_remaining: 12.5, usage: 37.5 } });
    expect(await fetchOpenRouterBalance('sk-or', fetchImpl)).toEqual({ amount: 12.5, currency: 'USD' });
    expect(await fetchOpenRouterBalance('sk-or', jsonResponse({ data: { limit: null, limit_remaining: null, usage: 3 } }))).toBeNull();
    expect(await fetchOpenRouterBalance('sk-or', jsonResponse({}, false))).toBeNull();
  });

  it('maps a base URL to a balance provider', () => {
    expect(balanceProviderFor('https://api.deepseek.com/v1')).toBe('deepseek');
    expect(balanceProviderFor('https://openrouter.ai/api/v1')).toBe('openrouter');
    expect(balanceProviderFor('https://example.com/v1')).toBeNull();
    expect(balanceProviderFor('not a url')).toBeNull();
  });
});

describe('ProviderUsageStore', () => {
  const claudeEvent = (type: string, label: string, usedPercent: number, resetsAt: number) => ({
    key: 'cli:claude',
    source: 'cli' as const,
    label: 'Claude Code',
    windows: [{ id: type, label, usedPercent, unit: 'percent' as const, resetsAt }],
    observedAt: 1,
  });

  it('merges windows by id so per-window events accumulate', async () => {
    const store = new ProviderUsageStore(path.join(await tempDir(), 'usage.json'), () => 5_000);
    await store.load();
    const future = Date.now() + 3_600_000;
    await store.record(claudeEvent('five_hour', '5h', 30, future));
    await store.record(claudeEvent('seven_day', 'Week', 85, future + 3_600_000));
    expect(store.list()).toHaveLength(1);
    const snapshot = store.get('cli:claude')!;
    expect(snapshot.windows.map((window) => window.id).sort()).toEqual(['five_hour', 'seven_day']);
    expect(snapshot.level).toBe('warning');
    expect(snapshot.observedAt).toBe(5_000);
  });

  it('keeps a balance when a new reading has none', async () => {
    const store = new ProviderUsageStore(path.join(await tempDir(), 'usage.json'), () => 5_000);
    await store.load();
    const future = Date.now() + 3_600_000;
    await store.record({ ...claudeEvent('five_hour', '5h', 30, future), balance: { amount: 4, currency: 'USD' } });
    await store.record(claudeEvent('five_hour', '5h', 40, future));
    expect(store.get('cli:claude')!.balance).toEqual({ amount: 4, currency: 'USD' });
  });

  it('flags reset-passed windows instead of dropping them, and keeps every snapshot', async () => {
    const now = 1_700_000_000_000;
    const store = new ProviderUsageStore(path.join(await tempDir(), 'usage.json'), () => now);
    await store.load();
    await store.record({
      key: 'cli:codex',
      source: 'cli',
      label: 'Codex',
      windows: [{ id: 'primary', label: '5h', usedPercent: 10, unit: 'percent', resetsAt: now - 1000 }],
      observedAt: now,
    });
    await store.record({
      key: 'api:anthropic',
      source: 'api',
      label: 'Anthropic API',
      windows: [{ id: 'requests', label: 'Requests', limit: 10, remaining: 2, unit: 'requests', resetsAt: now - 1000 }],
      observedAt: now,
    });
    const listing = store.list();
    expect(listing.map((snapshot) => snapshot.key)).toEqual(['api:anthropic', 'cli:codex']);
    const codex = listing[1].windows[0];
    expect(codex.resetPassed).toBe(true);
    expect(codex.usedPercent).toBe(0);
    expect(codex.resetsAt).toBe(now - 1000);
    expect(listing[1].level).toBe('ok');
    const anthropic = listing[0].windows[0];
    expect(anthropic.resetPassed).toBe(true);
    expect(anthropic.remaining).toBe(10);
    expect(anthropic.resetsAt).toBe(now - 1000);
  });

  it('notifies listeners on record', async () => {
    const store = new ProviderUsageStore(path.join(await tempDir(), 'usage.json'), () => 1);
    const seen: number[] = [];
    const unsubscribe = store.onChange((snapshots) => seen.push(snapshots.length));
    await store.load();
    const future = Date.now() + 3_600_000;
    await store.record(claudeEvent('five_hour', '5h', 30, future));
    expect(seen).toEqual([1]);
    unsubscribe();
    await store.record(claudeEvent('five_hour', '5h', 40, future));
    expect(seen).toEqual([1]);
  });

  it('persists to disk and reloads sorted by label', async () => {
    const file = path.join(await tempDir(), 'nested', 'usage.json');
    const first = new ProviderUsageStore(file, () => 1);
    await first.load();
    const future = Date.now() + 3_600_000;
    await first.record(claudeEvent('five_hour', '5h', 30, future));
    await first.record({
      key: 'cli:codex',
      source: 'cli',
      label: 'Codex',
      windows: [{ id: 'primary', label: '5h', usedPercent: 12, unit: 'percent' }],
      observedAt: 1,
    });
    const raw = JSON.parse(await fs.readFile(file, 'utf8')) as unknown;
    expect(Array.isArray(raw)).toBe(true);

    const second = new ProviderUsageStore(file, () => 1);
    await second.load();
    expect(second.list().map((snapshot) => snapshot.label)).toEqual(['Claude Code', 'Codex']);
    expect(second.get('cli:claude')!.windows[0].usedPercent).toBe(30);
  });
});

describe('wiring readings into the runtimes', () => {
  afterEach(() => setProviderUsageSink(undefined));

  it('parseAgentLine reads a claude rate_limit_event into usage', () => {
    const resetsAt = Math.floor(Date.now() / 1000) + 3600;
    const line = JSON.stringify({
      type: 'rate_limit_event',
      rate_limit_info: { status: 'allowed', rateLimitType: 'five_hour', utilization: 0.42, resetsAt },
    });
    const parsed = parseAgentLine(line, 'claude');
    expect(parsed.usage).toBeDefined();
    expect(parsed.usage!.key).toBe('cli:claude');
    expect(parsed.usage!.windows).toHaveLength(1);
    expect(parsed.usage!.windows[0].label).toBe('5h');
    expect(parsed.usage!.windows[0].usedPercent).toBeCloseTo(42);
    expect(parsed.usage!.windows[0].resetsAt).toBe(resetsAt * 1000);
  });

  it('leaves usage off claude lines that are not rate-limit events', () => {
    expect(parseAgentLine(JSON.stringify({ type: 'rate_limit_event', rate_limit_info: {} }), 'claude').usage).toBeDefined();
    expect(parseAgentLine(JSON.stringify({ type: 'assistant', message: { content: [] } }), 'claude').usage).toBeUndefined();
  });

  it('reportProviderUsage reaches the sink, drops nothing, and is a no-op without one', () => {
    expect(() => reportProviderUsage({ key: 'cli:codex', source: 'cli', label: 'Codex', windows: [], observedAt: 1 })).not.toThrow();
    const seen: Array<Record<string, unknown>> = [];
    setProviderUsageSink((partial) => { seen.push(partial); });
    reportProviderUsage({ key: 'cli:claude', source: 'cli', label: 'Claude Code', windows: [{ id: 'five_hour', label: '5h', usedPercent: 42, unit: 'percent' }], observedAt: 2 });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ key: 'cli:claude', label: 'Claude Code', observedAt: 2 });
    // A sink that throws must not break the run that reported to it.
    setProviderUsageSink(() => { throw new Error('sink down'); });
    expect(() => reportProviderUsage({ key: 'cli:codex', source: 'cli', label: 'Codex', windows: [], observedAt: 3 })).not.toThrow();
  });
});