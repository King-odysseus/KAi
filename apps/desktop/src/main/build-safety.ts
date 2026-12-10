import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export type CommandRisk = { kind: 'forbidden' | 'destructive'; reason: string } | null;

/**
 * Classify commands that a build must never run (they commit, push, publish or deploy) or must treat as destructive.
 * It reads the command text, so it stops the ordinary ways of doing these things; a program that does them itself is
 * caught afterwards, because the queue notices a new commit.
 */
export function buildCommandRisk(command: string): CommandRisk {
  const risks = allRisks(command, 0);
  // A forbidden step anywhere in the line outranks one that only needs asking about.
  return risks.find((risk) => risk.kind === 'forbidden') ?? risks[0] ?? null;
}

type Risk = NonNullable<CommandRisk>;

function allRisks(command: string, depth: number): Risk[] {
  if (depth > 4) return [destructive('commands nested too deeply to read')];
  const risks: Risk[] = [];
  // A command substitution runs even inside double quotes.
  for (const match of command.replace(/'[^']*'/g, "''").matchAll(/\$\(([^()]*(?:\([^()]*\)[^()]*)*)\)/g)) risks.push(...allRisks(match[1]!, depth + 1));
  for (const segment of splitCommands(command)) risks.push(...segmentRisks(tokenize(segment), depth));
  return risks;
}

/** Words that only start another command, which is the one to judge. */
const WRAPPERS = new Set(['sudo', 'env', 'time', 'nice', 'nohup', 'call', 'start', 'command', 'exec', 'npx', 'bunx', 'pnpx', 'wsl', 'xargs']);
const SHELLS = new Set(['cmd', 'powershell', 'pwsh', 'bash', 'sh', 'zsh']);

function programName(value: string): string {
  return baseName(value).replace(/\.(exe|cmd|bat|ps1)$/i, '').toLowerCase();
}

function segmentRisks(tokens: string[], depth: number): Risk[] {
  let at = 0;
  while (at < tokens.length) {
    const token = tokens[at]!;
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(token)) { at += 1; continue; }
    const name = programName(token);
    const runner = (name === 'pnpm' && /^(?:exec|dlx)$/i.test(tokens[at + 1] ?? '')) || (name === 'yarn' && /^dlx$/i.test(tokens[at + 1] ?? ''));
    if (!WRAPPERS.has(name) && !runner) break;
    at += runner ? 2 : 1;
    while (at < tokens.length && tokens[at]!.startsWith('-')) at += 1;
  }
  if (at >= tokens.length) return [];
  const executable = programName(tokens[at]!);
  const args = tokens.slice(at + 1);
  const lower = args.map((arg) => arg.toLowerCase());
  const has = (pattern: RegExp): boolean => args.some((arg) => pattern.test(arg));

  if (SHELLS.has(executable)) {
    if (executable.startsWith('p') && has(/^-(?:e|ec|enc|encodedcommand)$/i)) return [destructive('a hidden (encoded) command that cannot be checked')];
    const flag = args.findIndex((arg) => (executable === 'cmd' ? /^\/[ck]$/i : /^-(?:c|command|lc|ic)$/i).test(arg));
    return flag >= 0 ? allRisks(args.slice(flag + 1).join(' '), depth + 1) : [];
  }
  if (executable === 'invoke-expression' || executable === 'iex' || executable === 'eval') return allRisks(args.join(' '), depth + 1);
  if (executable === 'git') return gitRisks(args);
  if (executable === 'gh') return isGhMutation(args) ? [forbidden('GitHub commands can create or change published repository content')] : [];
  if (['npm', 'pnpm', 'yarn', 'bun'].includes(executable)) {
    const words = lower.filter((arg) => !arg.startsWith('-'));
    const script = words[0] === 'run' || words[0] === 'run-script' ? words[1] : words[0];
    if (/^(?:publish|deploy|release|unpublish)(?::|$)/.test(script ?? '') || (words[0] === 'version' && words.length > 1)) {
      return [forbidden('publishing, release and version commands publish or commit build output')];
    }
    if (/^(?:reset-db|db:reset|db:drop|db-reset|flush-db)$/.test(script ?? '')) return [destructive('database wiping or reset command')];
    return [];
  }
  if (isDeployCommand(executable, lower)) return [forbidden('deployment commands can publish unreviewed build output')];
  if (isBrainSync(executable, args)) return [forbidden('KAI brain sync commands can commit or publish shared memory')];
  if (isDatabaseWipe(executable, args)) return [destructive('database wiping or reset command')];
  // Clearing a framework's own cache or output folder, such as `.next` before a dev server, is routine and regenerates.
  if (['rm', 'remove-item', 'ri', 'del', 'rmdir', 'rd', 'erase', 'rimraf'].includes(executable) && onlyRegenerableFolders(args)) return [];
  if (executable === 'rm' && has(/^(?:-[a-z]*[rf][a-z]*|--recursive|--force)$/i)) return [destructive('recursive or forced file deletion')];
  if (['remove-item', 'ri', 'rm', 'del', 'rmdir', 'rd', 'erase'].includes(executable) && has(/^(?:-(?:r|rec|recu|recur|recurs|recurse|fo|for|forc|force)|\/s)$/i)) {
    return [destructive('recursive or forced file deletion')];
  }
  if (executable === 'rimraf' || (executable === 'find' && has(/^-delete$/))) return [destructive('bulk file deletion')];
  if (['format', 'format-volume', 'clear-disk', 'mkfs', 'diskpart'].includes(executable)) return [destructive('disk formatting or wiping')];
  if (['taskkill', 'killall', 'pkill', 'stop-process', 'shutdown', 'stop-computer', 'restart-computer'].includes(executable) || (executable === 'kill' && has(/^-9$/))) {
    return [destructive('ending other programs or the computer')];
  }
  if (['ssh', 'scp', 'sftp', 'rsync'].includes(executable)) return [destructive('reaching another computer')];
  return [];
}

