import { lenient } from '@kai/contracts';
import { normalizeText, onRepeatDetected, repeatsItself } from './repeat-watch';
import { detectRateLimit } from './rate-limit';
import {
  ARCHITECT_BRIEF_SENTINEL,
  ARCHITECT_REPORT_SENTINEL,
  architectReportSchema,
  type ArchitectReport,
  isSafeCheckCommand,
  ARCHITECT_STUCK_SENTINEL,
  ARCHITECT_VERDICT_SENTINEL,
  architectBriefSchema,
  architectSplitActive,
  architectVerdictSchema,
  roleTargetKey,
  splitWorker,
  directProviderPreset,
  modelHostOf,
  isOwnNetworkApi,
  type AppSettings,
  type AgentId,
  type AgentRunRequest,
  type AgentRunResult,
  type ArchitectBrief,
  type ArchitectLogEntry,
  type ArchitectPhase,
  type ArchitectRunInput,
  type ArchitectSplit,
  type ArchitectStatus,
  type ArchitectVerdict,
  type AutonomyMode,
  type RoleTarget,
  type RouteMode,
} from '@kai/contracts';

import type { ArchitectNote } from './architect-notes';
// One source of truth for what counts as a key or a token, so a logged reply is redacted exactly as a supervision prompt is.
import { forgetSupervisionStop, safeSupervisionExcerpt, SupervisionStoppedError, takeSupervisionStop } from './cloud-supervision';
import { NOTES_HEADING, stepFilePath } from './step-file';
import { testGuardNote, weakenedTestFlags } from './test-guard';
import { mentionsServerBlocker, scopedServerRule, scopeServerRules, type Offer } from './project-servers';
import { isPublishStep } from './publishing-state';
import { foreignFolders, type ForeignFolder } from './task-folders';
export { repeatsItself };

/**
 * The Architect / Implementer split.
 *
 * The Architect (a strong model) plans, reviews and sends work back; the Implementer writes the code. The Architect
 * never does the building: it runs read-only (`plan` autonomy), so "never implements" is a permission and not a
 * request. Everything here talks to the outside world through ports, the way the Auto session does, so the loop can
 * be driven in a test with no agent, no disk and no clock.
 */

const LOG_LIMIT = 80;
/** Revisions in a row the Implementer may fail review before the Architect steps in with a new brief. */
export const REVISIONS_BEFORE_STEP_IN = 3;
/** Rounds without an approval before the person is asked whether to carry on. A question, never a cut-off. */
export const ROUNDS_BEFORE_ASKING = 6;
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

