import { buildCommandRisk, unsavedExisting } from './build-safety';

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

export interface BuildRules {
  /** Nobody is watching, so nothing may wait for an answer. */
  unattended: boolean;
  /** The task's agreed check, which runs without being asked about. */
  checkCommand: string;
}

export type BuildVerdict = { decision: 'deny'; reason: string } | { decision: 'ask'; reason: string } | { decision: 'allow' } | null;

/** Tools that run a command, and the input field that holds it. */
const COMMAND_TOOLS: Record<string, string> = { run_command: 'command', terminal_run: 'command', terminal_start: 'command', terminal_write: 'input' };

/**
 * The rules every build run is held to, whatever access it was given: it never commits, pushes or deploys, and anything
 * that destroys is asked about, or refused when nobody is there to ask.
 */
export class BuildGuard {
  private readonly runs = new Map<string, BuildRules>();

  set(conversationId: string, rules: BuildRules): void { this.runs.set(conversationId, rules); }

  rules(conversationId: string): BuildRules | undefined { return this.runs.get(conversationId); }

  /** What a build makes of a tool call. Null leaves it to the ordinary permissions. */
  judge(conversationId: string, tool: string, input: unknown): BuildVerdict {
    const rules = this.runs.get(conversationId);
    if (!rules) return null;
    // A tool from an outside server arrives as mcp_<server>_<tool>.
    const name = /^mcp_.*_(terminal_(?:run|start|write))$/.exec(tool)?.[1] ?? tool;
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
    // Nobody is there to approve ordinary commands, and the task cannot pass without running them.
    return rules.unattended ? { decision: 'allow' } : null;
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
