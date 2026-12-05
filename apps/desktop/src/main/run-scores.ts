import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { runScoreSchema, type AgentId, type AgentScorecard, type RunScore, type WorkLevel } from '@kai/contracts';

const MAX_STORED = 500;
/** Only the most recent runs in a bucket count, so an agent that improves is not held back by old failures. */
const RECENT_WINDOW = 30;
export const MIN_RUNS_TO_JUDGE = 5;
/** An agent is sent up a level only when more than this share of its recent runs went wrong. */
export const ESCALATE_ABOVE_FAILURE_RATE = 0.5;

const NEXT_LEVEL: Record<WorkLevel, WorkLevel> = { light: 'standard', standard: 'heavy', heavy: 'heavy' };

export class RunScoreStore {
  constructor(private readonly file: string) {}

  async list(): Promise<RunScore[]> {
    try {
      const parsed = JSON.parse(await fs.readFile(this.file, 'utf8')) as unknown[];
      return parsed.flatMap((item) => {
        const score = runScoreSchema.safeParse(item);
        return score.success ? [score.data] : [];
      });
    } catch {
      return [];
    }
  }

  async add(score: RunScore): Promise<void> {
    const next = [...(await this.list()), score].slice(-MAX_STORED);
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    await fs.writeFile(`${this.file}.tmp`, JSON.stringify(next), 'utf8');
    await fs.rename(`${this.file}.tmp`, this.file);
  }
}

