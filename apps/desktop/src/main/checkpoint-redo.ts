import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

/**
 * Redo for "Undo to here" (O2 + U7). Undoing a turn puts its files back as they were before it; this keeps what the
 * undo replaced, so the person can change their mind. Redo refuses when a file changed after the undo, since writing
 * the old copy back would throw that change away without a word.
 */

const MAX_FILE_BYTES = 2 * 1024 * 1024;

interface SavedFile {
  path: string;
  /** The file as the undo found it; null when it did not exist. */
  before: Buffer | null;
  /** A digest of the file as the undo left it, to notice a change made since. */
  after: string;
}

export interface RedoSnapshot {
  root: string;
  files: SavedFile[];
  /** Whatever the caller needs to put back with the files (the turn's change list). */
  extra?: unknown;
}

function digest(data: Buffer | null | undefined): string {
  return data === null ? 'absent' : data === undefined ? 'unreadable' : createHash('sha1').update(data).digest('hex');
}

/** The file's bytes, null when it does not exist, undefined when it exists but is not kept (too large, not a file). */
async function readOrNull(file: string): Promise<Buffer | null | undefined> {
  let stat;
  try {
    stat = await fs.stat(file);
  } catch {
    return null;
  }
  if (!stat.isFile() || stat.size > MAX_FILE_BYTES) return undefined;
  return fs.readFile(file).catch(() => undefined);
}

function inside(root: string, relative: string): string {
  const target = path.resolve(root, relative);
  const back = path.relative(root, target);
  if (back.startsWith('..') || path.isAbsolute(back)) throw new Error(`${relative} is outside the project.`);
  return target;
}

export class CheckpointRedo {
  private readonly snapshots = new Map<string, RedoSnapshot>();

  /** Reads the files an undo is about to replace. Call `undone` once the undo has run. */
  async before(root: string, paths: readonly string[]): Promise<Array<{ path: string; before: Buffer | null }>> {
    const unique = [...new Set(paths)];
    const read = await Promise.all(unique.map(async (relative) => ({ path: relative, before: await readOrNull(inside(root, relative)) })));
    // A file too large to keep is left out of the redo rather than being written back empty or deleted.
    return read.filter((file): file is { path: string; before: Buffer | null } => file.before !== undefined);
  }

  /** Keeps the snapshot for redo, with each file's state after the undo. */
  async undone(key: string, root: string, saved: Array<{ path: string; before: Buffer | null }>, extra?: unknown): Promise<void> {
    const files = await Promise.all(saved.map(async (file) => ({ ...file, after: digest(await readOrNull(inside(root, file.path))) })));
    this.snapshots.set(key, { root, files, ...(extra !== undefined ? { extra } : {}) });
  }

  has(key: string): boolean {
    return this.snapshots.has(key);
  }

  /** Drops the redo, for when the person moved on (sent a new message). */
  drop(key: string): void {
    this.snapshots.delete(key);
  }

  /** Puts back what the undo replaced. Refuses, changing nothing, when any of those files changed since the undo. */
  async redo(key: string): Promise<{ restored: string[]; deleted: string[]; extra?: unknown }> {
    const snapshot = this.snapshots.get(key);
    if (!snapshot) throw new Error('There is nothing to redo for that turn.');
    const changed: string[] = [];
    for (const file of snapshot.files) {
      if (digest(await readOrNull(inside(snapshot.root, file.path))) !== file.after) changed.push(file.path);
    }
    if (changed.length) {
      throw new Error(`Not redone: ${changed.slice(0, 5).join(', ')}${changed.length > 5 ? ` and ${changed.length - 5} more` : ''} changed after the undo, and redoing would overwrite that.`);
    }
    const restored: string[] = [];
    const deleted: string[] = [];
    for (const file of snapshot.files) {
      const target = inside(snapshot.root, file.path);
      if (file.before === null) {
        await fs.rm(target, { force: true });
        deleted.push(file.path);
      } else {
        await fs.mkdir(path.dirname(target), { recursive: true });
        await fs.writeFile(target, file.before);
        restored.push(file.path);
      }
    }
    this.snapshots.delete(key);
    return { restored, deleted, ...(snapshot.extra !== undefined ? { extra: snapshot.extra } : {}) };
  }
}
