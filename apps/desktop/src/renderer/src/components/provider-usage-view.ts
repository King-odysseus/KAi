import type { ProviderUsageSnapshot, ProviderUsageWindow } from '@kai/contracts';

/** How much of the window is used, 0 to 1. Undefined when the window reports nothing usable. */
export function windowShare(w: ProviderUsageWindow): number | undefined {
  if (typeof w.usedPercent === 'number') return w.usedPercent / 100;
  if (typeof w.limit === 'number' && w.limit > 0 && typeof w.remaining === 'number') return (w.limit - w.remaining) / w.limit;
  return undefined;
}

/** The window closest to its limit. Undefined when no window reports a share. */
export function tightestWindow(snapshot: ProviderUsageSnapshot): ProviderUsageWindow | undefined {
  let best: ProviderUsageWindow | undefined;
  let bestShare = -1;
  for (const w of snapshot.windows) {
    const share = windowShare(w);
    if (share === undefined) continue;
    if (share > bestShare) {
      bestShare = share;
      best = w;
    }
  }
  return best;
}

/** A limit asks before a run starts; it never blocks. Undefined means nothing is close to its limit yet. */
export function allowanceWarning(snapshot: ProviderUsageSnapshot | undefined, now: number): { ackKey: string; title: string; detail: string } | undefined {
  if (!snapshot) return undefined;
  let best: ProviderUsageWindow | undefined;
  let bestShare = -1;
  for (const w of snapshot.windows) {
    if (w.resetsAt !== undefined && w.resetsAt <= now) continue;
    const share = windowShare(w);
    if (share === undefined) continue;
    if (share > bestShare) {
      bestShare = share;
      best = w;
    }
  }
  const startAnyway = 'A long run may stop partway when it runs out. Start anyway, or pick another agent or model first.';
  if (best) {
    if (bestShare >= 1 || bestShare >= 0.8) {
      const reset = formatReset(best.resetsAt, now);
      return {
        ackKey: `${snapshot.key}|${best.id}|${best.resetsAt ?? 'none'}|${bestShare >= 1 ? 'full' : 'high'}`,
        title: bestShare >= 1 ? `${snapshot.label} has used all of its ${best.label} allowance` : `${snapshot.label} has used ${Math.round(bestShare * 100)}% of its ${best.label} allowance`,
        detail: reset ? `It ${reset}. ${startAnyway}` : startAnyway,
      };
    }
  }
  if (snapshot.balance && snapshot.balance.amount <= 0) {
    return {
      ackKey: `${snapshot.key}|balance`,
      title: `${snapshot.label} has no balance left`,
      detail: `Add credit to the key, or pick another provider first.`,
    };
  }
  return undefined;
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

/** When the window reopens: a countdown under an hour, a clock time for today, otherwise the day and time. */
export function formatReset(resetsAt: number | undefined, now: number): string {
  if (resetsAt === undefined) return '';
  const diff = resetsAt - now;
  if (diff < 0) return '';
  if (diff < 3_600_000) return `resets in ${Math.max(1, Math.floor(diff / 60_000))}m`;
  const at = new Date(resetsAt);
  const clock = `${pad2(at.getHours())}:${pad2(at.getMinutes())}`;
  const startDate = new Date(now);
  if (at.getFullYear() === startDate.getFullYear() && at.getMonth() === startDate.getMonth() && at.getDate() === startDate.getDate()) return `resets ${clock}`;
  return `resets ${WEEKDAYS[at.getDay()]} ${clock}`;
}

/** A window whose reset already passed has reopened: say when it did, and that the next run refreshes it. */
export function resetPassedText(window: ProviderUsageWindow, now: number): string {
  if (window.resetsAt === undefined) return '';
  const at = new Date(window.resetsAt);
  const clock = `${pad2(at.getHours())}:${pad2(at.getMinutes())}`;
  const startDate = new Date(now);
  const sameDay = at.getFullYear() === startDate.getFullYear() && at.getMonth() === startDate.getMonth() && at.getDate() === startDate.getDate();
  return `reset at ${sameDay ? clock : `${WEEKDAYS[at.getDay()]} ${clock}`} · updates after the next run`;
}

/** The CLI readings KAI expects from its own agents, used to show placeholder cards before the first run. */
export const KNOWN_CLI_USAGE: ReadonlyArray<{ key: string; label: string }> = [
  { key: 'cli:claude', label: 'Claude Code' },
  { key: 'cli:codex', label: 'Codex' },
];

/** A card the plan section can show: a real reading, or a placeholder for a CLI agent that has not reported yet. */
export type UsageCard = ProviderUsageSnapshot | { key: string; label: string; missing: true };

/** True for the placeholder cards shown before a CLI agent has reported. */
export function isMissingUsageCard(card: UsageCard): card is Extract<UsageCard, { missing: true }> {
  return 'missing' in card;
}

/** Every card the plan section shows: the CLI entries first (real or placeholder), then the API readings by label. */
export function usageCards(snapshots: ProviderUsageSnapshot[]): UsageCard[] {
  const cards: UsageCard[] = [];
  for (const known of KNOWN_CLI_USAGE) {
    const snapshot = snapshots.find((item) => item.key === known.key);
    if (snapshot) cards.push(snapshot);
    else cards.push({ key: known.key, label: known.label, missing: true });
  }
  cards.push(...snapshots.filter((snapshot) => !snapshot.key.startsWith('cli:')).sort((a, b) => a.label.localeCompare(b.label)));
  return cards;
}

/** How much of the window is left, 0 to 100. Undefined when the window reports no share. */
export function percentLeft(window: ProviderUsageWindow): number | undefined {
  const share = windowShare(window);
  return share === undefined ? undefined : Math.round((1 - share) * 100);
}

/** What the composer gauge shows: the tightest live window's share, or nothing to report. */
export function ringFor(
  snapshot: ProviderUsageSnapshot | undefined,
  now: number,
): { share?: number; level: 'ok' | 'warning' | 'exceeded' | 'none'; text: string; window?: ProviderUsageWindow } {
  const live = snapshot?.windows.filter((window) => !window.resetPassed) ?? [];
  let best: ProviderUsageWindow | undefined;
  let bestShare = -1;
  for (const window of live) {
    const share = windowShare(window);
    if (share === undefined) continue;
    if (share > bestShare) {
      bestShare = share;
      best = window;
    }
  }
  if (!best) return { level: 'none', text: '–' };
  const share = windowShare(best)!;
  const level = share >= 1 ? 'exceeded' : share >= 0.8 ? 'warning' : 'ok';
  return { share, level, text: `${Math.round(share * 100)}%`, window: best };
}

/** One line for a window: percent windows show the share, count windows the remaining or the used/limit pair. */
export function windowSummary(w: ProviderUsageWindow): string {
  if (typeof w.usedPercent === 'number') return `${w.label} ${Math.round(w.usedPercent)}%`;
  if (typeof w.remaining === 'number' && typeof w.limit === 'number') return `${w.label} ${w.remaining.toLocaleString()}/${w.limit.toLocaleString()}`;
  if (typeof w.remaining === 'number') return `${w.label} ${w.remaining.toLocaleString()} left`;
  return w.label;
}

export function balanceText(balance: { amount: number; currency: string }): string {
  const amount = `$${balance.amount.toFixed(2)}`;
  if (balance.currency === 'USD') return amount;
  if (balance.currency === 'CNY') return `¥${balance.amount.toFixed(2)}`;
  return `${balance.currency} ${balance.amount.toFixed(2)}`;
}

/** What the composer chip shows: the tightest window, or the balance when there are no windows. Undefined shows nothing. */
export function chipText(snapshot: ProviderUsageSnapshot | undefined): string | undefined {
  if (!snapshot) return undefined;
  const tightest = tightestWindow(snapshot);
  if (tightest) return `${snapshot.label} ${Math.round((windowShare(tightest) ?? 0) * 100)}% · ${tightest.label}`;
  if (snapshot.balance) return balanceText(snapshot.balance);
  return undefined;
}

/** The chip's tooltip: every window with its summary and reset time, then the balance when there is one. */
export function chipFullTitle(snapshot: ProviderUsageSnapshot | undefined, now: number): string | undefined {
  if (!snapshot) return undefined;
  const lines = snapshot.windows.map((window) => {
    const reset = window.resetPassed ? resetPassedText(window, now) : formatReset(window.resetsAt, now);
    return reset ? `${windowSummary(window)} · ${reset}` : windowSummary(window);
  });
  if (snapshot.balance) lines.push(`Balance ${balanceText(snapshot.balance)}`);
  return lines.length > 0 ? lines.join('\n') : undefined;
}

/** The reading that belongs to the selected run: the API provider when it is an API run, the CLI agent otherwise. */
export function usageKeyFor(apiRun: boolean, agent: string, apiProvider?: string): string {
  return apiRun ? `api:${apiProvider ?? ''}` : `cli:${agent}`;
}