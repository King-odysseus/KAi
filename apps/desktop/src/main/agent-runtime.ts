import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, promises as fs, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { execSync, spawn, type ChildProcess } from 'node:child_process';
import type {
  AgentCapability,
  AgentId,
  AgentRunRequest,
  AgentSignInResult,
  AutonomyMode,
  PermissionKey,
  PermissionRule,
  PersistedEvent,
  PolicySettings,
  ProviderRequestTimeline,
  McpServerSettings,
} from '@kai/contracts';
import { anthropicImagePart, type AttachedImage } from './image-attachments';
import { userMcpArgs } from './cli-user-mcp';
import { CLI_API_KEY_ENV, effortFitsAgent, policyDenies, type ProviderUsageSnapshot } from '@kai/contracts';
import { codexSessionsRoot, parseClaudeRateLimitEvent, readCodexSessionUsage, reportProviderUsage } from './provider-usage';
import { buildGuard } from './build-guard';
import { pushBlockEnv } from './build-safety';
import { claudeCrewPermissions } from './crew-cli-commands';
import { withRepeatNotice } from './repeat-watch';

/** How long to keep reading a finished process's output before giving up on pipes a background process still holds. */
const OUTPUT_DRAIN_GRACE_MS = 1_000;

/** How much of a tool result to keep. Enough for a command's error or an edit's refusal, not a whole file dump. */
const MAX_TOOL_RESULT_CHARS = 4_000;

/**
 * How long a CLI may go without saying anything before the run says so.
 *
 * Generous on purpose. A model thinking about a large context emits nothing for a long time, and a build the agent
 * started can print nothing for minutes, so this is set where neither is plausible rather than where it would be
 * useful — and it warns rather than stops, so a false alarm costs a line of text and nothing else.
 */
const SILENCE_WARNING_MS = 10 * 60_000;

const AGENTS: Record<
  AgentId,
  {
    displayName: string;
    command: string;
    authArgs: string[];
    signInArgs: string[];
    signInCommand: string;
    installUrl: string;
  }
> = {
  claude: {
    displayName: 'Claude',
    command: 'claude',
    authArgs: ['auth', 'status'],
    signInArgs: ['auth', 'login'],
    signInCommand: 'claude auth login',
    installUrl: 'https://docs.anthropic.com/en/docs/claude-code/setup',
  },
  codex: {
    displayName: 'Codex',
    command: 'codex',
    authArgs: ['login', 'status'],
    signInArgs: ['login'],
    signInCommand: 'codex login',
    installUrl: 'https://developers.openai.com/codex/quickstart/',
  },
  qwen: {
    displayName: 'Qwen Code',
    command: 'qwen',
    authArgs: ['auth', 'status'],
    signInArgs: ['auth'],
    signInCommand: 'qwen auth',
    installUrl: 'https://github.com/QwenLM/qwen-code',
  },
  gemini: {
    displayName: 'Gemini CLI',
    command: 'gemini',
    authArgs: ['--list-sessions'],
    signInArgs: [],
    signInCommand: 'gemini',
    installUrl: 'https://github.com/google-gemini/gemini-cli',
  },
  kimi: {
    displayName: 'Kimi Code',
    command: 'kimi',
    // Kimi Code has no auth-status command; sign-in is read from its config directory instead (see kimiSignedIn).
    authArgs: [],
    signInArgs: ['login'],
    signInCommand: 'kimi login',
    installUrl: 'https://moonshotai.github.io/kimi-code/en/',
  },
};

export const AGENT_ORDER: AgentId[] = ['claude', 'codex', 'qwen', 'gemini', 'kimi'];

/**
 * The npm package each CLI installs from, the single place both the install command and the auto-updater read.
 * Kimi installs from its own script, not npm, so it is not here.
 */
export const AGENT_NPM_PACKAGES: Partial<Record<AgentId, string>> = {
  claude: '@anthropic-ai/claude-code',
  codex: '@openai/codex',
  qwen: '@qwen-code/qwen-code',
  gemini: '@google/gemini-cli',
};

/** Each CLI's official install, as its own docs give it. The npm ones need Node.js 18 or newer. */
export function agentInstallCommand(id: AgentId, platform: NodeJS.Platform = process.platform): string {
  const pkg = AGENT_NPM_PACKAGES[id];
  if (pkg) return `npm install -g ${pkg}${id === 'qwen' ? '@latest' : ''}`;
  return platform === 'win32'
    ? 'powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://code.kimi.com/kimi-code/install.ps1 | iex"'
    : 'curl -fsSL https://code.kimi.com/kimi-code/install.sh | bash';
}

/** The executable KAI launches for an agent, without any per-launch overrides. */
export function agentCliCommand(id: AgentId): string {
  return AGENTS[id].command;
}

export interface AgentExecutionResult {
  status: 'completed' | 'failed';
  output: string;
  /** Images the provider generated for the assistant's reply. */
  generatedImages?: Array<{ name: string; dataUrl: string }>;
  outputAgent: AgentId;
  events: PersistedEvent[];
  sessionId?: string;
  error?: string;
  /**
   * The run was stopped rather than broken. It carries `status: 'failed'` so nothing has to change the shape it
   * expects, but it is not a failure: there is no `error`, no red box in the transcript, and a lifecycle event
   * saying `cancelled`. Callers that care about the difference read this flag instead of matching the word
   * "cancel" in the error text, which is what they used to do and is why a stop could be counted as a crash.
   */
  cancelled?: boolean;
  /** The run failed because the CLI is signed out; the caller should offer Sign in. */
  signInRequired?: boolean;
  /** Number of provider output/thinking cut-offs resumed during this run. */
  replyCutoffs?: number;
  /** The person's gateway's id for the final reply of a finished run, so it can be rated. */
  gatewayRequestId?: string;
  /** Timing and token metadata only. Never contains prompts or generated text. */
  performance?: {
    actualModel?: string;
    firstResponseMs?: number;
    firstTextMs?: number;
    providerDurationMs?: number;
    inputTokens?: number;
    outputTokens?: number;
    timeline?: ProviderRequestTimeline;
  };
}

interface ProcessChunk {
  stream: 'stdout' | 'stderr';
  text: string;
}

interface ProcessResult {
  code: number | null;
  signal: NodeJS.Signals | null;
}

/** A command or tool the CLI reported it was running, as the line said it. */
export interface ParsedToolCall {
  name: string;
  status: 'started' | 'completed' | 'failed';
  input?: unknown;
  output?: unknown;
  /** The CLI's own id for this call, so a later result line can be matched back to it (e.g. a spawned subagent). */
  callId?: string;
}

/** A file the CLI reported changing, which is how KAI sees the work without reading the whole tree. */
export interface ParsedFileChange {
  path: string;
  action: 'created' | 'edited' | 'deleted';
}

interface ParsedAgentLine {
  text?: string;
  resultText?: string;
  sessionId?: string;
  error?: string;
  tools?: ParsedToolCall[];
  /** Results for tool calls started earlier in the run, matched back to them by `callId`. */
  toolResults?: Array<{ callId: string; status: 'completed' | 'failed'; output?: string }>;
  changes?: ParsedFileChange[];
  /** What the CLI said the run cost, when it says so at all — claude reports the figure, codex only tokens. */
  cost?: { amountUsd?: number; inputTokens?: number; outputTokens?: number };
  /** An allowance reading the CLI reported in this line, when it reports one. */
  usage?: ProviderUsageSnapshot;
}

interface SignInLaunchOptions {
  cwd: string;
  env: NodeJS.ProcessEnv;
}

type SignInLauncher = (command: string, args: string[], options: SignInLaunchOptions) => Promise<void>;
type InstallLauncher = (commandLine: string, options: SignInLaunchOptions) => Promise<void>;

export interface DesktopAgentRuntimeOptions {
  resolveProxyEnvironment?: (
    agent: AgentId,
    request: AgentRunRequest,
    model?: string,
  ) => Promise<NodeJS.ProcessEnv | null>;
  /**
   * The environment for a run that uses the API key kept in the vault instead of the CLI's own sign-in, or null when
   * this agent is not set up that way. Only consulted for a direct run; a proxied run brings its own credentials.
   */
  resolveApiKeyEnvironment?: (agent: AgentId, model?: string) => Promise<NodeJS.ProcessEnv | null>;
  suspendProcess?: (pid: number) => Promise<void>;
  resumeProcess?: (pid: number) => Promise<void>;
  installLauncher?: InstallLauncher;
  /** The MCP servers in Settings, read for each run. */
  loadMcpServers?: () => Promise<readonly McpServerSettings[]>;
  /** The person's deny-only policies (O8) for this run. A loader that fails means no policies apply. */
  loadPolicies?: () => Promise<PolicySettings | undefined>;
}

export interface CliProxyAccess {
  endpoint: string;
  token: string;
}

/**
 * The run's environment with the CLI's API key set. Only this process sees it: the CLI's own config files and
 * sign-in are not touched, and any base URL left over from a proxy setup is dropped so the key goes to the
 * vendor and not to a stale address.
 */
export function cliApiKeyEnvironment(agent: AgentId, apiKey: string, base: NodeJS.ProcessEnv = process.env, model?: string): NodeJS.ProcessEnv | null {
  const names = CLI_API_KEY_ENV[agent];
  const key = apiKey.trim();
  if (!names || !key) return null;
  const environment: NodeJS.ProcessEnv = { ...base };
  for (const name of names) environment[name] = key;
  if (agent === 'claude') {
    // An auth token or base URL from another setup would win over the key, or send it somewhere else.
    delete environment.ANTHROPIC_AUTH_TOKEN;
    delete environment.ANTHROPIC_BASE_URL;
  }
  if (agent === 'codex') delete environment.OPENAI_BASE_URL;
  if (agent === 'kimi') {
    // Kimi Code builds a temporary provider from these for this run only. A Kimi Code key belongs to the coding
    // endpoint; a key from the Moonshot platform belongs to the platform one, which serves the other model names.
    const name = model?.trim() || 'kimi-for-coding';
    environment.KIMI_MODEL_NAME = name;
    environment.KIMI_MODEL_PROVIDER_TYPE = 'kimi';
    environment.KIMI_MODEL_BASE_URL = name === 'kimi-for-coding' ? 'https://api.kimi.com/coding/v1' : 'https://api.moonshot.ai/v1';
  }
  return environment;
}

/** Environment-only routing keeps the CLI's own configuration and credentials untouched. */
/**
 * `taskId` names the run to the proxy, which puts it on every live event the run causes. Without it a model switch
 * the proxy made mid-run (a fallback) could not be matched to the conversation that was running, because the event
 * carried only the agent. Claude Code sends custom headers from the environment; the other agents have no such hook.
 */
