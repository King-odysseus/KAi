import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CheckpointRedo } from '../apps/desktop/src/main/checkpoint-redo';

let root: string;
beforeEach(async () => { root = await mkdtemp(path.join(tmpdir(), 'kai-redo-')); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

/** Stands in for the checkpoint restore: puts a.txt back and removes new.txt, as undoing the turn would. */
async function undoTurn(redo: CheckpointRedo): Promise<void> {
  const saved = await redo.before(root, ['a.txt', 'new.txt']);
  await writeFile(path.join(root, 'a.txt'), 'before the turn\n');
  await rm(path.join(root, 'new.txt'));
  await redo.undone('chat\nturn', root, saved, [{ path: 'a.txt', added: 1, removed: 1 }]);
}

describe('redo after undo to here', () => {
  beforeEach(async () => {
    await writeFile(path.join(root, 'a.txt'), 'after the turn\n');
    await writeFile(path.join(root, 'new.txt'), 'made by the turn\n');
  });

  it('puts back what the undo replaced, with the turn\'s change list', async () => {
    const redo = new CheckpointRedo();
    await undoTurn(redo);
    const result = await redo.redo('chat\nturn');
    expect(result.restored.sort()).toEqual(['a.txt', 'new.txt']);
    expect(result.extra).toEqual([{ path: 'a.txt', added: 1, removed: 1 }]);
    expect(await readFile(path.join(root, 'a.txt'), 'utf8')).toBe('after the turn\n');
    expect(await readFile(path.join(root, 'new.txt'), 'utf8')).toBe('made by the turn\n');
    expect(redo.has('chat\nturn')).toBe(false);
  });

  it('refuses, changing nothing, when a file changed after the undo', async () => {
    const redo = new CheckpointRedo();
    await undoTurn(redo);
    await writeFile(path.join(root, 'a.txt'), 'edited by hand\n');
    await expect(redo.redo('chat\nturn')).rejects.toThrow(/a\.txt changed after the undo/);
    expect(await readFile(path.join(root, 'a.txt'), 'utf8')).toBe('edited by hand\n');
    expect(existsSync(path.join(root, 'new.txt'))).toBe(false);
  });

  it('removes a file the turn deleted only if it is still gone, and has nothing for an unknown turn', async () => {
    const redo = new CheckpointRedo();
    await expect(redo.redo('other')).rejects.toThrow('nothing to redo');
    await rm(path.join(root, 'new.txt'));
    const saved = await redo.before(root, ['new.txt']);
    await writeFile(path.join(root, 'new.txt'), 'restored by the undo\n');
    await redo.undone('k', root, saved);
    const result = await redo.redo('k');
    expect(result.deleted).toEqual(['new.txt']);
    expect(existsSync(path.join(root, 'new.txt'))).toBe(false);
  });

  it('never reaches outside the project', async () => {
    const redo = new CheckpointRedo();
    await expect(redo.before(root, ['../escape.txt'])).rejects.toThrow('outside the project');
  });
});
