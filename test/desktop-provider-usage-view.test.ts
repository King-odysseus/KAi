import { describe, expect, it } from 'vitest';
import type { ProviderUsageSnapshot, ProviderUsageWindow } from '@kai/contracts';
import {
  allowanceWarning,
  balanceText,
  chipFullTitle,
  chipText,
  formatReset,
  KNOWN_CLI_USAGE,
  percentLeft,
  resetPassedText,
  ringFor,
  tightestWindow,
  usageCards,
  usageKeyFor,
  windowShare,
  windowSummary,
} from '../apps/desktop/src/renderer/src/components/provider-usage-view';

// Friday 2026-12-25 12:00 local. Every reset time below is built from this fixed moment.
const NOW = new Date(2026, 11, 25, 12, 0, 0).getTime();

function window(partial: Partial<ProviderUsageWindow> & { id: string; label: string }): ProviderUsageWindow {
  return partial as ProviderUsageWindow;
}

function snapshot(overrides: Partial<ProviderUsageSnapshot> = {}): ProviderUsageSnapshot {
  return {
    key: 'cli:codex',
    source: 'cli',
    label: 'Codex',
    windows: [],
    observedAt: NOW,
    level: 'ok',
    ...overrides,
  };
}

describe('windowShare', () => {
  it('reads a percent window', () => {
    expect(windowShare(window({ id: 'a', label: 'A', usedPercent: 12 }))).toBeCloseTo(0.12);
    expect(windowShare(window({ id: 'a', label: 'A', usedPercent: 0 }))).toBe(0);
    expect(windowShare(window({ id: 'a', label: 'A', usedPercent: 100 }))).toBe(1);
  });

  it('derives a count window from limit and remaining', () => {
    expect(windowShare(window({ id: 'r', label: 'R', limit: 1000, remaining: 980 }))).toBeCloseTo(0.02);
    expect(windowShare(window({ id: 'r', label: 'R', limit: 100, remaining: 0 }))).toBe(1);
  });

  it('prefers usedPercent over limit and remaining', () => {
    expect(windowShare(window({ id: 'a', label: 'A', usedPercent: 50, limit: 100, remaining: 10 }))).toBeCloseTo(0.5);
  });

  it('is undefined when there is nothing usable', () => {
    expect(windowShare(window({ id: 'a', label: 'A' }))).toBeUndefined();
    expect(windowShare(window({ id: 'r', label: 'R', remaining: 5 }))).toBeUndefined();
    expect(windowShare(window({ id: 'r', label: 'R', limit: 0, remaining: 0 }))).toBeUndefined();
  });
});

describe('tightestWindow', () => {
  it('picks the window closest to its limit', () => {
    const snap = snapshot({
      windows: [
        window({ id: 'primary', label: '5h', usedPercent: 12 }),
        window({ id: 'secondary', label: 'Week', usedPercent: 40 }),
      ],
    });
    expect(tightestWindow(snap)?.id).toBe('secondary');
  });

  it('compares count windows by their derived share', () => {
    const snap = snapshot({
      windows: [
        window({ id: 'requests', label: 'Requests', limit: 1000, remaining: 980 }),
        window({ id: 'tokens', label: 'Tokens', limit: 100, remaining: 10 }),
      ],
    });
    expect(tightestWindow(snap)?.id).toBe('tokens');
  });

  it('is undefined when no window reports a share', () => {
    expect(tightestWindow(snapshot({ windows: [] }))).toBeUndefined();
    expect(tightestWindow(snapshot({ windows: [window({ id: 'a', label: 'A' })] }))).toBeUndefined();
  });
});

