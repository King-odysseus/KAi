import type { ProjectBudget, ProjectSpend } from '@kai/contracts';
import type { ExternalPaidRun } from './usage-budget';

/** What a project's cloud calls have cost since its budget began, from the record of every paid run. */
export function projectSpend(budget: ProjectBudget | null, projectId: string, runs: readonly ExternalPaidRun[]): ProjectSpend {
  const since = budget?.since ?? new Date(0).toISOString();
  const from = Date.parse(since);
  const spentUsd = runs.reduce((total, run) => (run.projectId === projectId && run.timestamp >= from ? total + run.usd : total), 0);
  const limitUsd = budget?.limitUsd ?? null;
  return { limitUsd, spentUsd, leftUsd: limitUsd === null ? null : Math.max(0, limitUsd - spentUsd), since };
}

/** The sentence a paid run is refused with once the project's limit is used up, or null while there is money left. */
export function overProjectLimit(spend: ProjectSpend): string | null {
  if (spend.leftUsd === null || spend.leftUsd > 0) return null;
  return `This project’s cloud limit of $${spend.limitUsd!.toFixed(2)} is used up ($${spend.spentUsd.toFixed(2)} spent). Raise the project’s limit, or use your own gateway.`;
}
