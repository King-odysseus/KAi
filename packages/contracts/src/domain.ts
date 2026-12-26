import { z } from 'zod';
import { roleTargetSchema } from './architect';
import { leadCompletionSchema, leadCycleSchema, leadDeliverySettingsSchema } from './lead';
import { leadAccessSchema, leadEditProposalSchema } from './lead-edits';
import { architectSplitSchema, architectClosingSchema } from './architect';
import { persistedEventV1Schema } from './events';
import { experienceLevelSchema } from './experience';
import {
  agentIdSchema,
  autonomyModeSchema,
  executionModeSchema,
  permissionKeySchema,
  providerIdSchema,
  routeModeSchema,
  schemaVersionSchema,
  themeModeSchema,
  timestampSchema,
  windowBoundsSchema,
} from './primitives';
import { benchmarkNightlySettingsSchema, DEFAULT_BENCHMARK_NIGHTLY, projectAutomationSchema } from './automation';
import { notificationSettingsSchema } from './notifications';
import { referenceEntrySchema } from './context';
import { createDefaultPolicies, policySettingsSchema } from './policies';
import { autoModelSettingsSchema, createDefaultAutoModel } from './model-tiers';
import { createDefaultPromptGuide, promptGuideSettingsSchema } from './prompt-guide';
import { createDefaultRemoteAccess, remoteAccessSettingsSchema } from './remote';
import { agentTeamSchema, createDefaultAgentTeam } from './team';
import { updateSettingsSchema } from './updates';
import { usageBudgetSchema } from './usage';
import { webSearchSettingsSchema } from './web-search';
import {
  checkpointRecordSchema,
  checkpointRestoreResultSchema,
  turnFileChangeSchema,
  workbenchGoalSchema,
  workflowSchema,
} from './workbench';

export const projectRecordV1Schema = z
  .object({
    schemaVersion: schemaVersionSchema,
    id: z.string().min(1),
    name: z.string().min(1),
    path: z.string().min(1),
    createdAt: timestampSchema,
    lastOpenedAt: timestampSchema,
  })
  .strict();

export const cognitive1OverwatchSettingsSchema = z
  .object({
    enabled: z.boolean().default(false),
    provider: z.enum(['deepseek', 'claude', 'openai']).default('deepseek'),
    baseUrl: z.string().url().default('https://api.deepseek.com'),
    credentialId: z.string().min(1).default('cognitive1.overwatch'),
    model: z.string().min(1).default('deepseek-v4-pro'),
    autoRejectThreshold: z.number().min(0).max(1).default(0.85),
    autoApprove: z.boolean().default(false),
  })
  .strict();

/**
 * The second brain: another C1 daemon that gets a copy of everything KAI learns. It is how a person who already runs
 * C1 elsewhere — the standalone daemon the VS Code side uses, which commits and pushes its brain on a timer — keeps
 * one record without the two daemons writing the same files.
 */
export const cognitive1MirrorSettingsSchema = z
  .object({
    enabled: z.boolean().default(false),
    /** The other daemon's address. The standalone one listens on 9876 by default. */
    endpoint: z.string().url().default('http://127.0.0.1:9876'),
    /** Only needed when that daemon is one KAI manages, which asks for a token. */
    token: z.string().default(''),
  })
  .strict();
export type Cognitive1MirrorSettings = z.infer<typeof cognitive1MirrorSettingsSchema>;

export const cognitive1ServiceSettingsSchema = z
  .object({
    enabled: z.boolean(),
    endpoint: z.string().url(),
    dataPath: z.string().nullable(),
    mirror: cognitive1MirrorSettingsSchema.default({ enabled: false, endpoint: 'http://127.0.0.1:9876', token: '' }),
    overwatch: cognitive1OverwatchSettingsSchema.default({
      enabled: false,
      provider: 'deepseek',
      baseUrl: 'https://api.deepseek.com',
      credentialId: 'cognitive1.overwatch',
      model: 'deepseek-v4-pro',
      autoRejectThreshold: 0.85,
      autoApprove: false,
    }),
  })
  .strict();

export const proxyProviderEntrySchema = z
  .object({
    baseUrl: z.string().url(),
    credentialId: z.string().min(1).optional(),
    format: z.enum(['auto', 'anthropic', 'openai']).default('auto'),
    defaultModel: z.string().optional(),
    modelMap: z.record(z.string(), z.string()).default({}),
  })
  .strict();

export const proxyFallbackProviderSchema = z
  .object({
    baseUrl: z.string().url(),
    credentialId: z.string().min(1).optional(),
    defaultModel: z.string().optional(),
    modelMap: z.record(z.string(), z.string()).default({}),
  })
  .strict();

export const proxyModelRouteSchema = z
  .object({
    match: z.string().min(1),
    provider: z.string().min(1),
  })
  .strict();

export const proxyAgentBackendSettingsSchema = z
  .object({
    enabled: z.boolean().default(false),
    baseUrl: z.string().url(),
    credentialId: z.string().min(1).optional(),
    defaultModel: z.string().min(1),
    configModel: z.string().min(1).optional(),
  })
  .strict();