export function cliProxyEnvironment(agent: AgentId, access: CliProxyAccess, model?: string, taskId?: string): NodeJS.ProcessEnv {
  const baseUrl = `${access.endpoint.replace(/\/+$/, '')}/a/${agent}`;
  if (agent === 'claude') {
    return {
      ...process.env,
      ANTHROPIC_BASE_URL: baseUrl,
      ANTHROPIC_AUTH_TOKEN: access.token,
      ANTHROPIC_API_KEY: access.token,
      ...(taskId && /^[\w.:-]{1,80}$/.test(taskId) ? { ANTHROPIC_CUSTOM_HEADERS: `x-proxy-task-id: ${taskId}` } : {}),
    };
  }
  if (agent === 'codex') {
    return {
      ...process.env,
      OPENAI_BASE_URL: `${baseUrl}/v1`,
      OPENAI_API_KEY: access.token,
      CODEX_API_KEY: access.token,
    };
  }
  if (agent === 'qwen') {
    // buildAgentArgs also passes the base URL as a flag, because ~/.qwen/settings.json can override the environment.
    return {
      ...process.env,
      OPENAI_BASE_URL: `${baseUrl}/v1`,
      OPENAI_API_KEY: access.token,
    };
  }
  if (agent === 'kimi') {
    // KIMI_MODEL_* makes Kimi Code build a temporary provider for this run without writing its config files.
    return {
      ...process.env,
      KIMI_MODEL_NAME: model || 'kimi-for-coding',
      KIMI_MODEL_API_KEY: access.token,
      KIMI_MODEL_PROVIDER_TYPE: 'kimi',
      KIMI_MODEL_BASE_URL: `${baseUrl}/v1`,
    };
  }
  throw new Error(`${agent} does not support Universal Proxy routing.`);
}

/**
 * Qwen ignores --openai-base-url when the model name matches a `modelProviders` entry in ~/.qwen/settings.json,
 * and other proxy tools rewrite those entries to their own ports. System settings outrank the user's file, so this
 * run gets a provider entry of its own that points at KAI's proxy. The file holds no secrets; the token stays in the env.
 */
export function qwenProxySettings(proxyBaseUrl: string, model?: string): Record<string, unknown> {
  const id = model || 'qwen-proxy';
  return {
    modelProviders: { openai: [{ id, name: id, baseUrl: proxyBaseUrl, envKey: 'OPENAI_API_KEY' }] },
    model: { name: id },
  };
}

/**
 * Codex ignores OPENAI_BASE_URL and would send the proxy token to api.openai.com, so a proxied run names its own
 * provider through config overrides. The key still comes from OPENAI_API_KEY in the environment.
 */
export function codexProxyProviderArgs(proxyBaseUrl: string): string[] {
  return [
    '-c', 'model_provider="kai-proxy"',
    '-c', 'model_providers.kai-proxy.name="KAI Universal Proxy"',
    '-c', `model_providers.kai-proxy.base_url=${JSON.stringify(proxyBaseUrl)}`,
    '-c', 'model_providers.kai-proxy.env_key="OPENAI_API_KEY"',
    '-c', 'model_providers.kai-proxy.wire_api="responses"',
  ];
}

function writeQwenProxySettings(proxyBaseUrl: string, model?: string): string {
  const content = JSON.stringify(qwenProxySettings(proxyBaseUrl, model), null, 2);
  const directory = path.join(tmpdir(), 'kai-qwen-proxy');
  // Named by content, so concurrent runs with the same route share a file and never overwrite each other's.
  const file = path.join(directory, `${createHash('sha256').update(content).digest('hex').slice(0, 16)}.json`);
  mkdirSync(directory, { recursive: true });
  writeFileSync(file, content);
  return file;
}