/** The first balanced JSON object after the last occurrence of a marker, or null. Never read out of prose. */
export function extractJsonAfter(output: string, sentinel: string): unknown {
  const index = output.lastIndexOf(sentinel);
  if (index === -1) return null;
  const rest = output.slice(index + sentinel.length);
  const start = rest.indexOf('{');
  if (start === -1) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let position = start; position < rest.length; position += 1) {
    const char = rest[position]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === '{') depth += 1;
    else if (char === '}') {
      depth -= 1;
      if (depth === 0) {
        try {
          return JSON.parse(rest.slice(start, position + 1)) as unknown;
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

export function parseBrief(output: string): ArchitectBrief | null {
  const raw = extractJsonAfter(output, ARCHITECT_BRIEF_SENTINEL);
  if (!raw) return null;
  const parsed = lenient(architectBriefSchema).safeParse(raw);
  return parsed.success ? scopeServerRules(parsed.data) : null;
}

/** How much of an unreadable Architect reply may reach the log: enough to diagnose, never a transcript. */
export const BRIEF_LOG_REPLY_CHARS = 4_000;

/** An unreadable Architect reply prepared for the log: cut to the cap, with anything that looks like a key or token removed. */
export function logExcerpt(text: string): string {
  return safeSupervisionExcerpt('', text, BRIEF_LOG_REPLY_CHARS) ?? text.slice(0, BRIEF_LOG_REPLY_CHARS);
}

/** Why a reply cannot be read as a brief, in the words to show the model and the person; null when it can be read. */
export function briefParseFailure(output: string): string | null {
  if (parseBrief(output)) return null;
  const index = output.lastIndexOf(ARCHITECT_BRIEF_SENTINEL);
  if (index === -1) return `the reply contained no ${ARCHITECT_BRIEF_SENTINEL} line`;
  const after = output.slice(index + ARCHITECT_BRIEF_SENTINEL.length);
  if (!after.includes('{')) return `the ${ARCHITECT_BRIEF_SENTINEL} line was not followed by JSON`;
  const raw = extractJsonAfter(output, ARCHITECT_BRIEF_SENTINEL);
  if (raw === null) return `the JSON after ${ARCHITECT_BRIEF_SENTINEL} was incomplete or invalid`;
  const parsed = lenient(architectBriefSchema).safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues.slice(0, 3).map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`).join('; ');
    return `the brief JSON did not fit the required shape (${issues})`;
  }
  return 'the brief could not be read';
}

export function parseVerdict(output: string): ArchitectVerdict | null {
  const raw = extractJsonAfter(output, ARCHITECT_VERDICT_SENTINEL);
  if (!raw) return null;
  const parsed = lenient(architectVerdictSchema).safeParse(raw);
  return parsed.success ? scopeServerRules(parsed.data) : null;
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
export function crossCheckReport(report: ArchitectReport | null, material: string): { lines: string[]; missing: string[] } {
  if (!report) return { lines: ['The Implementer gave no structured report (<<KAI_REPORT>>), so only the changes below can be trusted.'], missing: [] };
  const changed = changedPaths(material).map(normalizePath);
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
const VERDICT_SHAPE = `{"verdict": "approve" | "revise" | "replan", "summary": "one or two sentences", "corrections": ["a specific fix"], "brief": <a new brief, only for "replan">}`;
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
    `Write a brief the Implementer can work from without asking you anything. Keep it short and concrete. Finish your reply with its own line:\n${ARCHITECT_BRIEF_SENTINEL} ${briefShape(workerLabel, smallBuilder)}`,
    'Every item in "doneChecks" must be something a reviewer can check against the files or a command, not a feeling.',
    TASK_SCOPE_NOTE,
    `Work that needs commands, a browser or edits is for the Implementer, not you: put it in the brief as steps. Write the brief once, with the ${ARCHITECT_BRIEF_SENTINEL} line last, and write nothing after it.`,
    'Fill "oneTestCommand" with the exact command that runs a single test file here (read package.json scripts and the test setup), and "buildCommand" if the tests read built output. A builder that has to work these out spends most of its turn on it.',
    SERVER_PLAN_NOTE,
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

const REPORT_LINE = `When you finish a turn, end your reply with its own line: ${ARCHITECT_REPORT_SENTINEL} {"filesChanged": ["path"], "checksRun": ["command and how it came out"], "unfinished": ["what you did not get to"]}. Report only what is true.`;

export function implementPrompt(brief: ArchitectBrief, task: string, label: string, workerLabel?: string): string {
  const routine = workerLabel ? (brief.routine ?? []) : [];
  return [
    `[Implementer · ${label}]`,
    'You are the Implementer. The Architect planned this work; build exactly what the brief says, no more and no less. A reviewer will judge your work against the "Done when" list.',
    `Original request:\n${task}`,
    `Brief:\n${briefText(brief)}`,
    ...(routine.length ? [`A second builder, the Worker (${workerLabel}), will do these routine steps after you. Do not do them yourself:\n${routine.map((step) => `- ${step}`).join('\n')}`] : []),
    BUILD_ACCESS_LINE,
    TEST_LINE,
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

export function reviewPrompt(brief: ArchitectBrief, task: string, material: string, implementerNote: string, label: string, check?: BriefCheck | null, withWorker = false, publishNote?: string | null): string {
  return [
    `[Architect · ${label}]`,
    'You are the Architect, reviewing the Implementer\'s work. You are read-only: do not edit files. Judge the work against the brief\'s "Done when" list and the original request. Be strict and specific: name what is wrong, not that it "could be better".',
    `Original request:\n${task}`,
    `Brief:\n${briefText(brief)}`,
    `The Implementer's closing note:\n${implementerNote.slice(-2_500) || '(none)'}`,
    `What changed in the project:\n${material || '(no changes were found in the working tree)'}`,
    ...(check ? [checkSection(check)] : []),
    ...(publishNote ? [noPublishLine(publishNote, 'review')] : []),
    TASK_SCOPE_NOTE,
    [
      'Decide:',
      '- "approve": every "Done when" item holds.',
      '- "revise": the approach is right but specific things are wrong; list them in "corrections", each one fixable on its own.',
      '- "replan": the approach itself is wrong or the Implementer is going in circles; give a new "brief".',
      ...(withWorker ? ['A Worker model is available for mechanical fixes. For "revise", set "routine": true only if every correction is mechanical (a rename, a missing line, a listed edit); anything needing judgement stays with the Implementer.'] : []),
      `Finish your reply with its own line:\n${ARCHITECT_VERDICT_SENTINEL} ${withWorker ? VERDICT_SHAPE_WITH_WORKER : VERDICT_SHAPE}`,
    ].join('\n'),
  ].join('\n\n');
}

export function correctionPrompt(verdict: ArchitectVerdict, brief: ArchitectBrief, label: string): string {
  const fixes = verdict.corrections.length
    ? verdict.corrections.map((item, index) => `${index + 1}. ${item}`).join('\n')
    : verdict.summary;
  return [
    `[Implementer · ${label}]`,
    'The Architect reviewed your work and sent it back. Fix exactly these, then stop. Do not redo what already passes.',
    `Fixes:\n${fixes}`,
    `Still the brief:\n${briefText(brief)}`,
    BUILD_ACCESS_LINE,
    TEST_LINE,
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
  /** Whether a target can run right now: a CLI that is signed in, an API with its key or its server reachable. */
  ready(target: RoleTarget): Promise<TargetReadiness>;
  /** The changes in the project's working tree, as text for the Architect to read; empty when there are none. */
  reviewMaterial(projectId: string): Promise<string>;
  /**
   * A fingerprint of the content of every changed file, for telling whether a turn changed anything. Without it the
   * review material is compared instead, which is bounded and so can miss an edit.
   */
  fingerprint?(projectId: string): Promise<string>;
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
    // Next available, in order: the fallback the person chose (else the Implementer), then whoever else is in the split.
    const standIn = split.fallback ?? split.implementer;
    const others = [split.implementer, splitWorker(split)].filter((target): target is RoleTarget => target !== null && roleTargetKey(target) !== roleTargetKey(standIn));
    const first = spent(standIn) ? { ready: false, reason: limitReason } : await this.ports.ready(standIn);
    let chosenStandIn: RoleTarget | null = first.ready ? standIn : null;
    for (const other of chosenStandIn ? [] : others) {
      if (spent(other)) continue;
      if ((await this.ports.ready(other)).ready) { chosenStandIn = other; break; }
    }
    if (!chosenStandIn) {
      throw new ArchitectUnavailableError(
        `The Architect (${this.label(split.architect)}) is unavailable${chosen.reason ? `: ${chosen.reason}` : ''}, and so is its stand-in (${this.label(standIn)})${first.reason ? `: ${first.reason}` : ''}.`,
      );
    }
    context.onFallback?.(
      `The Architect (${this.label(split.architect)}) is unavailable${chosen.reason ? `: ${chosen.reason}` : ''}. ${this.label(chosenStandIn)} is standing in.`,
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
    buildPrompt: (label: string) => string,
    extra: Partial<AgentRunRequest> = {},
  ): Promise<{ output: string; label: string; fallbackUsed: boolean; costUsd: number }> {
    // A usage limit moves the work to the next available model and the answer is asked for again; any other failure,
    // or running out of models, is reported as it always was. At most one switch per model in the split.
    for (let attempt = 0; ; attempt += 1) {
      const { target, fallbackUsed } = await this.architectTarget(context);
      const request = requestForTarget(
        target,
        { ...context.base, autonomy: 'plan' },
        // The Architect runs read-only, and a CLI in plan mode refuses any tool that writes, the project plan tool
        // included: three refused calls a turn was all it got. KAI builds the plan from the brief, so it is told not to.
        `${buildPrompt(this.label(target))}\n\nDo not call update_plan or any other tool that writes: you are read-only, and KAI turns your brief into the plan.`,
        // KAI wrote this prompt, so the Architect's transcript shows it folded as KAI's, not as a wall of text from the person.
        { freshSession: true, displaySource: 'kai', ...extra },
      );
      const result = await this.ports.runAgent(request, context.ownerWindowId);
      if (result.cancelled) throw new RunStoppedError();
      if (result.status === 'failed' || result.error) {
        if (context.exhausted && attempt < 4 && failedOnLimit(result)) {
          context.exhausted.add(limitKey(target));
          context.onSwitch?.(`The Architect (${this.label(target)}) has reached its usage limit, so the next available model takes over.`);
          continue;
        }
        throw new Error(`The Architect (${this.label(target)}) could not answer: ${(result.error ?? result.output ?? '').slice(-400) || 'the run failed'}`);
      }
      return { output: result.output ?? '', label: this.label(target), fallbackUsed, costUsd: result.costUsd ?? 0 };
    }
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
  ): Promise<{ verdict: ArchitectVerdict; readable: boolean; label: string; fallbackUsed: boolean; costUsd: number; check: BriefCheck | null }> {
    await this.publishing(context, task);
    const rawMaterial = await this.ports.reviewMaterial(context.projectId).catch(() => '');
    const material = trimReviewMaterial(rawMaterial);
    const check = ranCheck !== undefined ? ranCheck : await this.runBriefCheck(context.projectId, brief, signal);
    // What the Implementer says it did, set beside what the working tree shows. The diff wins.
    const crossCheck = crossCheckReport(parseReport(implementerNote), rawMaterial);
    const guard = testGuardNote(weakenedTestFlags(rawMaterial));
    const note = `${implementerNote.slice(-2_500) || '(none)'}\n\n${crossCheck.lines.join('\n')}${guard ? `\n\n${guard}` : ''}`;
    const answer = await this.ask(context, (label) => reviewPrompt(brief, task, material, note, label, check, splitWorker(context.split) !== null, context.publishNote), { splitRole: 'architect', taskText: task });
    const parsed = parseVerdict(answer.output);
    // A failing check overrules an approval: the Architect read the diff, but the work does not do what the brief said.
    // So does a report that names changes the working tree does not have: an approval cannot rest on a claim nothing backs.
    const verdict = parsed && parsed.verdict === 'approve' && check?.ran && check.passed === false && !check.auto
      ? checkFailedVerdict(check, 'Approved on reading, but the brief\'s check command failed, so the work is sent back.')
      : parsed && parsed.verdict === 'approve' && crossCheck.missing.length
        ? {
            verdict: 'revise' as const,
            summary: 'Approved on reading, but the Implementer\'s report names changes that are not in the project, so the work is sent back.',
            corrections: [`Your report says ${crossCheck.missing.join(', ')} changed, but nothing in the project shows it. Make the change, or correct the report.`],
          }
        : parsed;
    if (verdict) {
      this.note(context.projectId, {
        kind: verdict.verdict === 'approve' ? 'approved' : verdict.verdict === 'replan' ? 'replan' : 'revise',
        title: brief.goal,
        lines: [verdict.summary, ...verdict.corrections.map((correction) => `- ${correction}`)],
      });
      return { verdict, readable: true, label: answer.label, fallbackUsed: answer.fallbackUsed, costUsd: answer.costUsd, check };
    }
    // An unreadable verdict is not an approval. Sending it back with the Architect's own words is firmer than letting
    // unreviewed work through, and it is said in the log.
    const words = answer.output.trim().slice(-600) || 'The Architect gave no readable verdict.';
    return {
      verdict: { verdict: 'revise', summary: 'The review could not be read.', corrections: [words] },
      readable: false,
      label: answer.label,
      fallbackUsed: answer.fallbackUsed,
      costUsd: answer.costUsd,
      check,
    };
  }

  /** The Architect steps in: a new brief, or a pointer, after a review. */
  async stepIn(
    context: CoachContext,
    brief: ArchitectBrief,
    task: string,
    why: string,
  ): Promise<{ brief: ArchitectBrief; readable: boolean; label: string; fallbackUsed: boolean; costUsd: number }> {
    await this.publishing(context, task);
    const material = trimReviewMaterial(await this.ports.reviewMaterial(context.projectId).catch(() => ''));
    const answer = await this.ask(context, (label) => stepInPrompt(brief, task, why, material, label, this.workerLabel(context), context.smallBuilder, context.publishNote), { splitRole: 'architect', taskText: task });
    const parsed = parseBrief(answer.output);
    const next = parsed ? this.withinTaskLimits(context, parsed, task) : null;
    if (next) this.note(context.projectId, { kind: 'step-in', title: next.goal, lines: [`Why: ${why.slice(0, 400)}`, briefText(next)] });
    // The brief the run goes on with — the new one, or the old one when the step-in reply could not be read — is what
    // the supervisor should be shown from here on.
    rememberRunBrief(context.base.conversationId, next ?? brief);
    return { brief: next ?? brief, readable: next !== null, label: answer.label, fallbackUsed: answer.fallbackUsed, costUsd: answer.costUsd };
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// The normal-mode loop
// ---------------------------------------------------------------------------------------------------------------------

export interface ArchitectLoopPorts extends ArchitectCoachPorts {
  settings?(): Promise<AppSettings>;
  cancelAgent(conversationId: string): boolean;
  /** Opens a blank conversation for a task started with none, and shows it in the window. Without it one must be given. */
  openNewConversation?(projectId: string, title: string, ownerWindowId: number): Promise<{ id: string }>;
  /**
   * Puts the composer's own agent, mode, route and access back on the conversation once the run ends. Each role's run
   * records itself as the conversation's agent, so without this a tab reopened elsewhere would show whichever role ran last.
   */
  restoreComposer?(conversationId: string, composer: ComposerRecord): Promise<void>;
  /** Saves the split on the conversation, so the tab comes back with the same Architect and Implementer. */
  rememberSplit?(conversationId: string, split: ArchitectSplit): Promise<void>;
  announce(ownerWindowId: number, status: ArchitectStatus): void;
  now(): number;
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

interface ActiveLoop {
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
}

/** Plan → implement → review → correct, for a normal send. The same Architect that Auto uses, without Auto's check loop. */
export class ArchitectLoop {
  private readonly runs = new Map<string, ActiveLoop>();
  private readonly statuses = new Map<string, ArchitectStatus>();
  readonly coach: ArchitectCoach;

  constructor(private readonly ports: ArchitectLoopPorts) {
    this.coach = new ArchitectCoach(ports);
  }

  status(conversationId: string): ArchitectStatus | null {
    return this.statuses.get(conversationId) ?? null;
  }

  isRunning(conversationId: string): boolean {
    return this.runs.has(conversationId);
  }

  async start(requested: ArchitectRunInput, ownerWindowId: number): Promise<ArchitectStatus> {
    if (!architectSplitActive(requested.split)) throw new Error('Choose an Architect and an Implementer first.');
    let conversationId = requested.conversationId;
    if (!conversationId) {
      if (!this.ports.openNewConversation) throw new Error('A conversation is needed to run in.');
      conversationId = (await this.ports.openNewConversation(requested.projectId, requested.prompt.slice(0, 64), ownerWindowId)).id;
    }
    const input: ResolvedRun = { ...requested, conversationId };
    if (this.runs.has(input.conversationId)) throw new Error('The Architect is already working on this conversation.');
    await this.ports.rememberSplit?.(input.conversationId, input.split).catch(() => undefined);
    const active: ActiveLoop = {
      split: input.split,
      composer: { agent: input.agent, execution: input.execution ?? 'cli', route: input.route, autonomy: input.autonomy },
      controller: new AbortController(),
      ownerWindowId,
      done: Promise.resolve(),
      waiting: null,
      handoff: false,
      handoffReason: '',
    };
    const status = this.fresh(input);
    this.runs.set(input.conversationId, active);
    this.statuses.set(input.conversationId, status);
    this.phase(input.conversationId, ownerWindowId, 'preparing', null, 'Checking that both agents are ready.');
    active.done = this.drive(input, active).finally(() => this.runs.delete(input.conversationId));
    return status;
  }

  async stop(conversationId: string): Promise<ArchitectStatus | null> {
    const active = this.runs.get(conversationId);
    if (!active) return this.status(conversationId);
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

  /** The person's answer to a Continue / Finish question. */
  answer(conversationId: string, carryOn: boolean, takeOffer = false): ArchitectStatus | null {
    this.runs.get(conversationId)?.waiting?.(carryOn, takeOffer);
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

  private addCost(conversationId: string, role: 'architect' | 'implementer', usd: number | undefined): void {
    if (!usd || usd <= 0) return;
    const state = this.state(conversationId);
    if (role === 'architect') state.architectCostUsd += usd;
    else state.implementerCostUsd += usd;
  }

  private settle(conversationId: string, ownerWindowId: number, phase: 'finished' | 'stopped' | 'failed', message: string): void {
    // The run is over: whatever reads the brief by conversation (ipc.ts's supervision prompt) must not find this one.
    forgetRunBrief(conversationId);
    // Nor a stop recorded for it: the next run in this conversation decides for itself.
    forgetSupervisionStop(conversationId);
    const state = this.state(conversationId);
    const spent = state.architectCostUsd + state.implementerCostUsd;
    const split = this.runs.get(conversationId)?.split;
    // A CLI on its own subscription does not report what a run cost, so "$0.00" would read as "free" when it is "unknown".
    const share = (usd: number, target: RoleTarget | null | undefined): string =>
      usd > 0 ? `$${usd.toFixed(2)}` : target?.execution === 'cli' ? 'not reported' : '$0.00';
    // Said once, at the end, so a strong planner's share sits next to the builder's.
    const closing = spent > 0
      ? `${message} Cost about $${spent.toFixed(2)} (what was reported): Architect ${share(state.architectCostUsd, split?.architect)}, Implementer ${share(state.implementerCostUsd, split?.implementer)}.`
      : message;
    this.phase(conversationId, ownerWindowId, phase, null, closing);
    this.record(conversationId, ownerWindowId, null, closing);
    const run = this.runs.get(conversationId);
    if (run) void Promise.resolve(this.ports.restoreComposer?.(conversationId, run.composer)).catch(() => undefined);
  }

  /** Parks for Continue / Finish. Resolves true to carry on. */
  private async ask(conversationId: string, active: ActiveLoop, message: string, offer: Offer | null = null): Promise<boolean> {
    const state = this.state(conversationId);
    state.offer = offer ? { label: offer.label.slice(0, 200) } : null;
    this.phase(conversationId, active.ownerWindowId, 'waiting-for-you', null, message);
    this.record(conversationId, active.ownerWindowId, null, message);
    const answer = await new Promise<{ carryOn: boolean; takeOffer: boolean }>((resolve) => { active.waiting = (carryOn, takeOffer) => resolve({ carryOn, takeOffer: takeOffer === true }); });
    active.waiting = null;
    state.offer = null;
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

      this.phase(conversationId, owner, 'planning', 'architect', 'The Architect is planning.');
      const planned = await this.coach.plan(context, input.prompt).catch((error: unknown) => {
        // The two planning turns cost what they cost even though no brief came from them.
        if (error instanceof ArchitectBriefError) this.addCost(conversationId, 'architect', error.costUsd);
        throw error;
      });
      this.addCost(conversationId, 'architect', planned.costUsd);
      if (stopped()) return this.settle(conversationId, owner, 'stopped', 'Stopped.');
      let brief = planned.brief;
      // The plan the person sees, as first written, and how much of it is approved: a run that is several rounds in
      // with none of it done has usually wandered off to something outside it.
      const planItems = planned.brief.steps?.length ? planned.brief.steps : [planned.brief.goal];
      let planDone = 0;
      this.state(conversationId).fallbackUsed = planned.fallbackUsed || this.state(conversationId).fallbackUsed;
      this.record(conversationId, owner, 'architect', `Brief ready (${planned.label}): ${brief.goal}`);
      if (brief.nothingLeft) return this.settle(conversationId, owner, 'finished', nothingLeftMessage(brief, context.publishNote));

      // What one round builds: the Implementer first, then the Worker for the brief's routine steps when there are any.
      let stepCursor = 0;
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

      for (;;) {
        if (stopped()) return this.settle(conversationId, owner, 'stopped', 'Stopped.');
        if ((split.participation ?? 'automatic') === 'handsOn') {
          const block = context.smallBuilder && (brief.steps?.length ?? 0) >= 2
            ? brief.steps![stepCursor]
            : brief.goal;
          const number = context.smallBuilder && (brief.steps?.length ?? 0) >= 2 ? `Block ${stepCursor + 1} of ${brief.steps!.length}` : 'Next block';
          const carryOn = await this.ask(conversationId, active, `The Architect proposes ${number}: ${block}\n\nContinue to send this block to the Implementer, or Finish here?`);
          if (!carryOn) return this.settle(conversationId, owner, 'finished', 'Finished at your request before the next block.');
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
        for (const [index, turn] of turns.entries()) {
          const isWorker = turn.role === 'worker' && worker !== null;
          const label = isWorker ? (workerLabel ?? 'Worker') : implementerLabel;
          this.phase(conversationId, owner, state.round === 1 && index === 0 ? 'implementing' : 'correcting', 'implementer',
            isWorker ? 'The Worker is doing the routine steps.' : turn.step ? `The Implementer is on step ${turn.step.index + 1} of ${turn.step.of}.` : state.round === 1 ? 'The Implementer is building from the brief.' : 'The Implementer is fixing what the Architect sent back.', label);
          const outcome = await this.buildTurn({
            context, input, active, owner, base: builderBase, prompt: turn.prompt,
            target: isWorker ? worker! : implementer, first: state.round === 1 && index === 0,
          });
          const built = outcome.built;
          this.addCost(conversationId, 'implementer', built.costUsd);
          // A switch because of a usage limit holds for the rest of the run.
          if (isWorker) { worker = outcome.target; workerLabel = this.coach.label(outcome.target); } else { implementer = outcome.target; implementerLabel = this.coach.label(outcome.target); }
          if (stopped() || built.cancelled) return this.settle(conversationId, owner, 'stopped', 'Stopped.');
          if (built.status === 'failed' || built.error) {
            return this.settle(conversationId, owner, 'failed', `The ${isWorker ? 'Worker' : 'Implementer'} (${this.coach.label(outcome.target)}) failed: ${(built.error ?? built.output ?? '').slice(-300) || 'the run failed'}`);
          }
          outputs.push(built.output ?? '');
          // A turn that asked for help or went round in circles ends the round: the Architect steps in, not the next builder.
          if (implementerIsStuck(built.output ?? '') || repeatsItself(built.output ?? '')) break;
        }
        const builtOutput = outputs.join('\n\n');
        const asked = implementerIsStuck(builtOutput);
        const looping = !asked && repeatsItself(builtOutput);
        // A turn that left the working tree exactly as it was has built nothing, whatever its closing note says. That
        // is stuck only when the brief asked for file changes: a check-only brief, which lists no files, is done when
        // a turn passes its checks without editing anything.
        const treeAfter = asked || looping ? null : await this.treeSnapshot(input.projectId);
        const changedNothing = briefListsFiles(brief) && treeBefore !== null && treeAfter !== null && treeBefore === treeAfter;
        const stuck = asked || looping || changedNothing;
        const reason = asked ? stuckReason(builtOutput) : looping ? 'its reply repeats the same paragraphs' : changedNothing ? 'its turn changed nothing in the project' : null;
        if (stuck) {
          this.record(conversationId, owner, 'implementer', looping
            ? 'The Implementer\'s reply repeats itself, so it is treated as stuck.'
            : changedNothing
              ? 'The Implementer\'s turn changed nothing in the project, so it is treated as stuck.'
              : `The Implementer asked for help${reason ? `: ${reason}` : '.'}`);
          const cause = namedStuckCause(reason);
          if (cause) this.record(conversationId, owner, null, cause);
        }
        // The same blocker twice running means another brief will not help: ask the person at once, not after N rounds.
        const sameBlocker = stuck && sameStuckReason(reason, lastStuckReason);
        lastStuckReason = stuck ? reason : null;

        // The cheap check comes first. A failing check, or a turn that built nothing, goes straight back to the Implementer
        // without a paid review; the Architect reads the work once it is at least green.
        const precheck = changedNothing ? null : await this.coach.runBriefCheck(input.projectId, brief, active.controller.signal);
        let reviewed: Awaited<ReturnType<ArchitectCoach['review']>>;
        if (changedNothing) {
          reviewed = {
            verdict: { verdict: 'revise', summary: 'The Implementer\'s turn changed nothing in the project.', corrections: ['Your last turn left the project exactly as it was. Make the changes the brief asks for, then report them.'] },
            readable: true, label: 'KAI', fallbackUsed: false, costUsd: 0, check: null,
          };
        } else if (!stuck && precheck?.ran && precheck.passed === false && !precheck.auto) {
          reviewed = { verdict: checkFailedVerdict(precheck, 'The brief\'s check command failed, so the work went back without a review.'), readable: true, label: 'KAI check', fallbackUsed: false, costUsd: 0, check: precheck };
        } else {
          this.phase(conversationId, owner, 'reviewing', 'architect', 'The Architect is reviewing the work.');
          const notes = context.smallBuilder ? scopedServerRule(await this.ports.stepNotes?.(input.projectId, conversationId).catch(() => '') ?? '') : '';
          reviewed = await this.coach.review(context, brief, input.prompt, notes ? `${builtOutput}\n\nThe builder's notes from its steps:\n${notes}` : builtOutput, active.controller.signal, precheck);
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
        if (!reviewed.readable) this.record(conversationId, owner, null, 'The review could not be read, so the work was sent back rather than waved through.');

        if (verdict.verdict === 'approve' && !stuck) {
          // Persist a block as complete only after its review approves it. A finished builder turn can still fail
          // checks or be sent back by the Architect, so marking it done earlier made the saved plan lie.
          const approvedStep = turns.find((turn) => turn.step)?.step;
          if (approvedStep) await this.ports.tickStep?.(input.projectId, conversationId, approvedStep.index).catch(() => undefined);
          planDone += 1;
          if (context.smallBuilder && stepCursor + 1 < (brief.steps?.length ?? 0)) {
            stepCursor += 1;
            turns = turnsFor(brief);
            continue;
          }
          return this.settle(conversationId, owner, 'finished', `Approved by the Architect after ${state.round} round${state.round === 1 ? '' : 's'}.${readyToCommit(context.publishNote)}`);
        }

        revisionsInARow = verdict.verdict === 'revise' ? revisionsInARow + 1 : 0;
        const needsStepIn = stuck || verdict.verdict === 'replan' || revisionsInARow >= REVISIONS_BEFORE_STEP_IN;

        // Never a cut-off: after a long time without an approval the person is asked.
        let askedThisRound = false;
        if (sameBlocker) {
          const offer = await this.blockerOffer(input.projectId, builtOutput);
          const carryOn = await this.ask(conversationId, active, offer
            ? `The Implementer is stuck on the same thing again${reason ? ` (${reason})` : ''}: it is blocked on this project's dev server. Clear it with the button, or Continue or finish here.`
            : `The Implementer is stuck on the same thing again${reason ? ` (${reason})` : ''}, and another brief is unlikely to change that. Continue, or finish here?`, offer);
          if (!carryOn) return this.settle(conversationId, owner, active.controller.signal.aborted ? 'stopped' : 'finished', 'Finished at your request, without the Architect\'s approval.');
          roundsSinceAsk = 0;
          askedThisRound = true;
          lastStuckReason = null;
        } else if (roundsSinceAsk >= ROUNDS_BEFORE_ASKING) {
          const carryOn = await this.ask(conversationId, active, `${state.round} rounds and the Architect has not approved. Continue, or finish here?`, await this.blockerOffer(input.projectId, builtOutput));
          if (!carryOn) return this.settle(conversationId, owner, active.controller.signal.aborted ? 'stopped' : 'finished', 'Finished at your request, without the Architect\'s approval.');
          roundsSinceAsk = 0;
          askedThisRound = true;
        }

        if (needsStepIn) {
          // One question per round: having just been told to carry on, the person is not asked the same thing again.
          if (!askedThisRound && steppedInSinceApproval && revisionsInARow >= REVISIONS_BEFORE_STEP_IN) {
            const carryOn = await this.ask(conversationId, active, 'The Architect has already stepped in and the work is still not right. Continue, or finish here?');
            if (!carryOn) return this.settle(conversationId, owner, active.controller.signal.aborted ? 'stopped' : 'finished', 'Finished at your request, without the Architect\'s approval.');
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
          if (verdict.verdict === 'replan' && verdict.brief) {
            brief = this.coach.withinTaskLimits(context, verdict.brief, input.prompt);
            rememberRunBrief(conversationId, brief);
            stepCursor = 0;
            this.record(conversationId, owner, 'architect', 'New brief issued.');
          } else {
            const notes = context.smallBuilder ? scopedServerRule(await this.ports.stepNotes?.(input.projectId, conversationId).catch(() => '') ?? '') : '';
            const why = drift ? `${whyBase}\n\n${drift}` : whyBase;
            const stepped = await this.coach.stepIn(context, brief, input.prompt, notes ? `${why}\n\nWhat the builder noted in its steps:\n${notes}` : why);
            this.addCost(conversationId, 'architect', stepped.costUsd);
            if (stopped()) return this.settle(conversationId, owner, 'stopped', 'Stopped.');
            brief = stepped.brief;
            stepCursor = 0;
            this.record(conversationId, owner, 'architect', stepped.readable ? `Stepped in with a new brief (${stepped.label}).` : 'Stepped in, but the new brief could not be read; the old one stands.');
          }
          if (brief.nothingLeft) return this.settle(conversationId, owner, 'finished', nothingLeftMessage(brief, context.publishNote));
          steppedInSinceApproval = true;
          revisionsInARow = 0;
          turns = turnsFor(brief);
          await writeSteps(brief);
          continue;
        }

        // Corrections the Architect calls mechanical go to the Worker; anything needing judgement stays with the Implementer.
        turns = worker && workerLabel && verdict.verdict === 'revise' && verdict.routine
          ? [{ role: 'worker', prompt: workerCorrectionPrompt(verdict, brief, workerLabel) }]
          : [{ role: 'implementer', prompt: correctionPrompt(verdict, brief, implementerLabel) }];
      }
    } catch (error) {
      if (active.controller.signal.aborted || error instanceof RunStoppedError) return this.settle(conversationId, owner, 'stopped', 'Stopped.');
      return this.settle(conversationId, owner, 'failed', error instanceof Error ? error.message : String(error));
    }
  }
}
