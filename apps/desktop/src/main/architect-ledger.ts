import type { ArchitectVerdict } from '@kai/contracts';
import { normalizeText } from './repeat-watch';
import type { TreeSnapshot } from './review-evidence';

/**
 * The finish line of a run, held by KAI and not by the reviewer.
 *
 * Every review is a fresh session with no memory of the last, so each could find something new to ask for, and work
 * that was right on Monday's terms was sent back on Tuesday's. Here a "Done when" item that passed stays passed until a
 * file its evidence names changes, the first review of a piece of work sets what has to be fixed, and anything new
 * after that is noted for the person instead of holding the work up — unless the last round itself broke it.
 */
export interface ReviewLedger {
  passed: Map<string, { item: string; files: Array<{ path: string; hash: string }> }>;
  /** What the last review of this piece of work still wants; null before its first review. */
  open: string[] | null;
  /** The fewest things ever open on this piece of work, so going round between three and four is not progress. */
  fewestOpen: number;
  /** Problems outside the work, for the person at the end. */
  followUps: string[];
}

export function newLedger(): ReviewLedger {
  return { passed: new Map(), open: null, fewestOpen: Number.POSITIVE_INFINITY, followUps: [] };
}

/** A new piece of work: the next review sets its own list. What has passed, and what was noted, stays. */
export function startNextPiece(ledger: ReviewLedger): void {
  ledger.open = null;
  ledger.fewestOpen = Number.POSITIVE_INFINITY;
}

const words = (text: string): Set<string> => new Set(normalizeText(text).split(' ').filter((word) => word.length >= 4));

/** The same point made again in other words: half of the shorter one's own words are in the other. */
export function samePoint(a: string, b: string): boolean {
  const left = words(a);
  const right = words(b);
  const smaller = Math.min(left.size, right.size);
  if (smaller === 0) return normalizeText(a) === normalizeText(b);
  let shared = 0;
  for (const word of left) if (right.has(word)) shared += 1;
  return shared / smaller >= 0.5;
}

const slashed = (value: string): string => value.replace(/\\/g, '/').toLowerCase();

/** Whether a point is about one of these files, by path or by file name. */
export function namesFile(text: string, paths: readonly string[]): boolean {
  const said = slashed(text);
  return paths.some((path) => {
    const name = slashed(path).split('/').pop() ?? '';
    return name.length >= 4 && said.includes(name);
  });
}

const PATH_IN_TEXT = /[\w@.\-/\\]*[\w-]\.[A-Za-z][A-Za-z0-9]{0,5}\b/g;

function hashOf(snapshot: TreeSnapshot, path: string): string {
  const wanted = slashed(path);
  const key = Object.keys(snapshot.files).find((file) => slashed(file) === wanted || slashed(file).endsWith(`/${wanted}`));
  return key ? snapshot.files[key]! : '';
}

/** The items that passed and still hold: none of the files their evidence named has changed since. */
export function settledItems(ledger: ReviewLedger, snapshot: TreeSnapshot | null): string[] {
  if (!snapshot) return [];
  return [...ledger.passed.values()].filter((entry) => entry.files.every((file) => hashOf(snapshot, file.path) === file.hash)).map((entry) => entry.item);
}

const isItem = (said: string, item: string): boolean => {
  const a = normalizeText(said);
  const b = normalizeText(item);
  return a === b || (Math.min(a.length, b.length) >= 20 && (a.includes(b) || b.includes(a)));
};

const namesItem = (correction: string, item: string): boolean => normalizeText(correction).includes(normalizeText(item));

export function noteFollowUps(ledger: ReviewLedger, issues: readonly string[]): number {
  let added = 0;
  for (const issue of issues) {
    if (ledger.followUps.length >= 20) break;
    if (ledger.followUps.some((known) => samePoint(known, issue))) continue;
    ledger.followUps.push(issue);
    added += 1;
  }
  return added;
}

