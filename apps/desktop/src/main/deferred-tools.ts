import type { AutonomyMode } from '@kai/contracts';
import type { ExternalToolPort, ProjectToolExecution, ProjectToolPolicy } from './project-tools';
import { isUiWork } from './ui-intent';

/**
 * Every outside (MCP) tool's full schema is re-sent on every round of a run. With several servers connected that is
 * thousands of tokens of tools the task never touches. Past a threshold the model is instead offered `tool_search`
 * plus a list of names; searching loads the matching schemas into the same run, from the next round on.
 */
export const DEFER_MIN_TOOLS = 12;
export const DEFER_MIN_CHARS = 12_000;
/** The search tool's own description is sent every round, so it stays short however many tools there are. */
const MAX_SEARCH_DESCRIPTION = 2_400;
const MAX_NAMES_PER_SERVER = 5;
const MAX_LOADED_PER_SEARCH = 8;

export interface DeferOptions {
  /** Defer whatever the number of tools (a small model). */
  force?: boolean;
  /** Tool names that are always offered in full and never go behind the search. */
  keep?: readonly string[];
  /** Tools whose names match are also always offered in full. */
  keepMatching?: RegExp;
  /** The task text. With `force`, a few tools it clearly calls for are offered from the start. */
  task?: string;
  /**
   * Names loaded earlier in the same job. A later run of that job starts with them already offered, and what this run
   * loads is added to it, so the list a model sees only grows. A changing list makes a local server read the whole
   * prompt again.
   */
  remembered?: Set<string>;
}

export const TOOL_SEARCH_NAME = 'tool_search';

interface Described {
  name: string;
  description: string;
  definition: unknown;
}

function describe(definition: unknown): Described | undefined {
  if (!definition || typeof definition !== 'object') return undefined;
  const record = definition as { name?: unknown; description?: unknown };
  if (typeof record.name !== 'string' || !record.name) return undefined;
  return { name: record.name, description: typeof record.description === 'string' ? record.description : '', definition };
}

/** True when the outside tools are big enough that listing them all costs more than searching for them. */
export function shouldDefer(definitions: readonly unknown[]): boolean {
  if (definitions.length >= DEFER_MIN_TOOLS) return true;
  let chars = 0;
  for (const definition of definitions) {
    try { chars += JSON.stringify(definition).length; } catch { /* an unserialisable schema counts as nothing */ }
  }
  return chars >= DEFER_MIN_CHARS;
}

const BROWSER_TOOLS = ['browser_navigate', 'browser_snapshot', 'browser_click', 'browser_type', 'browser_evaluate', 'browser_console_messages', 'browser_resize'];
const DESIGN_TOOLS = ['list_documents', 'list_pages', 'switch_page', 'get_page_tree', 'find_nodes', 'get_node', 'get_jsx', 'describe', 'render', 'create_page', 'set_fill', 'rename_node', 'delete_node'];

/** Return catalogue names that match browser or design intent in a task. */
export function preloadToolNames(task: string, names: readonly string[]): string[] {
  // UI work counts as browser intent too: the model should be able to look at the interface it changed.
  const browserIntent = /\b(?:browser|playwright|web\s+page|webpage|website|screenshot|localhost|on\s+the\s+page|this\s+page|screen|button|form|layout|front\s+end|frontend|ui)\b/i.test(task) || isUiWork(task);
  const designIntent = /\b(?:open\s*-?\s*pencil|openpencil|mock\s*-?\s*up|figma|artboard|wireframe|design\s+file|design\s+board|match\s+the\s+design)\b/i.test(task);
  return names.filter((name) => {
    const browserTool = BROWSER_TOOLS.find((tool) => name.endsWith(`_${tool}`));
    const designTool = DESIGN_TOOLS.find((tool) => name.endsWith(`_${tool}`));
    if (!name.startsWith('mcp_')) return false;
    const tool = browserTool || designTool;
    if (!tool) return false;
    const server = name.slice(4, -(tool.length + 1)).toLowerCase();
    return (browserIntent && browserTool && server.includes('playwright')) ||
      (designIntent && designTool && server.includes('pencil'));
  });
}

function words(text: string): string[] {
  return text.toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length > 1);
}

