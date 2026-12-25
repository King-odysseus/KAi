import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as net from 'node:net';
import * as path from 'node:path';
import type { AppSettings, ServiceKind, ServiceState, SettingsUpdate } from '@kai/contracts';
import {
  AuthenticatedLoopbackGateway,
  EngineLocator,
  RestartPolicy,
  ServiceManager,
  cognitive1Manifest,
  findAvailableLoopbackPort,
  universalProxyManifest,
  type EngineInstallation,
  type ServiceLaunchSpec,
} from '@kai/integrations';
import type { RedactedLogger, SettingsService } from '@kai/runtime';
import type { CredentialVault } from './credential-vault';
import type { DesktopPaths } from './paths';
import { KeyedQueue } from './keyed-queue';

/** The port the standalone Cognitive1 daemon uses. KAI's managed copy must not share it. */
export const STANDALONE_COGNITIVE1_PORT = 9876;
export const LEGACY_MANAGED_COGNITIVE1_PORT = 9877;
export const MANAGED_COGNITIVE1_PORT = 47831;

export function isLoopbackPortFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', () => resolve(false));
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
  });
}

/**
 * Migrate KAI's older managed defaults to its dedicated port. Other endpoints belong to the user.
 */
export async function moveOffStandalonePort(
  endpoint: string,
  isFree: (port: number) => Promise<boolean> = isLoopbackPortFree,
): Promise<string | null> {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return null;
  }
  if (!['127.0.0.1', 'localhost'].includes(url.hostname)) return null;
  if (![STANDALONE_COGNITIVE1_PORT, LEGACY_MANAGED_COGNITIVE1_PORT].includes(Number(url.port))) return null;
  for (let port = MANAGED_COGNITIVE1_PORT; port < MANAGED_COGNITIVE1_PORT + 50; port += 1) {
    if (await isFree(port)) {
      url.port = String(port);
      return url.toString().replace(/\/$/, '');
    }
  }
  return null;
}

/**
 * A configured port can be owned by a foreign program: the standalone Universal Proxy, another copy of KAI, or
 * an unrelated tool. Moving the managed service to the next free loopback port keeps "Enable" working instead
 * of leaving the service stuck on an address-in-use failure. Returns the port to use, or null to keep the one
 * that is configured — either because it is free, or because nothing nearby is free either.
 */
export async function moveOffBusyPort(
  port: number,
  isFree: (port: number) => Promise<boolean> = isLoopbackPortFree,
): Promise<number | null> {
  if (!Number.isInteger(port) || port < 1024 || port > 65_535) return null;
  if (await isFree(port)) return null;
  for (let candidate = port + 1; candidate <= 65_535 && candidate < port + 50; candidate += 1) {
    if (await isFree(candidate)) return candidate;
  }
  return null;
}

/** A plain-language message for the most common start failure. */
export function explainStartFailure(kind: ServiceKind, endpoint: string, error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (!/EADDRINUSE|address already in use/i.test(message)) return message;
  const port = (() => {
    try {
      return new URL(endpoint).port;
    } catch {
      return '';
    }
  })();
  const name = kind === 'cognitive1' ? 'Cognitive1' : 'the Universal Proxy';
  return `Port ${port || '(unknown)'} is already in use by another program, so ${name} could not start. Another copy may be running. Change the port in Settings or stop that program.`;
}

export interface ServiceControllerOptions {
  paths: DesktopPaths;
  settings: SettingsService;
  credentials: CredentialVault;
  logger: RedactedLogger;
  kaiRoot: string;
  resourcesPath: string;
  proxyLauncherPath: string;
  environment?: NodeJS.ProcessEnv;
  executablePath?: string;
  restartPolicy?: import('@kai/integrations').RestartPolicyOptions;
  /** Loopback port probe. Overridden in tests so port conflicts do not depend on the machine running them. */
  isPortFree?: (port: number) => Promise<boolean>;
  /** Runs after Universal Proxy starts on `port`, including after a restart or a move off a busy port. */
  onProxyStarted?: (port: number) => Promise<void>;
  /**
   * Runs after a service has stopped, for anything that has to be undone before its port goes dark. What needs this:
   * an agent config KAI pointed at the proxy has to be put back, or the CLI is left talking to nothing.
   */
  onServiceStopped?: (kind: ServiceKind) => void;
}

