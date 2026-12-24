import { z } from 'zod';
import { permissionRulesSchema } from './permission-rules';
import { apiConnectionSchema } from './architect';
import { agentIdSchema, providerIdSchema, routeModeSchema } from './primitives';
import { providerRequestTimelineSchema } from './request-timeline';

/**
 * Per-project automation. It lives with the user's project preferences (never in the repository), so a cloned
 * project cannot make KAI run commands the user did not set up.
 */
export const projectHookSchema = z
  .object({
    command: z.string().trim().min(1).max(2_000),
    timeoutSeconds: z.number().int().min(1).max(600).optional(),
    /** A tool-name glob for `preTool`/`postTool`; blank means every tool. */
    tool: z.string().trim().max(200).optional(),
  })
  .strict();
export type ProjectHook = z.infer<typeof projectHookSchema>;

export const PROJECT_HOOK_EVENTS = ['beforeRun', 'afterEdit', 'afterRun', 'preTool', 'postTool'] as const;
export type ProjectHookEvent = (typeof PROJECT_HOOK_EVENTS)[number];

export const MAX_AUTO_FIX_ROUNDS = 5;

export const projectAutomationSchema = z
  .object({
    /** After a run that changed files, run the project's checks and send failures back to the agent. */
    autoCheck: z
      .object({
        enabled: z.boolean(),
        /** Blank means the command KAI detects from the project (npm test, cargo test, and so on). */
        command: z.string().trim().max(2_000).optional(),
        maxRounds: z.number().int().min(1).max(MAX_AUTO_FIX_ROUNDS),
        /**
         * Keep sending failures back until the check passes, the agent stops making progress, or the person presses
         * Stop. `maxRounds` is then how often KAI reports progress.
         */
        untilPasses: z.boolean().optional(),
      })
      .strict()
      .optional(),
    hooks: z
      .object({
        /** A non-zero exit stops the run; anything printed is given to the agent as context. */
        beforeRun: z.array(projectHookSchema).max(5).optional(),
        /** After a run changed files, for example a formatter. Failures are reported, not fatal. */
        afterEdit: z.array(projectHookSchema).max(5).optional(),
        /** After everything else, for example a notification. Failures are reported, not fatal. */
        afterRun: z.array(projectHookSchema).max(5).optional(),
        /**
         * Before one tool call. A non-zero exit blocks the call; stdout is reported to the agent as the reason.
         * Only KAI's own API runs can intercept a call this way.
         */
        preTool: z.array(projectHookSchema).max(20).optional(),
        /** After one tool call. stdout is appended to the tool result the model sees. */
        postTool: z.array(projectHookSchema).max(20).optional(),
      })
      .strict()
      .optional(),
    /** User-owned allow/ask/deny rules for this project. Never read from the repository. */
    permissionRules: permissionRulesSchema.optional(),
    /** A second model reads the change against the request before the run is called done. */
    review: z.object({ enabled: z.boolean() }).strict().optional(),
  })
  .strict();
export type ProjectAutomation = z.infer<typeof projectAutomationSchema>;

export function hasProjectAutomation(automation: ProjectAutomation | undefined): automation is ProjectAutomation {
  if (!automation) return false;
  const hooks = automation.hooks;
  return Boolean(
    automation.autoCheck?.enabled
      || automation.review?.enabled
      || hooks?.beforeRun?.length
      || hooks?.afterEdit?.length
      || hooks?.afterRun?.length
      || hooks?.preTool?.length
      || hooks?.postTool?.length,
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Scheduled goals

const timeOfDaySchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use a 24-hour time such as 07:30.');

export const scheduleFrequencySchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('interval'), everyMinutes: z.number().int().min(15).max(10_080) }).strict(),
  z.object({ kind: z.literal('daily'), at: timeOfDaySchema }).strict(),
  // The run picks its own next gap (see main/self-paced.ts). `everyMinutes` is the first gap and the fallback when a
  // run does not say; `maxMinutes` is the longest wait it may choose.
  z.object({ kind: z.literal('selfPaced'), everyMinutes: z.number().int().min(15).max(10_080), maxMinutes: z.number().int().min(15).max(10_080) }).strict(),
]);
export type ScheduleFrequency = z.infer<typeof scheduleFrequencySchema>;

/** A scheduled run cannot answer questions, so it either only reads (plan) or is trusted to act (full). */
export const scheduleAutonomySchema = z.enum(['plan', 'full']);

export const scheduleInputSchema = z
  .object({
    id: z.string().min(1).optional(),
    projectId: z.string().min(1),
    name: z.string().trim().min(1).max(120),
    prompt: z.string().trim().min(1).max(20_000),
    agent: agentIdSchema,
    execution: z.enum(['cli', 'api']),
    route: routeModeSchema,
    autonomy: scheduleAutonomySchema,
    frequency: scheduleFrequencySchema,
    enabled: z.boolean(),
  })
  .strict();
export type ScheduleInput = z.infer<typeof scheduleInputSchema>;

