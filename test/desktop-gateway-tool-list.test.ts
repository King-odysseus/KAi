import * as http from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createDefaultSettings, type AgentRunRequest } from '../packages/contracts/src';
import { DesktopDirectProviderRuntime } from '../apps/desktop/src/main/direct-provider-runtime';
import type { ExternalToolPort } from '../apps/desktop/src/main/project-tools';
import { describeChoice, selectJobTools } from '../apps/desktop/src/main/job-tool-selection';

const servers: http.Server[] = [];
const folders: string[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
  await Promise.all(folders.splice(0).map((folder) => rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })));
});

/** The servers this person has turned on, with the tool counts their log shows. */
const SERVERS: Record<string, number> = { 'playwright-browser': 25, 'open-pencil': 160, 'kai-terminal': 7, vectorcraft: 35, effectcraft: 27, blender: 12, 'kai-window': 7 };
const OPEN_PENCIL = ['get_selection', 'get_node', 'find_nodes', 'get_jsx', 'render', 'update_node', 'set_layout', 'set_fill', 'set_stroke', 'set_text', 'delete_node', 'batch_update', 'get_page_tree', 'list_pages', 'query_nodes', 'switch_page', 'create_page', 'create_shape', 'rename_node', 'clone_node', 'group_nodes', 'export_image', 'get_style_guide', 'export_svg', 'export_pdf'];
const names = Object.entries(SERVERS).flatMap(([server, count]) => Array.from({ length: count }, (_, index) => `mcp_${server}_${server === 'open-pencil' && OPEN_PENCIL[index] ? OPEN_PENCIL[index] : `tool_${index}`}`));
const ran: string[] = [];
/** When set, the real tool list of a server (from its own tools/list), so a measurement uses real descriptions and schemas. */
function realDefinitions(): Array<Record<string, unknown>> | undefined {
  const file = process.env.KAI_REAL_TOOLS;
  if (!file) return undefined;
  const real = JSON.parse(readFileSync(file, 'utf8')) as Array<{ name: string; description?: string; inputSchema?: unknown }>;
  return real.map((tool) => ({ type: 'function', name: `mcp_open-pencil_${tool.name}`, description: tool.description ?? '', parameters: tool.inputSchema ?? { type: 'object', properties: {} } }));
}
const outside: ExternalToolPort = {
  definitions: async () => {
    const real = realDefinitions();
    const others = names.filter((name) => !(real && name.startsWith('mcp_open-pencil_')));
    return [...others.map((name) => ({ type: 'function', name, description: `MCP tool ${name}`, parameters: { type: 'object', properties: {} } })), ...(real ?? [])];
  },
  policy: () => ({ decision: 'allow' }),
  execute: async (name) => { ran.push(name); return { ok: true, output: `ran ${name}` }; },
};

interface Step { name: string; args: Record<string, unknown> }
/** What a vision-route request is answered with: a description, or (when undefined) a refusal, so a picture is added the ordinary way. */
const looks: string[] = [];
async function gateway(script: number | Step[], vision?: string): Promise<{ baseUrl: string; bodies: Array<{ messages: unknown[]; tools?: Array<{ function: { name: string } }> }> }> {
  const bodies: Array<{ messages: unknown[]; tools?: Array<{ function: { name: string } }> }> = [];
  looks.length = 0;
  const server = http.createServer((request, response) => {
    let raw = '';
    request.setEncoding('utf8');
    request.on('data', (chunk) => { raw += chunk; });
    request.on('end', () => {
      if (!request.url?.endsWith('/chat/completions')) { response.writeHead(200, { 'Content-Type': 'application/json' }); response.end(JSON.stringify({ data: [{ id: 'coding' }] })); return; }
      const parsed = JSON.parse(raw) as { model?: string; messages: unknown[]; tools?: Array<{ function: { name: string } }> };
      // The vision route is another model: it is not a step of the job, and its request is not the job's prompt.
      if (parsed.model === 'gateway/vision') {
        looks.push(raw);
        if (vision === undefined) { response.writeHead(400, { 'Content-Type': 'application/json' }); response.end(JSON.stringify({ error: 'no vision here' })); return; }
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ choices: [{ message: { content: vision } }] }));
        return;
      }
      bodies.push(parsed);
      const steps = typeof script === 'number' ? Array.from({ length: script }, () => ({ name: 'list_files', args: { path: '.' } })) : script;
      const step = steps[bodies.length - 1];
      const more = Boolean(step);
      const delta = step
        ? { tool_calls: [{ index: 0, id: `c${bodies.length}`, type: 'function', function: { name: step.name, arguments: JSON.stringify(step.args) } }] }
        : { content: 'Done.' };
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.end(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: more ? 'tool_calls' : 'stop' }] })}\n\ndata: [DONE]\n\n`);
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('no port');
  return { baseUrl: `http://127.0.0.1:${address.port}/v1`, bodies };
}

