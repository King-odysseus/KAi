import type { EvalCase, EvalResult } from '@kai/contracts';

/** The unattended gate in the build plan: this many of every ten tasks passed without help. */
export const GATE_PASS_RATE = 0.8;

export interface BenchmarkScore {
  /** Who answered: the provider and model, or the command-line agent. */
  label: string;
  passed: number;
  tried: number;
  total: number;
  durationMs: number;
  /** Undefined when no run reported a cost. */
  costUsd: number | undefined;
  meetsGate: boolean;
}

export function resultLabel(result: Pick<EvalResult, 'execution' | 'provider' | 'model' | 'agent'>): string {
  const who = result.execution === 'api' ? result.provider ?? 'API' : `${result.agent} (command line)`;
  return result.model ? `${who} · ${result.model}` : who;
}

/** One line per model, from its latest result on each task. The gate counts only when every task has been tried. */
export function benchmarkScores(cases: readonly EvalCase[], results: readonly EvalResult[], unattendedEligible = true): BenchmarkScore[] {
  const known = new Set(cases.map((item) => item.id));
  const latest = new Map<string, Map<string, EvalResult>>();
  for (const result of results) {
    if (!known.has(result.caseId)) continue;
    const label = resultLabel(result);
    const tasks = latest.get(label) ?? new Map<string, EvalResult>();
    const held = tasks.get(result.caseId);
    if (!held || held.startedAt < result.startedAt) tasks.set(result.caseId, result);
    latest.set(label, tasks);
  }
  return [...latest].map(([label, tasks]) => {
    const rows = [...tasks.values()];
    const passed = rows.filter((row) => row.passed).length;
    const costs = rows.flatMap((row) => (row.costUsd === undefined ? [] : [row.costUsd]));
    return {
      label,
      passed,
      tried: rows.length,
      total: cases.length,
      durationMs: rows.reduce((sum, row) => sum + row.durationMs, 0),
      costUsd: costs.length ? costs.reduce((sum, cost) => sum + cost, 0) : undefined,
      meetsGate: unattendedEligible && cases.length > 0 && rows.length === cases.length && passed / cases.length >= GATE_PASS_RATE,
    };
  }).sort((left, right) => right.passed - left.passed || left.durationMs - right.durationMs);
}
