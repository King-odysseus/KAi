import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import * as path from 'node:path';

/**
 * What a run has done to a project's files, measured against the commit it started from. Committing the same content
 * does not change it, and neither does KAI's own bookkeeping under `.kai/`, so "this run changed nothing" stays true
 * for a run that only read, answered, or committed what was already there.
 */
export interface WorkState {
  /** The commit the run started from. */
  base: string;
  /** One mark for the content of every file that differs from that commit, new files included. */
  files: string;
}

/** A file this large is told apart by size and time; reading it all for a hash is not worth it. */
const HASH_LIMIT = 5 * 1024 * 1024;

function git(cwd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('git', args, { cwd, maxBuffer: 64 * 1024 * 1024, windowsHide: true }, (error, stdout) => (error ? reject(error) : resolve(stdout)));
  });
}

/** Null when the folder is not a Git project with a commit, so the caller cannot tell and must not assume. */
export async function workState(projectPath: string, base: string | null = null): Promise<WorkState | null> {
  try {
    const from = base ?? (await git(projectPath, ['rev-parse', '--verify', 'HEAD'])).trim();
    const [tracked, untracked] = await Promise.all([
      git(projectPath, ['diff', '--name-only', '--no-renames', '--relative', '-z', from, '--']),
      git(projectPath, ['ls-files', '--others', '--exclude-standard', '-z']),
    ]);
    const changed = [...new Set(`${tracked}${untracked}`.split('\0'))]
      .filter((file) => file && !file.startsWith('.kai/'))
      .sort();
    const mark = createHash('sha1');
    for (const file of changed) {
      mark.update(`${file}\0`);
      try {
        const full = path.join(projectPath, file);
        const info = await stat(full);
        if (info.size > HASH_LIMIT) mark.update(`${info.size}:${info.mtimeMs}`);
        else mark.update(await readFile(full));
      } catch {
        mark.update('missing');
      }
      mark.update('\0');
    }
    return { base: from, files: `${changed.length}:${mark.digest('hex')}` };
  } catch {
    return null;
  }
}