export interface Settled {
  verdict: ArchitectVerdict;
  /** True when this review found something newly done: an item that now holds, or fewer things open than ever before. */
  progress: boolean;
  /** What KAI changed about the verdict, for the log; null when it stands as given. */
  note: string | null;
}

/**
 * Holds a verdict to the finish line. `stepMode` is one step of a stepped brief: its checklist speaks of the whole
 * brief, whose later steps have not run, so nothing in it is locked or held against the step.
 */
export function holdToFinishLine(
  ledger: ReviewLedger,
  verdict: ArchitectVerdict,
  options: { doneChecks: readonly string[]; stepMode: boolean; snapshot: TreeSnapshot | null; changedNow: readonly string[] },
): Settled {
  const { doneChecks, stepMode, snapshot, changedNow } = options;
  const settled = stepMode ? [] : settledItems(ledger, snapshot);
  const checklist = verdict.checklist ?? [];
  let progress = false;
  if (!stepMode) {
    for (const entry of checklist) {
      const item = doneChecks.find((check) => isItem(entry.item, check));
      if (!item || !entry.met) continue;
      const key = normalizeText(item);
      if (!ledger.passed.has(key)) progress = true;
      const paths = [...new Set(entry.evidence.match(PATH_IN_TEXT) ?? [])].slice(0, 20);
      ledger.passed.set(key, { item, files: snapshot ? paths.map((path) => ({ path, hash: hashOf(snapshot, path) })) : [] });
    }
  }
  noteFollowUps(ledger, verdict.laterIssues ?? []);
  if (verdict.verdict !== 'revise') return { verdict, progress: progress || verdict.verdict === 'approve', note: null };

  const unmet = stepMode ? [] : checklist.filter((entry) => !entry.met && !settled.some((item) => isItem(entry.item, item)));
  const previous = ledger.open;
  if (previous === null) {
    ledger.open = [...verdict.corrections];
    ledger.fewestOpen = Math.max(1, verdict.corrections.length);
    return { verdict, progress, note: null };
  }
  // With a "Done when" item still open the corrections are how to close it. Without one, only what was already asked
  // for, or what the last round touched, may hold the work.
  const held = unmet.length ? verdict.corrections : verdict.corrections.filter((item) => previous.some((known) => samePoint(known, item)) || namesFile(item, changedNow));
  const fresh = verdict.corrections.filter((item) => !held.includes(item));
  // An item that already passed, asked for again, is not a follow-up either: it is done.
  const noted = noteFollowUps(ledger, fresh.filter((item) => !settled.some((done) => namesItem(item, done))));
  // Nothing named at all is an unclear "no", not a pass: the reviewer's summary goes back as it is.
  if (held.length === 0 && verdict.corrections.length > 0) {
    ledger.open = [];
    return {
      verdict: { ...verdict, verdict: 'approve', corrections: [], summary: `Everything the earlier review asked for is fixed. ${verdict.summary}`.slice(0, 1_000) },
      progress: true,
      note: `Everything the earlier review asked for is fixed, so the work passes. ${noted} new point${noted === 1 ? ' is' : 's are'} noted for later instead of moving the finish line.`,
    };
  }
  if (held.length > 0 && held.length < ledger.fewestOpen) {
    progress = true;
    ledger.fewestOpen = held.length;
  }
  ledger.open = [...held];
  return {
    verdict: fresh.length ? { ...verdict, corrections: held } : verdict,
    progress,
    note: fresh.length ? `${fresh.length} new point${fresh.length === 1 ? ' was' : 's were'} noted for later; the builder gets only what was already asked for.` : null,
  };
}

/** The follow-ups as the closing says them; empty when there are none. */
export function followUpText(ledger: ReviewLedger | undefined): string {
  if (!ledger?.followUps.length) return '';
  const shown = ledger.followUps.slice(0, 8).map((item) => `- ${item.replace(/\s+/g, ' ').slice(0, 240)}`);
  const more = ledger.followUps.length - shown.length;
  return `\n\nNoted for later, not part of this work:\n${shown.join('\n')}${more > 0 ? `\n- and ${more} more` : ''}`;
}