describe('formatReset', () => {
  it('is empty when there is no reset or it has passed', () => {
    expect(formatReset(undefined, NOW)).toBe('');
    expect(formatReset(NOW - 60_000, NOW)).toBe('');
  });

  it('counts down under an hour', () => {
    expect(formatReset(NOW + 42 * 60_000, NOW)).toBe('resets in 42m');
    expect(formatReset(NOW + 30_000, NOW)).toBe('resets in 1m');
  });

  it('shows a clock time for later today', () => {
    expect(formatReset(new Date(2026, 11, 25, 14, 2).getTime(), NOW)).toBe('resets 14:02');
    expect(formatReset(NOW + 3_600_000, NOW)).toBe('resets 13:00');
  });

  it('shows the weekday for another day', () => {
    // 2026-12-28 is the Monday after Friday 2026-12-25.
    expect(formatReset(new Date(2026, 11, 28, 9, 0).getTime(), NOW)).toBe('resets Mon 09:00');
  });
});

describe('windowSummary', () => {
  it('summarises a percent window', () => {
    expect(windowSummary(window({ id: 'a', label: '5h', usedPercent: 12 }))).toBe('5h 12%');
    expect(windowSummary(window({ id: 'a', label: '5h', usedPercent: 12.6 }))).toBe('5h 13%');
  });

  it('summarises a count window with a limit', () => {
    const remaining = 980;
    const limit = 1000;
    expect(windowSummary(window({ id: 'r', label: 'Requests', remaining, limit }))).toBe(`Requests ${remaining.toLocaleString()}/${limit.toLocaleString()}`);
  });

  it('summarises a count window with only a remaining', () => {
    const remaining = 12000;
    expect(windowSummary(window({ id: 't', label: 'Tokens', remaining }))).toBe(`Tokens ${remaining.toLocaleString()} left`);
  });

  it('falls back to the label', () => {
    expect(windowSummary(window({ id: 'a', label: 'Input tokens' }))).toBe('Input tokens');
  });
});

describe('chipText', () => {
  it('shows the tightest window', () => {
    const snap = snapshot({
      label: 'Codex',
      windows: [
        window({ id: 'primary', label: '5h', usedPercent: 12 }),
        window({ id: 'secondary', label: 'Week', usedPercent: 3 }),
      ],
    });
    expect(chipText(snap)).toBe('Codex 12% · 5h');
  });

  it('shows a count window as a percent of its share', () => {
    const snap = snapshot({ label: 'Anthropic API', windows: [window({ id: 'requests', label: 'Requests', limit: 1000, remaining: 980 })] });
    expect(chipText(snap)).toBe('Anthropic API 2% · Requests');
  });

  it('falls back to the balance', () => {
    expect(chipText(snapshot({ label: 'DeepSeek', balance: { amount: 4.2, currency: 'USD' } }))).toBe('$4.20');
    expect(chipText(snapshot({ label: 'DeepSeek', balance: { amount: 4.2, currency: 'CNY' } }))).toBe('¥4.20');
    expect(chipText(snapshot({ label: 'OpenRouter', balance: { amount: 4.2, currency: 'EUR' } }))).toBe('EUR 4.20');
  });

  it('is undefined when there is nothing to show', () => {
    expect(chipText(undefined)).toBeUndefined();
    expect(chipText(snapshot())).toBeUndefined();
    expect(chipText(snapshot({ windows: [window({ id: 'a', label: 'A' })] }))).toBeUndefined();
  });
});

describe('balanceText', () => {
  it('formats USD, CNY and other currencies', () => {
    expect(balanceText({ amount: 4.2, currency: 'USD' })).toBe('$4.20');
    expect(balanceText({ amount: 4.2, currency: 'CNY' })).toBe('¥4.20');
    expect(balanceText({ amount: 4.2, currency: 'EUR' })).toBe('EUR 4.20');
  });
});

describe('chipFullTitle', () => {
  it('lists every window with its reset and the balance', () => {
    const snap = snapshot({
      windows: [window({ id: 'primary', label: '5h', usedPercent: 12, resetsAt: NOW + 42 * 60_000 })],
      balance: { amount: 4.2, currency: 'USD' },
    });
    expect(chipFullTitle(snap, NOW)).toBe('5h 12% · resets in 42m\nBalance $4.20');
  });

  it('is undefined without a snapshot', () => {
    expect(chipFullTitle(undefined, NOW)).toBeUndefined();
  });

  it('reads a reset-passed window as when it reset', () => {
    const resetsAt = new Date(2026, 11, 25, 7, 58).getTime();
    const snap = snapshot({ windows: [window({ id: 'primary', label: '5h', usedPercent: 0, resetsAt, resetPassed: true })] });
    expect(chipFullTitle(snap, NOW)).toBe('5h 0% · reset at 07:58 · updates after the next run');
  });
});

