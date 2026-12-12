import { execFile, spawn, type SpawnOptions } from 'node:child_process';
import { stat } from 'node:fs/promises';
import * as path from 'node:path';

const POLL_MS = 400;
const DEFAULT_TIMEOUT_MS = 8_000;

/** A launch environment without the flags that make Electron behave as Node. */
export function cleanLaunchEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const { ELECTRON_RUN_AS_NODE: _runAsNode, NODE_OPTIONS: _nodeOptions, ...clean } = env;
  return clean;
}

export interface AppLaunchProbe {
  (exeBaseName: string): Promise<{ running: boolean; visible: boolean; pid?: number; path?: string }>;
}

export interface LaunchResult {
  launched: boolean;
  visible: boolean;
  pid?: number;
  detail: string;
}

type LaunchSpawn = (
  exePath: string,
  args: readonly string[],
  options: SpawnOptions,
) => { pid?: number; unref(): void };

interface LaunchOptions {
  args?: readonly string[];
  timeoutMs?: number;
  spawnFn?: LaunchSpawn;
  probe?: AppLaunchProbe;
  now?: () => number;
  exists?: (file: string) => boolean | Promise<boolean>;
}

async function existsAsFile(file: string): Promise<boolean> {
  try {
    return (await stat(file)).isFile();
  } catch {
    return false;
  }
}

const notSupportedProbe: AppLaunchProbe = async () => ({ running: false, visible: false });

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Starts a built desktop app and reports what can be seen afterwards. */
export async function launchDesktopApp(exePath: string, opts: LaunchOptions = {}): Promise<LaunchResult> {
  const {
    args = [],
    timeoutMs = DEFAULT_TIMEOUT_MS,
    spawnFn = spawn,
    now = Date.now,
    exists = existsAsFile,
  } = opts;

  if (!await exists(exePath)) throw new Error(`The app executable does not exist or is not a file: ${exePath}`);

  const baseName = path.basename(exePath);
  const child = spawnFn(exePath, args, {
    detached: true,
    cwd: path.dirname(exePath),
    env: cleanLaunchEnv(process.env),
    windowsHide: false,
    stdio: 'ignore',
  });
  // A GUI app can hand off and let this handle exit immediately; exit is not awaited and is not a failure sign.
  child.unref();

  const providedProbe = opts.probe;
  if (!providedProbe && process.platform !== 'win32') {
    return {
      launched: true,
      visible: false,
      ...(child.pid === undefined ? {} : { pid: child.pid }),
      detail: `Started ${baseName}. Visibility checks are Windows-only.`,
    };
  }

  const probe = providedProbe ?? windowsAppProbe;
  const waitMs = Math.max(0, timeoutMs);
  const deadline = now() + waitMs;
  let last = { running: false, visible: false } as { running: boolean; visible: boolean; pid?: number; path?: string };
  let seenRunning = false;
  let seenPid: number | undefined;

  for (;;) {
    last = await probe(baseName);
    if (last.running) {
      seenRunning = true;
      seenPid ??= last.pid;
    }
    if (last.running && last.visible) {
      return {
        launched: true,
        visible: true,
        ...(last.pid === undefined ? {} : { pid: last.pid }),
        detail: `${baseName} is running with a visible window.`,
      };
    }

    const remaining = deadline - now();
    if (remaining <= 0) break;
    await sleep(Math.min(POLL_MS, remaining));
  }

  if (seenRunning) {
    return {
      launched: true,
      visible: false,
      ...(seenPid === undefined ? {} : { pid: seenPid }),
      detail: `${baseName} is running, but no window appeared within ${waitMs} ms. It may be a tray app or still starting.`,
    };
  }

  return {
    launched: false,
    visible: false,
    detail: `${baseName} did not appear within ${waitMs} ms. It may have failed to start or closed immediately.`,
  };
}

/** Windows only. The executable name is passed as an argument, never written into the script text. */
export const windowsAppProbe: AppLaunchProbe = async (exeBaseName) => {
  if (process.platform !== 'win32') return { running: false, visible: false };

  const script = [
    '& { param([string]$name)',
    '  $ErrorActionPreference = "SilentlyContinue"',
    `  $escaped = $name.Replace("'", "''")`,
    `  $filter = "Name='{0}'" -f $escaped`,
    '  $processes = @(Get-CimInstance Win32_Process -Filter $filter)',
    '  $first = $processes | Select-Object -First 1',
    '  $processName = [IO.Path]::GetFileNameWithoutExtension($name)',
    '  $window = Get-Process | Where-Object { $_.ProcessName -eq $processName -and $_.MainWindowTitle } | Select-Object -First 1',
    '  $pidValue = if ($first) { [int]$first.ProcessId } else { $null }',
    '  $pathValue = if ($first) { [string]$first.ExecutablePath } else { $null }',
    '  [pscustomobject]@{ running = [bool]$first; visible = [bool]$window; pid = $pidValue; path = $pathValue } | ConvertTo-Json -Compress',
    '}',
  ].join('\n');

  try {
    const output = await new Promise<string>((resolve, reject) => {
      execFile(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', script, exeBaseName],
        { timeout: 5_000, windowsHide: true, maxBuffer: 1024 * 1024 },
        (error, stdout) => error ? reject(error) : resolve(String(stdout)),
      );
    });
    const value = JSON.parse(output.trim()) as { running?: unknown; visible?: unknown; pid?: unknown; path?: unknown };
    return {
      running: value.running === true,
      visible: value.visible === true,
      ...(typeof value.pid === 'number' ? { pid: value.pid } : {}),
      ...(typeof value.path === 'string' && value.path ? { path: value.path } : {}),
    };
  } catch {
    return { running: false, visible: false };
  }
};
