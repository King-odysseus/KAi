import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import {
  isVerificationCommand,
  verificationCaveat,
  checkEvidenceFromEvents,
  parseTestCounts,
  verificationRunSchema,
  verificationStatuses,
  type VerificationOverview,
  type VerificationRun,
} from '@kai/contracts';
import { git, isGitRepo } from './checkpoints';
import { terminateProcessTree } from './project-tools';

const MAX_HASHED_BYTES = 2_000_000;
const MAX_HISTORY = 50;
const OUTPUT_TAIL = 4_000;
const RUN_TIMEOUT_MS = 10 * 60_000;

export async function currentFileHashes(projectPath: string): Promise<Array<{ path: string; hash: string }> | null> {
  if (!(await isGitRepo(projectPath))) return null;
  let output: string;
  try {
    output = await git(projectPath, ['status', '--porcelain=v1', '-z', '--untracked-files=all']);
  } catch {
    return null;
  }
  const paths = new Set<string>();
  const entries = output.split('\0').filter(Boolean);
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index]!;
    const status = entry.slice(0, 2);
    paths.add(entry.slice(3));
    // A rename lists the old path as the next entry; it no longer exists on disk.
    if (status.includes('R') || status.includes('C')) index += 1;
  }
  return hashFiles(projectPath, paths);
}

/** The contents of these files now; one that is gone, or too large, is left out. */
async function hashFiles(projectPath: string, paths: Iterable<string>): Promise<Array<{ path: string; hash: string }>> {
  const hashes: Array<{ path: string; hash: string }> = [];
  for (const relative of [...paths].sort()) {
    try {
      const target = path.join(projectPath, relative);
      const stats = await fs.stat(target);
      if (!stats.isFile() || stats.size > MAX_HASHED_BYTES) continue;
      hashes.push({ path: relative, hash: createHash('sha256').update(await fs.readFile(target)).digest('hex') });
    } catch {
      // Deleted files have nothing to hash and are simply not part of the verified set.
    }
  }
  return hashes;
}

async function headCommit(projectPath: string): Promise<string | null> {
  try {
    return (await git(projectPath, ['rev-parse', 'HEAD'])).trim() || null;
  } catch {
    return null;
  }
}

/** The current hash of one file's content, whether or not Git reports it as changed. Null when it is gone or huge. */
export async function hashFile(projectPath: string, relativePath: string): Promise<string | null> {
  try {
    const target = path.join(projectPath, relativePath);
    const stats = await fs.stat(target);
    if (!stats.isFile() || stats.size > MAX_HASHED_BYTES) return null;
    return createHash('sha256').update(await fs.readFile(target)).digest('hex');
  } catch {
    return null;
  }
}
/** The folders a split project keeps its parts in, looked at when the root itself has nothing to check. */
const PART_FOLDERS = ['frontend', 'backend', 'web', 'client', 'server', 'api', 'app'];

/** The npm script that checks a package, in the order of how much it proves; null when it has none. */
function checkScript(manifest: { scripts?: Record<string, string> }): 'test' | 'typecheck' | 'lint' | 'build' | null {
  for (const name of ['test', 'typecheck', 'lint', 'build'] as const) if (manifest.scripts?.[name]) return name;
  return null;
}

/**
 * The check for a project laid out as parts (`frontend/`, `backend/` and so on) with nothing at the root. A scaffold
 * card writes exactly this shape, and without a check it can never close, which holds every card behind it. Each part
 * with an npm script is checked through `npm --prefix`, which works from the project root in any shell; a part's
 * checks are joined so the card passes only when all of them do.
 */
async function suggestPartsCommand(projectPath: string): Promise<string | null> {
  const commands: string[] = [];
  for (const folder of PART_FOLDERS) {
    try {
      const manifest = JSON.parse(await fs.readFile(path.join(projectPath, folder, 'package.json'), 'utf8')) as { scripts?: Record<string, string> };
      const script = checkScript(manifest);
      if (script) commands.push(script === 'test' ? `npm --prefix ${folder} test` : `npm --prefix ${folder} run ${script}`);
    } catch {
      // This folder has no usable package.json.
    }
  }
  return commands.length > 0 ? commands.join(' && ') : null;
}

/** Suggest the project's test command from its manifest files. */
export async function suggestTestCommand(projectPath: string): Promise<string | null> {
  const has = async (name: string): Promise<boolean> => fs.access(path.join(projectPath, name)).then(() => true, () => false);
  try {
    const manifest = JSON.parse(await fs.readFile(path.join(projectPath, 'package.json'), 'utf8')) as { scripts?: Record<string, string> };
    if (manifest.scripts?.test) return 'npm test';
    if (manifest.scripts?.typecheck) return 'npm run typecheck';
    if (manifest.scripts?.lint) return 'npm run lint';
    // A scaffolded project often has a build before it has tests, and a build that fails is still a check that can.
    if (manifest.scripts?.build) return 'npm run build';
  } catch {
    // No usable package.json; try other ecosystems.
  }
  if (await has('Cargo.toml')) return 'cargo test';
  if (await has('go.mod')) return 'go test ./...';
  if (await has('pytest.ini') || await has('pyproject.toml') || await has('requirements.txt')) return 'python -m pytest';
  return suggestPartsCommand(projectPath);
}

export class VerificationStore {
  constructor(private readonly directory: string) {}

  private fileFor(projectId: string): string {
    if (!/^[\w.-]+$/.test(projectId)) throw new Error('Invalid project id.');
    return path.join(this.directory, `${projectId}.json`);
  }