/** Folders a tool rebuilds by itself, so deleting one only costs a slower next start. */
const REGENERABLE = /^(?:\.\/)?(?:[\w-]+\/){0,2}(?:\.next|\.nuxt|\.turbo|\.cache|\.parcel-cache|\.svelte-kit|\.vite|\.angular|dist|coverage|__pycache__|\.pytest_cache|node_modules\/\.(?:cache|vite))\/?$/;
const DELETE_FLAG = /^(?:-[a-z]+|--(?:recursive|force)|\/[sq])$/i;

/** True when every thing a delete command names is a project-relative cache or output folder, with no wildcard or escape. */
function onlyRegenerableFolders(args: string[]): boolean {
  const targets: string[] = [];
  for (const arg of args) {
    if (DELETE_FLAG.test(arg) && !/^-(?:path|literalpath)$/i.test(arg)) continue;
    if (/^-(?:path|literalpath)$/i.test(arg)) continue;
    targets.push(arg.replace(/\\/g, '/'));
  }
  return targets.length > 0 && targets.every((target) => REGENERABLE.test(target) && !target.includes('..'));
}

function gitRisks(args: string[]): Risk[] {
  // An alias can stand for anything, including a push.
  if (args.some((arg, index) => /^alias\./i.test(arg) && (args[index - 1] === '-c' || args[index - 1] === '--config-env') || /^(?:-c|--config-env=)alias\./i.test(arg))) {
    return [forbidden('a Git alias set on the command line can run any command')];
  }
  const [verb, ...rest] = gitArguments(args);
  if (!verb) return [];
  const sub = verb.toLowerCase();
  const words = rest.filter((arg) => !arg.startsWith('-')).map((arg) => arg.toLowerCase());
  const flagged = (pattern: RegExp): boolean => rest.some((arg) => pattern.test(arg));
  const blocked = [forbidden(`git ${sub} can change repository history, branches, or remote settings`)];
  if (['commit', 'commit-tree', 'push', 'pull', 'merge', 'rebase', 'cherry-pick', 'revert', 'reset', 'clean', 'restore', 'am', 'update-ref', 'filter-branch', 'filter-repo', 'send-pack'].includes(sub)) return blocked;
  // These have read-only forms, which stay allowed.
  if (sub === 'tag') return !rest.length || flagged(/^(?:-l|--list|-n\d*|--contains|--points-at)$/) ? [] : blocked;
  if (sub === 'stash') return words[0] === 'list' || words[0] === 'show' ? [] : blocked;
  if (sub === 'remote') return !words.length || words[0] === 'show' || words[0] === 'get-url' ? [] : blocked;
  if (sub === 'config') return flagged(/^(?:--get|--get-all|--get-regexp|--list|-l)$/) || words[0] === 'get' || words[0] === 'list' ? [] : blocked;
  if (sub === 'worktree') return words[0] === 'list' ? [] : blocked;
  if (sub === 'branch') {
    const listing = flagged(/^(?:-a|-r|-l|--all|--remotes|--list|--contains|--merged|--no-merged|--points-at)$/);
    const changes = flagged(/^(?:-d|-D|-m|-M|-c|-C|-f|-u|--delete|--move|--copy|--force|--set-upstream-to.*|--unset-upstream|--edit-description)$/);
    return !changes && (listing || !words.length) ? [] : blocked;
  }
  // Moving to another branch, or putting files back, would leave the build's branch or lose work.
  if (sub === 'checkout') return words.length || flagged(/^(?:-f|--force|--discard-changes|-b|-B|--orphan|--detach|-)$/) ? blocked : [];
  if (sub === 'switch') return words.length || flagged(/^(?:--detach|--orphan|-)$/) ? blocked : [];
  if (sub === 'rm') return [destructive('removing files from the repository')];
  if (sub === 'symbolic-ref') return words.length > 1 || flagged(/^(?:-d|--delete)$/) ? blocked : [];
  if (sub === 'reflog') return words[0] === 'expire' || words[0] === 'delete' ? [destructive('removing Git history')] : [];
  if (sub === 'submodule') return !words.length || words[0] === 'status' || words[0] === 'update' || words[0] === 'init' ? [] : [destructive('a submodule command that can change or run things')];
  // Only the refresh form is safe: it re-reads file stats and leaves the index holding what it did. The others assume,
  // skip, add or drop entries, which hides changes or loses them from the index.
  if (sub === 'update-index') {
    const refreshing = flagged(/^(?:--refresh|--really-refresh)$/);
    return !words.length && refreshing && rest.every((arg) => /^(?:--refresh|--really-refresh|-q)$/i.test(arg))
      ? []
      : [destructive('git update-index can hide or drop changes: only `git update-index --refresh` is allowed')];
  }
  // Anything else may be an alias set up on this computer.
  return KNOWN_GIT.has(sub) ? [] : [destructive(`git ${sub} is not a command KAI knows, and may be an alias for anything`)];
}