/** Tools ranked by how well the query matches their name (heavily) and description. `select:a,b` loads exact names. */
export function rankTools(tools: readonly Described[], query: string, limit = MAX_LOADED_PER_SEARCH): Described[] {
  const trimmed = query.trim();
  if (/^select:/i.test(trimmed)) {
    const wanted = new Set(trimmed.slice(7).split(',').map((name) => name.trim()).filter(Boolean));
    return tools.filter((tool) => wanted.has(tool.name)).slice(0, limit);
  }
  const terms = words(trimmed);
  if (terms.length === 0) return [];
  const scored = tools.map((tool) => {
    const nameWords = new Set(words(tool.name));
    const descWords = new Set(words(tool.description));
    let score = 0;
    for (const term of terms) {
      if (nameWords.has(term)) score += 4;
      else if (tool.name.toLowerCase().includes(term)) score += 2;
      if (descWords.has(term)) score += 1;
    }
    return { tool, score };
  });
  return scored.filter((entry) => entry.score > 0).sort((a, b) => b.score - a.score).slice(0, limit).map((entry) => entry.tool);
}

function serverName(description: string): string {
  return /^MCP server ([^:]+):/.exec(description)?.[1]?.trim() || 'Other';
}

/** Every server with its tool count and a few names, the everyday ones first, so none is invisible to the model. */
function catalogueText(tools: readonly Described[], namesPerServer: number): string {
  const groups = new Map<string, string[]>();
  for (const tool of tools) {
    const group = serverName(tool.description);
    groups.set(group, [...(groups.get(group) ?? []), tool.name]);
  }
  const everyday = [...BROWSER_TOOLS, ...DESIGN_TOOLS];
  const rank = (name: string): number => {
    const index = everyday.findIndex((tool) => name.endsWith(`_${tool}`));
    return index < 0 ? everyday.length : index;
  };
  return [...groups].map(([server, names]) => {
    const shown = [...names].sort((a, b) => rank(a) - rank(b)).slice(0, namesPerServer);
    return `${server} (${names.length}): ${shown.join(', ')}${names.length > shown.length ? ', …' : ''}`;
  }).join('; ');
}

function toolSearchDefinition(tools: readonly Described[], preloaded: readonly string[]): unknown {
  const guidance = 'Outside tools: use them whenever the task involves them. To check a web page, use the browser and read it with browser_snapshot, which returns text. To read or draw a design, use the design editor. '
    + 'They are not all loaded: call this with a few keywords, or "select:name1,name2" for exact names, and call them from your next step.';
  const loaded = preloaded.length > 0 ? ` ${preloaded.length} likely ${preloaded.length === 1 ? 'tool is' : 'tools are'} already loaded: call ${preloaded.length === 1 ? 'it' : 'them'} directly.` : '';
  // Fewer names for each server until it fits.
  let namesPerServer = MAX_NAMES_PER_SERVER;
  let description = '';
  do {
    description = `${guidance}${loaded} Servers: ${catalogueText(tools, namesPerServer)}.`;
    namesPerServer -= 1;
  } while (description.length > MAX_SEARCH_DESCRIPTION && namesPerServer > 0);
  return {
    type: 'function',
    name: TOOL_SEARCH_NAME,
    description: description.slice(0, MAX_SEARCH_DESCRIPTION),
    parameters: {
      type: 'object',
      properties: { query: { type: 'string', description: 'Keywords describing what you need to do, or "select:" followed by comma-separated tool names.' } },
      required: ['query'],
      additionalProperties: false,
    },
  };
}

/**
 * One run's view of the outside tools. Call `definitions()` once at the start of the run and keep sending the array
 * it returns: loading a tool adds to that same array, so later rounds offer it without another lookup.
 */