export const scheduleSchema = scheduleInputSchema
  .extend({
    id: z.string().min(1),
    createdAt: z.string().min(1),
    lastRunAt: z.string().optional(),
    lastStatus: z.enum(['completed', 'failed']).optional(),
    lastSummary: z.string().max(500).optional(),
    lastConversationId: z.string().optional(),
    /** When a self-paced schedule's last run asked to be looked at again. */
    nextRunAt: z.string().optional(),
  })
  .strict();
export type Schedule = z.infer<typeof scheduleSchema>;

export const scheduleIdInputSchema = z.object({ id: z.string().min(1) }).strict();
export const scheduleListInputSchema = z.object({ projectId: z.string().min(1) }).strict();

// ---------------------------------------------------------------------------------------------------------------
// Evals: a saved task, replayed against any agent from the same starting point

export const evalCaseInputSchema = z
  .object({
    projectId: z.string().min(1),
    name: z.string().trim().min(1).max(120),
    prompt: z.string().trim().min(1).max(20_000),
    /** The command whose exit code decides pass or fail. */
    check: z.string().trim().min(1).max(2_000),
    /** The commit the task starts from. Blank means the project's current commit. */
    baseRef: z.string().trim().max(200).optional(),
    /** Files put back to how they started before the check runs, so the task cannot pass by changing its own check. */
    protect: z.array(z.string().trim().min(1).max(500).refine((value) => {
      const normalized = value.replace(/\\/g, '/');
      return !normalized.startsWith('/') && !/^[a-z]:/i.test(normalized) && !normalized.split('/').includes('..');
    }, 'Protected files must stay inside the project.')).max(50).optional(),
  })
  .strict();
export type EvalCaseInput = z.infer<typeof evalCaseInputSchema>;

export const evalCaseSchema = evalCaseInputSchema
  .extend({ id: z.string().min(1), baseRef: z.string().min(1), createdAt: z.string().min(1) })
  .strict();
export type EvalCase = z.infer<typeof evalCaseSchema>;

export const evalRunInputSchema = z
  .object({
    caseId: z.string().min(1),
    projectId: z.string().min(1),
    agent: agentIdSchema,
    execution: z.enum(['cli', 'api']),
    route: routeModeSchema,
    model: z.string().trim().max(100).optional(),
    /** Which API provider answers, for a run in API mode. Without it the one in Settings does. */
    apiConnection: z.lazy(() => apiConnectionSchema).optional(),
  })
  .strict();
export type EvalRunInput = z.infer<typeof evalRunInputSchema>;

export const evalResultSchema = z
  .object({
    id: z.string().min(1),
    caseId: z.string().min(1),
    projectId: z.string().min(1),
    agent: agentIdSchema,
    execution: z.enum(['cli', 'api']),
    route: routeModeSchema,
    model: z.string().optional(),
    /** The API provider that answered, for a run in API mode. */
    provider: z.string().max(60).optional(),
    startedAt: z.string().min(1),
    durationMs: z.number().nonnegative(),
    /** Whether the agent finished without failing. */
    agentCompleted: z.boolean(),
    passed: z.boolean(),
    checkExitCode: z.number().int().nullable(),
    filesChanged: z.number().int().nonnegative(),
    costUsd: z.number().nonnegative().optional(),
    error: z.string().max(2_000).optional(),
    outputTail: z.string().max(4_000),
  })
  .strict();
export type EvalResult = z.infer<typeof evalResultSchema>;

export const evalOverviewSchema = z
  .object({ cases: z.array(evalCaseSchema), results: z.array(evalResultSchema) })
  .strict();
export type EvalOverview = z.infer<typeof evalOverviewSchema>;

/** Who the nightly benchmark tests: one agent and model, run the way a real job would run it. */
export const benchmarkTargetSchema = z
  .object({
    agent: agentIdSchema,
    execution: z.enum(['cli', 'api']),
    route: routeModeSchema,
    model: z.string().trim().max(100).optional(),
    apiConnection: z.lazy(() => apiConnectionSchema).optional(),
  })
  .strict();
export type BenchmarkTarget = z.infer<typeof benchmarkTargetSchema>;

/** The nightly benchmark is off until the person switches it on and ticks which models it tests. */
export const benchmarkNightlySettingsSchema = z
  .object({
    enabled: z.boolean().default(false),
    at: timeOfDaySchema.default('03:00'),
    targets: z.array(benchmarkTargetSchema).max(12).default([]),
  })
  .strict();
export type BenchmarkNightlySettings = z.infer<typeof benchmarkNightlySettingsSchema>;
export const DEFAULT_BENCHMARK_NIGHTLY: BenchmarkNightlySettings = { enabled: false, at: '03:00', targets: [] };

/** One target's result for one night of the benchmark. Small on purpose, so months of nights stay cheap to keep. */
export const benchmarkNightSchema = z
  .object({
    /** The local calendar day the night started on, YYYY-MM-DD. */
    night: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    at: z.string().min(1),
    /** Stable id of the target (see `benchmarkTargetKey`), so nights of the same model line up. */
    key: z.string().min(1).max(300),
    label: z.string().max(200),
    kaiVersion: z.string().max(40),
    passed: z.number().int().nonnegative(),
    total: z.number().int().nonnegative(),
    /** Names of the tasks that failed, so a drop says which ones. */
    failed: z.array(z.string().max(200)).max(100),
    durationMs: z.number().nonnegative(),
    costUsd: z.number().nonnegative().optional(),
  })
  .strict();