export const proxyCostBudgetSchema = z
  .object({
    daily: z.number().nonnegative().default(0),
    weekly: z.number().nonnegative().default(0),
    monthly: z.number().nonnegative().default(0),
    currency: z.string().min(1).default('USD'),
    mode: z.enum(['warn', 'block']).default('warn'),
  })
  .strict();

export const proxyHistorySettingsSchema = z
  .object({
    maxEntries: z.number().int().min(100).max(2000).default(500),
    includePromptSnippet: z.boolean().default(true),
    promptSnippetChars: z.number().int().min(100).max(2000).default(500),
    maxReplayEntries: z.number().int().min(0).max(200).default(50),
  })
  .strict();

export const proxyRetrySettingsSchema = z
  .object({
    maxRetries: z.number().int().min(0).max(10).default(3),
    baseDelayMs: z.number().int().min(100).max(30_000).default(1_000),
    maxDelayMs: z.number().int().min(1_000).max(120_000).default(30_000),
  })
  .strict();

export const proxyErrorThresholdSchema = z
  .object({
    count: z.number().int().min(1).max(100).default(5),
    windowMinutes: z.number().int().min(1).max(1_440).default(5),
  })
  .strict();

export const proxyRateLimitSettingsSchema = z
  .object({
    maxRequestsPerSecond: z.number().min(0).default(0),
  })
  .strict();

export const proxyLoggingSettingsSchema = z
  .object({
    enabled: z.boolean().default(false),
    directory: z.string().default(''),
    maxFileSizeMB: z.number().min(1).max(1_000).default(10),
  })
  .strict();

export const proxyTlsSettingsSchema = z
  .object({
    enabled: z.boolean().default(false),
    certPath: z.string().default(''),
    keyPath: z.string().default(''),
  })
  .strict();

export const proxyServiceSettingsSchema = z
  .object({
    enabled: z.boolean(),
    port: z.number().int().min(1024).max(65535),
    /** The port KAI last pointed agent config files at, so a port change can carry those routes along. */
    routedPort: z.number().int().min(1024).max(65535).optional(),
    targetBaseUrl: z.string().url(),
    defaultModel: z.string().min(1),
    credentialId: z.string().min(1),
    routeClaudeCode: z.boolean().default(false),
    routeClaudeCodeUntil: z.number().int().nonnegative().default(0),
    routeCodex: z.boolean().default(false),
    autoFallbackEnabled: z.boolean().default(false),
    autoFallbackHours: z.number().min(1).max(24).default(5),
    modelMap: z.record(z.string(), z.string()).default({}),
    customHeaders: z.record(z.string(), z.string()).default({}),
    providers: z.record(z.string(), proxyProviderEntrySchema).default({}),
    modelRouting: z.boolean().default(true),
    modelRoutes: z.array(proxyModelRouteSchema).default([]),
    agentRoutes: z.record(z.string(), z.string()).default({}),
    dualApiEnabled: z.boolean().default(false),
    fallbackProviders: z.array(proxyFallbackProviderSchema).default([]),
    kimiConfig: proxyAgentBackendSettingsSchema.default({
      enabled: false,
      baseUrl: 'https://api.kimi.com/coding/v1',
      defaultModel: 'kimi-for-coding',
    }),
    qwenConfig: proxyAgentBackendSettingsSchema.default({
      enabled: false,
      baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
      defaultModel: 'qwen-coder-plus',
      configModel: 'qwen-proxy',
    }),
    codexConfig: proxyAgentBackendSettingsSchema.default({
      enabled: false,
      baseUrl: 'https://api.openai.com/v1',
      defaultModel: 'gpt-6-astra',
      configModel: 'gpt-5.6-sol',
    }),
    costBudget: proxyCostBudgetSchema.default({ daily: 0, weekly: 0, monthly: 0, currency: 'USD', mode: 'warn' }),
    historyConfig: proxyHistorySettingsSchema.default({
      maxEntries: 500,
      includePromptSnippet: true,
      promptSnippetChars: 500,
      maxReplayEntries: 50,
    }),
    retryConfig: proxyRetrySettingsSchema.default({ maxRetries: 3, baseDelayMs: 1_000, maxDelayMs: 30_000 }),
    errorNotifyThreshold: proxyErrorThresholdSchema.default({ count: 5, windowMinutes: 5 }),
    upstreamTimeoutMs: z.number().int().min(10_000).max(3_600_000).default(3_600_000),
    stallTimeoutMs: z.number().int().min(0).max(3_600_000).default(120_000),
    rateLimit: proxyRateLimitSettingsSchema.default({ maxRequestsPerSecond: 0 }),
    maxConcurrentRequests: z.number().int().min(0).default(0),
    logging: proxyLoggingSettingsSchema.default({ enabled: false, directory: '', maxFileSizeMB: 10 }),
    tls: proxyTlsSettingsSchema.default({ enabled: false, certPath: '', keyPath: '' }),
  })
  .strict();

export const directApiSettingsSchema = z
  .object({
    enabled: z.boolean(),
    provider: providerIdSchema,
    model: z.string(),
    baseUrl: z.string().url(),
    credentialId: z.string().min(1),
  })
  .strict();

