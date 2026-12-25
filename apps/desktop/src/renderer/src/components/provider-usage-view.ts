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
    const reset = formatReset(window.resetsAt, now);
    return reset ? `${windowSummary(window)} · ${reset}` : windowSummary(window);
  });
  if (snapshot.balance) lines.push(`Balance ${balanceText(snapshot.balance)}`);
  return lines.length > 0 ? lines.join('\n') : undefined;
}

/** The reading that belongs to the selected run: the API provider when it is an API run, the CLI agent otherwise. */
export function usageKeyFor(apiRun: boolean, agent: string, apiProvider?: string): string {
  return apiRun ? `api:${apiProvider ?? ''}` : `cli:${agent}`;
}