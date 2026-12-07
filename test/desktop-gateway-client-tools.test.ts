import * as http from 'node:http';
import { mkdir, mkdtemp, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createDefaultSettings, type AgentRunRequest } from '../packages/contracts/src';
import { DesktopDirectProviderRuntime } from '../apps/desktop/src/main/direct-provider-runtime';
import { syncProjectOnce } from '../apps/desktop/src/main/gateway-index';
import { gatewayRoot } from '../apps/desktop/src/main/gateway-tools';
import { gatewayProjectName } from '../apps/desktop/src/main/gateway-request';

const servers: http.Server[] = [];
const folders: string[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
  await Promise.all(folders.splice(0).map((folder) => rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })));
});

type Body = { messages: Array<{ role: string; content: unknown }>; tools?: Array<{ function: { name: string } }> };
interface Hit { url: string; auth: string | undefined; body: Record<string, unknown> }

/** A gateway that answers chat steps with the given tool calls, and the client routes with the given replies. */
async function gateway(calls: Array<{ name: string; args: Record<string, unknown> }>, routes: Record<string, { status: number; body: unknown }>): Promise<{ baseUrl: string; bodies: Body[]; hits: Hit[] }> {
  const bodies: Body[] = [];
  const hits: Hit[] = [];
  const server = http.createServer((request, response) => {
    let raw = '';
    request.setEncoding('utf8');
    request.on('data', (chunk) => { raw += chunk; });
    request.on('end', () => {
      const url = request.url ?? '';
      if (!url.endsWith('/chat/completions')) {
        if (url.startsWith('/v1/tools/') || url.startsWith('/v1/projects/')) {
          hits.push({ url, auth: request.headers.authorization, body: raw ? JSON.parse(raw) as Record<string, unknown> : {} });
          const route = Object.entries(routes).find(([prefix]) => url.startsWith(prefix))?.[1] ?? { status: 404, body: { error: 'no route' } };
          response.writeHead(route.status, { 'Content-Type': 'application/json' });
          response.end(JSON.stringify(route.body));
          return;
        }
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ data: [{ id: 'coding' }] }));
        return;
      }
      bodies.push(JSON.parse(raw) as Body);
      const call = calls[bodies.length - 1];
      const delta = call
        ? { tool_calls: [{ index: 0, id: `c${bodies.length}`, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.args) } }] }
        : { content: 'Done.' };
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.end(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: call ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 5_000, completion_tokens: 10 } })}\n\ndata: [DONE]\n\n`);
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('no port');
  return { baseUrl: `http://127.0.0.1:${address.port}/v1`, bodies, hits };
}

function runtimeFor(baseUrl: string, webOn: boolean): DesktopDirectProviderRuntime {
  const defaults = createDefaultSettings();
  const settings = { ...defaults, gatewayOwnHardware: true, webSearch: { ...defaults.webSearch, enabled: webOn, fetchEnabled: webOn }, directApi: { ...defaults.directApi, enabled: true, provider: 'openai-compatible' as const, model: 'coding', baseUrl } };
  const runtime = new DesktopDirectProviderRuntime(
    { load: async () => structuredClone(settings) },
    { isAvailable: () => true, has: async () => true, get: async () => 'secret-key' },
  );
  runtime.setHistoryAccess({ turns: async () => [] });
  runtime.setBrainAccess({ recall: async () => ({ ok: true, entries: [] }), remember: async () => ({ ok: true }) } as unknown as Parameters<DesktopDirectProviderRuntime['setBrainAccess']>[0]);
  return runtime;
}

const request = (prompt: string): AgentRunRequest => ({ conversationId: 'conv-client-tools', prompt, agent: 'codex', execution: 'api', route: 'direct', autonomy: 'full' });
const names = (body: Body): string[] => (body.tools ?? []).map((tool) => tool.function.name);
const toolText = (body: Body, id: string): string => String(body.messages.find((message) => (message as { tool_call_id?: string }).tool_call_id === id)?.content ?? '');

