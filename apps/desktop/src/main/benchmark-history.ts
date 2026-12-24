import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {
  benchmarkNightSchema,
  type BenchmarkNight,
  type BenchmarkRegression,
  type BenchmarkTarget,
  type EvalResult,
  type EvalRunInput,
} from '@kai/contracts';
import { lastDueTime } from './scheduler';

/** Nights older than this are dropped. A model's trend over a season is what matters, not last year's builds. */
export const HISTORY_DAYS = 90;
/** A latest night must have at least this many earlier nights to compare with before it can be called a drop. */
export const MIN_NIGHTS_TO_COMPARE = 3;
/** How many earlier nights make up a model's usual score. */
export const USUAL_WINDOW = 7;
/** A night that passes this many fewer tasks than usual is flagged. One task can fail by chance; two rarely do. */
export const REGRESSION_DROP = 2;

/** One stable id per target, so the same model's nights line up even when its label is reworded. */
export function benchmarkTargetKey(target: BenchmarkTarget): string {
  const provider = target.apiConnection?.provider ?? '';
  return [target.execution, target.agent, target.route, provider, target.model?.trim() || 'default'].join(':');
}

export function benchmarkTargetLabel(target: BenchmarkTarget): string {
  const model = target.model?.trim() || 'default model';
  const via = target.execution === 'api' ? (target.apiConnection?.provider ?? 'API') : `${target.agent} CLI`;
  return `${model} (${via})`;
}

