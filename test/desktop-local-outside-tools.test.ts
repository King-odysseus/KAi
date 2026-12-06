import * as http from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createDefaultSettings, type AgentRunRequest } from '../packages/contracts/src';
import { DesktopDirectProviderRuntime } from '../apps/desktop/src/main/direct-provider-runtime';
import type { ExternalToolPort } from '../apps/desktop/src/main/project-tools';

const servers: http.Server[] = [];
const folders: string[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
  await Promise.all(folders.splice(0).map((folder) => rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })));
});

const NAVIGATE = 'mcp_playwright-browser_browser_navigate';
const SHAPE = 'mcp_blender_make_shape';

const ran: string[] = [];
/** Enough outside tools that a cloud model would also have them behind the search (12 or more). */
const FILLER = Array.from({ length: 12 }, (_, index) => `mcp_filler_tool_${index}`);
let crowded = true;
const outside: ExternalToolPort = {
  definitions: async () => [NAVIGATE, SHAPE, ...(crowded ? FILLER : [])].map((name) => ({
    type: 'function',
    name,
    description: `MCP server ${name === NAVIGATE ? 'Playwright Browser' : 'Blender'}: does ${name}`,
    parameters: { type: 'object', properties: {} },
  })),
  policy: () => ({ decision: 'allow' }),
  execute: async (name) => {
    ran.push(name);
    return { ok: true, output: `${name} ran` };
  },
};

interface Call { name: string; arguments: Record<string, unknown> }

/** A model on the person's own machine that answers each round with the next scripted tool call, then with words. */
async function localModel(script: readonly Call[]): Promise<{ baseUrl: string; offered: string[][] }> {
  const offered: string[][] = [];
  const server = http.createServer((request, response) => {
    let raw = '';
    request.setEncoding('utf8');
    request.on('data', (chunk) => { raw += chunk; });
    request.on('end', () => {
      if (!request.url?.endsWith('/chat/completions')) {
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ data: [{ id: 'local-model' }] }));
        return;
      }
      const body = JSON.parse(raw) as { tools?: Array<{ function: { name: string } }> };
      offered.push((body.tools ?? []).map((tool) => tool.function.name));
      const call = script[offered.length - 1];
      const delta = call
        ? { tool_calls: [{ index: 0, id: `call-${offered.length}`, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.arguments) } }] }
        : { content: 'Done.' };
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.end(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: call ? 'tool_calls' : 'stop' }] })}\n\ndata: [DONE]\n\n`);
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Test server did not bind to a TCP port.');
  return { baseUrl: `http://127.0.0.1:${address.port}/v1`, offered };
}

async function runtimeFor(baseUrl: string): Promise<DesktopDirectProviderRuntime> {
  const settings = createDefaultSettings();
  settings.directApi.enabled = true;
  settings.directApi.provider = 'lmstudio';
  settings.directApi.model = 'local-model';
  settings.directApi.baseUrl = baseUrl;
  const runtime = new DesktopDirectProviderRuntime(
    { load: async () => structuredClone(settings) },
    { isAvailable: () => true, has: async () => false, get: async () => undefined },
    outside,
  );
  // The app gives every run these two, and wrapping the tool list for them is where loaded tools were lost.
  runtime.setHistoryAccess({ turns: async () => [] });
  runtime.setBrainAccess({
    recall: async () => ({ ok: true, entries: [] }),
    remember: async () => ({ ok: true }),
  } as unknown as Parameters<DesktopDirectProviderRuntime['setBrainAccess']>[0]);
  return runtime;
}

async function folder(): Promise<string> {
  const created = await mkdtemp(path.join(tmpdir(), 'kai-local-tools-'));
  folders.push(created);
  return created;
}

const request = (prompt: string): AgentRunRequest => ({
  conversationId: 'conv-local-tools',
  prompt,
  agent: 'codex',
  execution: 'api',
  route: 'direct',
  autonomy: 'full',
});

describe('outside tools for a model on your own machine', () => {
  it('offers a small set of outside tools in full, as a cloud model gets it', async () => {
    crowded = false;
    try {
      const model = await localModel([]);
      await (await runtimeFor(model.baseUrl)).run(request('Tidy the notes'), await folder());
      expect(model.offered[0]).toContain(SHAPE);
      expect(model.offered[0]).not.toContain('tool_search');
    } finally { crowded = true; }
  });

  it('offers a tool on the next step once the model has loaded it, beside the history and brain tools', async () => {
    ran.length = 0;
    const model = await localModel([
      { name: 'tool_search', arguments: { query: `select:${SHAPE}` } },
      { name: SHAPE, arguments: {} },
    ]);
    const result = await (await runtimeFor(model.baseUrl)).run(request('Tidy the notes'), await folder());

    expect(result.status).toBe('completed');
    expect(model.offered[0]).toContain('tool_search');
    expect(model.offered[0]).toContain('read_history');
    expect(model.offered[0]).not.toContain(SHAPE);
    expect(model.offered[1]).toContain(SHAPE);
    expect(ran).toEqual([SHAPE]);
  });

  it('offers the browser from the first step when the task is about a page', async () => {
    const model = await localModel([]);
    await (await runtimeFor(model.baseUrl)).run(request('Open the page in the browser and check the button'), await folder());

    expect(model.offered[0]).toContain(NAVIGATE);
    expect(model.offered[0]).not.toContain(SHAPE);
  });
});
