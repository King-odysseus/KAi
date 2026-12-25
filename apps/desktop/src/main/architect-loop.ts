import { lenient } from '@kai/contracts';
import { normalizeText, onRepeatDetected, repeatsItself } from './repeat-watch';
import { detectRateLimit } from './rate-limit';
import {
  ARCHITECT_BRIEF_SENTINEL,
  ARCHITECT_MESSAGE_SENTINEL,
  ARCHITECT_REPORT_SENTINEL,
  architectReportSchema,
  type ArchitectReport,
  isSafeCheckCommand,
  ARCHITECT_STUCK_SENTINEL,
  ARCHITECT_VERDICT_SENTINEL,
  architectMessageReadingSchema,
  architectRunInputSchema,
  architectSplitActive,
  roleTargetKey,
  splitWorker,
  directProviderPreset,
  deliveryOnlyTask,
  modelHostOf,
  isOwnNetworkApi,
  type AppSettings,
  type AgentId,
  type AgentRunRequest,
  type AgentRunResult,
  type ArchitectBrief,
  type ArchitectClosing,
  type ArchitectLogEntry,
  type ArchitectMessageReading,
  type ArchitectOutcome,
  type ArchitectPhase,
  type ArchitectRunInput,
  type ArchitectSplit,
  type ArchitectStatus,
  type ArchitectVerdict,
  type AutonomyMode,
  type ConversationRecord,
  type RoleTarget,
  type RouteMode,
} from '@kai/contracts';

import type { ArchitectNote } from './architect-notes';
// One source of truth for what counts as a key or a token, so a logged reply is redacted exactly as a supervision prompt is.
import { forgetSupervisionStop, safeSupervisionExcerpt, SupervisionStoppedError, takeSupervisionStop } from './cloud-supervision';
import { NOTES_HEADING, stepFilePath } from './step-file';
import { deliveryLaunchFor, isDesktopDeliveryTask, isUiTask, launchedLine, LAUNCH_REVIEW_RULE, seeItFor, seenLine, SEEN_REVIEW_RULE } from './see-it';
import { testGuardNote, weakenedTestFlags } from './test-guard';
import { mentionsServerBlocker, scopedServerRule, scopeServerRules, type Offer } from './project-servers';
import { isPublishStep } from './publishing-state';
import { expectVerdict, extractJsonAfter, readBrief, readVerdict, SUBMIT_VERDICT_TOOL, takeVerdict } from './architect-reply';
import { followUpText, holdToFinishLine, newLedger, settledItems, startNextPiece, type ReviewLedger } from './architect-ledger';
import type { TreeChanges, TreeSnapshot } from './review-evidence';
import { foreignFolders, type ForeignFolder } from './task-folders';
// Function-level use only, so this cycle with lead-conversation.ts is safe: readLeadIntent runs long after both modules load.
import { readLeadIntent, type LeadAsk } from './lead-conversation';
export { extractJsonAfter, repeatsItself };

/**
 * The Architect / Implementer split.
 *
 * The Architect (a strong model) plans, reviews and sends work back; the Implementer writes the code. The Architect
 * never does the building: it runs read-only (`plan` autonomy), so "never implements" is a permission and not a
 * request. Everything here talks to the outside world through ports, the way the Auto session does, so the loop can
 * be driven in a test with no agent, no disk and no clock.
 */

const LOG_LIMIT = 80;
/** The phase in words, for the one line KAI itself says when a question has to wait for the run to move on. */
const PHASE_WORDS_FOR_STATE: Partial<Record<ArchitectPhase, string>> = {
  preparing: 'getting ready',
  planning: 'planning',
  implementing: 'building from the brief',
  reviewing: 'reviewing the work',
  correcting: 'fixing what was sent back',
  replanning: 'stepping in with a new plan',
  finished: 'finished',
  stopped: 'stopped',
  failed: 'failed',
};
/** Revisions in a row the Implementer may fail review before the Architect steps in with a new brief. */
export const REVISIONS_BEFORE_STEP_IN = 3;
/** Rounds without anything newly done before the person is asked whether to carry on. A question, never a cut-off. */
export const ROUNDS_BEFORE_ASKING = 6;
/** New briefs since the person was last asked before they are asked again: each one starts the work over. */
export const STEP_INS_BEFORE_ASKING = 4;
/**
 * Tool rounds one local builder turn may take. A small model that is stuck does not stop on its own; it re-reads and
 * restates, for hours. At this many rounds it is asked to report what it did, and the Architect takes it from there.
 */

/** A builder that runs on this machine or the home network: the one that needs small steps and a round budget. */
export function isSmallBuilder(target: RoleTarget | null | undefined, settings?: AppSettings): boolean {
  if (target?.execution !== 'api' || !target.api) return false;
  return settings ? modelHostOf(target.api, settings) !== 'cloud' : isOwnNetworkApi(target.api);
}
/**
 * How much of the project's diff goes into one review prompt. Every review is a turn in the conversation, and a diff of
 * 60,000 characters (about 15,000 tokens) in each one made the conversation outgrow the auto-compact size as fast as it
 * could be compacted. The reviewer can read any file itself, so it gets a fair share of each file, not all of it.
 */
export const REVIEW_MATERIAL_CHARS = 12_000;

/**
 * The project's changes, cut to `limit` characters by giving every changed file an equal share, so one big file cannot
 * push the others out. The list of every file is always kept, and the cut is stated so the reviewer reads the rest.
 */
export function trimReviewMaterial(material: string, limit: number = REVIEW_MATERIAL_CHARS): string {
  if (material.length <= limit) return material;
  const chunks = material.split(/\n\n(?=--- )/);
  const names = chunks.map((chunk) => (chunk.split('\n', 1)[0] ?? '').replace(/^--- /, '').replace(/ \(new or unreadable as a diff\)$/, ''));
  const header = `${chunks.length} ${chunks.length === 1 ? 'file' : 'files'} changed: ${names.join(', ')}`.slice(0, 1_500);
  const footer = 'Parts of the diffs below were left out to keep this short. You can read any file yourself for the rest.';
  const budget = Math.max(400, Math.floor((limit - header.length - footer.length - 8) / chunks.length));
  const shown = chunks.map((chunk) => {
    if (chunk.length <= budget) return chunk;
    return `${chunk.slice(0, budget)}\n… (${(chunk.length - budget).toLocaleString()} more characters of this file's changes left out)`;
  });
  return [header, ...shown, footer].join('\n\n');
}

// ---------------------------------------------------------------------------------------------------------------------
// Reading the Architect's answers
// ---------------------------------------------------------------------------------------------------------------------

export function parseBrief(output: string): ArchitectBrief | null {
  const brief = readBrief(output).value;
  return brief ? scopeServerRules(brief) : null;
}

/** How much of an unreadable Architect reply may reach the log: enough to diagnose, never a transcript. */
export const BRIEF_LOG_REPLY_CHARS = 4_000;

/** An unreadable Architect reply prepared for the log: cut to the cap, with anything that looks like a key or token removed. */
export function logExcerpt(text: string): string {
  return safeSupervisionExcerpt('', text, BRIEF_LOG_REPLY_CHARS) ?? text.slice(0, BRIEF_LOG_REPLY_CHARS);
}

/** Why a reply cannot be read as a brief, in the words to show the model and the person; null when it can be read. */
export function briefParseFailure(output: string): string | null {
  return readBrief(output).why ?? null;
}

export function parseVerdict(output: string): ArchitectVerdict | null {
  const verdict = readVerdict(output).value;
  return verdict ? scopeServerRules(verdict) : null;
}

/**
 * The verdict the facts in it support. A "revise" that names nothing wrong is what kept a run going round: every item
 * marked met with no correction is an approval, and on one step of a stepped brief, problems that all belong to later
 * work do not fail the step.
 */
export function settleVerdict(verdict: ArchitectVerdict, stepMode: boolean): ArchitectVerdict {
  if (verdict.verdict !== 'revise' || verdict.corrections.length > 0) return verdict;
  const checklist = verdict.checklist ?? [];
  const unmet = checklist.filter((entry) => !entry.met);
  if (unmet.length) {
    return { ...verdict, corrections: unmet.map((entry) => `Not met: ${entry.item}${entry.evidence ? ` (${entry.evidence})` : ''}`.slice(0, 600)) };
  }
  if (checklist.length) return { ...verdict, verdict: 'approve', summary: `${verdict.summary} (every Done when item was marked met)`.slice(0, 1_000) };
  if (stepMode && verdict.laterIssues?.length) return { ...verdict, verdict: 'approve' };
  return verdict;
}

/** Asked once when a review's verdict cannot be read, with what was wrong with it, before another model is asked. */
export function verdictRetryPrompt(label: string, previous: string, withWorker: boolean, why = 'the reply contained no readable verdict line'): string {
  return [
    `[Architect · ${label}]`,
    `KAI could not read the verdict in your review: ${why}. The review itself is not in question, so do not do it again: give the same verdict in the right form.`,
    `Your review:\n${previous.slice(-6_000) || '(empty)'}`,
    `Reply with only this line, nothing else, and leave out every field you do not need (never write null):\n${ARCHITECT_VERDICT_SENTINEL} ${withWorker ? VERDICT_SHAPE_WITH_WORKER : VERDICT_SHAPE}`,
  ].join('\n\n');
}

/**
 * A new brief without the steps already approved, so a step-in cannot send the builder back to finished work and have
 * the run start over from step one.
 */
export function dropDoneSteps(brief: ArchitectBrief, done: readonly string[]): ArchitectBrief {
  if (!brief.steps?.length || !done.length) return brief;
  const finished = done.map(normalizeText).filter(Boolean);
  const left = brief.steps.filter((step) => {
    const text = normalizeText(step);
    return !finished.some((past) => past === text || (Math.min(past.length, text.length) >= 20 && (past.includes(text) || text.includes(past))));
  });
  if (left.length === brief.steps.length) return brief;
  return { ...brief, steps: left.length ? left : undefined };
}

/** True when the Implementer asked for help with the exact marker. */
export function implementerIsStuck(output: string): boolean {
  return output.includes(ARCHITECT_STUCK_SENTINEL);
}

/** The sentence the Implementer gave after the marker, or null when it did not ask for help. */
export function stuckReason(output: string): string | null {
  const at = output.indexOf(ARCHITECT_STUCK_SENTINEL);
  if (at < 0) return null;
  return output.slice(at + ARCHITECT_STUCK_SENTINEL.length).split(/\r?\n/, 1)[0]!.trim().slice(0, 300);
}

const normalizeReason = normalizeText;

/** The same blocker said again, ignoring case, punctuation and a little rewording at the end. */
export function sameStuckReason(a: string | null, b: string | null): boolean {
  if (!a || !b) return false;
  const x = normalizeReason(a);
  const y = normalizeReason(b);
  if (!x || !y) return false;
  const short = x.length <= y.length ? x : y;
  const long = short === x ? y : x;
  return short === long || (short.length >= 25 && long.startsWith(short.slice(0, Math.floor(short.length * 0.8))));
}

/** When the blocker is a permission, say that in plain words in the log; otherwise null. */
export function namedStuckCause(reason: string | null): string | null {
  if (!reason) return null;
  if (/plan mode|read[- ]only|permission|denied|not allowed|cannot (edit|write|modify)|can't (edit|write|modify)/i.test(reason)) {
    return 'The Implementer says it is not allowed to edit or run commands. A split run builds in Auto-edit, so check that the Implementer\'s agent or its connection is not forced into a read-only mode.';
  }
  return null;
}