export function deferExternalTools(port: ExternalToolPort | undefined, forceOrOptions: boolean | DeferOptions = false): ExternalToolPort | undefined {
  if (!port) return port;
  const options = typeof forceOrOptions === 'boolean' ? { force: forceOrOptions } : forceOrOptions;
  const force = options.force === true;
  const keep = new Set(options.keep || []);
  const kept = (name: string): boolean => keep.has(name) || options.keepMatching?.test(name) === true;
  let live: unknown[] | undefined;
  let catalog: Described[] = [];
  const loaded = new Set<string>();

  return {
    async definitions() {
      const all = await port.definitions();
      // `force` is for a small model, which pays for every schema it is sent: it sees one search tool and loads the rest by name.
      const retained = all.filter((definition) => {
        const entry = describe(definition);
        return entry && kept(entry.name);
      });
      const eligible = all.filter((definition) => {
        const entry = describe(definition);
        return !entry || !kept(entry.name);
      });
      if (eligible.length === 0) return all;
      if (!force && !shouldDefer(eligible)) return all;
      catalog = eligible.map(describe).filter((entry): entry is Described => Boolean(entry));
      const preloaded = options.task ? preloadToolNames(options.task, catalog.map((tool) => tool.name)) : [];
      loaded.clear();
      for (const name of preloaded) { loaded.add(name); options.remembered?.add(name); }
      for (const name of options.remembered ?? []) if (catalog.some((tool) => tool.name === name)) loaded.add(name);
      live = [toolSearchDefinition(catalog, preloaded), ...retained, ...catalog.filter((tool) => loaded.has(tool.name)).map((tool) => tool.definition)];
      return live;
    },
    policy(name: string, autonomy: AutonomyMode): ProjectToolPolicy | undefined {
      // Searching only reads a list of names; it is allowed wherever the model is allowed to see tools at all.
      if (name === TOOL_SEARCH_NAME && live) return { decision: 'allow' };
      return port.policy(name, autonomy);
    },
    async execute(name: string, input: unknown, signal?: AbortSignal): Promise<ProjectToolExecution | undefined> {
      if (name !== TOOL_SEARCH_NAME || !live) return port.execute(name, input, signal);
      const query = typeof (input as { query?: unknown } | undefined)?.query === 'string' ? (input as { query: string }).query : '';
      let matches = rankTools(catalog, query);
      if (/^select:/i.test(query.trim())) {
        const wanted = query.trim().slice(7).split(',').map((value) => value.trim()).filter(Boolean);
        const expanded = new Set<string>();
        for (const requested of wanted) {
          expanded.add(requested);
          const short = catalog.filter((tool) => tool.name.endsWith(`_${requested}`));
          if (short.length) {
            const servers = new Set(short.map((tool) => serverName(tool.description)));
            if (short.length === 1 || servers.size === 1) for (const tool of short) expanded.add(tool.name);
          }
        }
        matches = catalog.filter((tool) => expanded.has(tool.name)).slice(0, MAX_LOADED_PER_SEARCH);
      }
      if (matches.length === 0) {
        return { ok: true, output: { loaded: [], note: `No outside tool matched "${query}". Try other keywords, or "select:" with an exact name from the list in this tool's description.` } };
      }
      const fresh = matches.filter((tool) => !loaded.has(tool.name));
      for (const tool of fresh) {
        loaded.add(tool.name);
        options.remembered?.add(tool.name);
        live.push(tool.definition);
      }
      return {
        ok: true,
        output: {
          loaded: matches.map((tool) => ({ name: tool.name, description: tool.description.slice(0, 200) })),
          note: fresh.length > 0 ? 'These tools are now available. Call them directly in your next step.' : 'These tools were already loaded. Call them directly.',
        },
      };
    },
  };
}

/**
 * One line for the run's context snapshot saying which outside tools were loaded on demand, read back from the
 * `tool_search` calls the run made. Undefined when the run never searched, so nothing is added for ordinary runs.
 */
export function deferredToolSummary(events: ReadonlyArray<{ type: string } & Record<string, unknown>>): string | undefined {
  const loaded = new Set<string>();
  let searches = 0;
  for (const event of events) {
    if (event.type !== 'tool.call' || event.name !== TOOL_SEARCH_NAME || event.status !== 'completed') continue;
    searches += 1;
    const list = (event.output as { loaded?: unknown } | undefined)?.loaded;
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      const name = (item as { name?: unknown } | null)?.name;
      if (typeof name === 'string') loaded.add(name);
    }
  }
  if (searches === 0) return undefined;
  const names = [...loaded];
  const shown = names.slice(0, 8).join(', ');
  return `Outside tools loaded on demand (${searches} ${searches === 1 ? 'search' : 'searches'}): ${names.length === 0 ? 'none matched' : `${shown}${names.length > 8 ? ` and ${names.length - 8} more` : ''}`}`;
}
