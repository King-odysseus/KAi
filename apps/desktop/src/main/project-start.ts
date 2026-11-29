import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';
import type { ProjectStart } from '@kai/contracts';
import { isPrivateFile, pushBlockEnv } from './build-safety';

const execFileAsync = promisify(execFile);
/** Left out wherever they are: they are installed or generated, never written by hand. */
const BUILT_ANYWHERE = ['node_modules/', '__pycache__/', '.venv/', '.next/', '.kai/'];
/** Left out only at the top, because a source folder further down may have one of these names. */
const BUILT_AT_TOP = ['/dist/', '/build/', '/out/', '/release/', '/coverage/', '/target/'];
const KEYS = ['.env', '.env.*', '!.env.example', '!.env.sample', '!.env.template', '*.pem', '*.key', '*.pfx', '*.p12', 'id_rsa', 'id_ed25519', '.npmrc'];
const DEFAULT_IGNORE = `${[...BUILT_ANYWHERE, ...BUILT_AT_TOP, ...KEYS].join('\n')}\n`;

interface Survey {
  state: ProjectStart['state'];
  note: string | null;
  /** Every file a first commit would hold, and those left out because they usually hold keys. */
  files: string[];
  leftOut: string[];
}

async function git(root: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, {
    cwd: root, windowsHide: true, timeout: 60_000, maxBuffer: 32 * 1024 * 1024,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...pushBlockEnv() },
  });
  return stdout;
}

/** What a build would need here. It changes nothing in the folder. */
export async function inspectProjectStart(root: string): Promise<ProjectStart> {
  const found = await survey(path.resolve(root));
  return {
    state: found.state, note: found.note,
    willCommit: found.files.slice(0, 500), moreFiles: Math.max(0, found.files.length - 500), leftOut: found.leftOut.slice(0, 500),
  };
}

/** Makes the repository and its first commit. Only called once the person has agreed. */
export async function startProject(root: string): Promise<{ hash: string; committed: string[]; leftOut: string[] } | { note: string }> {
  const folder = path.resolve(root);
  if (isRootOrHome(folder)) return { note: 'Choose a project folder, not your home folder or a drive root.' };
  let scratch: string | null = null;
  try {
    await fs.mkdir(folder, { recursive: true });
    const found = await survey(folder);
    if (found.state === 'ready') return { note: 'This project already has a commit.' };
    if (found.state === 'unavailable') return { note: found.note ?? 'Git could not be run.' };
    if (found.state === 'no-git') await git(folder, ['init', '--quiet', '--initial-branch=main']);
    const staged = (await git(folder, ['diff', '--cached', '--name-only', '-z'])).split('\0').filter((file) => file && isPrivateFile(file));
    if (staged.length) return { note: `${staged.join(', ')} may hold keys and is already staged. Unstage it, then try again.` };
    await writeIfMissing(path.join(folder, '.gitignore'), DEFAULT_IGNORE);
    const files = found.files.filter((file) => file !== '.gitignore');
    if (!files.length) {
      await writeIfMissing(path.join(folder, 'README.md'), '# Project\n\nA new project.\n');
      files.push('README.md');
    }
    files.push('.gitignore');
    // A list in a file, because a project can have more files than a command line can hold.
    scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'kai-start-'));
    const list = path.join(scratch, 'files');
    await fs.writeFile(list, files.join('\0'), 'utf8');
    const named = [`--pathspec-from-file=${list}`, '--pathspec-file-nul'];
    await git(folder, ['--literal-pathspecs', 'add', ...named]);
    await git(folder, ['--literal-pathspecs', 'commit', '--quiet', '-m', 'Start the project', ...named]);
    return { hash: (await git(folder, ['rev-parse', '--short', 'HEAD'])).trim(), committed: files, leftOut: found.leftOut };
  } catch (error) {
    const said = (error as { stderr?: string }).stderr?.trim() || (error instanceof Error ? error.message : String(error));
    return { note: `Could not start the project: ${said.slice(-500)}` };
  } finally {
    if (scratch) await fs.rm(scratch, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function survey(root: string): Promise<Survey> {
  const nothing = (state: Survey['state'], note: string | null = null): Survey => ({ state, note, files: [], leftOut: [] });
  const inRepository = await git(root, ['rev-parse', '--is-inside-work-tree']).then((out) => out.trim() === 'true', () => false);
  if (inRepository && await git(root, ['rev-parse', '--verify', 'HEAD']).then(() => true, () => false)) return nothing('ready');
  let scratch: string | null = null;
  try {
    scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'kai-survey-'));
    const excludes = path.join(scratch, 'excludes');
    await fs.writeFile(excludes, `${[...BUILT_ANYWHERE, ...BUILT_AT_TOP].join('\n')}\n`, 'utf8');
    // Without a repository, Git is asked through an empty one kept outside the folder, so that its own ignore rules
    // decide and nothing in the folder changes.
    let repository: string[] = [];
    if (!inRepository) {
      await git(scratch, ['init', '--quiet', 'empty']);
      repository = [`--git-dir=${path.join(scratch, 'empty', '.git')}`, `--work-tree=${root}`];
    }
    const listed = (await git(root, [...repository, '-c', `core.excludesFile=${excludes}`, 'ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', '.']))
      .split('\0').filter((file) => file && !file.endsWith('/'));
    const all = [...new Set(listed)].sort();
    return {
      state: inRepository ? 'no-commit' : 'no-git', note: null,
      files: all.filter((file) => !isPrivateFile(file)), leftOut: all.filter(isPrivateFile),
    };
  } catch (error) {
    return nothing('unavailable', `Git could not be run: ${(error instanceof Error ? error.message : String(error)).slice(-300)}`);
  } finally {
    if (scratch) await fs.rm(scratch, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function writeIfMissing(file: string, content: string): Promise<void> {
  await fs.writeFile(file, content, { flag: 'wx' }).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'EEXIST') throw error; });
}

function isRootOrHome(folder: string): boolean {
  const same = (left: string, right: string): boolean => (process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right);
  return same(folder, path.parse(folder).root) || same(folder, path.resolve(os.homedir()));
}