describe('usageKeyFor', () => {
  it('keys CLI runs by agent and API runs by provider', () => {
    expect(usageKeyFor(false, 'codex')).toBe('cli:codex');
    expect(usageKeyFor(false, 'claude')).toBe('cli:claude');
    expect(usageKeyFor(true, 'claude', 'anthropic')).toBe('api:anthropic');
    expect(usageKeyFor(true, 'claude')).toBe('api:');
  });
});

describe('usageCards', () => {
  it('knows the two CLI agents it expects readings from', () => {
    expect(KNOWN_CLI_USAGE).toEqual([
      { key: 'cli:claude', label: 'Claude Code' },
      { key: 'cli:codex', label: 'Codex' },
    ]);
  });

  it('lists the CLI entries first, with placeholders when there is no reading', () => {
    const cards = usageCards([snapshot({ key: 'api:anthropic', source: 'api', label: 'Anthropic API' })]);
    expect(cards.map((card) => card.key)).toEqual(['cli:claude', 'cli:codex', 'api:anthropic']);
    expect(cards[0]).toMatchObject({ key: 'cli:claude', label: 'Claude Code', missing: true });
    expect(cards[1]).toMatchObject({ key: 'cli:codex', label: 'Codex', missing: true });
  });

  it('keeps real CLI readings in place and sorts API readings by label', () => {
    const cards = usageCards([
      snapshot({ key: 'api:openai', source: 'api', label: 'OpenAI API' }),
      snapshot({ key: 'cli:claude', source: 'cli', label: 'Claude Code' }),
      snapshot({ key: 'api:anthropic', source: 'api', label: 'Anthropic API' }),
    ]);
    expect(cards.map((card) => card.key)).toEqual(['cli:claude', 'cli:codex', 'api:anthropic', 'api:openai']);
  });
});

describe('percentLeft', () => {
  it('is 100 minus the used share, rounded', () => {
    expect(percentLeft(window({ id: 'a', label: 'A', usedPercent: 31 }))).toBe(69);
    expect(percentLeft(window({ id: 'a', label: 'A', usedPercent: 33.7 }))).toBe(66);
    expect(percentLeft(window({ id: 'r', label: 'R', limit: 1000, remaining: 20 }))).toBe(2);
    expect(percentLeft(window({ id: 'r', label: 'R', limit: 1000, remaining: 980 }))).toBe(98);
  });

  it('is undefined when the window reports no share', () => {
    expect(percentLeft(window({ id: 'a', label: 'A' }))).toBeUndefined();
  });
});

describe('ringFor', () => {
  it('shows the tightest live window', () => {
    const snap = snapshot({
      windows: [
        window({ id: 'primary', label: '5h', usedPercent: 31 }),
        window({ id: 'secondary', label: 'Week', usedPercent: 44 }),
      ],
    });
    const ring = ringFor(snap, NOW);
    expect(ring.share).toBeCloseTo(0.44);
    expect(ring.level).toBe('ok');
    expect(ring.text).toBe('44%');
    expect(ring.window?.id).toBe('secondary');
  });

  it('skips windows whose reset has passed', () => {
    const snap = snapshot({
      windows: [
        window({ id: 'primary', label: '5h', usedPercent: 95, resetPassed: true }),
        window({ id: 'secondary', label: 'Week', usedPercent: 10 }),
      ],
    });
    expect(ringFor(snap, NOW).text).toBe('10%');
  });

  it('warns at 80 percent and exceeds at 100', () => {
    expect(ringFor(snapshot({ windows: [window({ id: 'a', label: 'A', usedPercent: 85 })] }), NOW).level).toBe('warning');
    expect(ringFor(snapshot({ windows: [window({ id: 'a', label: 'A', usedPercent: 100 })] }), NOW).level).toBe('exceeded');
  });

  it('is none without a snapshot or without a share', () => {
    expect(ringFor(undefined, NOW)).toEqual({ level: 'none', text: '–' });
    expect(ringFor(snapshot({ windows: [window({ id: 'a', label: 'A' })] }), NOW)).toEqual({ level: 'none', text: '–' });
  });
});

