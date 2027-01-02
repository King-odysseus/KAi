import type { ExternalToolPort } from './project-tools';
import { uiWorkMatch } from './ui-intent';

/**
 * Which outside (MCP) tools a gateway job is sent. A gateway model gets one fixed list for the whole job, so the list
 * has to be small: three hundred tools were about 75,000 tokens, and the server read all of them before the first
 * word. KAI's own tools and the terminal are always in; any other server is in only when the job is about what it
 * does (or names it), and a server with many tools is offered by its most-used ones. Everything else is reached through
 * two tools that are always in the list, `find_tools` and `call_tool`, so the list never has to change mid-job.
 * The choice is made once, when the job starts, and the list then stays as it is.
 */

export const FIND_TOOLS_NAME = 'find_tools';
export const CALL_TOOL_NAME = 'call_tool';
/** A server with more tools than this is offered by its core set only. */
export const LARGE_SERVER_TOOLS = 20;

/** The most-used tools of the big servers, in the order they are offered. Anything else is reached with find_tools. */
const CORE: Record<string, readonly string[]> = {
  'open-pencil': ['get_selection', 'get_node', 'find_nodes', 'query_nodes', 'get_page_tree', 'list_pages', 'switch_page', 'create_page', 'create_shape', 'update_node', 'set_fill', 'set_stroke', 'set_text', 'set_layout', 'delete_node', 'rename_node', 'clone_node', 'group_nodes', 'batch_update', 'render', 'export_image', 'get_style_guide'],
  'playwright-browser': ['browser_navigate', 'browser_snapshot', 'browser_click', 'browser_type', 'browser_fill_form', 'browser_take_screenshot', 'browser_evaluate', 'browser_wait_for', 'browser_press_key', 'browser_console_messages', 'browser_network_requests', 'browser_tabs', 'browser_navigate_back', 'browser_select_option', 'browser_hover', 'browser_close'],
};
const FALLBACK_CORE = 20;

/** The terminal and the tools KAI itself adds (history, brain) are part of every coding job. */
const ALWAYS = /^mcp[-_]kai[-_](?:terminal|project)[-_]/;

/**
 * What each known server is for, in the words a job would use. These are deliberately narrow: a plain word such as
 * "window", "click", "icon" or "design" turns up in ordinary coding tasks, and one match brings in a whole server.
 */
const TOPICS: Record<string, RegExp> = {
  'playwright-browser': /\b(playwright|e2e|end-to-end|headless|browser (?:test|tests|automation|window)|(?:in|with|using) (?:the |a )?browser|open (?:the )?(?:page|site|url) in)\b/i,
  'open-pencil': /\b(open-?pencil|figma|mock-?up|wireframe|artboard|ui design|design (?:the|a|an) (?:screen|page|ui|layout))\b/i,
  vectorcraft: /\b(vectorcraft|svg|vector (?:art|graphic|graphics|illustration)|draw (?:a|an|the) (?:logo|icon|illustration))\b/i,
  effectcraft: /\b(effectcraft|particles?|shaders?|motion graphics?|visual effects?)\b/i,
  blender: /\b(blender|3d (?:model|scene|render)|\.blend)\b/i,
  'kai-window': /\b(kai-window|ui automation|screenshot of (?:the )?(?:app|window|screen)|click (?:on )?(?:the )?(?:app|window)|electron|tauri|desktop app|native app|egui|winui|wpf|winforms|cargo run)\b|\.exe\b/i,
};

export function toolNameOf(tool: unknown): string {
  const record = tool as { name?: unknown; function?: { name?: unknown } } | null;
  return String(record?.name ?? record?.function?.name ?? '');
}

/** The server an outside tool belongs to (`mcp_<server>_<tool>`), or undefined for KAI's own tools. */
export function serverOfTool(name: string): string | undefined {
  return /^mcp[-_]([^_]+)_/.exec(name)?.[1];
}