/** True when an agent's error text means its CLI has no signed-in account. */
export function isSignInError(message: string): boolean {
  return /not (?:logged|signed) in|please (?:run )?\/?log ?in|run [`'"]?\w+ (?:auth )?login|login required|no authentication method configured|authentication required|invalid api key|oauth token (?:has )?expired|credentials? (?:are |is )?(?:missing|expired)/i.test(message);
}

/**
 * True when a CLI rejected the requested model as unknown or inaccessible. This is worded the same whether the
 * model name is wrong or the CLI predates that model's release, so KAI treats it as a CLI-update hint rather than
 * assuming its own model catalog is at fault.
 */
export function isUnknownModelError(message: string): boolean {
  return /model[^.\n]{0,60}(?:does not exist|doesn't exist|not found|is unknown|is invalid|is not (?:a )?(?:valid|supported|recognized))|issue with the selected model|may not exist or you (?:may not|don't|do not) have access/i.test(message);
}

/**
 * True when a line is an agent CLI reporting that it could not reach an MCP server. That is a statement about the
 * machine, not about the run: an editor that is closed leaves its server down, and Codex prints one of these on
 * every run for as long as a server it was told about stays unreachable. Counting such a line as the run's error
 * blames the request for a server it never used; counting it as the only evidence of failure invents a failure.
 */
export function isMcpTransportNoise(message: string): boolean {
  // Codex's Rust client names its own transport module. Other clients phrase it as a request that never reached a
  // server's `/mcp` endpoint. Neither wording can come from a failure of the request the user actually made.
  return /rmcp::transport/i.test(message) || /error sending request for url\s*\(\s*https?:\/\/[^\s)]*\/mcp\b/i.test(message);
}

interface ActiveAgentRun {
  controller: AbortController;
  child: ChildProcess | null;
  paused: boolean;
  /** The process is still reading messages from stdin. */
  listening?: boolean;
  /** Looks for a point where this process can be stopped and resumed with the person's message. */
  nudge?: () => void;
}

// How long a capability check (CLI --version plus an auth-status probe, two spawned processes) stays valid for
// the pre-flight check in run(). Explicit callers (Settings' Refresh button, the capabilities list) go straight
// to capability()/capabilities() and always get a live result; only the per-message pre-flight check is cached,
// since paying for two process spawns before every single prompt is what made runs feel slow.
// A capability changes only after sign-in, install, or an explicit refresh (both invalidate this cache).
// Keep normal conversations off the shell process path long enough for consecutive requests to feel immediate.
const CAPABILITY_CACHE_MS = 120_000;

export class DesktopAgentRuntime {
  private readonly activeRuns = new Map<string, ActiveAgentRun>();
  private readonly capabilityCache = new Map<AgentId, { value: AgentCapability; expires: number }>();
  private readonly capabilityRequests = new Map<AgentId, Promise<AgentCapability>>();
  // A CLI has already authoritatively told us that this account cannot use a model. Do not make the user wait
  // through the same failed process launch again; install/sign-in clears it because access may have changed.
  private readonly rejectedModels = new Map<string, string>();

  constructor(
    private readonly commandOverrides: Partial<Record<AgentId, string>> = {},
    private readonly signInLauncher: SignInLauncher = launchDetachedSignIn,
    private readonly options: DesktopAgentRuntimeOptions = {},
  ) {}

  async capabilities(): Promise<AgentCapability[]> {
    return Promise.all(AGENT_ORDER.map((id) => this.capability(id)));
  }

  /** Same result as capability(), but reused across runs within CAPABILITY_CACHE_MS instead of re-spawning the CLI. */
  private async cachedCapability(id: AgentId): Promise<AgentCapability> {
    const cached = this.capabilityCache.get(id);
    if (cached && cached.expires > Date.now()) return cached.value;
    // A quick retry must share the pre-flight probe rather than launch duplicate CLIs.
    const inFlight = this.capabilityRequests.get(id);
    if (inFlight) return inFlight;
    const request = this.capability(id)
      .then((value) => {
        if (value.state !== 'unavailable') this.capabilityCache.set(id, { value, expires: Date.now() + CAPABILITY_CACHE_MS });
        return value;
      })
      .finally(() => this.capabilityRequests.delete(id));
    this.capabilityRequests.set(id, request);
    return request;
  }

  async capability(id: AgentId): Promise<AgentCapability> {
    const definition = AGENTS[id];
    const command = this.commandFor(id);
    const info = await commandInfo(id, command, ['--version']);
    if (!info.available) {
      const notInstalled = isCommandMissing(info.output, info.detail);
      return {
        id,
        displayName: definition.displayName,
        available: false,
        state: notInstalled ? 'not_installed' : 'unavailable',
        version: info.version,
        unavailableReason: notInstalled
          ? `${definition.displayName} is not installed. Use Install to set it up, then KAI picks it up automatically.`
          : `${definition.displayName} could not start: ${info.detail || 'unknown command error'}`,
        command,
        signInCommand: definition.signInCommand,
        installCommand: agentInstallCommand(id),
        installUrl: definition.installUrl,
        supportsRoutes: supportsProxy(id) ? ['direct', 'proxy'] : ['direct'],
        supportsAutonomy: ['plan', 'ask', 'autoEdit', 'full', 'custom'],
      };
    }

    let auth: CommandInfo = id === 'kimi'
      ? { available: kimiSignedIn() }
      : await commandInfo(id, command, definition.authArgs, AUTH_CHECK_MS);
    // A check that never answered says nothing about the account, so it is asked once more before anything is said.
    if (auth.timedOut) auth = await commandInfo(id, command, definition.authArgs, AUTH_CHECK_MS);
    return {
      id,
      displayName: definition.displayName,
      available: auth.available,
      state: auth.available ? 'ready' : auth.timedOut ? 'unavailable' : 'signed_out',
      version: info.version,
      unavailableReason: auth.available
        ? undefined
        : auth.timedOut
          ? `KAI could not check the ${definition.displayName} sign-in because it did not answer in time. Send your message again.`
          : `${definition.displayName} is installed but not signed in. Use Sign in to connect your account.`,
      command,
      signInCommand: definition.signInCommand,
      installUrl: definition.installUrl,
      supportsRoutes: supportsProxy(id) ? ['direct', 'proxy'] : ['direct'],
      supportsAutonomy: ['plan', 'ask', 'autoEdit', 'full', 'custom'],
    };
  }

  async install(id: AgentId): Promise<AgentSignInResult> {
    const definition = AGENTS[id];
    const command = agentInstallCommand(id);
    const capability = await this.capability(id);
    if (capability.state !== 'not_installed') {
      return { agent: id, started: false, command, message: `${definition.displayName} is already installed.` };
    }
    try {
      await (this.options.installLauncher ?? launchInstallTerminal)(command, { cwd: homedir(), env: process.env });
      // The install runs in a separate window and finishes later, but drop the cached "not_installed" verdict now
      // so the next run() re-checks live instead of waiting out CAPABILITY_CACHE_MS after the user comes back.
      this.capabilityCache.delete(id);
      this.clearRejectedModels(id);
      return {
        agent: id,
        started: true,
        command,
        message: `${definition.displayName} is installing in a separate window. KAI will notice when it finishes.`,
      };
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      return { agent: id, started: false, command, message: `KAI could not open the installer: ${detail}. Run it yourself: ${command}` };
    }
  }

  async signIn(id: AgentId): Promise<AgentSignInResult> {
    const definition = AGENTS[id];
    const capability = await this.capability(id);
    if (capability.state === 'not_installed') {
      return {
        agent: id,
        started: false,
        command: definition.signInCommand,
        message: `${definition.displayName} must be installed before sign-in can start.`,
      };
    }

    try {
      await this.signInLauncher(this.commandFor(id), definition.signInArgs, {
        cwd: homedir(),
        env: process.env,
      });
      this.capabilityCache.delete(id);
      this.clearRejectedModels(id);
      return {
        agent: id,
        started: true,
        command: definition.signInCommand,
        message: `${definition.displayName} sign-in opened in a separate window. Complete the account flow, then refresh agent status.`,
      };
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      return {
        agent: id,
        started: false,
        command: definition.signInCommand,
        message: `KAI could not open ${definition.displayName} sign-in: ${detail}`,
      };
    }
  }

  private clearRejectedModels(agent: AgentId): void {
    for (const key of this.rejectedModels.keys()) {
      if (key.startsWith(`${agent}:`)) this.rejectedModels.delete(key);
    }
  }

  async run(
    request: AgentRunRequest,
    cwd: string,
    resumeSessionId?: string,
    onEvent?: (event: PersistedEvent) => void,
    customPermissions?: Partial<Record<PermissionKey, boolean>>,
    model?: string,
    /** Why KAI chose the model, when it chose it; shown on the run's first line. */
    modelNote?: string,
    /** Local image files already validated by the desktop IPC layer. */
    imagePaths: readonly string[] = [],
  ): Promise<AgentExecutionResult> {
    // Says so, once, if the run starts repeating the same paragraph; never touches the run.
    onEvent = withRepeatNotice(onEvent, request);
    const definition = AGENTS[request.agent];
    const modelKey = model ? `${request.agent}:${model}` : null;
    const rejectedReason = modelKey ? this.rejectedModels.get(modelKey) : undefined;
    if (rejectedReason) {
      return this.immediateFailure(request, `${definition.displayName} cannot use "${model}" for the current CLI/account. ${rejectedReason}`);
    }
    // Registered before any `await` below, not after — `cancel(conversationId)` only has something to abort once
    // this exists. Capability and proxy-environment lookups were previously awaited first, so a cancel arriving
    // during either one found nothing registered and silently did nothing: the run went on to spawn anyway, which
    // is one of the ways "Stop" fails to stop an Auto or Autopilot turn. Every return below this point must clean
    // this entry up itself, since nothing else will once it exists.
    const controller = new AbortController();
    const active: ActiveAgentRun = { controller, child: null, paused: false };
    this.activeRuns.set(request.conversationId, active);
    const bailEarly = (message: string): AgentExecutionResult => {
      this.activeRuns.delete(request.conversationId);
      return this.immediateFailure(request, message);
    };
    const checkCancelledEarly = (): AgentExecutionResult | null => {
      if (!controller.signal.aborted) return null;
      this.activeRuns.delete(request.conversationId);
      return this.cancelledEarly(request);
    };

    // The person's policies (O8) apply to this run before anything is spawned: a provider denial ends it, and what a
    // CLI cannot express becomes either --disallowedTools (Claude) or the stop itself (every other CLI). A loader
    // that fails means no policies apply, never that the run is refused for them.
    let policies: PolicySettings | undefined;
    try {
      policies = await this.options.loadPolicies?.();
    } catch {
      policies = undefined;
    }
    const policyCheck = cliPolicyCheck(request.agent, request.route, policies);
    if (policyCheck.refuse) return bailEarly(policyCheck.refuse);

    const capability = await this.cachedCapability(request.agent);
    const cancelledDuringCapability = checkCancelledEarly();
    if (cancelledDuringCapability) return cancelledDuringCapability;
    // A direct run can use the API key kept in the vault. That is looked up here so a CLI that is installed but
    // signed out (a cancelled subscription) can still start.
    let apiKeyEnvironment: NodeJS.ProcessEnv | null = null;
    if (request.route !== 'proxy' && this.options.resolveApiKeyEnvironment) {
      try {
        apiKeyEnvironment = await this.options.resolveApiKeyEnvironment(request.agent, model);
      } catch {
        apiKeyEnvironment = null;
      }
    }
    const cancelledDuringKeyLookup = checkCancelledEarly();
    if (cancelledDuringKeyLookup) return cancelledDuringKeyLookup;
    // The proxy supplies its own credentials, so a CLI that is installed but signed out can still run through it.
    const proxyWithoutAccount = request.route === 'proxy' && capability.state === 'signed_out' && supportsProxy(request.agent);
    const keyWithoutAccount = apiKeyEnvironment !== null && capability.state === 'signed_out';
    if (!capability.available && !proxyWithoutAccount && !keyWithoutAccount) {
      return bailEarly(`${definition.displayName} is unavailable: ${capability.unavailableReason || 'command not found'}`);
    }
    let environment = apiKeyEnvironment ?? process.env;
    if (request.route === 'proxy') {
      if (!supportsProxy(request.agent) || !this.options.resolveProxyEnvironment) {
        return bailEarly(`${definition.displayName} does not have a Universal Proxy route in this KAI build.`);
      }
      try {
        environment = await this.options.resolveProxyEnvironment(request.agent, request, model) ?? process.env;
      } catch (error) {
        return bailEarly(`Universal Proxy route is unavailable: ${error instanceof Error ? error.message : String(error)}`);
      }
      const cancelledDuringProxyLookup = checkCancelledEarly();
      if (cancelledDuringProxyLookup) return cancelledDuringProxyLookup;
    }

    // A command-line agent cannot be stopped command by command, so pushing is switched off for all it starts: in a
    // build, and in a run that must ask first, which a command-line agent has no way to do. The one exception is a run
    // on its own in a project with a remote, admitted by canPush before the run started: nothing new slips through, and
    // the tool allow-list admits exactly the plain push. Builds and crews are never given canPush, so their blocks stay.
    if ((buildGuard.rules(request.conversationId) || request.crewCommands || request.askBeforePublish) && request.canPush !== true) {
      environment = { ...environment, ...pushBlockEnv(environment) };
    }

    const proxyBaseUrl = request.route === 'proxy' && (request.agent === 'qwen' || request.agent === 'codex')
      ? environment.OPENAI_BASE_URL
      : undefined;
    if (proxyBaseUrl && request.agent === 'qwen') {
      environment = { ...environment, QWEN_CODE_SYSTEM_SETTINGS_PATH: writeQwenProxySettings(proxyBaseUrl, model) };
    }
    environment = claudeToolTimeoutEnvironment(request.agent, environment);
    // The person's own tools go to a run with full access only: nobody can answer an approval for them here.
    let mcpArgs: string[] = [];
    if (request.autonomy === 'full') {
      try {
        const servers = await this.options.loadMcpServers?.() ?? [];
        mcpArgs = userMcpArgs(request.agent, servers, policies);
      } catch {
        mcpArgs = [];
      }
    }
    const args = buildAgentArgs(request, cwd, resumeSessionId, customPermissions, model, proxyBaseUrl, imagePaths, policies, mcpArgs);
    // Its prompt is an argument. Behind a Windows .cmd shim only the first line would arrive, and Windows caps a
    // command line at a few thousand characters, so say so plainly instead of failing with "command line too long".
    if (request.agent === 'kimi' && process.platform === 'win32') {
      const native = resolveWindowsExecutable(this.commandFor('kimi'), environment);
      const promptIndex = args.indexOf('-p') + 1;
      const kimiPrompt = args[promptIndex];
      if (!native && promptIndex > 0 && kimiPrompt) args[promptIndex] = singleLinePrompt(kimiPrompt);
      const limit = native ? KIMI_WINDOWS_NATIVE_LIMIT : KIMI_WINDOWS_SHIM_LIMIT;
      const needed = args.reduce((total, argument) => total + argument.length + 3, 0);
      if (needed > limit) {
        return bailEarly(
          `Kimi Code takes its prompt as a command-line argument, and Windows allows about ${limit.toLocaleString('en-US')} characters (this run needs ${needed.toLocaleString('en-US')}). `
          + (native ? 'Use another agent for this part.' : 'Install the native Kimi Code with its PowerShell installer to raise the limit to about 30,000, or use another agent for this part.'),
        );
      }
    }
    // Claude takes further messages on stdin while it works, and reads each one at its next step.
    const live = request.agent === 'claude';
    if (live) args.push('--input-format', 'stream-json');
    const cancelledBeforeSpawn = checkCancelledEarly();
    if (cancelledBeforeSpawn) return cancelledBeforeSpawn;

    const events: PersistedEvent[] = [lifecycleEvent(request, 'starting', model
      ? `${definition.displayName} starting on ${model}${modelNote ? ` (${modelNote})` : ''}.`
      : `${definition.displayName} starting.`)];
    /**
     * One event, both places it has to be: the window watching the run, and the list this run returns.
     *
     * Only the returned list is saved with the conversation, so an event sent to the window alone would show while
     * the run was going and then disappear when the saved record replaced it. The Direct API runtime emits the same
     * way.
     */
    const emit = (event: PersistedEvent): void => {
      events.push(event);
      onEvent?.(event);
    };
    const outputParts: string[] = [];
    const errors: string[] = [];
    let sessionId = resumeSessionId;
    let stdoutCarry = '';
    let stderrCarry = '';
    let exitCode: number | null = null;
    let exitSignal: NodeJS.Signals | null = null;
    // Every tool a claude run starts, by the id its result will answer with. Closing them is what lets the
    // transcript show a failed command or a refused edit — and the count of open Task calls is what lets a run
    // report how many sub-agents it has going at once.
    const pendingToolCalls = new Map<string, string>();
    // A CLI that has gone quiet. See `SILENCE_WARNING_MS`.
    let lastOutputAt = Date.now();
    let warnedAboutSilence = false;

    /*
     * A CLI that has stopped saying anything.
     *
     * There was no such watch, and a run whose process was alive but stuck showed the composer's rotating status
     * words for as long as it was left — indistinguishable from an agent thinking hard, with nothing to act on.
     *
     * What this does is say so, not kill it. KAI cannot tell "slow" from "stuck" from outside: a long model call emits
     * nothing, and so does a wedged process. Ending a run on a timer would throw away the work of an agent that was
     * merely thinking, and the checkpoint only reaches so far. Saying so, on the other hand, cannot be wrong — and
     * Stop, which now actually stops, is one click away.
     */
    const silenceWatch = setInterval(() => {
      if (warnedAboutSilence || Date.now() - lastOutputAt < SILENCE_WARNING_MS) return;
      warnedAboutSilence = true;
      emit({
        schemaVersion: 1,
        id: eventId(),
        taskId: request.conversationId,
        timestamp: nowIso(),
        agent: request.agent,
        type: 'notice',
        message: `${definition.displayName} has produced no output for ${Math.round(SILENCE_WARNING_MS / 60_000)} minutes. It may be thinking, or it may be stuck — press Stop to end the run.`,
      });
    }, 30_000);
    silenceWatch.unref?.();

    // Steps the agent has started and not finished. It is only stopped for a message between steps.
    const openSteps = new Set<string>();
    // The agent has done something, so a stop now has work to come back to.
    let underWay = false;
    let turnArgs = args;
    // The first prompt carries whatever was typed while the run was being prepared.
    const early = live || request.agent === 'kimi' ? [] : this.inbox.get(request.conversationId)?.splice(0) ?? [];
    let turnInput = live ? claudeUserLine(request.prompt) : inputFor(request);

    try {
      if (early.length > 0) turnInput = `${turnInput}\n\n${(await stageSteerImages(cwd, early)).text}`;
      for (;;) {
        const turn = new AbortController();
        const stopTurn = (): void => turn.abort();
        if (controller.signal.aborted) turn.abort();
        else controller.signal.addEventListener('abort', stopTurn, { once: true });
        let interrupted = false;
        const errorsBefore = errors.length;
        openSteps.clear();
        active.nudge = () => {
          if (live || interrupted || active.paused || !underWay || openSteps.size > 0) return;
          if (!this.inbox.get(request.conversationId)?.length) return;
          interrupted = true;
          turn.abort();
        };

        for await (const chunk of streamProcess(
          this.commandFor(request.agent),
          turnArgs,
          cwd,
          turn.signal,
          turnInput,
          environment,
          (child) => {
            active.child = child;
            active.listening = live;
            if (live) for (const message of this.inbox.get(request.conversationId)?.splice(0) ?? []) child.stdin?.write(claudeUserLine(message.text, message.images));
          },
          live,
        )) {
          if (isProcessResult(chunk)) {
            exitCode = chunk.code;
            exitSignal = chunk.signal;
            continue;
          }

          lastOutputAt = Date.now();
          warnedAboutSilence = false;
          if (chunk.stream === 'stdout') {
            const buffered = stdoutCarry + chunk.text;
            const lines = buffered.split(/\r?\n/);
            stdoutCarry = lines.pop() ?? '';
            for (const line of lines) consumeLine(line);
            active.nudge();
          } else {
            const buffered = stderrCarry + chunk.text;
            const lines = buffered.split(/\r?\n/);
            stderrCarry = lines.pop() ?? '';
            for (const line of lines) {
              const trimmed = stripAnsi(line.trim());
              // A server the CLI could not reach is not a failure of this run, so it is not kept where the run's
              // error is read from — neither as the reason nor as the sole evidence that there was one.
              if (trimmed && !isMcpTransportNoise(trimmed)) errors.push(trimmed);
            }
          }
        }
        controller.signal.removeEventListener('abort', stopTurn);
        active.listening = false;
        delete active.nudge;

        // A stopped process leaves half a line and its own complaints behind; neither belongs to the run.
        if (stdoutCarry.trim() && !interrupted) consumeLine(stdoutCarry);
        // The line still in the carry never got its newline, and it counts like any other.
        const trailingStderr = stripAnsi(stderrCarry.trim());
        if (trailingStderr && !isMcpTransportNoise(trailingStderr)) errors.push(trailingStderr);
        stdoutCarry = '';
        stderrCarry = '';
        if (interrupted) errors.length = errorsBefore;

        const waiting = this.inbox.get(request.conversationId);
        if (controller.signal.aborted || !waiting?.length || (!interrupted && exitCode !== 0)) break;
        const next = await stageSteerImages(cwd, waiting.splice(0));
        // Without a session to go back to, the agent is told the whole job again.
        const prompt = sessionId ? next.text : `${request.prompt}\n\nYou already started on this, so check what is done before doing it again.\n\n${next.text}`;
        turnArgs = buildAgentArgs({ ...request, prompt }, cwd, sessionId, customPermissions, model, proxyBaseUrl, request.agent === 'codex' ? next.paths : [], policies, mcpArgs);
        if (live) turnArgs.push('--input-format', 'stream-json');
        turnInput = live ? claudeUserLine(prompt) : inputFor({ agent: request.agent, prompt });
        emit({ schemaVersion: 1, id: eventId(), taskId: request.conversationId, timestamp: nowIso(), agent: request.agent, type: 'notice', message: `${definition.displayName} is picking up your message.` });
      }
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error));
      exitCode = 1;
    } finally {
      clearInterval(silenceWatch);
      this.activeRuns.delete(request.conversationId);
      active.child = null;
    }

    const output = outputParts.join('').trim();
    // A stop is the person's own doing, not a failure of the run, so it is reported the way the Direct API path has
    // always reported one: its own lifecycle word, and no error. It used to arrive as a failure carrying the text
    // "run cancelled", which every caller then had to recognise by matching that word.
    const cancelled = controller.signal.aborted;
    const failed = !cancelled && (exitCode !== 0 || (!output && errors.length > 0));
    const rawError = failed
      ? errors.at(-1) || `${definition.displayName} exited with code ${exitCode ?? 'unknown'}${exitSignal ? ` (${exitSignal})` : ''}.`
      : undefined;
    // The CLI rejects a model it does not recognize the same way whether the name is wrong or just newer than the
    // installed CLI build. Since KAI's model list is not the source of truth for what an account can reach, treat
    // this as "update the CLI" rather than "pick a different model".
    const error = failed && model && isUnknownModelError(rawError ?? '')
      ? `${rawError} If "${model}" was released after this copy of ${definition.displayName} was installed, update it and try again: ${agentInstallCommand(request.agent)}`
      : rawError;

    if (modelKey && failed && isUnknownModelError(rawError ?? '')) {
      this.rejectedModels.set(modelKey, `Update ${definition.displayName} or select another model.`);
    } else if (modelKey && !failed && !cancelled) {
      this.rejectedModels.delete(modelKey);
    }

    if (output) {
      events.push({
        schemaVersion: 1,
        id: eventId(),
        taskId: request.conversationId,
        timestamp: nowIso(),
        agent: request.agent,
        type: 'text.delta',
        channel: 'assistant',
        text: output,
      });
    }
    if (error) {
      events.push({
        schemaVersion: 1,
        id: eventId(),
        taskId: request.conversationId,
        timestamp: nowIso(),
        agent: request.agent,
        type: 'error',
        message: error,
        recoverable: true,
      });
    }
    events.push(
      lifecycleEvent(
        request,
        cancelled ? 'cancelled' : failed ? 'failed' : 'completed',
        cancelled
          ? `${definition.displayName} stopped before it finished.`
          : failed ? error || `${definition.displayName} failed.` : `${definition.displayName} completed.`,
      ),
    );

    // Codex writes its allowance into the session rollout, not the stream, so it is read from there once the run ends.
    // Fire and forget: the result must not wait on a file read.
    if (request.agent === 'codex' && request.route !== 'proxy' && sessionId) {
      readCodexSessionUsage(codexSessionsRoot(), sessionId)
        .then((snapshot) => { if (snapshot) reportProviderUsage(snapshot); })
        .catch(() => undefined);
    }

    return {
      status: failed || cancelled ? 'failed' : 'completed',
      ...(cancelled ? { cancelled: true } : {}),
      output,
      outputAgent: request.agent,
      events,
      sessionId,
      error,
      // A proxy run failing on credentials is the proxy's key, not the CLI's account.
      ...(failed && request.route !== 'proxy' && [error ?? '', ...errors].some(isSignInError) ? { signInRequired: true } : {}),
    };

    function consumeLine(line: string): void {
      if (!line.trim()) return;
      // The turn is over, so stdin closes and the process can end. Anything already written is still answered.
      if (active.listening && isResultLine(line)) {
        active.listening = false;
        active.child?.stdin?.end();
      }
      const step = stepChange(line, request.agent);
      for (const id of step.started) openSteps.add(id);
      for (const id of step.finished) openSteps.delete(id);
      const parsed = parseAgentLine(line, request.agent);
      if (parsed.text || step.started.length > 0 || step.finished.length > 0) underWay = true;
      // A proxy run's limits belong to the proxy's key, not the person's plan, so they are not recorded.
      if (parsed.usage && request.route !== 'proxy') reportProviderUsage(parsed.usage);
      if (parsed.sessionId) sessionId = parsed.sessionId;
      if (parsed.error) errors.push(stripAnsi(parsed.error));
      if (parsed.text) {
        // Two messages from the agent arrive as two blocks of text with nothing between them, which read as one run-on
        // sentence ("...done.I'll record..."). A finished sentence followed by a new one gets a paragraph break.
        const joined = outputParts.length > 0 && /[.!?:)]$/.test(outputParts.join('')) && /^[^\s]/.test(parsed.text);
        const text = joined ? `\n\n${parsed.text}` : parsed.text;
        outputParts.push(text);
        onEvent?.(streamTextEvent(request, text));
      }
      if (parsed.resultText?.trim()) {
        // Result envelopes can repeat streamed text, or contain the final
        // answer after progress-only messages. Suppress only an actual repeat.
        const previous = outputParts.join('').trimEnd();
        const result = parsed.resultText.trim();
        const additional = previous.endsWith(result) ? ''
          : previous && result.startsWith(previous) ? result.slice(previous.length)
          : `${previous ? '\n\n' : ''}${result}`;
        if (additional) {
          outputParts.push(additional);
          onEvent?.(streamTextEvent(request, additional));
        }
      }
      for (const tool of parsed.tools ?? []) {
        if (tool.callId) pendingToolCalls.set(tool.callId, tool.name);
      }
      const resolved: ParsedToolCall[] = [];
      for (const result of parsed.toolResults ?? []) {
        const name = pendingToolCalls.get(result.callId);
        if (!name) continue;
        pendingToolCalls.delete(result.callId);
        resolved.push({
          name,
          status: result.status,
          callId: result.callId,
          // Shaped like every other tool call's output so the command card can render it. Deliberately without an
          // exit code: claude reports a failure as text, and inventing a code would let a text-only result be
          // recorded as a check the agent ran.
          ...(result.output === undefined ? {} : { output: { output: result.output } }),
        });
      }
      // What the CLI was doing, which is what makes an unattended run legible — and what lets a check the agent ran
      // itself be recorded. Text is left on the path above so nothing is emitted twice.
      const withResolved = resolved.length > 0 ? { ...parsed, tools: [...(parsed.tools ?? []), ...resolved] } : parsed;
      for (const event of lineEvents(request, withResolved)) emit(event);
    }
  }

  /** Messages for a conversation's run that no process has read yet. */
  private readonly inbox = new Map<string, SteerMessage[]>();

  /** A run for this conversation is being prepared, so messages are held for it from now on. */
  expect(conversationId: string): void {
    if (!this.inbox.has(conversationId)) this.inbox.set(conversationId, []);
  }

  forget(conversationId: string): void {
    this.inbox.delete(conversationId);
  }

  /** The run is reading stdin, so a message reaches it without being stopped. */
  listening(conversationId: string): boolean {
    const active = this.activeRuns.get(conversationId);
    return Boolean(active?.listening && active.child?.stdin?.writable);
  }

  /**
   * Hands a message to a run. Claude reads it from stdin. Any other agent is stopped after its current step and
   * resumed with it. False when there is no run to give it to.
   */
  say(conversationId: string, text: string, images: readonly AttachedImage[] = []): boolean {
    const active = this.activeRuns.get(conversationId);
    if (active?.controller.signal.aborted) return false;
    if (active && this.listening(conversationId)) {
      active.child!.stdin!.write(claudeUserLine(text, images));
      return true;
    }
    if (!active && !this.inbox.has(conversationId)) return false;
    this.expect(conversationId);
    this.inbox.get(conversationId)!.push({ text, images });
    active?.nudge?.();
    return true;
  }

  cancel(conversationId: string): boolean {
    const active = this.activeRuns.get(conversationId);
    if (!active) return false;
    active.controller.abort();
    return true;
  }

  async pause(conversationId: string): Promise<boolean> {
    const active = this.activeRuns.get(conversationId);
    if (!active || active.paused) return false;
    // No process to hold yet: the run is still starting up, so there is nothing to suspend and saying otherwise
    // would promise a pause that never happened.
    if (!active.child?.pid) return false;
    active.paused = true;
    await (this.options.suspendProcess ?? suspendProcessTree)(active.child.pid);
    return true;
  }

  async resume(conversationId: string): Promise<boolean> {
    const active = this.activeRuns.get(conversationId);
    if (!active || !active.paused) return false;
    if (active.child?.pid) {
      await (this.options.resumeProcess ?? resumeProcessTree)(active.child.pid);
    }
    active.paused = false;
    return true;
  }

  private commandFor(id: AgentId): string {
    return this.commandOverrides[id] || AGENTS[id].command;
  }

  /** Cancelled before the CLI ever spawned — setup (capability/proxy lookup) was still in flight when Stop landed. */
  private cancelledEarly(request: AgentRunRequest): AgentExecutionResult {
    const definition = AGENTS[request.agent];
    return {
      status: 'failed',
      cancelled: true,
      output: '',
      outputAgent: request.agent,
      events: [lifecycleEvent(request, 'cancelled', `${definition.displayName} stopped before it started.`)],
      error: undefined,
    };
  }

  private immediateFailure(request: AgentRunRequest, message: string): AgentExecutionResult {
    return {
      status: 'failed',
      output: '',
      outputAgent: request.agent,
      events: [
        lifecycleEvent(request, 'failed', message),
        {
          schemaVersion: 1,
          id: eventId(),
          taskId: request.conversationId,
          timestamp: nowIso(),
          agent: request.agent,
          type: 'error',
          message,
          recoverable: true,
        },
      ],
      error: message,
    };
  }
}

/**
 * Qwen Code and Gemini CLI take the prompt on stdin and append `-p` to it ("Appended to input on stdin"). A
 * multi-line prompt cannot travel as a Windows command-line argument: cmd.exe ends the command at the first
 * newline, so the agent would receive only the first line.
 */
const STDIN_PROMPT_NOTE = 'Carry out the request above.';

/** What a whole command line may hold on Windows: about 32,000 for a native program, about 8,000 behind cmd.exe. */
export const KIMI_WINDOWS_NATIVE_LIMIT = 30_000;
export const KIMI_WINDOWS_SHIM_LIMIT = 7_500;

/** Newlines flattened to a visible marker, for a CLI that can only receive its prompt as one command-line argument. */
export function singleLinePrompt(prompt: string): string {
  return prompt.replace(/[ \t]*\r?\n(?:[ \t]*\r?\n)*[ \t]*/g, ' \u23CE ');
}

/**
 * The real executable behind a command name on Windows, when it is a native .exe or .com. Those can be started
 * directly, so arguments reach them exactly; npm's .cmd shims cannot and still need cmd.exe.
 */
export function resolveWindowsExecutable(
  command: string,
  environment: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string | null {
  if (platform !== 'win32') return null;
  const pathKey = Object.keys(environment).find((key) => key.toLowerCase() === 'path');
  const directories = /[\\/]/.test(command) ? [''] : (pathKey ? environment[pathKey] ?? '' : '').split(';').filter(Boolean);
  const extensions = path.extname(command) ? [''] : ['.com', '.exe', '.bat', '.cmd'];
  for (const directory of directories) {
    for (const extension of extensions) {
      const candidate = directory ? path.join(directory, `${command}${extension}`) : `${command}${extension}`;
      if (!existsSync(candidate)) continue;
      // cmd.exe would run whichever of these it finds first, so a .cmd shim found first means no direct start.
      return /\.(?:exe|com)$/i.test(candidate) ? candidate : null;
    }
  }
  return null;
}

/**
 * KAI tool names mapped to the Claude Code tools that cover them. Only whole-tool denials can cross this boundary:
 * Claude's own tool loop cannot be intercepted, and a glob (such as `mcp_*`) has no single flag equivalent.
 */
const CLAUDE_TOOL_NAMES: Readonly<Record<string, readonly string[]>> = {
  run_command: ['Bash'],
  read_file: ['Read'],
  list_files: ['Glob'],
  search_files: ['Grep', 'Glob'],
  replace_in_file: ['Edit'],
  multi_edit: ['Edit'],
  write_file: ['Write'],
  create_file: ['Write'],
  delete_file: ['Bash'],
  move_file: ['Bash'],
  web_search: ['WebSearch'],
  web_fetch: ['WebFetch'],
};

/**
 * The Claude Code `--disallowedTools` values the project's rules can express. A whole-tool deny rule maps through
 * CLAUDE_TOOL_NAMES; a deny rule that matches commands maps to the `Bash(prefix*)` and `PowerShell(prefix*)` patterns
 * Claude Code understands, when it only matches those commands. A path rule that only guards edits crosses as the
 * `Edit(<glob>)` and `Write(<glob>)` patterns, which is the same guard in the form Claude Code speaks. While a run is
 * unattended, an ask rule is enforced exactly like a deny: nobody can answer it.
 */
export function claudeDisallowedTools(rules: readonly PermissionRule[] | undefined, options?: { unattended?: boolean }): string[] {
  if (!rules?.length) return [];
  const names = new Set<string>();
  for (const rule of rules) {
    if (rule.effect !== 'deny' && !(options?.unattended && rule.effect === 'ask')) continue;
    if (rule.commands.length > 0) {
      if (rule.paths.length > 0) continue;
      if (!(rule.tools.length === 0 || rule.tools.some((tool) => tool === 'run_command' || tool === '*'))) continue;
      for (const prefix of rule.commands) {
        const trimmed = prefix.trim();
        if (!trimmed || trimmed.includes('(') || trimmed.includes(')')) continue;
        const pattern = trimmed.endsWith('*') ? trimmed : `${trimmed}*`;
        names.add(`Bash(${pattern})`);
        names.add(`PowerShell(${pattern})`);
      }
      continue;
    }
    if (rule.paths.length > 0) {
      // A path rule that also guards a non-edit tool is a wider guard than Edit/Write can say, so it stays KAI-side.
      if (!rule.tools.every((tool) => PATH_EDIT_TOOLS.has(tool))) continue;
      for (const glob of rule.paths) {
        const trimmed = glob.trim();
        if (!trimmed || trimmed.includes('(') || trimmed.includes(')')) continue;
        names.add(`Edit(${trimmed})`);
        names.add(`Write(${trimmed})`);
      }
      continue;
    }
    for (const tool of rule.tools) {
      for (const mapped of CLAUDE_TOOL_NAMES[tool] ?? []) names.add(mapped);
    }
  }
  return [...names];
}

/** The project tool names a path rule means "file edits", the only rules the Edit and Write patterns can carry. */
const PATH_EDIT_TOOLS: ReadonlySet<string> = new Set(['replace_in_file', 'multi_edit', 'write_file', 'create_file', 'apply_patch', '*']);

/** The provider each command-line CLI actually talks to on a direct run. Only ids `providerIdSchema` has. */
export const CLI_VENDOR_PROVIDER: Readonly<Partial<Record<AgentId, string>>> = {
  claude: 'anthropic',
  codex: 'openai',
  kimi: 'moonshot',
};

/** The display names used when a policy refusal names the agent. */
const CLI_DISPLAY_NAMES: Readonly<Partial<Record<AgentId, string>>> = {
  claude: 'Claude',
  codex: 'Codex',
  qwen: 'Qwen Code',
  gemini: 'Gemini CLI',
  kimi: 'Kimi Code',
};

/**
 * What the person's policies (O8) mean for a command-line run, decided before anything is spawned.
 *
 * The provider policy ends the run by the agent's own id, and on a direct route by the vendor the CLI talks to.
 * Claude Code can carry whole-tool and exact-MCP denials into `--disallowedTools` (`claudeDenied`), even in bypass
 * mode, because a policy overrides every access mode. The other CLIs have no way to switch a tool or MCP server off
 * one by one, so any tool or MCP policy stops them before they start, and a `mcp` wildcard has no single-name form
 * even for Claude. `refuse` carries that stop's message; `claudeDenied` the flags Claude must get.
 */
export function cliPolicyCheck(
  agent: AgentId,
  route: 'direct' | 'proxy',
  policies: PolicySettings | undefined,
): { refuse?: string; claudeDenied: string[] } {
  const claudeDenied: string[] = [];
  if (!policies?.deny?.length) return { claudeDenied };
  const denyNote = (denial: { note?: string } | null): string => (denial?.note ? ` ${denial.note}` : '');
  const provider = policyDenies(policies, 'provider', agent);
  if (provider) {
    return { refuse: `Your policies forbid ${agent}.${denyNote(provider)}`, claudeDenied };
  }
  const vendor = CLI_VENDOR_PROVIDER[agent];
  if (route !== 'proxy' && vendor) {
    const vendorDenial = policyDenies(policies, 'provider', vendor);
    if (vendorDenial) {
      return { refuse: `Your policies forbid the provider ${agent} uses (${vendor}).${denyNote(vendorDenial)}`, claudeDenied };
    }
  }
  const tools = policies.deny.filter((entry) => entry.kind === 'tool');
  const servers = policies.deny.filter((entry) => entry.kind === 'mcp');
  const advice = 'Use an API run, or command-line Claude.';
  if (agent === 'claude') {
    const wildcard = servers.find((entry) => entry.name.endsWith('*'));
    if (wildcard) {
      return { refuse: `Your policies forbid the MCP server ${wildcard.name}, and a wildcard has no single name Claude can switch off. ${advice}`, claudeDenied };
    }
    // KAI tool names, exact or with a trailing *, cross through the map; a name already in Claude's form goes as is.
    for (const key of Object.keys(CLAUDE_TOOL_NAMES)) {
      if (policyDenies(policies, 'tool', key)) {
        for (const mapped of CLAUDE_TOOL_NAMES[key] ?? []) if (!claudeDenied.includes(mapped)) claudeDenied.push(mapped);
      }
    }
    for (const entry of tools) {
      if (/^[A-Z][A-Za-z]+$/.test(entry.name) && !claudeDenied.includes(entry.name)) claudeDenied.push(entry.name);
    }
    for (const entry of servers) claudeDenied.push(`mcp__${entry.name}`);
    return { claudeDenied };
  }
  const blocking = tools[0] ?? servers[0];
  if (blocking) {
    return {
      refuse: `Your policies forbid the ${blocking.kind === 'tool' ? 'tool' : 'MCP server'} ${blocking.name}, and ${CLI_DISPLAY_NAMES[agent] ?? agent} cannot switch tools off one by one. ${advice}`,
      claudeDenied,
    };
  }
  return { claudeDenied };
}

const WRITER_TOOLS = ['hand_to_writer', 'writer_wait'] as const;

/** How long a command-line agent is told to wait for a tool: just above KAI's longest terminal wait. */
const TOOL_WAIT_SECONDS = 630;

/**
 * Claude Code stops waiting for an outside tool after about a minute unless told otherwise. A code writer hand-off
 * answers within four minutes and a KAI terminal wait can last ten, so both were reported as failed while still going.
 * A limit the person set themselves is kept.
 */
export function claudeToolTimeoutEnvironment(agent: AgentId, environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return agent === 'claude' && !environment.MCP_TOOL_TIMEOUT ? { ...environment, MCP_TOOL_TIMEOUT: String(TOOL_WAIT_SECONDS * 1_000) } : environment;
}

export function buildAgentArgs(
  request: Pick<AgentRunRequest, 'agent' | 'prompt' | 'autonomy' | 'reasoning' | 'permissionRules' | 'crewCommands' | 'canCommit' | 'canPush' | 'codeWriter'> & { route?: 'direct' | 'proxy' },
  cwd: string,
  resumeSessionId?: string,
  customPermissions?: Partial<Record<PermissionKey, boolean>>,
  model?: string,
  proxyBaseUrl?: string,
  imagePaths: readonly string[] = [],
  policies?: PolicySettings,
  /** The person's own MCP servers as flags, for a Claude, Codex or Qwen run with full access. */
  mcpArgs: readonly string[] = [],
): string[] {
  // Every supported CLI takes the model as `--model <name>`; without one the CLI keeps its own default.
  const modelArgs = model ? ['--model', model] : [];
  // Thinking effort: Claude Code has a flag, Codex takes a config override, the rest have no such setting.
  const effort = effortFitsAgent(request.agent, request.reasoning) ? request.reasoning : undefined;
  if (request.agent === 'codex') {
    const providerArgs = proxyBaseUrl ? codexProxyProviderArgs(proxyBaseUrl) : [];
    const imageArgs = imagePaths.flatMap((imagePath) => ['--image', imagePath]);
    // Full access is an explicit user choice in the composer. Preserve it when a
    // conversation resumes, otherwise Codex falls back to interactive approvals.
    const fullAccessArgs = request.autonomy === 'full' ? ['--dangerously-bypass-approvals-and-sandbox'] : [];
    // The hand-off tools only: the rest of KAI's terminal keeps the approvals this access level gives it.
    const writerArgs = request.codeWriter ? [
      ...WRITER_TOOLS.flatMap((tool) => ['-c', `mcp_servers.kai-terminal.tools.${tool}.approval_mode="approve"`]),
      '-c', `mcp_servers.kai-terminal.tool_timeout_sec=${TOOL_WAIT_SECONDS}`,
    ] : [];
    const effortArgs = [...(effort ? ['-c', `model_reasoning_effort="${effort}"`] : []), ...writerArgs, ...mcpArgs];
    if (resumeSessionId) return ['exec', ...providerArgs, 'resume', resumeSessionId, '--json', ...fullAccessArgs, ...modelArgs, ...effortArgs, ...imageArgs, '-'];
    return [
      'exec',
      ...providerArgs,
      '--json',
      ...fullAccessArgs,
      ...modelArgs,
      ...effortArgs,
      '--sandbox',
      codexSandbox(request.autonomy, customPermissions),
      '--skip-git-repo-check',
      '--cd',
      cwd,
      ...imageArgs,
      '-',
    ];
  }

  if (request.agent === 'claude') {
    const chosenMode = claudePermission(request.autonomy, customPermissions);
    const crew = request.crewCommands && chosenMode !== 'bypassPermissions'
      ? claudeCrewPermissions(request.crewCommands, { commit: request.canCommit, push: request.canPush })
      : null;
    const permissionMode = crew?.mode ?? chosenMode;
    // stream-json, not one JSON result at the end: it reports each message as it is written and names the tools the
    // run used, which is the difference between a claude run being legible while it works and being a blank hour
    // followed by a paragraph. `--verbose` is what the format requires. The CLI's own notices go to stderr, so they
    // never reach the reply.
    const args = ['-p', '--output-format', 'stream-json', '--verbose', '--permission-mode', permissionMode];
    if (permissionMode === 'bypassPermissions') args.push('--dangerously-skip-permissions');
    // Denials the harness can express: whole tools, command prefixes and edit paths. A crew run works with nobody
    // able to answer, so an ask rule is enforced there like a deny. The person's policies (O8) come on top, and a
    // policy denial crosses into bypass mode too: a policy overrides every access mode, while a permission rule's
    // denial keeps the current behaviour of staying out when the person chose bypass.
    const denied = [...claudeDisallowedTools(request.permissionRules, { unattended: Boolean(request.crewCommands) }), ...(crew?.denied ?? [])];
    const policyDenied = cliPolicyCheck('claude', request.route === 'proxy' ? 'proxy' : 'direct', policies).claudeDenied;
    for (const name of policyDenied) if (!denied.includes(name)) denied.push(name);
    const allowed = [...(crew?.allowed ?? []), ...(request.codeWriter ? WRITER_TOOLS.map((tool) => `mcp__kai-terminal__${tool}`) : [])];
    if (allowed.length > 0) args.push('--allowedTools', ...allowed);
    const permissionDenied = denied.filter((name) => !policyDenied.includes(name));
    const alwaysDenied = denied.filter((name) => policyDenied.includes(name));
    if (permissionDenied.length + alwaysDenied.length > 0 && permissionMode !== 'bypassPermissions') {
      args.push('--disallowedTools', ...denied);
    } else if (alwaysDenied.length > 0) {
      args.push('--disallowedTools', ...alwaysDenied);
    }
    args.push(...mcpArgs, ...modelArgs);
    if (effort) args.push('--effort', effort);
    if (resumeSessionId) args.push('--resume', resumeSessionId);
    return args;
  }

  if (request.agent === 'qwen') {
    const args = ['--output-format', 'stream-json', '--approval-mode', qwenApproval(request.autonomy, customPermissions), ...modelArgs];
    if (proxyBaseUrl) args.push('--auth-type', 'openai', '--openai-base-url', proxyBaseUrl);
    if (resumeSessionId) args.push('--resume', resumeSessionId);
    args.push(...mcpArgs, '-p', STDIN_PROMPT_NOTE);
    return args;
  }

  if (request.agent === 'kimi') {
    if (request.autonomy === 'custom' || request.autonomy === 'autoEdit') {
      throw new Error('Kimi CLI cannot safely enforce KAI Custom or Auto edit permissions. Choose Plan or Full access, or use another agent for this run.');
    }
    const args = ['-p', request.prompt, '--output-format', 'stream-json', ...kimiApproval(request.autonomy), ...modelArgs];
    if (resumeSessionId) args.push('--session', resumeSessionId);
    return args;
  }

  const args = [
    '-p',
    STDIN_PROMPT_NOTE,
    '--output-format',
    'stream-json',
    '--approval-mode',
    geminiApproval(request.autonomy, customPermissions),
    '--skip-trust',
    ...modelArgs,
  ];
  if (resumeSessionId) args.push('--resume', resumeSessionId);
  return args;
}

interface SteerMessage {
  text: string;
  images: readonly AttachedImage[];
}

/** The messages as one prompt. Their pictures are saved inside the project, where a CLI's file tools can open them. */
async function stageSteerImages(cwd: string, messages: readonly SteerMessage[]): Promise<{ text: string; paths: string[] }> {
  const paths: string[] = [];
  const images = messages.flatMap((message) => message.images);
  if (images.length > 0) {
    const folder = path.join(cwd, '.kai', 'tmp', 'attachments');
    await fs.mkdir(folder, { recursive: true });
    await fs.writeFile(path.join(folder, '.gitignore'), '*\n', { flag: 'wx' }).catch(() => undefined);
    for (const image of images) {
      const file = path.join(folder, `steer_${randomUUID()}.${image.mediaType.split('/')[1]}`);
      await fs.writeFile(file, Buffer.from(image.base64, 'base64'));
      paths.push(file);
    }
  }
  const text = messages.map((message) => message.text).join('\n\n');
  return { text: paths.length ? `${text}\n\nAttached images, open each one before answering:\n${paths.join('\n')}` : text, paths };
}

/** The steps a line of output starts or finishes, in each CLI's own words. */
export function stepChange(line: string, agent: AgentId): { started: string[]; finished: string[] } {
  const started: string[] = [];
  const finished: string[] = [];
  let value: Record<string, unknown> | undefined;
  try {
    value = asRecord(JSON.parse(line)) ?? undefined;
  } catch {
    value = undefined;
  }
  if (!value) return { started, finished };
  const note = (list: string[], id: unknown): void => { if (typeof id === 'string') list.push(id); };
  if (agent === 'codex') {
    const item = asRecord(value.item);
    if (item && ['command_execution', 'mcp_tool_call', 'file_change'].includes(String(item.type))) {
      if (value.type === 'item.started') note(started, item.id);
      if (value.type === 'item.completed') note(finished, item.id);
    }
    return { started, finished };
  }
  if (value.type === 'tool_use') note(started, value.tool_id);
  if (value.type === 'tool_result') note(finished, value.tool_id);
  for (const call of Array.isArray(value.tool_calls) ? value.tool_calls : []) note(started, asRecord(call)?.id);
  if (value.role === 'tool') note(finished, value.tool_call_id);
  const content = asRecord(value.message)?.content;
  for (const block of Array.isArray(content) ? content : []) {
    const record = asRecord(block);
    if (record?.type === 'tool_use') note(started, record.id);
    if (record?.type === 'tool_result') note(finished, record.tool_use_id);
  }
  return { started, finished };
}

/** One message in the form `--input-format stream-json` reads. */
function claudeUserLine(text: string, images: readonly AttachedImage[] = []): string {
  const content = [{ type: 'text', text }, ...images.map(anthropicImagePart)];
  return `${JSON.stringify({ type: 'user', message: { role: 'user', content } })}\n`;
}

function isResultLine(line: string): boolean {
  try {
    return (JSON.parse(line) as { type?: unknown } | null)?.type === 'result';
  } catch {
    return false;
  }
}

function inputFor(request: Pick<AgentRunRequest, 'agent' | 'prompt'>): string | undefined {
  // Kimi Code is the only CLI here that still takes its prompt as an argument (see run()).
  return request.agent === 'kimi' ? undefined : request.prompt;
}

function codexSandbox(
  autonomy: AutonomyMode,
  customPermissions?: Partial<Record<PermissionKey, boolean>>,
): 'read-only' | 'workspace-write' | 'danger-full-access' {
  if (autonomy === 'autoEdit') return 'workspace-write';
  if (autonomy === 'full') return 'danger-full-access';
  if (autonomy === 'custom' && customPermissions?.workspaceEdit) return 'workspace-write';
  return 'read-only';
}

function claudePermission(
  autonomy: AutonomyMode,
  customPermissions?: Partial<Record<PermissionKey, boolean>>,
): 'plan' | 'acceptEdits' | 'bypassPermissions' | 'default' {
  if (autonomy === 'custom') return customPermissions?.workspaceEdit ? 'acceptEdits' : 'default';
  if (autonomy === 'autoEdit') return 'acceptEdits';
  if (autonomy === 'full') return 'bypassPermissions';
  return 'plan';
}

function qwenApproval(autonomy: AutonomyMode, customPermissions?: Partial<Record<PermissionKey, boolean>>): 'plan' | 'auto-edit' | 'yolo' {
  if (autonomy === 'custom') return customPermissions?.workspaceEdit ? 'auto-edit' : 'plan';
  if (autonomy === 'autoEdit') return 'auto-edit';
  if (autonomy === 'full') return 'yolo';
  return 'plan';
}

function kimiApproval(autonomy: AutonomyMode): string[] {
  if (autonomy === 'custom' || autonomy === 'autoEdit') return ['--yolo'];
  if (autonomy === 'full') return ['--auto'];
  return ['--plan'];
}

function geminiApproval(autonomy: AutonomyMode, customPermissions?: Partial<Record<PermissionKey, boolean>>): 'plan' | 'auto_edit' | 'yolo' {
  if (autonomy === 'custom') return customPermissions?.workspaceEdit ? 'auto_edit' : 'plan';
  if (autonomy === 'autoEdit') return 'auto_edit';
  if (autonomy === 'full') return 'yolo';
  return 'plan';
}

const codexCallId = (item: Record<string, unknown>): { callId?: string } => typeof item.id === 'string' ? { callId: item.id } : {};

/** An outside tool's answer as short text. Pictures are named, not kept: one screenshot can be megabytes. */
function codexToolOutput(item: Record<string, unknown>): string {
  const content = asRecord(item.result)?.content;
  const parts = (Array.isArray(content) ? content : []).map((part) => {
    const record = asRecord(part);
    return typeof record?.text === 'string' ? record.text : record?.type ? `[${String(record.type)}]` : '';
  });
  const error = asRecord(item.error)?.message ?? (typeof item.error === 'string' ? item.error : '');
  return [String(error || ''), ...parts].filter(Boolean).join('\n').slice(0, 4_000);
}

export function parseAgentLine(line: string, agent: AgentId): ParsedAgentLine {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return { text: `${stripAnsi(line)}\n` };
  }
  if (!parsed || typeof parsed !== 'object') return {};
  const value = parsed as Record<string, unknown>;

  if (agent === 'codex') {
    if (value.type === 'thread.started' && typeof value.thread_id === 'string') {
      return { sessionId: value.thread_id };
    }
    const item = asRecord(value.item);
    if (value.type === 'item.completed' && item?.type === 'agent_message' && typeof item.text === 'string') {
      // Each completed item is a new message (progress or final), not a
      // duplicate result envelope. Keep all of them, separated as paragraphs.
      return item.text.trim() ? { text: `${item.text}\n\n` } : {};
    }
    // What the CLI did, as `codex exec --json` reports it. The tool is named `run_command` rather than codex's own
    // `command_execution` because the rest of KAI reads that name: the verification record and the command card both
    // look for a command in the call's input, and the exit code in its output.
    if (item?.type === 'command_execution') {
      const command = typeof item.command === 'string' ? item.command : '';
      if (value.type === 'item.started' && command) {
        return { tools: [{ name: 'run_command', status: 'started', input: { command }, ...codexCallId(item) }] };
      }
      if (value.type === 'item.completed' && command) {
        return {
          tools: [{
            name: 'run_command',
            ...codexCallId(item),
            status: item.exit_code === 0 ? 'completed' : 'failed',
            input: { command },
            output: {
              ...(typeof item.exit_code === 'number' ? { exitCode: item.exit_code } : {}),
              ...(typeof item.aggregated_output === 'string' ? { output: item.aggregated_output } : {}),
            },
          }],
        };
      }
    }
    // A call to an outside tool, such as a design app. Named the way API runs name the same tool.
    if (item?.type === 'mcp_tool_call' && (value.type === 'item.started' || value.type === 'item.completed')
      && typeof item.server === 'string' && typeof item.tool === 'string') {
      const call = { name: `mcp_${item.server}_${item.tool}`, ...codexCallId(item), ...(item.arguments === undefined || item.arguments === null ? {} : { input: item.arguments }) };
      if (value.type === 'item.started') return { tools: [{ ...call, status: 'started' }] };
      const failed = item.status === 'failed' || Boolean(item.error) || asRecord(item.result)?.isError === true;
      const output = codexToolOutput(item);
      return { tools: [{ ...call, status: failed ? 'failed' : 'completed', ...(output ? { output: { output } } : {}) }] };
    }
    if (value.type === 'item.completed' && item?.type === 'file_change') {
      const changes = Array.isArray(item.changes) ? item.changes : [];
      const mapped = changes.flatMap((change) => {
        const record = asRecord(change);
        const path = typeof record?.path === 'string' ? record.path : '';
        if (!path) return [];
        const kind = typeof record?.kind === 'string' ? record.kind : 'update';
        return [{
          path,
          action: (kind === 'add' ? 'created' : kind === 'delete' ? 'deleted' : 'edited') as ParsedFileChange['action'],
        }];
      });
      if (mapped.length > 0) return { changes: mapped };
    }
    const error = errorText(value);
    return error ? { error } : {};
  }

  if (agent === 'claude') {
    const sessionId = commonSessionId(value);
    if (value.type === 'result') {
      const usage = asRecord(value.usage);
      const amountUsd = typeof value.total_cost_usd === 'number' ? value.total_cost_usd : undefined;
      return {
        sessionId,
        resultText: typeof value.result === 'string' ? value.result : undefined,
        error: errorText(value),
        ...(amountUsd === undefined ? {} : {
          cost: {
            amountUsd,
            ...(typeof usage?.input_tokens === 'number' ? { inputTokens: usage.input_tokens } : {}),
            ...(typeof usage?.output_tokens === 'number' ? { outputTokens: usage.output_tokens } : {}),
          },
        }),
      };
    }
    if (value.type === 'assistant' || value.type === 'message') {
      return { sessionId, text: textFromClaudeMessage(value.message), tools: toolCallsFromClaudeMessage(value.message) };
    }
    // Carries the Task tool's result (and every other tool's), so a spawned sub-agent can be marked done rather
    // than showing as running for the rest of the turn.
    if (value.type === 'user') {
      return { sessionId, toolResults: toolResultsFromClaudeMessage(value.message) };
    }
    // Claude's allowance, read from the plan's own rate-limit events rather than guessed at from tokens.
    const usage = parseClaudeRateLimitEvent(value, Date.now());
    if (usage) return { sessionId, usage };
    return { sessionId, error: errorText(value) };
  }

  if (agent === 'kimi') {
    // Kimi Code prints one chat message per line; only assistant messages are reply text (tool results are not).
    const error = errorText(value);
    if (error) return { error };
    if (value.role !== 'assistant') return { sessionId: commonSessionId(value) };
    return { sessionId: commonSessionId(value), text: textFromFlatValue(value.content) ?? textFromClaudeMessage(value) };
  }

  const error = errorText(value);
  if (error) return { error };
  const sessionId = commonSessionId(value);
  if (value.type === 'assistant') {
    return { sessionId, text: textFromClaudeMessage(value.message) };
  }
  const candidateText = textFromCandidates(value.candidates);
  if (candidateText) return { sessionId, text: candidateText };
  const text = textFromFlatValue(value.delta)
    || textFromFlatValue(value.text)
    || textFromFlatValue(value.content)
    || textFromFlatValue(value.message);
  if (text) return { sessionId, text };
  if (typeof value.result === 'string') return { sessionId, resultText: value.result };
  return { sessionId };
}

function textFromClaudeMessage(message: unknown): string | undefined {
  const record = asRecord(message);
  const content = record?.content;
  if (!Array.isArray(content)) return undefined;
  const text = content
    .map((block) => (asRecord(block)?.type === 'text' ? asRecord(block)?.text : undefined))
    .filter((part): part is string => typeof part === 'string')
    .join('');
  return text || undefined;
}

/** The tools a Claude message asked for, named the way its `tool_use` blocks name them. */
function toolCallsFromClaudeMessage(message: unknown): ParsedToolCall[] | undefined {
  const content = asRecord(message)?.content;
  if (!Array.isArray(content)) return undefined;
  const calls = content.flatMap((block) => {
    const record = asRecord(block);
    if (record?.type !== 'tool_use' || typeof record.name !== 'string') return [];
    return [{
      name: record.name,
      status: 'started' as const,
      ...(record.input === undefined ? {} : { input: record.input }),
      ...(typeof record.id === 'string' ? { callId: record.id } : {}),
    }];
  });
  return calls.length > 0 ? calls : undefined;
}

/**
 * The `tool_result` blocks a claude `user` message carries back, keyed by the `tool_use_id` they answer.
 *
 * Every tool's result is read, not only the Task tool's. It used to be that only Task was matched back, so a Bash
 * command that failed, or an edit the person refused, stayed "started" in the transcript for the whole run — a
 * command card that never finished, and no sign of the error or the refusal that stopped it. The text is carried too,
 * because for a failed command the message *is* the failure.
 */
function toolResultsFromClaudeMessage(message: unknown): Array<{ callId: string; status: 'completed' | 'failed'; output?: string }> | undefined {
  const content = asRecord(message)?.content;
  if (!Array.isArray(content)) return undefined;
  const results = content.flatMap((block) => {
    const record = asRecord(block);
    if (record?.type !== 'tool_result' || typeof record.tool_use_id !== 'string') return [];
    const text = textFromToolResult(record.content);
    return [{
      callId: record.tool_use_id,
      status: record.is_error ? ('failed' as const) : ('completed' as const),
      ...(text === undefined ? {} : { output: text }),
    }];
  });
  return results.length > 0 ? results : undefined;
}

/** A tool result's content: a bare string, or a list of blocks. Bounded, because this goes into a saved event. */
function textFromToolResult(content: unknown): string | undefined {
  const parts = typeof content === 'string'
    ? [content]
    : Array.isArray(content)
      ? content.map((block) => asRecord(block)?.text).filter((part): part is string => typeof part === 'string')
      : [];
  const text = parts.join('\n').trim();
  if (!text) return undefined;
  return text.length > MAX_TOOL_RESULT_CHARS ? `${text.slice(0, MAX_TOOL_RESULT_CHARS)}\n[truncated]` : text;
}

function textFromCandidates(candidates: unknown): string | undefined {
  if (!Array.isArray(candidates)) return undefined;
  const first = asRecord(candidates[0]);
  const parts = asRecord(first?.content)?.parts;
  if (!Array.isArray(parts)) return undefined;
  const text = parts
    .map((part) => asRecord(part)?.text)
    .filter((part): part is string => typeof part === 'string')
    .join('');
  return text || undefined;
}

function textFromFlatValue(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

function commonSessionId(value: Record<string, unknown>): string | undefined {
  for (const key of ['session_id', 'sessionId', 'thread_id', 'threadId']) {
    if (typeof value[key] === 'string' && value[key]) return value[key] as string;
  }
  const result = asRecord(value.result);
  if (result) return commonSessionId(result);
  return undefined;
}

function errorText(value: Record<string, unknown>): string | undefined {
  if (typeof value.error === 'string') return value.error;
  const error = asRecord(value.error);
  if (typeof error?.message === 'string') return error.message;
  if (value.type === 'error' && typeof value.message === 'string') return value.message;
  return undefined;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function isCommandMissing(...values: Array<string | undefined>): boolean {
  const detail = values.filter(Boolean).join('\n');
  return /(?:not recognized|command not found|no such file or directory|is not installed|cannot find the (?:path|file))/i.test(
    detail,
  );
}

/** A visible terminal that stays open, so the user can read the installer's output and any error. */
async function launchInstallTerminal(commandLine: string, options: SignInLaunchOptions): Promise<void> {
  const [command, args, extra] = process.platform === 'win32'
    // Verbatim so cmd, not Node, parses the line; the Kimi pipe sits inside quotes and reaches PowerShell intact.
    ? ['cmd.exe', ['/d', '/c', `start "KAI install" cmd.exe /k ${commandLine}`], { windowsVerbatimArguments: true }]
    : process.platform === 'darwin'
      ? ['osascript', ['-e', `tell application "Terminal" to do script ${JSON.stringify(commandLine)}`], {}]
      : ['x-terminal-emulator', ['-e', 'sh', '-c', `${commandLine}; exec sh`], {}];
  await new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, { ...extra, cwd: options.cwd, env: options.env, detached: true, stdio: 'ignore', windowsHide: false });
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
    child.once('error', reject);
  });
}

async function launchDetachedSignIn(
  command: string,
  args: string[],
  options: SignInLaunchOptions,
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const useShell = process.platform === 'win32';
    const child = spawn(useShell ? quoteWinArg(command) : command, useShell ? args.map(quoteWinArg) : args, {
      cwd: options.cwd,
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
      shell: useShell,
      env: options.env,
    });
    let settled = false;
    child.once('spawn', () => {
      if (settled) return;
      settled = true;
      child.unref();
      resolve();
    });
    child.once('error', (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    });
  });
}

/** A sign-in check reads the account over the network, and a busy machine is slow to start the CLI at all. */
const AUTH_CHECK_MS = 20_000;

interface CommandInfo { available: boolean; version?: string; detail?: string; output?: string; timedOut?: boolean }

async function commandInfo(
  agent: AgentId,
  command: string,
  args: string[],
  timeoutMs = 5_000,
): Promise<CommandInfo> {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      shell: process.platform === 'win32',
      windowsHide: true,
      env: process.env,
    });
    let output = '';
    let error = '';
    let settled = false;
    const finish = (detail: CommandInfo): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(detail);
    };
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* already exited */ }
      finish({ available: false, detail: `${command} ${args.join(' ')} timed out.`, timedOut: true });
    }, timeoutMs);
    timer.unref?.();
    child.stdout?.on('data', (chunk) => { output += chunk.toString(); });
    child.stderr?.on('data', (chunk) => { error += chunk.toString(); });
    child.on('error', (caught) => finish({ available: false, detail: caught.message }));
    child.on('close', (code) => {
      const combined = stripAnsi((output || error).trim());
      if (code === 0 && args[0] === '--version') {
        finish({ available: true, version: combined || undefined, output: combined });
      } else if (code === 0 && isAuthenticated(agent, combined)) {
        finish({ available: true, output: combined });
      } else if (code === 0) {
        finish({ available: false, detail: combined || 'No signed-in account was reported.' });
      } else {
        finish({ available: false, detail: combined || `Exited with ${code}` });
      }
    });
  });
}

function isAuthenticated(agent: AgentId, output: string): boolean {
  if (agent === 'codex') return /logged in/i.test(output);
  if (agent === 'claude') {
    try {
      return (JSON.parse(output) as { loggedIn?: unknown }).loggedIn === true;
    } catch {
      return /loggedIn["']?\s*:\s*true/i.test(output);
    }
  }
  if (agent === 'qwen') {
    return !/no authentication method configured/i.test(output) && /authentication (?:method|status)|status:/i.test(output);
  }
  return true;
}

export async function* streamProcess(
  command: string,
  args: string[],
  cwd: string,
  signal: AbortSignal,
  stdin?: string,
  environment: NodeJS.ProcessEnv = process.env,
  onSpawn?: (child: ChildProcess) => void,
  /** Leaves stdin open after the prompt, for an agent that takes more messages while it works. The caller ends it. */
  keepStdinOpen = false,
): AsyncIterable<ProcessChunk | ProcessResult> {
  const executable = resolveWindowsExecutable(command, environment);
  const useShell = process.platform === 'win32' && !executable;
  const child = spawn(executable ?? (useShell ? quoteWinArg(command) : command), useShell ? args.map(quoteWinArg) : args, {
    cwd,
    shell: useShell,
    windowsHide: true,
    env: environment,
  });
  onSpawn?.(child);

  // A CLI that has already exited refuses the write; its exit is what reports the failure.
  child.stdin?.on('error', () => undefined);
  if (stdin !== undefined) child.stdin?.write(stdin);
  if (!keepStdinOpen) child.stdin?.end();

  const queue: Array<ProcessChunk | ProcessResult> = [];
  let done = false;
  let notify: (() => void) | undefined;
  const push = (item: ProcessChunk | ProcessResult): void => {
    queue.push(item);
    notify?.();
    notify = undefined;
  };
  const abort = (): void => {
    if (child.killed) return;
    // child.kill() alone only reaches the process node spawned directly. On Windows that is cmd.exe when the
    // CLI is an npm .cmd shim (useShell), so the real CLI process underneath survives and keeps running.
    if (child.pid) void killProcessTree(child.pid);
    else child.kill();
  };

  signal.addEventListener('abort', abort, { once: true });
  child.stdout?.on('data', (chunk) => push({ stream: 'stdout', text: chunk.toString() }));
  child.stderr?.on('data', (chunk) => push({ stream: 'stderr', text: chunk.toString() }));
  child.on('error', (error) => {
    push({ stream: 'stderr', text: error.message });
    done = true;
    push({ code: 1, signal: null });
  });
  // 'close' also waits for every process holding the CLI's output pipes. A tool the CLI started in the background
  // (a dev server, a watcher) can keep them open indefinitely, which would leave the run looking stuck long after
  // the agent finished. Once the CLI itself has exited, give its last output a moment and then stop waiting.
  let finished = false;
  const finishRun = (code: number | null, closeSignal: NodeJS.Signals | null): void => {
    if (finished) return;
    finished = true;
    signal.removeEventListener('abort', abort);
    child.stdout?.destroy();
    child.stderr?.destroy();
    done = true;
    push({ code, signal: closeSignal });
  };
  child.on('close', finishRun);
  child.on('exit', (code, closeSignal) => {
    const grace = setTimeout(() => finishRun(code, closeSignal), OUTPUT_DRAIN_GRACE_MS);
    grace.unref();
  });

  while (!done || queue.length > 0) {
    if (queue.length === 0) {
      await new Promise<void>((resolve) => { notify = resolve; });
      continue;
    }
    yield queue.shift()!;
  }
}

export function supportsProxy(agent: AgentId): boolean {
  return agent === 'claude' || agent === 'codex' || agent === 'qwen' || agent === 'kimi';
}

/** Kimi Code keeps OAuth credentials and configured providers under KIMI_CODE_HOME (default ~/.kimi-code). */
export function kimiSignedIn(home = process.env.KIMI_CODE_HOME || path.join(homedir(), '.kimi-code')): boolean {
  try {
    const credentials = path.join(home, 'credentials');
    if (existsSync(credentials) && readdirSync(credentials).length > 0) return true;
    const config = path.join(home, 'config.toml');
    return existsSync(config) && /^\s*\[providers\./m.test(readFileSync(config, 'utf8'));
  } catch {
    return false;
  }
}

/**
 * Ends a run's whole process tree, not just the directly spawned handle. Needed because a cancelled run is often
 * a shell (cmd.exe on Windows, /bin/sh elsewhere) wrapping the actual CLI process as a child of its own.
 */
async function killProcessTree(pid: number): Promise<void> {
  if (process.platform === 'win32') {
    await new Promise<void>((resolve) => {
      const killer = spawn('taskkill', ['/pid', String(pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore' });
      killer.once('error', () => resolve());
      killer.once('close', () => resolve());
    });
    return;
  }
  const descendants = [pid];
  for (let index = 0; index < descendants.length; index += 1) {
    try {
      const children = execSync(`pgrep -P ${descendants[index]}`, { encoding: 'utf8' }).trim();
      if (children) descendants.push(...children.split('\n').map(Number));
    } catch {
      // pgrep exits non-zero when a process has no children; nothing more to add for this branch.
    }
  }
  for (const id of descendants) {
    try { process.kill(id, 'SIGKILL'); } catch { /* already exited */ }
  }
}

async function suspendProcessTree(pid: number): Promise<void> {
  if (process.platform === 'win32') {
    await windowsProcessAction(pid, 'NtSuspendProcess');
    return;
  }
  process.kill(-pid, 'SIGSTOP');
}

async function resumeProcessTree(pid: number): Promise<void> {
  if (process.platform === 'win32') {
    await windowsProcessAction(pid, 'NtResumeProcess');
    return;
  }
  process.kill(-pid, 'SIGCONT');
}

async function windowsProcessAction(pid: number, method: 'NtSuspendProcess' | 'NtResumeProcess'): Promise<void> {
  const script = [
    "$ErrorActionPreference='Stop'",
    `$root=${pid}`,
    '$all=@($root)',
    '$pending=@($root)',
    'while($pending.Count -gt 0){$parents=$pending;$pending=@();$children=Get-CimInstance Win32_Process | Where-Object { $parents -contains $_.ParentProcessId };foreach($child in $children){if($all -notcontains $child.ProcessId){$all+=$child.ProcessId;$pending+=$child.ProcessId}}}',
    "Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;public static class KaiProcess{[DllImport(\"ntdll.dll\")]public static extern int NtSuspendProcess(IntPtr h);[DllImport(\"ntdll.dll\")]public static extern int NtResumeProcess(IntPtr h);}'",
    `foreach($id in $all){$p=Get-Process -Id $id -ErrorAction SilentlyContinue;if($p){[KaiProcess]::${method}($p.Handle) | Out-Null;$p.Dispose()}}`,
  ].join(';');
  await new Promise<void>((resolve, reject) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      windowsHide: true,
      stdio: 'ignore',
    });
    child.once('error', reject);
    child.once('close', (code) => code === 0 ? resolve() : reject(new Error(`Process ${method} failed with exit code ${code}.`)));
  });
}

function quoteWinArg(arg: string): string {
  if (arg === '') return '""';
  if (!/[\s"&|<>^()%!]/.test(arg)) return arg;
  return `"${arg.replace(/"/g, '""')}"`;
}