export interface ServiceLoopbackAccess {
  kind: ServiceKind;
  endpoint: string;
  token: string;
}

export class DesktopServiceController {
  private readonly manager = new ServiceManager(undefined, (kind, detail) => this.handleCrash(kind, detail));
  private readonly restartPolicies = new Map<ServiceKind, RestartPolicy>();
  private readonly exhausted = new Set<ServiceKind>();
  private readonly restartTimers = new Map<ServiceKind, NodeJS.Timeout>();
  private disposed = false;
  private readonly gateways = new Map<ServiceKind, AuthenticatedLoopbackGateway>();
  /** One start, stop or restart of a service at a time, and one restart shared by everyone who asks during it. */
  private readonly lifecycle = new KeyedQueue<ServiceKind>();
  private readonly locator: EngineLocator;
  private readonly executablePath: string;
  private readonly installationErrors = new Map<ServiceKind, string>();
  private cognitive1ApiKey: string | null = null;

  constructor(private readonly options: ServiceControllerOptions) {
    this.locator = new EngineLocator({
      kaiRoot: options.kaiRoot,
      resourcesPath: options.resourcesPath,
      environment: options.environment,
    });
    this.executablePath = options.executablePath ?? process.execPath;
  }

  async startConfigured(): Promise<void> {
    const settings = await this.options.settings.load();
    await Promise.all(
      (['cognitive1', 'universalProxy'] as const).map(async (kind) => {
        if (!serviceEnabled(settings, kind)) return;
        try {
          await this.start(kind, settings, false);
        } catch {
          // The manager retains the failed state and diagnostic detail.
        }
      }),
    );
  }

  async status(): Promise<ServiceState[]> {
    const settings = await this.options.settings.load();
    return Promise.all((['cognitive1', 'universalProxy'] as const).map((kind) => this.statusFor(kind, settings)));
  }

  start(kind: ServiceKind, suppliedSettings?: AppSettings, persistEnabled = true): Promise<ServiceState[]> {
    return this.lifecycle.run(kind, () => this.startNow(kind, suppliedSettings, persistEnabled));
  }

  private async startNow(kind: ServiceKind, suppliedSettings?: AppSettings, persistEnabled = true): Promise<ServiceState[]> {
    let settings = suppliedSettings ?? (await this.options.settings.load());
    const current = this.manager.getState(kind).status;
    if (current === 'ready' || current === 'starting') return this.status();

    const isPortFree = this.options.isPortFree ?? isLoopbackPortFree;
    if (kind === 'cognitive1') {
      const moved = await moveOffStandalonePort(settings.cognitive1.endpoint, isPortFree);
      if (moved) {
        settings = { ...settings, cognitive1: { ...settings.cognitive1, endpoint: moved } };
        await this.options.settings.update((current) => ({
          ...current,
          cognitive1: { ...current.cognitive1, endpoint: moved },
        }));
        this.options.logger.info('internal', `Cognitive1 endpoint moved to ${moved} from an older managed port`);
      }
    } else {
      const requested = settings.proxy.port;
      const moved = await moveOffBusyPort(requested, isPortFree);
      if (moved) {
        settings = { ...settings, proxy: { ...settings.proxy, port: moved } };
        await this.options.settings.update((current) => ({
          ...current,
          proxy: { ...current.proxy, port: moved },
        }));
        this.options.logger.info('internal', `Universal Proxy port moved to ${moved} because port ${requested} is already in use`);
      }
    }

    // Anything still holding this service's port from an earlier run is closed first, so it cannot make this start fail.
    await this.closeGateway(kind);
    let gateway: AuthenticatedLoopbackGateway | null = null;
    try {
      const spec = await this.launchSpec(kind, settings);
      const token = await this.ensureLoopbackToken(kind);
      gateway = new AuthenticatedLoopbackGateway({
        listenEndpoint: endpointFor(kind, settings),
        upstreamEndpoint: spec.endpoint,
        token,
      });
      await gateway.start();
      this.gateways.set(kind, gateway);
      await this.manager.start(spec);
      this.installationErrors.delete(kind);
    } catch (error) {
      await gateway?.stop().catch(() => undefined);
      // Only this start's own gateway is forgotten. Dropping another one from the map left it bound to the port with
      // nothing able to close it.
      if (this.gateways.get(kind) === gateway) this.gateways.delete(kind);
      const explained = explainStartFailure(kind, endpointFor(kind, settings), error);
      this.installationErrors.set(kind, explained);
      throw explained === messageOf(error) ? error : new Error(explained);
    }
    if (persistEnabled) await this.persistEnabled(kind, true);
    if (kind === 'universalProxy' && this.options.onProxyStarted) {
      try {
        await this.options.onProxyStarted(settings.proxy.port);
      } catch (error) {
        this.options.logger.error('service_error', 'Could not move agent routes to the Universal Proxy port', messageOf(error));
      }
    }
    return this.status();
  }

