import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  COMMIT_WITHOUT_PUSH,
  compactRules,
  NOT_THIS_RUN,
  withBuildException,
  withCrewException,
  withItsOwnException,
  withNoRemoteException,
  withoutCommitStep,
} from '../apps/desktop/src/main/execution-rules';
import { asksToPublish, isPublishStep, ON_ITS_OWN_NO_REMOTE_NOTE, ON_ITS_OWN_NOTE, publishingNote, publishingNoteForRun, publishingState } from '../apps/desktop/src/main/publishing-state';
import { nothingLeftMessage, noPublishLine, planPrompt, readyToCommit, reviewPrompt } from '../apps/desktop/src/main/architect-loop';
import { planPrompt as crewPlanPrompt } from '../apps/desktop/src/main/crew-prompts';

const bundledRulesPath = path.resolve('apps/desktop/resources/agent-rules/Cognitive1-Rules.md');

describe('commit rules for runs that cannot commit', () => {
  it('replaces the mandatory commit rule in place, not with a note at the end', async () => {
    const rules = await fs.readFile(bundledRulesPath, 'utf8');
    expect(rules).toMatch(/ALWAYS commit and push before session end/);
    for (const rewritten of [withBuildException(rules), withCrewException(rules), withNoRemoteException(rules, 'no-repo'), withNoRemoteException(rules, 'no-remote')]) {
      expect(rewritten).not.toMatch(/ALWAYS commit and push/);
      expect(rewritten).not.toMatch(/\*\*Commit and push\*\*/);
      expect(rewritten).not.toMatch(/Required before every session end/);
      expect(rewritten).not.toMatch(/^git push$/m);
      expect(rewritten).toMatch(/30\. \*\*Do not commit or push in this run\.\*\*/);
      // The rules around it are untouched.
      expect(rewritten).toMatch(/31\. \*\*One logical change per commit\*\*/);
      expect(rewritten).toMatch(/## Agent-Specific Rules/);
    }
  });

  it('matches the commit rule by its wording, whatever number the person gave it', () => {
    const rules = '## Rules\n\n4. **Commit and push often.** Always.\n5. **Be kind.**\n';
    const rewritten = withoutCommitStep(rules, NOT_THIS_RUN);
    expect(rewritten).toContain('4. **Do not commit or push in this run.**');
    expect(rewritten).toContain('5. **Be kind.**');
  });

  it('keeps local commits, without the push, for a Crew that commits in a project with no remote', async () => {
    const rules = await fs.readFile(bundledRulesPath, 'utf8');
    const rewritten = withNoRemoteException(rules, 'no-remote', true);
    expect(rewritten).toContain(`30. **Commit, but do not push.** ${COMMIT_WITHOUT_PUSH}`);
    expect(rewritten).toMatch(/git commit -m/);
    expect(rewritten).not.toMatch(/^git push$/m);
    // With no repository at all there is nothing to commit to, even for that Crew.
    expect(withNoRemoteException(rules, 'no-repo', true)).toMatch(/Do not run git init, git add, git commit or git push/);
  });

  it('offers to set up the repository once instead of chasing it', () => {
    expect(withNoRemoteException('## Rules\n', 'no-remote')).toMatch(/ask whether the person wants one created/);
    expect(withNoRemoteException('## Rules\n', 'no-repo')).toMatch(/ask whether the person wants KAI to set up a repository/);
  });

  it('carries the rewrite into the short form local models get', async () => {
    const compact = compactRules(withNoRemoteException(await fs.readFile(bundledRulesPath, 'utf8'), 'no-repo'));
    expect(compact).not.toMatch(/ALWAYS commit and push/);
    expect(compact).toMatch(/Exception for projects without a remote/);
  });

  it('replaces the commit rule in place for a run on its own', async () => {
    const rules = await fs.readFile(bundledRulesPath, 'utf8');
    const rewritten = withItsOwnException(rules);
    expect(rewritten).not.toMatch(/ALWAYS commit and push/);
    expect(rewritten).toMatch(/30\. \*\*Do not commit or push in this run\.\*\*/);
    expect(rewritten).toMatch(/## Exception for runs on their own/);
    expect(rewritten).toMatch(/31\. \*\*One logical change per commit\*\*/);
    // A local model's short form keeps the exception, so the rule does not come back.
    expect(compactRules(rewritten)).not.toMatch(/ALWAYS commit and push/);
    expect(compactRules(rewritten)).toMatch(/Exception for runs on their own/);
  });
});

describe('publishing state', () => {
  const git = (cwd: string, ...args: string[]): void => { execFileSync('git', args, { cwd, stdio: 'ignore' }); };

  it('tells a folder never put under git, one with no remote, and one with a remote apart', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'kai-publishing-'));
    try {
      const plain = path.join(root, 'plain');
      const local = path.join(root, 'local');
      const remote = path.join(root, 'remote');
      await Promise.all([fs.mkdir(plain), fs.mkdir(local), fs.mkdir(remote)]);
      git(local, 'init', '-q');
      git(remote, 'init', '-q');
      git(remote, 'remote', 'add', 'origin', 'https://example.invalid/repo.git');
      expect(await publishingState(plain, 1)).toBe('no-repo');
      expect(await publishingState(local, 1)).toBe('no-remote');
      expect(await publishingState(remote, 1)).toBe('remote');
      // A folder inside another repository has none of its own.
      const nested = path.join(local, 'app');
      await fs.mkdir(nested);
      expect(await publishingState(nested, 1)).toBe('no-repo');
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it('names why, or nothing when the project can push', () => {
    expect(publishingNote('no-repo')).toMatch(/not a git repository/);
    expect(publishingNote('no-remote')).toMatch(/no remote/);
    expect(publishingNote('remote')).toBeNull();
  });

  it('tells a run on its own what git admits in this project', () => {
    const asked = { task: 'commit this and push it', state: 'remote' as const };
    // On its own in a project with a repository and a remote: the toggle admits the commit and the push, so nothing to say.
    expect(publishingNoteForRun({ ...asked, onItsOwn: true })).toBeNull();
    expect(publishingNoteForRun({ task: 'continue', state: 'remote', onItsOwn: true })).toBeNull();
    // No remote: the run commits locally, and says once that nothing is pushed.
    expect(publishingNoteForRun({ ...asked, state: 'no-remote', onItsOwn: true })).toBe(ON_ITS_OWN_NO_REMOTE_NOTE);
    // No repository: there is nothing to commit to.
    expect(publishingNoteForRun({ ...asked, state: 'no-repo', onItsOwn: true })).toBe(ON_ITS_OWN_NOTE);
    // The same project and request, not on its own: the commit stays in play.
    expect(publishingNoteForRun(asked)).toBeNull();
    // A Crew whose runner commits is not stopped by the conversation's own-run setting.
    expect(publishingNoteForRun({ ...asked, originKind: 'crew', crewCommits: true, onItsOwn: true })).toBeNull();
    // The run kinds that never publish keep their own wording.
    expect(publishingNoteForRun({ ...asked, originKind: 'build' })).toMatch(/build run/);
    expect(publishingNoteForRun({ ...asked, originKind: 'autopilot' })).toMatch(/Autopilot/);
    expect(publishingNoteForRun({ ...asked, originKind: 'crew', crewCommits: false })).toMatch(/Crew's builders do not commit/);
    // And the project's own state still decides when the run could publish.
    expect(publishingNoteForRun({ task: 'continue', state: 'no-remote' })).toMatch(/no remote/);
    expect(publishingNoteForRun({ task: 'continue', state: 'remote' })).toBeNull();
  });

  it('leaves the rules alone when the person asks about committing', () => {
    expect(asksToPublish('commit this and push it')).toBe(true);
    expect(asksToPublish('create a GitHub repo for it')).toBe(true);
    expect(asksToPublish('continue')).toBe(false);
  });

  it('picks out plan items that are only a commit or push', () => {
    for (const item of ['Commit the staged changes', 'git push', 'Push to GitHub', 'Stage and commit the work', '- Commit', 'Record the commit refusal as blocked by policy', 'Create a commit for phase 2']) {
      expect(isPublishStep(item), item).toBe(true);
    }
    for (const item of ['Fix the pre-commit hook', 'Write the commit message format doc', 'Add a push notification', 'Build the ledger page']) {
      expect(isPublishStep(item), item).toBe(false);
    }
  });
});

describe('the Architect when the run cannot commit', () => {
  const note = 'This is a build run, and KAI never commits or pushes in one.';
  const brief = { goal: 'Ledger page built', files: [], avoid: [], doneChecks: ['It renders'] };

  it('is told in the plan and the review, and how to finish', () => {
    const plan = planPrompt('continue', 'Architect', undefined, false, note);
    expect(plan).toContain(note);
    expect(plan).toMatch(/"nothingLeft": true/);
    const review = reviewPrompt(brief, 'continue', '', '', 'Architect', null, false, note);
    expect(review).toMatch(/never send work back because it is not committed/);
    expect(review).toMatch(/only a commit or push is left, approve it/);
    expect(planPrompt('continue', 'Architect')).not.toMatch(/nothingLeft/);
    expect(noPublishLine(note, 'plan')).toMatch(/The person commits/);
  });

  it('closes a finished run on one line for the person', () => {
    expect(readyToCommit(null)).toBe('');
    expect(readyToCommit(note)).toBe(' Ready for you to commit: this is a build run, and KAI never commits or pushes in one.');
    expect(nothingLeftMessage(brief, note)).toMatch(/^Nothing left to build: Ledger page built Ready for you to commit/);
  });

  it('is told the same for a run on its own, and how to finish it', () => {
    const plan = planPrompt('continue', 'Architect', undefined, false, ON_ITS_OWN_NOTE);
    expect(plan).toContain(ON_ITS_OWN_NOTE);
    expect(plan).toMatch(/"nothingLeft": true/);
    expect(nothingLeftMessage(brief, ON_ITS_OWN_NOTE)).toBe(
      `Nothing left to build: Ledger page built Ready for you to commit: ${ON_ITS_OWN_NOTE.charAt(0).toLowerCase()}${ON_ITS_OWN_NOTE.slice(1)}`,
    );
  });
});

describe('the Crew Lead', () => {
  it('does not plan commit tasks when builders do not commit', () => {
    const config = { roles: [], commitWork: false } as unknown as Parameters<typeof crewPlanPrompt>[1];
    expect(crewPlanPrompt('Build it', config, '', { tasks: [] })).toMatch(/Never plan a task, or write a criterion, to commit/);
    expect(crewPlanPrompt('Build it', { ...config, commitWork: true }, '', { tasks: [] })).not.toMatch(/Never plan a task, or write a criterion, to commit/);
  });
});