export const learningTutorSettingsSchema = z
  .object({
    enabled: z.boolean().default(true),
    provider: providerIdSchema.default('openai'),
    model: z.string().default('gpt-6-astra'),
    baseUrl: z.string().url().default('https://api.openai.com/v1'),
    credentialId: z.string().min(1).default('provider.openai'),
  })
  .strict();

/** Local-only, redacted records of agent work. Content is captured only when the user enables this setting. */
export const experienceCaptureSettingsSchema = z.object({
  enabled: z.boolean().default(false),
  includeContent: z.boolean().default(false),
  retentionDays: z.number().int().min(1).max(3650).default(365),
}).strict();

export const editorSettingsSchema = z
  .object({
    autoSave: z.boolean().default(true),
    autoSaveDelayMs: z.number().int().min(300).max(10_000).default(1_000),
    // Formats a file when the learner saves it (Ctrl+S or the Save button); autosave never reformats mid-typing.
    formatOnSave: z.boolean().default(true),
    // How the editor and the file trees look. Each is one switch so a taste can be turned off without losing the rest.
    bracketColors: z.boolean().default(true),
    guides: z.boolean().default(true),
    stickyScroll: z.boolean().default(true),
    ligatures: z.boolean().default(true),
    smoothScrolling: z.boolean().default(true),
    minimap: z.boolean().default(false),
    wordWrap: z.boolean().default(false),
    errorLens: z.boolean().default(true),
    gitBlame: z.boolean().default(true),
    todoHighlight: z.boolean().default(true),
    colorSwatches: z.boolean().default(true),
    linkedTagEditing: z.boolean().default(true),
    inlayHints: z.boolean().default(true),
    fileIcons: z.boolean().default(true),
    changeBars: z.boolean().default(true),
  })
  .strict();

const mcpServerBaseSchema = {
  id: z.string().min(1).max(100),
  name: z.string().min(1).max(100),
  enabled: z.boolean(),
};

export const PLAYWRIGHT_MCP_SERVER_ID = 'playwright-browser';
export const PLAYWRIGHT_MCP_FEATURE_ID = 'mcp.playwright-browser.v1';

/**
 * open-pencil, the local design editor. It runs on this machine and speaks MCP over HTTP with a Bearer token, so
 * KAI reaches it through the same runtime as any other server and the token stays in the credential vault.
 *
 * The token must equal the `OPENPENCIL_MCP_AUTH_TOKEN` the editor was started with; it is not minted per session,
 * and multiple clients share it. The editor publishes it in its own discovery file (`%LOCALAPPDATA%/OpenPencil/mcp.json`
 * on Windows) — read it from there to fill the vault, and never copy it into a config file, a fixture, or the repo.
 * A 401 therefore means KAI's token is missing or wrong, not that another client holds it.
 */
export const OPENPENCIL_MCP_SERVER_ID = 'open-pencil';
export const OPENPENCIL_MCP_FEATURE_ID = 'mcp.open-pencil.v1';
export const OPENPENCIL_ENDPOINT = 'http://127.0.0.1:7600/mcp';
/** Where the Bearer token lives in the vault. Never written to a config file. */
export const OPENPENCIL_CREDENTIAL_ID = 'design.openpencil';

/**
 * KAI's own terminal, offered to agents as an MCP server hosted by the desktop app. An agent that uses it runs its
 * commands in a session KAI owns — the same kind the terminal dock shows — in whichever installed shell it picks,
 * instead of opening a window of its own. The Bearer token is reissued every launch and kept only in the vault.
 */
export const KAI_TERMINAL_MCP_SERVER_ID = 'kai-terminal';
export const KAI_TERMINAL_CREDENTIAL_ID = 'terminal.agent';

/** KAI's own windows, offered to agents so they can look at and operate the app. The token is reissued every launch. */
export const KAI_WINDOW_MCP_SERVER_ID = 'kai-window';
export const KAI_WINDOW_CREDENTIAL_ID = 'window.agent';

export const mcpStdioServerSettingsSchema = z
  .object({
    ...mcpServerBaseSchema,
    transport: z.literal('stdio').default('stdio'),
    command: z.string().min(1),
    args: z.array(z.string()).max(100),
    cwd: z.string().min(1).nullable(),
    envCredentialIds: z.record(z.string().min(1), z.string().min(1)),
  })
  .strict();

export const mcpHttpServerSettingsSchema = z
  .object({
    ...mcpServerBaseSchema,
    transport: z.literal('http'),
    url: z.string().url(),
    headerCredentialIds: z.record(z.string().min(1), z.string().min(1)),
  })
  .strict();

export const mcpServerSettingsSchema = z.union([mcpStdioServerSettingsSchema, mcpHttpServerSettingsSchema]);

// A model name is passed to a CLI as an argument, so it may not start with a dash or contain spaces or shell characters.
export const cliModelNameSchema = z
  .string()
  .max(100)
  .regex(/^[A-Za-z0-9][\w.:/@[\]-]*$/, 'Use a model name such as gpt-5.6-sol or claude-sonnet-5.');