  private policyFor(kind: ServiceKind): RestartPolicy {
    let policy = this.restartPolicies.get(kind);
    if (!policy) {
      policy = new RestartPolicy(this.options.restartPolicy);
      this.restartPolicies.set(kind, policy);
    }
    return policy;
  }

  private handleCrash(kind: ServiceKind, detail: string): void {
    if (this.disposed) return;
    const decision = this.policyFor(kind).onCrash(Date.now());
    if (decision.action === 'give-up') {
      this.exhausted.add(kind);
      this.options.logger.error('service_error', `${kind} crashed ${decision.attempts} times; automatic restarts stopped`, detail);
      return;
    }
    this.options.logger.warn('service_error', `${kind} crashed; restart ${decision.attempt} in ${decision.delayMs}ms`, detail);
    const timer = setTimeout(() => {
      this.restartTimers.delete(kind);
      if (this.disposed) return;
      void this.options.settings.load()
        .then((settings) => (serviceEnabled(settings, kind) ? this.start(kind, settings, false) : undefined))
        .catch((error) => {
          this.options.logger.error('service_error', `Automatic restart of ${kind} failed`, messageOf(error));
          this.handleCrash(kind, messageOf(error));
        });
    }, decision.delayMs);
    timer.unref();
    this.restartTimers.set(kind, timer);
  }

  private clearRestartState(kind: ServiceKind): void {
    const timer = this.restartTimers.get(kind);
    if (timer) clearTimeout(timer);
    this.restartTimers.delete(kind);
    this.exhausted.delete(kind);
    this.restartPolicies.get(kind)?.reset();
  }

  stop(kind: ServiceKind): Promise<ServiceState[]> {
    return this.lifecycle.run(kind, async () => {
      this.clearRestartState(kind);
      try {
        await this.manager.stop(kind);
      } finally {
        await this.closeGateway(kind);
      }
      await this.persistEnabled(kind, false);
      this.options.onServiceStopped?.(kind);
      return this.status();
    });
  }

  /**
   * Brings a service back. Callers who ask while a restart is already running share it (a daemon that stops
   * answering is noticed by several callers at once, and one restart is all it needs). A restart with new
   * settings is never folded into one that began with the old ones.
   */
  restart(kind: ServiceKind, suppliedSettings?: AppSettings): Promise<ServiceState[]> {
    const work = async (): Promise<ServiceState[]> => {
      const settings = suppliedSettings ?? (await this.options.settings.load());
      this.clearRestartState(kind);
      await this.manager.stop(kind);
      await this.closeGateway(kind);
      return this.startNow(kind, settings, true);
    };
    return suppliedSettings ? this.lifecycle.run(kind, work) : this.lifecycle.share(kind, work);
  }

