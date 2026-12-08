import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';

/**
 * The dev servers that belong to a project: programs listening on a port whose command line or working folder is
 * inside the project's folder.
 *
 * On 2026-12-08 a run found yesterday's Next.js dev server on port 3000, was told by its brief never to stop a process
 * it had not started, and started a second one on 3001. Two dev servers in one folder share its build cache (.next):
 * the second wiped it, and neither could serve a page again. KAI now knows which servers are the project's own, lets a
 * run stop one of those (and nothing else), and refuses to start a second server in a folder that already has one.
 */

export interface ProjectServer {
  pid: number;
  /** Ports it listens on, lowest first. */
  ports: number[];
  name: string;
  command: string;
  /** Its working folder, when Windows would say. */
  cwd: string | null;
  startedAt: string | null;
  /** The folder of the project it serves: where its command line or working folder sits, the deepest one known. */
  folder: string;
}

/** A listening process as the system reports it, before it is matched to a project. */
export interface Listener {
  pid: number;
  ports: number[];
  name: string;
  command: string;
  cwd: string | null;
  startedAt: string | null;
}

/** Commands that start a server which keeps running: the package scripts and the tools they usually call. */
export function isDevServerCommand(command: string): boolean {
  const text = command.trim();
  return /(?:^|[\s;&|(])(?:npm|pnpm|yarn|bun)\s+(?:(?:--prefix|-C|--dir|--cwd)\s+\S+\s+)?(?:run\s+)?(?:dev|start|serve|preview)(?:\s|$|;|&)/i.test(text)
    || /(?:^|[\s;&|(])(?:npx\s+)?(?:vite|next\s+(?:dev|start)|nuxt\s+dev|astro\s+dev|webpack(?:-dev-server|\s+serve)|ng\s+serve|react-scripts\s+start)(?:\s|$|;|&)/i.test(text)
    || /\bmanage\.py\s+runserver\b|(?:^|[\s;&|(])(?:uvicorn|gunicorn|hypercorn|daphne)\s|\bflask\s+run\b|\brails\s+s(?:erver)?\b|\bphp\s+-S\b/i.test(text);
}

/**
 * The folder a command starts its server in: the given folder, moved by a leading `cd <dir> &&` (or `;`) or by a
 * package manager's own folder flag (`npm --prefix app run dev`).
 */
export function startFolder(command: string, cwd: string): string {
  let folder = cwd;
  const cd = /^\s*(?:cd|pushd|Set-Location)\s+(?:\/d\s+|-LiteralPath\s+|-Path\s+)?(["']?)([^"'&;|\r\n]+?)\1\s*(?:&&|;|\|\|)/i.exec(command);
  if (cd?.[2]) folder = path.resolve(folder, cd[2].trim());
  const prefix = /(?:^|[\s;&|(])(?:npm|pnpm|yarn|bun)\s+(?:--prefix|-C|--dir|--cwd)\s+(["']?)([^"'\s]+)\1/i.exec(command);
  if (prefix?.[2]) folder = path.resolve(folder, prefix[2]);
  return folder;
}

const caseless = process.platform === 'win32' || process.platform === 'darwin';

function normal(value: string): string {
  const slashed = process.platform === 'win32' ? value.replace(/\//g, '\\') : value;
  const trimmed = slashed.replace(/[\\/]+$/, '');
  return caseless ? trimmed.toLowerCase() : trimmed;
}

/** Whether `inner` is `outer` or lies inside it. */
export function isInside(inner: string, outer: string): boolean {
  const a = normal(path.resolve(inner));
  const b = normal(path.resolve(outer));
  return a === b || a.startsWith(b + path.sep);
}

/**
 * The deepest folder inside `root` that a listener's command line or working folder names, or null when it names none.
 * A command line carries paths such as `C:\proj\app\node_modules\next\dist\server\lib\start-server.js`: the part
 * before `node_modules` is the folder being served.
 */
export function listenerFolder(listener: Listener, root: string): string | null {
  const base = normal(path.resolve(root));
  const found: string[] = [];
  const consider = (candidate: string): void => {
    const cut = candidate.split(/[\\/]node_modules[\\/]/i)[0]!;
    const resolved = normal(path.resolve(cut));
    if (resolved === base || resolved.startsWith(base + path.sep)) found.push(resolved);
  };
  if (listener.cwd) consider(listener.cwd);
  const line = normal(listener.command);
  let at = line.indexOf(base);
  while (at >= 0) {
    const after = line.slice(at);
    const end = after.search(/["'\s]|$/);
    let candidate = after.slice(0, end < 0 ? undefined : end);
    // A path to a file is served from its folder.
    if (/\.[a-z0-9]{1,5}$/i.test(path.basename(candidate))) candidate = path.dirname(candidate);
    consider(candidate);
    at = line.indexOf(base, at + base.length);
  }
  if (found.length === 0) return null;
  return found.sort((a, b) => b.length - a.length)[0]!;
}

/** The project's servers among the listeners, newest last. */
export function serversOf(listeners: readonly Listener[], root: string): ProjectServer[] {
  const servers: ProjectServer[] = [];
  for (const listener of listeners) {
    const folder = listenerFolder(listener, root);
    if (folder) servers.push({ ...listener, folder });
  }
  return servers.sort((a, b) => String(a.startedAt ?? '').localeCompare(String(b.startedAt ?? '')));
}

/** The servers already serving `folder`: running from it or from somewhere inside it. */
export function serversServing(servers: readonly ProjectServer[], folder: string): ProjectServer[] {
  return servers.filter((server) => isInside(server.folder, folder));
}

function describe(server: ProjectServer, root: string): string {
  const where = path.relative(root, server.folder) || '.';
  const ports = server.ports.length ? `port ${server.ports.join(', ')}` : 'no port yet';
  const since = server.startedAt ? `, running since ${server.startedAt.replace('T', ' ').slice(0, 16)}` : '';
  return `PID ${server.pid} (${server.name}) on ${ports}, serving ${where}${since}`;
}

/** What a run is told when it tries to start a second dev server in a folder that already has one. */
export function secondServerRefusal(existing: readonly ProjectServer[], root: string): string {
  const list = existing.map((server) => describe(server, root)).join('; ');
  const first = existing[0]!;
  return `Not started: a dev server for this folder is already running (${list}). Two dev servers in one folder share its build cache `
    + `and break each other, so KAI starts only one. Use the running one${first.ports.length ? ` at http://localhost:${first.ports[0]}` : ''}. `
    + `If it is broken, stop it with stop_project_server (pid ${first.pid}), clear the build cache if it is stale (for Next.js, delete .next in that folder), then start one fresh server.`;
}

/** The scoped rule that replaces a blanket "never stop a process you did not start" in briefs and notes. */
export const SCOPED_SERVER_RULE = 'you may stop or restart this project\'s own dev server (a process running from inside the project folder) with stop_project_server, and never start a second dev server in a folder that already has one; do not stop any other program';

/**
 * A blanket ban on stopping processes, as an Architect wrote it into every brief for a project. It left a broken dev
 * server that nobody was allowed to stop, so it is rewritten to the scoped rule wherever KAI reads it.
 */
const BLANKET_BAN = /\b(?:(?:do not|don't|dont|never|must not|no)\s+)?(?:kill|stop|restart|terminat|end)\w*(?:\s*,\s*(?:kill|stop|restart|terminat|end)\w*)*(?:\s+or\s+(?:kill|stop|restart|terminat|end)\w*)?[^.;\n"]{0,120}?\b(?:process(?:es)?|servers?|pid)\b[^.;\n"]{0,160}?\b(?:did\s*n[o']?t\s+start|not\s+started\s+by|(?:the\s+)?person(?:'s)?\s+(?:started|own))[^.;\n"]*/gi;

export function scopedServerRule(text: string): string {
  return text.replace(BLANKET_BAN, SCOPED_SERVER_RULE);
}

/** Every string in a value, rewritten with `scopedServerRule`; other values as they are. */
export function scopeServerRules<T>(value: T): T {
  if (typeof value === 'string') return scopedServerRule(value) as T;
  if (Array.isArray(value)) return value.map((item) => scopeServerRules(item)) as T;
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, item]) => [key, scopeServerRules(item)])) as T;
  }
  return value;
}

// ---------------------------------------------------------------------------------------------------------------------
// Reading the system

/** Reads a process's working folder on Windows; see process-cleanup.ts for why WMI cannot. */
const WORKING_FOLDER_READER = `
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class KaiServerCwd {
  [StructLayout(LayoutKind.Sequential)] struct Basic { public IntPtr A; public IntPtr Peb; public IntPtr B; public IntPtr C; public IntPtr Id; public IntPtr D; }
  [DllImport("ntdll.dll")] static extern int NtQueryInformationProcess(IntPtr h, int c, ref Basic b, int n, out int r);
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(int a, bool i, int p);
  [DllImport("kernel32.dll")] static extern bool ReadProcessMemory(IntPtr h, IntPtr a, byte[] b, int n, out IntPtr r);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  public static string Get(int pid) {
    IntPtr h = OpenProcess(0x0410, false, pid);
    if (h == IntPtr.Zero) return null;
    try {
      Basic b = new Basic(); int r;
      if (NtQueryInformationProcess(h, 0, ref b, Marshal.SizeOf(b), out r) != 0) return null;
      IntPtr n; byte[] p = new byte[8];
      if (!ReadProcessMemory(h, IntPtr.Add(b.Peb, 0x20), p, 8, out n)) return null;
      byte[] u = new byte[16];
      if (!ReadProcessMemory(h, IntPtr.Add((IntPtr)BitConverter.ToInt64(p, 0), 0x38), u, 16, out n)) return null;
      int len = BitConverter.ToUInt16(u, 0);
      if (len <= 0) return null;
      byte[] s = new byte[len];
      if (!ReadProcessMemory(h, (IntPtr)BitConverter.ToInt64(u, 8), s, len, out n)) return null;
      return Encoding.Unicode.GetString(s);
    } catch { return null; } finally { CloseHandle(h); }
  }
}
`;

/** Lists every listening process with its command line and working folder, as JSON. Never KAI itself or its parents. */
const LISTENER_SCRIPT = [
  'Add-Type -TypeDefinition @"',
  WORKING_FOLDER_READER.trim(),
  '"@',
  '$all = @(Get-CimInstance Win32_Process)',
  '$keep = New-Object System.Collections.Generic.HashSet[int]',
  '$cursor = $PID',
  'while ($cursor -and $keep.Add([int]$cursor)) { $parent = $all | Where-Object { $_.ProcessId -eq $cursor } | Select-Object -First 1; $cursor = if ($parent) { $parent.ParentProcessId } else { 0 } }',
  '$byPid = @{}',
  'foreach ($c in @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue)) { $id = [int]$c.OwningProcess; if ($id -le 4 -or $keep.Contains($id)) { continue }; if (-not $byPid.ContainsKey($id)) { $byPid[$id] = New-Object System.Collections.Generic.SortedSet[int] }; [void]$byPid[$id].Add([int]$c.LocalPort) }',
  '$out = @()',
  'foreach ($id in $byPid.Keys) {',
  '  $p = $all | Where-Object { $_.ProcessId -eq $id } | Select-Object -First 1',
  '  if (-not $p) { continue }',
  '  if ($p.Name -match "^(KAI|electron)\\.exe$") { continue }',
  '  $out += [pscustomobject]@{ pid = $id; ports = @($byPid[$id]); name = $p.Name; command = [string]$p.CommandLine; cwd = [KaiServerCwd]::Get($id); startedAt = if ($p.CreationDate) { $p.CreationDate.ToString("s") } else { $null } }',
  '}',
  'ConvertTo-Json -InputObject @($out) -Depth 4 -Compress',
].join('\n');

function powershell(script: string, timeout = 30_000): Promise<string> {
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  return new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], { timeout, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (error, stdout) => {
      if (error) reject(error);
      else resolve(String(stdout));
    });
  });
}

/** Every listening process on this machine. Windows only for now: elsewhere the list is empty and nothing is refused. */
export async function listListeners(): Promise<Listener[]> {
  if (process.platform !== 'win32') return [];
  const raw = (await powershell(LISTENER_SCRIPT).catch(() => '')).trim();
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    const rows = Array.isArray(parsed) ? parsed : [parsed];
    return rows.flatMap((row) => {
      if (!row || typeof row !== 'object') return [];
      const value = row as Record<string, unknown>;
      const pid = Number(value.pid);
      if (!Number.isInteger(pid)) return [];
      const ports = (Array.isArray(value.ports) ? value.ports : [value.ports]).map(Number).filter((port) => Number.isInteger(port)).sort((a, b) => a - b);
      return [{
        pid, ports,
        name: String(value.name ?? ''),
        command: String(value.command ?? ''),
        cwd: typeof value.cwd === 'string' && value.cwd ? value.cwd.replace(/[\\/]+$/, '') : null,
        startedAt: typeof value.startedAt === 'string' ? value.startedAt : null,
      }];
    });
  } catch {
    return [];
  }
}

/** The dev servers running from inside the project folder. */
export async function listProjectServers(root: string, listeners?: readonly Listener[]): Promise<ProjectServer[]> {
  return serversOf(listeners ?? await listListeners(), root);
}

function killTree(pid: number): Promise<boolean> {
  return new Promise((resolve) => {
    if (process.platform === 'win32') {
      execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, timeout: 15_000 }, (error) => resolve(!error));
      return;
    }
    try {
      process.kill(pid, 'SIGTERM');
      resolve(true);
    } catch {
      resolve(false);
    }
  });
}

export interface StopOutcome {
  ok: boolean;
  message: string;
  stopped: ProjectServer[];
}

/**
 * Stops one of the project's own dev servers, by pid or by port. Anything that is not a server running from inside the
 * project folder is refused, whatever the caller asks: this is the only process-stopping KAI offers a run.
 */
export async function stopProjectServer(root: string, target: { pid?: number; port?: number }, listeners?: readonly Listener[]): Promise<StopOutcome> {
  const servers = await listProjectServers(root, listeners);
  const chosen = servers.filter((server) => (target.pid !== undefined && server.pid === target.pid) || (target.port !== undefined && server.ports.includes(target.port)));
  if (target.pid === undefined && target.port === undefined) {
    return { ok: false, message: 'Say which server to stop: pass its pid or its port. project_servers lists them.', stopped: [] };
  }
  if (chosen.length === 0) {
    const known = servers.length ? ` This project's servers: ${servers.map((server) => describe(server, root)).join('; ')}.` : ' This project has no dev server running.';
    return { ok: false, message: `Not stopped: ${target.pid !== undefined ? `PID ${target.pid}` : `port ${target.port}`} is not a dev server running from this project's folder, and KAI stops nothing else.${known}`, stopped: [] };
  }
  const stopped: ProjectServer[] = [];
  for (const server of chosen) if (await killTree(server.pid)) stopped.push(server);
  return stopped.length === chosen.length
    ? { ok: true, message: `Stopped ${stopped.map((server) => describe(server, root)).join('; ')}.`, stopped }
    : { ok: false, message: `Could not stop ${chosen.filter((server) => !stopped.includes(server)).map((server) => describe(server, root)).join('; ')}.`, stopped };
}

/** The build caches a stopped server leaves behind that the next one cannot use: Next.js's .next, for now. */
export async function clearServerCache(server: ProjectServer): Promise<string | null> {
  if (!/[\\/]next[\\/]|\bnext\s+(?:dev|start)\b/i.test(server.command)) return null;
  const cache = path.join(server.folder, '.next');
  try {
    await fs.rm(cache, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    return cache;
  } catch {
    return null;
  }
}

/** An action offered to the person next to a question: one click does it, and the run carries on. */
export interface Offer {
  label: string;
  run(): Promise<string>;
}

/**
 * When a run is blocked on the project's dev servers, the one action that clears it: stop them all, clear the build
 * cache a stale Next.js server leaves behind, and carry on. Null when the project has no server running.
 */
export async function serverOffer(root: string, listeners?: readonly Listener[]): Promise<Offer | null> {
  const servers = await listProjectServers(root, listeners);
  if (servers.length === 0) return null;
  const ports = [...new Set(servers.flatMap((server) => server.ports))].sort((a, b) => a - b);
  const label = `Stop this project's dev server${servers.length === 1 ? '' : 's'}${ports.length ? ` (port ${ports.join(', ')})` : ''}, clear the build cache, and continue`;
  return {
    label,
    run: async () => {
      const lines: string[] = [];
      for (const server of servers) {
        const outcome = await stopProjectServer(root, { pid: server.pid }, listeners);
        lines.push(outcome.message);
        if (outcome.ok) {
          const cleared = await clearServerCache(server);
          if (cleared) lines.push(`Cleared ${path.relative(root, cleared) || cleared}.`);
        }
      }
      return lines.join(' ');
    },
  };
}

/** Whether what a builder said is about a dev server, a port or a process: the blockers `serverOffer` can clear. */
export function mentionsServerBlocker(text: string): boolean {
  return /dev server|\bport\s*\d{2,5}\b|\bPID\s*\d+|\.next\b|EADDRINUSE|address already in use|already in use|routes-manifest|stale server/i.test(text);
}
