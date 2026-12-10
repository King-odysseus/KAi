import type { ConversationOrigin } from '@kai/contracts';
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

/** Why a run on its own in a project with no repository cannot commit: the person's toggle only admits a commit in a repository. */
export const ON_ITS_OWN_NOTE = 'This run is on its own, and the project is not a git repository, so its work is left in the folder for the person to commit.';

/** Why a run on its own in a project with a repository but no remote commits but cannot push. */
export const ON_ITS_OWN_NO_REMOTE_NOTE = 'This run is on its own. The project has a repository, so the run commits its work locally; there is no remote, so nothing is pushed.';

/** Everything the decision needs to know about a run, gathered by its caller. */
export interface PublishingRunFacts {
  /** The conversation's origin, when it has one. */
  originKind?: ConversationOrigin['kind'];
  /** For a Crew whose builders commit: the runner commits for them, so their own commands are not the commit. */
  crewCommits?: boolean;
  /** The conversation is set to run on its own, which refuses commit and push commands. */
  onItsOwn?: boolean;
  /** The person's request: one that asks to commit or push keeps the commit in play, for a run that could make one. */
  task: string;
  state: PublishingState;
}

/**
 * One plain sentence on why a run cannot commit or push, or null when it can: the run kinds that never publish first,
 * then a run on its own (which refuses the commands even when the person asked for one), then the project itself.
 */
export function publishingNoteForRun(facts: PublishingRunFacts): string | null {
  if (facts.originKind === 'build') return 'This is a build run, and KAI never commits or pushes in one.';
  if (facts.originKind === 'autopilot') return 'This is an Autopilot run, which works on this machine only and never commits or pushes.';
  if (facts.originKind === 'crew' && !facts.crewCommits) return "This Crew's builders do not commit; the person commits from the Crew screen.";
  // A Crew set to commit has its runner do it, so its own runs are judged as before. A run on its own may commit in a
  // repository and push with a remote — the person admitted that by turning it on — so only what the project lacks is said.
  if (facts.onItsOwn === true && !(facts.originKind === 'crew' && facts.crewCommits === true)) {
    if (facts.state === 'no-repo') return ON_ITS_OWN_NOTE;
    if (facts.state === 'no-remote') return ON_ITS_OWN_NO_REMOTE_NOTE;
    return null;
  }
  if (asksToPublish(facts.task)) return null;
  // A Crew that commits can still commit locally with no remote; only a project with no repository stops it.
  return facts.crewCommits && facts.state !== 'no-repo' ? null : publishingNote(facts.state);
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