/** Aggregate only timing and usage metadata; prompts, responses, paths, and project names are never included. */
export function performanceReport(scores: readonly RunScore[]): string {
  const measured = scores.filter((score) => score.firstResponseMs !== undefined
    || score.firstTextMs !== undefined || score.providerDurationMs !== undefined);
  const groups = new Map<string, RunScore[]>();
  for (const score of measured) {
    const model = score.providerModel ?? score.model ?? 'Model not reported';
    const host = score.modelHost ?? 'unknown';
    const key = `${model}\0${host}`;
    groups.set(key, [...(groups.get(key) ?? []), score]);
  }
  const lines = [
    '## Response speed and usage',
    '',
    `Runs with response timing: ${measured.length} of ${scores.length}.`,
    '',
    '| Model | Host | Samples | Median first model activity | Median first visible text | Median provider time | Median input tokens | Median output tokens | Effective output tok/s* |',
    '| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
  ];
  const formatMs = (values: Array<number | undefined>): string => {
    const valuesOnly = values.filter((value): value is number => value !== undefined);
    return valuesOnly.length ? `${Math.round(median(valuesOnly))} ms` : '—';
  };
  const formatTokens = (values: Array<number | undefined>): string => {
    const valuesOnly = values.filter((value): value is number => value !== undefined);
    return valuesOnly.length ? String(Math.round(median(valuesOnly))) : '—';
  };
  const formatRate = (group: readonly RunScore[]): string => {
    const values = group.flatMap((row) => row.outputTokens !== undefined && row.providerDurationMs !== undefined && row.providerDurationMs > 0
      ? [row.outputTokens * 1_000 / row.providerDurationMs]
      : []);
    return values.length ? median(values).toFixed(1) : '—';
  };
  for (const [key, group] of [...groups.entries()].sort((left, right) => right[1].length - left[1].length)) {
    const [model, host] = key.split('\0');
    lines.push(`| ${escapeTable(model ?? 'Model not reported')} | ${host} | ${group.length} | ${formatMs(group.map((row) => row.firstResponseMs))} | ${formatMs(group.map((row) => row.firstTextMs))} | ${formatMs(group.map((row) => row.providerDurationMs))} | ${formatTokens(group.map((row) => row.inputTokens))} | ${formatTokens(group.map((row) => row.outputTokens))} | ${formatRate(group)} |`);
  }
  if (!measured.length) lines.push('| No timing data yet | — | 0 | — | — | — | — | — | — |');
  lines.push('',
    '“First model activity” is the first streamed text, reasoning, or tool event in a provider request. “First visible text” is measured from KAI sending the run. Provider time sums API request and stream time, excluding tool work and automatic checks. *Effective output tok/s divides reported output tokens by provider time, so it includes prompt processing and waiting; it is not pure decode speed. Older records do not contain these measurements.',
  );
  return lines.join('\n');
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

function escapeTable(value: string): string {
  return value.replace(/[|\r\n]/g, ' ');
}

/** A run counts as clean when it finished, and neither its checks nor a fix round said otherwise. */
export function isCleanRun(score: RunScore): boolean {
  // Missing verification is not evidence of success. Only explicit passing checks qualify.
  return score.completed && score.checkPassed === true && score.fixRounds === 0;
}

/**
 * A run that went wrong: it did not finish, a check failed, or it needed a fix round. A run with no check is neither
 * clean nor failed, so agents are never moved up a level just because nothing verified their work.
 */
export function isFailedRun(score: RunScore): boolean {
  return !score.completed || score.checkPassed === false || score.fixRounds > 0;
}

export function summarizeScores(scores: readonly RunScore[], options: { byModel?: boolean } = {}): AgentScorecard[] {
  // Which agents are sent up a level is decided per agent, whichever way the cards are split.
  const sentUp = new Set(options.byModel ? summarizeScores(scores).filter((card) => card.escalated).map((card) => `${card.agent}|${card.execution}|${card.level}`) : []);
  const buckets = new Map<string, RunScore[]>();
  for (const score of scores) {
    // An agent run through the API is only a name KAI files it under: the model is who did the work.
    const key = `${score.agent}|${score.execution}|${score.level}${options.byModel ? `|${score.model ?? ''}` : ''}`;
    buckets.set(key, [...(buckets.get(key) ?? []), score]);
  }
  return [...buckets.values()]
    .map((entries): AgentScorecard => {
      const recent = entries.slice(-RECENT_WINDOW);
      const first = recent[0]!;
      const clean = recent.filter(isCleanRun).length;
      const failed = recent.filter(isFailedRun).length;
      const durations = recent.map((entry) => entry.durationMs).sort((a, b) => a - b);
      const middle = Math.floor(durations.length / 2);
      const median = durations.length % 2 ? durations[middle]! : (durations[middle - 1]! + durations[middle]!) / 2;
      const cleanRate = clean / recent.length;
      return {
        agent: first.agent,
        execution: first.execution,
        ...(options.byModel && first.model ? { model: first.model } : {}),
        level: first.level,
        runs: recent.length,
        checkedRuns: recent.filter((entry) => entry.checkPassed !== null).length,
        passedRuns: recent.filter((entry) => entry.checkPassed === true).length,
        cleanRuns: clean,
        cleanRate,
        medianDurationMs: median,
        totalCostUsd: recent.reduce((sum, entry) => sum + (entry.costUsd ?? 0), 0),
        escalated: options.byModel
          ? sentUp.has(`${first.agent}|${first.execution}|${first.level}`)
          : first.execution === 'cli' && first.level !== 'heavy' && recent.length >= MIN_RUNS_TO_JUDGE && failed / recent.length > ESCALATE_ABOVE_FAILURE_RATE,
      };
    })
    .sort((a, b) => a.agent.localeCompare(b.agent) || a.execution.localeCompare(b.execution) || (a.model ?? '').localeCompare(b.model ?? '') || levelRank(a.level) - levelRank(b.level));
}

function levelRank(level: WorkLevel): number {
  return level === 'light' ? 0 : level === 'standard' ? 1 : 2;
}

/**
 * The level to use for a request once the agent's own record is taken into account: an agent that keeps failing at
 * a level gets that kind of work handed to a stronger model instead.
 */
export function escalatedLevel(level: WorkLevel, agent: AgentId, scores: readonly RunScore[]): { level: WorkLevel; why?: string } {
  const card = summarizeScores(scores).find((entry) => entry.agent === agent && entry.execution === 'cli' && entry.level === level);
  if (!card?.escalated) return { level };
  const next = NEXT_LEVEL[level];
  return {
    level: next,
    why: `${agent} has had trouble with its last ${card.runs} ${level} runs, so this goes one level up`,
  };
}