function isProcessResult(value: ProcessChunk | ProcessResult): value is ProcessResult {
  return 'code' in value;
}

function lifecycleEvent(
  request: Pick<AgentRunRequest, 'agent' | 'conversationId'>,
  status: 'starting' | 'completed' | 'failed' | 'cancelled',
  detail: string,
): PersistedEvent {
  return {
    schemaVersion: 1,
    id: eventId(),
    taskId: request.conversationId,
    timestamp: nowIso(),
    agent: request.agent,
    type: 'agent.lifecycle',
    status,
    detail,
  };
}

function streamTextEvent(request: Pick<AgentRunRequest, 'agent' | 'conversationId'>, text: string): PersistedEvent {
  return {
    schemaVersion: 1,
    id: eventId(),
    taskId: request.conversationId,
    timestamp: nowIso(),
    agent: request.agent,
    type: 'text.delta',
    channel: 'assistant',
    text,
  };
}

/**
 * The tool calls and file changes one parsed line carries, as events the rest of KAI reads.
 *
 * Exported beside the parser so the mapping can be pinned on its own: what a command call puts in `input` and
 * `output` decides whether the verification record and the command card can read it at all.
 */
export function lineEvents(
  // `route` is optional: a caller that does not know the route still gets its tool calls and changes mapped, and
  // only the cost event's provider attribution depends on it.
  request: Pick<AgentRunRequest, 'agent' | 'conversationId'> & { route?: AgentRunRequest['route'] },
  parsed: ParsedAgentLine,
): PersistedEvent[] {
  const built: PersistedEvent[] = [];
  for (const tool of parsed.tools ?? []) {
    built.push({
      schemaVersion: 1,
      id: eventId(),
      taskId: request.conversationId,
      timestamp: nowIso(),
      agent: request.agent,
      type: 'tool.call',
      name: tool.name,
      status: tool.status,
      ...(tool.input === undefined ? {} : { input: tool.input }),
      ...(tool.output === undefined ? {} : { output: tool.output }),
      ...(tool.callId === undefined ? {} : { callId: tool.callId }),
    });
  }
  for (const change of parsed.changes ?? []) {
    built.push({
      schemaVersion: 1,
      id: eventId(),
      taskId: request.conversationId,
      timestamp: nowIso(),
      agent: request.agent,
      type: 'file.change',
      path: change.path,
      action: change.action,
    });
  }
  // A CLI that states what the run cost is believed: the run's spend, the scorecard's cost and Auto's own figure all
  // read it from here. A CLI that only reports tokens is left alone rather than guessed at.
  if (parsed.cost) {
    built.push({
      schemaVersion: 1,
      id: eventId(),
      taskId: request.conversationId,
      timestamp: nowIso(),
      agent: request.agent,
      type: 'cost.update',
      ...parsed.cost,
      /*
       * A run through the Universal Proxy is paid, so it is counted.
       *
       * The usage budget counts only cost events that name a provider, because subscription CLI usage costs nothing
       * per token and must not be spent against a limit. That rule was also hiding every proxied run that reported a
       * figure — the proxy routes to a provider the account pays for, so a spend limit sat there not counting the
       * spending it was set to watch.
       *
       * `estimated` rather than `measured`, and that is the honest part: the figure is the CLI's own, priced at the
       * CLI's rates, which are not necessarily the rates of whatever the proxy routed to. Codex, Qwen and Kimi report
       * no figure at all through the proxy, so they are still uncounted — that needs the proxy's own cost records,
       * which live in the proxy's project.
       */
      ...(request.route === 'proxy' ? { provider: 'universal-proxy', estimateProvenance: 'estimated' as const } : {}),
    });
  }
  return built;
}

function eventId(): string {
  return `evt_${randomUUID()}`;
}

function nowIso(): string {
  return new Date().toISOString();
}

function stripAnsi(value: string): string {
  return value.replace(/\u001B\[[0-?]*[ -/]*[@-~]/g, '');
}
