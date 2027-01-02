import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { BuildGuard } from '../apps/desktop/src/main/build-guard';
import { buildCommandRisk, headCommit, itsOwnGitPermission, pushBlockEnv, startBuildBranch, unsavedExisting } from '../apps/desktop/src/main/build-safety';

const execFileAsync = promisify(execFile);
const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true, maxRetries: 5 })));
});

// Real Git commands, which outrun the 5 s default when the whole suite is running.
describe('desktop build command safety', { timeout: 30_000 }, () => {
  it.each([
    'git commit -am done', 'git -C repo push origin main', 'git -c user.name=x commit -m x', 'git --no-pager push',
    'git checkout main', 'git switch other', 'git checkout -- file.ts', 'git restore file.ts', 'git branch -D old',
    'git remote add origin x', 'git config user.name x', 'gh pr create', 'npm run deploy', 'pnpm publish',
    'C:\\Tools\\vercel.exe deploy', 'firebase deploy', 'aws cloudformation deploy --template x', 'docker push name',
    'kubectl apply -f x', 'terraform destroy', 'node scripts/brain-sync.js sync',
    'echo ok && git push', 'cd project && (git -C . commit -m x)', 'cmd /c "git push"',
    'powershell -Command "git commit -m x"', 'rm -rf build && git push', 'GIT_SSH=x git push', 'sudo git push', 'bash -c "git commit -m x"',
    'echo "$(git push)"', '(cd project && git commit -m x)', 'git pull', 'git tag v1', 'git stash', 'railway up', 'vercel --prod', 'npx vercel',
    'npm version patch', 'yarn deploy', "git -c alias.ship='!git push' ship", 'git symbolic-ref HEAD refs/heads/main', 'gh api -X POST repos/x/y/pulls', 'git branch feature',
  ])('forbids %s', (command) => {
    expect(buildCommandRisk(command)?.kind).toBe('forbidden');
  });

  it.each(['rm -rf build', 'Remove-Item -Recurse folder', 'del /s folder', 'rmdir /s folder', 'format D:', 'dropdb sample', 'npm run reset-db', 'taskkill /IM app.exe', 'rm -r build', 'npx prisma migrate reset', 'powershell -EncodedCommand AAAA', 'Stop-Process -Name node', 'git ship', 'git reflog expire --all'])('marks %s destructive', (command) => {
    expect(buildCommandRisk(command)?.kind).toBe('destructive');
  });

  it.each(['rm -rf .next', 'rm -rf ./.next && npm run dev', 'rm -rf apps/web/.next', 'Remove-Item -Recurse -Force .next', 'rm -rf node_modules/.cache', 'rimraf dist'])('lets a build clear a cache or output folder: %s', (command) => {
    expect(buildCommandRisk(command)).toBeNull();
  });

  it.each(['rm -rf .next src', 'rm -rf .next/../src', 'rm -rf /.next', 'rm -rf ~/.cache', 'rm -rf *', 'rm -rf .git', 'rm -rf node_modules', 'rm -rf .next*'])('still refuses a delete that goes past one: %s', (command) => {
    expect(buildCommandRisk(command)?.kind).toBe('destructive');
  });

  it.each(['git status --short', 'git diff --check', 'git log -5', 'git show HEAD', 'git branch --list', 'git rev-parse HEAD', 'git ls-files', 'git blame file.ts', 'npm test', 'npm run build', 'tsc --noEmit', 'echo "git push"', 'grep "rm -rf" file.txt', 'git stash list', 'git remote -v', 'git config --get user.name', 'git tag', 'git branch -a', 'rm notes.tmp', 'npm run format', 'node scripts\\build.js', 'gh pr view 3', 'gh api repos/x/y'])('allows %s', (command) => {
    expect(buildCommandRisk(command)).toBeNull();
  });

  it.each(['git update-index --refresh', 'git update-index -q --refresh', 'git update-index --really-refresh', 'git update-index -q --really-refresh', 'git -C repo update-index --refresh'])('allows a refresh of what Git cached: %s', (command) => {
    expect(buildCommandRisk(command)).toBeNull();
  });

  it.each(['git update-index --assume-unchanged a.js', 'git update-index --skip-worktree a.js', 'git update-index --remove a.js', 'git update-index --refresh --assume-unchanged a.js', 'git update-index', 'git update-index -q', 'git update-index --force-remove a.js', 'git update-index --cacheinfo 100644,abc,a.js', 'git update-index --refresh a.js'])('refuses an update-index that is not a refresh: %s', (command) => {
    expect(buildCommandRisk(command)?.kind).toBe('destructive');
    expect(buildCommandRisk(command)?.reason).toContain('only `git update-index --refresh` is allowed');
  });

  it.each([
    'git commit -m "Ledger page"', 'git commit -am done', 'git add -A && git commit -m done', 'git -C repo commit -m done',
    'npm test && git commit -m done', 'GIT_DIR=x git commit -m done',
  ] as const)('admits the commit a run on its own may make: %s', (command) => {
    expect(itsOwnGitPermission(command)).toBe('commit');
  });

  it.each([
    'git push', 'git push origin main', 'git push --set-upstream origin main', 'git -C repo push origin main',
    'git add -A && git commit -m done && git push origin main',
  ] as const)('admits the push a run on its own may make: %s', (command) => {
    expect(itsOwnGitPermission(command)).toBe('push');
  });

  it.each([
    'npm test', 'git status', 'echo ok',
    'git push --force', 'git push --force-with-lease', 'git push -f origin main', 'git push --delete origin old',
    'git push --mirror', 'git push origin :main', 'git push origin +main', 'git push origin HEAD:refs/heads/main',
    'git -c alias.own=!git push push', 'git reset --hard', 'git rebase -i HEAD~3', 'git merge main',
    'git commit -m done && git reset --hard', 'powershell -Command "git commit -m x"', 'git push origin main && git push --delete origin old',
  ] as const)('admits nothing beyond the plain forms: %s', (command) => {
    expect(itsOwnGitPermission(command)).toBeNull();
  });

  it('leaves Git unable to push to another computer, even from inside a script', async () => {
    const root = await repository();
    await git(root, ['remote', 'add', 'origin', 'https://example.invalid/repo.git']);
    await git(root, ['remote', 'add', 'second', 'git@example.invalid:team/repo.git']);
    const env = { ...process.env, ...pushBlockEnv() };
    for (const remote of ['origin', 'second']) {
      const { stdout } = await execFileAsync('git', ['remote', 'get-url', '--push', remote], { cwd: root, env });
      expect(stdout.trim().startsWith('kai-build-blocked://')).toBe(true);
    }
    // Fetching still goes to the real address.
    const { stdout } = await execFileAsync('git', ['remote', 'get-url', 'origin'], { cwd: root, env });
    expect(stdout.trim()).toBe('https://example.invalid/repo.git');
    await expect(execFileAsync('git', ['push', 'origin', 'main'], { cwd: root, env })).rejects.toThrow(/kai-build-blocked/);
    expect(pushBlockEnv({ GIT_CONFIG_COUNT: '2' }).GIT_CONFIG_KEY_2).toContain('pushInsteadOf');
  });

  it('knows which existing files no saved copy would hold', async () => {
    const root = await repository();
    await fs.writeFile(path.join(root, '.gitignore'), '.env\n');
    await fs.writeFile(path.join(root, '.env'), 'SECRET=1\n');
    expect(await unsavedExisting(root, ['.env', 'tracked.txt', 'new.txt', '../outside'])).toEqual(['.env']);
    const plain = await temporaryDirectory();
    await fs.mkdir(path.join(plain, 'dist'));
    await fs.writeFile(path.join(plain, 'dist', 'a.js'), 'x');
    await fs.writeFile(path.join(plain, 'b.js'), 'x');
    expect(await unsavedExisting(plain, ['dist/a.js', 'b.js'])).toEqual(['dist/a.js']);
    const guard = new BuildGuard();
    guard.set('alone', { unattended: true, checkCommand: '' });
    expect((await guard.judgeFiles('alone', 'write_file', { path: '.env' }, root))?.decision).toBe('deny');
    guard.set('alone', { unattended: false, checkCommand: '' });
    expect((await guard.judgeFiles('alone', 'delete_file', { path: '.env' }, root))?.decision).toBe('ask');
    expect(await guard.judgeFiles('alone', 'write_file', { path: 'tracked.txt' }, root)).toBeNull();
    expect(await guard.judgeFiles('someone-else', 'write_file', { path: '.env' }, root)).toBeNull();
  });

  it('creates a unique build branch from HEAD and preserves uncommitted changes', async () => {
    const root = await repository();
    await fs.writeFile(path.join(root, 'tracked.txt'), 'uncommitted\n');
    const started = await startBuildBranch(root, 'Fix login / flow');
    expect(started).toMatchObject({ branch: 'kai/build-fix-login-flow', previous: 'main' });
    expect(await git(root, ['branch', '--show-current'])).toBe('kai/build-fix-login-flow');
    expect(await fs.readFile(path.join(root, 'tracked.txt'), 'utf8')).toBe('uncommitted\n');
    const again = await startBuildBranch(root, 'different');
    expect(again).toMatchObject({ branch: 'kai/build-fix-login-flow', previous: 'kai/build-fix-login-flow' });
  });

  it('chooses a free suffix when the requested build branch already exists', async () => {
    const root = await repository();
    await git(root, ['branch', 'kai/build-task']);
    await expect(startBuildBranch(root, 'task')).resolves.toMatchObject({ branch: 'kai/build-task-2', previous: 'main' });
  });

  it('reports missing repositories and detached HEAD without changing branches', async () => {
    const root = await temporaryDirectory();
    await expect(startBuildBranch(root, 'task')).resolves.toMatchObject({ branch: null, previous: null, note: expect.any(String) });
    const repositoryRoot = await repository();
    const commit = await headCommit(repositoryRoot);
    await git(repositoryRoot, ['checkout', '--detach', commit]);
    await expect(startBuildBranch(repositoryRoot, 'task')).resolves.toMatchObject({ branch: null, previous: null, note: expect.stringContaining('detached') });
    expect(await git(repositoryRoot, ['branch', '--show-current'])).toBe('');
  });

  it('declines to switch during an in-progress merge and returns the current commit', async () => {
    const root = await repository();
    const commit = await headCommit(root);
    await fs.writeFile(path.join(root, '.git', 'MERGE_HEAD'), `${commit}\n`);
    await expect(startBuildBranch(root, 'task')).resolves.toMatchObject({ branch: null, previous: 'main', note: expect.stringContaining('merge or rebase') });
    expect(await git(root, ['branch', '--show-current'])).toBe('main');
    expect(await headCommit(root)).toBe(commit);
    await fs.rm(path.join(root, '.git', 'MERGE_HEAD'));
    expect(await headCommit(await temporaryDirectory())).toBeNull();
  });

  it('does not run checkout hooks when creating a build branch', async () => {
    const root = await repository();
    const hooks = path.join(root, '.git', 'hooks');
    const marker = path.join(root, 'hook-ran');
    await fs.writeFile(path.join(hooks, 'post-checkout'), `#!/bin/sh\nprintf ran > "${marker}"\n`, { mode: 0o755 });
    await startBuildBranch(root, 'hook-check');
    await expect(fs.access(marker)).rejects.toThrow();
  });
});

async function temporaryDirectory(): Promise<string> {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'kai-build-safety-'));
  directories.push(directory);
  return directory;
}

async function repository(): Promise<string> {
  const root = await temporaryDirectory();
  await git(root, ['init', '--initial-branch=main']);
  await git(root, ['config', 'user.name', 'KAI Test']);
  await git(root, ['config', 'user.email', 'kai-test@example.invalid']);
  await fs.writeFile(path.join(root, 'tracked.txt'), 'initial\n');
  await git(root, ['add', 'tracked.txt']);
  await git(root, ['commit', '-m', 'initial']);
  return root;
}

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
  return stdout.trim();
}
