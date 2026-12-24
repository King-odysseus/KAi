import { createHash } from 'node:crypto';

/**
 * What a run has already read (Y5), so a model that asks for the same unchanged lines again gets a short note instead
 * of the same text a second time. Weak models re-read a file many times in one run; each copy fills the window and
 * brings the next fold closer.
 *
 * The text is always sent again when the file changed, when lines outside what was read are asked for, when the same
 * read is asked for twice in a row (the model may truly have lost it), and after a fold, which drops what was read.
 */

interface Entry {
  hash: string;
  ranges: Array<[number, number]>;
  /** The read number of the last time any of it was sent. */
  at: number;
}

export interface RepeatedRead {
  start: number;
  end: number;
  readsAgo: number;
}

export function contentHash(text: string): string {
  return createHash('sha1').update(text).digest('hex');
}

export class ReadLedger {
  private readonly entries = new Map<string, Entry>();
  private reads = 0;
  private lastStub: string | undefined;
  /** Off for the Lead, which has its own guard against rereading (lead-tool-progress.ts). */
  enabled = true;

  /** The earlier read this one repeats, or null when the text should be sent. Counts the read either way. */
  repeatOf(path: string, hash: string, start: number, end: number): RepeatedRead | null {
    this.reads += 1;
    if (!this.enabled) return null;
    const ask = `${path}:${start}:${end}`;
    const entry = this.entries.get(path);
    const covered = entry && entry.hash === hash && entry.ranges.some(([from, to]) => from <= start && end <= to);
    if (!covered || this.lastStub === ask) {
      this.lastStub = undefined;
      return null;
    }
    this.lastStub = ask;
    return { start, end, readsAgo: this.reads - entry.at };
  }

  /** Notes the text that was sent. A changed file starts its record again. */
  record(path: string, hash: string, start: number, end: number): void {
    const entry = this.entries.get(path);
    if (!entry || entry.hash !== hash) {
      this.entries.set(path, { hash, ranges: [[start, end]], at: this.reads });
      return;
    }
    entry.ranges.push([start, end]);
    entry.at = this.reads;
  }

  /** The version of a file as last read, so a note and the full text of the same lines count as the same read. */
  versionOf(path: string): string | undefined {
    return this.entries.get(path)?.hash;
  }

  /** After a fold: what was read is no longer in the conversation, so everything may be read again. */
  forget(): void {
    this.entries.clear();
    this.lastStub = undefined;
  }

  /** The files read so far, for a note that says what the model has seen. */
  files(): string[] {
    return [...this.entries.keys()];
  }
}

export function repeatedReadNote(path: string, repeat: RepeatedRead): string {
  return `You already read lines ${repeat.start}-${repeat.end} of ${path} earlier in this run (${repeat.readsAgo} read${repeat.readsAgo === 1 ? '' : 's'} ago) and the file has not changed since, so the text is not sent again. Use what you read. If you no longer have it, ask for the same lines again and they will be sent in full; ask for other lines if you need more.`;
}