function runtimeFor(baseUrl: string): DesktopDirectProviderRuntime {
  const defaults = createDefaultSettings();
  const settings = { ...defaults, gatewayOwnHardware: true, directApi: { ...defaults.directApi, enabled: true, provider: 'openai-compatible' as const, model: 'coding', baseUrl } };
  const runtime = new DesktopDirectProviderRuntime(
    { load: async () => structuredClone(settings) },
    { isAvailable: () => true, has: async () => true, get: async () => 'key' },
    outside,
  );
  runtime.setHistoryAccess({ turns: async () => [] });
  runtime.setBrainAccess({ recall: async () => ({ ok: true, entries: [] }), remember: async () => ({ ok: true }) } as unknown as Parameters<DesktopDirectProviderRuntime['setBrainAccess']>[0]);
  return runtime;
}

const request = (prompt: string): AgentRunRequest => ({ conversationId: 'conv-gw', prompt, agent: 'codex', execution: 'api', route: 'direct', autonomy: 'full' });

describe('the tool list a gateway job is sent', () => {
  it('is the project tools and the terminal for a coding job, the same on every step, without the design servers', async () => {
    const model = await gateway(3);
    const folder = await mkdtemp(path.join(tmpdir(), 'kai-gw-tools-'));
    folders.push(folder);
    await runtimeFor(model.baseUrl).run(request('Fix the failing login test in the API and run the checks'), folder);
    expect(model.bodies.length).toBeGreaterThanOrEqual(4);
    const lists = model.bodies.map((body) => JSON.stringify(body.tools));
    expect(new Set(lists).size).toBe(1);
    const offered = model.bodies[0]!.tools!.map((tool) => tool.function.name);
    expect(offered.length).toBeGreaterThanOrEqual(25);
    expect(offered.length).toBeLessThanOrEqual(70);
    expect(offered.slice(-2)).toEqual(['find_tools', 'call_tool']);
    expect(offered.some((name) => name.startsWith('mcp_kai-terminal_'))).toBe(true);
    expect(offered.some((name) => /open-pencil|blender|vectorcraft|effectcraft|playwright|kai-window/.test(name))).toBe(false);
    console.log(`TOOLS ${offered.length} ~${Math.round(lists[0]!.length / 4)} tokens\n${offered.join('\n')}`);
  });

  it('offers a design job a core set of the design server, not all 160, and reaches the rest through find_tools and call_tool', async () => {
    ran.length = 0;
    const model = await gateway([
      { name: 'find_tools', args: { query: 'export a frame as svg' } },
      { name: 'call_tool', args: { name: 'mcp_open-pencil_export_svg', arguments: { id: '1:2' } } },
    ]);
    const folder = await mkdtemp(path.join(tmpdir(), 'kai-gw-design-'));
    folders.push(folder);
    await runtimeFor(model.baseUrl).run(request('Mock up the settings screen in open-pencil'), folder);
    const lists = model.bodies.map((body) => JSON.stringify(body.tools));
    expect(new Set(lists).size).toBe(1);
    const offered = model.bodies[0]!.tools!.map((tool) => tool.function.name);
    const pencil = offered.filter((name) => name.startsWith('mcp_open-pencil_'));
    expect(pencil.length).toBeGreaterThanOrEqual(15);
    expect(pencil.length).toBeLessThanOrEqual(25);
    expect(offered).not.toContain('mcp_open-pencil_export_svg');
    // The search result reaches the model as the next message, and the tool it names then runs.
    const answer = JSON.stringify(model.bodies[1]!.messages.at(-1));
    expect(answer).toContain('mcp_open-pencil_export_svg');
    expect(ran).toEqual(['mcp_open-pencil_export_svg']);
    console.log(`DESIGN ${offered.length} tools ~${Math.round(lists[0]!.length / 4)} tokens (open-pencil ${pencil.length})`);
  });

  it('starts the next job in a project with the list the last one ended with', async () => {
    const model = await gateway(0);
    const folder = await mkdtemp(path.join(tmpdir(), 'kai-gw-next-'));
    folders.push(folder);
    const runtime = runtimeFor(model.baseUrl);
    await runtime.run(request('Mock up the settings screen in open-pencil'), folder);
    await runtime.run({ ...request('Fix the failing login test'), conversationId: 'conv-gw-2' }, folder);
    expect(model.bodies).toHaveLength(2);
    expect(JSON.stringify(model.bodies[1]!.tools)).toBe(JSON.stringify(model.bodies[0]!.tools));
    // A server only ever joins the list; the next coding job after a design job keeps the design core set.
    expect(model.bodies[1]!.tools!.some((tool) => tool.function.name.startsWith('mcp_open-pencil_'))).toBe(true);
  });

  it('adds pictures from tools together, no more often than every few steps, and never changes an earlier message', async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0, 0, 0, 0, 0]).toString('base64');
    const shoot: ExternalToolPort = { ...outside, execute: async () => ({ ok: true, output: { content: [{ type: 'image', data: png }] } }) };
    const model = await gateway(Array.from({ length: 6 }, () => ({ name: 'mcp_kai-window_tool_0', args: {} })));
    const folder = await mkdtemp(path.join(tmpdir(), 'kai-gw-pictures-'));
    folders.push(folder);
    const defaults = createDefaultSettings();
    const settings = { ...defaults, gatewayOwnHardware: true, directApi: { ...defaults.directApi, enabled: true, provider: 'openai-compatible' as const, model: 'coding', baseUrl: model.baseUrl } };
    const runtime = new DesktopDirectProviderRuntime({ load: async () => structuredClone(settings) }, { isAvailable: () => true, has: async () => true, get: async () => 'key' }, shoot);
    runtime.setHistoryAccess({ turns: async () => [] });
    await runtime.run(request('Take a screenshot of the app window and describe it'), folder);
    const pictureMessages = (messages: unknown[]) => messages.filter((message) => JSON.stringify(message).includes('image_url')).length;
    const last = model.bodies.at(-1)!;
    // Six screenshots were taken; they arrive as two groups, not six single additions.
    expect(pictureMessages(last.messages)).toBe(2);
    // Every earlier request is exactly the start of the next.
    for (let index = 1; index < model.bodies.length; index += 1) {
      const before = model.bodies[index - 1]!.messages.map((message) => JSON.stringify(message));
      expect(model.bodies[index]!.messages.slice(0, before.length).map((message) => JSON.stringify(message))).toEqual(before);
    }
  });

  it('tells the first picture in words, so the conversation stays text and its start is never rewritten', async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0, 0, 0, 0, 0]).toString('base64');
    const shoot: ExternalToolPort = { ...outside, execute: async () => ({ ok: true, output: { content: [{ type: 'image', data: png }] } }) };
    const model = await gateway(Array.from({ length: 3 }, () => ({ name: 'mcp_kai-window_tool_0', args: {} })), 'A dark window with one blue button labelled Save.');
    const folder = await mkdtemp(path.join(tmpdir(), 'kai-gw-told-'));
    folders.push(folder);
    const defaults = createDefaultSettings();
    const settings = { ...defaults, gatewayOwnHardware: true, directApi: { ...defaults.directApi, enabled: true, provider: 'openai-compatible' as const, model: 'coding', baseUrl: model.baseUrl } };
    const runtime = new DesktopDirectProviderRuntime({ load: async () => structuredClone(settings) }, { isAvailable: () => true, has: async () => true, get: async () => 'key' }, shoot);
    runtime.setHistoryAccess({ turns: async () => [] });
    await runtime.run(request('Take a screenshot of the app window and describe it'), folder);
    expect(looks.length).toBe(3);
    // No request to the working model ever carries a picture.
    for (const body of model.bodies) expect(JSON.stringify(body.messages)).not.toContain('image_url');
    expect(JSON.stringify(model.bodies.at(-1)!.messages)).toContain('A dark window with one blue button labelled Save.');
    for (let index = 1; index < model.bodies.length; index += 1) {
      const before = model.bodies[index - 1]!.messages.map((message) => JSON.stringify(message));
      expect(model.bodies[index]!.messages.slice(0, before.length).map((message) => JSON.stringify(message))).toEqual(before);
    }
  });

  it('keeps the list when a server drops out for a minute, and only adds a tool it never had', async () => {
    const model = await gateway(0);
    const folder = await mkdtemp(path.join(tmpdir(), 'kai-gw-drop-'));
    folders.push(folder);
    let asked = 0;
    const flaky: ExternalToolPort = {
      ...outside,
      definitions: async () => {
        asked += 1;
        const all = await outside.definitions();
        // The second job sees fewer tools, as when a server is slow to reconnect after a restart.
        return asked === 2 ? all.filter((tool) => !String((tool as { name: string }).name).startsWith('mcp_kai-terminal_')) : all;
      },
    };
    const defaults = createDefaultSettings();
    const settings = { ...defaults, gatewayOwnHardware: true, directApi: { ...defaults.directApi, enabled: true, provider: 'openai-compatible' as const, model: 'coding', baseUrl: model.baseUrl } };
    const runtime = new DesktopDirectProviderRuntime({ load: async () => structuredClone(settings) }, { isAvailable: () => true, has: async () => true, get: async () => 'key' }, flaky);
    runtime.setHistoryAccess({ turns: async () => [] });
    await runtime.run(request('Fix the failing login test'), folder);
    await runtime.run({ ...request('Fix the failing login test again'), conversationId: 'conv-gw-3' }, folder);
    expect(model.bodies).toHaveLength(2);
    expect(JSON.stringify(model.bodies[1]!.tools)).toBe(JSON.stringify(model.bodies[0]!.tools));
    expect(model.bodies[1]!.tools!.some((tool) => tool.function.name.startsWith('mcp_kai-terminal_'))).toBe(true);
  });

  it('adds a server only when the job is about what it does', () => {
    const tools = names.map((name) => ({ name }));
    const pick = (prompt: string) => new Set(selectJobTools(tools, prompt).map((tool) => tool.name.split('_')[1]));
    expect(pick('Fix the login bug')).toEqual(new Set(['kai-terminal']));
    expect(pick('Check the page in the browser and take a screenshot of the app')).toEqual(new Set(['kai-terminal', 'playwright-browser', 'kai-window']));
    expect(pick('Make an SVG logo for the header')).toEqual(new Set(['kai-terminal', 'vectorcraft']));
    // "screen" is a UI word, so the browser joins the mock-up as well.
    expect(pick('Mock up the settings screen in open-pencil')).toEqual(new Set(['kai-terminal', 'open-pencil', 'playwright-browser']));
    expect(pick('In the AI composer, move the plus-sign popup so it appears at the top right')).toEqual(new Set(['kai-terminal', 'playwright-browser']));
  });
});

