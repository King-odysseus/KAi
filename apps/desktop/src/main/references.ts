/**
 * References (O6): other folders and repositories a model may read but not change. They come from your settings and
 * from the project's own `.kai/references.json`; the project's entry wins when both name the same reference. A git
 * reference is cloned shallow into KAI's data folder the first time it is listed with `prepare`, and read from there.
 */
import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { referenceEntrySchema, type ReferenceEntry, type ReferenceInfo } from '@kai/contracts';

export const PROJECT_REFERENCES_FILE = path.join('.kai', 'references.json');
const CLONE_TIMEOUT_MS = 120_000;

/** What the tool runtime needs: a name to put before a path, and the folder it reads. */
export interface ReferenceRoot {
  name: string;
  root: string;
}

/** The project's own list. A missing or unreadable file is no list; an entry that does not parse is left out. */
export async function readProjectReferences(projectRoot: string): Promise<ReferenceEntry[]> {
  let raw: unknown;
  try {
    raw = JSON.parse(await fs.readFile(path.join(projectRoot, PROJECT_REFERENCES_FILE), 'utf8'));
  } catch {
    return [];
  }
  const list = Array.isArray(raw) ? raw : z.object({ references: z.array(z.unknown()) }).safeParse(raw).data?.references ?? [];
  return list.flatMap((item) => {
    const parsed = referenceEntrySchema.safeParse(item);
    return parsed.success ? [parsed.data] : [];
  });
}

export function mergeReferences(fromSettings: readonly ReferenceEntry[], fromProject: readonly ReferenceEntry[]): Array<ReferenceEntry & { source: ReferenceInfo['source'] }> {
  const merged = new Map<string, ReferenceEntry & { source: ReferenceInfo['source'] }>();
  for (const entry of fromSettings) merged.set(entry.name.toLowerCase(), { ...entry, source: 'settings' });
  for (const entry of fromProject) merged.set(entry.name.toLowerCase(), { ...entry, source: 'project' });
  return [...merged.values()];
}

/** Where a git reference lives once cloned. The name is already path-safe (REFERENCE_NAME). */
export function cloneFolder(dataDir: string, name: string): string {
  return path.join(dataDir, 'references', name.toLowerCase());
}

export type CloneRunner = (url: string, folder: string) => Promise<void>;

/** `git clone --depth 1`, with `--` so an address can never be read as an option. */
export const gitShallowClone: CloneRunner = async (url, folder) => {
  await fs.mkdir(path.dirname(folder), { recursive: true });
  await new Promise<void>((resolve, reject) => {
    execFile('git', ['clone', '--depth', '1', '--', url, folder], { timeout: CLONE_TIMEOUT_MS, windowsHide: true }, (error, _stdout, stderr) => {
      if (error) reject(new Error((stderr || error.message).trim().split(/\r?\n/).at(-1) || 'git clone failed'));
      else resolve();
    });
  });
};

async function isFolder(target: string): Promise<boolean> {
  return fs.stat(target).then((stat) => stat.isDirectory(), () => false);
}

export async function resolveReferences(options: {
  settings: readonly ReferenceEntry[];
  projectRoot?: string;
  dataDir: string;
  prepare?: boolean;
  clone?: CloneRunner;
}): Promise<ReferenceInfo[]> {
  const fromProject = options.projectRoot ? await readProjectReferences(options.projectRoot) : [];
  const entries = mergeReferences(options.settings, fromProject);
  const clone = options.clone ?? gitShallowClone;
  const resolved: ReferenceInfo[] = [];
  for (const entry of entries) {
    const base = { name: entry.name, description: entry.description, source: entry.source };
    if (entry.path) {
      const target = path.resolve(options.projectRoot ?? process.cwd(), entry.path);
      const real = await fs.realpath(target).catch(() => null);
      const usable = real !== null && await isFolder(real);
      resolved.push({ ...base, kind: 'folder', location: entry.path, root: usable ? real : null, ...(usable ? {} : { problem: 'This folder is not on this computer.' }) });
      continue;
    }
    const url = entry.gitUrl!;
    const folder = cloneFolder(options.dataDir, entry.name);
    let problem: string | undefined;
    if (!(await isFolder(folder))) {
      if (options.prepare) {
        try { await clone(url, folder); } catch (error) { problem = `The clone failed: ${error instanceof Error ? error.message : String(error)}`; }
      } else {
        problem = 'Not cloned yet: it is cloned the next time references are listed in the composer.';
      }
    }
    const ready = !problem && await isFolder(folder);
    resolved.push({ ...base, kind: 'git', location: url, root: ready ? await fs.realpath(folder) : null, ...(ready ? {} : { problem: problem ?? 'The clone is missing.' }) });
  }
  return resolved;
}

export function referenceRoots(references: readonly ReferenceInfo[]): ReferenceRoot[] {
  return references.flatMap((reference) => (reference.root ? [{ name: reference.name, root: reference.root }] : []));
}

/** The words a run gets for a reference chip: what it is and how to read inside it. */
export function referenceNote(name: string, description: string | undefined, readable: boolean, root?: string): string {
  const what = description?.trim() || 'A reference you named.';
  if (!readable) return `### Reference @${name}\n${what} It is not available on this computer right now, so do not try to read it.`;
  const folder = root ? ` With any other tool it is the folder ${root}.` : '';
  return `### Reference @${name}\n${what} Read it with read_file, search_files or list_files using paths that start with @${name}/ (for example list_files with path @${name}).${folder} It is read-only: never edit it, and make your changes in the project.`;
}