  async list(projectId: string): Promise<VerificationRun[]> {
    try {
      const parsed = JSON.parse(await fs.readFile(this.fileFor(projectId), 'utf8')) as unknown[];
      return parsed.flatMap((item) => {
        const run = verificationRunSchema.safeParse(item);
        return run.success ? [run.data] : [];
      });
    } catch {
      return [];
    }
  }

  async add(run: VerificationRun): Promise<void> {
    const history = [run, ...(await this.list(run.projectId))].slice(0, MAX_HISTORY);
    await fs.mkdir(this.directory, { recursive: true });
    const target = this.fileFor(run.projectId);
    await fs.writeFile(`${target}.tmp`, JSON.stringify(history), 'utf8');
    await fs.rename(`${target}.tmp`, target);
  }
}

export async function verificationOverview(store: VerificationStore, projectId: string, projectPath: string): Promise<VerificationOverview> {
  const [history, hashes, suggestedCommand] = await Promise.all([
    store.list(projectId),
    currentFileHashes(projectPath),
    suggestTestCommand(projectPath),
  ]);
  const latest = history[0] ?? null;
  const uncommitted = new Set((hashes ?? []).map((file) => file.path));
  const committed = hashes === null ? [] : (latest?.files ?? []).map((file) => file.path).filter((file) => !uncommitted.has(file));
  return {
    suggestedCommand,
    gitAvailable: hashes !== null,
    latest,
    files: verificationStatuses(latest, hashes ?? []),
    settled: verificationStatuses(latest, await hashFiles(projectPath, committed)),
    history,
  };
}

export interface RecordedCheck {
  command: string;
  source: 'user' | 'agent';
  exitCode: number | null;
  startedAt: Date;
  durationMs: number;
  output: string;
  /** True when KAI stopped the check at its time limit. A cut-off check is not a failing test. */
  timedOut?: boolean;
  task?: { id: string; outcome: string };
}

/** Store a finished check against the content of every currently changed file. */
export async function recordVerification(store: VerificationStore, projectId: string, projectPath: string, check: RecordedCheck): Promise<VerificationRun> {
  const counts = parseTestCounts(check.output);
  const run: VerificationRun = {
    id: randomUUID(),
    projectId,
    ...(check.task ? { taskId: check.task.id, taskOutcome: check.task.outcome } : {}),
    command: check.command.slice(0, 2_000),
    source: check.source,
    exitCode: check.exitCode,
    passed: check.exitCode === 0 && !verificationCaveat(check.command, check.output),
    ...(verificationCaveat(check.command, check.output) ? { unverifiedReason: verificationCaveat(check.command, check.output) } : {}),
    startedAt: check.startedAt.toISOString(),
    durationMs: Math.round(check.durationMs),
    head: await headCommit(projectPath),
    files: (await currentFileHashes(projectPath)) ?? [],
    testsPassed: counts.passed,
    testsFailed: counts.failed,
    outputTail: check.output.slice(-OUTPUT_TAIL),
  };
  await store.add(run);
  return run;
}

/** Run a check command in the project. The caller must have the user's confirmation. */
export function runCheckCommand(projectPath: string, command: string, signal?: AbortSignal, env?: Record<string, string>, keep = 20_000, timeoutMs = RUN_TIMEOUT_MS): Promise<RecordedCheck> {
  return new Promise((resolve) => {
    const startedAt = new Date();
    let output = '';
    let timedOut = false;
    // The output is read by people and models, never by a terminal: colour codes would reach both as stray characters.
    const child = spawn(command, { cwd: projectPath, shell: true, windowsHide: true, detached: process.platform !== 'win32', env: { ...process.env, FORCE_COLOR: '0', ...env } });
    // KAI stops the check itself so it can say plainly that it was cut off, rather than let an exit code read as a failure.
    // The whole tree goes: a test runner's workers keep the output pipes open, and a killed shell alone would leave them.
    const timer = setTimeout(() => {
      timedOut = true;
      void terminateProcessTree(child);
    }, timeoutMs);
    timer.unref();
    const append = (chunk: Buffer): void => {
      output = (output + chunk.toString('utf8')).slice(-keep);
    };
    child.stdout?.on('data', append);
    child.stderr?.on('data', append);
    // Stop ends the whole tree too: ending only the shell would leave a test run going after its window says stopped.
    const stop = (): void => void terminateProcessTree(child);
    if (signal?.aborted) stop();
    else signal?.addEventListener('abort', stop, { once: true });
    const finish = (exitCode: number | null): void => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
      resolve({ command, source: 'user', exitCode, startedAt, durationMs: Date.now() - startedAt.getTime(), output: stripVTControlCharacters(output), ...(timedOut ? { timedOut: true } : {}) });
    };
    child.once('error', (error) => {
      output += `\n${error.message}`;
      finish(null);
    });
    child.once('close', (code) => finish(code));
    // A check that leaves a background process holding its output pipes never gets a 'close'; once the command has
    // exited, stop waiting for the pipes after a short moment so the run is not left hanging.
    child.once('exit', (code) => {
      const grace = setTimeout(() => finish(code), 400);
      grace.unref();
    });
  });
}

/** Checks an agent ran during a turn, found in its tool events, so they can be recorded too. */
export function agentChecksFromEvents(events: ReadonlyArray<{ type: string } & Record<string, unknown>>): RecordedCheck[] {
  return checkEvidenceFromEvents(events).map((check) => ({ ...check, source: 'agent', startedAt: new Date(check.timestamp || Date.now()), durationMs: 0 }));
}
