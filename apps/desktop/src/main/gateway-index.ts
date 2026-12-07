/**
 * Keeps a copy of the open workspace's source on the person's own gateway, so project_search can find code by meaning.
 * It runs in the background and is never waited on by a step. The first sync uploads every source file; after that only
 * a file whose size or time changed is read, and only one whose content changed is sent. A file that is gone is sent in
 * "delete". What was sent is remembered on disk, so reopening a workspace does not send it all again.
 */
import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { git, isGitRepo } from './checkpoints';
import { gatewayRoot } from './gateway-tools';

const MAX_FILE_BYTES = 1_000_000;
const MAX_FILES = 20_000;
/** The gateway takes 200 files per call and counts 30 calls a minute for a key, tool calls included. */
const FILES_PER_CALL = 200;
const BYTES_PER_CALL = 6_000_000;
/** One upload call every 3 seconds is 20 a minute, which leaves room under the limit for the model's own tool calls. */
const CALL_SPACING_MS = 3_000;
/** A change asks for a sync; asks closer together than this become one. */
const MIN_SYNC_GAP_MS = 20_000;
/** The first pass waits, so the job's own first request has the gateway to itself. */
const START_DELAY_MS = 5_000;

const SKIPPED_FOLDERS = new Set([
  '.git', 'node_modules', 'out', 'dist', 'build', 'release', '.next', '.nuxt', '.svelte-kit', '.turbo', '.cache', '.parcel-cache',
  '__pycache__', '.venv', 'venv', 'target', 'coverage', '.gradle', '.idea', '.kai', 'obj', '.pytest_cache', '.mypy_cache',
]);
const BINARY_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.bmp', '.svg', '.pdf', '.zip', '.gz', '.tgz', '.7z', '.rar', '.exe', '.dll',
  '.so', '.dylib', '.woff', '.woff2', '.ttf', '.otf', '.eot', '.mp3', '.mp4', '.mov', '.wav', '.avi', '.class', '.jar', '.vsix',
  '.node', '.bin', '.wasm', '.pyc', '.db', '.sqlite', '.sqlite3', '.map', '.min.js', '.psd', '.ai', '.sketch', '.fig', '.pen',
]);
/** Generated or private: never sent. Keys and credentials must not leave the machine, even to the person's own gateway. */
const SKIPPED_NAMES = /^(\.env(\..*)?|.*\.(pem|key|p12|pfx|keystore|jks|crt|cer)|id_(rsa|dsa|ecdsa|ed25519)(\.pub)?|\.npmrc|\.pypirc|\.netrc|credentials(\.json)?|package-lock\.json|yarn\.lock|pnpm-lock\.yaml|npm-shrinkwrap\.json|composer\.lock|Cargo\.lock|poetry\.lock)$/i;

let manifestDir: string | undefined;
/** Without a folder to keep it in, what was sent is remembered until KAI closes. */
const remembered = new Map<string, Manifest>();
let note: ((text: string) => void) | undefined;

/** Where what was sent is remembered, and where to write what the background upload did. */
export function configureGatewayIndex(options: { dir?: string; observe?: (text: string) => void }): void {
  if (options.dir) manifestDir = options.dir;
  if (options.observe) note = options.observe;
}

interface Entry { size: number; mtimeMs: number; hash: string }
interface Manifest { gateway: string; files: Record<string, Entry> }

