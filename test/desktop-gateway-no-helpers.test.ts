import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createDefaultSettings, type AgentRunRequest } from '../packages/contracts/src';
import { DesktopDirectProviderRuntime, SOLO_GATEWAY_REFUSAL } from '../apps/desktop/src/main/direct-provider-runtime';

type Body = { messages: Array<{ role: string; content?: string }>; tools?: Array<{ function?: { name?: string }; name?: string }> };

const folders: string[] = [];
const servers: http.Server[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => {
    server.closeAllConnections();
    server.close(() => resolve());
  })));
  for (const folder of folders.splice(0)) fs.rmSync(folder, { recursive: true, force: true });
});

/** A gateway whose model asks for a writing helper first, then finishes. Only chat requests are recorded. */
async function gateway(bodies: Body[]): Promise<string> {
  const server = http.createServer((incoming, response) => {
    let raw = '';
    incoming.setEncoding('utf8');
    incoming.on('data', (chunk) => { raw += chunk; });
    incoming.on('end', () => {
      if (!incoming.url?.includes('chat/completions')) { response.writeHead(200, { 'Content-Type': 'application/json' }); response.end('{}'); return; }
      bodies.push(JSON.parse(raw) as Body);
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (bodies.length > 1) {
        response.end('data: {"choices":[{"delta":{"content":"Done."},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
        return;
      }
      const call = { index: 0, id: 'call_helper', type: 'function', function: { name: 'task', arguments: JSON.stringify({ prompt: 'Build the backend', write: true }) } };
      response.end(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [call] } }] })}\n\ndata: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\ndata: [DONE]\n\n`);
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Test server did not bind.');
  return `http://127.0.0.1:${address.port}/v1`;
}

function runtime(baseUrl: string, noHelpers?: boolean): DesktopDirectProviderRuntime {
  const settings = createDefaultSettings();
  settings.gatewayOwnHardware = true;
  if (noHelpers !== undefined) settings.gatewayNoHelpers = noHelpers;
  settings.directApi = { enabled: true, provider: 'openai-compatible', model: 'gateway/coding', baseUrl, credentialId: 'provider.custom' };
  return new DesktopDirectProviderRuntime(
    { load: async () => settings },
    { isAvailable: () => true, has: async () => true, get: async () => 'test-key' },
    undefined,
    { resolveGatewayAddress: async () => ({ baseUrl, label: 'home' }) },
  );
}

const toolNames = (body: Body): string[] => (body.tools ?? []).map((tool) => tool.function?.name ?? tool.name ?? '');

describe('helpers on the person\'s own gateway', () => {
  it('are not offered by default, and a helper the model asks for anyway is refused with the reason', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kai-no-helpers-'));
    folders.push(root);
    const bodies: Body[] = [];
    const request: AgentRunRequest = { conversationId: 'conv-no-helpers', prompt: 'Build it', agent: 'codex', execution: 'api', route: 'direct', autonomy: 'full' };
    const result = await runtime(await gateway(bodies)).run(request, root);

    expect(result.status).toBe('completed');
    expect(toolNames(bodies[0]!)).not.toContain('task');
    expect(toolNames(bodies[0]!)).toContain('write_file');
    expect(bodies[1]!.messages.find((message) => message.role === 'tool')!.content).toContain(SOLO_GATEWAY_REFUSAL);
  }, 60_000);

  it('are offered again when the setting is switched off', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kai-helpers-on-'));
    folders.push(root);
    const bodies: Body[] = [];
    const request: AgentRunRequest = { conversationId: 'conv-helpers-on', prompt: 'Look around', agent: 'codex', execution: 'api', route: 'direct', autonomy: 'full' };
    // Only the tool list is checked here; the helper itself would need a second gateway.
    await runtime(await gateway(bodies), false).run(request, root).catch(() => undefined);
    expect(toolNames(bodies[0]!)).toContain('task');
  }, 60_000);
});

describe('the code writer', () => {
  const write = async (noHelpers?: boolean, helpers?: 'off'): Promise<string[]> => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kai-writer-helpers-'));
    folders.push(root);
    const bodies: Body[] = [];
    const baseUrl = await gateway(bodies);
    const connection = { provider: 'openai-compatible' as const, model: 'gateway/coding', baseUrl, credentialId: 'provider.custom' };
    await runtime(baseUrl, noHelpers).runWriter({ conversationId: 'conv-writer', projectRoot: root, prompt: 'Build it', connection, ...(helpers !== undefined ? { helpers } : {}), signal: new AbortController().signal, onProgress: () => undefined }).catch(() => undefined);
    return toolNames(bodies[0]!);
  };

  it('has helpers where helpers are allowed, and still no commands or deleting', async () => {
    const names = await write(false);
    expect(names).toContain('task');
    expect(names).not.toContain('run_command');
    expect(names).not.toContain('delete_file');
  }, 60_000);

  it('has none on a gateway that runs one at a time, or when the person chose one agent', async () => {
    expect(await write()).not.toContain('task');
    expect(await write(false, 'off')).not.toContain('task');
  }, 60_000);
});

describe("the parent's Stop", () => {
  it('ends a helper whose request the gateway never answers, and the panel heard what the helper was doing', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kai-helper-stop-'));
    folders.push(root);
    let helperAsked!: () => void;
    const helperWaiting = new Promise<void>((resolve) => { helperAsked = resolve; });
    let helperClosed = false;
    let chats = 0;
    const server = http.createServer((incoming, response) => {
      let raw = '';
      incoming.setEncoding('utf8');
      incoming.on('data', (chunk) => { raw += chunk; });
      incoming.on('end', () => {
        if (!incoming.url?.includes('chat/completions')) { response.writeHead(200, { 'Content-Type': 'application/json' }); response.end('{}'); return; }
        chats += 1;
        if (chats === 1) {
          response.writeHead(200, { 'Content-Type': 'text/event-stream' });
          const call = { index: 0, id: 'call_helper', type: 'function', function: { name: 'task', arguments: JSON.stringify({ prompt: 'Look at the project' }) } };
          response.end(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [call] } }] })}\n\ndata: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\ndata: [DONE]\n\n`);
          return;
        }
        // The helper's request: never answered, as a stuck gateway would.
        response.on('close', () => { helperClosed = true; });
        helperAsked();
      });
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Test server did not bind.');
    const rt = runtime(`http://127.0.0.1:${address.port}/v1`, false);
    const events: Array<{ type: string; status?: string; output?: unknown }> = [];
    const request: AgentRunRequest = { conversationId: 'conv-helper-stop', prompt: 'Go', agent: 'codex', execution: 'api', route: 'direct', autonomy: 'full' };
    const running = rt.run(request, root, undefined, (event) => events.push(event as (typeof events)[number]));
    await helperWaiting;
    expect(rt.cancel('conv-helper-stop')).toBe(true);
    const result = await Promise.race([running, new Promise<'hung'>((resolve) => setTimeout(() => resolve('hung'), 15_000))]);

    expect(result).not.toBe('hung');
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(helperClosed).toBe(true);
    expect(events.some((event) => event.type === 'tool.call' && event.status === 'updated')).toBe(true);
  }, 60_000);
});
