import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { CheckpointRecord, WriterTaskKind, WriterTaskView } from '@kai/contracts';
import { samePoint } from './architect-ledger';

/** One hand-off as it is kept: what the window shows, plus what undoing it needs. */
export interface WriterTaskRecord extends Omit<WriterTaskView, 'canUndo'> {
  conversationId: string;
  /** The first hand-off of a chain of corrections. */
  rootId: string;
  root: string;
  /** The project just before the writer started, untracked files included. */
  before?: CheckpointRecord;
  /** What each of its files held when it finished (a hash, or null when it was deleted), to notice later edits. */
  after: Record<string, string | null>;
}

export interface WriterNote { id: string; text: string; count: number; at: string; forgotten?: boolean }
export interface WriterOutcome { task: string; writer: string; kind: WriterTaskKind; right: boolean; at: string }
export interface WriterMemory { tasks: WriterTaskRecord[]; notes: WriterNote[]; outcomes: WriterOutcome[] }

const MAX_TASKS = 60;
const MAX_NOTES = 40;
const MAX_OUTCOMES = 200;
/** A correction becomes a standing instruction once it has been made this often. */
export const REPEATED_MISTAKE = 2;
const MAX_STANDING_NOTES = 8;
/** Finished tasks of one kind needed before KAI says anything about how that kind goes. */
export const ENOUGH_OUTCOMES = 4;

const empty = (): WriterMemory => ({ tasks: [], notes: [], outcomes: [] });

/** The same correction again counts up; a new one is only remembered. A note the person removed stays removed. */
export function noteMistake(memory: WriterMemory, text: string, at: string): void {
  const said = text.trim().slice(0, 300);
  if (!said) return;
  const known = memory.notes.find((note) => samePoint(note.text, said));
  if (known) { known.count += 1; known.at = at; return; }
  memory.notes.push({ id: `note_${randomUUID().slice(0, 8)}`, text: said, count: 1, at });
  if (memory.notes.length > MAX_NOTES) memory.notes.splice(0, memory.notes.length - MAX_NOTES);
}

export function standingNotes(memory: WriterMemory): WriterNote[] {
  return memory.notes.filter((note) => note.count >= REPEATED_MISTAKE && !note.forgotten)
    .sort((left, right) => right.count - left.count).slice(0, MAX_STANDING_NOTES);
}

export const KIND_WORDS: Record<WriterTaskKind, string> = {
  screen: 'screens and styling', logic: 'app logic', data: 'data and storage', tests: 'tests',
  refactor: 'tidying existing code', fix: 'bug fixes', config: 'setup and config', docs: 'docs',
};

/** The kinds this writer mostly did not get right the first time here, judged on its latest work only. */
export function weakKinds(memory: WriterMemory, writer: string): Array<{ kind: WriterTaskKind; right: number; total: number }> {
  return (Object.keys(KIND_WORDS) as WriterTaskKind[]).flatMap((kind) => {
    const latest = memory.outcomes.filter((entry) => entry.kind === kind && entry.writer === writer).slice(-10);
    const right = latest.filter((entry) => entry.right).length;
    return latest.length >= ENOUGH_OUTCOMES && right * 2 < latest.length ? [{ kind, right, total: latest.length }] : [];
  });
}

/** One small file per project: recent hand-offs, repeated corrections, and how each kind of work went. */
export class CodeWriterStore {
  private readonly queue = new Map<string, Promise<unknown>>();

  constructor(private readonly directory: string) {}

  private fileFor(projectId: string): string {
    if (!/^[\w.-]+$/.test(projectId)) throw new Error('Invalid project id.');
    return path.join(this.directory, `${projectId}.json`);
  }

  async read(projectId: string): Promise<WriterMemory> {
    await this.queue.get(projectId)?.catch(() => undefined);
    return this.load(projectId);
  }

  private async load(projectId: string): Promise<WriterMemory> {
    try {
      return { ...empty(), ...JSON.parse(await fs.readFile(this.fileFor(projectId), 'utf8')) as Partial<WriterMemory> };
    } catch {
      return empty();
    }
  }

  /** Changes are applied one after another, so two hand-offs finishing together cannot lose each other's record. */
  update<T>(projectId: string, change: (memory: WriterMemory) => T): Promise<T> {
    const previous = this.queue.get(projectId) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(async () => {
      const memory = await this.load(projectId);
      const result = change(memory);
      memory.tasks = memory.tasks.slice(-MAX_TASKS);
      memory.outcomes = memory.outcomes.slice(-MAX_OUTCOMES);
      await fs.mkdir(this.directory, { recursive: true });
      const target = this.fileFor(projectId);
      await fs.writeFile(`${target}.tmp`, JSON.stringify(memory), 'utf8');
      await fs.rename(`${target}.tmp`, target);
      return result;
    });
    this.queue.set(projectId, next);
    return next;
  }
}