/** The words in the prompt that made this server relevant, or undefined when none did. */
export function whyRelevant(server: string, prompt: string): string | undefined {
  const text = prompt.toLowerCase();
  const name = server.toLowerCase();
  if (text.includes(name)) return name;
  if (text.includes(name.replace(/[-_]/g, ' '))) return name.replace(/[-_]/g, ' ');
  const matched = TOPICS[server]?.exec(prompt)?.[0];
  if (matched) return matched;
  // UI work gets the browser even without an explicit browser word: the model should be able to look at its change.
  if (server === 'playwright-browser') return uiWorkMatch(prompt);
  return undefined;
}

export function serverIsRelevant(server: string, prompt: string): boolean {
  return whyRelevant(server, prompt) !== undefined;
}

/** The tool's name without its `mcp_<server>_` front. */
function tailOf(name: string, server: string): string {
  return name.replace(new RegExp(`^mcp[-_]${server.replace(/[-_]/g, '[-_]')}_`), '');
}

/** The outside tools this job can use, in their original order. */
export function selectJobTools<T>(tools: readonly T[], prompt: string, kept: ReadonlySet<string> = new Set()): T[] {
  const perServer = new Map<string, T[]>();
  for (const tool of tools) {
    const server = serverOfTool(toolNameOf(tool));
    if (server) perServer.set(server, [...(perServer.get(server) ?? []), tool]);
  }
  const core = new Map<string, Set<string>>();
  for (const [server, list] of perServer) {
    if (list.length <= LARGE_SERVER_TOOLS) continue;
    const wanted = CORE[server];
    const names = list.map((tool) => toolNameOf(tool));
    const found = wanted?.map((stem) => names.find((name) => tailOf(name, server) === stem)).filter((name): name is string => Boolean(name)) ?? [];
    // A server whose tools were renamed still gets a core set: its first tools, rather than none.
    core.set(server, new Set(found.length >= 5 ? found : names.slice(0, FALLBACK_CORE)));
  }
  const relevant = new Map<string, boolean>();
  return tools.filter((tool) => {
    const name = toolNameOf(tool);
    if (ALWAYS.test(name)) return true;
    const server = serverOfTool(name);
    if (!server) return true;
    // A server an earlier job in this project needed stays in, so the next job opens with the same list and the saved prompt is reused.
    if (!relevant.has(server)) relevant.set(server, kept.has(server) || serverIsRelevant(server, prompt));
    if (!relevant.get(server)) return false;
    return core.get(server)?.has(name) ?? true;
  });
}

/** One line saying which servers are in this job's list, and for the others-in-list, the words that matched. */
export function describeChoice(all: readonly unknown[], picked: readonly unknown[], prompt: string): string {
  const total = new Map<string, number>();
  const offered = new Map<string, number>();
  for (const tool of all) { const server = serverOfTool(toolNameOf(tool)); if (server) total.set(server, (total.get(server) ?? 0) + 1); }
  for (const tool of picked) { const server = serverOfTool(toolNameOf(tool)); if (server) offered.set(server, (offered.get(server) ?? 0) + 1); }
  const parts = [...total].map(([server, count]) => {
    const have = offered.get(server) ?? 0;
    if (!have) return `${server}: left out (${count} tools; nothing in the task is about it)`;
    if (ALWAYS.test(`mcp_${server}_`)) return `${server}: always in (${have})`;
    return `${server}: ${have} of ${count} in, because the task says "${whyRelevant(server, prompt) ?? 'it'}"`;
  });
  return `Tools for this job: ${picked.length} outside tools plus find_tools and call_tool. ${parts.join('; ')}.`;
}

const findToolsDefinition = {
  type: 'function',
  name: FIND_TOOLS_NAME,
  description: 'Look up tools that are not in your list. Give a few words about what you need; the answer names the matching tools with their descriptions and parameters. Then run one with call_tool.',
  parameters: { type: 'object', properties: { query: { type: 'string', description: 'What you want to do, e.g. "export a frame as png".' } }, required: ['query'] },
};
const callToolDefinition = {
  type: 'function',
  name: CALL_TOOL_NAME,
  description: 'Run any enabled tool by its exact name, including tools found with find_tools that are not in your list. Give the tool\'s own arguments as an object.',
  parameters: { type: 'object', properties: { name: { type: 'string', description: 'Exact tool name, as find_tools showed it.' }, arguments: { type: 'object', description: 'The arguments of that tool.' } }, required: ['name', 'arguments'] },
};

