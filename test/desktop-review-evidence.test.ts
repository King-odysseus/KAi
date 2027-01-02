import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { changesSince, takeSnapshot, touchedSince } from '../apps/desktop/src/main/review-evidence';

let root = '';
const git = (...args: string[]): string => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'core.autocrlf=false', ...args], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
const write = (file: string, text: string): void => {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  writeFileSync(path.join(root, file), text);
};

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'kai-evidence-'));
  git('init', '-q');
  write('src/a.ts', 'one\n');
  write('.gitignore', '.secret/\n');
  git('add', '.');
  git('commit', '-qm', 'start');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

// Real Git commands, which can outrun the 5 s default.
describe('what a review is shown', { timeout: 30_000 }, () => {
  it('finds the one file this work changed among dozens that were there before', async () => {
    for (let n = 0; n < 45; n += 1) write(`a-old/${String(n).padStart(2, '0')}.txt`, 'old\n');
    const from = (await takeSnapshot(root))!;
    write('.playwright-mcp/page.yml', 'noise\n');
    write('zz/last.ts', 'mine\n');
    const changes = (await changesSince(root, from))!;
    expect(changes.paths).toEqual(['zz/last.ts']);
    expect(changes.material).toContain('mine');
    expect(changes.known).toContain('a-old/44.txt');
  });

  it('sees work that was committed, and work put back', async () => {
    write('src/a.ts', 'dirty\n');
    const from = (await takeSnapshot(root))!;
    git('checkout', '--', 'src/a.ts');
    write('src/b.ts', 'new\n');
    git('add', 'src/b.ts');
    git('commit', '-qm', 'work');
    const changes = (await changesSince(root, from))!;
    expect(changes.paths).toEqual(['src/a.ts', 'src/b.ts']);
    expect(changes.material).toContain('+new');
  });

  it('works for a project that is a folder inside its repository', async () => {
    const inside = path.join(root, 'src');
    const from = (await takeSnapshot(inside))!;
    write('src/a.ts', 'two\n');
    const changes = (await changesSince(inside, from))!;
    expect(changes.paths).toEqual(['src/a.ts']);
    expect(changes.material).toContain('+two');
  });

  it('finds a written file that Git ignores, and never looks outside the project', async () => {
    const since = Date.now();
    write('.secret/notes.md', 'x\n');
    expect(await touchedSince(root, ['.secret/notes.md', 'gone.ts', '../outside.ts'], since)).toEqual(['.secret/notes.md']);
  });
});