/** The local models this machine already uses, so the first refresh adds to them instead of starting from nothing. */
export const DEFAULT_SAVED_LOCAL_MODELS: Record<string, string[]> = {
  lmstudio: [
    'huihui-qwen3-coder-next-abliterated-mlx',
    'gpt-oss-120b-heretic-v2-hi-mlx',
    'huihui-glm-4.7-flash-abliterated-mlx',
    'huihui-qwen3-vl-32b-instruct-abliterated-mlx',
  ],
  ollama: ['qwen3-coder:30b'],
};

export const DEFAULT_DESKTOP_SHORTCUTS: Readonly<Record<string, string>> = {
  'workbench': 'Ctrl+1',
  'code': 'Ctrl+2',
  'new-window': 'Ctrl+Shift+N',
  'terminal': 'Ctrl+`',
  'command-palette': 'Ctrl+K',
  'threads': 'Ctrl+Shift+B',
  'context-panel': 'Ctrl+B',
  'shortcuts': 'Ctrl+/',
};

/** How hard the person's own gateway model should think. `default` leaves it to the gateway. */
export const GATEWAY_EFFORTS = ['default', 'auto', 'low', 'medium', 'high', 'max'] as const;
export type GatewayEffort = (typeof GATEWAY_EFFORTS)[number];