export function parseReport(output: string): ArchitectReport | null {
  const raw = extractJsonAfter(output, ARCHITECT_REPORT_SENTINEL);
  if (!raw) return null;
  const parsed = lenient(architectReportSchema).safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/**
 * The Architect's reading of one typed message: what the person meant, against the state of the run. Read by the
 * Architect model itself (see `leadMessagePrompt`), never guessed from a phrase list: an unreadable reply gets exactly
 * one retry with the reason said, and only then falls back to keeping the words as guidance.
 */
export function parseMessageReading(output: string): ArchitectMessageReading | null {
  const raw = extractJsonAfter(output, ARCHITECT_MESSAGE_SENTINEL);
  if (!raw) return null;
  const parsed = lenient(architectMessageReadingSchema).safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/** Why a reply cannot be read as a message reading, in the words to show the model on the one retry; null when it can. */
export function messageReadingProblem(output: string): string | null {
  if (parseMessageReading(output)) return null;
  const index = output.lastIndexOf(ARCHITECT_MESSAGE_SENTINEL);
  if (index === -1) return `the reply contained no ${ARCHITECT_MESSAGE_SENTINEL} line`;
  const after = output.slice(index + ARCHITECT_MESSAGE_SENTINEL.length);
  if (!after.includes('{')) return `the ${ARCHITECT_MESSAGE_SENTINEL} line was not followed by JSON`;
  const raw = extractJsonAfter(output, ARCHITECT_MESSAGE_SENTINEL);
  if (raw === null) return `the JSON after ${ARCHITECT_MESSAGE_SENTINEL} was incomplete or invalid`;
  const parsed = lenient(architectMessageReadingSchema).safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues.slice(0, 3).map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`).join('; ');
    return `the reading JSON did not fit the required shape (${issues})`;
  }
  return 'the reading could not be read';
}

const MESSAGE_SHAPE = `{"intent": "answer" | "question" | "correction" | "new-work" | "delivery" | "stop", "carryOn": true only for "answer" on a parked run (true to carry on, false to finish), "guidance": "the person's words worth keeping, for answer, correction, new-work and delivery", "reply": "your conversational answer to a question, or one line about a correction or new work"}`;

/**
 * What the Architect is told to read one typed message against. The state is the loop's own view: the phase, the task,
 * the brief, the parked question, the recent log and every word already kept — so an answer already given, a decision
 * already made and a question already asked are all in front of the model that has to tell them apart.
 *
 * `mode` says whether the run is still going or has settled, because the same words mean different things: mid-run a
 * correction steers the work, while after it a correction asks for new work. A settled conversation is only ever asked
 * a question or given new work, never a status to wait on.
 */
export function leadMessagePrompt(state: string, message: string, label: string, mode: 'running' | 'settled' = 'running'): string {
  const rules = mode === 'settled'
    ? [
        'The task this conversation was about has settled. The person just typed a message. You are read-only: you read the message and answer it; you never plan, build or run anything here.',
        state,
        `The person's message:\n${message}`,
        [
          'Read the message against the state above, then classify it:',
          '- "question": they are asking about the finished work — what it did, how it went, what changed, or an explanation. Answer it now, in "reply", from the state and the project. Never answer a question by starting or redoing work; the work is finished and must not be built again.',
          '- "new-work": they are asking for something new, or a change that needs working on. Put the ask in "guidance" and confirm in one line in "reply" that it is noted. KAI will start it as its own run.',
          '- "delivery": they want an action done to the finished work itself — commit, push, rebuild, package, install, run the project — not a change to its code. Put the exact actions in "guidance" and confirm in one line in "reply". KAI will carry them out as their own run.',
          '- "correction": they are pointing out something wrong with the finished work that needs fixing. Put it in "guidance"; like new work, it is done as its own run, not here.',
          '- "answer" and "stop" do not apply to a settled task; use "new-work" or "delivery" if they clearly want something done, otherwise "question".',
          'When unsure whether they want an answer or work, choose "question": never start work on a guess.',
          `Finish your reply with its own line:\n${ARCHITECT_MESSAGE_SENTINEL} ${MESSAGE_SHAPE}`,
        ].join('\n'),
      ]
    : [
        'You are the Architect of a running Architect / Implementer task. The person just typed a message. You are read-only: you classify the message and answer it; you never plan, build or run anything here.',
        state,
        `The person's message:\n${message}`,
        [
          'Read the message against the state above, then classify it:',
          '- "question": they want to know something — status, progress, an explanation, or what you are doing. Answer it now, in "reply", from the state and the project. Never answer a question by starting work.',
          '- "answer": they are answering the parked question or confirming a direction. Set "carryOn" (true to carry on, false to finish here) and keep any words worth acting on in "guidance".',
          '- "correction": they are steering the work under way — changing what it should do. Put the correction in "guidance" and acknowledge it in one line in "reply". It reaches the builders at the next turn.',
          'In hands-on participation, a correction is not permission to build: set carryOn true only when the person also explicitly says to proceed.',
          '- "new-work": they are asking for something beyond this run. Confirm in one line in "reply" that it is noted; it starts only after this run settles. Never fold it into the current work.',
          '- "delivery": a commit, push, build, package, install or run of the project. Confirm in one line in "reply"; it starts only after this run settles.',
          '- "stop": they want the run to stop. Nothing else to write.',
          'When unsure between two, choose the milder one: a question over an answer, an answer over a correction. An answer already given above is not asked again.',
          `Finish your reply with its own line:\n${ARCHITECT_MESSAGE_SENTINEL} ${MESSAGE_SHAPE}`,
        ].join('\n'),
      ];
  return [`[Architect · ${label}]`, ...rules].join('\n\n');
}


const normalizePath = (value: string): string => value.replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();

/** The paths in the review material: each changed file starts its own chunk with `--- path`. */
export function changedPaths(material: string): string[] {
  return material.split('\n')
    .filter((line) => line.startsWith('--- '))
    .map((line) => line.slice(4).replace(/ \(new or unreadable as a diff\)$/, '').trim())
    .filter(Boolean);
}

/**
 * Sets what the Implementer says it did beside what the working tree shows. The diff is the truth: a file the report
 * names that is nowhere in it is a claim with nothing behind it. Returned as lines for the Architect, plus the files
 * that could not be found so an approval can be overruled.
 */
export function crossCheckReport(report: ArchitectReport | null, material: string, known: readonly string[] = []): { lines: string[]; missing: string[] } {
  if (!report) return { lines: ['The Implementer gave no structured report (<<KAI_REPORT>>), so only the changes below can be trusted.'], missing: [] };
  const changed = [...changedPaths(material), ...known].map(normalizePath);
  const missing = report.filesChanged.filter((file) => {
    const wanted = normalizePath(file);
    return !changed.some((path) => path === wanted || path.endsWith(`/${wanted}`) || wanted.endsWith(`/${path}`));
  });
  const lines = [
    `The Implementer's own report: changed ${report.filesChanged.length ? report.filesChanged.join(', ') : 'nothing'}; ran ${report.checksRun.length ? report.checksRun.join('; ') : 'nothing'}; ${report.unfinished.length ? `left unfinished: ${report.unfinished.join('; ')}` : 'says nothing is unfinished'}.`,
  ];
  if (missing.length) lines.push(`KAI's cross-check: the report says ${missing.join(', ')} changed, but ${missing.length === 1 ? 'it is' : 'they are'} not in the working-tree changes. Treat the report as unreliable.`);
  return { lines, missing };
}

/**
 * The brief to work from when the Architect's answer could not be read. Said plainly in the log; the task itself is
 * the goal and the only done-check is that the task is actually complete, which the review then judges.
 */
export function fallbackBrief(task: string): ArchitectBrief {
  return {
    goal: task.trim().slice(0, 2_000),
    files: [],
    avoid: [],
    doneChecks: ['The task is fully done as the request describes it, and nothing outside it was changed.'],
  };
}

/**
 * A brief for a delivery-only run, built without the Architect. A build, install, package, launch or run of the
 * finished work is a known shape, so KAI writes a single-step brief itself and spends no planning turn on it: the loop
 * runs it as one Implementer turn and accepts it on the builder's report (see deliveryReportAccepts).
 */
export function deliveryBrief(task: string): ArchitectBrief {
  return {
    goal: `Deliver the finished work as asked: ${task.trim().slice(0, 300)}`,
    files: [],
    avoid: [],
    doneChecks: ['Every delivery command ran and succeeded (each reported a success exit code).'],
    steps: ['Do the whole delivery in this one turn: use the project\'s own commands, run each step and check it succeeded, and verify the result. If it builds or installs a desktop app, launch it and confirm it opens with a visible window.'],
  };
}

/**
 * Whether a delivery run may be accepted on the builder's own report, with no paid Architect review: every command
 * ran, nothing is unfinished, and the builder admitted no NOT SEEN or NOT LAUNCHED. A report that admits a problem
 * returns false, so the run falls through to the real review instead.
 */
export function deliveryReportAccepts(output: string): boolean {
  const report = parseReport(output);
  if (!report || report.unfinished.length > 0 || report.checksRun.length === 0) return false;
  const seen = seenLine(output);
  if (seen && !seen.seen) return false;
  const launched = launchedLine(output);
  if (launched && !launched.launched) return false;
  return true;
}

/**
 * The brief of the run each builder turn belongs to, for the parts of KAI that see the turns but never hold the plan:
 * the cloud supervisor's prompt is assembled per run in ipc.ts, which only ever gets the run request. Keyed by the
 * conversation the builder's turns carry; a run drops its entry when it settles, and the cap keeps Auto's entries —
 * which settle outside this loop — from piling up over a long uptime.
 */
const briefsByConversation = new Map<string, ArchitectBrief>();
const BRIEF_REGISTRY_LIMIT = 200;

/** Files the brief of a running split, for ipc.ts to fill the supervision prompt from. */
export function rememberRunBrief(conversationId: string, brief: ArchitectBrief): void {
  briefsByConversation.set(conversationId, brief);
  while (briefsByConversation.size > BRIEF_REGISTRY_LIMIT) {
    const oldest = briefsByConversation.keys().next();
    if (oldest.done) break;
    briefsByConversation.delete(oldest.value);
  }
}

/** The brief of the run in this conversation, when one has been planned and not yet settled; undefined for every other run. */
export function runBriefFor(conversationId: string): ArchitectBrief | undefined {
  return briefsByConversation.get(conversationId);
}

export function forgetRunBrief(conversationId: string): void {
  briefsByConversation.delete(conversationId);
}

/** A whole-word change ask in the goal or a step: the run is expected to change files even when no file is listed. */
const BRIEF_CHANGE_WORD = /\b(?:add|change|edit|write|create|fix|implement|update|remove|delete|rename|refactor|replace|move)\b/i;

/**
 * Whether a brief expects the run to change files. A brief with no files whose goal and steps only run, check,
 * verify, test or report only runs checks or verification, so the supervision warnings about a run writing nothing
 * are not about that run (KAI-FIX-REPORT F3). A brief with no files whose goal or a step asks for a change is still
 * expected to write — the file list alone must not silence the warnings for a coding task.
 */
export function briefExpectsWrites(brief: ArchitectBrief): boolean {
  if ((brief.files?.length ?? 0) > 0) return true;
  return BRIEF_CHANGE_WORD.test(brief.goal) || (brief.steps ?? []).some((step) => BRIEF_CHANGE_WORD.test(step));
}

/** Whether a brief lists files. The stuck rule asks this, not briefExpectsWrites: a check-only task whose goal mentions "fix" changes nothing by design. */
export function briefListsFiles(brief: ArchitectBrief): boolean {
  return (brief.files?.length ?? 0) > 0;
}

// ---------------------------------------------------------------------------------------------------------------------
// A builder writing its own review
// ---------------------------------------------------------------------------------------------------------------------

/** The verdict words a self-written Review: or Verdict: line may carry, in any case. */
const SELF_VERDICT_WORDS = /\b(?:approved|approve|revise|replan)\b/i;
/** A line that opens with one of the verdict-format labels, past any markdown bold, italic or heading markers. */
const VERDICT_LINE = /^\s*(?:[*_#~]+\s*)*(review|verdict|closing|summary)\s*:?\s*(?:[*_~]+\s*)?(.*)$/i;

/**
 * Removes a builder's own verdict from its reply: a "Review:", "Verdict:", "Closing:" or "Summary:" line that carries
 * a verdict word (approved / approve / revise / replan), and the "Summary:" and "Closing:" lines that follow it.
 * Ordinary prose stays, including a "Summary of changes:" that is not after such a verdict line. The Architect's
 * review still sees the full text; this is for what the person is shown and what the loop says in its own words.
 */
export function stripSelfVerdict(output: string): { text: string; stripped: boolean } {
  const lines = output.split('\n');
  const kept: string[] = [];
  let stripped = false;
  let afterVerdict = false;
  for (const line of lines) {
    const match = VERDICT_LINE.exec(line);
    const label = match?.[1].toLowerCase();
    const rest = match?.[2] ?? '';
    const isVerdictLabel = label === 'review' || label === 'verdict';
    const isSummaryOrClosing = label === 'summary' || label === 'closing';
    if (isVerdictLabel && SELF_VERDICT_WORDS.test(rest)) {
      // The builder's own verdict goes, and the Summary: and Closing: lines that follow it go with it.
      stripped = true;
      afterVerdict = true;
      continue;
    }
    if (afterVerdict && isSummaryOrClosing) {
      stripped = true;
      continue;
    }
    afterVerdict = false;
    kept.push(line);
  }
  return { text: stripped ? kept.join('\n') : output, stripped };
}

/** The log line said when a builder wrote its own review, so the person knows whose verdict it was not. */
export const SelfVerdictLog = 'The Implementer wrote its own review; only the Architect\'s review counts.';

// ---------------------------------------------------------------------------------------------------------------------
// The facts behind the question the run asks the person
// ---------------------------------------------------------------------------------------------------------------------

/** The builder's own words that say there is nothing left to do: the work is already done or committed. */
const WORK_DONE_CLAIM = /\b(?:already\s+)?(?:done|finished|complete|committed)\b/i;

/** What the loop knows when it parks on a question, for the screen to explain the question from. */
export interface AskFact {
  kind: 'rounds' | 'stuck' | 'stepped-in' | 'unreadable';
  rounds: number;
  lastVerdict: { verdict: string; summary: string; label: string } | null;
  /** Consecutive builder turns whose tree did not change. */
  unchangedTurns: number;
  stuckReason: string | null;
  /** True when every plan item is done, or the builder's own last words say the work is done or committed. */
  planAllDone: boolean;
  /** True when the builder's own last words say the work is already done or committed. */
  builderSaysDone: boolean;
  /** The last review asked for a specific correction. */
  hasCorrections: boolean;
}

/**
 * What KAI would do with the facts, for the screen to show beside Continue: 'finish' when the last turns changed
 * nothing and the work looks done, 'continue' when the last review asked for a specific, small correction, and null
 * when the facts do not lean one way.
 */
export function askSuggestion(facts: AskFact): 'finish' | 'continue' | null {
  if (facts.kind === 'unreadable') return 'continue';
  if (facts.unchangedTurns >= 2 && (facts.planAllDone || facts.builderSaysDone)) return 'finish';
  if (facts.lastVerdict && facts.lastVerdict.verdict === 'revise' && facts.hasCorrections) return 'continue';
  return null;
}

/**
 * What KAI answers its own round question with while the person has it running on its own, or null to ask them.
 * Finish only when the plan is all done, nothing is changing and no check failed: the builder saying so is not enough.
 * Continue only while files are still changing, and only twice in a run, so a circle still reaches the person.
 */
export function onItsOwnAnswer(facts: AskFact, checkFailed: boolean, continued: number): 'finish' | 'continue' | null {
  if (facts.unchangedTurns >= 2) return facts.planAllDone && !checkFailed ? 'finish' : null;
  return askSuggestion(facts) === 'continue' && continued < 2 ? 'continue' : null;
}

/** The `ask` field of the status: the facts of the parked question, inside the contract's caps. */
export function askData(facts: AskFact): NonNullable<ArchitectStatus['ask']> {
  return {
    kind: facts.kind,
    rounds: facts.rounds,
    lastVerdict: facts.lastVerdict
      ? { verdict: facts.lastVerdict.verdict.slice(0, 20), summary: facts.lastVerdict.summary.slice(0, 400), label: facts.lastVerdict.label.slice(0, 120) }
      : null,
    unchangedTurns: facts.unchangedTurns,
    stuckReason: facts.stuckReason ? facts.stuckReason.slice(0, 300) : null,
    suggestion: askSuggestion(facts),
  };
}

/**
 * The diagnostics log for what the Architect planned that KAI had to act on — a reply that could not be read as a
 * brief, or a brief step dropped for going against the task — for the runs whose own log has no hook for it: the Auto
 * path builds its coach context without one. The app installs it once at startup (ipc.ts); a run log supplied on the
 * context is still the primary place it is seen, and this only catches what would otherwise go unsaid.
 */
type BriefFailureLog = (message: string) => void;
let briefFailureLog: BriefFailureLog | undefined;

export function setBriefFailureLog(log: BriefFailureLog | undefined): void {
  briefFailureLog = log;
}

/** The task's own limits, read from its words: a brief step that does what the task forbids is dropped, not argued with. */
const NO_COMMIT_TASK = /(?:do not|don't|no)\s+commit\b/i;
const NO_PUSH_TASK = /(?:do not|don't|no)\s+push\b/i;
/** A step about the forbidden action: the whole word only, so "uncommitted" and "committed" are left alone. */
const COMMIT_STEP = /\bcommit\b/i;
const PUSH_STEP = /\bpush\b/i;
/**
 * A step that mentions the forbidden action only to obey it, as in "Report the results; do not commit", "never push" or
 * "Run the checks without pushing": the negation has to sit within a few words of the mention, so a step that says
 * "not" about something else is still the action it asks for.
 */
const COMMIT_OBEYING = /(?:do not|don't|never|no|without|not)(?:\W+\w+){0,3}\W+commit\b/i;
const PUSH_OBEYING = /(?:do not|don't|never|no|without|not)(?:\W+\w+){0,3}\W+push\b/i;

/**
 * Keeps a brief inside the task's own limits. When the task says not to commit (or not to push), a step that asks for
 * committing (or pushing) plainly contradicts it, so the step is dropped; a step that only repeats the limit, as in
 * "Leave the changes uncommitted", and a step that only mentions the state, as in "Check uncommitted files" or "List
 * committed files", are kept — they obey the task. Nothing else in the brief is changed.
 */
export function briefWithinTask(brief: ArchitectBrief, task: string): { brief: ArchitectBrief; dropped: string[] } {
  const forbidden: Array<{ ask: RegExp; obeying: RegExp }> = [];
  if (NO_COMMIT_TASK.test(task)) forbidden.push({ ask: COMMIT_STEP, obeying: COMMIT_OBEYING });
  if (NO_PUSH_TASK.test(task)) forbidden.push({ ask: PUSH_STEP, obeying: PUSH_OBEYING });
  if (!forbidden.length) return { brief, dropped: [] };
  const dropped: string[] = [];
  const keep = (step: string): boolean => {
    if (forbidden.some(({ ask, obeying }) => ask.test(step) && !obeying.test(step))) {
      dropped.push(step);
      return false;
    }
    return true;
  };
  return {
    brief: {
      ...brief,
      ...(brief.steps ? { steps: brief.steps.filter(keep) } : {}),
      ...(brief.routine ? { routine: brief.routine.filter(keep) } : {}),
    },
    dropped,
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Prompts
// ---------------------------------------------------------------------------------------------------------------------

const BRIEF_SHAPE = `{"goal": "one or two sentences", "files": ["path/to/touch"], "avoid": ["things to leave alone"], "doneChecks": ["a checkable statement that must be true when done"], "checkCommand": "optional: one plain test or typecheck command, for example npm test", "oneTestCommand": "optional: the exact command that runs one test file here, with {file} where the path goes", "buildCommand": "optional: what must run before the tests see a change, when they read built output"}`;
const VERDICT_SHAPE = `{"verdict": "approve" | "revise" | "replan", "summary": "one or two sentences", "corrections": ["a specific fix"], "checklist": [{"item": "each Done when item, word for word", "met": true or false, "evidence": "file and line, command and exit code, or what the screenshot shows"}], "laterIssues": ["only when reviewing one step: a problem that belongs to later work"], "brief": <a new brief, only for "replan">, "closing": <for "approve" only, the person's closing words: what was asked, what was done, what was checked, what is left>}`;
/** The brief and verdict shapes when a Worker is in the split: the brief may list routine steps, and a verdict may say its fixes are mechanical. */
const BRIEF_SHAPE_WITH_WORKER = BRIEF_SHAPE.replace('"checkCommand"', '"routine": ["a mechanical step for the Worker, specific enough to do without judgement"], "checkCommand"');
const VERDICT_SHAPE_WITH_WORKER = VERDICT_SHAPE.replace('"brief"', '"routine": true only when every correction is mechanical and the Worker may apply it, "brief"');
/** What the Architect is told when the Implementer is a local model: split the work, so each step is one short fresh turn. */
/**
 * Dev servers, in every plan. An Architect once banned stopping any process the run had not started; a stale server
 * nobody could stop then broke the app for good. KAI also rewrites such a ban wherever it reads one (scopedServerRule).
 */
export const SERVER_PLAN_NOTE = 'Dev servers: never forbid stopping this project\'s own dev server. The builder lists them with project_servers, stops a stale or broken one with stop_project_server, and reuses a running server instead of starting a second in the same folder (two in one folder share its build cache and break each other). Only programs outside the project are off limits.';
/**
 * The brief covers only what the task asks. An Architect once restored an unrelated file and added a commit step to a
 * task that said "do not commit": the task's own limits are copied into the brief, and KAI drops any step that plainly
 * contradicts one (see `briefWithinTask`).
 */
export const TASK_SCOPE_NOTE = 'The brief covers only what the task asks. Copy every limit the task states (for example "edit only ...", "do not commit", "do not push", "only if they cause a failure") into "avoid", word for word where possible, and never add a step, file or check that goes against one: tidying, restoring or committing files the task did not mention is out of scope.';

const STEPS_NOTE = 'The Implementer is a small local model. It does good work on one small change at a time and loses its way on a long task. So also split the work into "steps": 2 to 8 of them, in order, each one change it can finish in a few minutes. Each step names the file, says exactly what to change there, and how to tell it is done. Every step must change something: no step that only reads or investigates. Each step runs as its own turn with a fresh start, so a step must make sense with only the brief and the list of steps beside it.';
function briefShape(workerLabel: string | undefined, smallBuilder: boolean | undefined): string {
  const shape = workerLabel ? BRIEF_SHAPE_WITH_WORKER : BRIEF_SHAPE;
  return smallBuilder ? shape.replace('"checkCommand"', '"steps": ["1. in path/file.ts, change this so that…"], "checkCommand"') : shape;
}

const WORKER_PLAN_NOTE = (workerLabel: string): string =>
  `A second builder, the Worker (${workerLabel}), is a smaller model for routine edits. Put in "routine" only mechanical steps it can do without judgement: renames, boilerplate, tests, docs, applying an edit you describe exactly. Leave the hard parts out of it: they stay with the Implementer. Leave "routine" out if nothing qualifies.`;

/** How to test one file and what to run first, from the brief, so a builder does not spend its turn working them out. */
export function testCommandLines(brief: ArchitectBrief): string[] {
  return [
    ...(brief.buildCommand ? [`Before you run tests, run: ${brief.buildCommand}`] : []),
    ...(brief.oneTestCommand ? [`To run one test file: ${brief.oneTestCommand}`] : []),
  ];
}

/**
 * A step-plan turn is one step, not the whole brief. Without this the Architect reads the full "Done when" list after
 * step 1 and sends the work back for the install that has not run yet, which turns a clean plan into a revise loop.
 */
export function stepReviewNote(brief: ArchitectBrief, step: { index: number; of: number } | undefined): string {
  if (!step) return '';
  const text = brief.steps?.[step.index]?.trim().replace(/\s+/g, ' ').slice(0, 200);
  return `KAI's own check: this turn was step ${step.index + 1} of ${step.of} only${text ? ` ("${text}")` : ''}. Judge only whether that step's change is in place in the project. It may have been done in an earlier round, so read the files: if the change is there, approve the step even though this turn changed nothing. Later steps have not run yet, so their absence is not a fault; do not send the work back for one. Put any problem that belongs to other work in "laterIssues", not in "corrections".`;
}

export function briefText(brief: ArchitectBrief): string {
  const lines = [`Goal: ${brief.goal}`];
  if (brief.files.length) lines.push(`Files to touch:\n${brief.files.map((file) => `- ${file}`).join('\n')}`);
  if (brief.avoid.length) lines.push(`Leave alone:\n${brief.avoid.map((item) => `- ${item}`).join('\n')}`);
  lines.push(`Done when:\n${brief.doneChecks.map((check) => `- ${check}`).join('\n')}`);
  if (brief.checkCommand && isSafeCheckCommand(brief.checkCommand)) lines.push(`KAI will run this before the review and the work cannot be approved while it fails: ${brief.checkCommand}`);
  lines.push(...testCommandLines(brief));
  return lines.join('\n\n');
}

/**
 * What the Architect is told when the run cannot commit or push (a build run, or a project with no repository or no
 * remote). Without it the Architect wrote briefs whose only goal was proof that a refused commit was refused, round
 * after round, because the standing rules call the commit mandatory and the work was otherwise done.
 */
export function noPublishLine(why: string, role: 'plan' | 'review'): string {
  const finish = role === 'plan'
    ? 'If the work is already done and only a commit or push would be left, there is nothing to build: set "nothingLeft": true in the brief, with the goal saying what is done.'
    : 'If the work does what the request asks and only a commit or push is left, approve it.';
  return `${why} So committing and pushing are never part of this work: do not put them, or proof that they are refused, in a brief, a "Done when" item or a correction, and never send work back because it is not committed or pushed. The person commits. ${finish}`;
}

/** The line a finished run closes on when it could not commit: the work is the person's to commit, said once. */
export function readyToCommit(publishNote: string | null | undefined): string {
  return publishNote ? ` Ready for you to commit: ${publishNote.charAt(0).toLowerCase()}${publishNote.slice(1)}` : '';
}

/** Why a run ended without building: the Architect found the work done, with at most a commit left for the person. */
export function nothingLeftMessage(brief: ArchitectBrief, publishNote: string | null | undefined): string {
  return `Nothing left to build: ${brief.goal}${readyToCommit(publishNote)}`;
}

/**
 * The log line for a task that names a folder outside the open project. KAI watches changes, runs its terminal and
 * keeps its notes in the open project only, so real work in another folder reads as no change at all; the person is
 * told what that means and how to work there instead. A warning, never a stop.
 */
export function foreignFolderWarning(folders: readonly ForeignFolder[], root: string): string {
  const many = folders.length > 1;
  return `The task names ${many ? `${folders.length} folders` : 'a folder'} outside the open project: ${folders.map((folder) => folder.asWritten).join('; ')}. KAI tracks changes, runs its terminal and keeps its notes in the open project (${root}) only, so work ${many ? 'there' : 'in that folder'} can look like no change. Open ${many ? 'those folders' : 'that folder'} as the project to work there.`;
}

/** The same warning, told to the Architect before it plans, so its brief accounts for the folder KAI cannot see. */
export function foreignFolderPlanNote(folders: readonly ForeignFolder[], root: string): string {
  const many = folders.length > 1;
  return `The task names ${many ? `${folders.length} folders` : 'a folder'} outside the open project: ${folders.map((folder) => folder.asWritten).join('; ')}. KAI watches changes, runs commands and keeps its notes in the open project (${root}) only, so work ${many ? 'there' : 'in that folder'} can look like no change at all. Plan for it: any command for ${many ? 'those folders' : 'that folder'} must cd into ${many ? 'them' : 'it'} explicitly, and the brief must say what to check and where.`;
}

export function planPrompt(task: string, label: string, workerLabel?: string, smallBuilder?: boolean, publishNote?: string | null, foreignNote?: string | null): string {
  return [
    `[Architect · ${label}]`,
    'You are the Architect. Another agent, the Implementer, will write the code; you only plan. You are read-only: do not edit files or run commands that change anything. Read what you need to plan well.',
    `Task:\n${task}`,
    'If a number or word in the request could mean two different things (for example "44 buttons" could be a count or a size), do not guess silently: say in "goal" which reading you took and why.',
    `Write a brief the Implementer can work from without asking you anything. Keep it short and concrete. Finish your reply with its own line:\n${ARCHITECT_BRIEF_SENTINEL} ${briefShape(workerLabel, smallBuilder)}`,
    'Every item in "doneChecks" must be something a reviewer can check against the files or a command, not a feeling.',
    TASK_SCOPE_NOTE,
    `Work that needs commands, a browser or edits is for the Implementer, not you: put it in the brief as steps. Write the brief once, with the ${ARCHITECT_BRIEF_SENTINEL} line last, and write nothing after it.`,
    'Fill "oneTestCommand" with the exact command that runs a single test file here (read package.json scripts and the test setup), and "buildCommand" if the tests read built output. A builder that has to work these out spends most of its turn on it.',
    SERVER_PLAN_NOTE,
    DELIVERY_PLAN_LINE,
    ...(smallBuilder ? [STEPS_NOTE] : []),
    ...(workerLabel ? [WORKER_PLAN_NOTE(workerLabel)] : []),
    ...(publishNote ? [noPublishLine(publishNote, 'plan')] : []),
    ...(foreignNote ? [foreignNote] : []),
  ].join('\n\n');
}

/** Local models repeat any "plan mode" wording they have seen, so the build run says plainly that it is one. */
const BUILD_ACCESS_LINE = 'This is a build run, not a planning run. You may edit files and run commands in this project. Do not say you are in plan mode; make the changes.';

/** The structured report every Implementer turn ends with, so the Architect can check the claim against the diff. */
/**
 * A builder that cannot make a test pass will often change the test instead. It is told not to, and KAI also names any
 * such change for the reviewer (see test-guard.ts).
 */
const TEST_LINE = 'Never change a test\'s expected value, delete an assertion or skip a test to make it pass, unless the brief says that behaviour changed. If you think a test is wrong, leave it as it is and say why in your report.';

/**
 * A rebuild or install is delivery, not source work. Its plan uses the project's own commands, and a running app is
 * the person's to close: KAI gates a force-close (Stop-Process and its synonyms), asking the person to approve it when
 * someone is watching and refusing it when the run is unattended. Checking first also stops a run from planning to
 * close an app that was never open.
 */
const DELIVERY_PLAN_LINE = 'When the task delivers finished work (build, rebuild, package, install, launch, run), plan only those delivery steps, use the project\'s own commands from its manifests, scripts or README, and do not plan source edits. Keep it to a single step that performs the whole delivery and verifies the result in one turn: the running-app check, the build, install or launch itself, and the verification together. Do not split the check, the command and a file test into separate steps, and do not add extra steps for a task this small. When the delivery builds or installs a desktop app (Electron or Tauri), the verification must launch the app and confirm it opens with a visible window, not only check that a file is on disk. Check whether the app is running before planning to close it: if it is not running, skip that step. If the app is running, plan to close it: ask the person to close it, or plan a force-close (Stop-Process, taskkill) that KAI asks the person to approve when someone is watching and refuses when the run is unattended; then carry on.';

/** A builder meets the same gate when a program holds a file: a force-close is approved when watched and refused when unattended, so usually the person closes it. */
const PROCESS_HANDLING_LINE = 'Do not quietly force a program shut (Stop-Process, taskkill, kill, killall, pkill, shutdown): it can destroy data, so KAI gates these commands. If a running program is in the way, first check whether it is actually running. If it is and closing it is the right move, you may run the force-close: when someone is watching KAI asks the person to approve it before it runs, and when the run is unattended KAI refuses it, so say the program must be closed and stop. Prefer asking the person to close it themselves when that is easy. In Git Bash, run PowerShell from a .ps1 file or single-quote the command: bash expands `$_` before PowerShell sees it.';

const REPORT_LINE = `When you finish a turn, end your reply with its own line: ${ARCHITECT_REPORT_SENTINEL} {"filesChanged": ["path"], "checksRun": ["command and how it came out"], "unfinished": ["what you did not get to"]}. Report only what is true.`;

/**
 * A small builder writes its own "Review: Approved" and "Closing:" in the Architect's format, and the person cannot
 * tell the model's imitation from KAI's verdict. The verdict format belongs to the Architect alone, so every builder
 * prompt says so, and KAI strips any self-written verdict it still sees (see `stripSelfVerdict`).
 */
const SELF_REVIEW_LINE = 'You are the Implementer. Do not write a review, a verdict (Approved / Revise), a Summary: or Closing: section, or say the work is approved — the Architect reviews your work after you report.';

export function implementPrompt(brief: ArchitectBrief, task: string, label: string, workerLabel?: string): string {
  const routine = workerLabel ? (brief.routine ?? []) : [];
  // UI work gets the see-it rule: the builder opens the change in the shared browser before it says it is done.
  const seeIt = seeItFor(task, brief);
  const launch = deliveryLaunchFor(task, brief);
  return [
    `[Implementer · ${label}]`,
    'You are the Implementer. The Architect planned this work; build exactly what the brief says, no more and no less. A reviewer will judge your work against the "Done when" list.',
    `Original request:\n${task}`,
    `Brief:\n${briefText(brief)}`,
    ...(routine.length ? [`A second builder, the Worker (${workerLabel}), will do these routine steps after you. Do not do them yourself:\n${routine.map((step) => `- ${step}`).join('\n')}`] : []),
    BUILD_ACCESS_LINE,
    TEST_LINE,
    PROCESS_HANDLING_LINE,
    SELF_REVIEW_LINE,
    ...(seeIt ? [seeIt] : []),
    ...(launch ? [launch] : []),
    REPORT_LINE,
    `If you cannot make progress, stop and end your reply with its own line: ${ARCHITECT_STUCK_SENTINEL} followed by one sentence on what blocks you. The Architect will step in.`,
  ].join('\n\n');
}

/**
 * One step of a brief, for a local builder. It carries the goal and the list of steps, with this one marked, and none of
 * the conversation: a small model does best with a short, fresh request that asks for one change.
 */
export function stepPrompt(brief: ArchitectBrief, task: string, label: string, index: number, stepFile?: string): string {
  const steps = brief.steps ?? [];
  // UI work gets the see-it rule: the builder opens the change in the shared browser before it says it is done.
  const seeIt = seeItFor(task, brief);
  const launch = deliveryLaunchFor(task, brief);
  const mark = (position: number): string => (position < index ? 'done' : position === index ? 'NOW' : 'later');
  return [
    `[Implementer · ${label} · step ${index + 1} of ${steps.length}]`,
    'You are the Implementer, working through the Architect\'s plan one step at a time. Do this one step, then stop: the next step runs after you, with a fresh start.',
    `The goal of the whole task: ${brief.goal}`,
    `Original request, for context: ${task.length > 600 ? `${task.slice(0, 600)}…` : task}`,
    `The steps:\n${steps.map((step, position) => `[${mark(position)}] ${position + 1}. ${step}`).join('\n')}`,
    ...(brief.avoid.length ? [`Leave alone: ${brief.avoid.join('; ')}`] : []),
    ...(stepFile ? [`The plan, and what earlier steps found, are in ${stepFile}. Read its "${NOTES_HEADING.replace(/^#+ /, '')}" section before you start. Before you finish, add one to three short lines under that heading saying what the next step needs to know, and the exact command for anything you had to work out how to run. KAI ticks the step off; do not edit the step list.`] : []),
    ...testCommandLines(brief),
    `Do step ${index + 1} now: ${steps[index] ?? ''}`,
    'Read only what this step needs, make the change with your edit tools, and run a quick check if one proves it. Do not redo earlier steps and do not start later ones.',
    BUILD_ACCESS_LINE,
    TEST_LINE,
    PROCESS_HANDLING_LINE,
    SELF_REVIEW_LINE,
    ...(seeIt ? [seeIt] : []),
    ...(launch ? [launch] : []),
    REPORT_LINE,
    `If you cannot do this step, stop and end your reply with its own line: ${ARCHITECT_STUCK_SENTINEL} followed by one sentence on what blocks you. The Architect will step in.`,
  ].join('\n\n');
}

/** The Worker's turn: the brief's routine steps, done exactly as written, and nothing else. */
export function workerPrompt(brief: ArchitectBrief, task: string, label: string, steps: readonly string[]): string {
  return [
    `[Worker · ${label}]`,
    'You are the Worker. A stronger model planned this work and another builder has done the hard part. Do exactly the routine steps below, as written. Do not redesign anything and do not touch other files.',
    `Original request:\n${task}`,
    `Goal of the whole job: ${brief.goal}`,
    `Your steps:\n${steps.map((step, index) => `${index + 1}. ${step}`).join('\n')}`,
    BUILD_ACCESS_LINE,
    TEST_LINE,
    PROCESS_HANDLING_LINE,
    SELF_REVIEW_LINE.replace('You are the Implementer.', 'You are the Worker.'),
    REPORT_LINE,
    `If a step is not possible as written, stop and end your reply with its own line: ${ARCHITECT_STUCK_SENTINEL} followed by one sentence on why. The Architect will step in.`,
  ].join('\n\n');
}

/** What running the brief's check command came to, for the review and the log. */
export interface BriefCheck {
  command: string;
  ran: boolean;
  passed?: boolean;
  exitCode?: number | null;
  /** The tail of what the command printed. */
  output?: string;
  /** Why it was not run. */
  skipped?: string;
  /** KAI picked the command from the project (its test script), because the brief named none. Informs; never blocks. */
  auto?: boolean;
}

function checkSection(check: BriefCheck | null | undefined): string {
  if (!check) return '';
  if (!check.ran) return `The brief's check command was not run (${check.skipped ?? 'no reason given'}): ${check.command}`;
  const tail = (check.output ?? '').trim().slice(-1_500);
  if (check.auto) return `The brief named no check command, so KAI ran the project's own: ${check.command}
Result: ${check.passed ? 'PASSED' : `FAILED${check.exitCode === null || check.exitCode === undefined ? '' : ` (exit ${check.exitCode})`}`} (for your information: it may have been failing before this work, so judge whether the failure is this change's)${tail ? `
Output (end):
${tail}` : ''}`;
  return `KAI ran the brief's check command: ${check.command}\nResult: ${check.passed ? 'PASSED' : `FAILED${check.exitCode === null || check.exitCode === undefined ? '' : ` (exit ${check.exitCode})`}`}${tail ? `\nOutput (end):\n${tail}` : ''}`;
}

/** The revise verdict a failing check gives, whether it overrules an approval or is the whole review. */
export function checkFailedVerdict(check: BriefCheck, summary: string): ArchitectVerdict {
  return {
    verdict: 'revise',
    summary,
    corrections: [`The check "${check.command}" failed${check.exitCode === null || check.exitCode === undefined ? '' : ` (exit ${check.exitCode})`}. Make it pass without weakening it. Output (end): ${(check.output ?? '').trim().slice(-800)}`],
  };
}

/** What a review is told beside the brief, the builder's words and the changes. Each has its own room, so none can push another out. */
export interface ReviewExtras {
  /** What the turn under review was: one step of several. Said first, because it decides how everything after it is read. */
  scope?: string;
  /** What KAI itself found out about the turn. */
  facts?: readonly string[];
  /** What the builder wrote down for later steps. */
  stepNotes?: string;
  /** The builder's reply the last review read, when this turn only corrected it. */
  earlier?: string;
  /** "Done when" items an earlier review passed and nothing has touched since. */
  settled?: readonly string[];
  /** What the last review asked for; null on the first review of this work. */
  open?: readonly string[] | null;
  /** The answer can be given through the `submit_verdict` tool. */
  byTool?: boolean;
}

/** How much of the builder's reply a review reads. A written report is the work itself on a read-only task. */
export const BUILDER_REPLY_CHARS = 16_000;

/** A long text with its middle cut, never its ends: the opening says what was done and the report closes it. */
export function keepEnds(text: string, limit: number): string {
  const whole = text.trim();
  if (whole.length <= limit) return whole;
  const head = Math.floor(limit * 0.4);
  const tail = limit - head;
  return `${whole.slice(0, head)}\n\n[… ${(whole.length - limit).toLocaleString()} characters from the middle left out by KAI; they are not missing from the work …]\n\n${whole.slice(-tail)}`;
}

export function reviewPrompt(brief: ArchitectBrief, task: string, material: string, implementerNote: string, label: string, check?: BriefCheck | null, withWorker = false, publishNote?: string | null, extras: ReviewExtras = {}): string {
  const again = Array.isArray(extras.open);
  return [
    `[Architect · ${label}]`,
    'You are the Architect, reviewing the Implementer\'s work. You are read-only: do not edit files. Judge the work against the brief\'s "Done when" list and the original request. Be strict and specific: name what is wrong, not that it "could be better".',
    ...(extras.scope ? [extras.scope] : []),
    `Original request:\n${task}`,
    `Brief:\n${briefText(brief)}`,
    ...(extras.settled?.length ? [`Settled: earlier reviews passed these and nothing they rest on has changed since. Mark them met and do not raise them again:\n${extras.settled.map((item) => `- ${item}`).join('\n')}`] : []),
    ...(again ? [`This work was reviewed before. What that review asked for:\n${extras.open!.length ? extras.open!.map((item, index) => `${index + 1}. ${item}`).join('\n') : '(nothing specific)'}\nJudge whether those are done now. A problem that is new, and that this turn did not cause, goes in "laterIssues", never in "corrections": the finish line does not move.`] : []),
    `The Implementer's reply:\n${keepEnds(implementerNote, BUILDER_REPLY_CHARS) || '(none)'}`,
    ...(extras.earlier ? [`The reply the last review read, which this turn corrected. What it delivered still counts:\n${keepEnds(extras.earlier, 8_000)}`] : []),
    ...(extras.facts?.length ? [extras.facts.join('\n\n')] : []),
    ...(extras.stepNotes ? [`The builder's notes from its steps:\n${keepEnds(extras.stepNotes, 3_000)}`] : []),
    `What changed in the project:\n${material || '(no changes were found in the working tree)'}`,
    ...(check ? [checkSection(check)] : []),
    ...(publishNote ? [noPublishLine(publishNote, 'review')] : []),
    TASK_SCOPE_NOTE,
    // UI work is judged on what the builder saw in the browser, not only on the diff.
    ...(isUiTask(task, brief) ? [SEEN_REVIEW_RULE] : []),
    // A desktop delivery is judged on the app opening, not only on a file being on disk.
    ...(isDesktopDeliveryTask(task, brief) ? [LAUNCH_REVIEW_RULE] : []),
    [
      'Decide:',
      '- "approve": every "Done when" item holds. Then write "closing": two to six plain sentences for the person, saying what they asked for, what was done, what was checked and how it came out (only claim a check passed if the evidence above shows it did), and anything left for them. This closing is what they read when the task ends, so it must be truthful and must not read as a cost or round report.',
      '- "revise": the approach is right but specific things are wrong; list them in "corrections", each one fixable on its own.',
      '- "replan": the approach itself is wrong or the Implementer is going in circles; give a new "brief".',
      '- Fill "checklist" with every "Done when" item and whether it holds, with the evidence you checked (read the files, do not take the Implementer\'s word). "revise" must name at least one item that does not hold or one specific correction.',
      ...(withWorker ? ['A Worker model is available for mechanical fixes. For "revise", set "routine": true only if every correction is mechanical (a rename, a missing line, a listed edit); anything needing judgement stays with the Implementer.'] : []),
      'Leave out every field you do not need; never write null.',
      ...(extras.byTool ? [`Give the verdict by calling the ${SUBMIT_VERDICT_TOOL} tool, once. Only if you cannot call it, finish your reply with this line instead:`] : ['Finish your reply with its own line:']),
      `${ARCHITECT_VERDICT_SENTINEL} ${withWorker ? VERDICT_SHAPE_WITH_WORKER : VERDICT_SHAPE}`,
    ].join('\n'),
  ].join('\n\n');
}

export function correctionPrompt(verdict: ArchitectVerdict, brief: ArchitectBrief, label: string): string {
  const fixes = verdict.corrections.length
    ? verdict.corrections.map((item, index) => `${index + 1}. ${item}`).join('\n')
    : verdict.summary;
  return [
    `[Implementer · ${label}]`,
    'The Architect reviewed your work and sent it back. Fix exactly these, then stop. Do not redo what already passes. If the work is a written report, give the whole report again with the fixes in it, not only the changed part.',
    `Fixes:\n${fixes}`,
    `Still the brief:\n${briefText(brief)}`,
    BUILD_ACCESS_LINE,
    TEST_LINE,
    SELF_REVIEW_LINE,
    REPORT_LINE,
    `If you cannot make progress, end your reply with its own line: ${ARCHITECT_STUCK_SENTINEL} followed by one sentence on what blocks you.`,
  ].join('\n\n');
}

/** The review's mechanical corrections, handed to the Worker instead of the Implementer. */
export function workerCorrectionPrompt(verdict: ArchitectVerdict, brief: ArchitectBrief, label: string): string {
  const fixes = verdict.corrections.length ? verdict.corrections.map((item, index) => `${index + 1}. ${item}`).join('\n') : verdict.summary;
  return [
    `[Worker · ${label}]`,
    'You are the Worker. The Architect reviewed the work and found fixes that are mechanical. Make exactly these, then stop. Do not redo what already passes and do not change anything else.',
    `Fixes:\n${fixes}`,
    `Goal of the whole job: ${brief.goal}`,
    BUILD_ACCESS_LINE,
    TEST_LINE,
    PROCESS_HANDLING_LINE,
    SELF_REVIEW_LINE.replace('You are the Implementer.', 'You are the Worker.'),
    REPORT_LINE,
    `If a fix is not possible as written, end your reply with its own line: ${ARCHITECT_STUCK_SENTINEL} followed by one sentence on why.`,
  ].join('\n\n');
}

/** Rounds without a single plan item approved before a step-in is pointed back at the plan. */
export const ROUNDS_BEFORE_PLAN_NUDGE = 2;

/**
 * What a step-in is told when the run is rounds in and nothing in the plan is done: the first open item, and that work
 * outside the plan (such as getting an old app's dev server running) only earns a brief when that item needs it.
 * Null while the run is on course.
 */
export function planOffCourse(done: number, round: number, items: readonly string[]): string | null {
  if (done > 0 || round < ROUNDS_BEFORE_PLAN_NUDGE || items.length === 0) return null;
  return `Nothing in the plan is done yet after ${round} rounds (${items.length} item${items.length === 1 ? '' : 's'}). The first open item is: "${items[0]}". `
    + 'The new brief must move that item forward. Work outside the plan, such as getting an old app or its dev server running, is only worth a brief when that item cannot go on without it.';
}

export function stepInPrompt(brief: ArchitectBrief, task: string, why: string, material: string, label: string, workerLabel?: string, smallBuilder?: boolean, publishNote?: string | null): string {
  return [
    `[Architect · ${label}]`,
    'You are the Architect, and the Implementer is stuck. You are read-only: do not edit files and do not write the code yourself. Work out what is going wrong, then either give a corrected brief or point the Implementer in the right direction.',
    `Why you are stepping in:\n${why}`,
    `Original request:\n${task}`,
    `Current brief:\n${briefText(brief)}`,
    `What changed in the project so far:\n${material || '(nothing yet)'}`,
    'Break the work that is left into smaller, more concrete pieces than the last brief did: name the exact file and the exact change in each, so the Implementer cannot get stuck on the same thing again. Anything that needs a command, a browser or an edit goes to the Implementer as a step, never to you.',
    TASK_SCOPE_NOTE,
    `Finish your reply with its own line, a new brief that includes whatever the Implementer was missing:\n${ARCHITECT_BRIEF_SENTINEL} ${briefShape(workerLabel, smallBuilder)}`,
    SERVER_PLAN_NOTE,
    ...(smallBuilder ? [`${STEPS_NOTE} Steps already done stay done: list only what is left.`] : []),
    ...(workerLabel ? [WORKER_PLAN_NOTE(workerLabel)] : []),
    ...(publishNote ? [noPublishLine(publishNote, 'plan')] : []),
  ].join('\n\n');
}

// ---------------------------------------------------------------------------------------------------------------------
// Targets
// ---------------------------------------------------------------------------------------------------------------------

/** "Claude · opus" or "DeepSeek API · deepseek-v4-pro": what a person reads to know who is working. */
export function targetLabel(target: RoleTarget, agentNames: Readonly<Record<string, string>> = {}): string {
  if (target.execution === 'cli') {
    const name = agentNames[target.agent ?? ''] ?? target.agent ?? 'agent';
    return target.model ? `${name} · ${target.model}` : name;
  }
  const api = target.api;
  if (!api) return 'API';
  const preset = directProviderPreset(api.provider);
  const model = api.model || preset.defaultModel;
  return model ? `${preset.displayName} · ${model}` : preset.displayName;
}

/**
 * The access an Implementer runs with. Its whole job is to edit files, for every agent, CLI or API: Plan and a
 * custom setup without edit permission are read-only, and Ask waits for an approval a headless run cannot give, so the
 * Implementer would report itself stuck and no new brief could fix that. Everything short of Full becomes Auto-edit;
 * Full is already more than enough and stays as chosen.
 */
export function implementerAutonomy(autonomy: AutonomyMode): AutonomyMode {
  return autonomy === 'full' ? 'full' : 'autoEdit';
}

/** One builder's turn in a round: who builds, and what it is told. */
interface BuildTurn {
  role: 'implementer' | 'worker';
  prompt: string;
  /** Set when the turn is one step of a brief split for a local builder. */
  step?: { index: number; of: number };
  /** Another model builds this one turn; the builder of the run stays as it is. */
  target?: RoleTarget;
}

export interface RunBase {
  conversationId: string;
  route: RouteMode;
  autonomy: AutonomyMode;
  /** Used where a request needs an agent id and the target is an API: the schema asks for one, the API run ignores it. */
  placeholderAgent: AgentId;
}

/** The run request for one target. An API role runs direct: the proxy route would replace the role's own connection. */
export function requestForTarget(target: RoleTarget, base: RunBase, prompt: string, extra: Partial<AgentRunRequest> = {}): AgentRunRequest {
  if (target.execution === 'api') {
    return {
      conversationId: base.conversationId,
      prompt,
      agent: base.placeholderAgent,
      execution: 'api',
      route: 'direct',
      autonomy: base.autonomy,
      ...(target.api ? { apiConnection: target.api } : {}),
      // Both roles of a split work for Auto, which publishes nothing without asking.
      askBeforePublish: true,
      ...extra,
    };
  }
  return {
    conversationId: base.conversationId,
    prompt,
    agent: target.agent ?? base.placeholderAgent,
    execution: 'cli',
    route: base.route,
    autonomy: base.autonomy,
    ...(target.model ? { model: target.model } : {}),
    askBeforePublish: true,
    ...extra,
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// The Architect's side: plan, review, step in
// ---------------------------------------------------------------------------------------------------------------------

export interface TargetReadiness {
  ready: boolean;
  reason?: string;
}

export interface ArchitectCoachPorts {
  /**
   * Why a run in this conversation cannot commit or push (a build run, or a project with no repository or no remote),
   * or null when it can. `task` is the person's request: one that asks to commit or push keeps the commit in play.
   */
  publishingNote?(projectId: string, conversationId: string, task: string): Promise<string | null>;
  runAgent(request: AgentRunRequest, ownerWindowId: number): Promise<AgentRunResult>;
  /**
   * A bounded, read-only question in a conversation of its own: the request's conversation is never loaded, saved or
   * cancelled by it, and `signal` stops it when the run stops. This is how the Architect reads a typed message beside a
   * live builder turn. Optional: without it, conversational calls are ordinary runs.
   */
  runIsolated?(request: AgentRunRequest, signal?: AbortSignal): Promise<AgentRunResult>;
  /** Whether a target can run right now: a CLI that is signed in, an API with its key or its server reachable. */
  ready(target: RoleTarget): Promise<TargetReadiness>;
  /** The changes in the project's working tree, as text for the Architect to read; empty when there are none. */
  reviewMaterial(projectId: string): Promise<string>;
  /**
   * A fingerprint of the content of every changed file, for telling whether a turn changed anything. Without it the
   * review material is compared instead, which is bounded and so can miss an edit.
   */
  fingerprint?(projectId: string): Promise<string>;
  /** The project as it stands now, to compare with later; null when there is no Git repository to compare in. */
  snapshot?(projectId: string): Promise<TreeSnapshot | null>;
  /** What has changed since a snapshot: the files, their diffs and everything a report's claims may be checked against. */
  changesSince?(projectId: string, from: TreeSnapshot): Promise<TreeChanges | null>;
  /** Of these files, the ones written since a moment: how a file Git ignores is still found. */
  touchedSince?(projectId: string, files: readonly string[], since: number): Promise<string[]>;
  /** The project's own test command, when the brief names none. Run for information only, never to block. */
  suggestCheck?(projectId: string): Promise<string | null>;
  /** Runs a command in the project and says whether it passed. Only ever given a command that passed `isSafeCheckCommand`. */
  runCheck?(projectId: string, command: string, signal: AbortSignal): Promise<{ passed: boolean; exitCode: number | null; output: string }>;
  agentNames?(): Record<string, string>;
  /**
   * Told every plan and every verdict the Architect gives, so the project keeps its direction and decisions outside
   * the conversation. KAI calls it, not the Architect, so it happens whether or not the model remembers to. A failure
   * here never stops the run.
   */
  record?(projectId: string, note: ArchitectNote): Promise<void>;
  /** Writes a stepped brief to the run's step file (see step-file.ts), keeping notes already there. */
  writeSteps?(projectId: string, conversationId: string, brief: ArchitectBrief, task: string): Promise<string>;
  /** Ticks a step in the step file once its turn ends without getting stuck. */
  tickStep?(projectId: string, conversationId: string, index: number): Promise<void>;
  /** What the builder wrote under the notes heading, for the Architect. */
  stepNotes?(projectId: string, conversationId: string): Promise<string>;
}

export interface CoachContext {
  split: ArchitectSplit;
  projectId: string;
  base: RunBase;
  ownerWindowId: number;
  /** The composer's own context (skills, chosen files, chips, goal): the planning and first building turns carry it. */
  firstTurn?: Partial<AgentRunRequest>;
  /** Told when the Architect's stand-in works instead, so the person is never left guessing. */
  onFallback?: (message: string) => void;
  /** Accounts that have hit a usage limit in this run, by `limitKey`; every role on one is skipped from then on. */
  exhausted?: Set<string>;
  /** Told each time a role moves to another model because of a limit, so a switch is never silent. */
  onSwitch?: (message: string) => void;
  /**
   * Told each time the Architect's reply cannot be read as a brief, with the model's name, what was wrong and the
   * reply itself, so a failed parse is never silent and can be diagnosed after the fact.
   */
  onBriefFailure?: (message: string) => void;
  /** Said when KAI itself changes what the Architect planned — a brief step dropped for going against the task — so the change is never silent. */
  onLog?: (message: string) => void;
  /** True when the Implementer is a local model: the Architect is asked for steps, and each runs as its own turn. */
  smallBuilder?: boolean;
  /** Why this run cannot commit or push, when it cannot; set once per run from the `publishingNote` port. */
  publishNote?: string | null;
  /** What the task names outside the open project, and what the brief must account for; set once per run before planning. */
  foreignNote?: string | null;
  /** The project before any building: what a report's claims are checked against. */
  runStart?: TreeSnapshot | null;
  /** The project when the last piece of work was approved: what a review shows the changes since. */
  reviewFrom?: TreeSnapshot | null;
  /** What has passed and what is still asked for, kept by KAI across reviews (see architect-ledger.ts). */
  ledger?: ReviewLedger;
  /** The builder's reply the last review read, until that work is approved. */
  earlierReply?: string;
  /** Who built what is under review, when it was not the Implementer. */
  lastBuilder?: RoleTarget;
}

/** What a review came to. `readable` false means nobody could be got to give a verdict: the work has not been judged. */
export interface Reviewed {
  verdict: ArchitectVerdict;
  readable: boolean;
  label: string;
  fallbackUsed: boolean;
  costUsd: number;
  check: BriefCheck | null;
  /** This review found something newly done. */
  progress?: boolean;
}

/**
 * The account a target spends from. A usage limit belongs to the account, not to a model: Claude on opus and Claude on
 * sonnet share one subscription window, so a limit on one is a limit on both.
 */
export function limitKey(target: RoleTarget): string {
  if (target.execution === 'cli') return `cli:${target.agent ?? ''}`;
  return `api:${target.api?.provider ?? ''}:${target.api?.credentialId ?? ''}:${target.api?.baseUrl ?? ''}`;
}

/** Whether a failed run's message reads as a usage or rate limit. */
export function failedOnLimit(result: { error?: string | undefined; output?: string | undefined }): boolean {
  return detectRateLimit(result.error ?? result.output ?? '') !== null;
}

export class ArchitectUnavailableError extends Error {}

/** One reply the Architect gave that could not be read as a brief: which attempt, from whom, why, and the reply itself for the log. */
export interface BriefFailure {
  attempt: number;
  label: string;
  why: string;
  excerpt: string;
}

/**
 * Both planning replies were unreadable. The run stops here instead of working from the raw task: a brief-less run
 * hands supervision a task with no files, no checks and no plan, which is what ended the last one.
 */
export class ArchitectBriefError extends Error {
  constructor(readonly costUsd: number, readonly failures: readonly BriefFailure[]) {
    const latest = failures[failures.length - 1];
    super([
      `The Architect (${latest?.label ?? 'the chosen model'}) could not produce a readable brief after ${failures.length} attempts${latest ? `: ${latest.why.slice(0, 200)}` : ''}.`,
      'KAI stopped the run before the Implementer started; the task itself was not used as the brief.',
      'Choose a stronger Architect model — a top-tier planner — and start the task again.',
      latest?.excerpt ? `Its latest reply said: ${latest.excerpt.slice(0, 160)}` : '',
    ].filter(Boolean).join(' '));
  }
}

/** The person stopped a run while an agent was working. Not a failure, and never reported as one. */
export class RunStoppedError extends Error {
  constructor() {
    super('The run was stopped.');
  }
}

/** Everything the Architect does in a run. Shared by the Auto session and the normal-mode loop. */
export class ArchitectCoach {
  constructor(private readonly ports: ArchitectCoachPorts) {}

  names(): Readonly<Record<string, string>> {
    return this.ports.agentNames?.() ?? {};
  }

  label(target: RoleTarget): string {
    return targetLabel(target, this.names());
  }

  /** The Worker's label for prompts, or undefined when the split has none. */
  workerLabel(context: CoachContext): string | undefined {
    const worker = splitWorker(context.split);
    return worker ? this.label(worker) : undefined;
  }

  /** The Worker, when there is one and it can run now; null otherwise (the Implementer then does everything). */
  async workerTarget(context: CoachContext): Promise<{ target: RoleTarget | null; why?: string }> {
    const worker = splitWorker(context.split);
    if (!worker) return { target: null };
    const ready = await this.ports.ready(worker);
    return ready.ready ? { target: worker } : { target: null, why: `The Worker (${this.label(worker)}) is unavailable${ready.reason ? `: ${ready.reason}` : ''}, so the Implementer does the routine steps too.` };
  }

  /**
   * Who plays the Architect right now: the chosen one, else the fallback, else the Implementer. Said every time the
   * stand-in is used, because a silent swap would be exactly the thing the person asked KAI not to do.
   */
  async architectTarget(context: CoachContext): Promise<{ target: RoleTarget; fallbackUsed: boolean }> {
    const { split } = context;
    if (!architectSplitActive(split)) throw new ArchitectUnavailableError('The Architect / Implementer split is not set up.');
    const spent = (target: RoleTarget): boolean => context.exhausted?.has(limitKey(target)) === true;
    const limitReason = 'its usage limit is reached';
    const chosen = spent(split.architect) ? { ready: false, reason: limitReason } : await this.ports.ready(split.architect);
    if (chosen.ready) return { target: split.architect, fallbackUsed: false };
    // Next available, in order: the fallback the person chose, then whoever else is in the split. The Implementer comes
    // last whatever the order, because a model that reviews its own work is the weakest review there is.
    const builder = roleTargetKey(split.implementer);
    const standIn = split.fallback ?? split.implementer;
    const seen = new Set<string>();
    const candidates = [standIn, splitWorker(split), split.implementer]
      .filter((target): target is RoleTarget => target !== null && !seen.has(roleTargetKey(target)) && Boolean(seen.add(roleTargetKey(target))))
      .sort((a, b) => Number(roleTargetKey(a) === builder) - Number(roleTargetKey(b) === builder));
    let chosenStandIn: RoleTarget | null = null;
    let first: TargetReadiness = { ready: false };
    for (const candidate of candidates) {
      const ready = spent(candidate) ? { ready: false, reason: limitReason } : await this.ports.ready(candidate);
      if (roleTargetKey(candidate) === roleTargetKey(standIn)) first = ready;
      if (ready.ready) { chosenStandIn = candidate; break; }
    }
    if (!chosenStandIn) {
      throw new ArchitectUnavailableError(
        `The Architect (${this.label(split.architect)}) is unavailable${chosen.reason ? `: ${chosen.reason}` : ''}, and so is its stand-in (${this.label(standIn)})${first.reason ? `: ${first.reason}` : ''}.`,
      );
    }
    context.onFallback?.(
      `The Architect (${this.label(split.architect)}) is unavailable${chosen.reason ? `: ${chosen.reason}` : ''}. ${this.label(chosenStandIn)} is standing in.${roleTargetKey(chosenStandIn) === builder ? ' That is the Implementer, so it reviews its own work: choose a Fallback on another account in the split to avoid that.' : ''}`,
    );
    return { target: chosenStandIn, fallbackUsed: true };
  }

  /**
   * Who builds next when the current builder has hit a usage limit: the Worker, else the fallback, whichever is ready and
   * not itself spent. Null when there is nobody, and the run then fails or asks as it did before.
   */
  async nextBuilder(context: CoachContext, current: RoleTarget): Promise<RoleTarget | null> {
    const candidates = [splitWorker(context.split), context.split.fallback ?? null, context.split.architect]
      .filter((target): target is RoleTarget => target !== null && limitKey(target) !== limitKey(current) && !context.exhausted?.has(limitKey(target)));
    for (const candidate of candidates) {
      if ((await this.ports.ready(candidate)).ready) return candidate;
    }
    return null;
  }

  /** Whether this target built the work under review: its verdict is then said to be on its own work. */
  private ownWork(context: CoachContext, target: RoleTarget): boolean {
    const builder = context.lastBuilder ?? context.split.implementer;
    return Boolean(builder && roleTargetKey(builder) === roleTargetKey(target));
  }

  /** Another model to ask for a review that came back unreadable: any in the split but the ones already asked and the builder. */
  private async secondReviewer(context: CoachContext, asked: string): Promise<RoleTarget | null> {
    const candidates = [context.split.architect, context.split.fallback ?? null, splitWorker(context.split)];
    for (const target of candidates) {
      if (!target || this.label(target) === asked || this.ownWork(context, target) || context.exhausted?.has(limitKey(target))) continue;
      if ((await this.ports.ready(target)).ready) return target;
    }
    return null;
  }

  /**
   * A stronger model to build one turn with when a local builder is getting nowhere: the fallback, else the Architect's
   * own. Null when the builder is not a local model (another cloud model is a different one, not a stronger one) or
   * when nothing suitable can run.
   */
  async strongerBuilder(context: CoachContext, current: RoleTarget): Promise<RoleTarget | null> {
    if (!context.smallBuilder) return null;
    for (const target of [context.split.fallback ?? null, context.split.architect]) {
      if (!target || roleTargetKey(target) === roleTargetKey(current) || isSmallBuilder(target) || context.exhausted?.has(limitKey(target))) continue;
      if ((await this.ports.ready(target)).ready) return target;
    }
    return null;
  }

  /** Photographs the project before any building, once per run, so a review shows this work and not what was there before. */
  async begin(context: CoachContext): Promise<void> {
    context.ledger ??= newLedger();
    if (context.runStart !== undefined) return;
    context.runStart = (await this.ports.snapshot?.(context.projectId).catch(() => null)) ?? null;
    context.reviewFrom = context.runStart;
  }

  /** A piece of work passed: the next review starts from here, with a list of its own. */
  async approved(context: CoachContext): Promise<void> {
    startNextPiece(context.ledger ??= newLedger());
    context.earlierReply = undefined;
    if (context.reviewFrom) context.reviewFrom = (await this.ports.snapshot?.(context.projectId).catch(() => null)) ?? context.reviewFrom;
  }

  /** The changes a review reads: since the last approval where KAI can compare, everything uncommitted where it cannot. */
  private async changes(context: CoachContext): Promise<{ material: string; exact: TreeChanges | null }> {
    const exact = context.reviewFrom ? await this.ports.changesSince?.(context.projectId, context.reviewFrom).catch(() => null) ?? null : null;
    if (exact) return { material: exact.material, exact };
    return { material: await this.ports.reviewMaterial(context.projectId).catch(() => ''), exact: null };
  }

  async implementerTarget(context: CoachContext): Promise<RoleTarget> {
    const { split } = context;
    if (!architectSplitActive(split)) throw new ArchitectUnavailableError('The Architect / Implementer split is not set up.');
    const ready = await this.ports.ready(split.implementer);
    if (!ready.ready) {
      throw new ArchitectUnavailableError(`The Implementer (${this.label(split.implementer)}) is unavailable${ready.reason ? `: ${ready.reason}` : ''}.`);
    }
    return split.implementer;
  }

  /**
   * One read-only Architect run. Always a fresh session, so the Architect never inherits the Implementer's. The prompt
   * is built from the label of whoever is actually answering, which is only known once the fallback is settled.
   */
  private async ask(
    context: CoachContext,
    buildPrompt: (label: string, target: RoleTarget) => string,
    extra: Partial<AgentRunRequest> = {},
    options: { isolated?: boolean; signal?: AbortSignal; target?: RoleTarget } = {},
  ): Promise<{ output: string; label: string; fallbackUsed: boolean; costUsd: number; target: RoleTarget }> {
    // A usage limit moves the work to the next available model and the answer is asked for again; any other failure,
    // or running out of models, is reported as it always was. At most one switch per model in the split.
    for (let attempt = 0; ; attempt += 1) {
      const { target, fallbackUsed } = options.target ? { target: options.target, fallbackUsed: true } : await this.architectTarget(context);
      const request = requestForTarget(
        target,
        { ...context.base, autonomy: 'plan' },
        // The Architect runs read-only, and a CLI in plan mode refuses any tool that writes, the project plan tool
        // included: three refused calls a turn was all it got. KAI builds the plan from the brief, so it is told not to.
        `${buildPrompt(this.label(target), target)}\n\n${options.isolated ? 'Answer using the supplied conversation and task facts. Do not use tools; return the requested message JSON.' : 'Do not call update_plan or any other tool that writes: you are read-only, and KAI turns your brief into the plan.'}`,
        // KAI wrote this prompt, so the Architect's transcript shows it folded as KAI's, not as a wall of text from the person.
        { freshSession: true, displaySource: 'kai', ...extra },
      );
      // An isolated call asks the question in a conversation of its own, so reading a typed message never queues
      // behind a live builder turn and never touches the worker's session. Without the port it is a normal run.
      const result = options.isolated && this.ports.runIsolated
        ? await this.ports.runIsolated(request, options.signal)
        : await this.ports.runAgent(request, context.ownerWindowId);
      if (result.cancelled) throw new RunStoppedError();
      if (result.status === 'failed' || result.error) {
        if (context.exhausted && !options.target && attempt < 4 && failedOnLimit(result)) {
          context.exhausted.add(limitKey(target));
          context.onSwitch?.(`The Architect (${this.label(target)}) has reached its usage limit, so the next available model takes over.`);
          continue;
        }
        throw new Error(`The Architect (${this.label(target)}) could not answer: ${(result.error ?? result.output ?? '').slice(-400) || 'the run failed'}`);
      }
      return { output: result.output ?? '', label: this.label(target), fallbackUsed, costUsd: result.costUsd ?? 0, target };
    }
  }

  /**
   * One read-only Architect reply outside the plan-and-review cycle: reading the person's typed message against the
   * state of the run, or answering a question about settled work. The prompt is already built; the extra fields say
   * what the run it belongs to is. `isolated` asks it in a conversation of its own, so it runs beside a live builder
   * turn instead of behind it; `signal` cancels it when the run stops. Bounded the same way every other Architect
   * call is: fresh session, read-only, and a usage limit moves it to the next available model.
   */
  async askMessage(context: CoachContext, prompt: string, extra: Partial<AgentRunRequest> = {}, options: { isolated?: boolean; signal?: AbortSignal } = {}): Promise<{ output: string; label: string; fallbackUsed: boolean; costUsd: number }> {
    return this.ask(context, () => prompt, extra, options);
  }

  /** Hands a note to the port without waiting for it: the notes are a record, and a slow or failed write must not hold up the run. */
  private note(projectId: string, note: ArchitectNote): void {
    void Promise.resolve(this.ports.record?.(projectId, note)).catch(() => undefined);
  }

  /** Looks up, once per run, whether it can commit or push; the answer goes into every Architect prompt. */
  async publishing(context: CoachContext, task: string): Promise<string | null> {
    if (context.publishNote === undefined) {
      context.publishNote = (await this.ports.publishingNote?.(context.projectId, context.base.conversationId, task).catch(() => null)) ?? null;
    }
    return context.publishNote;
  }

  /**
   * Keeps a brief inside what the run can do wherever it is accepted: a step that plainly contradicts a "do not
   * commit" or "do not push" in the task is dropped, and so is a step that only commits or pushes when the run cannot
   * publish at all (see `noPublishLine`). The log says which steps went and why. Never a cut-off, and never silent.
   */
  withinTaskLimits(context: CoachContext, brief: ArchitectBrief, task: string): ArchitectBrief {
    const { brief: scoped, dropped } = briefWithinTask(brief, task);
    const messages: string[] = [];
    if (dropped.length) {
      const reasons = [
        NO_COMMIT_TASK.test(task) ? 'the task says do not commit' : null,
        NO_PUSH_TASK.test(task) ? 'the task says do not push' : null,
      ].filter((reason): reason is string => reason !== null);
      messages.push(`KAI dropped ${dropped.length === 1 ? 'a brief step' : `${dropped.length} brief steps`} that go against the task (${dropped.map((step) => `"${step}"`).join('; ')}): ${reasons.join(' and ')}.`);
    }
    // Chasing a commit this run cannot make is what made a finished run look stuck, round after round: the step is
    // left for the person, and when it was the brief's only work, there is nothing left to build.
    const leaving = context.publishNote
      ? [...(scoped.steps ?? []), ...(scoped.routine ?? [])].filter((step) => isPublishStep(step))
      : [];
    let final = scoped;
    if (leaving.length) {
      const keep = (step: string): boolean => !isPublishStep(step);
      final = {
        ...scoped,
        ...(scoped.steps ? { steps: scoped.steps.filter(keep) } : {}),
        ...(scoped.routine ? { routine: scoped.routine.filter(keep) } : {}),
      };
      if ((scoped.steps?.length ?? 0) + (scoped.routine?.length ?? 0) === leaving.length) final = { ...final, nothingLeft: true };
      messages.push(`KAI left ${leaving.length === 1 ? 'a brief step' : `${leaving.length} brief steps`} for you (${leaving.map((step) => `"${step}"`).join('; ')}): ${context.publishNote}`);
    }
    for (const message of messages) {
      if (context.onLog) context.onLog(message);
      else briefFailureLog?.(message);
    }
    return final;
  }

  async plan(context: CoachContext, task: string): Promise<{ brief: ArchitectBrief; readable: boolean; label: string; fallbackUsed: boolean; costUsd: number }> {
    await this.publishing(context, task);
    await this.begin(context);
    const answer = await this.ask(context, (label) => planPrompt(task, label, this.workerLabel(context), context.smallBuilder, context.publishNote, context.foreignNote), { ...(context.firstTurn ?? {}), splitRole: 'architect', taskText: task });
    let brief = parseBrief(answer.output);
    let costUsd = answer.costUsd;
    const failures: BriefFailure[] = [];
    // A reply that cannot be read as a brief is logged with what was wrong, then the model is told exactly that and
    // asked once more. A second failure stops the run: a brief-less task is what let a supervision stop end a run that
    // had nothing to supervise, so the raw task no longer stands in as the brief.
    if (!brief) {
      const first = this.briefFailure(1, answer.label, answer.output);
      failures.push(first);
      this.reportBriefFailure(context, first);
      const retry = await this.ask(
        context,
        (label) => `${planPrompt(task, label, this.workerLabel(context), context.smallBuilder, context.publishNote, context.foreignNote)}

Your last reply could not be read as a brief: ${first.why}. Planning is your whole job here: the Implementer, not you, runs commands and edits files, so put anything that needs running or editing into the brief as steps for it. Reply with only a short brief that ends with the ${ARCHITECT_BRIEF_SENTINEL} line, and write nothing after it. The line is the marker followed by JSON of this shape, for example:
${ARCHITECT_BRIEF_SENTINEL} {"goal": "one or two sentences", "files": ["path/to/touch"], "doneChecks": ["a checkable statement that must be true when done"]}`,
        { ...(context.firstTurn ?? {}), splitRole: 'architect', taskText: task },
      );
      costUsd += retry.costUsd;
      brief = parseBrief(retry.output);
      if (!brief) {
        const second = this.briefFailure(2, retry.label, retry.output);
        failures.push(second);
        this.reportBriefFailure(context, second);
        throw new ArchitectBriefError(costUsd, failures);
      }
    }
    // The task's own limits hold even over the plan: a step that plainly contradicts a "do not commit" is dropped,
    // said in the log, before the brief is remembered or used.
    brief = this.withinTaskLimits(context, brief, task);
    // Filed where the parts of KAI that see the builder's turns but not the plan can find it — the cloud supervisor's
    // prompt in ipc.ts reads it by this conversation, so a brief never leaves the reviewer staring at blank lines.
    rememberRunBrief(context.base.conversationId, brief);
    this.note(context.projectId, { kind: 'plan', title: brief.goal, lines: [briefText(brief)] });
    return { brief, readable: true, label: answer.label, fallbackUsed: answer.fallbackUsed, costUsd };
  }

  /**
   * Says one failed parse where the run keeps its log when it has a hook for it, and in the app's diagnostics log when
   * it has none — a failure with nowhere to be written is the one this fix exists to end.
   */
  private reportBriefFailure(context: CoachContext, failure: BriefFailure): void {
    const message = this.briefFailureMessage(failure);
    if (context.onBriefFailure) context.onBriefFailure(message);
    else briefFailureLog?.(message);
  }

  /** What went wrong with one unreadable reply, with the reply itself prepared for the log: cut to the cap, secrets removed. */
  private briefFailure(attempt: number, label: string, output: string): BriefFailure {
    return { attempt, label, why: briefParseFailure(output) ?? 'the brief could not be read', excerpt: logExcerpt(output) };
  }

  /** The line the log gets for one failed parse: the model's name, which attempt it was, why it failed, and the reply. */
  private briefFailureMessage(failure: BriefFailure): string {
    return `The Architect (${failure.label}) could not be read as a brief on reply ${failure.attempt}: ${failure.why}. Its reply (up to ${BRIEF_LOG_REPLY_CHARS} characters, secrets removed): ${failure.excerpt}`;
  }

  /**
   * Runs the brief's check command, when it has one. A command the Architect wrote is only run if it is a plain test or
   * check command: the Architect is read-only, and this must not be a way round that. Anything else is skipped and said so.
   */
  async runBriefCheck(projectId: string, brief: ArchitectBrief, signal: AbortSignal | undefined): Promise<BriefCheck | null> {
    let command = brief.checkCommand?.trim();
    let auto = false;
    if (!command) {
      // No check in the brief: the project's own test script is the next best thing to look at, but only as information.
      command = (await this.ports.suggestCheck?.(projectId).catch(() => null))?.trim() || undefined;
      if (!command || !this.ports.runCheck || !isSafeCheckCommand(command)) return null;
      auto = true;
    }
    if (!isSafeCheckCommand(command)) return { command, ran: false, skipped: 'it is not a plain test or check command, so KAI will not run it' };
    if (!this.ports.runCheck) return { command, ran: false, skipped: 'this build cannot run checks' };
    try {
      const result = await this.ports.runCheck(projectId, command, signal ?? new AbortController().signal);
      return { command, ran: true, passed: result.passed, exitCode: result.exitCode, output: result.output.slice(-2_000), ...(auto ? { auto } : {}) };
    } catch (error) {
      if (signal?.aborted) throw new RunStoppedError();
      return { command, ran: false, skipped: `it could not be started: ${error instanceof Error ? error.message : String(error)}`, ...(auto ? { auto } : {}) };
    }
  }

  async review(
    context: CoachContext,
    brief: ArchitectBrief,
    task: string,
    implementerNote: string,
    signal?: AbortSignal,
    /** The check, when the loop already ran it before asking for a review. */
    ranCheck?: BriefCheck | null,
    /** True when the turn under review was one step of a stepped brief. */
    stepMode = false,
    extras: Pick<ReviewExtras, 'scope' | 'facts' | 'stepNotes'> = {},
  ): Promise<Reviewed> {
    await this.publishing(context, task);
    const ledger = context.ledger ??= newLedger();
    const { material: rawMaterial, exact } = await this.changes(context);
    const material = trimReviewMaterial(rawMaterial)
      || (exact ? '(this work changed no files in the project. Changes that were there before it began are not shown; read the files to see how they stand)' : '');
    const check = ranCheck !== undefined ? ranCheck : await this.runBriefCheck(context.projectId, brief, signal);
    // What the Implementer says it did, set beside what the working tree shows. The diff wins.
    const report = parseReport(implementerNote);
    const known = [...(exact?.known ?? [])];
    if (report?.filesChanged.length && context.runStart) {
      // Git does not list a file it ignores, so a true report about one would read as a false claim.
      known.push(...await this.ports.touchedSince?.(context.projectId, report.filesChanged, context.runStart.at).catch(() => []) ?? []);
      // Edited and committed since the run began, in a piece of work already approved.
      if (context.reviewFrom !== context.runStart) known.push(...(await this.ports.changesSince?.(context.projectId, context.runStart).catch(() => null))?.known ?? []);
    }
    const crossCheck = crossCheckReport(report, rawMaterial, known);
    const guard = testGuardNote(weakenedTestFlags(rawMaterial));
    const now = exact ? await this.ports.snapshot?.(context.projectId).catch(() => null) ?? null : null;
    const told: ReviewExtras = {
      ...extras,
      facts: [...(extras.facts ?? []), crossCheck.lines.join('\n'), ...(guard ? [guard] : [])],
      ...(context.earlierReply ? { earlier: context.earlierReply } : {}),
      settled: stepMode ? [] : settledItems(ledger, now),
      open: ledger.open,
    };
    const withWorker = splitWorker(context.split) !== null;
    const conversationId = context.base.conversationId;
    let costUsd = 0;
    // A verdict given through the tool wins over whatever the reply says; both are read by the same reader.
    const reviewer = async (prompt: (label: string, target: RoleTarget) => string, target?: RoleTarget) => {
      expectVerdict(conversationId);
      try {
        const answer = await this.ask(context, prompt, { splitRole: 'architect', taskText: task }, target ? { target } : {});
        costUsd += answer.costUsd;
        const given = takeVerdict(conversationId);
        const read = given ? { value: given, why: undefined } : readVerdict(answer.output);
        return { answer, verdict: read.value ? scopeServerRules(read.value) : null, why: read.why ?? '' };
      } finally {
        takeVerdict(conversationId);
      }
    };
    const full = (label: string, target: RoleTarget): string =>
      reviewPrompt(brief, task, material, implementerNote, label, check, withWorker, context.publishNote, { ...told, byTool: target.execution === 'api' });
    // A second try that fails is no reason to end the run: the first reply is still the one to report on.
    const giveUp = (error: unknown): null => {
      if (error instanceof RunStoppedError) throw error;
      context.onLog?.(error instanceof Error ? error.message : String(error));
      return null;
    };
    let turn = await reviewer(full);
    if (!turn.verdict) {
      const failed = turn;
      context.onLog?.(`The review from ${failed.answer.label} could not be read: ${failed.why}. Asking it to give the verdict again.`);
      turn = await reviewer((label) => verdictRetryPrompt(label, failed.answer.output, withWorker, failed.why), failed.answer.target).catch(giveUp) ?? failed;
    }
    if (!turn.verdict && !signal?.aborted) {
      const other = await this.secondReviewer(context, turn.answer.label);
      if (other) {
        context.onLog?.(`Still not readable, so ${this.label(other)} reviews the work instead.`);
        turn = await reviewer(full, other).catch(giveUp) ?? turn;
      }
    }
    const { answer } = turn;
    const label = this.ownWork(context, answer.target) ? `${answer.label}, reviewing its own work` : answer.label;
    if (!turn.verdict) {
      // Not a finding about the work, so nothing goes back to the builder. The caller asks the person.
      return {
        verdict: { verdict: 'revise', summary: `No verdict KAI could read: ${turn.why || 'the reply had none'}.`, corrections: [] },
        readable: false, label, fallbackUsed: answer.fallbackUsed, costUsd, check, progress: false,
      };
    }
    context.earlierReply = implementerNote;
    const held = holdToFinishLine(ledger, settleVerdict(turn.verdict, stepMode), {
      doneChecks: brief.doneChecks, stepMode, snapshot: now, changedNow: exact?.paths ?? changedPaths(rawMaterial),
    });
    if (held.note) context.onLog?.(held.note);
    const parsed = held.verdict;
    // A failing check overrules an approval: the Architect read the diff, but the work does not do what the brief said.
    // So does a report that names changes the project does not have: an approval cannot rest on a claim nothing backs.
    const checkFailed = parsed.verdict === 'approve' && check?.ran === true && check.passed === false && !check.auto;
    const unbacked = parsed.verdict === 'approve' && crossCheck.missing.length > 0;
    const verdict = checkFailed
      ? checkFailedVerdict(check, 'Approved on reading, but the brief\'s check command failed, so the work is sent back.')
      : unbacked
        ? {
            verdict: 'revise' as const,
            summary: 'Approved on reading, but the Implementer\'s report names changes that are not in the project, so the work is sent back.',
            corrections: [`Your report says ${crossCheck.missing.join(', ')} changed, but nothing in the project shows it. Make the change, or correct the report.`],
          }
        : parsed;
    this.note(context.projectId, {
      kind: verdict.verdict === 'approve' ? 'approved' : verdict.verdict === 'replan' ? 'replan' : 'revise',
      title: brief.goal,
      lines: [verdict.summary, ...verdict.corrections.map((correction) => `- ${correction}`)],
    });
    return { verdict, readable: true, label, fallbackUsed: answer.fallbackUsed, costUsd, check, progress: held.progress && !checkFailed && !unbacked };
  }

  /** The Architect steps in: a new brief, or a pointer, after a review. */
  async stepIn(
    context: CoachContext,
    brief: ArchitectBrief,
    task: string,
    why: string,
  ): Promise<{ brief: ArchitectBrief; readable: boolean; label: string; fallbackUsed: boolean; costUsd: number }> {
    await this.publishing(context, task);
    const material = trimReviewMaterial((await this.changes(context)).material);
    const answer = await this.ask(context, (label) => stepInPrompt(brief, task, why, material, label, this.workerLabel(context), context.smallBuilder, context.publishNote), { splitRole: 'architect', taskText: task });
    const parsed = parseBrief(answer.output);
    const next = parsed ? this.withinTaskLimits(context, parsed, task) : null;
    if (next) this.note(context.projectId, { kind: 'step-in', title: next.goal, lines: [`Why: ${why.slice(0, 400)}`, briefText(next)] });
    // The brief the run goes on with — the new one, or the old one when the step-in reply could not be read — is what
    // the supervisor should be shown from here on.
    rememberRunBrief(context.base.conversationId, next ?? brief);
    // The builder starts on a new brief, so the next review sets its own list.
    startNextPiece(context.ledger ??= newLedger());
    return { brief: next ?? brief, readable: next !== null, label: answer.label, fallbackUsed: answer.fallbackUsed, costUsd: answer.costUsd };
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// The normal-mode loop
// ---------------------------------------------------------------------------------------------------------------------

export interface ArchitectLoopPorts extends ArchitectCoachPorts {
  settings?(): Promise<AppSettings>;
  cancelAgent(conversationId: string): boolean;
  /** True while the person has this conversation set to run on its own. */
  onItsOwn?(conversationId: string): Promise<boolean>;
  /**
   * A bounded, read-only question asked in isolation: a fresh conversation the person's transcript never sees, no
   * tools, no saving, and cancelled when the run is. This is how the Architect reads a typed message or answers a
   * status question while a builder turn is live, without queueing behind it or touching the worker's session.
   * Without it, conversational calls fall back to `runAgent`.
   */
  runIsolated?(request: AgentRunRequest, signal?: AbortSignal): Promise<AgentRunResult>;
  /**
   * Keeps the back-and-forth of a conversation — the person's typed messages and the Architect's conversational
   * replies — in the real transcript, so it is there when the tab reopens and not only on the status. The loop calls
   * it only at a safe boundary, when no builder turn holds the conversation, and marks each turn persisted once.
   * Optional: without it the exchange lives on the status alone.
   */
  saveDialogue?(conversationId: string, turns: readonly DialogueTurn[]): Promise<void>;
  /**
   * The split a conversation was last run with, for a message typed after a restart where no run is in memory. Null
   * when the conversation carries no split. Without it, a settled question after a restart cannot be answered.
   */
  loadSplit?(conversationId: string): Promise<ArchitectSplit | null>;
  loadConversation?(conversationId: string): Promise<ConversationRecord | null>;
  /** Opens a blank conversation for a task started with none, and shows it in the window. Without it one must be given. */
  openNewConversation?(projectId: string, title: string, ownerWindowId: number): Promise<{ id: string }>;
  /**
   * Puts the composer's own agent, mode, route and access back on the conversation once the run ends. Each role's run
   * records itself as the conversation's agent, so without this a tab reopened elsewhere would show whichever role ran last.
   */
  restoreComposer?(conversationId: string, composer: ComposerRecord): Promise<void>;
  /** Saves the split on the conversation, so the tab comes back with the same Architect and Implementer. */
  rememberSplit?(conversationId: string, split: ArchitectSplit, input?: ArchitectRunInput): Promise<void>;
  announce(ownerWindowId: number, status: ArchitectStatus): void;
  now(): number;
  /**
   * Keeps the Architect's closing account of a settled run in the conversation itself, so it is there when the tab is
   * reopened and not only while the run's status lives. Optional: without it the account lives on the status alone.
   */
  saveClosing?(conversationId: string, closing: ArchitectClosing, deliveryId?: string): Promise<void>;
  /**
   * When the builder is blocked on the project's dev servers, the action that clears it (see `serverOffer`), offered to
   * the person as a button beside Continue. Null when there is nothing to offer.
   */
  serverBlocker?(projectId: string): Promise<Offer | null>;
  /**
   * The open project's own folder, so a run can warn when the task names a folder outside it: KAI watches changes,
   * runs its terminal and keeps its notes in the open project only, so work elsewhere can look like no change. Null
   * when the project has no folder. Without the port, no warning is given.
   */
  projectRoot?(projectId: string): Promise<string | null>;
}

/** A run with its conversation settled: given, or just opened. */
type ResolvedRun = ArchitectRunInput & { conversationId: string };

/** What the composer showed when the run was started. */
export interface ComposerRecord {
  agent: AgentId;
  execution: 'cli' | 'api';
  route: RouteMode;
  autonomy: AutonomyMode;
}

/** One turn of the conversation between the person and the Architect, kept in the real transcript. */
export interface DialogueTurn {
  id?: string;
  clientMessageId?: string;
  role: 'user' | 'assistant';
  text: string;
}

interface ActiveLoop {
  runId: string;
  history?: string;
  split: ArchitectSplit;
  composer: ComposerRecord;
  controller: AbortController;
  ownerWindowId: number;
  done: Promise<void>;
  /** Set while the loop is parked on the person's Continue / Finish; `takeOffer` when they chose the offered action. */
  waiting: ((carryOn: boolean, takeOffer?: boolean) => void) | null;
  /** The person ended the Implementer's turn on purpose, to hand the work to the Architect rather than stop the run. */
  handoff: boolean;
  /** What the hand-off says about why the turn ended. */
  handoffReason: string;
  /** The run as it was asked for, so a typed message can be read against the task it belongs to. */
  input: ResolvedRun;
  /**
   * Words the person typed that steer the work, kept for the whole run: every builder turn, review and step-in sees
   * them, so a decision carries forward instead of being spliced into one round and forgotten. Capped when used.
   */
  standing: string[];
  /** Words typed that a round has not applied yet: checked before an approval settles, so a mid-build correction
   *  cannot be lost to it. */
  pending: string[];
  /** The standing text the last round applied, so the log says "your words reach the work" once, not every round. */
  standingAppliedText: string;
  /** The conversation between the person and the Architect, buffered until a safe boundary, then persisted once. */
  dialogue: DialogueTurn[];
  /** One typed message is read at a time: the chain keeps a second message from racing the first. */
  typed: Promise<void> | null;
  /** Typed messages still being read or waiting their turn, counted so an approval waits for them. */
  readingCount: number;
  /** Set the moment the run settles, so a message arriving mid-settlement is answered about the settled run. */
  settled: boolean;
  /** New work the person typed for after this run: it starts once this one has settled, never beside it. */
  followUp: string | null;
  /** The run's own coach context, reused by any side call so a model a limit exhausted stays exhausted. */
  context?: CoachContext;
}

/** Plan → implement → review → correct, for a normal send. The same Architect that Auto uses, without Auto's check loop. */
export class ArchitectLoop {
  private readonly runs = new Map<string, ActiveLoop>();
  private readonly starting = new Set<string>();
  private readonly statuses = new Map<string, ArchitectStatus>();
  /**
   * What the last run in each conversation was, kept after it settles: the split, the task, the window and the
   * Architect's closing. A question typed about finished work is still answered by the same Architect, from the same
   * record, without starting anything.
   */
  private readonly rememberedSplit = new Map<string, ArchitectSplit>();
  private readonly rememberedTask = new Map<string, string>();
  private readonly rememberedOwner = new Map<string, number>();
  private readonly rememberedComposer = new Map<string, ComposerRecord>();
  /** How many builder/architect turns of the conversation are in flight: the dialogue is written only at zero. */
  private readonly mainRunsInFlight = new Map<string, number>();
  private readonly dialogueBuffers = new Map<string, { turns: DialogueTurn[]; flushed: number; writing: Promise<void> }>();
  private readonly settledMessages = new Map<string, Promise<unknown>>();
  readonly coach: ArchitectCoach;
  private readonly ports: ArchitectLoopPorts;

  constructor(ports: ArchitectLoopPorts) {
    // Every builder/architect turn of the conversation is counted while it runs, so the back-and-forth is written to
    // the transcript only when none holds it. Conversational reads go through `runIsolated`, never this path, so they
    // are not counted and never queue behind a live turn.
    this.ports = {
      ...ports,
      runAgent: async (request, ownerWindowId) => {
        const id = request.conversationId;
        this.mainRunsInFlight.set(id, (this.mainRunsInFlight.get(id) ?? 0) + 1);
        await this.flushDialogue(id, true);
        try {
          return await ports.runAgent(request, ownerWindowId);
        } finally {
          const left = (this.mainRunsInFlight.get(id) ?? 1) - 1;
          this.mainRunsInFlight.set(id, left);
          if (left <= 0) await this.flushDialogue(id);
        }
      },
    };
    this.coach = new ArchitectCoach(this.ports);
  }

  /**
   * The conversation's back-and-forth, written to the real transcript only when no builder turn holds it: a run that
   * is mid-turn keeps its own copy of the conversation and would overwrite anything written under it. Each turn is
   * marked persisted once, so a flush never writes the same turn twice, and a failed save is retried at the next
   * boundary rather than dropped.
   */
  private async flushDialogue(conversationId: string, boundary = false): Promise<void> {
    const buffer = this.dialogueBuffers.get(conversationId);
    if (!buffer || (!boundary && (this.mainRunsInFlight.get(conversationId) ?? 0) > 0)) return;
    const write = buffer.writing.then(async () => {
      if (!boundary && (this.mainRunsInFlight.get(conversationId) ?? 0) > 0) return;
      const end = buffer.turns.length;
      const pending = buffer.turns.slice(buffer.flushed, end);
      if (!pending.length) return;
      try {
        await this.ports.saveDialogue?.(conversationId, pending);
        buffer.flushed = end;
      } catch {
        if (this.statuses.has(conversationId)) this.record(conversationId, this.rememberedOwner.get(conversationId) ?? 0, null,
          'The conversation could not be saved. Your messages are still buffered; the next boundary will retry.');
      }
    });
    buffer.writing = write;
    await write;
  }

  /** Buffers one turn of the conversation to be written at the next safe boundary. */
  private bufferDialogue(conversationId: string, turn: DialogueTurn): void {
    const entry = { ...turn, id: turn.id ?? `architect_${crypto.randomUUID()}` };
    let buffer = this.dialogueBuffers.get(conversationId);
    if (!buffer) {
      buffer = { turns: [], flushed: 0, writing: Promise.resolve() };
      this.dialogueBuffers.set(conversationId, buffer);
    }
    buffer.turns.push(entry);
    this.runs.get(conversationId)?.dialogue.push(entry);
  }

  status(conversationId: string): ArchitectStatus | null {
    return this.statuses.get(conversationId) ?? null;
  }

  isRunning(conversationId: string): boolean {
    return this.runs.has(conversationId);
  }

  async start(requested: ArchitectRunInput, ownerWindowId: number, userRecorded = false): Promise<ArchitectStatus> {
    if (!architectSplitActive(requested.split)) throw new Error('Choose an Architect and an Implementer first.');
    let conversationId = requested.conversationId;
    if (!conversationId) {
      if (!this.ports.openNewConversation) throw new Error('A conversation is needed to run in.');
      conversationId = (await this.ports.openNewConversation(requested.projectId, requested.prompt.slice(0, 64), ownerWindowId)).id;
    }
    const input: ResolvedRun = { ...requested, conversationId };
    if (this.runs.has(input.conversationId) || this.starting.has(input.conversationId)) throw new Error('The Architect is already working on this conversation.');
    this.starting.add(input.conversationId);
    try {
      await this.ports.rememberSplit?.(input.conversationId, input.split, input);
      const active: ActiveLoop = {
        runId: crypto.randomUUID(),
        split: input.split,
        composer: { agent: input.agent, execution: input.execution ?? 'cli', route: input.route, autonomy: input.autonomy },
        controller: new AbortController(),
        ownerWindowId,
        done: Promise.resolve(),
        waiting: null,
        handoff: false,
        handoffReason: '',
        input,
        standing: [],
        pending: [],
        standingAppliedText: '',
        dialogue: [],
        typed: null,
        readingCount: 0,
        settled: false,
        followUp: null,
      };
      const saved = await this.ports.loadConversation?.(conversationId).catch(() => null);
      active.history = this.savedDialogue(saved ?? null);
      const status = this.fresh(input);
      this.runs.set(input.conversationId, active);
      this.statuses.set(input.conversationId, status);
      this.rememberedSplit.set(input.conversationId, input.split);
      this.rememberedTask.set(input.conversationId, requested.prompt);
      this.rememberedOwner.set(input.conversationId, ownerWindowId);
      this.rememberedComposer.set(input.conversationId, active.composer);
      if (!userRecorded) this.bufferDialogue(conversationId, { role: 'user', text: input.prompt,
        ...(input.clientMessageId ? { id: `architect_user_${input.clientMessageId}`, clientMessageId: input.clientMessageId } : {}) });
      this.phase(input.conversationId, ownerWindowId, 'preparing', null, 'Checking that both agents are ready.');
      active.done = this.drive(input, active).finally(() => {
        this.runs.delete(input.conversationId);
        // New work the person typed for after this run starts here, once the run is out of the way: never beside it.
        const followUp = active.followUp;
        active.followUp = null;
        if (followUp) void this.startFollowUp(input.conversationId, followUp, ownerWindowId).catch((error: unknown) => {
          this.record(input.conversationId, ownerWindowId, null, `The follow-up could not start: ${error instanceof Error ? error.message : String(error)}`);
        });
      });
      return status;
    } finally { this.starting.delete(input.conversationId); }
  }

  async stop(conversationId: string): Promise<ArchitectStatus | null> {
    const active = this.runs.get(conversationId);
    if (!active) return this.status(conversationId);
    // A stop ends the run and anything asked to follow it: new work typed mid-run starts on its own account later,
    // not as the tail of a run the person has just ended.
    active.followUp = null;
    active.controller.abort(new Error('Stopped.'));
    active.waiting?.(false);
    this.ports.cancelAgent(conversationId);
    await active.done.catch(() => undefined);
    return this.status(conversationId);
  }

  /**
   * Ends the Implementer's current turn and has the Architect step in, instead of stopping the whole run. For a turn that
   * is going in circles: the work done so far stays, and the Architect reads it. Does nothing when no turn is running.
   */
  handoff(conversationId: string, reason = 'you ended this turn because it was going in circles'): ArchitectStatus | null {
    const active = this.runs.get(conversationId);
    if (active && !active.waiting && this.status(conversationId)?.role === 'implementer') {
      active.handoff = true;
      active.handoffReason = reason;
      this.ports.cancelAgent(conversationId);
    }
    return this.status(conversationId);
  }

  /**
   * The person's answer to a Continue / Finish question. The buttons stay exactly as they were; `message` is any
   * words typed beside them, kept with the work instead of being only a yes or a no.
   */
  answer(conversationId: string, carryOn: boolean, takeOffer = false, message?: string): ArchitectStatus | null {
    const active = this.runs.get(conversationId);
    if (!active) return this.status(conversationId);
    const words = message?.trim();
    if (words) {
      // Words typed beside the buttons steer the work from here on, and reach the transcript at the next boundary.
      active.standing.push(words.slice(0, 4_000));
      this.bufferDialogue(conversationId, { role: 'user', text: words });
    }
    active.waiting?.(carryOn, takeOffer);
    return this.status(conversationId);
  }

  /**
   * Something the person typed while the split run is going or parked. It is never a new task and never a second run:
   * the Architect reads it against the current state — the parked question, the brief, the decisions already made —
   * and the reading decides what happens. A typed answer clears the wait with the words kept; a question is answered
   * conversationally and builds nothing; a correction is steered in at the next boundary; new work waits for the run
   * to settle; a stop ends the run. Messages are read one at a time, so none is dropped and none races another.
   */
  async respond(conversationId: string, message: string, ownerWindowId?: number, clientMessageId?: string, composer?: ComposerRecord): Promise<ArchitectStatus | null> {
    if (ownerWindowId !== undefined) this.rememberedOwner.set(conversationId, ownerWindowId);
    if (composer) {
      this.rememberedComposer.set(conversationId, composer);
      const current = this.runs.get(conversationId);
      if (current) current.composer = composer;
    }
    if (clientMessageId) {
      const buffered = this.dialogueBuffers.get(conversationId)?.turns.some((turn) => turn.clientMessageId === clientMessageId);
      const saved = buffered ? null : await this.ports.loadConversation?.(conversationId);
      if (buffered || saved?.turns.some((turn) => turn.clientMessageId === clientMessageId)) return this.status(conversationId);
    }
    const active = this.runs.get(conversationId);
    if (active?.settled) {
      await active.done;
      return this.respond(conversationId, message, ownerWindowId, clientMessageId, composer);
    }
    if (active) {
      // The person's words go to the transcript at the next safe boundary, and are read one message at a time so a
      // second message never races the first.
      this.bufferDialogue(conversationId, { role: 'user', text: message,
        ...(clientMessageId ? { id: `architect_user_${clientMessageId}`, clientMessageId } : {}) });
      const previous = active.typed ?? Promise.resolve();
      active.readingCount += 1;
      const task = previous
        .then(() => this.readTypedMessage(conversationId, active, message))
        .catch((error: unknown) => {
          const reply = `I could not handle that message: ${error instanceof Error ? error.message : String(error)}. Your message is kept; retry it or use the run controls.`;
          this.rememberMessage(conversationId, reply);
          this.bufferDialogue(conversationId, { role: 'assistant', text: reply });
        })
        .finally(() => { active.readingCount -= 1; if (active.typed === task) active.typed = null; });
      active.typed = task;
      await task;
      await this.flushDialogue(conversationId);
      return this.status(conversationId);
    }
    const previous = this.settledMessages.get(conversationId) ?? Promise.resolve();
    const reply = previous.catch(() => undefined).then(() => this.runs.has(conversationId)
      ? this.respond(conversationId, message, ownerWindowId, clientMessageId, composer)
      : this.respondSettled(conversationId, message, clientMessageId));
    this.settledMessages.set(conversationId, reply);
    try { return await reply; }
    finally { if (this.settledMessages.get(conversationId) === reply) this.settledMessages.delete(conversationId); }
  }

  private savedDialogue(saved: ConversationRecord | null): string {
    return (saved?.turns ?? []).filter((turn) => turn.displaySource !== 'kai'
      && !/<<KAI_(?:BRIEF|VERDICT|REPORT)>>/.test(turn.text))
      .slice(-12).map((turn) => `${turn.role}: ${turn.text.slice(0, 1_000)}`).join('\n').slice(-10_000);
  }

  /**
   * A typed message to a conversation whose run has settled — or after a restart, where no run is in memory. The
   * Architect reads it against the saved record: a question about the finished work is answered conversationally and
   * builds nothing; real new work, or a correction that needs doing, starts a fresh run on the conversation's own
   * split and the choices it last ran with. A status question never starts a build, and finished work is never
   * rebuilt.
   */
  private async respondSettled(conversationId: string, message: string, clientMessageId?: string, userRecorded = false): Promise<ArchitectStatus | null> {
    let status = this.status(conversationId);
    const saved = await this.ports.loadConversation?.(conversationId).catch(() => null);
    const owner = this.rememberedOwner.get(conversationId) ?? 0;
    // The split: the remembered one, or the one the conversation carries after a restart.
    let split = this.rememberedSplit.get(conversationId) ?? null;
    split ??= saved?.architect ?? null;
    if (!split && this.ports.loadSplit) split = await this.ports.loadSplit(conversationId).catch(() => null);
    if (!split || !architectSplitActive(split)) {
      throw new Error('There is no saved Architect conversation here. Start your task with Architect and Implementer enabled.');
    }
    const projectId = status?.projectId ?? saved?.projectId ?? '';
    const task = this.rememberedTask.get(conversationId) ?? saved?.architectTask ?? '';
    const composer = this.rememberedComposer.get(conversationId) ?? (saved ? {
      agent: saved.activeAgent ?? split.architect!.agent ?? 'claude', execution: saved.execution ?? 'cli',
      route: saved.route ?? 'direct', autonomy: saved.autonomy ?? 'autoEdit',
    } : undefined);
    if (!projectId) throw new Error('This conversation is not attached to a project.');
    if (!status) {
      status = this.fresh({ conversationId, projectId, prompt: task || message, split, route: composer?.route ?? 'direct',
        autonomy: composer?.autonomy ?? 'autoEdit', agent: composer?.agent ?? 'claude' });
      status.phase = saved?.architectClosing?.outcome === 'failed' ? 'failed'
        : saved?.architectClosing?.outcome === 'stopped' ? 'stopped' : 'finished';
      status.closing = saved?.architectClosing ?? null;
      this.statuses.set(conversationId, status);
    }
    this.rememberedSplit.set(conversationId, split);
    if (!userRecorded) this.bufferDialogue(conversationId, { role: 'user', text: message,
      ...(clientMessageId ? { id: `architect_user_${clientMessageId}`, clientMessageId } : {}) });
    const context: CoachContext = {
      split,
      projectId,
      base: {
        conversationId,
        route: composer?.route ?? 'direct',
        autonomy: composer?.autonomy ?? 'autoEdit',
        placeholderAgent: composer?.agent ?? split.architect?.agent ?? 'claude',
      },
      ownerWindowId: owner,
      exhausted: new Set<string>(),
    };
    const settledState = [
      'The task this conversation was about has settled.',
      `The task was: ${task.slice(0, 1_500)}`,
      status?.closing ? `KAI closed it with: ${status.closing.text}` : status ? `It closed as ${status.phase}.` : 'It settled.',
      `Recent conversation:\n${this.savedDialogue(saved ?? null)}`,
    ].join('\n');
    const label = split.architect ? this.coach.label(split.architect) : 'the Architect';
    // The shared reader: two attempts on the Architect, then one on the Implementer when it is a different model.
    const { reading, problem } = await readLeadIntent({
      state: settledState, message, label, mode: 'settled',
      ask: (prompt) => this.architectReading(conversationId, context, prompt, { splitRole: 'architect' }),
      fallback: this.implementerReadingFallback(split, context, conversationId, { splitRole: 'architect' }),
    // An unreachable lead is said, not thrown: the words are still kept and answered as unreadable.
    }).catch((): { reading: null; problem: string } => ({ reading: null, problem: 'the Architect could not be reached' }));
    // The words reach the transcript whichever way this goes.
    const wantsWork = reading && (reading.intent === 'new-work' || reading.intent === 'correction' || reading.intent === 'delivery') && (reading.guidance?.trim() || message.trim());
    if (!wantsWork) {
      const reply = reading?.reply?.trim() || (reading ? null : `Your message could not be read (${problem}), so I have kept it but not acted on it. Tell me what you would like about this finished task.`);
      if (reply) {
        this.rememberMessage(conversationId, reply);
        this.bufferDialogue(conversationId, { role: 'assistant', text: reply });
        await this.flushDialogue(conversationId);
      }
      return this.status(conversationId);
    }
    // Real new work: start it on the conversation's own split and last choices, now that the run is free.
    const ask = `${message}${reading?.guidance?.trim() && reading.guidance.trim() !== message.trim() ? `\n\nArchitect interpretation: ${reading.guidance.trim()}` : ''}`.slice(0, 20_000);
    const acknowledged = reading?.reply?.trim();
    if (acknowledged) {
      this.rememberMessage(conversationId, acknowledged);
      this.bufferDialogue(conversationId, { role: 'assistant', text: acknowledged });
    }
    await this.flushDialogue(conversationId);
    await this.startFollowUp(conversationId, ask, owner, split, projectId, composer);
    return this.status(conversationId);
  }

  async dispose(): Promise<void> {
    await Promise.all([...this.runs.keys()].map((conversationId) => this.stop(conversationId)));
  }

  // -------------------------------------------------------------------------------------------------------------------

  private fresh(input: ResolvedRun): ArchitectStatus {
    const split = input.split;
    const now = new Date(this.ports.now()).toISOString();
    return {
      conversationId: input.conversationId,
      projectId: input.projectId,
      phase: 'preparing',
      role: null,
      label: '',
      message: '',
      round: 0,
      fallbackUsed: false,
      architectLabel: split.architect ? this.coach.label(split.architect) : '',
      implementerLabel: split.implementer ? this.coach.label(split.implementer) : '',
      architectCostUsd: 0,
      implementerCostUsd: 0,
      startedAt: now,
      updatedAt: now,
      log: [],
      closing: null,
      messages: [],
    };
  }

  private state(conversationId: string): ArchitectStatus {
    const state = this.statuses.get(conversationId);
    if (!state) throw new Error('No Architect run for this conversation.');
    return state;
  }

  private record(conversationId: string, ownerWindowId: number, role: ArchitectLogEntry['role'], text: string): void {
    const state = this.state(conversationId);
    state.log = [...state.log, { at: new Date(this.ports.now()).toISOString(), role, text: text.slice(0, 600) }].slice(-LOG_LIMIT);
    state.updatedAt = new Date(this.ports.now()).toISOString();
    this.ports.announce(ownerWindowId, { ...state });
  }

  private phase(conversationId: string, ownerWindowId: number, phase: ArchitectPhase, role: ArchitectStatus['role'], message: string, label = ''): void {
    const state = this.state(conversationId);
    state.phase = phase;
    state.role = role;
    state.message = message.slice(0, 600);
    state.label = label;
    state.updatedAt = new Date(this.ports.now()).toISOString();
    this.ports.announce(ownerWindowId, { ...state });
  }

  /** The Architect's own words to the person about the run, kept on the status so they survive the run and the log. */
  private rememberMessage(conversationId: string, text: string): void {
    const state = this.statuses.get(conversationId);
    if (!state) return;
    const owner = this.runs.get(conversationId)?.ownerWindowId ?? this.rememberedOwner.get(conversationId) ?? 0;
    state.messages = [...(state.messages ?? []), { at: new Date(this.ports.now()).toISOString(), text: text.slice(0, 6_000) }].slice(-20);
    state.updatedAt = new Date(this.ports.now()).toISOString();
    this.ports.announce(owner, { ...state });
  }

  /** The run's own view of the person's typed message, for the Architect to read it against. */
  private typedState(conversationId: string, active: ActiveLoop): string {
    const state = this.statuses.get(conversationId);
    const brief = runBriefFor(conversationId);
    const participation = (active.split.participation ?? 'automatic') === 'handsOn' ? 'hands-on: KAI asks before each block' : 'automatic';
    const lines = [
      `State of the run:`,
      `- Phase: ${state?.phase ?? 'settled'}${state ? `, round ${state.round}` : ''}.`,
      `- Task: ${active.input.prompt.slice(0, 1_500)}`,
      brief ? `- The current brief:\n${briefText(brief)}` : '- No brief has been planned yet.',
      state && state.phase === 'waiting-for-you' ? `- The run is parked asking the person: ${state.message}` : null,
      active.standing.length ? `- Words already kept with the work: ${active.standing.slice(-6).join(' / ')}` : null,
      `- Recent conversation:\n${active.history ?? ''}\n${active.dialogue.slice(-12).map((turn) => `${turn.role}: ${turn.text.slice(0, 1_000)}`).join('\n')}`,
      `- Participation: ${participation}.`,
      state && state.log.length ? `- What was said recently:\n${state.log.slice(-6).map((entry) => `${entry.role === 'architect' ? 'Architect' : entry.role === 'implementer' ? 'Implementer' : 'KAI'}: ${entry.text}`).join('\n')}` : null,
    ];
    return lines.filter((line): line is string => line !== null).join('\n');
  }

  /**
   * One typed message, read against the current state and acted on. The reading comes from the Architect itself through
   * the shared reader, with one retry and one attempt on the Implementer when the split has a different model; a
   * reading that still cannot be read keeps the words as guidance, because a message is never dropped and a guessed
   * stop is never taken.
   */
  private async readTypedMessage(conversationId: string, active: ActiveLoop, message: string): Promise<void> {
    if (active.settled) {
      // The run settled while this message was on its way: it is a question or new work about the settled run.
      await this.answerSettledQuestion(conversationId, active, message);
      return;
    }
    const context: CoachContext = {
      split: active.split,
      projectId: active.input.projectId,
      base: { conversationId, route: active.input.route, autonomy: active.input.autonomy, placeholderAgent: active.input.agent },
      ownerWindowId: active.ownerWindowId,
      // The run's own exhausted set, so a model a builder turn already spent is not retried here.
      exhausted: active.context?.exhausted ?? new Set<string>(),
    };
    const label = active.split.architect ? this.coach.label(active.split.architect) : 'the Architect';
    // The shared reader: two attempts on the Architect, then one on the Implementer when it is a different model.
    // Isolated: read beside a live builder turn, cancelled if the run stops, never in the worker's transcript.
    const { reading, problem } = await readLeadIntent({
      state: this.typedState(conversationId, active), message, label,
      ask: (prompt) => this.architectReading(conversationId, context, prompt, { splitRole: 'architect', taskText: active.input.prompt }, active.controller.signal),
      fallback: this.implementerReadingFallback(active.split, context, conversationId, { splitRole: 'architect', taskText: active.input.prompt }, active.controller.signal),
    }).catch((): { reading: null; problem: string } => {
      // A stop mid-read ends the method as before; an unreachable lead is said, not thrown.
      if (active.controller.signal.aborted) return { reading: null, problem: '' };
      return { reading: null, problem: 'the Architect could not be reached' };
    });
    if (active.controller.signal.aborted) return;
    if (active.settled) { await this.answerSettledQuestion(conversationId, active, message); return; }
    if (!reading) {
      // Kept as guidance rather than dropped, and said so: the words still reach the work, and nothing is stopped,
      // started or finished on a guess.
      this.record(conversationId, active.ownerWindowId, 'architect', `Your message could not be interpreted (${problem}). It is kept in the conversation; retry it or use the run controls.`);
      this.bufferDialogue(conversationId, { role: 'assistant', text: `I have kept your message with the work: "${message.slice(0, 200)}". I could not tell what you wanted from it, so tell me if you want me to stop, change course, or just keep going.` });
      this.flushDialogue(conversationId);
      return;
    }
    await this.actOnReading(conversationId, active, message, reading);
  }

  /** One Architect read of a typed message: isolated, its cost counted on the Architect; throws when the model could not be reached. */
  private async architectReading(conversationId: string, context: CoachContext, prompt: string, extra: Partial<AgentRunRequest>, signal?: AbortSignal): Promise<string> {
    const answer = await this.coach.askMessage(context, prompt, extra, { isolated: true, ...(signal ? { signal } : {}) });
    this.addCost(conversationId, 'architect', answer.costUsd);
    return answer.output;
  }

  /** One more reading attempt on the Implementer, when the split has one that is a different model from the Architect; undefined when it is the same or absent. */
  private implementerReadingFallback(split: ArchitectSplit, context: CoachContext, conversationId: string, extra: Partial<AgentRunRequest>, signal?: AbortSignal): LeadAsk | undefined {
    const architect = split.architect;
    const implementer = split.implementer;
    if (!architect || !implementer || roleTargetKey(architect) === roleTargetKey(implementer)) return undefined;
    return (prompt) => this.architectReading(conversationId, context, prompt, { ...extra, splitRole: 'implementer' }, signal);
  }

  /** What the run does with the Architect's reading of one typed message. */
  private async actOnReading(conversationId: string, active: ActiveLoop, message: string, reading: ArchitectMessageReading): Promise<void> {
    const owner = active.ownerWindowId;
    // The person's own words are the floor for guidance: a reading that leaves "guidance" empty never drops what they
    // actually typed, so a correction is never silently thinned to nothing.
    const words = (reading.guidance?.trim() || (reading.intent === 'correction' || reading.intent === 'answer' ? message.trim() : '')).slice(0, 4_000);
    switch (reading.intent) {
      case 'stop':
        this.record(conversationId, owner, 'architect', reading.reply?.trim() || 'You asked for the run to stop, so it is stopping.');
        void this.stop(conversationId).catch(() => undefined);
        return;
      case 'answer': {
        // Parked on Continue / Finish: an answer clears the pause, with the words kept. A correction typed while
        // parked is enough direction to carry on too, so it clears the pause rather than waiting for an answer that
        // has already been given. Only an explicit finish ends it.
        if (active.waiting) {
          if (words) active.pending.push(words);
          const carryOn = reading.carryOn ?? true;
          const waiting = active.waiting;
          active.waiting = null;
          waiting(carryOn, false);
          this.record(conversationId, owner, 'architect', carryOn
            ? `Carrying on, with your words kept: ${reading.reply?.trim() || 'the work continues with your guidance.'}`
            : 'Finishing here, as you asked.');
          this.acknowledge(conversationId, active, reading.reply);
          return;
        }
        // Not parked: the words are kept with the work for the next round.
        active.pending.push(...(words ? [words] : []));
        this.record(conversationId, owner, 'architect', reading.reply?.trim() || 'Kept with the work; it reaches the builders from the next turn.');
        this.acknowledge(conversationId, active, reading.reply);
        return;
      }
      case 'correction':
        if (words) {
          active.pending.push(words);
        }
        this.record(conversationId, owner, 'architect', `Kept as a correction for the work${reading.reply?.trim() ? `: ${reading.reply.trim()}` : '.'} It reaches the builders at the next turn.`);
        // A correction while parked is enough direction to carry on: it resolves the pause instead of waiting for an
        // answer the person has already given.
        if (active.waiting && (active.split.participation !== 'handsOn' || reading.carryOn === true)) {
          const waiting = active.waiting;
          active.waiting = null;
          waiting(true, false);
          this.record(conversationId, owner, 'architect', 'Carrying on with your correction, from the next turn.');
        }
        this.acknowledge(conversationId, active, reading.reply);
        return;
      case 'new-work':
      case 'delivery':
        { const request = `${message}${reading.guidance?.trim() ? `\n\nArchitect interpretation: ${reading.guidance.trim()}` : ''}`;
        active.followUp = active.followUp ? `${active.followUp}\n\n${request}` : request; }
        this.record(conversationId, owner, 'architect', reading.reply?.trim() || 'Noted as new work: it starts when this run settles, not beside it.');
        this.acknowledge(conversationId, active, reading.reply);
        return;
      case 'question':
      default:
        await this.answerConversational(conversationId, active, message, reading.reply ?? null);
    }
  }

  /** The Architect's one-line acknowledgement of a typed message, kept in the transcript at the next boundary. */
  private acknowledge(conversationId: string, active: ActiveLoop, reply: string | undefined): void {
    const text = reply?.trim();
    if (!text) return;
    this.bufferDialogue(conversationId, { role: 'assistant', text });
    this.flushDialogue(conversationId);
  }

  /**
   * The Architect's conversational answer to a question: recorded in the run's log and on the status, never a build,
   * a new run or a change to the work. When the model gave no words, the question is still not left silent: the
   * run's own state is said, and the person is told what it is.
   */
  private async answerConversational(conversationId: string, active: ActiveLoop | null, message: string, reply: string | null): Promise<void> {
    const state = this.statuses.get(conversationId);
    if (!state) return;
    const owner = active?.ownerWindowId ?? this.rememberedOwner.get(conversationId) ?? 0;
    const words = reply?.trim();
    if (words) {
      this.rememberMessage(conversationId, words);
      this.record(conversationId, owner, 'architect', words.slice(0, 600));
      if (active) {
        this.bufferDialogue(conversationId, { role: 'assistant', text: words });
        this.flushDialogue(conversationId);
      }
      return;
    }
    const said = state.phase === 'waiting-for-you'
      ? `Your question about "${message.slice(0, 160)}": the run is parked asking you: ${state.message}`
      : `Your question about "${message.slice(0, 160)}": the run is ${PHASE_WORDS_FOR_STATE[state.phase] ?? state.phase}${state.round > 0 ? ` (round ${state.round})` : ''}.`;
    this.rememberMessage(conversationId, said);
    this.record(conversationId, owner, 'architect', said);
    if (active) {
      this.bufferDialogue(conversationId, { role: 'assistant', text: said });
      this.flushDialogue(conversationId);
    }
  }

  /**
   * A typed message whose run settled while it was on its way: read against the settled record. A question is answered
   * conversationally and builds nothing; real new work starts as its own run. The finished work is never rebuilt.
   */
  private async answerSettledQuestion(conversationId: string, active: ActiveLoop, message: string): Promise<void> {
    // The run is over; hand the message to the settled path, which owns starting new work and answering questions.
    // The user turn is already buffered by `respond`; this marks the run settled so the path reads it as settled.
    await active.done;
    await this.respondSettled(conversationId, message, undefined, true);
  }

  private addCost(conversationId: string, role: 'architect' | 'implementer', usd: number | undefined): void {
    if (!usd || usd <= 0) return;
    const state = this.state(conversationId);
    if (role === 'architect') state.architectCostUsd += usd;
    else state.implementerCostUsd += usd;
  }

  /**
   * Ends the run, once. The phase and the outcome are the same verdict said two ways: the machine line the loop closes
   * on, and the person's closing — the Architect's own words when the review gave them, the run's own facts otherwise.
   * A run is never marked complete because its worker's reply ended: the outcome comes from the approval the review
   * gave, the stop the person gave, or the failure that ended it. The closing is built here from what actually
   * happened, with no new model call, so a stop or a failure is told by what happened and never dressed up as success.
   *
   * `closingSource` carries the evidence for the words: the approve verdict's closing or summary, the check that ran,
   * and the brief. Settlement is awaited and idempotent, so the run's delivery is finished before the next work in
   * this conversation starts, and a second settlement never says the closing twice.
   */
  private async settle(
    conversationId: string,
    ownerWindowId: number,
    phase: 'finished' | 'stopped' | 'failed',
    message: string,
    outcome: ArchitectOutcome = phase === 'finished' ? 'completed' : phase === 'stopped' ? 'stopped' : 'failed',
    closingSource: { words?: string; check?: BriefCheck | null; brief?: ArchitectBrief | null } = {},
  ): Promise<void> {
    const run = this.runs.get(conversationId);
    // Said once: a second settlement (a late message, a retry) does not close the run again.
    if (run?.settled) return;
    if (run) run.settled = true;
    const state = this.statuses.get(conversationId);
    if (!state) return;
    const brief = closingSource.brief ?? runBriefFor(conversationId) ?? null;
    // The run is over: whatever reads the brief by conversation (ipc.ts's supervision prompt) must not find this one.
    forgetRunBrief(conversationId);
    // Nor a stop recorded for it: the next run in this conversation decides for itself.
    forgetSupervisionStop(conversationId);
    const spent = state.architectCostUsd + state.implementerCostUsd;
    const split = run?.split;
    // A CLI on its own subscription does not report what a run cost, so "$0.00" would read as "free" when it is "unknown".
    const share = (usd: number, target: RoleTarget | null | undefined): string =>
      usd > 0 ? `$${usd.toFixed(2)}` : target?.execution === 'cli' ? 'not reported' : '$0.00';
    // Said once, at the end, so a strong planner's share sits next to the builder's.
    const machineLine = spent > 0
      ? `${message} Cost about $${spent.toFixed(2)} (what was reported): Architect ${share(state.architectCostUsd, split?.architect)}, Implementer ${share(state.implementerCostUsd, split?.implementer)}.`
      : message;
    this.phase(conversationId, ownerWindowId, phase, null, machineLine);
    this.record(conversationId, ownerWindowId, null, machineLine);
    if (run) await Promise.resolve(this.ports.restoreComposer?.(conversationId, run.composer)).catch(() => undefined);
    await this.flushDialogue(conversationId);
    // The person's closing, written to the status this run ended on and only that one: a later run in this
    // conversation gets a fresh status and its own closing, so a late write here can never land on it.
    const closingText = this.closingText(outcome, machineLine, { ...closingSource, brief });
    if (closingText && !state.closing && this.statuses.get(conversationId) === state) {
      const closing: ArchitectClosing = { outcome, text: closingText };
      state.closing = closing;
      state.updatedAt = new Date(this.ports.now()).toISOString();
      this.ports.announce(ownerWindowId, { ...state });
      this.record(conversationId, ownerWindowId, 'architect', closingText.slice(0, 600));
      // The closing is part of the conversation, persisted once. A save that fails is said, not swallowed.
      if (this.ports.saveClosing) {
        try {
          await this.ports.saveClosing(conversationId, closing, run?.runId);
        } catch {
          this.record(conversationId, ownerWindowId, null, 'The closing could not be written to the transcript; it is shown above.');
        }
      }
    }
    // The back-and-forth of the run, written at this boundary, where no builder turn holds the conversation.
    this.mainRunsInFlight.set(conversationId, 0);
    await this.flushDialogue(conversationId);
  }

  /**
   * The person's closing, from the run's own facts: the Architect's words when the review gave them, the check's real
   * result appended, and a plain truthful line for a partial, stopped or failed run. A check is only ever called
   * passed when it actually passed, so a missing, skipped or failed check is never reported as a success.
   */
  private closingText(outcome: ArchitectOutcome, machineLine: string, source: { words?: string; check?: BriefCheck | null; brief?: ArchitectBrief | null }): string {
    const check = (c: BriefCheck | null | undefined): string => {
      if (!c) return ' No command check was recorded for this task.';
      const what = c.command ? `The check "${c.command}"` : 'The check';
      if (!c.ran) return ` ${what} was not run${c.skipped ? `: ${c.skipped}` : '.'}`;
      if (c.passed === true) return ` ${what} passed.`;
      if (c.passed === false) return ` ${what} did not pass.`;
      return ` ${what} did not run to a result.`;
    };
    const goal = source.brief?.goal?.trim();
    if (outcome === 'completed') {
      const words = source.words?.trim();
      return `${words || machineLine}${check(source.check)}`.trim();
    }
    if (outcome === 'partial') {
      return `You ended the run before the Architect approved it, so the work is only partly done.${goal ? ` It was working towards: ${goal}.` : ''}${check(source.check)}`.trim();
    }
    if (outcome === 'stopped') {
      return `You stopped the run.${goal ? ` It was working towards: ${goal}.` : ''} Nothing was marked complete.${check(source.check)}`.trim();
    }
    // failed: the machine line already says what happened; no success is claimed over it.
    return machineLine;
  }

  /**
   * The new work typed for after a settled run: one fresh split run, on the same conversation, with the choices the
   * last run ran with — never a default that overrides what the person picked. `split`, `projectId` and `composer`
   * are passed when the caller already holds them (a settled reply after a restart); otherwise they are remembered.
   */
  private async startFollowUp(
    conversationId: string,
    prompt: string,
    ownerWindowId: number,
    split?: ArchitectSplit | null,
    projectId?: string,
    composer?: ComposerRecord,
  ): Promise<void> {
    const theSplit = split ?? this.rememberedSplit.get(conversationId);
    const remembered = this.statuses.get(conversationId);
    const theComposer = composer ?? this.rememberedComposer.get(conversationId);
    const theProject = projectId || remembered?.projectId || '';
    if (!theSplit || !architectSplitActive(theSplit) || !theProject) return;
    if (theComposer?.autonomy === 'plan') throw new Error('Your request is saved. Choose Edit files or Full access before starting implementation.');
    this.record(conversationId, ownerWindowId, null, 'Starting the new work you typed for after the last run.');
    await this.start(architectRunInputSchema.parse({
      conversationId,
      projectId: theProject,
      prompt: prompt.slice(0, 20_000),
      split: theSplit,
      route: theComposer?.route ?? 'direct',
      autonomy: theComposer?.autonomy ?? 'autoEdit',
      agent: theComposer?.agent ?? theSplit.architect?.agent ?? 'claude',
      ...(theComposer?.execution ? { execution: theComposer.execution } : {}),
    }), ownerWindowId, true);
  }

  /** Parks for Continue / Finish. Resolves true to carry on. The facts behind the question ride along as `ask`. */
  private async ask(conversationId: string, active: ActiveLoop, message: string, offer: Offer | null = null, ask: NonNullable<ArchitectStatus['ask']> | null = null): Promise<boolean> {
    const state = this.state(conversationId);
    state.offer = offer ? { label: offer.label.slice(0, 200) } : null;
    state.ask = ask;
    this.phase(conversationId, active.ownerWindowId, 'waiting-for-you', null, message);
    this.record(conversationId, active.ownerWindowId, null, message);
    const answer = await new Promise<{ carryOn: boolean; takeOffer: boolean }>((resolve) => { active.waiting = (carryOn, takeOffer) => resolve({ carryOn, takeOffer: takeOffer === true }); });
    active.waiting = null;
    state.offer = null;
    // The run moves on: the facts of the parked question do not survive it.
    state.ask = null;
    if (active.controller.signal.aborted) return false;
    if (answer.takeOffer && offer) {
      this.phase(conversationId, active.ownerWindowId, 'correcting', null, offer.label);
      const done = await offer.run().catch((error: unknown) => `Could not do it: ${error instanceof Error ? error.message : String(error)}`);
      this.record(conversationId, active.ownerWindowId, null, done);
      return true;
    }
    return answer.carryOn;
  }

  /** The action that clears a dev-server blocker the builder described, when there is one to offer. */
  private async blockerOffer(projectId: string, said: string): Promise<Offer | null> {
    if (!this.ports.serverBlocker || !mentionsServerBlocker(said)) return null;
    return this.ports.serverBlocker(projectId).catch(() => null);
  }

  /**
   * The words the person typed that steer the work, for a builder prompt, a review or a step-in. The most recent ones,
   * kept whole where it fits, so a decision carries into every later turn without the prompt growing without bound.
   */
  private guidanceText(active: ActiveLoop): string {
    const items = active.standing.slice(-6).reverse();
    let text = '';
    const kept: string[] = [];
    for (const item of items) {
      if (text && text.length + item.length > 2_000) break;
      kept.unshift(item);
      text = kept.join('\n');
    }
    return text;
  }

  /** Moves the words typed since the last round into the standing set, so the round applies them and later turns keep them. */
  private applyPendingGuidance(active: ActiveLoop): void {
    if (active.pending.length === 0) return;
    active.standing.push(...active.pending);
    active.pending = [];
  }

  /**
   * Waits for the typed messages still being read or queued for this run, so an approval does not close while a
   * correction is still on its way. Bounded: a message arriving during the wait is read at the next boundary, and the
   * loop never hangs on a read that will not finish.
   */
  private async drainTyped(active: ActiveLoop): Promise<void> {
    while (active.readingCount > 0 && !active.controller.signal.aborted) {
      const typed = active.typed;
      if (!typed) return;
      await typed.catch(() => undefined);
    }
  }

  /** What the project's changed files hold right now, to compare one moment with another; null when it cannot be read. */
  private async treeSnapshot(projectId: string): Promise<string | null> {
    try {
      return this.ports.fingerprint ? await this.ports.fingerprint(projectId) : await this.ports.reviewMaterial(projectId);
    } catch {
      return null;
    }
  }

  /**
   * One builder turn (the Implementer's or the Worker's). A turn that starts repeating itself is ended and handed to the
   * Architect; one that fails is tried once more; and one that fails on a usage limit moves to the next available model,
   * which then carries the rest of the run. Returns who ended up running it.
   */
  private async buildTurn(args: {
    context: CoachContext;
    input: ResolvedRun;
    active: ActiveLoop;
    owner: number;
    base: RunBase;
    prompt: string;
    target: RoleTarget;
    first: boolean;
  }): Promise<{ built: AgentRunResult; target: RoleTarget }> {
    const { context, input, active, owner, base, prompt } = args;
    const { conversationId } = input;
    const stopped = (): boolean => active.controller.signal.aborted;
    let target = args.target;
    for (let switches = 0; ; switches += 1) {
      const request = requestForTarget(target, base, prompt, {
        ...(args.first ? (context.firstTurn ?? {}) : {}),
        splitRole: 'implementer',
        taskText: input.prompt,
      });
      // A turn that starts repeating the same paragraph is going in circles: it is ended and handed to the Architect, who
      // keeps the work so far and gives it a smaller first step. Said in the log; the same blocker twice asks the person.
      const stopListening = onRepeatDetected(conversationId, () => {
        this.record(conversationId, owner, null, 'The builder turn kept repeating itself, so KAI ended it and handed the work to the Architect.');
        this.handoff(conversationId, 'it kept repeating itself without making progress, so KAI ended the turn');
      });
      let built: AgentRunResult;
      try {
        built = await this.ports.runAgent(request, owner);
        // Ended on purpose, by the person or by the repeat watch, to hand the turn to the Architect: that is a stuck turn, not a stop.
        if (active.handoff && built.cancelled && !stopped()) {
          active.handoff = false;
          built = { ...built, cancelled: false, status: 'completed', output: `${built.output ?? ''}\n${ARCHITECT_STUCK_SENTINEL} ${active.handoffReason}` };
        }
        active.handoff = false;
        const failed = (): boolean => !stopped() && !built.cancelled && (built.status === 'failed' || Boolean(built.error));
        // A supervision stop is the reviewer's decision, not a hiccup: running the turn again would ask it to ignore
        // that decision. The stop is recorded as a typed decision when ipc.ts parses it — the runtime only surfaces
        // it as an ordinary failed turn, and the instruction is model-written, so only the record tells them apart,
        // never the message text. End the run with the supervisor's reason instead of retrying.
        const supervisorStop = failed() ? takeSupervisionStop(conversationId) : undefined;
        if (supervisorStop) throw new SupervisionStoppedError(supervisorStop);
        // A usage limit is the account's, not the work's: the next available model takes over instead of the run failing.
        if (failed() && failedOnLimit(built) && switches < 3) {
          context.exhausted?.add(limitKey(target));
          const next = await this.coach.nextBuilder(context, target);
          if (next) {
            this.addCost(conversationId, 'implementer', built.costUsd);
            this.record(conversationId, owner, null, `${this.coach.label(target)} has reached its usage limit, so ${this.coach.label(next)} carries on from here.`);
            target = next;
            continue;
          }
        }
        // A server that dropped or a CLI that hiccuped fails the turn without the work being wrong. One more go, said in
        // the log, before the whole run is given up; a stop is never retried.
        if (failed() && !failedOnLimit(built)) {
          this.record(conversationId, owner, null, `The turn failed (${(built.error ?? built.output ?? '').slice(-200).trim() || 'no reason given'}). Trying that turn once more.`);
          this.addCost(conversationId, 'implementer', built.costUsd);
          built = await this.ports.runAgent(request, owner);
          // The retry can be stopped by the supervisor too; it gets the same typed handling, not another try.
          const stoppedBySupervisor = failed() ? takeSupervisionStop(conversationId) : undefined;
          if (stoppedBySupervisor) throw new SupervisionStoppedError(stoppedBySupervisor);
        }
      } finally {
        stopListening();
      }
      return { built, target };
    }
  }

  private async drive(input: ResolvedRun, active: ActiveLoop): Promise<void> {
    const { conversationId } = input;
    const owner = active.ownerWindowId;
    const split = input.split;
    const base: RunBase = { conversationId, route: input.route, autonomy: input.autonomy, placeholderAgent: input.agent };
    const context: CoachContext = {
      split,
      projectId: input.projectId,
      base,
      ownerWindowId: owner,
      firstTurn: {
        ...(input.goal ? { goal: input.goal } : {}),
        ...(input.skills?.length ? { skills: input.skills } : {}),
        ...(input.selectedPaths?.length ? { selectedPaths: input.selectedPaths } : {}),
        ...(input.contextChips?.length ? { contextChips: input.contextChips } : {}),
      },
      exhausted: new Set<string>(),
      onSwitch: (message) => this.record(conversationId, owner, null, message),
      onBriefFailure: (message) => this.record(conversationId, owner, 'architect', message),
      onLog: (message) => this.record(conversationId, owner, null, message),
      // Said the first time and not on every round; the status keeps showing that a stand-in is working.
      onFallback: (message) => {
        const state = this.state(conversationId);
        if (state.fallbackUsed) return;
        state.fallbackUsed = true;
        this.record(conversationId, owner, 'architect', message);
      },
    };
    // Conversational requests share the run's model availability and exhausted accounts.
    active.context = context;
    const stopped = (): boolean => active.controller.signal.aborted;
    try {
      // The Implementer must be ready before any planning is paid for.
      let implementer = await this.coach.implementerTarget(context);
      let implementerLabel = this.coach.label(implementer);
      context.smallBuilder = isSmallBuilder(implementer, await this.ports.settings?.());
      // The Worker only takes part if it can run now; otherwise the Implementer does the routine steps too, and the log says so.
      const workerChoice = await this.coach.workerTarget(context);
      let worker = workerChoice.target;
      if (workerChoice.why) {
        this.record(conversationId, owner, null, workerChoice.why);
        context.split = { ...context.split, worker: null };
      }
      let workerLabel = worker ? this.coach.label(worker) : undefined;

      // The task may name a folder outside the open project: KAI watches changes, runs its terminal and keeps its
      // notes in the open project only, so real work there can look like no change at all. Warn before planning is
      // paid for, and tell the Architect the same, so its brief accounts for the folder KAI cannot see. A warning,
      // never a stop.
      if (this.ports.projectRoot) {
        try {
          const root = await this.ports.projectRoot(input.projectId);
          if (root) {
            const folders = foreignFolders(input.prompt, root);
            if (folders.length) {
              context.foreignNote = foreignFolderPlanNote(folders, root);
              this.record(conversationId, owner, null, foreignFolderWarning(folders, root));
            }
          }
        } catch {
          // Reading the open project's folder is a courtesy here; a failure must not stop the run.
        }
      }

      await this.coach.begin(context);
      const deliveryRun = deliveryOnlyTask(input.prompt);
      let planned: Awaited<ReturnType<ArchitectCoach['plan']>>;
      if (deliveryRun) {
        // A delivery (build, install, package, launch, run) is a known shape, so KAI writes the brief itself and
        // spends no planning turn on it: the Architect is bypassed for a task this routine.
        this.phase(conversationId, owner, 'implementing', 'implementer', 'Delivering the finished work.');
        planned = { brief: deliveryBrief(input.prompt), readable: true, label: 'KAI delivery', fallbackUsed: false, costUsd: 0 };
        this.record(conversationId, owner, null, 'This is a delivery (build, install, package, launch or run), so KAI runs it directly without the Architect.');
      } else {
        this.phase(conversationId, owner, 'planning', 'architect', 'The Architect is planning.');
        planned = await this.coach.plan(context, input.prompt).catch((error: unknown) => {
          // The two planning turns cost what they cost even though no brief came from them.
          if (error instanceof ArchitectBriefError) this.addCost(conversationId, 'architect', error.costUsd);
          throw error;
        });
      }
      this.addCost(conversationId, 'architect', planned.costUsd);
      if (stopped()) return this.settle(conversationId, owner, 'stopped', 'Stopped.');
      let brief = planned.brief;
      // The plan the person sees, as first written, and how much of it is approved: a run that is several rounds in
      // with none of it done has usually wandered off to something outside it.
      const planItems = planned.brief.steps?.length ? planned.brief.steps : [planned.brief.goal];
      let planDone = 0;
      this.state(conversationId).fallbackUsed = planned.fallbackUsed || this.state(conversationId).fallbackUsed;
      this.record(conversationId, owner, 'architect', `Brief ready (${planned.label}): ${brief.goal}`);
      // The Architect found the work already done: that is a completion, not a partial one.
      if (brief.nothingLeft) return this.settle(conversationId, owner, 'finished', nothingLeftMessage(brief, context.publishNote), 'completed');

      // What one round builds: the Implementer first, then the Worker for the brief's routine steps when there are any.
      let stepCursor = 0;
      // Steps a review has approved, so no later brief sends the builder back to them.
      const doneSteps: string[] = [];
      const turnsFor = (forBrief: ArchitectBrief): BuildTurn[] => {
        const steps = worker ? (forBrief.routine ?? []) : [];
        const stepped = context.smallBuilder && (forBrief.steps?.length ?? 0) >= 2;
        const planned: BuildTurn[] = stepped
          ? [{ role: 'implementer', prompt: stepPrompt(forBrief, input.prompt, implementerLabel, stepCursor, this.ports.writeSteps ? stepFilePath(conversationId) : undefined), step: { index: stepCursor, of: forBrief.steps!.length } }]
          : [{ role: 'implementer', prompt: implementPrompt(forBrief, input.prompt, implementerLabel, steps.length ? workerLabel : undefined) }];
        if (worker && workerLabel && steps.length) planned.push({ role: 'worker', prompt: workerPrompt(forBrief, input.prompt, workerLabel, steps) });
        return planned;
      };
      // A stepped brief goes to the step file before its first step runs, and again whenever the Architect replaces it.
      const writeSteps = async (forBrief: ArchitectBrief): Promise<void> => {
        if (!context.smallBuilder || (forBrief.steps?.length ?? 0) < 2 || !this.ports.writeSteps) return;
        await this.ports.writeSteps(input.projectId, conversationId, forBrief, input.prompt).catch(() => undefined);
      };
      let turns = turnsFor(brief);
      await writeSteps(brief);
      if (context.smallBuilder) {
        this.record(conversationId, owner, null, turns.some((turn) => turn.step)
          ? `${implementerLabel} is a local model, so the brief runs as ${turns.filter((turn) => turn.step).length} short steps, each a fresh turn.`
          : `${implementerLabel} is a local model; the brief has no steps, so it runs as one turn.`);
      }
      let revisionsInARow = 0;
      let roundsSinceAsk = 0;
      let steppedInSinceApproval = false;
      let lastStuckReason: string | null = null;
      // The last review and its words, for the question that asks the person why there is no approval.
      let lastVerdict: { verdict: string; summary: string; label: string } | null = null;
      // Rounds in a row whose tree did not change, and the builder's own last words, for the same question.
      let unchangedTurns = 0;
      let lastBuilderReply = '';
      // Round questions KAI has answered for the person by carrying on.
      let selfContinues = 0;
      let stepInsSinceAsk = 0;
      // One turn by a stronger model comes before the person is asked, once for each piece of work.
      let strongerTried = false;
      let strongerTurn = false;

      for (;;) {
        if (stopped()) return this.settle(conversationId, owner, 'stopped', 'Stopped.');
        if ((split.participation ?? 'automatic') === 'handsOn') {
          const block = context.smallBuilder && (brief.steps?.length ?? 0) >= 2
            ? brief.steps![stepCursor]
            : brief.goal;
          const number = context.smallBuilder && (brief.steps?.length ?? 0) >= 2 ? `Block ${stepCursor + 1} of ${brief.steps!.length}` : 'Next block';
          const carryOn = await this.ask(conversationId, active, `The Architect proposes ${number}: ${block}\n\nContinue to send this block to the Implementer, or Finish here?`);
          if (!carryOn) return this.settle(conversationId, owner, 'finished', 'Finished at your request before the next block.', 'partial');
        }
        const state = this.state(conversationId);
        state.round += 1;
        roundsSinceAsk += 1;

        // The Implementer's whole job is to write code. Plan autonomy (the composer's setting, or the Architect's own
        // read-only one) would deny every edit, it would report itself stuck, and the Architect's new brief could never
        // fix that: an endless loop. So every builder works in Auto-edit whatever the composer says.
        const builderBase: RunBase = { ...base, autonomy: implementerAutonomy(base.autonomy) };
        // What the project looked like before this round, so a round that changed nothing is seen as that.
        const treeBefore = await this.treeSnapshot(input.projectId);
        const outputs: string[] = [];
        // The builder's own words without any self-written verdict: what the loop says in its own name. The full text
        // still goes to the Architect's review, which may judge the words the builder wrote.
        const shownOutputs: string[] = [];
        // Words the person typed and the Architect kept are applied at the round boundary: they reach every builder
        // turn of the round, its review and any step-in, and they stay for the turns after, so a decision carries
        // forward instead of being spliced into one round and forgotten.
        this.applyPendingGuidance(active);
        const kept = this.guidanceText(active);
        if (kept && kept !== active.standingAppliedText) {
          this.record(conversationId, owner, null, 'The words you kept with the work reach the builders and the review.');
          // The person moved the finish line, which only they may: the next review sets its list again.
          if (context.ledger) startNextPiece(context.ledger);
        }
        active.standingAppliedText = kept;
        for (const [index, turn] of turns.entries()) {
          const isWorker = turn.role === 'worker' && worker !== null;
          const label = isWorker ? (workerLabel ?? 'Worker') : turn.target ? this.coach.label(turn.target) : implementerLabel;
          this.phase(conversationId, owner, state.round === 1 && index === 0 ? 'implementing' : 'correcting', 'implementer',
            isWorker ? 'The Worker is doing the routine steps.' : turn.step ? `The Implementer is on step ${turn.step.index + 1} of ${turn.step.of}.` : state.round === 1 ? 'The Implementer is building from the brief.' : 'The Implementer is fixing what the Architect sent back.', label);
          const outcome = await this.buildTurn({
            context, input, active, owner, base: builderBase, prompt: kept ? `${turn.prompt}\n\nThe person said, and it holds for this and every later turn:\n${kept}` : turn.prompt,
            target: isWorker ? worker! : turn.target ?? implementer, first: state.round === 1 && index === 0,
          });
          const built = outcome.built;
          this.addCost(conversationId, 'implementer', built.costUsd);
          // A switch because of a usage limit holds for the rest of the run.
          context.lastBuilder = outcome.target;
          if (isWorker) { worker = outcome.target; workerLabel = this.coach.label(outcome.target); } else if (!turn.target) { implementer = outcome.target; implementerLabel = this.coach.label(outcome.target); }
          if (stopped() || built.cancelled) return this.settle(conversationId, owner, 'stopped', 'Stopped.');
          if (built.status === 'failed' || built.error) {
            return this.settle(conversationId, owner, 'failed', `The ${isWorker ? 'Worker' : 'Implementer'} (${this.coach.label(outcome.target)}) failed: ${(built.error ?? built.output ?? '').slice(-300) || 'the run failed'}`);
          }
          // A builder that wrote its own review in the Architect's format is said, not shown as the verdict: only
          // the Architect's review counts. The full text still reaches the review; the stripped text is what the
          // loop records as the builder's words.
          const shown = stripSelfVerdict(built.output ?? '');
          if (shown.stripped) this.record(conversationId, owner, null, SelfVerdictLog);
          outputs.push(built.output ?? '');
          shownOutputs.push(shown.text);
          lastBuilderReply = shown.text;
          // A turn that asked for help or went round in circles ends the round: the Architect steps in, not the next builder.
          if (implementerIsStuck(built.output ?? '') || repeatsItself(built.output ?? '')) break;
        }
        const builtOutput = outputs.join('\n\n');
        const shownOutput = shownOutputs.join('\n\n');
        const asked = implementerIsStuck(builtOutput);
        const looping = !asked && repeatsItself(builtOutput);
        // A turn that left the working tree exactly as it was has built nothing, whatever its closing note says.
        // A check-only brief, which lists no files, is done when a turn passes its checks without editing anything.
        // A turn that did change nothing is only stuck when the review does not approve it: the job may have needed
        // no file edits, such as a rebuild, install, launch, check, commit or push.
        const treeAfter = asked || looping ? null : await this.treeSnapshot(input.projectId);
        const unchanged = briefListsFiles(brief) && treeBefore !== null && treeAfter !== null && treeBefore === treeAfter;
        // Rounds in a row that changed nothing in the project: a fact the question and its suggestion are told from.
        unchangedTurns = unchanged ? unchangedTurns + 1 : 0;
        const stuckBefore = asked || looping;
        if (stuckBefore) {
          // The builder's words, recorded as the builder's words, without any review it wrote itself.
          const reason = asked ? stuckReason(shownOutput) : looping ? 'its reply repeats the same paragraphs' : null;
          this.record(conversationId, owner, 'implementer', looping
            ? 'The Implementer\'s reply repeats itself, so it is treated as stuck.'
            : `The Implementer asked for help${reason ? `: ${reason}` : '.'}`);
          const cause = namedStuckCause(reason);
          if (cause) this.record(conversationId, owner, null, cause);
        }

        // The cheap check comes first. A failing check goes straight back to the Implementer without a paid review;
        // the Architect reads the work once it is at least green.
        // A delivery KAI ran itself has no Architect check command, and running the project's test suite is not what a
        // delivery is for, so the precheck is skipped for it.
        const precheck = deliveryRun ? null : await this.coach.runBriefCheck(input.projectId, brief, active.controller.signal);
        let reviewed: Awaited<ReturnType<ArchitectCoach['review']>>;
        if (!stuckBefore && precheck?.ran && precheck.passed === false && !precheck.auto) {
          reviewed = { verdict: checkFailedVerdict(precheck, 'The brief\'s check command failed, so the work went back without a review.'), readable: true, label: 'KAI check', fallbackUsed: false, costUsd: 0, check: precheck };
        } else if (deliveryRun && !stuckBefore && deliveryReportAccepts(builtOutput)) {
          // A delivery KAI ran itself is accepted on the builder's own report (every command ran, nothing unfinished,
          // and nothing admitted as NOT SEEN or NOT LAUNCHED): no paid Architect review for a task this routine. A
          // report that admits a problem falls through to the real review below.
          reviewed = { verdict: { verdict: 'approve', summary: 'Delivery completed: every command the builder ran succeeded and it confirmed the result.', corrections: [] }, readable: true, label: 'KAI delivery', fallbackUsed: false, costUsd: 0, check: precheck };
        } else {
          this.phase(conversationId, owner, 'reviewing', 'architect', 'The Architect is reviewing the work.');
          const stepNotes = context.smallBuilder ? scopedServerRule(await this.ports.stepNotes?.(input.projectId, conversationId).catch(() => '') ?? '') : '';
          // A step turn is judged as that step, not as the whole brief: the later steps have not run yet.
          const stepNote = context.smallBuilder ? stepReviewNote(brief, turns.find((turn) => turn.step)?.step) : '';
          // The person's kept words travel with the work into the review too, so a correction is judged against.
          // A turn that changed nothing is reviewed like any other, with the fact stated so the approval needs a reason.
          const facts: string[] = [];
          if (kept) facts.push(`The person said during this round, and it holds: ${kept}`);
          if (unchanged && stepNote) facts.push('KAI\'s own check: this turn left every file in the project exactly as it was. That is fine if this step\'s change was already in place from earlier work: read the files to confirm, and approve the step if so; otherwise send it back.');
          else if (unchanged) facts.push('KAI\'s own check: this turn left every file in the project exactly as it was. Approve only if the brief\'s work needed no file edits (for example it was a build, install, launch, check, commit or push and the turn shows it was done); otherwise send it back.');
          // A UI turn must say what it saw in the browser: the fact travels with the work, so the review judges the line itself.
          if (isUiTask(input.prompt, brief)) {
            const seen = seenLine(builtOutput);
            facts.push(seen
              ? `KAI's own check: the builder's report carries its ${seen.seen ? '"SEEN:"' : '"NOT SEEN:"'} line: ${seen.text.slice(0, 300) || '(nothing after the marker)'}.`
              : 'KAI\'s own check: the builder\'s report has no "SEEN:" line and no "NOT SEEN:" line.');
          }
          for (;;) {
            reviewed = await this.coach.review(context, brief, input.prompt, builtOutput, active.controller.signal, precheck, !!stepNote, { scope: stepNote, facts, stepNotes });
            if (reviewed.readable || stopped()) break;
            // A review nobody can read says nothing about the work. It is asked for again or left to the person; the
            // builder is never sent the leftovers of one as if they were fixes.
            this.addCost(conversationId, 'architect', reviewed.costUsd);
            this.record(conversationId, owner, null, 'The review could not be read, so the work has not been judged. Nothing was sent back to the builder.');
            const again = await this.ask(conversationId, active, `KAI could not read the Architect's review (${reviewed.label}). The work itself is untouched. Continue to have it reviewed again, or finish here?`, null, askData({
              kind: 'unreadable', rounds: this.state(conversationId).round, lastVerdict: null, unchangedTurns, stuckReason: null,
              planAllDone: planDone >= planItems.length, builderSaysDone: WORK_DONE_CLAIM.test(lastBuilderReply), hasCorrections: false,
            }));
            if (!again) return this.settle(conversationId, owner, stopped() ? 'stopped' : 'finished', 'Finished at your request, without the Architect\'s approval.', stopped() ? 'stopped' : 'partial');
            this.phase(conversationId, owner, 'reviewing', 'architect', 'The Architect is reviewing the work again.');
          }
        }
        this.addCost(conversationId, 'architect', reviewed.costUsd);
        if (reviewed.check) {
          this.record(conversationId, owner, null, reviewed.check.ran
            ? `Check "${reviewed.check.command}" ${reviewed.check.passed ? 'passed' : 'failed'}.`
            : `Check "${reviewed.check.command}" was not run: ${reviewed.check.skipped ?? 'no reason'}.`);
        }
        if (stopped()) return this.settle(conversationId, owner, 'stopped', 'Stopped.');
        if (reviewed.fallbackUsed) this.state(conversationId).fallbackUsed = true;
        const verdict = reviewed.verdict;
        // KAI's own checks are not the Architect's words, and the log must not say they are.
        this.record(conversationId, owner, reviewed.label.startsWith('KAI') ? null : 'architect', `${verdict.verdict.toUpperCase()} (${reviewed.label}): ${verdict.summary}`);
        // The last review and its words, kept for the question that asks why there is no approval.
        lastVerdict = { verdict: verdict.verdict, summary: verdict.summary, label: reviewed.label };

        // A turn that changed nothing is only stuck when the review does not approve it: the job may have needed
        // no file edits, such as a rebuild, install, launch, check, commit or push.
        const changedNothing = unchanged && verdict.verdict !== 'approve';
        // Said in words while it happens, with what it has cost, so a circle is seen before the round question.
        if (changedNothing && unchangedTurns >= 2) {
          const spent = this.state(conversationId).architectCostUsd + this.state(conversationId).implementerCostUsd;
          this.record(conversationId, owner, null, `Why it is not finishing: ${unchangedTurns} rounds in a row changed no files${spent > 0 ? ` ($${spent.toFixed(2)} spent so far)` : ''}, and the review still asks: ${(verdict.corrections[0] ?? verdict.summary).slice(0, 200)}`);
        }
        const stuck = stuckBefore || changedNothing;
        const reason = asked ? stuckReason(builtOutput) : looping ? 'its reply repeats the same paragraphs' : changedNothing ? 'its turn changed nothing in the project' : null;
        if (changedNothing) this.record(conversationId, owner, 'implementer', 'The Implementer\'s turn changed nothing in the project, so it is treated as stuck.');
        // The same blocker twice running means another brief will not help: ask the person at once, not after N rounds.
        const sameBlocker = stuck && sameStuckReason(reason, lastStuckReason);
        lastStuckReason = stuck ? reason : null;
        // Rounds are only counted against the work while nothing new comes of them.
        if (reviewed.progress && !stuckBefore) roundsSinceAsk = 0;

        if (verdict.verdict === 'approve' && !stuck) {
          // A correction typed while the round was being built or reviewed is read before this approval closes the
          // run: wait for the messages still being read, and if new words arrived, they go back to the builder rather
          // than being lost to an approval that never saw them.
          await this.drainTyped(active);
          if (stopped()) return this.settle(conversationId, owner, 'stopped', 'Stopped.');
          if (active.pending.length > 0) {
            const correction = active.pending.join('\n');
            active.pending = [];
            active.standing.push(correction);
            this.record(conversationId, owner, 'architect', `You said something while the work was being approved, so it goes back to the builder before the run closes: ${correction.slice(0, 200)}`);
            turns = [{ role: 'implementer', prompt: implementPrompt(brief, `${input.prompt}\n\nThe person added: ${correction}`, implementerLabel) }];
            continue;
          }
          // Persist a block as complete only after its review approves it. A finished builder turn can still fail
          // checks or be sent back by the Architect, so marking it done earlier made the saved plan lie.
          const approvedStep = turns.find((turn) => turn.step)?.step;
          if (approvedStep) await this.ports.tickStep?.(input.projectId, conversationId, approvedStep.index).catch(() => undefined);
          planDone += 1;
          // A pass ends the count of everything that went wrong before it: the next piece of work starts clean.
          revisionsInARow = 0;
          roundsSinceAsk = 0;
          steppedInSinceApproval = false;
          strongerTried = false;
          strongerTurn = false;
          unchangedTurns = 0;
          await this.coach.approved(context);
          const approvedText = approvedStep ? brief.steps?.[approvedStep.index] : undefined;
          if (approvedText) doneSteps.push(approvedText);
          // Problems the review found elsewhere are noted for the person, not added as steps: a plan that grows with every
          // review never ends.
          const later = verdict.laterIssues?.length ?? 0;
          if (later) this.record(conversationId, owner, 'architect', `${approvedStep ? 'The step' : 'The work'} passed; ${later} other issue${later === 1 ? ' is' : 's are'} noted for later, outside this work.`);
          if (context.smallBuilder && stepCursor + 1 < (brief.steps?.length ?? 0)) {
            stepCursor += 1;
            turns = turnsFor(brief);
            continue;
          }
          return this.settle(conversationId, owner, 'finished', reviewed.label === 'KAI delivery'
            ? `Delivery completed in ${state.round} round${state.round === 1 ? '' : 's'}.${readyToCommit(context.publishNote)}`
            : `Approved by the Architect after ${state.round} round${state.round === 1 ? '' : 's'}.${readyToCommit(context.publishNote)}`, 'completed', {
            words: `${verdict.closing?.trim() || verdict.summary}${followUpText(context.ledger)}`,
            check: reviewed.check,
            brief,
          });
        }

        revisionsInARow = verdict.verdict === 'revise' ? revisionsInARow + 1 : 0;
        const needsStepIn = stuck || verdict.verdict === 'replan' || revisionsInARow >= REVISIONS_BEFORE_STEP_IN;

        // The facts behind the question, so the screen can explain it to a beginner beside the buttons.
        const facts = (kind: AskFact['kind'], why: string | null): AskFact => ({
          kind,
          rounds: state.round,
          lastVerdict,
          unchangedTurns,
          stuckReason: why,
          planAllDone: planDone >= planItems.length,
          builderSaysDone: WORK_DONE_CLAIM.test(lastBuilderReply),
          hasCorrections: verdict.corrections.length > 0,
        });

        // Never a cut-off: after a long time without an approval the person is asked.
        let askedThisRound = false;
        const offer = sameBlocker ? await this.blockerOffer(input.projectId, builtOutput) : null;
        const tooManyStepIns = needsStepIn && stepInsSinceAsk >= STEP_INS_BEFORE_ASKING;
        const steppedInVain = needsStepIn && steppedInSinceApproval && revisionsInARow >= REVISIONS_BEFORE_STEP_IN;
        const askAnyway = strongerTurn;
        strongerTurn = false;
        // Before the person is asked, a stronger model gets one turn at what the local one could not do.
        if ((sameBlocker || roundsSinceAsk >= ROUNDS_BEFORE_ASKING || tooManyStepIns || steppedInVain) && !strongerTried && !offer) {
          strongerTried = true;
          const stronger = await this.coach.strongerBuilder(context, implementer);
          if (stronger) {
            const label = this.coach.label(stronger);
            this.record(conversationId, owner, null, `${implementerLabel} is not getting further on this, so ${label} builds the next turn. ${implementerLabel} carries on after that.`);
            const step = turns.find((turn) => turn.step)?.step;
            turns = [{
              role: 'implementer', target: stronger, step,
              prompt: `${correctionPrompt(verdict, brief, label)}\n\nAnother model worked on this and stopped getting further${reason ? ` (${reason})` : ''}. You are taking over for this one turn: read what is there, then finish it.${step ? ` This is step ${step.index + 1} of ${step.of}: ${brief.steps?.[step.index] ?? ''}. Do this step only.` : ''}`,
            }];
            strongerTurn = true;
            lastStuckReason = null;
            continue;
          }
        }
        if (sameBlocker) {
          const carryOn = await this.ask(conversationId, active, offer
            ? `The Implementer is stuck on the same thing again${reason ? ` (${reason})` : ''}: it is blocked on this project's dev server. Clear it with the button, or Continue or finish here.`
            : `The Implementer is stuck on the same thing again${reason ? ` (${reason})` : ''}, and another brief is unlikely to change that. Continue, or finish here?`, offer, askData(facts('stuck', reason)));
          if (!carryOn) return this.settle(conversationId, owner, active.controller.signal.aborted ? 'stopped' : 'finished', 'Finished at your request, without the Architect\'s approval.', active.controller.signal.aborted ? 'stopped' : 'partial');
          roundsSinceAsk = 0;
          stepInsSinceAsk = 0;
          askedThisRound = true;
          lastStuckReason = null;
        } else if (roundsSinceAsk >= ROUNDS_BEFORE_ASKING || tooManyStepIns || askAnyway) {
          // The question says why there is no approval, from the facts the loop already has.
          const lastReview = lastVerdict
            ? ` Last review (${lastVerdict.label}): ${lastVerdict.verdict.toLowerCase()} — ${lastVerdict.summary.trim().slice(0, 200)}`
            : '';
          const noChangeLine = unchangedTurns >= 2 ? ' The last turns changed no files; if the work was already done, choose Finish here.' : '';
          stepInsSinceAsk = 0;
          const own = await this.ports.onItsOwn?.(conversationId).catch(() => false)
            ? onItsOwnAnswer(facts('rounds', reason), reviewed.check?.ran === true && reviewed.check.passed === false, selfContinues)
            : null;
          if (own === 'finish') {
            return this.settle(conversationId, owner, 'finished', `Finished on its own: the plan is done and the last turns changed no files, but the Architect had not signed off.${lastReview}`, 'partial');
          }
          if (own === 'continue') {
            selfContinues += 1;
            this.record(conversationId, owner, null, `${state.round} rounds without approval; running on its own, so it carries on with the Architect's corrections.`);
          }
          const carryOn = own === 'continue' || await this.ask(conversationId, active, `${state.round} rounds without the Architect's approval.${lastReview}${noChangeLine} Continue, or finish here?`, await this.blockerOffer(input.projectId, builtOutput), askData(facts('rounds', reason)));
          if (!carryOn) return this.settle(conversationId, owner, active.controller.signal.aborted ? 'stopped' : 'finished', 'Finished at your request, without the Architect\'s approval.', active.controller.signal.aborted ? 'stopped' : 'partial');
          roundsSinceAsk = 0;
          askedThisRound = true;
        }

        if (needsStepIn) {
          // One question per round: having just been told to carry on, the person is not asked the same thing again.
          if (!askedThisRound && steppedInVain) {
            const carryOn = await this.ask(conversationId, active, 'The Architect has already stepped in and the work is still not right. Continue, or finish here?', null, askData(facts('stepped-in', reason)));
            if (!carryOn) return this.settle(conversationId, owner, active.controller.signal.aborted ? 'stopped' : 'finished', 'Finished at your request, without the Architect\'s approval.', active.controller.signal.aborted ? 'stopped' : 'partial');
            revisionsInARow = 0;
          }
          this.phase(conversationId, owner, 'replanning', 'architect', 'The Architect is stepping in.');
          const circling = stuck && /repeat|circles|changed nothing/i.test(reason ?? '');
          const drift = planOffCourse(planDone, state.round, planItems);
          const whyBase = stuck
            ? `The Implementer is stuck${reason ? `: ${reason}` : '.'}${circling ? ' It keeps re-reading and describing the work instead of editing. A small model needs one concrete first step: name the single file and the exact change to make first, and tell it to make that edit before reading anything else.' : ''}`
            : verdict.verdict === 'replan'
              ? `Your review found the approach is wrong: ${verdict.summary}`
              : `The Implementer has failed review ${revisionsInARow} times in a row. Latest problems: ${verdict.corrections.join('; ') || verdict.summary}`;
          // A replacement brief in the verdict is taken as it stands — inside the task's limits; otherwise the Architect is asked for one.
          stepInsSinceAsk += 1;
          if (verdict.verdict === 'replan' && verdict.brief) {
            if (context.ledger) startNextPiece(context.ledger);
            brief = dropDoneSteps(this.coach.withinTaskLimits(context, verdict.brief, input.prompt), doneSteps);
            rememberRunBrief(conversationId, brief);
            stepCursor = 0;
            this.record(conversationId, owner, 'architect', 'New brief issued.');
          } else {
            const notes = context.smallBuilder ? scopedServerRule(await this.ports.stepNotes?.(input.projectId, conversationId).catch(() => '') ?? '') : '';
            const why = [
              whyBase,
              drift,
              doneSteps.length ? `Steps already approved, do not list them again:\n${doneSteps.map((step) => `- ${step}`).join('\n')}` : '',
              verdict.corrections.length ? `Make the last review's corrections the first steps: ${verdict.corrections.join('; ')}` : '',
            ].filter(Boolean).join('\n\n');
            // The person's kept words go with the step-in, so the new brief accounts for what they said.
            const withKept = kept ? `${why}\n\nThe person said during the run, and the new brief must account for it: ${kept}` : why;
            const stepped = await this.coach.stepIn(context, brief, input.prompt, notes ? `${withKept}\n\nWhat the builder noted in its steps:\n${notes}` : withKept);
            this.addCost(conversationId, 'architect', stepped.costUsd);
            if (stopped()) return this.settle(conversationId, owner, 'stopped', 'Stopped.');
            // Failing review calls for another way there, not for another finish line. Only an approach found wrong, or a
            // blocker, may change what "done" means.
            const sameLine = !stuck && verdict.verdict === 'revise';
            brief = dropDoneSteps(sameLine ? { ...stepped.brief, doneChecks: brief.doneChecks } : stepped.brief, doneSteps);
            rememberRunBrief(conversationId, brief);
            stepCursor = 0;
            this.record(conversationId, owner, 'architect', stepped.readable ? `Stepped in with a new brief (${stepped.label}).` : 'Stepped in, but the new brief could not be read; the old one stands.');
          }
          if (brief.nothingLeft) return this.settle(conversationId, owner, 'finished', nothingLeftMessage(brief, context.publishNote), 'completed');
          steppedInSinceApproval = true;
          revisionsInARow = 0;
          turns = turnsFor(brief);
          await writeSteps(brief);
          continue;
        }

        // A correction of one step is still that step: it is judged as the step, and its approval records it as done.
        const currentStep = turns.find((turn) => turn.step)?.step;
        // Corrections the Architect calls mechanical go to the Worker; anything needing judgement stays with the Implementer.
        turns = worker && workerLabel && verdict.verdict === 'revise' && verdict.routine
          ? [{ role: 'worker', prompt: workerCorrectionPrompt(verdict, brief, workerLabel), step: currentStep }]
          : [{ role: 'implementer', prompt: correctionPrompt(verdict, brief, implementerLabel), step: currentStep }];
      }
    } catch (error) {
      if (active.controller.signal.aborted || error instanceof RunStoppedError) return this.settle(conversationId, owner, 'stopped', 'Stopped.');
      return this.settle(conversationId, owner, 'failed', error instanceof Error ? error.message : String(error));
    }
  }
}