describe('what makes a server part of a job', () => {
  const tools = names.map((name) => ({ name }));
  const servers = (prompt: string) => new Set(selectJobTools(tools, prompt).map((tool) => tool.name.split('_')[1]));

  it('brings the browser into interface tasks, and leaves the other servers out of them', () => {
    for (const prompt of [
      'Fix the window resize bug, the click handler on the icon button, and the layout of the design tokens page',
      'Take a screenshot of the failing test output and add an effect hook to the settings page',
      'The website login page model should validate the 3D secure field',
    ]) expect(servers(prompt)).toEqual(new Set(['kai-terminal', 'playwright-browser']));
  });

  it('is not set off by words that turn up in ordinary coding tasks', () => {
    for (const prompt of [
      'Fix the window resize bug in the reducer and the token parser',
      'Take the failing test output, add an effect hook and a memo to the settings module',
      'The login model should validate the 3D secure field',
    ]) expect(servers(prompt)).toEqual(new Set(['kai-terminal']));
  });

  it('says which words brought a server in', () => {
    expect(describeChoice(tools, selectJobTools(tools, 'Run the e2e tests'), 'Run the e2e tests')).toContain('"e2e"');
    expect(describeChoice(tools, selectJobTools(tools, 'Fix the login bug'), 'Fix the login bug')).toContain('open-pencil: left out');
  });
});
