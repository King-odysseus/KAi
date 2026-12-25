import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { gitDiffAgainstHead, gitRaw, parseStatus } from './git-tools';

/**
 * What the Architect is shown of the project: exactly what this work changed.
 *
 * The old material was the first 30 files of everything uncommitted, in alphabetical order. In a project with a few
 * hundred of them, mostly browser screenshots, the files the builder had just edited were not in it, and KAI then told
 * the reviewer the builder's true report was false. Here the project is photographed before the work and compared.
 */
export interface TreeSnapshot {
  /** The repository's top folder, which the file names are relative to; the project may be a folder inside it. */
  top: string;
  /** The commit the project was on; null in a repository with no commits. */
  head: string | null;
  /** Every file that differs from that commit, and a hash of what it holds ('' when it is gone). */
  files: Record<string, string>;
  /** When it was taken, for telling whether a file Git ignores was touched since. */
  at: number;
}

export interface TreeChanges {
  /** Files this work changed, without the tools' own droppings. */
  paths: string[];
  /** Their diffs, each starting `--- path`. */
  material: string;
  /** Everything uncommitted now or changed since, unfiltered: what a claim in a report is checked against. */
  known: string[];
}

/** Folders tools write to while they work. Nobody reviews them. */
const TOOL_OUTPUT = /(?:^|\/)(?:\.playwright-mcp|\.pytest_cache|\.ruff_cache|\.mypy_cache|__pycache__|node_modules|\.kai|\.turbo|\.vite)\//;
const MAX_FILES = 60;
const MAX_FILE_DIFF = 6_000;
/** A file this large is told apart by size and time; reading it all for a hash is not worth it. */
const MAX_HASHED = 5 * 1024 * 1024;

async function hashFile(file: string): Promise<string> {
  try {
    const info = await stat(file);
    if (info.size > MAX_HASHED) return `${info.size}:${info.mtimeMs}`;
    return createHash('sha1').update(await readFile(file)).digest('hex');
  } catch {
    return '';
  }
}

/** Null when the folder is not a Git repository: the caller falls back to what it had. */
export async function takeSnapshot(root: string): Promise<TreeSnapshot | null> {
  const at = Date.now();
  let status: string;
  let top: string;
  try {
    top = path.resolve((await gitRaw(root, ['rev-parse', '--show-toplevel'])).trim());
    status = await gitRaw(top, ['status', '--porcelain=v1', '-z', '--untracked-files=all']);
  } catch {
    return null;
  }
  const head = await gitRaw(root, ['rev-parse', '--verify', 'HEAD']).then((text) => text.trim() || null, () => null);
  const files: Record<string, string> = {};
  const changed = parseStatus(status).map((change) => change.path);
  for (let start = 0; start < changed.length; start += 32) {
    await Promise.all(changed.slice(start, start + 32).map(async (file) => { files[file] = await hashFile(path.join(top, file)); }));
  }
  return { top, head, files, at };
}

/** The files that differ between two moments, whether by an edit, a commit or being put back. */
export async function changedBetween(from: TreeSnapshot, now: TreeSnapshot): Promise<string[]> {
  const changed = new Set<string>();
  for (const file of new Set([...Object.keys(from.files), ...Object.keys(now.files)])) {
    if (from.files[file] !== now.files[file]) changed.add(file);
  }
  if (from.head && now.head && from.head !== now.head) {
    const committed = await gitRaw(now.top, ['diff', '--name-only', '-z', from.head, now.head]).catch(() => '');
    for (const file of committed.split('\0').filter(Boolean)) {
      // Committed exactly as it already stood before this work began: not this work's change.
      if (from.files[file] && from.files[file] === await hashFile(path.join(now.top, file))) changed.delete(file);
      else changed.add(file);
    }
  }
  return [...changed].sort();
}

export async function changesSince(root: string, from: TreeSnapshot): Promise<TreeChanges | null> {
  const now = await takeSnapshot(root);
  if (!now) return null;
  const all = await changedBetween(from, now);
  const paths = all.filter((file) => !TOOL_OUTPUT.test(file));
  const parts: string[] = [];
  for (const file of paths.slice(0, MAX_FILES)) {
    const before = file in from.files ? ' (it already had uncommitted changes before this work, so the diff may show those too)' : '';
    const diff = from.head && from.head !== now.head
      ? await gitRaw(now.top, ['diff', '--no-color', from.head, '--', file]).catch(() => '')
      : await gitDiffAgainstHead(now.top, file).catch(() => '');
    parts.push(diff.trim() ? `--- ${file}\n${before ? `${before.trim()}\n` : ''}${diff.slice(0, MAX_FILE_DIFF)}` : `--- ${file} (new or unreadable as a diff)`);
  }
  if (paths.length > MAX_FILES) parts.push(`Also changed, not shown: ${paths.slice(MAX_FILES).join(', ').slice(0, 2_000)}`);
  return { paths, material: parts.join('\n\n'), known: [...new Set([...all, ...Object.keys(now.files)])] };
}

/** Of these files, the ones on disk that were written after `since`: how a file Git ignores is still found. */
export async function touchedSince(root: string, files: readonly string[], since: number): Promise<string[]> {
  const base = path.resolve(root);
  const found = await Promise.all(files.slice(0, 100).map(async (file) => {
    const full = path.resolve(base, file);
    if (full !== base && !full.startsWith(base + path.sep)) return null;
    // A second of slack: some file systems keep coarser times than the clock.
    return stat(full).then((info) => (info.mtimeMs >= since - 1_000 ? file : null), () => null);
  }));
  return found.filter((file): file is string => file !== null);
}
