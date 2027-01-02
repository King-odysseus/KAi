import { buildCommandRisk, unsavedExisting } from './build-safety';
import { onRepeatDetected } from './repeat-watch';

/** One file changed this many times in a single try is a model rewriting its way round a problem. */
export const EDITS_BEFORE_STUCK = 10;
/** With cloud help ready to take the next step, waiting longer only wastes time, so both signs count sooner. */
export const EDITS_BEFORE_HELP = 6;
export const SAME_FAILURES_BEFORE_HELP = 3;

/** Words in an outside tool's name that mean it changes a repository or a running service. */
const PUBLISHING_WORDS = new Set(['push', 'publish', 'deploy', 'redeploy', 'release', 'merge', 'commit']);
/** Words that mean it only looks, or drives a browser on this computer. */
const READING_WORDS = new Set(['get', 'list', 'search', 'read', 'find', 'view', 'show', 'describe', 'query', 'status', 'fetch', 'snapshot', 'screenshot', 'watch', 'recall', 'browser']);

/** The built-in tools that change or remove a file, and the fields that name it. */
const FILE_TOOLS: Record<string, string[]> = { write_file: ['path'], replace_in_file: ['path'], multi_edit: ['path'], delete_file: ['path'], move_file: ['from', 'to'] };

/** An outside tool arrives as mcp_<server>_<tool>, with nothing to say what it does but its name. */
function outsideTool(tool: string): { publishes: boolean; reads: boolean } {
  const words = tool.slice('mcp_'.length).toLowerCase().split(/[_-]+/);
  const reads = words.some((word) => READING_WORDS.has(word));
  const writesToRepository = (words.includes('pull') && words.includes('request') && words.some((word) => word === 'create' || word === 'update'))
    || tool.toLowerCase().includes('create_or_update_file');
  return { publishes: writesToRepository || (!reads && words.some((word) => PUBLISHING_WORDS.has(word))), reads };
}

/** True when a tool call would publish work off this computer: a push or release command, or an outside tool that does. */
export function publishes(tool: string, input: unknown, publishingCommand: (command: string) => boolean): boolean {
  const name = OUTSIDE_COMMAND_TOOL.exec(tool)?.[1] ?? tool;
  const field = COMMAND_TOOLS[name];
  if (field) {
    const command = (input as Record<string, unknown> | null)?.[field];
    return typeof command === 'string' && publishingCommand(command);
  }
  return tool.startsWith('mcp_') && outsideTool(tool).publishes;
}

export interface BuildRules {
  /** Nobody is watching, so nothing may wait for an answer. */
  unattended: boolean;
  /** The task's agreed check, which runs without being asked about. */
  checkCommand: string;
  /** A try at the task is under way, so going round in circles ends it. */
  trying?: boolean;
  /** Cloud help is ready to step in if this try ends. */
  helped?: boolean;
}

export type BuildVerdict = { decision: 'deny'; reason: string } | { decision: 'ask'; reason: string } | { decision: 'allow' } | null;

/** Tools that run a command, and the input field that holds it. */
const COMMAND_TOOLS: Record<string, string> = { run_command: 'command', terminal_run: 'command', terminal_start: 'command', terminal_write: 'input', app_open: 'command' };
/** An outside tool that runs a command, by the name it is given here. */
const OUTSIDE_COMMAND_TOOL = /^mcp_.*_(terminal_(?:run|start|write)|app_open)$/;
/** Operating an app the run opened to check it. Only such apps can be reached; the real mouse is a separate tool. */
const OPENED_APP_TOOL = /^mcp_kai[-_]window_app_(?:click|type|key|scroll|close)$/;

/** True for the check itself, or `node` running only test files that a `node --test` check already runs. */
export function runsOwnCheck(command: string, check: string): boolean {
  const asked = command.trim();
  const agreed = check.trim();
  if (!asked || !agreed) return false;
  if (asked === agreed) return true;
  const files = /^node(?:\s+--test)?\s+([\w./\s-]+)$/.exec(asked)?.[1]?.trim().split(/\s+/);
  if (!files || !/^node\s+--test\s/.test(agreed)) return false;
  const named = agreed.split(/\s+/);
  return files.every((file) => !file.startsWith('-') && named.includes(file));
}

/**
 * The rules every build run is held to, whatever access it was given: it never commits, pushes or deploys, and anything
 * that destroys is asked about, or refused when nobody is there to ask.
 */
export class BuildGuard {
  private readonly runs = new Map<string, BuildRules>();

  /** Why a try is going round in circles. */
  private readonly circling = new Map<string, string>();
  private readonly edits = new Map<string, Map<string, number>>();
  private readonly listening = new Map<string, () => void>();

