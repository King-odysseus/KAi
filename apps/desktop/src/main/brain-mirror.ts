import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

/**
 * The second brain. KAI writes to its own C1 daemon and, when a mirror is configured, files the same lesson into
 * another daemon as well — usually the standalone one that commits and pushes its brain on a timer.
 *
 * Mirroring only happens on the way in. Reads, claims, sessions and handoffs stay with the daemon that owns them,
 * because copying that state would leave the two disagreeing about who is working where.
 *
 * This file holds the once-only half: taking the entries a brain already has and filing them into the other one, so
 * switching the mirror on does not leave years of earlier lessons behind. Entries go in through the learn route, so
 * the receiving brain applies its own duplicate and quality rules rather than trusting ours.
 */

export const BRAIN_TYPES = ['bugs', 'decisions', 'gotchas', 'patterns'] as const;
export type BrainType = (typeof BRAIN_TYPES)[number];

export interface BrainEntry {
  type: BrainType;
  /** The heading after the date, without the trailing `-- agent`. */
  title: string;
  agent: string;
  /** The `#tags:` line, comma-separated, when the file has one. */
  tags: string;
  date: string;
  /** Everything under the heading, verbatim. */
  body: string;
  /** The entry's own project, when the body names one. An entry with none is filed without a project. */
  project?: string;
}

const HEADING = /^## \[(\d{4}-\d{2}-\d{2})\]\s*(.+)$/;

/**
 * Reads one of the four learned markdown files. A file that is missing or unreadable is no entries rather than an
 * error: a brain with no decisions yet is normal, and the migration should not stop for it.
 */