describe('the gateway tools in a job', () => {
  it('offers web_search, fetch_url and project_search in one place with one wording, whatever Settings say', async () => {
    const lists: string[] = [];
    for (const webOn of [true, false]) {
      const model = await gateway([], {});
      const folder = await mkdtemp(path.join(tmpdir(), 'kai-gw-tools-'));
      folders.push(folder);
      await runtimeFor(model.baseUrl, webOn).run(request('Look around.'), folder);
      const first = model.bodies[0]!;
      expect(names(first)).toEqual(expect.arrayContaining(['web_search', 'fetch_url', 'project_search']));
      expect(names(first)).not.toContain('web_fetch');
      const order = names(first).filter((name) => ['web_search', 'fetch_url', 'project_search'].includes(name));
      expect(order).toEqual(['web_search', 'fetch_url', 'project_search']);
      lists.push(JSON.stringify(first.tools));
    }
    expect(lists[0]).toBe(lists[1]);
  });

  it('runs a search through the gateway with the key, and hands a refusal to the model as the result text', async () => {
    const model = await gateway(
      [{ name: 'web_search', args: { query: 'next 15 caching' } }, { name: 'fetch_url', args: { url: 'https://example.com' } }, { name: 'project_search', args: { query: 'where the sidebar is built' } }],
      {
        '/v1/tools/web_search': { status: 403, body: { error: 'Web access is disabled' } },
        '/v1/tools/fetch_url': { status: 200, body: { result: 'Example Domain page text' } },
        '/v1/projects/': { status: 200, body: { results: [{ path: 'app/sidebar.tsx', start_line: 3, end_line: 20, score: 0.91, text: 'export function Sidebar() {}' }] } },
      },
    );
    const folder = await mkdtemp(path.join(tmpdir(), 'kai-gw-tools-run-'));
    folders.push(folder);
    await runtimeFor(model.baseUrl, true).run(request('Find the sidebar.'), folder);
    const last = model.bodies[model.bodies.length - 1]!;
    expect(toolText(last, 'c1')).toContain('Web access is disabled');
    expect(toolText(last, 'c2')).toContain('Example Domain page text');
    expect(toolText(last, 'c3')).toContain('app/sidebar.tsx:3-20');
    expect(model.hits.map((hit) => hit.url.split('/').slice(0, 4).join('/'))).toEqual(expect.arrayContaining(['/v1/tools/web_search', '/v1/tools/fetch_url', '/v1/projects/' + await gatewayProjectName(folder)]));
    expect(model.hits.find((hit) => hit.url.includes('/search'))?.url).toBe(`/v1/projects/${await gatewayProjectName(folder)}/search`);
    expect(model.hits.find((hit) => hit.url.includes('/search'))?.body).toEqual({ query: 'where the sidebar is built', k: 8 });
    expect(model.hits.every((hit) => hit.auth === 'Bearer secret-key')).toBe(true);
    expect(model.bodies.length).toBe(4);
  });

  it('answers in words, and keeps the tool in the list, when Settings switch the web off', async () => {
    const model = await gateway([{ name: 'web_search', args: { query: 'anything' } }], {});
    const folder = await mkdtemp(path.join(tmpdir(), 'kai-gw-tools-off-'));
    folders.push(folder);
    await runtimeFor(model.baseUrl, false).run(request('Search.'), folder);
    expect(toolText(model.bodies[1]!, 'c1')).toContain('switched off in Settings');
    expect(model.hits.filter((hit) => hit.url.startsWith('/v1/tools/'))).toHaveLength(0);
  });
});