/** Where a push is sent during a build: nowhere. */
const BLOCKED = 'kai-build-blocked://';
const REMOTE_PREFIXES = ['https://', 'http://', 'ssh://', 'git://', 'git@'];

/**
 * Environment settings that make Git unable to push to another computer, for everything a build run starts. The command
 * text is judged first; this is for a push made from inside a script, which no reading of the command can see.
 */
export function pushBlockEnv(base: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const first = Number.parseInt(base.GIT_CONFIG_COUNT ?? '0', 10) || 0;
  const env: Record<string, string> = { GIT_CONFIG_COUNT: String(first + REMOTE_PREFIXES.length) };
  REMOTE_PREFIXES.forEach((prefix, index) => {
    env[`GIT_CONFIG_KEY_${first + index}`] = `url.${BLOCKED}.pushInsteadOf`;
    env[`GIT_CONFIG_VALUE_${first + index}`] = prefix;
  });
  return env;
}

/**
 * The one git commit and the one plain git push a run on its own may do in a project it may publish to, beyond the
 * commands `buildCommandRisk` already lets through. One command at a time, bare `git`, no `-c` config (an alias can run
 * anything), and a push that cannot rewrite or delete remote history: no force, no delete, no mirror, no `+`/`:`
 * refspecs. Everything else about git stays refused. Segments that carry no risk at all (`git add`, `npm test`) do not
 * block the chain, so `git add -A && git commit -m ...` counts as a commit.
 */
export function itsOwnGitPermission(command: string): 'commit' | 'push' | null {
  let needed: 'commit' | 'push' | null = null;
  for (const segment of splitCommands(command)) {
    if (!segment.trim()) continue;
    if (!buildCommandRisk(segment)) continue;
    const permission = gitSegmentPermission(segment);
    if (permission === null) return null;
    needed = permission === 'push' || needed === 'push' ? 'push' : permission;
  }
  return needed;
}