  async rotateToken(kind: ServiceKind): Promise<ServiceState[]> {
    const settings = await this.options.settings.load();
    await this.options.credentials.set(loopbackCredentialId(kind), newLoopbackToken());
    const current = this.manager.getState(kind).status;
    if (current === 'ready' || current === 'starting') return this.restart(kind, settings);
    return this.status();
  }

  async loopbackAccess(kind: ServiceKind): Promise<ServiceLoopbackAccess> {
    const settings = await this.options.settings.load();
    const token = await this.options.credentials.get(loopbackCredentialId(kind));
    if (!token) throw new Error('No loopback access token is stored for this service.');
    return { kind, endpoint: endpointFor(kind, settings), token };
  }

  async syncFromSettings(settings: AppSettings): Promise<void> {
    for (const kind of ['cognitive1', 'universalProxy'] as const) {
      if (serviceEnabled(settings, kind)) {
        const current = this.manager.getState(kind).status;
        if (current === 'ready' || current === 'starting') continue;
        try {
          await this.start(kind, settings, false);
        } catch {
          // Status is exposed through the returned service state.
        }
      } else if (this.manager.getState(kind).status !== 'not_configured') {
        await this.stop(kind);
      }
    }
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    for (const kind of [...this.restartTimers.keys()]) this.clearRestartState(kind);
    // Before the services go down, not after: this is the last moment a caller can put back what pointed at them.
    this.options.onServiceStopped?.('universalProxy');
    try {
      await Promise.race([
        this.manager.stopAll(),
        new Promise<never>((_resolve, reject) => {
          setTimeout(() => reject(new Error('Managed services did not stop within 12000ms.')), 12_000).unref();
        }),
      ]);
    } finally {
      await Promise.all([...this.gateways.keys()].map((kind) => this.closeGateway(kind)));
      this.cognitive1ApiKey = null;
    }
  }

  getCognitive1Token(): string | null {
    return this.cognitive1ApiKey;
  }

  async engineInstallation(kind: ServiceKind): Promise<EngineInstallation> {
    return this.locate(kind);
  }

  private async statusFor(kind: ServiceKind, settings: AppSettings): Promise<ServiceState> {
    const current = this.manager.getState(kind);
    let state: ServiceState;
    if (current.status !== 'not_configured') {
      state = current;
    } else {
      const enabled = serviceEnabled(settings, kind);
      const installationError = this.installationErrors.get(kind);
      state = installationError
        ? {
            kind,
            status: 'failed',
            detail: installationError,
            endpoint: endpointFor(kind, settings),
            version: versionFor(kind),
            updatedAt: new Date().toISOString(),
          }
        : {
            kind,
            status: enabled ? 'stopped' : 'not_configured',
            detail: enabled ? 'Enabled; waiting for the managed service to start.' : 'Disabled in settings.',
            endpoint: endpointFor(kind, settings),
            version: versionFor(kind),
            updatedAt: new Date().toISOString(),
          };
    }

    const restarts = this.restartPolicies.get(kind)?.restartCount(Date.now()) ?? 0;
    const exhausted = this.exhausted.has(kind);
    return {
      ...state,
      ...(exhausted ? { detail: `${state.detail} Automatic restarts stopped after ${restarts} crashes; restart it manually.` } : {}),
      restarts,
      restartsExhausted: exhausted,
      endpoint: endpointFor(kind, settings),
      authentication: 'loopback-token',
      tokenStored: await this.options.credentials.has(loopbackCredentialId(kind)),
    };
  }

  private async launchSpec(kind: ServiceKind, settings: AppSettings): Promise<ServiceLaunchSpec> {
    if (kind === 'cognitive1') return this.cognitive1Spec(settings);
    return this.proxySpec(settings);
  }