/** The local calendar day a moment falls on, as YYYY-MM-DD. */
export function nightOf(moment: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${moment.getFullYear()}-${pad(moment.getMonth() + 1)}-${pad(moment.getDate())}`;
}

export interface NightCase {
  name: string;
  result: EvalResult;
}

/** Folds one target's eval results for one night into the small record that is kept. */
export function summarizeNight(target: BenchmarkTarget, cases: readonly NightCase[], startedAt: Date, kaiVersion: string): BenchmarkNight {
  const cost = cases.reduce((sum, item) => sum + (item.result.costUsd ?? 0), 0);
  return {
    night: nightOf(startedAt),
    at: startedAt.toISOString(),
    key: benchmarkTargetKey(target),
    label: benchmarkTargetLabel(target).slice(0, 200),
    kaiVersion: kaiVersion.slice(0, 40),
    passed: cases.filter((item) => item.result.passed).length,
    total: cases.length,
    failed: cases.filter((item) => !item.result.passed).map((item) => item.name.slice(0, 200)).slice(0, 100),
    durationMs: cases.reduce((sum, item) => sum + item.result.durationMs, 0),
    ...(cost > 0 ? { costUsd: cost } : {}),
  };
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

/**
 * Whether a target's latest night passed clearly fewer tasks than its usual (the median of up to the seven nights
 * before it). Nights with a different number of tasks are not compared, because a changed benchmark is not a drop.
 */
export function regressionFor(history: readonly BenchmarkNight[], key: string): BenchmarkRegression | null {
  const nights = history.filter((night) => night.key === key).sort((a, b) => a.at.localeCompare(b.at));
  const latest = nights.at(-1);
  if (!latest) return null;
  const earlier = nights.slice(0, -1).filter((night) => night.total === latest.total).slice(-USUAL_WINDOW);
  if (earlier.length < MIN_NIGHTS_TO_COMPARE) return null;
  const usual = median(earlier.map((night) => night.passed));
  const drop = usual - latest.passed;
  if (drop < REGRESSION_DROP) return null;
  return { key, label: latest.label, latest: latest.passed, usual, drop, night: latest.night, failed: latest.failed };
}

export function regressions(history: readonly BenchmarkNight[]): BenchmarkRegression[] {
  return [...new Set(history.map((night) => night.key))].flatMap((key) => regressionFor(history, key) ?? []);
}

export class BenchmarkHistoryStore {
  constructor(private readonly file: string, private readonly now: () => Date = () => new Date()) {}

  async list(): Promise<BenchmarkNight[]> {
    try {
      const parsed = JSON.parse(await fs.readFile(this.file, 'utf8')) as unknown[];
      return parsed.flatMap((item) => {
        const night = benchmarkNightSchema.safeParse(item);
        return night.success ? [night.data] : [];
      });
    } catch {
      return [];
    }
  }

  /** Adds a night and drops any older than the kept window. */
  async add(night: BenchmarkNight): Promise<void> {
    const cutoff = this.now().getTime() - HISTORY_DAYS * 24 * 60 * 60_000;
    const kept = [...(await this.list()), night].filter((item) => new Date(item.at).getTime() >= cutoff);
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    await fs.writeFile(`${this.file}.tmp`, JSON.stringify(kept), 'utf8');
    await fs.rename(`${this.file}.tmp`, this.file);
  }
}

export interface BenchmarkNightSettings {
  enabled: boolean;
  /** 24-hour local time, such as 03:00. */
  at: string;
  targets: BenchmarkTarget[];
}

export interface BenchmarkCase {
  projectId: string;
  caseId: string;
  name: string;
}

export interface BenchmarkNightPorts {
  settings(): Promise<BenchmarkNightSettings>;
  /** Every benchmark task, set up if it is not there yet. */
  cases(): Promise<BenchmarkCase[]>;
  runEval(input: EvalRunInput): Promise<EvalResult>;
  /** True while a person's own run is going. The benchmark waits for it, so it never slows real work. */
  busy(): boolean;
  /** When the last night started, kept between launches. */
  lastRunAt(): Promise<string | undefined>;
  setLastRunAt(at: string): Promise<void>;
  kaiVersion: string;
  now?(): Date;
  sleep?(ms: number): Promise<void>;
}

const IDLE_POLL_MS = 60_000;
const TICK_MS = 5 * 60_000;

export interface NightOutcome {
  nights: BenchmarkNight[];
  regressions: BenchmarkRegression[];
}

/**
 * Runs the benchmark once a night while KAI is open, for each target the person ticked, one task at a time. A night
 * missed while KAI was closed runs once at the next chance; it never runs a backlog. Off unless switched on.
 */
export class BenchmarkNightRunner {
  private timer: NodeJS.Timeout | undefined;
  private running = false;

  constructor(private readonly store: BenchmarkHistoryStore, private readonly ports: BenchmarkNightPorts) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick().catch(() => undefined), TICK_MS);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  get isRunning(): boolean {
    return this.running;
  }

  /** Runs tonight's benchmark when it is switched on and due. The first check after switching it on only starts the clock. */
  async tick(): Promise<NightOutcome | null> {
    if (this.running) return null;
    const settings = await this.ports.settings();
    if (!settings.enabled || settings.targets.length === 0) return null;
    const now = this.now();
    const last = await this.ports.lastRunAt();
    if (!last) {
      await this.ports.setLastRunAt(now.toISOString());
      return null;
    }
    if (lastDueTime({ kind: 'daily', at: settings.at }, new Date(last), now) === null) return null;
    return this.runNight(settings.targets);
  }

  /** Runs every task for every target now, whatever the clock says. */
  async runNight(targets?: readonly BenchmarkTarget[]): Promise<NightOutcome> {
    if (this.running) throw new Error('The benchmark is already running. Try again when it finishes.');
    this.running = true;
    try {
      const chosen = targets ?? (await this.ports.settings()).targets;
      const startedAt = this.now();
      // Marked first, so a crash in the middle cannot make the same night start again on the next launch.
      await this.ports.setLastRunAt(startedAt.toISOString());
      const cases = await this.ports.cases();
      const nights: BenchmarkNight[] = [];
      for (const target of chosen) {
        const done: NightCase[] = [];
        for (const item of cases) {
          await this.waitUntilIdle();
          const result = await this.ports.runEval({
            caseId: item.caseId,
            projectId: item.projectId,
            agent: target.agent,
            execution: target.execution,
            route: target.route,
            ...(target.model ? { model: target.model } : {}),
            ...(target.execution === 'api' && target.apiConnection ? { apiConnection: target.apiConnection } : {}),
          });
          done.push({ name: item.name, result });
        }
        const night = summarizeNight(target, done, startedAt, this.ports.kaiVersion);
        await this.store.add(night);
        nights.push(night);
      }
      const history = await this.store.list();
      return { nights, regressions: nights.flatMap((night) => regressionFor(history, night.key) ?? []) };
    } finally {
      this.running = false;
    }
  }

  private async waitUntilIdle(): Promise<void> {
    while (this.ports.busy()) await (this.ports.sleep ?? defaultSleep)(IDLE_POLL_MS);
  }

  private now(): Date {
    return this.ports.now?.() ?? new Date();
  }
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
