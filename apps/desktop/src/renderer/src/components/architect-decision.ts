import type { ArchitectStatus } from '@kai/contracts';

/**
 * The words the "Needs you" card uses, worked out from the facts the run parked on. Kept apart from the component so
 * the wording can be unit-tested without a browser. Every sentence is plain: the person reading it has not been
 * watching the run, so it names the reviewer and the builder by what they do, not by their internal labels.
 */
export interface DecisionCopy {
  /** One sentence saying what happened. Empty for older runs that carry no `ask`. */
  whatHappened: string;
  /** The "why" sentences, one to two of them, from the facts. */
  why: string[];
  /** A nudge toward one choice, or null when KAI has no preference. */
  suggestion: string | null;
  /** Which button should read as the main choice, driven by the suggestion. */
  primary: 'continue' | 'finish' | null;
}

const WHAT_HAPPENED: Record<NonNullable<ArchitectStatus['ask']>['kind'], (rounds: number) => string> = {
  rounds: (rounds) => `KAI has tried ${rounds} times and the reviewer (the Architect) has not signed off yet.`,
  stuck: () => 'The builder (the Implementer) keeps hitting the same problem.',
  unreadable: () => 'KAI could not read the Architect\'s review. The work has not been judged and nothing was sent back.',
  'stepped-in': () => 'The Architect already stepped in and the work is still not right.',
};

export function decisionCopy(status: ArchitectStatus): DecisionCopy {
  const ask = status.ask ?? null;
  // An older run parked the question before the facts rode along as data. Say what the run already said instead.
  if (!ask) {
    return { whatHappened: '', why: status.message ? [status.message] : [], suggestion: null, primary: null };
  }
  const why: string[] = [];
  if (ask.lastVerdict) why.push(`The reviewer's last note: ${ask.lastVerdict.summary}`);
  if (ask.unchangedTurns >= 2) why.push(`The last ${ask.unchangedTurns} attempts changed no files, so the work may already be done.`);
  if (ask.stuckReason) why.push(ask.stuckReason);
  let suggestion: string | null = null;
  let primary: DecisionCopy['primary'] = null;
  if (ask.suggestion === 'finish') {
    suggestion = 'Suggestion: this looks finished. Choose Finish here.';
    primary = 'finish';
  } else if (ask.suggestion === 'continue') {
    suggestion = ask.kind === 'unreadable'
      ? 'Suggestion: choose Continue to have the work reviewed again.'
      : 'Suggestion: the fix looks small. Choose Continue.';
    primary = 'continue';
  }
  return { whatHappened: WHAT_HAPPENED[ask.kind](ask.rounds), why, suggestion, primary };
}