describe('resetPassedText', () => {
  it('says when the window reset and that the next run refreshes it', () => {
    const resetsAt = new Date(2026, 11, 25, 7, 58).getTime();
    expect(resetPassedText(window({ id: 'a', label: 'A', resetsAt }), NOW)).toBe('reset at 07:58 · updates after the next run');
  });

  it('names the weekday when the reset was on another day', () => {
    const resetsAt = new Date(2026, 11, 24, 9, 5).getTime();
    expect(resetPassedText(window({ id: 'a', label: 'A', resetsAt }), NOW)).toBe('reset at Thu 09:05 · updates after the next run');
  });

  it('is empty without a reset', () => {
    expect(resetPassedText(window({ id: 'a', label: 'A' }), NOW)).toBe('');
  });
});

describe('allowanceWarning', () => {
  it('is undefined below 80% and without a snapshot', () => {
    const snap = snapshot({ windows: [window({ id: 'primary', label: '5h', usedPercent: 79 })] });
    expect(allowanceWarning(snap, NOW)).toBeUndefined();
    expect(allowanceWarning(undefined, NOW)).toBeUndefined();
  });

  it('warns with the percent and the reset when a window is at least 80%', () => {
    const resetsAt = new Date(2026, 11, 25, 14, 2).getTime();
    const snap = snapshot({ label: 'Codex', windows: [window({ id: 'primary', label: '5h', usedPercent: 92, resetsAt })] });
    const warning = allowanceWarning(snap, NOW);
    expect(warning?.title).toBe('Codex has used 92% of its 5h allowance');
    expect(warning?.detail).toContain('It resets 14:02');
    expect(warning?.detail).toContain('Start anyway, or pick another agent or model first.');
    expect(warning?.ackKey).toBe(`cli:codex|primary|${resetsAt}|high`);
  });

  it('warns that all is used at 100%', () => {
    const snap = snapshot({ label: 'Codex', windows: [window({ id: 'primary', label: '5h', usedPercent: 100 })] });
    const warning = allowanceWarning(snap, NOW);
    expect(warning?.title).toBe('Codex has used all of its 5h allowance');
    expect(warning?.ackKey).toBe(`cli:codex|primary|none|full`);
  });

  it('ignores an expired window', () => {
    const snap = snapshot({ windows: [window({ id: 'primary', label: '5h', usedPercent: 100, resetsAt: NOW - 60_000 })] });
    expect(allowanceWarning(snap, NOW)).toBeUndefined();
  });

  it('warns about an empty balance when there are no windows', () => {
    const snap = snapshot({ label: 'DeepSeek', windows: [], balance: { amount: 0, currency: 'USD' } });
    const warning = allowanceWarning(snap, NOW);
    expect(warning?.title).toBe('DeepSeek has no balance left');
    expect(warning?.detail).toBe('Add credit to the key, or pick another provider first.');
    expect(warning?.ackKey).toBe('cli:codex|balance');
  });

  it('keys the high and full levels separately for the same window', () => {
    const resetsAt = NOW + 3_600_000;
    const high = allowanceWarning(snapshot({ windows: [window({ id: 'primary', label: '5h', usedPercent: 90, resetsAt })] }), NOW);
    const full = allowanceWarning(snapshot({ windows: [window({ id: 'primary', label: '5h', usedPercent: 100, resetsAt })] }), NOW);
    expect(high?.ackKey).toBe(`cli:codex|primary|${resetsAt}|high`);
    expect(full?.ackKey).toBe(`cli:codex|primary|${resetsAt}|full`);
    expect(high?.ackKey).not.toBe(full?.ackKey);
  });
});