/** The source files to keep on the gateway, as project-relative paths with forward slashes. */
export async function listIndexableFiles(root: string): Promise<string[]> {
  let listed: string[] = [];
  if (await isGitRepo(root)) {
    try {
      // Tracked and untracked files that the repository does not ignore: its own rules decide what is build output.
      listed = (await git(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard'])).split('\0').filter(Boolean);
    } catch { listed = []; }
  }
  if (listed.length === 0) listed = await walk(root, '');
  const kept: string[] = [];
  for (const relative of new Set(listed)) {
    const parts = relative.split('/');
    if (parts.slice(0, -1).some((part) => SKIPPED_FOLDERS.has(part))) continue;
    const name = parts[parts.length - 1]!;
    if (SKIPPED_NAMES.test(name) || BINARY_EXTENSIONS.has(path.extname(name).toLowerCase()) || name.endsWith('.min.js')) continue;
    kept.push(relative);
    if (kept.length >= MAX_FILES) break;
  }
  return kept.sort();
}

async function walk(root: string, relative: string): Promise<string[]> {
  const found: string[] = [];
  let entries;
  try { entries = await fs.readdir(path.join(root, relative), { withFileTypes: true }); } catch { return found; }
  for (const entry of entries) {
    if (found.length >= MAX_FILES) break;
    const child = relative ? `${relative}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      if (!SKIPPED_FOLDERS.has(entry.name)) found.push(...await walk(root, child));
    } else if (entry.isFile()) found.push(child);
  }
  return found;
}

async function readManifest(project: string, gateway: string): Promise<Manifest> {
  if (!manifestDir) {
    const held = remembered.get(project);
    return held && held.gateway === gateway ? held : { gateway, files: {} };
  }
  try {
    const saved = JSON.parse(await fs.readFile(path.join(manifestDir, `${project}.json`), 'utf8')) as Manifest;
    // Another gateway has none of these files, whatever was sent to the last one.
    if (saved && saved.gateway === gateway && saved.files && typeof saved.files === 'object') return saved;
  } catch { /* none yet */ }
  return { gateway, files: {} };
}

async function writeManifest(project: string, manifest: Manifest): Promise<void> {
  if (!manifestDir) { remembered.set(project, manifest); return; }
  try {
    await fs.mkdir(manifestDir, { recursive: true });
    await fs.writeFile(path.join(manifestDir, `${project}.json`), JSON.stringify(manifest));
  } catch { /* a manifest that cannot be saved only means the next sync checks the files again */ }
}

function looksBinary(buffer: Buffer): boolean {
  return buffer.subarray(0, 8_000).includes(0);
}

export interface SyncOptions {
  root: string;
  /** The project's name on the gateway: the one every chat request already carries as gateway_project. */
  project: string;
  baseUrl: string;
  apiKey: string;
  fetchImpl?: typeof fetch;
  /** For tests: no pause between calls. */
  spacingMs?: number;
}

export interface SyncResult { uploaded: number; deleted: number; calls: number; stoppedBy?: string }

const sleep = (ms: number): Promise<void> => (ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve());

/** One pass: find what changed since the last one and send it. Never throws; says in the result why it stopped early. */
export async function syncProjectOnce(options: SyncOptions): Promise<SyncResult> {
  const result: SyncResult = { uploaded: 0, deleted: 0, calls: 0 };
  const project = options.project;
  const root = gatewayRoot(options.baseUrl);
  const manifest = await readManifest(project, root);
  const files = await listIndexableFiles(options.root);
  const present = new Set(files);
  const changed: Array<{ path: string; content: string; entry: Entry }> = [];
  for (const relative of files) {
    try {
      const absolute = path.join(options.root, ...relative.split('/'));
      const stat = await fs.stat(absolute);
      if (!stat.isFile() || stat.size > MAX_FILE_BYTES) continue;
      const known = manifest.files[relative];
      if (known && known.size === stat.size && known.mtimeMs === stat.mtimeMs) continue;
      const buffer = await fs.readFile(absolute);
      if (looksBinary(buffer)) continue;
      const hash = createHash('sha1').update(buffer).digest('hex');
      const entry = { size: stat.size, mtimeMs: stat.mtimeMs, hash };
      if (known && known.hash === hash) { manifest.files[relative] = entry; continue; }
      changed.push({ path: relative, content: buffer.toString('utf8'), entry });
    } catch { /* a file that went away between the listing and the read is handled on the next pass */ }
  }
  const gone = Object.keys(manifest.files).filter((relative) => !present.has(relative));
  if (changed.length === 0 && gone.length === 0) { await writeManifest(project, manifest); return result; }

  const send = async (body: { files: Array<{ path: string; content: string }>; delete: string[] }): Promise<boolean> => {
    if (result.calls > 0) await sleep(options.spacingMs ?? CALL_SPACING_MS);
    result.calls += 1;
    try {
      const response = await (options.fetchImpl ?? fetch)(`${root}/projects/${encodeURIComponent(project)}/files`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${options.apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (response.ok) return true;
      result.stoppedBy = response.status === 429 ? 'the gateway\'s call limit' : `HTTP ${response.status}`;
    } catch (error) {
      result.stoppedBy = error instanceof Error ? error.message : String(error);
    }
    return false;
  };

  let batch: typeof changed = [];
  let bytes = 0;
  const flush = async (): Promise<boolean> => {
    if (batch.length === 0) return true;
    if (!await send({ files: batch.map(({ path: filePath, content }) => ({ path: filePath, content })), delete: [] })) return false;
    for (const sent of batch) manifest.files[sent.path] = sent.entry;
    result.uploaded += batch.length;
    batch = [];
    bytes = 0;
    await writeManifest(project, manifest);
    return true;
  };
  for (const file of changed) {
    if (batch.length >= FILES_PER_CALL || bytes + file.content.length > BYTES_PER_CALL) { if (!await flush()) return finish(); }
    batch.push(file);
    bytes += file.content.length;
  }
  if (!await flush()) return finish();
  for (let start = 0; start < gone.length; start += FILES_PER_CALL) {
    const part = gone.slice(start, start + FILES_PER_CALL);
    if (!await send({ files: [], delete: part })) return finish();
    for (const removed of part) delete manifest.files[removed];
    result.deleted += part.length;
    await writeManifest(project, manifest);
  }
  return finish();

  function finish(): SyncResult {
    note?.(`Gateway project index "${project}": sent ${result.uploaded} files, removed ${result.deleted}, in ${result.calls} calls${result.stoppedBy ? `; stopped by ${result.stoppedBy}, the rest goes next time` : ''}.`);
    return result;
  }
}

interface Pending { running: boolean; again: boolean; last: number; timer?: ReturnType<typeof setTimeout> }
const pending = new Map<string, Pending>();

/**
 * Asks for the workspace to be brought up to date on the gateway, without waiting. Asks close together become one
 * pass, and a pass already running is followed by one more rather than a second at the same time.
 */
export function requestGatewaySync(options: SyncOptions): void {
  const key = options.project;
  const state = pending.get(key) ?? { running: false, again: false, last: 0 };
  pending.set(key, state);
  if (state.running) { state.again = true; return; }
  if (state.timer) return;
  const wait = state.last === 0 ? START_DELAY_MS : Math.max(0, state.last + MIN_SYNC_GAP_MS - Date.now());
  state.timer = setTimeout(() => {
    state.timer = undefined;
    state.running = true;
    state.last = Date.now();
    syncProjectOnce(options)
      .catch((error) => note?.(`Gateway project index "${key}" failed: ${error instanceof Error ? error.message : String(error)}`))
      .finally(() => {
        state.running = false;
        state.last = Date.now();
        if (state.again) { state.again = false; requestGatewaySync(options); }
      });
  }, wait);
  state.timer.unref?.();
}
