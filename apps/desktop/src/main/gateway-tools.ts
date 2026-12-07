/**
 * The tools the person's own gateway runs for KAI with its API key: web search, reading a web page, and searching the
 * project's indexed files. A job on the gateway is offered these three in a fixed place, with fixed words, whatever the
 * settings or the project: a change to the tool list makes the gateway read the whole prompt again, so a tool that is
 * switched off answers in words instead of leaving the list.
 */

/** Always these three, in this order, with these words. Do not edit a description without meaning to cost one slow request. */
export const GATEWAY_TOOL_DEFINITIONS = [
  {
    type: 'function',
    name: 'web_search',
    description: 'Search the web for current information. Returns result titles, addresses and short snippets as text. Use fetch_url to read a page before relying on it.',
    parameters: {
      type: 'object',
      properties: { query: { type: 'string', description: 'What to search for.' } },
      required: ['query'],
    },
  },
  {
    type: 'function',
    name: 'fetch_url',
    description: 'Read one http or https page and return its text. Use it on an address from web_search or one the user gave.',
    parameters: {
      type: 'object',
      properties: { url: { type: 'string', description: 'The page address, starting with http:// or https://.' } },
      required: ['url'],
    },
  },
  {
    type: 'function',
    name: 'project_search',
    description: 'Search this project by meaning, not only by exact words. Returns the best matching pieces of files with their path and line numbers. Use search_files for an exact word or name.',
    parameters: {
      type: 'object',
      properties: { query: { type: 'string', description: 'What you are looking for, in a sentence or a few words.' } },
      required: ['query'],
    },
  },
] as const;

export const GATEWAY_TOOLS: ReadonlySet<string> = new Set(GATEWAY_TOOL_DEFINITIONS.map((definition) => definition.name));

const TIMEOUT_MS = 60_000;
const SEARCH_RESULTS = 8;

/** The gateway's address for its client routes: the model address without `/chat/completions` or `/v1`, then `/v1`. */
export function gatewayRoot(baseUrl: string): string {
  return `${baseUrl.replace(/\/+$/, '').replace(/\/chat\/completions$/i, '').replace(/\/v1$/i, '')}/v1`;
}

export interface GatewayClientOptions {
  baseUrl: string;
  apiKey: string;
  /** The project's name on the gateway; the model never sees or sends it. */
  project: string;
  /** What Settings allows. Off means the tool answers that it is off, and stays in the list. */
  webSearchOn: boolean;
  webFetchOn: boolean;
  fetchImpl?: typeof fetch;
}

export class GatewayClient {
  constructor(private readonly options: GatewayClientOptions) {}

  /** Every method returns text for the model, including when the gateway refuses: a failed web call must not fail the step. */
  async webSearch(query: string, signal?: AbortSignal): Promise<string> {
    if (!this.options.webSearchOn) return 'Web search is switched off in Settings.';
    return this.text(await this.post('/tools/web_search', { query }, signal));
  }

  async fetchUrl(url: string, signal?: AbortSignal): Promise<string> {
    if (!this.options.webFetchOn) return 'Web fetch is switched off in Settings.';
    return this.text(await this.post('/tools/fetch_url', { url }, signal));
  }

  async projectSearch(query: string, signal?: AbortSignal): Promise<string> {
    const answer = await this.post(`/projects/${encodeURIComponent(this.options.project)}/search`, { query, k: SEARCH_RESULTS }, signal);
    if (!answer.ok) return answer.text;
    const results = (answer.json as { results?: unknown } | null)?.results;
    if (!Array.isArray(results) || results.length === 0) return 'No matches. The project may not be indexed yet (it is uploaded in the background when it opens); use search_files for an exact word.';
    return results.map((entry) => {
      const hit = entry as { path?: unknown; start_line?: unknown; end_line?: unknown; score?: unknown; text?: unknown };
      const score = typeof hit.score === 'number' ? ` (score ${hit.score.toFixed(2)})` : '';
      return `${String(hit.path)}:${String(hit.start_line)}-${String(hit.end_line)}${score}\n${String(hit.text ?? '')}`;
    }).join('\n\n---\n\n');
  }

  private text(answer: { ok: boolean; text: string; json: unknown }): string {
    if (!answer.ok) return answer.text;
    const result = (answer.json as { result?: unknown } | null)?.result;
    return typeof result === 'string' ? result : answer.text;
  }

  private async post(route: string, body: unknown, signal?: AbortSignal): Promise<{ ok: boolean; text: string; json: unknown }> {
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(), TIMEOUT_MS);
    const onAbort = (): void => timeout.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      const response = await (this.options.fetchImpl ?? fetch)(`${gatewayRoot(this.options.baseUrl)}${route}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.options.apiKey}`, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(body),
        signal: timeout.signal,
      });
      const raw = await response.text();
      let json: unknown = null;
      try { json = JSON.parse(raw); } catch { /* the gateway answered in plain text */ }
      if (response.ok) return { ok: true, text: raw, json };
      if (response.status === 429) return { ok: false, text: 'The gateway allows 30 of these calls a minute and that was reached. Wait a little, or use what you already have.', json };
      return { ok: false, text: refusalText(response.status, json, raw), json };
    } catch (error) {
      if (signal?.aborted) throw error;
      return { ok: false, text: timeout.signal.aborted ? 'The gateway did not answer in time.' : `The gateway could not be reached: ${error instanceof Error ? error.message : String(error)}`, json: null };
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  }
}

function refusalText(status: number, json: unknown, raw: string): string {
  const record = json && typeof json === 'object' ? json as Record<string, unknown> : {};
  const nested = record.error && typeof record.error === 'object' ? (record.error as Record<string, unknown>).message : record.error;
  const said = [nested, record.detail, record.message].find((value): value is string => typeof value === 'string' && value.trim().length > 0) ?? raw.trim().slice(0, 300);
  return said || `The gateway refused this (HTTP ${status}).`;
}

/**
 * How a model on the person's own gateway is told to use its tools. Only a gateway run gets this: a cloud model has no
 * project_search or fetch_url, and being told about them would only confuse it. It is one fixed text, so it never costs the
 * gateway a re-read.
 */
export const GATEWAY_WORKING_GUIDE = [
  '## Finding code',
  '- To find where something lives or how something works, call project_search first with a short description (for example "where API keys are checked", "function that builds the chat payload"). It searches the whole project by meaning and returns file paths with line ranges.',
  '- Then open only those line ranges with read_file. Do not read whole files or list folders to look for code.',
  '- Use search_files, find_definition and find_usages when you already know an exact name, always with a query.',
  '',
  '## Editing',
  '- Change existing files with replace_in_file or multi_edit. Only send the lines that change.',
  '- Use write_file only for new files or when more than half of a file really changes. Never rewrite a whole file to change a few lines.',
  '',
  '## Web',
  '- Use web_search for anything recent, version-specific or that you are unsure about (library releases, error messages, API changes), then fetch_url to read the best result. Do not guess version details.',
  '',
  '## Pictures',
  '- When describing a picture or screenshot, keep it under 150 words and only mention what matters for the task.',
].join('\n');