  private async cognitive1Spec(settings: AppSettings): Promise<ServiceLaunchSpec> {
    const installation = await this.locate(cognitive1Manifest.kind);
    const dataPath = settings.cognitive1.dataPath ?? path.join(this.options.paths.root, 'engines', 'cognitive1');
    const projectsPath = path.join(dataPath, '.projects');
    await fs.mkdir(projectsPath, { recursive: true });
    const overwatchApiKey = settings.cognitive1.overwatch.enabled
      ? await this.credential(settings.cognitive1.overwatch.credentialId)
      : '';
    this.cognitive1ApiKey = crypto.randomBytes(32).toString('base64url');
    const endpoint = `http://127.0.0.1:${await findAvailableLoopbackPort()}`;
    return {
      kind: 'cognitive1',
      label: installation.label,
      version: installation.version,
      commit: installation.commit,
      endpoint,
      healthPath: '/health',
      executable: this.executablePath,
      args: [installation.entryPoint],
      cwd: installation.root,
      env: {
        ...this.options.environment,
        ...process.env,
        ELECTRON_RUN_AS_NODE: '1',
        COGNITIVE1_WIKI_PATH: dataPath,
        COGNITIVE1_HTTP_PORT: String(new URL(endpoint).port),
        COGNITIVE1_HTTP_HOST: '127.0.0.1',
        COGNITIVE1_API_KEY: this.cognitive1ApiKey,
        COGNITIVE1_PROJECTS_DIR: projectsPath,
        ...cognitive1OverwatchEnvironment(settings, overwatchApiKey),
        COGNITIVE1_AUTO_UPDATE: 'false',
        COGNITIVE1_AUTO_UPDATE_RESTART: 'false',
        COGNITIVE1_GIT_AUTO_LEARN: 'false',
        COGNITIVE1_LOG_LEVEL: 'info',
      },
      onLog: (stream, line) => this.logServiceLine('cognitive1', stream, line),
    };
  }

  private async proxySpec(settings: AppSettings): Promise<ServiceLaunchSpec> {
    const installation = await this.locate(universalProxyManifest.kind);
    const proxy = settings.proxy;
    const apiKey = await this.credential(proxy.credentialId);
    const port = await findAvailableLoopbackPort();
    const endpoint = `http://127.0.0.1:${port}`;
    const historyPath = path.join(this.options.paths.root, 'engines', 'proxy', 'history.jsonl');
    await fs.mkdir(path.dirname(historyPath), { recursive: true });

    const providers = Object.fromEntries(await Promise.all(
      Object.entries(proxy.providers).map(async ([name, provider]) => [
        name,
        {
          baseUrl: provider.baseUrl,
          apiKey: provider.credentialId ? await this.credential(provider.credentialId) : undefined,
          format: provider.format,
          defaultModel: provider.defaultModel,
          modelMap: provider.modelMap,
        },
      ]),
    ));
    const fallbackProviders = await Promise.all(
      proxy.fallbackProviders.map(async (provider) => ({
        baseUrl: provider.baseUrl,
        apiKey: provider.credentialId ? await this.credential(provider.credentialId) : undefined,
        defaultModel: provider.defaultModel,
        modelMap: provider.modelMap,
      })),
    );
    const [kimiConfig, qwenConfig, codexConfig] = await Promise.all([
      this.agentBackendConfig(proxy.kimiConfig),
      this.agentBackendConfig(proxy.qwenConfig),
      this.agentBackendConfig(proxy.codexConfig),
    ]);

    const config = {
      port,
      targetBaseUrl: proxy.targetBaseUrl,
      apiKey,
      apiKeys: apiKey ? { [proxy.targetBaseUrl]: apiKey } : {},
      defaultModel: proxy.defaultModel,
      modelMap: proxy.modelMap,
      customHeaders: proxy.customHeaders,
      fallbackProviders,
      providers,
      modelRoutes: proxy.modelRoutes,
      modelRouting: proxy.modelRouting,
      agentRoutes: proxy.agentRoutes,
      dualApiEnabled: proxy.dualApiEnabled,
      kimiConfig,
      qwenConfig,
      codexConfig,
      rateLimit: proxy.rateLimit,
      concurrency: { maxConcurrentRequests: proxy.maxConcurrentRequests },
      logging: {
        ...proxy.logging,
        directory: proxy.logging.directory || path.join(this.options.paths.root, 'engines', 'proxy', 'logs'),
      },
      tls: proxy.tls,
      upstreamTimeoutMs: proxy.upstreamTimeoutMs,
      stallTimeoutMs: proxy.stallTimeoutMs,
    };
    const runtime = {
      errorThreshold: proxy.errorNotifyThreshold,
      retryConfig: proxy.retryConfig,
      historyConfig: {
        maxEntries: proxy.historyConfig.maxEntries,
        includePromptSnippet: proxy.historyConfig.includePromptSnippet,
        promptSnippetChars: proxy.historyConfig.promptSnippetChars,
        maxReplayEntries: proxy.historyConfig.maxReplayEntries,
        filePath: historyPath,
        persistedMaxEntries: 10_000,
      },
      budgetConfig: proxy.costBudget,
      rateLimitMaxRPS: proxy.rateLimit.maxRequestsPerSecond,
      maxConcurrent: proxy.maxConcurrentRequests,
      logging: {
        ...proxy.logging,
        directory: proxy.logging.directory || path.join(this.options.paths.root, 'engines', 'proxy', 'logs'),
      },
      upstreamTimeout: proxy.upstreamTimeoutMs,
      tls: proxy.tls,
    };

    return {
      kind: 'universalProxy',
      label: installation.label,
      version: installation.version,
      commit: installation.commit,
      endpoint,
      healthPath: '/health',
      executable: this.executablePath,
      args: [this.options.proxyLauncherPath],
      cwd: installation.root,
      env: {
        ...this.options.environment,
        ...process.env,
        ELECTRON_RUN_AS_NODE: '1',
        KAI_UAP_ENGINE_ROOT: installation.root,
      },
      stdin: `${JSON.stringify({ config, runtime })}\n`,
      onLog: (stream, line) => this.logServiceLine('universalProxy', stream, line),
    };
  }