function schemaOf(tool: unknown): unknown {
  const record = tool as { parameters?: unknown; inputSchema?: unknown; function?: { parameters?: unknown } } | null;
  return record?.parameters ?? record?.function?.parameters ?? record?.inputSchema ?? {};
}
function descriptionOf(tool: unknown): string {
  const record = tool as { description?: unknown; function?: { description?: unknown } } | null;
  return String(record?.description ?? record?.function?.description ?? '');
}

/** The answer to find_tools: the best matches by name and description, with what is needed to call them. */
export function findToolsText(tools: readonly unknown[], query: string, limit = 8): string {
  const words = query.toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length > 1);
  const scored = tools
    .filter((tool) => ![FIND_TOOLS_NAME, CALL_TOOL_NAME].includes(toolNameOf(tool)))
    .map((tool) => {
      const name = toolNameOf(tool).toLowerCase();
      const description = descriptionOf(tool).toLowerCase();
      return { tool, score: words.reduce((sum, word) => sum + (name.includes(word) ? 3 : 0) + (description.includes(word) ? 1 : 0), 0) };
    })
    .filter((entry) => entry.score > 0)
    .sort((left, right) => right.score - left.score)
    .slice(0, limit);
  if (!scored.length) return `No tool matches "${query}". Try other words, or a tool's name.`;
  const lines = scored.map(({ tool }) => `${toolNameOf(tool)}\n  ${descriptionOf(tool).replace(/\s+/g, ' ').slice(0, 300)}\n  parameters: ${JSON.stringify(schemaOf(tool)).slice(0, 1_500)}`);
  return `Run one with call_tool({ "name": <exact name>, "arguments": { ... } }).\n\n${lines.join('\n\n')}`;
}

/** The same outside tools, offered as this job's short list plus find_tools and call_tool. Calls still reach every tool. */
export function withJobTools(port: ExternalToolPort, prompt: string, kept?: Set<string>): ExternalToolPort & { chosen(): string | undefined } {
  let note: string | undefined;
  return {
    chosen: () => note,
    definitions: async () => {
      const all = await port.definitions();
      const picked = selectJobTools(all, prompt, kept);
      // Remembered for the next job in this project: the list only grows, and a growth is the one change it makes.
      if (kept) for (const tool of picked) { const server = serverOfTool(toolNameOf(tool)); if (server && !ALWAYS.test(toolNameOf(tool))) kept.add(server); }
      note = describeChoice(all, picked, prompt);
      return [...picked, findToolsDefinition, callToolDefinition];
    },
    policy: (name, autonomy) => name === FIND_TOOLS_NAME ? { decision: 'allow' } : port.policy(name, autonomy),
    execute: async (name, input, signal) => {
      if (name === FIND_TOOLS_NAME) {
        const query = typeof (input as { query?: unknown } | null)?.query === 'string' ? (input as { query: string }).query : '';
        return { ok: true, output: findToolsText(await port.definitions(), query) };
      }
      return port.execute(name, input, signal);
    },
  };
}

/** What call_tool asks for: the tool and its arguments, or why it cannot be run. */
export function unwrapCallTool(input: unknown): { name: string; arguments: unknown } | { error: string } {
  const record = input && typeof input === 'object' ? input as { name?: unknown; arguments?: unknown } : {};
  const name = typeof record.name === 'string' ? record.name.trim() : '';
  if (!name) return { error: 'call_tool needs "name": the exact name of the tool, as find_tools showed it.' };
  if (name === CALL_TOOL_NAME) return { error: 'call_tool cannot run itself. Give the name of the tool you want.' };
  let args = record.arguments ?? {};
  if (typeof args === 'string') { try { args = JSON.parse(args); } catch { return { error: 'call_tool "arguments" must be an object.' }; } }
  return { name, arguments: args };
}
