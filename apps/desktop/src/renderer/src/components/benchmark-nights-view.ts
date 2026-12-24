import type { BenchmarkNight, BenchmarkOverview, BenchmarkRegression } from '@kai/contracts';

/** How many nights the trend shows. Two weeks is enough to see a change land and stay. */
export const TREND_NIGHTS = 14;

export interface NightRow {
  key: string;
  label: string;
  latest: BenchmarkNight;
  /** Oldest first, at most `TREND_NIGHTS`. */
  trend: BenchmarkNight[];
  regression?: BenchmarkRegression;
}

/** One row per model, newest night last in its trend, models in name order. */
export function nightRows(overview: Pick<BenchmarkOverview, 'nights' | 'regressions'>): NightRow[] {
  const byKey = new Map<string, BenchmarkNight[]>();
  for (const night of overview.nights) byKey.set(night.key, [...(byKey.get(night.key) ?? []), night]);
  return [...byKey.entries()]
    .map(([key, nights]) => {
      const sorted = [...nights].sort((a, b) => a.at.localeCompare(b.at));
      const latest = sorted.at(-1)!;
      const regression = overview.regressions.find((item) => item.key === key);
      return { key, label: latest.label, latest, trend: sorted.slice(-TREND_NIGHTS), ...(regression ? { regression } : {}) };
    })
    .sort((a, b) => a.label.localeCompare(b.label));
}

/** The one line a drop gets: how far it fell and which tasks failed. */
export function regressionLine(regression: BenchmarkRegression): string {
  const tasks = regression.failed.length > 0 ? `: ${regression.failed.slice(0, 3).join(', ')}${regression.failed.length > 3 ? ` and ${regression.failed.length - 3} more` : ''}` : '';
  const count = (value: number) => (Number.isInteger(value) ? String(value) : value.toFixed(1));
  return `${count(regression.drop)} fewer passed than usual (${count(regression.usual)} → ${regression.latest})${tasks}`;
}