describe('uploading the workspace to the gateway', () => {
  async function workspace(): Promise<string> {
    const folder = await mkdtemp(path.join(tmpdir(), 'kai-gw-index-'));
    folders.push(folder);
    await mkdir(path.join(folder, 'src'), { recursive: true });
    await mkdir(path.join(folder, 'node_modules', 'dep'), { recursive: true });
    await mkdir(path.join(folder, 'dist'), { recursive: true });
    await writeFile(path.join(folder, 'src', 'a.ts'), 'export const a = 1;\n');
    await writeFile(path.join(folder, 'src', 'b.ts'), 'export const b = 2;\n');
    await writeFile(path.join(folder, 'README.md'), '# hi\n');
    await writeFile(path.join(folder, 'node_modules', 'dep', 'index.js'), 'x');
    await writeFile(path.join(folder, 'dist', 'out.js'), 'x');
    await writeFile(path.join(folder, '.env'), 'SECRET=1');
    await writeFile(path.join(folder, 'logo.png'), Buffer.from([137, 80, 78, 71, 0, 1, 2]));
    await writeFile(path.join(folder, 'blob.dat'), Buffer.from([1, 2, 0, 3]));
    await writeFile(path.join(folder, 'big.txt'), 'x'.repeat(1_100_000));
    return folder;
  }
  function recorder(status = 200): { fetchImpl: typeof fetch; sent: Array<{ url: string; files: string[]; delete: string[] }> } {
    const sent: Array<{ url: string; files: string[]; delete: string[] }> = [];
    const fetchImpl = (async (url: string, init: { body: string }) => {
      const body = JSON.parse(init.body) as { files: Array<{ path: string }>; delete: string[] };
      sent.push({ url, files: body.files.map((file) => file.path), delete: body.delete });
      return new Response('{}', { status });
    }) as unknown as typeof fetch;
    return { fetchImpl, sent };
  }

  it('sends source files only, then only what changed, and names deleted files', async () => {
    const folder = await workspace();
    const { fetchImpl, sent } = recorder();
    const options = { root: folder, project: 'demo', baseUrl: 'http://gw.local:9000/v1', apiKey: 'k', fetchImpl, spacingMs: 0 };
    const first = await syncProjectOnce(options);
    expect(first.uploaded).toBe(3);
    expect(sent[0]!.files.sort()).toEqual(['README.md', 'src/a.ts', 'src/b.ts']);
    expect(sent[0]!.url).toBe(`http://gw.local:9000/v1/projects/demo/files`);
    expect((await syncProjectOnce(options)).calls).toBe(0);
    await writeFile(path.join(folder, 'src', 'a.ts'), 'export const a = 99;\n');
    await unlink(path.join(folder, 'src', 'b.ts'));
    const third = await syncProjectOnce(options);
    expect(sent.slice(1).map((call) => [call.files, call.delete])).toEqual([[['src/a.ts'], []], [[], ['src/b.ts']]]);
    expect(third).toMatchObject({ uploaded: 1, deleted: 1 });
  });

  it('batches at 200 files a call, and stops without losing its place when the gateway says to slow down', async () => {
    const folder = await workspace();
    for (let index = 0; index < 450; index += 1) await writeFile(path.join(folder, 'src', `f${index}.ts`), `export const v${index} = ${index};\n`);
    const full = recorder();
    const all = await syncProjectOnce({ root: folder, project: 'demo-a', baseUrl: 'http://gw.local:9001/v1', apiKey: 'k', fetchImpl: full.fetchImpl, spacingMs: 0 });
    expect(all.calls).toBe(3);
    expect(full.sent.every((call) => call.files.length <= 200)).toBe(true);
    const slow = recorder(429);
    const stopped = await syncProjectOnce({ root: folder, project: 'demo-b', baseUrl: 'http://gw.local:9002/v1', apiKey: 'k', fetchImpl: slow.fetchImpl, spacingMs: 0 });
    expect(stopped.stoppedBy).toContain('call limit');
    expect(stopped.calls).toBe(1);
  });

  it('finds the gateway root from a model address, and names the project as every chat request does', async () => {
    expect(gatewayRoot('http://h:1/v1/chat/completions')).toBe('http://h:1/v1');
    expect(gatewayRoot('http://h:1')).toBe('http://h:1/v1');
    expect(await gatewayProjectName('/nowhere/My App', { '/nowhere/My App': 'mine' })).toBe('mine');
  });
});