export const appSettingsV1Schema = z
  .object({
    schemaVersion: schemaVersionSchema,
    defaultAgent: agentIdSchema,
    defaultRoute: routeModeSchema,
    defaultAutonomy: autonomyModeSchema,
    cloudSupervision: z.object({ mode: z.enum(['off', 'key-moments', 'close']).default('key-moments'), mostLooksPerTask: z.number().int().min(1).max(30).default(6) }).strict().default({ mode: 'key-moments', mostLooksPerTask: 6 }),
    // How much help the person wants. Settings saved before this existed read as intermediate, so nothing changes for them.
    experienceLevel: experienceLevelSchema.default('intermediate'),
    theme: themeModeSchema,
    activeProjectId: z.string().nullable(),
    projectOrder: z.array(z.string()),
    windowBounds: windowBoundsSchema.nullable(),
    logRetentionEntries: z.number().int().min(100).max(100_000),
    // How long a project check may run before KAI stops it. A check that is cut off is reported as cut off, never as
    // a failing test: a suite longer than this can otherwise never pass the gate.
    checkTimeoutMinutes: z.number().int().min(1).max(180).default(10),
    // After a model edits a file: run the project's own formatter on it, then check it and report its errors with the edit.
    formatAfterEdit: z.boolean().default(true),
    /** Which key sends a composer message; the other Enter combinations start a new line. */
    sendKey: z.enum(['enter', 'ctrl-enter', 'shift-enter']).default('enter'),
    /** Folders and repositories a model may read but not change, offered after @ in the composer (O6). */
    references: z.array(referenceEntrySchema).max(50).default([]),
    /** The person's own deny-only list (O8): things KAI must never use. A policy never asks and overrides every access mode. */
    policies: policySettingsSchema.default(createDefaultPolicies),
    checkAfterEdit: z.boolean().default(true),
    diagnosticsEnabled: z.boolean(),
    installedFeatures: z.array(z.string().min(1).max(100)).max(200).default([]),
    // Local models KAI has seen, per local provider. A refresh adds to this list and never replaces it, so a model
    // that is not loaded right now (or a server that is stopped) does not drop out of the pickers.
    savedLocalModels: z.record(z.string().min(1).max(40), z.array(z.string().min(1).max(300)).max(500)).default(() => Object.fromEntries(Object.entries(DEFAULT_SAVED_LOCAL_MODELS).map(([id, models]) => [id, [...models]]))),
    // The context window each local model reported, by model name, so a local model compacts at a share of what it can
    // actually hold rather than a flat size. Filled from the server's model list; empty until it says.
    /** Optional per-model window that wins over what the server reports. */
    modelContextOverride: z.record(z.string().min(1).max(300), z.number().int().positive().max(10_000_000)).default({}),
    localModelContext: z.record(z.string().min(1).max(300), z.number().int().positive().max(10_000_000)).default({}),
    // Marks the saved OpenAI-compatible gateway profile as the person's own hardware, independent of Direct API.
    gatewayOwnHardware: z.boolean().default(false),
    // A new profile may prefer its owned gateway. Older profiles are migrated with this off.
    localFirst: z.boolean().default(false),
    localFirstHelperChoices: z.array(z.enum(['learningTutor', 'promptGuide'])).default([]),
    // Gateway Home and Away profile. Away URL and credential survive changes to Direct API.
    gatewayAwayUrl: z.string().url().max(500).refine((url) => !/:1234(?:\/|$)/.test(url), 'LM Studio port 1234 is not a gateway address.').nullable().default(null),
    gatewayCredentialId: z.string().min(1).max(200).nullable().default(null),
    gatewayHomeUrl: z.string().url().max(500).refine((url) => !/:1234(?:\/|$)/.test(url), 'LM Studio port 1234 is not a gateway address.').nullable().default(null),
    // Sent only to the person's own gateway. `default` sends no effort field, so the gateway decides.
    gatewayEffort: z.enum(GATEWAY_EFFORTS).default('default'),
    // Keeps the gateway's prompt cache warm between turns with a one-token request every four minutes. Off by default.
    cacheWarming: z.enum(['off', 'auto']).default('off'),
    // The model a weak model's stalled run is handed to. Null leaves a stalled run ended, as before.
    escalationModel: z.string().trim().max(200).nullable().default(null),
    // Allows that handoff on a paid provider; without it a handoff happens only on the own gateway.
    escalationAllowPaid: z.boolean().default(false),
    // Runs the benchmark each night for the models the person ticked, so a change can be judged by its scores.
    benchmarkNightly: benchmarkNightlySettingsSchema.default(DEFAULT_BENCHMARK_NIGHTLY),
    // The person's own level for a model, keyed provider:model. Beats every measured level; absent means measured.
    modelTierOverrides: z.record(z.string().min(1).max(300), z.enum(['strong', 'capable', 'weak'])).default({}),
    // The person's own gateway answers one request at a time, so helpers there only queue and read their prompts cold:
    // a run on it does the writing itself. Off lets a gateway run start helpers again.
    gatewayNoHelpers: z.boolean().default(true),
    /** How many requests that gateway takes at once. Only used with helpers allowed there. */
    gatewayParallel: z.number().int().min(1).max(16).default(4),
    // A helper may hand one read-only question to a helper of its own, at most two levels deep. Off by default.
    nestedHelpers: z.boolean().default(false),
    // Folder path to the project name the gateway should use for it; without one the repository folder's name is used.
    gatewayProjectNames: z.record(z.string().min(1).max(1_000), z.string().min(1).max(100)).default({}),
    directApi: directApiSettingsSchema,
    // Web search and URL fetching are separate from the model connection: any model can use an external source.
    webSearch: webSearchSettingsSchema.default({}),
    learningTutor: learningTutorSettingsSchema,
    experienceCapture: experienceCaptureSettingsSchema.default({}),
    // Turns a rough idea into a clear goal and one prompt per teammate, on its own provider connection.
    promptGuide: promptGuideSettingsSchema.default(createDefaultPromptGuide),
    editor: editorSettingsSchema.default({}),
    mcpServers: z.array(mcpServerSettingsSchema),
    cognitive1: cognitive1ServiceSettingsSchema,
    proxy: proxyServiceSettingsSchema,
    usageBudget: usageBudgetSchema.default({}),
    notifications: notificationSettingsSchema.default({}),
    updates: updateSettingsSchema.default({}),
    shortcuts: z.record(z.string().min(1).max(100), z.string().min(1).max(80)).default({ ...DEFAULT_DESKTOP_SHORTCUTS }),
    setupCompletedAt: z.string().datetime().nullable().default(null),
    // Model each CLI agent is asked to use. A missing entry means the CLI uses its own configured default.
    agentModels: z.record(agentIdSchema, cliModelNameSchema).default({}),
    // Keep the CLIs KAI manages up to date on their own: checked at startup, at most once a day, never during a run.
    autoUpdateAgents: z.boolean().default(true),
    // The newest model list fetched for each CLI agent, so the pickers offer what the gateway and providers list now.
    // Additive to the built-in suggestions, and the person's chosen agentModels entry is always kept beside it.
    agentModelOptions: z.record(agentIdSchema, z.array(z.string().min(1).max(100)).max(500)).default({}),
    /** Names the person picked from "Check for new models". A refresh never removes them. */
    addedAgentModels: z.record(agentIdSchema, z.array(z.string().min(1).max(100)).max(100)).default({}),
    // CLIs that run on the API key kept in the vault instead of their own subscription sign-in. Off by default.
    cliApiKeys: z.record(agentIdSchema, z.boolean()).default({}),
    // Pick a CLI model by how heavy each request is. A model chosen for a run or a team role still wins.
    autoModel: autoModelSettingsSchema.default(createDefaultAutoModel),
    // Who plans and who does each part when a job is handed to the agent team.
    agentTeam: agentTeamSchema.default(createDefaultAgentTeam),
    // The phone-sized remote console. Off by default; enabling it opens a loopback-only port.
    remote: remoteAccessSettingsSchema.default(createDefaultRemoteAccess),
    // A one-switch "use a faster, lighter model for now" override. When on AND a fast model is chosen, it replaces the
    // run's model until turned off. Off by default, so saved settings are unchanged.
    fastMode: z.boolean().default(false),
    fastModel: z.string().min(1).max(300).nullable().default(null),
  })
  .strict();

/** The task selectors that offer recipes, so a saved recipe says which door it belongs behind. */
export const SAVED_RECIPE_INTENTS = ['plan', 'build', 'review', 'test', 'audit', 'operate'] as const;

/**
 * A recipe the person saved from one of their own runs: the prompt that worked, under a name, behind the selector it
 * was used in, loading the same skills. It belongs to one project and stays on this machine with the other
 * per-project choices; the repository never supplies one.
 */
export const savedRecipeSchema = z
  .object({
    /** Always starts with `saved_`, so it can never collide with a built-in recipe's id. */
    id: z.string().regex(/^saved_[A-Za-z0-9-]{4,40}$/),
    intent: z.enum(SAVED_RECIPE_INTENTS),
    label: z.string().trim().min(1).max(40),
    description: z.string().max(140),
    /** What is placed in the composer when the recipe is chosen. */
    starter: z.string().min(1).max(4_000),
    /** Names of skills on disk, as a built-in recipe lists them. */
    skills: z.array(z.string().min(1).max(60)).max(8),
    createdAt: z.string().min(1),
  })
  .strict();