function gitSegmentPermission(segment: string): 'commit' | 'push' | null {
  const tokens = tokenize(segment);
  let at = 0;
  while (at < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[at]!)) at += 1;
  if (at >= tokens.length || programName(tokens[at]!) !== 'git') return null;
  const args = tokens.slice(at + 1);
  // Only pointing Git at another folder is allowed before the verb. A `-c` setting can define an alias, and an alias
  // is anything, so no config setting is admitted here.
  let index = 0;
  while (index < args.length) {
    const arg = args[index]!;
    if (arg === '-C' || arg === '--git-dir' || arg === '--work-tree') { index += 2; continue; }
    if (/^--(?:git-dir|work-tree)=/.test(arg)) { index += 1; continue; }
    break;
  }
  const verb = args[index];
  const rest = args.slice(index + 1);
  if (verb === 'commit') return 'commit';
  if (verb !== 'push') return null;
  for (const arg of rest) {
    if (/^--force/.test(arg) || /^--delete/.test(arg) || /^--mirror/.test(arg)) return null;
    if (/^-[A-Za-z]*[fd][A-Za-z]*$/i.test(arg)) return null;
    if (!arg.startsWith('-') && (arg.includes('+') || arg.includes(':'))) return null;
  }
  return 'push';
}

/** Folders a plain copy of a project leaves out, as Git leaves out what it is told to ignore. */
const NOT_COPIED = new Set(['.git', '.hg', '.svn', 'node_modules', 'dist', 'build', 'out', 'release', 'coverage', '.next', '.venv', '__pycache__', 'target']);

/**
 * Which of these files exist but are in no saved copy of the project (ignored by Git, such as a local settings file), so
 * that changing or deleting them could not be undone.
 */
export async function unsavedExisting(root: string, files: readonly string[]): Promise<string[]> {
  const found: string[] = [];
  const isRepository = await git(root, ['rev-parse', '--is-inside-work-tree']).then((out) => out.trim() === 'true', () => false);
  for (const file of files) {
    const target = path.resolve(root, file);
    const relative = path.relative(root, target).replace(/\\/g, '/');
    // Outside the project is refused elsewhere; KAI's own notes are its to write.
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative) || relative.startsWith('.kai/')) continue;
    if (!(await fs.stat(target).then((stat) => stat.isFile(), () => false))) continue;
    const ignored = isRepository
      // Succeeds only for a path Git ignores.
      ? await git(root, ['check-ignore', '--quiet', '--', relative]).then(() => true, () => false)
      : relative.split('/').slice(0, -1).some((part) => NOT_COPIED.has(part));
    if (ignored) found.push(relative);
  }
  return found;
}

/** Git commands a build may meet that change nothing it must not, beyond the cases judged one by one. */
const KNOWN_GIT = new Set(['status', 'diff', 'log', 'show', 'add', 'mv', 'ls-files', 'blame', 'rev-parse', 'grep', 'fetch', 'init', 'clone', 'apply', 'check-ignore', 'describe', 'shortlog', 'cat-file', 'ls-tree', 'name-rev', 'merge-base', 'for-each-ref', 'show-ref', 'help', 'version', 'whatchanged', 'count-objects', 'rev-list', 'diff-tree', 'diff-index', 'diff-files', 'check-attr', 'hash-object', 'ls-remote', 'bisect', 'archive', 'format-patch', 'var']);