  private async credential(id: string): Promise<string> {
    if (!this.options.credentials.isAvailable()) return '';
    return (await this.options.credentials.get(id)) ?? '';
  }

  private async agentBackendConfig(config: AppSettings['proxy']['kimiConfig']) {
    return {
      enabled: config.enabled,
      baseUrl: config.baseUrl,
      apiKey: config.credentialId ? await this.credential(config.credentialId) : '',
      defaultModel: config.defaultModel,
      configModel: config.configModel,
    };
  }

  private async locate(kind: ServiceKind): Promise<EngineInstallation> {
    return this.locator.locate(kind === 'cognitive1' ? cognitive1Manifest : universalProxyManifest);
  }

  private async ensureLoopbackToken(kind: ServiceKind): Promise<string> {
    const id = loopbackCredentialId(kind);
    const existing = await this.options.credentials.get(id);
    if (existing) return existing;
    const token = newLoopbackToken();
    await this.options.credentials.set(id, token);
    return token;
  }

  private async closeGateway(kind: ServiceKind): Promise<void> {
    const gateway = this.gateways.get(kind);
    this.gateways.delete(kind);
    await gateway?.stop();
  }

  private async persistEnabled(kind: ServiceKind, enabled: boolean): Promise<void> {
    await this.options.settings.update((settings) => kind === 'cognitive1'
      ? { ...settings, cognitive1: { ...settings.cognitive1, enabled } }
      : { ...settings, proxy: { ...settings.proxy, enabled } });
  }

  private logServiceLine(kind: ServiceKind, stream: 'stdout' | 'stderr', line: string): void {
    const message = `[${kind}] ${line}`;
    if (stream === 'stderr') this.options.logger.warn('service_error', message);
    else this.options.logger.info('service_error', message);
  }
}