export type SavedRecipe = z.infer<typeof savedRecipeSchema>;
export const MAX_SAVED_RECIPES = 30;

export const projectPreferencesV1Schema = z
  .object({
    schemaVersion: schemaVersionSchema,
    projectId: z.string().min(1),
    agent: agentIdSchema.optional(),
    // A team just for this project; without it the project uses the team from Settings.
    agentTeam: agentTeamSchema.optional(),
    route: routeModeSchema.optional(),
    autonomy: autonomyModeSchema.optional(),
    customPermissions: z.record(permissionKeySchema, z.boolean()).optional(),
    alwaysAllowRules: z.array(z.string()).optional(),
    // Checks, hooks and review that run around this project's agent runs. Set up by the user, never by the repository.
    automation: projectAutomationSchema.optional(),
    // Recipes saved from this project's own runs, shown in the composer beside the built-in ones.
    recipes: z.array(savedRecipeSchema).max(MAX_SAVED_RECIPES).optional(),
  })
  .strict();

export const conversationTurnSchema = z
  .object({
    id: z.string().min(1),
    role: z.enum(['user', 'assistant']),
    /** KAI-authored automation continuation, while preserving the user role sent to the model. */
    displaySource: z.literal('kai').optional(),
    text: z.string(),
    createdAt: timestampSchema,
    clientMessageId: z.string().min(1).max(128).optional(),
    checkpoint: checkpointRecordSchema.nullable().optional(),
    fileChanges: z.array(turnFileChangeSchema).optional(),
    fileSnapshot: z.array(z.object({ path: z.string(), hash: z.string().nullable() }).strict()).optional(),
    /**
     * A short, factual account of what this turn's tool calls did — files touched, commands run and their
     * outcome — built from its events (see `main/turn-digest.ts`). Carried into later turns' Direct API history so
     * a follow-up message knows what actually happened, not just what the model said about it. Assistant turns
     * only; absent when the turn made no tool calls.
     */
    toolDigest: z.string().optional(),
    /** Set on a finished answer from the person's own gateway: the id a thumbs up or down refers to. */
    gatewayRequestId: z.string().min(1).max(200).optional(),
    /**
     * Set on an assistant turn whose own words end in a genuine question to the user (see `awaitsTheUser` in
     * `main/direct-provider-runtime.ts`). The run already ended by the time this is set — a CLI process has
     * exited, and an API run stopped rather than guess — so this does not reopen it; it marks the turn so the
     * composer can show an answer box under it instead of leaving a question that looks like idle completion.
     */
    awaitingAnswer: z.boolean().optional(),
    attachments: z.array(z.object({
      name: z.string().min(1).max(500),
      dataUrl: z.string().min(1).max(30_000_000),
    }).strict()).optional(),
    /** Non-image files attached to this turn, named in the transcript; their contents travel as context. */
    files: z.array(z.object({
      name: z.string().min(1).max(500),
      mimeType: z.string().min(1).max(200).optional(),
    }).strict()).max(20).optional(),
    /** Images generated in an assistant reply, retained with the conversation. */
    generatedImages: z.array(z.object({
      name: z.string().min(1).max(500),
      dataUrl: z.string().startsWith('data:image/').max(30_000_000),
    }).strict()).max(6).optional(),
  })
  .strict();

export const conversationCompactionSchema = z
  .object({
    summary: z.string().min(1).max(100_000),
    createdAt: timestampSchema,
    throughTurnIndex: z.number().int().nonnegative(),
    originalTurns: z.number().int().nonnegative(),
    originalCharacters: z.number().int().nonnegative(),
  })
  .strict();

export const guidedBuildStepSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  why: z.string(),
  where: z.string(),
  instructions: z.string(),
  code: z.string().optional(),
  acceptanceCriteria: z.array(z.string()),
  status: z.enum(['pending', 'active', 'review', 'complete']).default('pending'),
  // Set when the step rests on an assumption the person has not confirmed (from a Studio brief): the step waits for their OK.
  needsApproval: z.string().optional(),
}).strict();

export const guidedBuildSchema = z.object({
  enabled: z.boolean().default(false),
  coachTarget: roleTargetSchema.nullable().default(null),
  builderTarget: roleTargetSchema.nullable().default(null),
  coachAgent: agentIdSchema.nullable().default(null),
  coachModel: z.string().default(''),
  builderAgent: agentIdSchema.nullable().default(null),
  builderModel: z.string().default(''),
  style: z.enum(['tutor', 'senior-dev']).default('tutor'),
  detail: z.enum(['brief', 'step-by-step', 'line-by-line']).default('step-by-step'),
  questions: z.enum(['blocked', 'decisions', 'each-step']).default('blocked'),
  followEdits: z.boolean().default(true),
  // How much the person wants to do: auto = the Builder does each step and KAI checks it; guided = the Coach explains and
  // the person chooses per step; manual = the person types and the Coach checks.
  handsOn: z.enum(['auto', 'guided', 'manual']).default('guided'),
  // escalate = a stuck or failed step offers the Coach's stronger model for one run; pinned = the Builder never switches.
  builderLock: z.enum(['escalate', 'pinned']).default('escalate'),
  planTitle: z.string().default(''),
  // A Project Studio brief the plan is made from, when Guided Build was started from Studio. Empty otherwise.
  brief: z.string().max(30_000).optional(),
  steps: z.array(guidedBuildStepSchema).default([]),
  currentStep: z.number().int().nonnegative().default(0),
  review: z.object({ status: z.enum(['ready', 'changes-needed', 'unverified']), summary: z.string(), checkedAt: timestampSchema }).strict().nullable().default(null),
}).strict();
export type GuidedBuildStep = z.infer<typeof guidedBuildStepSchema>;
export type GuidedBuild = z.infer<typeof guidedBuildSchema>;

