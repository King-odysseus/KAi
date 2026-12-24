import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DesktopProjectToolRuntime } from '../apps/desktop/src/main/project-tools';
import { ReadLedger } from '../apps/desktop/src/main/read-ledger';

describe('the read ledger', () => {
  it('notes a repeat of unchanged lines that were already sent, and nothing else', () => {
    const ledger = new ReadLedger();
    expect(ledger.repeatOf('a.ts', 'h1', 1, 50)).toBeNull();
    ledger.record('a.ts', 'h1', 1, 50);
    expect(ledger.repeatOf('a.ts', 'h1', 10, 20)).toMatchObject({ start: 10, end: 20, readsAgo: 1 });
    expect(ledger.repeatOf('a.ts', 'h1', 40, 60)).toBeNull();
    expect(ledger.repeatOf('a.ts', 'h2', 1, 50)).toBeNull();
  });

  it('sends the text when the same read is asked for twice in a row', () => {
    const ledger = new ReadLedger();
    ledger.repeatOf('a.ts', 'h', 1, 10);
    ledger.record('a.ts', 'h', 1, 10);
    expect(ledger.repeatOf('a.ts', 'h', 1, 10)).not.toBeNull();
    expect(ledger.repeatOf('a.ts', 'h', 1, 10)).toBeNull();
  });

  it('starts again after a fold', () => {
    const ledger = new ReadLedger();
    ledger.repeatOf('a.ts', 'h', 1, 10);
    ledger.record('a.ts', 'h', 1, 10);
    ledger.forget();
    expect(ledger.repeatOf('a.ts', 'h', 1, 10)).toBeNull();
  });
});

describe('read_file with the ledger', () => {
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'kai-reads-'));
    await writeFile(path.join(root, 'notes.txt'), 'one\ntwo\nthree\n');
  });
  afterEach(async () => { await rm(root, { recursive: true, force: true }); });

  const read = async (runtime: DesktopProjectToolRuntime) => (await runtime.execute('read_file', { path: 'notes.txt' })).output as { text: string; unchanged?: boolean; note?: string };

  it('sends a note for an unchanged repeat and the full text once the file changes', async () => {
    const runtime = new DesktopProjectToolRuntime(root);
    expect((await read(runtime)).text).toContain('1: one');
    const repeat = await read(runtime);
    expect(repeat).toMatchObject({ text: '', unchanged: true });
    expect(repeat.note).toContain('has not changed');
    await writeFile(path.join(root, 'notes.txt'), 'one\nTWO\nthree\n');
    expect((await read(runtime)).text).toContain('2: TWO');
  });

  it('sends the full text on the second ask in a row', async () => {
    const runtime = new DesktopProjectToolRuntime(root);
    await read(runtime);
    await read(runtime);
    expect((await read(runtime)).text).toContain('3: three');
  });
});