export function parseLearnedMarkdown(type: BrainType, markdown: string): BrainEntry[] {
  const entries: BrainEntry[] = [];
  // The daemon writes these files with Windows line endings, and in JavaScript `.` does not match a carriage
  // return, so a heading would never match until the endings are normalised.
  for (const block of markdown.replace(/\r\n?/g, '\n').split(/\n(?=## \[)/)) {
    const lines = block.split('\n');
    const heading = HEADING.exec(lines[0] ?? '');
    if (!heading) continue;
    const rest = heading[2] ?? '';
    // Titles carry the agent after ` -- `; a title is allowed to contain hyphens of its own.
    const split = rest.lastIndexOf(' -- ');
    const title = (split > 0 ? rest.slice(0, split) : rest).trim();
    const agent = split > 0 ? rest.slice(split + 4).trim() : 'unknown';
    if (!title) continue;
    const body = lines.slice(1).join('\n').trim();
    const tagLine = lines.find((line) => line.trim().toLowerCase().startsWith('#tags:'));
    // The project the entry was filed under, which the daemon writes into the body. Reading it here is what keeps
    // a mirrored entry in its own project instead of landing in the other brain as `global`, dated today — where it
    // also picked up the recency boost and started crowding out real recall.
    const projectLine = lines.find((line) => /^project:/i.test(line.trim()));
    entries.push({
      type,
      title,
      agent: agent || 'unknown',
      tags: tagLine ? tagLine.split(':').slice(1).join(':').trim() : '',
      date: heading[1] ?? '',
      body,
      ...(projectLine ? { project: projectLine.split(':').slice(1).join(':').trim() } : {}),
    });
  }
  return entries;
}

export interface MirrorTransport {
  /** Files one entry. Answers true when the receiving brain took it. */
  post(entry: BrainEntry): Promise<boolean>;
  onFailed?: (entry: BrainEntry, reason: string) => void;
}

export interface MirrorOutcome {
  read: number;
  posted: number;
  rejected: number;
  failed: number;
  /** Entries left for the next pass, because this one was full or the mirror stopped taking them. */
  deferred?: number;
}

/** The receiving daemon allows 60 requests a minute from one address; a pass stays well under it. */
export const MAX_POSTS_PER_PASS = 30;
const FAILURES_IN_A_ROW_BEFORE_STOPPING = 3;
/** How long an entry the mirror says it already has is left alone, though its list does not show it. */
const DUPLICATE_SET_ASIDE_MS = 24 * 60 * 60_000;

/** Files entries one at a time, counting what the receiving brain turned away so the caller can report honestly. */
export async function postEntries(entries: readonly BrainEntry[], transport: MirrorTransport, stop: () => boolean = () => false): Promise<MirrorOutcome> {
  const outcome: MirrorOutcome = { read: entries.length, posted: 0, rejected: 0, failed: 0 };
  let failedInARow = 0;
  for (const [index, entry] of entries.entries()) {
    // A mirror that is limiting us, or not answering, says the same to the next entry: leave the rest for later.
    if (stop() || failedInARow >= FAILURES_IN_A_ROW_BEFORE_STOPPING) {
      outcome.deferred = entries.length - index;
      break;
    }
    try {
      if (await transport.post(entry)) outcome.posted += 1;
      else outcome.rejected += 1;
      failedInARow = 0;
    } catch (error) {
      outcome.failed += 1;
      failedInARow += 1;
      transport.onFailed?.(entry, errorReason(error));
    }
  }
  return outcome;
}

/** How often an entry may throw before it is set aside, and for how long. */
const FAILURES_BEFORE_SETTING_ASIDE = 3;
const SET_ASIDE_MS = 6 * 60 * 60_000;

/**
 * Remembers entries whose post threw, so one that cannot get through is not sent on every pass. Kept in memory only,
 * so a restart tries again. Many entries share a title, so each wording is counted by itself.
 */
export class MirrorFailureMemory {
  private readonly failures = new Map<string, { count: number; until: number }>();

  constructor(private readonly now: () => number = Date.now) {}

  shouldSkip(key: string, fingerprint: string): boolean {
    return (this.failures.get(`${key}\n${fingerprint}`)?.until ?? 0) > this.now();
  }

  /** Counts one failure. True when it is now set aside. */
  failed(key: string, fingerprint: string): boolean {
    const count = (this.failures.get(`${key}\n${fingerprint}`)?.count ?? 0) + 1;
    const setAside = count >= FAILURES_BEFORE_SETTING_ASIDE;
    this.failures.set(`${key}\n${fingerprint}`, { count, until: setAside ? this.now() + SET_ASIDE_MS : 0 });
    return setAside;
  }

  setAside(key: string, fingerprint: string, forMs: number): void {
    this.failures.set(`${key}\n${fingerprint}`, { count: 0, until: this.now() + forMs });
  }

  succeeded(key: string, fingerprint: string): void {
    this.failures.delete(`${key}\n${fingerprint}`);
  }
}

function errorReason(error: unknown): string {
  if (error instanceof Error) {
    if (error.name === 'TimeoutError' || error.name === 'AbortError') return 'no answer within 20 seconds';
    const cause = error.cause;
    const causeMessage = cause instanceof Error
      ? cause.message
      : typeof cause === 'string'
        ? cause
        : cause && typeof cause === 'object' && 'message' in cause && typeof cause.message === 'string'
          ? cause.message
          : '';
    return `${error.message}${causeMessage ? ` (cause: ${causeMessage})` : ''}`;
  }
  return String(error);
}

/** A short fingerprint of what an entry says, so a refusal is remembered for this wording and not for the title forever. */
export function entryFingerprint(entry: BrainEntry): string {
  return createHash('sha1').update(`${entry.title}\n${entry.tags}\n${entry.body}`).digest('hex').slice(0, 16);
}

/**
 * What the mirror has already turned away.
 *
 * A refusal is a judgement about the entry's wording (noise, too similar, too short), and it does not change on the
 * next pass. Without a memory the same entries were re-sent every fifteen minutes for ever and refused again each time:
 * a third of the log was that one warning, and the log said nothing else about them after the first. An entry is
 * sent again only when its text changes, because an edited entry is a new question.
 */
export interface RefusalMemory {
  has(key: string, fingerprint: string): boolean;
  add(key: string, fingerprint: string, reason: string): void;
  load?(): Promise<void>;
  save?(): Promise<void>;
}

const MAX_REMEMBERED_REFUSALS = 5_000;

/** Stored in place of a fingerprint when a refusal holds for every wording under a title. */
export const ANY_WORDING = '*';

/** Refusals kept in a small file in the app's data folder, so they survive a restart. */
export class FileRefusalMemory implements RefusalMemory {
  private known = new Map<string, { fingerprint: string; reason: string; at: string }>();
  private loaded = false;
  private dirty = false;

  constructor(private readonly file: string) {}

  async load(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    try {
      const parsed = JSON.parse(await fs.readFile(this.file, 'utf8')) as Record<string, { fingerprint?: unknown; reason?: unknown; at?: unknown }>;
      for (const [key, value] of Object.entries(parsed)) {
        if (typeof value?.fingerprint === 'string') {
          this.known.set(key, { fingerprint: value.fingerprint, reason: typeof value.reason === 'string' ? value.reason : '', at: typeof value.at === 'string' ? value.at : '' });
        }
      }
    } catch {
      // No file yet, or one that cannot be read: start with nothing remembered. Worst case is one more round of refusals.
    }
  }

  has(key: string, fingerprint: string): boolean {
    const known = this.known.get(key)?.fingerprint;
    return known === fingerprint || known === ANY_WORDING;
  }

  add(key: string, fingerprint: string, reason: string): void {
    this.known.set(key, { fingerprint, reason: reason.slice(0, 200), at: new Date().toISOString() });
    this.dirty = true;
  }

  size(): number {
    return this.known.size;
  }

  async save(): Promise<void> {
    if (!this.dirty) return;
    // The oldest go first once the file is large; they are the ones least likely to still be in the brain.
    const entries = [...this.known.entries()].sort((a, b) => a[1].at.localeCompare(b[1].at)).slice(-MAX_REMEMBERED_REFUSALS);
    this.known = new Map(entries);
    try {
      await fs.mkdir(path.dirname(this.file), { recursive: true });
      await fs.writeFile(this.file, `${JSON.stringify(Object.fromEntries(entries), null, 2)}\n`, 'utf8');
      this.dirty = false;
    } catch {
      // Remembering is an optimisation; failing to write it must not fail the sync.
    }
  }
}

/** Reads the four learned files of a brain. A missing file is no entries, not a failure. */
export async function readBrainEntries(brainDir: string): Promise<BrainEntry[]> {
  const entries: BrainEntry[] = [];
  for (const type of BRAIN_TYPES) {
    const markdown = await fs.readFile(path.join(brainDir, 'learned', `${type}.md`), 'utf8').catch(() => '');
    entries.push(...parseLearnedMarkdown(type, markdown));
  }
  return entries;
}

/**
 * A comparable form of an entry, for asking "does the other brain already have this?". It matches the way the
 * receiving daemon compares for itself: type and title, ignoring case and punctuation.
 */
export function entryKey(type: BrainType, title: string): string {
  return `${type}:${title.toLowerCase().replace(/[^a-z0-9]+/g, '')}`;
}

/** The entries the other brain already holds, so a sync only sends what is missing. */
export async function fetchMirrorKeys(
  endpoint: string,
  token: string | undefined,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 30_000,
): Promise<Set<string>> {
  const keys = new Set<string>();
  const response = await fetchImpl(new URL('/api/brain/export?format=json', endpoint), {
    headers: { Accept: 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw new Error(`The mirror answered ${response.status} when asked what it already holds.`);
  const payload = (await response.json()) as { entries?: Array<{ type?: string; title?: string }> };
  for (const entry of payload.entries ?? []) {
    if (entry?.type && entry.title) keys.add(entryKey(entry.type as BrainType, entry.title));
  }
  return keys;
}

export interface MirrorBrainOptions {
  /** The brain directory to read from, the same one the Brain page calls the brain; `learned/` sits inside it. */
  sourceBrain: string;
  endpoint: string;
  token?: string;
  /** Reports the entries without filing them, so the plan can be seen before anything is written. */
  dryRun?: boolean;
  fetchImpl?: typeof fetch;
  project?: string;
  onProgress?: (done: number, total: number) => void;
  /**
   * Told about an entry the mirror turned away, with whatever reason it gave.
   *
   * A rejection is not a failure and does not stop the sync, so it used to be counted and otherwise dropped — the
   * entry simply came back in the next reconcile, every fifteen minutes, forever, with nothing anywhere saying which
   * entry or why. That is a loop nobody can see or fix.
   */
  onRejected?: (entry: BrainEntry, reason: string) => void;
  /** Told about an entry that could not be filed, including when repeated failures set it aside temporarily. */
  onFailed?: (entry: BrainEntry, reason: string) => void;
  /** Entries the mirror has turned away before are not sent again unless their text has changed. */
  refusals?: RefusalMemory;
  /** Remembers transient posting failures in memory for this process. */
  failures?: MirrorFailureMemory;
}

/**
 * Brings the mirror up to date with this brain: it reads every entry this brain holds, asks the mirror what it
 * already has, and files the difference.
 *
 * The reconcile is what covers every way a lesson can arrive. A run, the Save to Brain dialog, and an agent calling
 * brain_learn over its own MCP connection all end up in the same four files, so reading the files catches what
 * intercepting calls would miss. The receiving brain still applies its own duplicate and quality rules, so a race
 * between this and a live mirror of the same entry costs a wasted request, never a duplicate entry.
 */
export async function syncBrainToMirror(options: MirrorBrainOptions): Promise<MirrorOutcome & { skipped: number; knownRefused?: number }> {
  const entries = await readBrainEntries(options.sourceBrain);
  const empty = { read: entries.length, posted: 0, rejected: 0, failed: 0, skipped: 0 };
  if (options.dryRun) return empty;
  await options.refusals?.load?.();

  const send = options.fetchImpl ?? fetch;
  // A mirror that will not say what it holds is not a reason to stop: the entries it already has will be turned
  // away as duplicates, so the sync still converges, just with more requests.
  let couldReadMirror = true;
  const known = await fetchMirrorKeys(options.endpoint, options.token, send).catch(() => {
    couldReadMirror = false;
    return new Set<string>();
  });
  const absent = entries.filter((entry) => !known.has(entryKey(entry.type, entry.title)));
  // Turned away before and not changed since: the answer would be the same, so it is not asked again.
  const missing = absent.filter((entry) => {
    const key = entryKey(entry.type, entry.title);
    const fingerprint = entryFingerprint(entry);
    return !options.refusals?.has(key, fingerprint) && !options.failures?.shouldSkip(key, fingerprint);
  });
  const knownRefused = absent.length - missing.length;
  if (missing.length === 0) return { ...empty, skipped: entries.length - absent.length, ...(options.refusals ? { knownRefused } : {}) };

  const batch = missing.slice(0, MAX_POSTS_PER_PASS);
  let limited = false;
  let done = 0;
  const outcome = await postEntries(batch, {
    post: async (entry) => {
      const response = await send(new URL('/api/brain/learn', options.endpoint), {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
        },
        body: JSON.stringify({
          type: entry.type,
          // The receiving daemon ends a title at the first `--`, so one holding that was stored cut short, never matched
          // again, and was filed afresh on every pass. `entryKey` ignores punctuation, so this still matches.
          title: entry.title.replace(/-{2,}/g, '-'),
          note: entry.body.slice(0, 8_000),
          tags: entry.tags,
          agent: entry.agent,
          // The entry's own project first. `options.project` is the fallback for an entry whose body names none,
          // and that was the only thing ever sent — so every mirrored entry lost the project it was filed under.
          ...(entry.project ?? options.project ? { project: entry.project ?? options.project } : {}),
        }),
        signal: AbortSignal.timeout(20_000),
      });
      done += 1;
      options.onProgress?.(done, batch.length);
      if (response.status === 429) limited = true;
      if (!response.ok) {
        const reason = `the mirror answered ${response.status}`;
        options.onRejected?.(entry, reason);
        // A client error is a judgement about this entry; a server error or a rate limit is about now, and is retried.
        if (response.status >= 400 && response.status < 500 && response.status !== 408 && response.status !== 429) {
          options.refusals?.add(entryKey(entry.type, entry.title), entryFingerprint(entry), reason);
        }
        return false;
      }
      const payload = (await response.json().catch(() => null)) as { rejected?: boolean; duplicate?: boolean; reason?: string } | null;
      const accepted = payload?.rejected !== true && payload?.duplicate !== true;
      // "Already there" for something the mirror's list does not show would otherwise be sent on every pass.
      if (payload?.duplicate === true) options.failures?.setAside(entryKey(entry.type, entry.title), entryFingerprint(entry), DUPLICATE_SET_ASIDE_MS);
      if (!accepted) {
        const reason = payload?.reason || (payload?.duplicate === true ? 'already there' : 'the mirror refused it');
        options.onRejected?.(entry, reason);
        // Only a refusal is remembered. "Already there" resolves itself once the mirror lists the entry.
        // "Too similar" is about the title, not the wording: many entries share one title, each with a different body,
        // and remembering only the latest body re-sent all the others every pass (dozens of refusals a minute). Such a
        // refusal covers every wording under that title.
        if (payload?.duplicate !== true) options.refusals?.add(entryKey(entry.type, entry.title), /too similar/i.test(reason) ? ANY_WORDING : entryFingerprint(entry), reason);
      }
      if (accepted) options.failures?.succeeded(entryKey(entry.type, entry.title), entryFingerprint(entry));
      return accepted;
    },
    onFailed: (entry, reason) => {
      const key = entryKey(entry.type, entry.title);
      const setAside = couldReadMirror && options.failures?.failed(key, entryFingerprint(entry));
      options.onFailed?.(entry, setAside ? `${reason}; set aside for six hours after three failed passes` : reason);
    },
  }, () => limited);
  await options.refusals?.save?.();
  const deferred = (outcome.deferred ?? 0) + (missing.length - batch.length);
  return { ...outcome, ...(deferred > 0 ? { deferred } : {}), read: entries.length, skipped: entries.length - absent.length, ...(options.refusals ? { knownRefused } : {}) };
}

export interface BrainMirrorLoopOptions {
  /** Whether to sync at all right now: the mirror is on and the brain is up. */
  ready: () => Promise<boolean>;
  sync: () => Promise<{ posted: number; failed: number }>;
  intervalMs?: number;
  onError?: (error: unknown) => void;
  onSync?: (outcome: { posted: number; failed: number }) => void;
}

/** Close enough to the other daemon's own sync cadence that a lesson arrives in the same window. */
const DEFAULT_SYNC_INTERVAL_MS = 15 * 60_000;
/** A first pass waits a moment, so it does not compete with everything else the app starts at launch. */
const FIRST_SYNC_DELAY_MS = 45_000;

/**
 * Keeps a brain and its mirror level, without anyone pressing anything. It is what makes agents writing straight to
 * the daemon over MCP arrive in the other brain too: nothing intercepts them, the files are simply read afterwards.
 */
export class BrainMirrorLoop {
  private timer: NodeJS.Timeout | undefined;
  private running = false;
  private readonly intervalMs: number;

  constructor(private readonly options: BrainMirrorLoopOptions) {
    this.intervalMs = options.intervalMs ?? DEFAULT_SYNC_INTERVAL_MS;
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), this.intervalMs);
    this.timer.unref?.();
    const first = setTimeout(() => void this.tick(), FIRST_SYNC_DELAY_MS);
    first.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  /** One pass, never two at once, and never a thrown error: a background job has nobody to tell. */
  async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      if (!(await this.options.ready())) return;
      const outcome = await this.options.sync();
      if (outcome.posted > 0 || outcome.failed > 0) this.options.onSync?.(outcome);
    } catch (error) {
      this.options.onError?.(error);
    } finally {
      this.running = false;
    }
  }
}
