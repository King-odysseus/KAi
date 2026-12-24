import { mkdtemp, mkdir, realpath, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { referenceEntrySchema } from '@kai/contracts';
import { cloneFolder, mergeReferences, readProjectReferences, referenceNote, referenceRoots, resolveReferences } from '../apps/desktop/src/main/references';
import { DesktopProjectToolRuntime } from '../apps/desktop/src/main/project-tools';

async function folders() {
  const base = await mkdtemp(path.join(os.tmpdir(), 'kai-ref-'));
  const project = path.join(base, 'project');
  const docs = path.join(base, 'docs');
  const data = path.join(base, 'data');
  await mkdir(path.join(project, '.kai'), { recursive: true });
  await mkdir(path.join(docs, 'guide'), { recursive: true });
  await mkdir(data, { recursive: true });
  await writeFile(path.join(project, 'app.ts'), 'export const app = 1;\n');
  await writeFile(path.join(docs, 'guide', 'colours.md'), '# Colours\nUse the accent for actions.\n');
  return { base, project, docs, data };
}

describe('reference entries', () => {
  it('needs a path-safe name and exactly one of a folder or a git address', () => {
    expect(referenceEntrySchema.safeParse({ name: 'docs', path: '../docs' }).success).toBe(true);
    expect(referenceEntrySchema.safeParse({ name: 'lib', gitUrl: 'https://github.com/org/lib' }).success).toBe(true);
    expect(referenceEntrySchema.safeParse({ name: 'bad name', path: 'x' }).success).toBe(false);
    expect(referenceEntrySchema.safeParse({ name: 'both', path: 'x', gitUrl: 'https://a/b' }).success).toBe(false);
    expect(referenceEntrySchema.safeParse({ name: 'opt', gitUrl: '--upload-pack=evil' }).success).toBe(false);
    expect(referenceEntrySchema.safeParse({ name: 'local', gitUrl: 'file:///etc' }).success).toBe(false);
  });
  it('lets the project override a setting of the same name', () => {
    const merged = mergeReferences([{ name: 'docs', path: 'a', description: 'mine' }], [{ name: 'Docs', path: 'b', description: 'project' }]);
    expect(merged).toEqual([{ name: 'Docs', path: 'b', description: 'project', source: 'project' }]);
  });
});

describe('resolving references', () => {
  it('reads the project file, resolves folders and reports missing ones', async () => {
    const { project, docs, data } = await folders();
    await writeFile(path.join(project, '.kai', 'references.json'), JSON.stringify({ references: [{ name: 'docs', path: '../docs', description: 'Design rules' }, { name: 'broken', path: 'nowhere' }, { name: 'bad name' }] }));
    expect((await readProjectReferences(project)).map((entry) => entry.name)).toEqual(['docs', 'broken']);
    const resolved = await resolveReferences({ settings: [], projectRoot: project, dataDir: data });
    expect(resolved.find((item) => item.name === 'docs')?.root?.toLowerCase()).toBe((await realpath(docs)).toLowerCase());
    expect(resolved.find((item) => item.name === 'broken')).toMatchObject({ root: null, problem: expect.stringContaining('not on this computer') });
    expect(referenceRoots(resolved).map((item) => item.name)).toEqual(['docs']);
  });
  it('clones a git reference only when asked to prepare, into the data folder', async () => {
    const { data } = await folders();
    const calls: string[] = [];
    const clone = async (url: string, folder: string) => { calls.push(url); await mkdir(folder, { recursive: true }); };
    const settings = [{ name: 'Lib', gitUrl: 'https://example.com/lib.git', description: '' }];
    const first = await resolveReferences({ settings, dataDir: data, clone });
    expect(first[0]).toMatchObject({ kind: 'git', root: null });
    expect(calls).toEqual([]);
    const second = await resolveReferences({ settings, dataDir: data, prepare: true, clone });
    expect(calls).toEqual(['https://example.com/lib.git']);
    expect(second[0]?.root?.toLowerCase()).toContain(path.basename(cloneFolder(data, 'Lib')).toLowerCase());
    const failing = await resolveReferences({ settings: [{ name: 'gone', gitUrl: 'https://example.com/gone.git', description: '' }], dataDir: data, prepare: true, clone: async () => { throw new Error('repository not found'); } });
    expect(failing[0]?.problem).toContain('repository not found');
  });
  it('tells the run how to read a reference and that it is read-only', () => {
    expect(referenceNote('docs', 'Design rules', true, '/x/docs')).toMatch(/@docs\/.*\/x\/docs.*read-only/s);
    expect(referenceNote('docs', '', false)).toContain('not available');
  });
});

describe('reading inside a reference with project tools', () => {
  it('reads, lists and searches with @name/ paths and refuses to write there', async () => {
    const { project, docs } = await folders();
    const runtime = new DesktopProjectToolRuntime(project);
    runtime.referenceRoots = [{ name: 'docs', root: docs }];
    const read = await runtime.execute('read_file', { path: '@docs/guide/colours.md' });
    expect(read.ok).toBe(true);
    expect(JSON.stringify(read.output)).toContain('Use the accent');
    const listed = await runtime.execute('list_files', { path: '@docs' });
    expect(JSON.stringify(listed.output)).toContain('@docs/guide/colours.md');
    const found = await runtime.execute('search_files', { query: 'accent', path: '@docs' });
    expect(JSON.stringify(found.output)).toContain('@docs/guide/colours.md');
    const escaped = await runtime.execute('read_file', { path: '@docs/../project/app.ts' });
    expect(escaped.ok).toBe(false);
    const write = await runtime.execute('write_file', { path: '@docs/new.md', content: 'x' });
    expect(write.ok).toBe(false);
    expect(JSON.stringify(write.output)).toMatch(/reference/i);
    const unknown = await runtime.execute('read_file', { path: '@other/x.md' });
    expect(unknown.ok).toBe(false);
  });
});
