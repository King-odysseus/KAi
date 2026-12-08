import { git } from './checkpoints';

/**
 * Where a project's work can go: nowhere (git was never set up), only into local commits (no remote, so nothing can be
 * pushed), or up to a remote. The standing rules call commit and push mandatory, and a run in a project that cannot
 * push spent its rounds proving that it cannot.
 */
export type PublishingState = 'no-repo' | 'no-remote' | 'remote';

const CACHE_MS = 30_000;
const cache = new Map<string, { at: number; state: PublishingState }>();

export async function publishingState(dir: string, now = Date.now()): Promise<PublishingState> {
  const cached = cache.get(dir);
  if (cached && now - cached.at < CACHE_MS) return cached.state;
  const state = await readState(dir);
  cache.set(dir, { at: now, state });
  return state;
}

async function readState(dir: string): Promise<PublishingState> {
  try {
    // The project's own folder must be the top of the repository: a folder that only sits inside someone else's
    // repository (a parent folder under git) has no repository of its own.
    // An empty prefix means the folder is the top; asked of git rather than compared as paths, which short names and
    // links make unreliable on Windows.
    if ((await git(dir, ['rev-parse', '--show-prefix'])).trim()) return 'no-repo';
  } catch {
    return 'no-repo';
  }
  try {
    return (await git(dir, ['remote'])).trim() ? 'remote' : 'no-remote';
  } catch {
    return 'no-remote';
  }
}

/** True when the person's own words ask for committing, pushing or a repository: then the rules are left as they are. */
export function asksToPublish(prompt: string): boolean {
  return /\b(?:commit|push|github|gitlab|git\s+init|repo(?:sitory)?|remote)\b/i.test(prompt);
}

/** One plain sentence on why this run cannot commit or push, or null when it can. */
export function publishingNote(state: PublishingState): string | null {
  if (state === 'no-repo') return 'This project is not a git repository, so there is nothing to commit to and nothing to push.';
  if (state === 'no-remote') return 'This project has no remote (no GitHub repository), so nothing can be pushed, and its changes are left for the person to commit.';
  return null;
}

/**
 * True for a plan item that is only a commit or a push ("Commit the staged changes", "git push", "Push to GitHub"), or
 * proof that one was refused. Narrow on purpose: an item that merely mentions a commit hook or a commit message format
 * is real work and is not matched.
 */
export function isPublishStep(text: string): boolean {
  const item = text.trim().toLowerCase().replace(/^[^a-z]+/, '');
  return /^(?:(?:then|and|finally)\s+)?(?:git\s+)?(?:stage(?:\s+(?:and|&)\s+|,\s*))?(?:commit|push)(?:es|ed|ing)?\b(?!\s*(?:hook|message|-msg))/.test(item)
    || /^(?:create|make|record)\s+(?:a|the)\s+(?:git\s+)?commit\b/.test(item)
    || /^(?:record|prove|show)\b.*\b(?:commit|push)\b.*\b(?:refus|blocked|not allowed)/.test(item);
}