/**
 * Who opened a conversation, when it was not the person.
 *
 * Autopilot works a board card in a conversation of its own, and the app has to be able to tell that one from an
 * ordinary chat: the composer labels it, and the run panel that speaks for it is Autopilot's rather than Auto's —
 * the two are separate systems that otherwise look identical. Old records simply have no origin. `studioProjectId`
 * is the Studio plan's own id, which is what Autopilot's status is keyed by; the window only ever sees the desktop
 * project the plan was registered as, so it could not be worked out from the rest of the record.
 */
export const conversationOriginSchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('autopilot'),
      studioProjectId: z.string().min(1),
      cardId: z.string().min(1),
      cardTitle: z.string(),
    })
    .strict(),
  // A Crew's work log: the Lead's and the builders' conversations, and the one a question to the Lead runs in. They
  // belong to the Crew screen, so the Workspace keeps them out of its tabs and history and opens one only read-only.
  z.object({ kind: z.literal('crew'), runId: z.string().min(1) }).strict(),
  // The Workspace Lead's independent chat, one saved thread for each project.
  z.object({ kind: z.literal('lead'), projectId: z.string().min(1) }).strict(),
  // One task of a queued build. Its runs may never commit, push or deploy.
  z.object({ kind: z.literal('build'), queueId: z.string().min(1) }).strict(),
]);

export const conversationRecordV1Schema = z
  .object({
    schemaVersion: schemaVersionSchema,
    id: z.string().min(1),
    projectId: z.string().nullable(),
    title: z.string(),
    createdAt: timestampSchema,
    updatedAt: timestampSchema,
    archived: z.boolean(),
    unread: z.boolean(),
    activeAgent: agentIdSchema.nullable(),
    route: routeModeSchema.nullable(),
    autonomy: autonomyModeSchema.nullable(),
    /** Per-conversation unattended approval setting. A new conversation defaults to off. */
    runOnItsOwn: z.boolean().optional(),
    execution: executionModeSchema.optional(),
    /** The Architect / Implementer split chosen for this tab, so it comes back when the tab is reopened. */
    architect: architectSplitSchema.optional(),
    architectTask: z.string().max(20_000).optional(),
    architectClosing: architectClosingSchema.optional(),
    agentSessionId: z.string().min(1).optional(),
    goal: workbenchGoalSchema.nullable().optional(),
    workflow: workflowSchema.nullable().optional(),
    guidedBuild: guidedBuildSchema.optional(),
    origin: conversationOriginSchema.optional(),
    leadContext: z.object({ included: z.array(z.string()), omitted: z.array(z.string()), unavailable: z.array(z.string()), suppliedAt: z.string() }).strict().optional(),
    leadHandoffMode: z.enum(['discuss', 'ask', 'auto']).optional(),
    leadAccess: leadAccessSchema.optional(),
    leadEditProposals: z.array(leadEditProposalSchema).optional(),
    leadDeliverySettings: leadDeliverySettingsSchema.optional(),
    leadReplyRole: z.object({ role: z.enum(['lead', 'reviewer']), target: roleTargetSchema }).strict().optional(),
    leadReviewTurnIds: z.array(z.string()).optional(),
    leadRecoveryTurnIds: z.array(z.string()).optional(),
    leadGeneratedTurns: z.array(z.object({ id: z.string(), label: z.string() }).strict()).optional(),
    leadDispatchedTurnIds: z.array(z.string()).optional(),
    leadHandoffs: z.array(z.object({ id: z.string(), leadConversationId: z.string(), task: z.string(), createdAt: z.string(), userTurnCount: z.number().int().nonnegative(), sourceTurnId: z.string().optional(), delivery: z.enum(['draft', 'run']).optional(), cycle: leadCycleSchema.optional(), completion: leadCompletionSchema.optional(), builderTarget: roleTargetSchema.optional() }).strict()).optional(),
    compaction: conversationCompactionSchema.optional(),
    /**
     * The conversation this is a side question off of, when it is one — a quick question asked without derailing
     * that conversation's own thread. Set once, at creation, and never cleared: a side conversation stays attached
     * to the one it was asked from for as long as both exist. It is kept out of the ordinary conversation list and
     * tab bar; the one place it is shown is the side-question panel on the conversation named here.
     */
    sideOf: z.string().min(1).optional(),
    turns: z.array(conversationTurnSchema),
    events: z.array(persistedEventV1Schema),
  })
  .strict();