/**
 * Whether a brain path sits inside a git working tree, and if so, where that tree's root is.
 *
 * It matters because of what the engine does with its brain folder: it pulls with rebase and autostash on a timer, and
 * commits and pushes what it has written. Pointed at a folder inside somebody's repository, it does all of that to
 * *their* repository — their branch, their origin. The default path is KAI's own engines folder, so this only ever
 * fires on a path someone chose by hand, and the answer is worth refusing over.
 *
 * Walks up rather than shelling out to `git`: one stat per parent, it works with no git installed, and a `.git` file
 * (a worktree or submodule pointer) counts as much as a directory.
 */
export async function brainPathInsideRepository(target: string): Promise<string | null> {
  let current = path.resolve(target);
  for (;;) {
    if (await fs.stat(path.join(current, '.git')).then(() => true, () => false)) return current;
    const parent = path.dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

export function mergeSettingsUpdate(settings: AppSettings, update: SettingsUpdate): AppSettings {
  return {
    ...settings,
    ...update,
    cloudSupervision: { ...settings.cloudSupervision, ...update.cloudSupervision },
    directApi: { ...settings.directApi, ...update.directApi },
    webSearch: { ...settings.webSearch, ...update.webSearch },
    learningTutor: { ...settings.learningTutor, ...update.learningTutor },
    experienceCapture: { ...settings.experienceCapture, ...update.experienceCapture },
    promptGuide: { ...settings.promptGuide, ...update.promptGuide },
    editor: { ...settings.editor, ...update.editor },
    mcpServers: update.mcpServers ?? settings.mcpServers,
    cognitive1: { ...settings.cognitive1, ...update.cognitive1 },
    proxy: { ...settings.proxy, ...update.proxy },
    remote: { ...settings.remote, ...update.remote },
    usageBudget: { ...settings.usageBudget, ...update.usageBudget },
    notifications: { ...settings.notifications, ...update.notifications },
    updates: { ...settings.updates, ...update.updates },
    // A model map replaces the old one, so clearing a field removes that agent's override.
    agentModels: update.agentModels ?? settings.agentModels,
    autoUpdateAgents: update.autoUpdateAgents ?? settings.autoUpdateAgents,
    // The fetched options are written by the refresh, never typed by hand, so a whole-map replace is right.
    agentModelOptions: update.agentModelOptions ?? settings.agentModelOptions,
    addedAgentModels: update.addedAgentModels ?? settings.addedAgentModels,
    autoModel: update.autoModel ?? settings.autoModel,
    agentTeam: update.agentTeam ?? settings.agentTeam,
  };
}

function serviceEnabled(settings: AppSettings, kind: ServiceKind): boolean {
  return kind === 'cognitive1' ? settings.cognitive1.enabled : settings.proxy.enabled;
}

function endpointFor(kind: ServiceKind, settings: AppSettings): string {
  return kind === 'cognitive1' ? settings.cognitive1.endpoint : `http://127.0.0.1:${settings.proxy.port}`;
}

function versionFor(kind: ServiceKind): string {
  return kind === 'cognitive1' ? cognitive1Manifest.expectedVersion : universalProxyManifest.expectedVersion;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function loopbackCredentialId(kind: ServiceKind): string {
  return `service.${kind}.loopback`;
}

function newLoopbackToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

export function cognitive1OverwatchEnvironment(
  settings: AppSettings,
  apiKey: string,
): Record<string, string> {
  const overwatch = settings.cognitive1.overwatch;
  const environment: Record<string, string> = {
    COGNITIVE1_OVERWATCH_ENABLED: String(overwatch.enabled),
    COGNITIVE1_OVERWATCH_PROVIDER: overwatch.provider,
    COGNITIVE1_OVERWATCH_BASE_URL: overwatch.baseUrl,
    COGNITIVE1_OVERWATCH_MODEL: overwatch.model,
    COGNITIVE1_OVERWATCH_AUTO_REJECT_THRESHOLD: String(overwatch.autoRejectThreshold),
  };
  if (apiKey) environment.COGNITIVE1_OVERWATCH_API_KEY = apiKey;
  return environment;
}
