import { codeWriterChoiceSchema } from './code-writer';
import { z } from 'zod';
import { cliModelNameSchema, conversationRecordV1Schema } from './domain';
import { apiConnectionSchema } from './architect';
import { contextChipSchema } from './context';
import { workLevelSchema } from './model-tiers';
import { persistedEventV1Schema } from './events';
import { type AgentId, agentIdSchema, autonomyModeSchema, executionModeSchema, providerIdSchema, routeModeSchema } from './primitives';
import { goalInputSchema } from './workbench';
import { permissionRulesSchema } from './permission-rules';
import { providerRequestTimelineSchema, type ProviderRequestTimeline } from './request-timeline';

export const agentCapabilitySchema = z
  .object({
    id: agentIdSchema,
    displayName: z.string().min(1),
    available: z.boolean(),
    state: z.enum(['ready', 'signed_out', 'not_installed', 'unavailable']),
    version: z.string().optional(),
    unavailableReason: z.string().optional(),
    command: z.string().min(1),
    signInCommand: z.string().min(1),
    // The official one-line install for this machine's OS, shown when the CLI is missing.
    installCommand: z.string().min(1).optional(),
    installUrl: z.string().url(),
    supportsRoutes: z.array(routeModeSchema),
    supportsAutonomy: z.array(autonomyModeSchema),
  })
  .strict();

/**
 * How the agent words what it tells the person. 'plain' is the default: short sentences, everyday words, and every
 * technical term explained the first time it appears.
 */
export const RESPONSE_STYLES = ['plain', 'concise', 'detailed', 'technical'] as const;
export const responseStyleSchema = z.enum(RESPONSE_STYLES);
export type ResponseStyle = z.infer<typeof responseStyleSchema>;

export const RESPONSE_STYLE_LABEL: Record<ResponseStyle, string> = {
  plain: 'Plain words',
  concise: 'Concise',
  detailed: 'Detailed',
  technical: 'Technical',
};

export const RESPONSE_STYLE_DESCRIPTION: Record<ResponseStyle, string> = {
  plain: 'Short sentences and everyday words. Explains any technical term the first time it appears.',
  concise: 'The answer and nothing else. No background, no recap.',
  detailed: 'Walks through what was done and why, step by step.',
  technical: 'Precise engineering language. Assumes you know the codebase.',
};

/**
 * How many helper agents the agent may run alongside itself on a job.
 * - auto: the agent decides. A large job with separate parts is split and given helpers; a small one is not.
 * - a number: up to that many helpers at once. The agent is told to split the job into that many independent parts.
 * - off: no helpers; the agent does all the work itself.
 * A string, so the composer can offer it as a plain choice and keep it as one.
 */
export const HELPER_CHOICES = ['auto', 'off', '2', '3', '4', '5', '6', '8'] as const;
export const helperChoiceSchema = z.enum(HELPER_CHOICES);
export type HelperChoice = z.infer<typeof helperChoiceSchema>;

export const HELPER_CHOICE_LABEL: Record<HelperChoice, string> = {
  auto: 'Agents: auto',
  off: 'Agents: 1',
  '2': 'Agents: 2',
  '3': 'Agents: 3',
  '4': 'Agents: 4',
  '5': 'Agents: 5',
  '6': 'Agents: 6',
  '8': 'Agents: 8',
};

export const HELPER_CHOICE_DESCRIPTION: Record<HelperChoice, string> = {
  auto: 'It decides. A large job with separate parts gets helper agents; a small one does not.',
  off: 'One agent does everything. No helpers.',
  '2': 'Up to 2 helper agents at once, working side by side.',
  '3': 'Up to 3 helper agents at once, working side by side.',
  '4': 'Up to 4 helper agents at once, working side by side.',
  '5': 'Up to 5 helper agents at once, working side by side.',
  '6': 'Up to 6 helper agents at once, working side by side.',
  '8': 'Up to 8 helper agents at once, working side by side.',
};

