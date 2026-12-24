/**
 * The extra fields KAI sends to the person's own gateway, and to no other provider: which project a request belongs to,
 * and how hard the model should think. The transport adds them, so every caller gets them without passing them down.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { AppSettings } from '@kai/contracts';

/** On a reply from the person's own gateway: the `gateway_request_id` KAI sent for it. */
export const GATEWAY_REQUEST_ID_HEADER = 'x-kai-request-id';

type GatewayRequestSettings = Pick<AppSettings, 'gatewayEffort' | 'gatewayProjectNames'>;
type FolderSource = () => Promise<string | undefined>;

const projectScope = new AsyncLocalStorage<FolderSource>();
let loadSettings: (() => Promise<GatewayRequestSettings>) | undefined;

/** Called once at startup. Until then nothing is added to any request. */
export function configureGatewayRequests(load: (() => Promise<GatewayRequestSettings>) | undefined): void {
  loadSettings = load;
}

/**
 * Runs work whose model requests belong to the project in this folder. The innermost call wins. A function is asked
 * only when a gateway request is actually sent, and only once.
 */
export function inGatewayProject<T>(folder: string | FolderSource, work: () => T): T {
  let found: Promise<string | undefined> | undefined;
  const source: FolderSource = typeof folder === 'string'
    ? async () => folder
    : () => (found ??= folder().catch(() => undefined));
  return projectScope.run(source, work);
}

/** The person's own name for this project if they set one, otherwise the repository folder's name. */
export async function gatewayProjectName(folder: string, names: Readonly<Record<string, string>> = {}): Promise<string> {
  const root = await repositoryRoot(folder);
  const overrides = new Map(Object.entries(names).map(([key, name]) => [folderKey(key), name.trim()]));
  return overrides.get(folderKey(folder)) || overrides.get(folderKey(root)) || path.basename(root);
}

/** Adds the gateway's fields to a chat request body. The caller has already established that it goes to the gateway. */
export async function withGatewayFields<T extends RequestInit>(url: string, init: T): Promise<T> {
  if (!loadSettings || !isChatCompletions(url) || typeof init.body !== 'string') return init;
  try {
    const body = JSON.parse(init.body) as Record<string, unknown>;
    const settings = await loadSettings();
    const folder = await projectScope.getStore()?.();
    if (folder) body.gateway_project = await gatewayProjectName(folder, settings.gatewayProjectNames);
    const effort = settings.gatewayEffort;
    // The person's choice wins. Left at default, the runtime's effort for the model's level stays (request-effort.ts).
    if (effort && effort !== 'default') body.gateway_effort = effort;
    // The gateway lets this override its own effort setting, so it is never sent there.
    delete body.reasoning_effort;
    return { ...init, body: JSON.stringify(body) };
  } catch {
    // An optional field is never a reason to lose the request.
    return init;
  }
}

export function isChatCompletions(url: string): boolean {
  return /\/chat\/completions\/?$/i.test(url);
}

/**
 * The folder that names this project: the repository holding the folder, and for a worktree (a Crew or Build copy) the
 * repository it was copied from, so a copy is never mistaken for a new project.
 */
async function repositoryRoot(folder: string): Promise<string> {
  const start = path.resolve(folder);
  for (let current = start; ; current = path.dirname(current)) {
    const marker = path.join(current, '.git');
    const found = await fs.stat(marker).catch(() => null);
    if (found?.isDirectory()) return current;
    if (found?.isFile()) {
      const pointer = (await fs.readFile(marker, 'utf8').catch(() => '')).match(/^gitdir:\s*(.+?)\s*$/m)?.[1];
      const main = pointer ? path.resolve(current, pointer).match(/^(.*?)[\\/]\.git[\\/]worktrees[\\/]/)?.[1] : undefined;
      return main ?? current;
    }
    if (path.dirname(current) === current) return start;
  }
}

function folderKey(folder: string): string {
  const resolved = path.resolve(folder).replace(/\\/g, '/').replace(/\/+$/, '');
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}
