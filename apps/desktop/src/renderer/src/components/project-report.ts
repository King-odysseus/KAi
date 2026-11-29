import type { ProjectReport, ProjectStopReason } from '@kai/contracts';

const STOP_WORDS: Record<ProjectStopReason, string> = {
  finished: 'All features are done.',
  budget: 'It stopped because it reached the spending limit.',
  time: 'It stopped because it reached the time limit.',
  questions: 'It stopped because it needs your answers.',
  stopped: 'The run was stopped.',
  failed: 'It stopped because something failed.',
};

export function projectReportHeadline(report: ProjectReport): string {
  if (!report.runId) return 'No run yet.';
  const done = report.features.filter((feature) => feature.state === 'done').length;
  const progress = report.features.length === 0 ? 'No features were done.' : `${done} of ${report.features.length} features done.`;
  return `${progress} ${report.stopReason ? STOP_WORDS[report.stopReason] : 'The run has not stopped yet.'}`;
}

export function projectReportMoney(spentUsd: number, limitUsd: number | null): string {
  const spent = `$${spentUsd.toFixed(2)}`;
  return limitUsd === null ? `${spent} spent. No limit.` : `${spent} spent of $${limitUsd.toFixed(2)} limit.`;
}

export function projectReportMinutes(minutes: number | null): string {
  if (minutes === null) return 'Time not known';
  if (minutes < 1) return 'Less than a minute';
  if (minutes < 60) return `${Math.round(minutes)} min`;
  const hours = Math.floor(minutes / 60);
  const rest = Math.round(minutes % 60);
  return rest ? `${hours} hr ${rest} min` : `${hours} hr`;
}

export function projectFeatureState(state: ProjectReport['features'][number]['state']): string {
  const names: Record<ProjectReport['features'][number]['state'], string> = {
    planned: 'Waiting', building: 'Building', done: 'Done', 'set-aside': 'Set aside', skipped: 'Skipped',
  };
  return names[state];
}