/** The most helpers a choice allows at once: null when the agent decides, 0 for none. */
export function helperLimitOf(choice: HelperChoice | undefined): number | null {
  if (!choice || choice === 'auto') return null;
  return choice === 'off' ? 0 : Number(choice);
}
/** Thinking effort, in the words the CLIs themselves use. */
export const REASONING_EFFORTS = ['none', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
export const reasoningEffortSchema = z.enum(REASONING_EFFORTS);
export type ReasoningEffort = z.infer<typeof reasoningEffortSchema>;

export const taskScopeSchema = z.object({
  /** Project-relative paths the guard may allow this task to edit. */
  allowedFiles: z.array(z.string().trim().min(1).max(2_000).refine((value) => {
    const normalized = value.replace(/\\/g, '/');
    return !normalized.startsWith('/') && !/^[a-z]:/i.test(normalized) && !normalized.split('/').includes('..');
  }, 'Task file paths must stay inside the project.')).max(100),
  /** The task's verification command; null means no task-specific check was agreed. */
  checkCommand: z.string().trim().max(1_000).nullable(),
}).strict();
export type TaskScope = z.infer<typeof taskScopeSchema>;

export const agentRunRequestSchema = z
  .object({
    conversationId: z.string().min(1),
    // Room for a review that carries a whole change; what a person types is far shorter.
    prompt: z.string().trim().min(1).max(100_000),
    clientMessageId: z.string().min(1).max(128).optional(),
    maxCostUsd: z.number().positive().max(100).optional(),
    agent: agentIdSchema,
    execution: executionModeSchema.optional(),
    route: routeModeSchema,
    autonomy: autonomyModeSchema,
    goal: goalInputSchema.optional(),
    skills: z.array(z.string().min(1).max(200)).max(50).optional(),
    selectedPaths: z.array(z.string().min(1).max(2_000)).max(50).optional(),
    contextChips: z.array(contextChipSchema).max(50).optional(),
    // Model for this run only. Without it the run uses the model from Settings (or the CLI's own default).
    model: cliModelNameSchema.optional(),
    // How the agent words its replies; without it the run uses plain words.
    responseStyle: responseStyleSchema.optional(),
    // How many helper agents this run may use. Without it the agent decides.
    helpers: helperChoiceSchema.optional(),
    // The model this run hands code writing to. Only a normal chat sends it.
    codeWriter: codeWriterChoiceSchema.optional(),
    // How hard the agent thinks on this run. Only agents that take an effort setting (see CLI_EFFORT_LEVELS) use it.
    reasoning: reasoningEffortSchema.optional(),
    // How heavy the work is, when the caller already knows (a workflow step judged on its own prompt). Without it,
    // and without a model, KAI estimates it from the prompt to pick a model.
    effort: workLevelSchema.optional(),
    // Start a new agent session even if the conversation could resume one. Team parts use this so a reviewer
    // never inherits the session of the agent that wrote the code.
    freshSession: z.boolean().optional(),
    // The project's allow/ask/deny rules. API runs enforce them directly; a CLI run gets the whole-tool denials
    // its harness can express (Claude Code), because a CLI's own tool loop cannot be intercepted.
    permissionRules: permissionRulesSchema.optional(),
    // The API connection this run talks to, when it is not the one in Settings. A role in the Architect / Implementer
    // split carries its own, so two roles can use different providers, keys or a model on this computer. Only an
    // `api` run reads it.
    apiConnection: apiConnectionSchema.optional(),
    // The person's own request, when this run is one step in carrying it out and its prompt is something KAI wrote: a
    // role's prompt in the Architect / Implementer split, or Auto's "the task is not finished" reminder. What KAI files
    // about a run (the lesson for the brain, the note in the project's memory) names this instead of the step's own
    // prompt, which is machinery and not something worth remembering.
    taskText: z.string().trim().min(1).max(20_000).optional(),
    // A short line shown as this run's message in the conversation, when the prompt is a long brief KAI wrote (a crew's
    // task or question to the Lead). The run still receives the full prompt; only what the log shows is shortened.
    displayText: z.string().min(1).max(20_000).optional(),
    /** Labels a KAI-written continuation in the transcript without changing its model-facing user role. */
    displaySource: z.enum(['user', 'kai']).optional(),
    /** Anything that publishes is put to the person first, whatever the access level. Auto sets it on every turn. */
    askBeforePublish: z.boolean().optional(),
    /** A call about one piece of a build: it is sent a short context, without notes and memories from other work. */
    focusedContext: z.boolean().optional(),
    /** Starts from this prompt alone, without the conversation's earlier turns: a second attempt with a clear head. */
    cleanContext: z.boolean().optional(),
    /** Files and check agreed for this individual task; the change guard and Auto's finish check hold the run to them. */
    taskScope: taskScopeSchema.optional(),
    /** Marks a request as a Crew worker so Crew-only approval rules never affect other scoped builds. */
    crewRunId: z.string().min(1).max(100).optional(),
    /** Main-process decision only; renderer input is overwritten from the persisted conversation setting. */
    runOnItsOwn: z.boolean().optional(),
    /**
     * Main-process decision only, set from the persisted conversation setting and the project's git state: what a run
     * on its own may do with git in a project it may publish to. `canCommit` admits the plain `git commit`, and
     * `canPush` the plain `git push`, and only in a repository (a remote is needed to push). Renderer input is dropped.
     */
    canCommit: z.boolean().optional(),
    canPush: z.boolean().optional(),
    /** Set by a crew whose person is away: which development commands a command-line Claude may run without asking. */
    crewCommands: z.enum(['build', 'build-with-installs', 'check']).optional(),
    // Which side of the split this run is. The Architect only plans and reviews, changes nothing, and files no lesson.
    splitRole: z.enum(['architect', 'implementer']).optional(),
    /**
     * The most tool rounds this one run may take before it is asked to wrap up and report. Set for a local builder's turn
     * in the Architect split, so a stuck small model hands back to the Architect in minutes instead of working for hours.
     */
    toolRoundLimit: z.number().int().min(1).max(1_000).optional(),
    /** Maximum provider reply cut-offs to resume on this turn. Crew local builders use this to end a looping card. */
    maxReplyCutoffs: z.number().int().min(1).max(10).optional(),
  })
  .strict();

// These are the models verified against the signed-in desktop account.  A model
// can still be typed when a different account or provider supports it.
export const CLI_MODEL_SUGGESTIONS: Record<AgentId, readonly string[]> = {
  claude: [
    'opus',
    'sonnet',
    'haiku',
    'claude-fable-5-2',
    'claude-opus-5-6',
    'claude-sonnet-5-6',
    'claude-haiku-5-5',
    'claude-fable-5-1',
    'claude-opus-5',
    'claude-opus-5-5',
    'claude-sonnet-5-5',
  ],
  codex: [
    'gpt-6.3-astra',
    'gpt-6.2-astra',
    'gpt-6.2-sol',
    'gpt-6.1-sol',
    'gpt-6-astra',
    'gpt-6.1-terra',
    'gpt-6-sol',
    'gpt-6-luna',
    'gpt-5.6-sol',
    'gpt-5.6-terra',
    'gpt-5.6-luna',
  ],
  qwen: [
    'qwen3.8-max',
    'qwen3.8-max-0902',
    'qwen3.8-flash',
    'qwen3.8-27b',
    'qwen3-coder-plus',
    'qwen3-coder-flash',
    'qwen-coder-plus',
  ],
  gemini: [
    'gemini-4-argon',
    'gemini-3.8-pro',
    'gemini-3.8-flash',
    'gemini-3.5-flash',
    'pro',
    'flash',
  ],
  kimi: [
    'kimi-for-coding',
  ],
};

/**
 * The thinking-effort levels each CLI accepts, from its own `--help`: Claude Code has `--effort`, and Codex reads
 * `model_reasoning_effort` from its config. The others have no such setting, so they list nothing and the composer
 * shows no effort control for them.
 */
export const CLI_EFFORT_LEVELS: Record<AgentId, readonly ReasoningEffort[]> = {
  claude: ['low', 'medium', 'high', 'xhigh', 'max'],
  codex: ['low', 'medium', 'high'],
  qwen: [],
  gemini: [],
  kimi: [],
};

export const REASONING_LABEL: Record<ReasoningEffort, string> = {
  none: 'None',
  low: 'Light',
  medium: 'Balanced',
  high: 'Deep',
  xhigh: 'Very deep',
  max: 'Maximum',
};


/** True when `effort` is something this agent's CLI accepts. */
export function effortFitsAgent(agent: AgentId, effort: string | undefined): effort is ReasoningEffort {
  return Boolean(effort) && (CLI_EFFORT_LEVELS[agent] as readonly string[]).includes(effort as string);
}

/**
 * True when `model` is one of the names KAI lists for a *different* agent. A model typed by hand for this agent is
 * left alone; a name that is plainly another agent's (a Codex model on a Claude run) is not, because the CLI
 * rejects it and the run fails before it starts.
 */
export function modelBelongsToOtherAgent(agent: AgentId, model: string): boolean {
  if (!model || CLI_MODEL_SUGGESTIONS[agent].includes(model)) return false;
  return (Object.keys(CLI_MODEL_SUGGESTIONS) as AgentId[]).some((other) => other !== agent && CLI_MODEL_SUGGESTIONS[other].includes(model));
}

export const agentRunResultSchema = z
  .object({
    conversation: conversationRecordV1Schema,
    status: z.enum(['completed', 'failed']),
    output: z.string(),
    error: z.string().optional(),
    /**
     * The person stopped this run rather than it breaking. `status` is still `failed` — a stopped run did not
     * complete — but there is no `error` and no red box, so anything deciding what a run means reads this rather
     * than matching the word "cancel" inside the error text.
     */
    cancelled: z.boolean().optional(),
    // The CLI reported that it is signed out; the UI offers Sign in.
    signInRequired: z.boolean().optional(),
    costUsd: z.number().nonnegative().optional(),
    /** Number of provider output/thinking cut-offs resumed during this run. */
    replyCutoffs: z.number().int().min(0).max(20).optional(),
    /** Privacy-safe timing and usage metadata; never contains prompt or response text. */
    performance: z.object({
      actualModel: z.string().trim().min(1).max(200).optional(),
      firstResponseMs: z.number().int().nonnegative().optional(),
      firstTextMs: z.number().int().nonnegative().optional(),
      providerDurationMs: z.number().int().nonnegative().optional(),
      inputTokens: z.number().int().nonnegative().optional(),
      outputTokens: z.number().int().nonnegative().optional(),
      timeline: providerRequestTimelineSchema.optional(),
    }).strict().optional(),
  })
  .strict();

export const agentCancelInputSchema = z
  .object({
    conversationId: z.string().min(1),
  })
  .strict();

export const agentSignInInputSchema = z
  .object({
    agent: agentIdSchema,
  })
  .strict();

export const agentSignInResultSchema = z
  .object({
    agent: agentIdSchema,
    started: z.boolean(),
    command: z.string().min(1),
    message: z.string().min(1),
  })
  .strict();

export const agentApprovalResponseInputSchema = z
  .object({
    conversationId: z.string().min(1),
    requestId: z.string().min(1),
    approved: z.boolean(),
    // The option text the person picked, for a request that asked a question rather than asked for permission
    // (`approval.request` events carrying `options`). Absent for an ordinary allow/deny response.
    answer: z.string().min(1).max(2_000).optional(),
    /** Allow this and everything else the conversation asks permission for, starting with the run in progress. */
    fullAccess: z.boolean().optional(),
  })
  .strict();

export const directApiCapabilitySchema = z
  .object({
    enabled: z.boolean(),
    available: z.boolean(),
    provider: providerIdSchema,
    displayName: z.string().min(1),
    model: z.string(),
    baseUrl: z.string().url(),
    credentialId: z.string().min(1),
    credentialStored: z.boolean(),
    supportsStreaming: z.boolean(),
    supportsTools: z.boolean(),
    unavailableReason: z.string().optional(),
  })
  .strict();

export const agentRunEventSchema = z
  .object({
    conversationId: z.string().min(1),
    event: persistedEventV1Schema,
  })
  .strict();

/**
 * A run arriving and leaving, announced to every window. A window renders an agent's events only for the
 * conversations it has taken up, and the composer's own send was the only thing that ever took one up — so a run
 * started in the main process worked with nothing appearing in the conversation it was working in.
 */
export const agentRunStateSchema = z
  .object({
    conversationId: z.string().min(1),
    status: z.enum(['started', 'finished']),
  })
  .strict();

export type AgentCapability = z.infer<typeof agentCapabilitySchema>;
export type AgentRunRequest = z.infer<typeof agentRunRequestSchema>;
export type AgentRunResult = z.infer<typeof agentRunResultSchema>;
export type AgentCancelInput = z.infer<typeof agentCancelInputSchema>;
export type AgentSignInInput = z.infer<typeof agentSignInInputSchema>;
export type AgentSignInResult = z.infer<typeof agentSignInResultSchema>;
export type AgentApprovalResponseInput = z.infer<typeof agentApprovalResponseInputSchema>;
export type DirectApiCapability = z.infer<typeof directApiCapabilitySchema>;
export type AgentRunEvent = z.infer<typeof agentRunEventSchema>;
export type AgentRunState = z.infer<typeof agentRunStateSchema>;

/**
 * The CLIs that can run on a plain API key instead of a subscription sign-in, and the environment variables each one
 * reads it from. Qwen is left out: it also needs a base URL and a model that belong together, which is what the
 * Universal Proxy card is for.
 */
export const CLI_API_KEY_ENV: Partial<Record<AgentId, readonly string[]>> = {
  claude: ['ANTHROPIC_API_KEY'],
  codex: ['OPENAI_API_KEY', 'CODEX_API_KEY'],
  gemini: ['GEMINI_API_KEY'],
  kimi: ['KIMI_MODEL_API_KEY'],
};

/** Where a CLI's own API key is kept in the OS vault. */
export function cliApiKeyCredentialId(agent: AgentId): string {
  return `cli.${agent}.apikey`;
}