  set(conversationId: string, rules: BuildRules): void {
    this.listening.get(conversationId)?.();
    this.listening.delete(conversationId);
    this.runs.set(conversationId, rules);
    if (!rules.trying) return;
    this.circling.delete(conversationId);
    this.edits.delete(conversationId);
    // The watch on a run's words only ever warned. In a build there is somewhere to go from here.
    this.listening.set(conversationId, onRepeatDetected(conversationId, () => this.stick(conversationId, 'it kept writing the same paragraph')));
  }

  trying(conversationId: string): boolean { return this.runs.get(conversationId)?.trying === true; }

  /** True while a try is under way that cloud help can follow. */
  helped(conversationId: string): boolean { return this.trying(conversationId) && this.runs.get(conversationId)?.helped === true; }

  /** Marks a try as going round in circles. The first reason found is the one kept. */
  stick(conversationId: string, reason: string): void {
    if (this.trying(conversationId) && !this.circling.has(conversationId)) this.circling.set(conversationId, reason);
  }

  stuck(conversationId: string): string | null { return this.circling.get(conversationId) ?? null; }

  /** Counts a change to a file: a check that fails differently each time shows up only as the same file changed again. */
  noteEdit(conversationId: string, file: string): void {
    if (!this.trying(conversationId)) return;
    const files = this.edits.get(conversationId) ?? new Map<string, number>();
    const count = (files.get(file) ?? 0) + 1;
    this.edits.set(conversationId, files.set(file, count));
    if (count >= (this.helped(conversationId) ? EDITS_BEFORE_HELP : EDITS_BEFORE_STUCK)) this.stick(conversationId, `it changed ${file} ${count} times`);
  }

  rules(conversationId: string): BuildRules | undefined { return this.runs.get(conversationId); }

  /** What a build makes of a tool call. Null leaves it to the ordinary permissions. */
  judge(conversationId: string, tool: string, input: unknown): BuildVerdict {
    const rules = this.runs.get(conversationId);
    if (!rules) return null;
    if (rules.unattended && OPENED_APP_TOOL.test(tool)) return { decision: 'allow' };
    // A tool from an outside server arrives as mcp_<server>_<tool>.
    const name = OUTSIDE_COMMAND_TOOL.exec(tool)?.[1] ?? tool;
    if (tool.startsWith('mcp_') && name === tool) {
      const outside = outsideTool(tool);
      if (outside.publishes) return { decision: 'deny', reason: 'This outside tool publishes or commits, which a build never does. The person reviews the changes and publishes them.' };
      if (rules.unattended && !outside.reads) return { decision: 'deny', reason: 'Nobody is watching this build, so outside tools that change things are not used. Do the work with the project tools.' };
    }
    // A write helper works in a copy of its own, outside these rules.
    if (name === 'task') return { decision: 'deny', reason: 'Builds do their own work. Make the change yourself instead of handing it to a helper.' };
    if (name === 'ask_user' && rules.unattended) return { decision: 'deny', reason: 'Nobody is watching this build. Choose the safest option that fits the task, and say what you chose.' };
    const field = COMMAND_TOOLS[name];
    if (!field) return null;
    const value = (input as Record<string, unknown> | null)?.[field];
    const command = typeof value === 'string' ? value : '';
    const risk = buildCommandRisk(command);
    if (risk?.kind === 'forbidden') return { decision: 'deny', reason: `${risk.reason} The person reviews the changes and publishes them.` };
    if (risk?.kind === 'destructive') {
      return rules.unattended
        ? { decision: 'deny', reason: `${risk.reason} Nobody is watching this build, so it cannot be allowed. Find another way, or say what is needed.` }
        : { decision: 'ask', reason: risk.reason };
    }
    // KAI runs the task's own check without asking, so the model may too. Nobody is there to approve ordinary commands
    // in an unattended build, and the task cannot pass without running them.
    return rules.unattended || runsOwnCheck(command, rules.checkCommand) ? { decision: 'allow' } : null;
  }

  /** A change to a file that no saved copy holds could not be undone, so it is asked about, or refused with nobody there. */
  async judgeFiles(conversationId: string, tool: string, input: unknown, root: string): Promise<BuildVerdict> {
    const rules = this.runs.get(conversationId);
    const fields = FILE_TOOLS[tool];
    if (!rules || !fields) return null;
    const files = fields.map((field) => (input as Record<string, unknown> | null)?.[field]).filter((value): value is string => typeof value === 'string');
    const unsaved = await unsavedExisting(root, files);
    if (!unsaved.length) return null;
    const reason = `${unsaved.join(', ')} is in no saved copy of the project, so changing it could not be undone.`;
    return rules.unattended ? { decision: 'deny', reason: `${reason} Nobody is watching this build. Leave it as it is, and say what is needed.` } : { decision: 'ask', reason };
  }
}

export const buildGuard = new BuildGuard();