export type BenchmarkNight = z.infer<typeof benchmarkNightSchema>;

/** A model whose latest night passed clearly fewer tasks than its recent usual. */
export const benchmarkRegressionSchema = z
  .object({ key: z.string(), label: z.string(), latest: z.number(), usual: z.number(), drop: z.number(), night: z.string(), failed: z.array(z.string()) })
  .strict();
export type BenchmarkRegression = z.infer<typeof benchmarkRegressionSchema>;

/** What the Usage page shows about the nightly benchmark. */
export const benchmarkOverviewSchema = z
  .object({
    nights: z.array(benchmarkNightSchema),
    regressions: z.array(benchmarkRegressionSchema),
    running: z.boolean(),
    lastRunAt: z.string().optional(),
  })
  .strict();
export type BenchmarkOverview = z.infer<typeof benchmarkOverviewSchema>;

/** The level KAI runs a model at, and what that level rests on. */
export const modelLevelSchema = z
  .object({
    key: z.string(),
    provider: z.string(),
    model: z.string(),
    tier: z.enum(['strong', 'capable', 'weak']),
    /** manual: your choice; benchmark: its latest night; probe: the quick test; name: a guess from its name. */
    source: z.enum(['manual', 'benchmark', 'probe', 'name']),
    adjusted: z.enum(['up', 'down']).optional(),
    editStyle: z.enum(['replace', 'patch']).optional(),
    probe: z.object({ passed: z.number(), total: z.number(), at: z.string() }).strict().optional(),
  })
  .strict();
export type ModelLevel = z.infer<typeof modelLevelSchema>;
export const modelTestInputSchema = z.object({ provider: z.string().min(1).max(60), model: z.string().trim().min(1).max(200) }).strict();
export type ModelTestInput = z.infer<typeof modelTestInputSchema>;

export const evalCaseDeleteInputSchema = z.object({ projectId: z.string().min(1), caseId: z.string().min(1) }).strict();
export const evalListInputSchema = z.object({ projectId: z.string().min(1) }).strict();

// ---------------------------------------------------------------------------------------------------------------
// Scorecards: how each agent does on the runs the user actually gives it

export const runScoreSchema = z
  .object({
    at: z.string().min(1),
    projectId: z.string().min(1),
    agent: agentIdSchema,
    execution: z.enum(['cli', 'api']),
    model: z.string().optional(),
    providerModel: z.string().trim().min(1).max(200).optional(),
    provider: providerIdSchema.optional(),
    modelHost: z.enum(['this-computer', 'own-hardware', 'cloud']).optional(),
    level: z.enum(['light', 'standard', 'heavy']),
    completed: z.boolean(),
    /** Null when no check ran. */
    checkPassed: z.boolean().nullable(),
    /** How many automatic fix rounds the run needed. */
    fixRounds: z.number().int().nonnegative(),
    filesChanged: z.number().int().nonnegative(),
    /**
     * The paths it changed, so a later run can see that this one touched the same ground. Optional because scores
     * written before KAI kept them have only the count.
     */
    files: z.array(z.string().min(1).max(1_024)).max(100).optional(),
    durationMs: z.number().nonnegative(),
    /** First streamed model activity, recorded in milliseconds when the provider exposed it. */
    firstResponseMs: z.number().int().nonnegative().optional(),
    /** First user-visible text from submit, recorded in milliseconds. */
    firstTextMs: z.number().int().nonnegative().optional(),
    /** Sum of API request/stream durations, excluding tools and local automation checks. */
    providerDurationMs: z.number().int().nonnegative().optional(),
    inputTokens: z.number().int().nonnegative().optional(),
    outputTokens: z.number().int().nonnegative().optional(),
    /** Local provider request/stream timestamps captured by KAI; absent for older records and CLI runs. */
    requestTimeline: providerRequestTimelineSchema.optional(),
    costUsd: z.number().nonnegative().optional(),
  })
  .strict();
export type RunScore = z.infer<typeof runScoreSchema>;

export const agentScorecardSchema = z
  .object({
    agent: agentIdSchema,
    execution: z.enum(['cli', 'api']),
    /** The model these runs used, when the card is for one model. */
    model: z.string().optional(),
    level: z.enum(['light', 'standard', 'heavy']),
    runs: z.number().int().nonnegative(),
    /** Runs whose check ran, and how many of those passed. */
    checkedRuns: z.number().int().nonnegative(),
    passedRuns: z.number().int().nonnegative(),
    /** Completed with no failing check and no fix rounds. */
    cleanRuns: z.number().int().nonnegative(),
    cleanRate: z.number().min(0).max(1),
    medianDurationMs: z.number().nonnegative(),
    totalCostUsd: z.number().nonnegative(),
    /** True when this agent has done poorly enough at this level that KAI now sends the work one level up. */
    escalated: z.boolean(),
  })
  .strict();
export type AgentScorecard = z.infer<typeof agentScorecardSchema>;