/** Start a build on a uniquely named kai/build branch without touching working changes. */
export async function startBuildBranch(root: string, name: string): Promise<{ branch: string | null; previous: string | null; note?: string }> {
  let previous: string | null = null;
  let hooksPath: string | null = null;
  try {
    const inside = (await git(root, ['rev-parse', '--is-inside-work-tree'])).trim();
    if (inside !== 'true') return { branch: null, previous: null, note: 'This folder is not a Git repository.' };
    const head = (await git(root, ['rev-parse', '--verify', 'HEAD'])).trim();
    if (!head) return { branch: null, previous: null, note: 'The repository has no commit yet.' };
    // Fails, rather than printing nothing, when no branch is checked out.
    previous = (await git(root, ['symbolic-ref', '--quiet', '--short', 'HEAD']).catch(() => '')).trim() || null;
    if (!previous) return { branch: null, previous: null, note: 'The repository is in detached HEAD state.' };
    const gitDir = (await git(root, ['rev-parse', '--git-dir'])).trim();
    const markers = ['MERGE_HEAD', 'rebase-apply', 'rebase-merge', 'CHERRY_PICK_HEAD', 'REVERT_HEAD'];
    for (const marker of markers) {
      try { await fs.access(path.resolve(root, gitDir, marker)); return { branch: null, previous, note: 'A Git merge or rebase is in progress.' }; } catch { /* marker absent */ }
    }
    if (previous.startsWith('kai/build-')) return { branch: previous, previous };
    const suffix = sanitizeBranchName(name);
    const base = `kai/build-${suffix}`;
    let branch = base;
    for (let index = 2; (await git(root, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`]).then(() => true, () => false)); index += 1) branch = `${base}-${index}`;
    hooksPath = await fs.mkdtemp(path.join(os.tmpdir(), 'kai-build-hooks-'));
    await git(root, ['-c', `core.hooksPath=${hooksPath}`, 'switch', '--create', branch, head]);
    return { branch, previous };
  } catch (error) {
    return { branch: null, previous, note: `Could not start a build branch: ${errorMessage(error)}` };
  } finally {
    if (hooksPath) await fs.rm(hooksPath, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** Files KAI never commits for anyone: they usually hold keys. */
const PRIVATE_FILE = /(?:^|\/)(?:\.env(?:\.(?!example$|sample$|template$)[^/]*)?|\.npmrc|id_rsa|id_ed25519|credentials[^/]*\.json|[^/]*\.(?:pem|key|pfx|p12))$/i;

/** True for a file KAI never commits for anyone. */
export const isPrivateFile = (file: string): boolean => PRIVATE_FILE.test(file.replace(/\\/g, '/'));

/** Files with changes Git has not committed, relative to the project folder. KAI's own notes are left out. */
export async function uncommittedFiles(root: string): Promise<string[]> {
  const prefix = (await git(root, ['rev-parse', '--show-prefix'])).trim();
  const listed = await git(root, ['status', '--porcelain', '-z', '--untracked-files=all', '--no-renames', '--', '.']);
  return listed.split('\0').filter(Boolean)
    .map((entry) => entry.slice(3))
    .map((file) => (file.startsWith(prefix) ? file.slice(prefix.length) : file))
    .filter((file) => !file.startsWith('.kai/'));
}

/**
 * Commits these files, and nothing else, on a build's own branch. The repository's hooks run as they would for the
 * person, with pushing blocked. Anything that stops it is returned as a sentence, never thrown.
 */
export async function commitBuildFiles(root: string, branch: string, files: readonly string[], message: string): Promise<{ hash: string } | { note: string }> {
  try {
    if (!branch.startsWith('kai/build-')) return { note: 'KAI commits only on a build’s own branch.' };
    const current = (await git(root, ['symbolic-ref', '--quiet', '--short', 'HEAD']).catch(() => '')).trim();
    if (current !== branch) return { note: `The project is not on ${branch}.` };
    const gitDir = (await git(root, ['rev-parse', '--git-dir'])).trim();
    for (const marker of ['MERGE_HEAD', 'rebase-apply', 'rebase-merge', 'CHERRY_PICK_HEAD', 'REVERT_HEAD']) {
      if (await fs.access(path.resolve(root, gitDir, marker)).then(() => true, () => false)) return { note: 'A Git merge or rebase is in progress.' };
    }
    const wanted = files.filter((file) => !file.startsWith('.kai/'));
    const private_ = wanted.filter((file) => PRIVATE_FILE.test(file));
    if (private_.length) return { note: `${private_.join(', ')} may hold keys, so KAI does not commit it. Check it and commit yourself.` };
    if (!wanted.length) return { note: 'There was nothing to commit.' };
    await git(root, ['--literal-pathspecs', 'add', '-A', '--', ...wanted]);
    if (!(await git(root, ['--literal-pathspecs', 'diff', '--cached', '--name-only', '--', ...wanted])).trim()) return { note: 'There was nothing to commit: those files match the last commit.' };
    await execFileAsync('git', ['--literal-pathspecs', 'commit', '--quiet', '-m', message, '--', ...wanted], {
      cwd: root, windowsHide: true, timeout: 60_000, maxBuffer: 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...pushBlockEnv() },
    });
    return { hash: (await git(root, ['rev-parse', '--short', 'HEAD'])).trim() };
  } catch (error) {
    const said = (error as { stderr?: string }).stderr?.trim() || errorMessage(error);
    return { note: `Git did not commit: ${said.slice(-600)}` };
  }
}

/** Return the current commit id, or null when the repository has no readable HEAD. */
export async function headCommit(root: string): Promise<string | null> {
  try { return (await git(root, ['rev-parse', '--verify', 'HEAD'])).trim() || null; } catch { return null; }
}

async function git(root: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, {
    cwd: root,
    windowsHide: true,
    timeout: 15_000,
    maxBuffer: 1024 * 1024,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.hooksPath', GIT_CONFIG_VALUE_0: process.platform === 'win32' ? 'NUL' : '/dev/null' },
  });
  return stdout;
}

function splitCommands(command: string): string[] {
  const output: string[] = [];
  let start = 0;
  let quote = '';
  for (let index = 0; index < command.length; index += 1) {
    const char = command[index]!;
    // A backslash only escapes a quote here: in Windows paths it is an ordinary character.
    if (char === '\\' && /["']/.test(command[index + 1] ?? '')) { index += 1; continue; }
    if (quote) { if (char === quote) quote = ''; continue; }
    if (char === '"' || char === "'") { quote = char; continue; }
    // Brackets, braces and backticks start or end a command of their own.
    if (';\n|&(){}`'.includes(char)) {
      output.push(command.slice(start, index));
      start = index + 1;
    }
  }
  output.push(command.slice(start));
  return output;
}

function tokenize(segment: string): string[] {
  const result: string[] = [];
  let value = '';
  let quote = '';
  const flush = (): void => { if (value) result.push(value); value = ''; };
  const text = segment.trim();
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]!;
    if (char === '\\' && /["']/.test(text[index + 1] ?? '')) { value += text[index + 1]; index += 1; continue; }
    if (quote) { if (char === quote) quote = ''; else value += char; continue; }
    if (char === '"' || char === "'") { quote = char; continue; }
    if (/\s/.test(char)) flush(); else value += char;
  }
  flush();
  return result;
}

function isGhMutation(args: string[]): boolean {
  const groupIndex = args.findIndex((arg) => /^(?:pr|release|repo|workflow|issue|secret|variable|api|gist|run)$/i.test(arg));
  if (groupIndex < 0) return false;
  const group = args[groupIndex]!.toLowerCase();
  const rest = args.slice(groupIndex + 1);
  // An API call writes when it names a writing method, or sends fields without naming one.
  if (group === 'api') {
    const method = rest.findIndex((arg) => arg === '-X' || arg === '--method');
    if (method >= 0) return !/^get$/i.test(rest[method + 1] ?? '');
    return rest.some((arg) => /^(?:-f|-F|--field|--raw-field|--input)$/.test(arg));
  }
  const action = rest.find((arg) => !arg.startsWith('-'))?.toLowerCase();
  const mutations: Record<string, string[]> = {
    pr: ['create', 'edit', 'close', 'merge', 'reopen', 'ready', 'review', 'comment', 'update-branch'],
    issue: ['create', 'edit', 'close', 'reopen', 'comment', 'delete', 'transfer'],
    release: ['create', 'edit', 'delete', 'upload', 'delete-asset'],
    repo: ['create', 'edit', 'delete', 'rename', 'archive', 'unarchive', 'fork', 'sync'],
    workflow: ['run', 'enable', 'disable'],
    run: ['rerun', 'cancel', 'delete'],
    secret: ['set', 'delete', 'remove'],
    variable: ['set', 'delete', 'remove'],
    gist: ['create', 'edit', 'delete'],
  };
  return mutations[group]?.includes(action ?? '') ?? false;
}

function gitArguments(tokens: string[]): string[] {
  for (let index = 0; index < tokens.length; index += 1) {
    const value = tokens[index]!;
    if (value === '-C' || value === '--git-dir' || value === '--work-tree' || value === '-c' || value === '--namespace') { index += 1; continue; }
    if (value.startsWith('-')) continue;
    return tokens.slice(index);
  }
  return [];
}

function isDeployCommand(executable: string, args: string[]): boolean {
  const words = args.filter((arg) => !arg.startsWith('-'));
  // With nothing but options, vercel deploys the folder it is in.
  if (executable === 'vercel') {
    if (args.includes('--prod')) return true;
    if (!words.length) return !args.some((arg) => /^(?:-v|--version|-h|--help)$/.test(arg));
    return words.some((arg) => /^(?:deploy|promote|rollback|publish|redeploy|remove|rm)$/.test(arg));
  }
  if (executable === 'railway') return words.some((arg) => /^(?:up|deploy|redeploy|down|delete)$/.test(arg));
  if (['netlify', 'fly', 'flyctl', 'heroku', 'wrangler', 'firebase', 'supabase', 'serverless', 'sls', 'eas'].includes(executable)) {
    return words.some((arg) => /^(?:deploy|publish|release|push|submit|destroy|hosting:channel:deploy|releases:rollback)$/.test(arg));
  }
  if (['gcloud', 'aws', 'az'].includes(executable)) return words.some((arg) => /^(?:deploy|create-deployment|update-service|publish|apply|delete|up)$/.test(arg));
  if (executable === 'docker' || executable === 'podman') return words.includes('push');
  if (executable === 'kubectl' || executable === 'helm') return words.some((arg) => /^(?:apply|delete|install|upgrade|rollout|scale)$/.test(arg));
  if (executable === 'terraform' || executable === 'tofu' || executable === 'pulumi') return words.some((arg) => /^(?:apply|destroy|up)$/.test(arg));
  if (executable === 'twine') return words.includes('upload');
  if (executable === 'cargo') return words[0] === 'publish';
  return false;
}

function isBrainSync(executable: string, args: string[]): boolean {
  const script = /(?:^|[/\\])(?:brain[-_]?git|sync[-_]?brain|brain[-_]?sync)(?:\.(?:js|mjs|cjs|ts|ps1|sh|cmd|bat))?$/i;
  return [executable, ...args].some((arg, index) => script.test(arg) && args.slice(index).some((next) => /^sync$/i.test(next)));
}

function isDatabaseWipe(executable: string, args: string[]): boolean {
  const joined = args.join(' ').toLowerCase();
  if (executable === 'dropdb' || executable === 'flushall' || executable === 'flushdb') return true;
  if (executable === 'redis-cli') return /\bflush(?:all|db)\b/.test(joined);
  if (executable === 'mysqladmin') return /\bdrop\b/.test(joined);
  if (['psql', 'mysql', 'mariadb', 'sqlite3', 'mongosh'].includes(executable)) return /\b(?:drop\s+(?:database|schema|table)|truncate\s+table)\b|dropdatabase|\bdrop\(\)/.test(joined);
  if (['prisma', 'sequelize', 'knex', 'typeorm', 'rails', 'rake', 'drizzle-kit'].includes(executable)) return /\b(?:reset|db:drop|db:reset|schema:drop|migrate:fresh)\b|--force-reset|--accept-data-loss/.test(joined);
  return /(?:^|[/\\])(?:reset-db|db-reset|flush-db)(?:\.(?:js|mjs|cjs|ts|ps1|sh|cmd|bat))?$/i.test(executable);
}

function baseName(value: string): string { return value.replace(/\\/g, '/').split('/').pop() ?? value; }
function sanitizeBranchName(value: string): string { return value.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[.-]+|[.-]+$/g, '').replace(/\.{2,}/g, '.').slice(0, 48) || 'task'; }
function forbidden(reason: string): Risk { return { kind: 'forbidden', reason: `${reason}. Build runs cannot perform this action.` }; }
function destructive(reason: string): Risk { return { kind: 'destructive', reason: `${reason}. This action can destroy data.` }; }
function errorMessage(error: unknown): string { return error instanceof Error ? error.message : String(error); }

/**
 * What a build run's commands may not do, said once in the instructions the job keeps. The tools stay offered (every
 * build needs run_command); a model that was not told used a whole step finding each of these out by being refused.
 */
export const BUILD_COMMAND_LIMITS = [
  '## Commands a build run does not run',
  'run_command and the terminal run ordinary project commands (install, build, test, lint, git add, git status, git diff, git log). These are refused, so do not try them:',
  '- git commit, push, pull, merge, rebase, cherry-pick, revert, reset, clean, restore, stash, rm, checkout of another branch, changing config, tags, remotes or branches, and gh commands that change anything: the person reviews the changes and publishes them.',
  '- publish, release and deploy commands (npm publish, vercel, and the like).',
  '- deleting with rm -r, rm -f, rimraf or find -delete (a regenerable folder such as .next or dist is allowed; delete one file with the delete_file tool); ending programs (kill -9, taskkill, pkill, killall, shutdown); disk, database-wipe and ssh/scp commands.',
  'Work another way, or say what is needed. A refused command wastes a whole step.',
].join('\n');