export const conversationForkInputSchema = z
  .object({
    conversationId: z.string().min(1),
    /** Copy through this turn. Blank copies the whole conversation. */
    throughTurnId: z.string().min(1).optional(),
  })
  .strict();

export const conversationRewindInputSchema = z
  .object({
    conversationId: z.string().min(1),
    /** Remove this user turn and everything after it. */
    turnId: z.string().min(1),
    /** Put the project files back as they were before that turn. */
    restoreFiles: z.boolean().default(true),
  })
  .strict();

export const conversationBranchResultSchema = z
  .object({
    conversation: conversationRecordV1Schema,
    checkpoint: checkpointRestoreResultSchema.nullable(),
  })
  .strict();

export type ConversationForkInput = z.infer<typeof conversationForkInputSchema>;
export type ConversationRewindInput = z.infer<typeof conversationRewindInputSchema>;
export type ConversationBranchResult = z.infer<typeof conversationBranchResultSchema>;

export type ProjectRecord = z.infer<typeof projectRecordV1Schema>;
export type AppSettings = z.infer<typeof appSettingsV1Schema>;
export type LearningTutorSettings = z.infer<typeof learningTutorSettingsSchema>;
export type ExperienceCaptureSettings = z.infer<typeof experienceCaptureSettingsSchema>;
export type McpServerSettings = z.infer<typeof mcpServerSettingsSchema>;
export type McpStdioServerSettings = z.infer<typeof mcpStdioServerSettingsSchema>;
export type McpHttpServerSettings = z.infer<typeof mcpHttpServerSettingsSchema>;
export type ProjectPreferences = z.infer<typeof projectPreferencesV1Schema>;
export type ConversationTurn = z.infer<typeof conversationTurnSchema>;
export type ConversationCompaction = z.infer<typeof conversationCompactionSchema>;
export type ConversationOrigin = z.infer<typeof conversationOriginSchema>;
export type ConversationRecord = z.infer<typeof conversationRecordV1Schema>;

export function createDefaultSettings(): AppSettings {
  return appSettingsV1Schema.parse({
    schemaVersion: 1,
    defaultAgent: 'codex',
    defaultRoute: 'direct',
    defaultAutonomy: 'ask',
    // A fresh install starts with the most guidance and the safest access; Settings changes it any time.
    experienceLevel: 'beginner',
    theme: 'code',
    activeProjectId: null,
    gatewayEffort: 'default',
    cacheWarming: 'off',
    escalationModel: null,
    escalationAllowPaid: false,
    benchmarkNightly: DEFAULT_BENCHMARK_NIGHTLY,
    modelTierOverrides: {},
    gatewayProjectNames: {},
    projectOrder: [],
    windowBounds: null,
    logRetentionEntries: 2000,
    checkTimeoutMinutes: 10,
    formatAfterEdit: true,
    sendKey: 'enter',
    references: [],
    policies: { deny: [] },
    checkAfterEdit: true,
    diagnosticsEnabled: true,
    localFirst: true,
    installedFeatures: [],
    directApi: {
      enabled: true,
      provider: 'openai',
      model: 'gpt-6-astra',
      baseUrl: 'https://api.openai.com/v1',
      credentialId: 'provider.openai',
    },
    learningTutor: {
      enabled: true,
      provider: 'openai',
      model: 'gpt-6-astra',
      baseUrl: 'https://api.openai.com/v1',
      credentialId: 'provider.openai',
    },
    experienceCapture: {},
    editor: {
      autoSave: true,
      autoSaveDelayMs: 1_000,
      formatOnSave: true,
      bracketColors: true,
      guides: true,
      stickyScroll: true,
      ligatures: true,
      smoothScrolling: true,
      minimap: false,
      wordWrap: false,
      errorLens: true,
      gitBlame: true,
      todoHighlight: true,
      colorSwatches: true,
      linkedTagEditing: true,
      inlayHints: true,
      fileIcons: true,
      changeBars: true,
    },
    mcpServers: [{
      id: PLAYWRIGHT_MCP_SERVER_ID,
      name: 'Playwright Browser',
      enabled: true,
      transport: 'stdio',
      command: 'npx',
      args: ['-y', '@playwright/mcp@latest'],
      cwd: null,
      envCredentialIds: {},
    }],
    cognitive1: {
      enabled: false,
      // Use a dedicated port outside the common local service range.
      endpoint: 'http://127.0.0.1:47831',
      dataPath: null,
      mirror: { enabled: false, endpoint: 'http://127.0.0.1:9876', token: '' },
      overwatch: {
        enabled: false,
        provider: 'deepseek',
        baseUrl: 'https://api.deepseek.com',
        credentialId: 'cognitive1.overwatch',
        model: 'deepseek-v4-pro',
        autoRejectThreshold: 0.85,
        autoApprove: false,
      },
    },
    proxy: {
      enabled: false,
      port: 8082,
      targetBaseUrl: 'https://api.deepseek.com',
      defaultModel: 'deepseek-v4-pro',
      credentialId: 'provider.deepseek',
    },
    shortcuts: { ...DEFAULT_DESKTOP_SHORTCUTS },
    setupCompletedAt: null,
  });
}
