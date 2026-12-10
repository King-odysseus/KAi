import { scopeConversationRequest } from '../apps/desktop/src/main/conversation-scope';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DIRECT_PROVIDER_ORDER,
  createDefaultSettings,
  directProviderPreset,
  isLocalProvider,
  pickLocalModel,
  type AgentRunRequest,
  type AppSettings,
} from '../packages/contracts/src';
import { DesktopDirectProviderRuntime, compactAnthropicToolHistory, foldCanHelp, compactChatToolHistory, estimateAnthropicTokens, estimateChatTokens, shouldCompactAnthropicRun, shouldCompactRun, type ChatMessage } from '../apps/desktop/src/main/direct-provider-runtime';
import { probeLocalServer } from '../apps/desktop/src/main/local-provider';
import { listProviderModels } from '../apps/desktop/src/main/provider-models';
import { onRepeatDetected } from '../apps/desktop/src/main/repeat-watch';
import { assignTeam, billingFor, type AssignmentEnvironment } from '../apps/desktop/src/main/team-assign';

const servers: http.Server[] = [];
const tempProjects: string[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
  for (const dir of tempProjects.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/** A stand-in for LM Studio's OpenAI-compatible server. */
function lmStudio(models: string[], seen: Array<{ url?: string; authorization?: string; body?: Record<string, unknown> }> = []): http.Server {
  return http.createServer((request, response) => {
    let raw = '';
    request.setEncoding('utf8');
    request.on('data', (chunk) => { raw += chunk; });
    request.on('end', () => {
      seen.push({ url: request.url, authorization: request.headers.authorization, ...(raw ? { body: JSON.parse(raw) as Record<string, unknown> } : {}) });
      if (request.url === '/v1/models') {
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ object: 'list', data: models.map((id) => ({ id, object: 'model' })) }));
        return;
      }
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.write('data: {"choices":[{"delta":{"content":"Local "},"finish_reason":null}]}\n\n');
      response.end('data: {"choices":[{"delta":{"content":"model ready."},"finish_reason":"stop"}],"usage":{"prompt_tokens":40,"completion_tokens":6}}\n\ndata: [DONE]\n\n');
    });
  });
}

async function listen(server: http.Server): Promise<string> {
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Test server did not bind.');
  return `http://127.0.0.1:${address.port}/v1`;
}

function lmStudioSettings(baseUrl: string, model = 'qwen2.5-coder-7b-instruct'): AppSettings {
  const settings = createDefaultSettings();
  settings.directApi = { ...settings.directApi, enabled: true, provider: 'lmstudio', baseUrl, model, credentialId: 'provider.lmstudio' };
  return settings;
}

/** A vault that is not even available: a local server must not depend on it. */
function noVault(): { isAvailable(): boolean; has(id: string): Promise<boolean>; get(id: string): Promise<string | undefined> } {
  return { isAvailable: () => false, has: async () => false, get: async () => undefined };
}

function request(): AgentRunRequest {
  return { conversationId: 'conv-local', prompt: 'Say hello', agent: 'codex', execution: 'api', route: 'direct', autonomy: 'ask' };
}

// A directory with no .kai/plan.json: the runtime reads the project's own plan to decide whether a run is finished.
function emptyProject(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kai-lmstudio-'));
  tempProjects.push(dir);
  return dir;
}

describe('LM Studio as a provider', () => {
  it('is a first-class provider with LM Studio\'s own address and no bundled models', () => {
    const preset = directProviderPreset('lmstudio');
    expect(preset).toMatchObject({ id: 'lmstudio', protocol: 'chat-completions', defaultBaseUrl: 'http://127.0.0.1:1234/v1', defaultModel: '', models: [] });
    expect(DIRECT_PROVIDER_ORDER).toContain('lmstudio');
    expect(isLocalProvider('lmstudio')).toBe(true);
    expect(isLocalProvider('openai')).toBe(false);
  });

  it('starts from a coding model and never from an embedding model', () => {
    expect(pickLocalModel(['text-embedding-nomic-embed-text-v1.5', 'llava-v1.5-7b', 'qwen2.5-coder-7b-instruct'])).toBe('qwen2.5-coder-7b-instruct');
    expect(pickLocalModel(['text-embedding-nomic-embed-text-v1.5', 'llama-3.2-3b'])).toBe('llama-3.2-3b');
    expect(pickLocalModel(['text-embedding-nomic-embed-text-v1.5'])).toBe('');
    expect(pickLocalModel([])).toBe('');
  });

  it('lists the models a running server has, with no key and no vault', async () => {
    const seen: Array<{ url?: string; authorization?: string }> = [];
    const baseUrl = await listen(lmStudio(['qwen2.5-coder-7b-instruct', 'llava-v1.5-7b'], seen));

    const catalog = await listProviderModels({ provider: 'lmstudio', baseUrl, credentialId: 'provider.lmstudio' }, { get: async () => undefined });

    expect(catalog).toMatchObject({ source: 'live', models: ['llava-v1.5-7b', 'qwen2.5-coder-7b-instruct'], error: null });
    // Even a server on another machine (not loopback) needs no key just because it is LM Studio.
    expect(seen[0]!.authorization).toBeUndefined();
  });

  it('says how to start the server when it is not reachable', async () => {
    const catalog = await listProviderModels({ provider: 'lmstudio', baseUrl: 'http://127.0.0.1:9/v1', credentialId: 'provider.lmstudio' }, { get: async () => undefined }, 2_000);

    expect(catalog.source).toBe('preset');
    expect(catalog.error).toMatch(/LM Studio \(local models\) is not reachable at http:\/\/127\.0\.0\.1:9\/v1\. Start its server and make sure a model is installed/);
  });

  it('probes a server quickly, and reports a stopped one instead of hanging', async () => {
    const baseUrl = await listen(lmStudio(['a-model']));
    await expect(probeLocalServer(baseUrl)).resolves.toMatchObject({ reachable: true, models: ['a-model'] });
    const stopped = await probeLocalServer('http://127.0.0.1:9/v1', undefined, 1_000);
    expect(stopped.reachable).toBe(false);
    expect(stopped.models).toEqual([]);
  });

  it('is available with no credential when the server is up, and explains each way it is not', async () => {
    const baseUrl = await listen(lmStudio(['qwen2.5-coder-7b-instruct']));
    const ready = new DesktopDirectProviderRuntime({ load: async () => lmStudioSettings(baseUrl) }, noVault());
    await expect(ready.capability()).resolves.toMatchObject({ available: true, provider: 'lmstudio', credentialStored: false });

    const stopped = new DesktopDirectProviderRuntime({ load: async () => lmStudioSettings('http://127.0.0.1:9/v1') }, noVault());
    await expect(stopped.capability()).resolves.toMatchObject({
      available: false,
      unavailableReason: expect.stringMatching(/not reachable at http:\/\/127\.0\.0\.1:9\/v1\. Open LM Studio, start its local server \(Developer tab\), load a model/),
    });

    const empty = await listen(lmStudio([]));
    const noModels = new DesktopDirectProviderRuntime({ load: async () => lmStudioSettings(empty) }, noVault());
    await expect(noModels.capability()).resolves.toMatchObject({ available: false, unavailableReason: expect.stringContaining('has no models') });

    const noModel = new DesktopDirectProviderRuntime({ load: async () => lmStudioSettings(baseUrl, '') }, noVault());
    await expect(noModel.capability()).resolves.toMatchObject({ available: false, unavailableReason: 'Set a direct API model in Settings.' });
  });

  it('is available when a gateway wants the saved key even to list its models', async () => {
    const gateway = http.createServer((request, response) => {
      if (request.headers.authorization !== 'Bearer gateway-test-key') { response.writeHead(401).end(); return; }
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ data: [{ id: 'ollama/qwen3-coder:30b' }] }));
    });
    const baseUrl = await listen(gateway);
    const vault = { isAvailable: () => true, has: async () => true, get: async () => 'gateway-test-key' };
    const withKey = new DesktopDirectProviderRuntime({ load: async () => lmStudioSettings(baseUrl, 'ollama/qwen3-coder:30b') }, vault);
    await expect(withKey.capability()).resolves.toMatchObject({ available: true });

    const noKey = new DesktopDirectProviderRuntime({ load: async () => lmStudioSettings(baseUrl, 'ollama/qwen3-coder:30b') }, noVault());
    await expect(noKey.capability()).resolves.toMatchObject({ available: false, unavailableReason: expect.stringContaining('wants a key') });
  });

  it('folds a long run into a summary once its history reaches the chosen size', () => {
    const big = 'x'.repeat(4_000); // about 1,000 tokens
    const round = (id: string): ChatMessage[] => [
      { role: 'assistant', content: null, tool_calls: [{ id, type: 'function', function: { name: 'read_file', arguments: '{"path":"a.ts"}' } }] },
      { role: 'tool', tool_call_id: id, content: big },
    ];
    const history: ChatMessage[] = [{ role: 'user', content: big }, ...round('a'), ...round('b'), ...round('c')];
    expect(estimateChatTokens(history)).toBeGreaterThan(3_500);
    // Off at 0, and not before the history reaches the size.
    expect(shouldCompactRun(history, 1, 0)).toBe(false);
    expect(shouldCompactRun(history, 1, 50_000)).toBe(false);
    // At the chosen size, and the block since the last fold is a real share of it.
    expect(shouldCompactRun(history, 1, 3_000)).toBe(true);
    // A history that cannot shrink (nothing but the starting turn, or an empty block) does not fold every round.
    expect(shouldCompactRun(history, history.length, 3_000)).toBe(false);
    expect(shouldCompactRun(history, history.length - 1, 3_000)).toBe(false);
    const summary = compactChatToolHistory(history.slice(1));
    expect(summary).toContain('read_file');
    expect(summary.length).toBeLessThan(estimateChatTokens(history) * 4);
  });

  it('counts the size the model reported when that is larger than the estimate', () => {
    const history: ChatMessage[] = [{ role: 'user', content: 'start' }, { role: 'assistant', content: 'a'.repeat(6_000) }, { role: 'user', content: 'b'.repeat(6_000) }];
    expect(shouldCompactRun(history, 1, 4_000)).toBe(false);
    expect(shouldCompactRun(history, 1, 4_000, 5_000)).toBe(true);
  });

  it('does not fold when folding cannot give anything back', () => {
    // The starting prompt is most of what is held and a fold leaves it alone: folding the little that follows only costs
    // the run its working state, so it re-reads what it read, reaches the size again, and folds again, for hours.
    const history: ChatMessage[] = [{ role: 'user', content: 'p'.repeat(100_000) }, { role: 'assistant', content: 'q'.repeat(10_000) }, { role: 'user', content: 'r'.repeat(10_000) }];
    expect(estimateChatTokens(history)).toBeGreaterThan(25_000);
    expect(shouldCompactRun(history, 1, 20_000)).toBe(false);
    expect(foldCanHelp(5_000, 29_000, 20_000)).toBe(false);
    expect(foldCanHelp(12_000, 24_000, 20_000)).toBe(true);
    expect(foldCanHelp(1_500, 3_000, 2_000)).toBe(false);
  });

  it('keeps only the last thing the model said in a summary, so it is not shown its own announcements', () => {
    const tail: ChatMessage[] = [
      { role: 'assistant', content: 'I will continue the fix.', tool_calls: [{ id: 'a', type: 'function', function: { name: 'read_file', arguments: '{"path":"a.ts"}' } }] },
      { role: 'tool', tool_call_id: 'a', content: 'contents' },
      { role: 'assistant', content: 'I will continue the fix again.', tool_calls: [{ id: 'b', type: 'function', function: { name: 'read_file', arguments: '{"path":"b.ts"}' } }] },
      { role: 'tool', tool_call_id: 'b', content: 'more' },
      { role: 'assistant', content: 'Now running the tests.' },
    ];
    const summary = compactChatToolHistory(tail);
    expect(summary).not.toContain('I will continue the fix');
    expect(summary).toContain('You said: Now running the tests.');
    expect(summary).toContain('read_file {"path":"a.ts"}');
    expect(summary).toContain('read_file {"path":"b.ts"}');
  });

  it('folds an Anthropic-shaped run the same way', () => {
    const big = 'x'.repeat(4_000);
    const round = (id: string): Array<{ role: 'user' | 'assistant'; content: string | Array<Record<string, unknown>> }> => [
      { role: 'assistant', content: [{ type: 'tool_use', id, name: 'read_file', input: { path: 'a.ts' } }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: big }] },
    ];
    const history = [{ role: 'user' as const, content: 'start' }, ...round('a'), ...round('b'), ...round('c')];
    expect(estimateAnthropicTokens(history)).toBeGreaterThan(2_500);
    expect(shouldCompactAnthropicRun(history, 1, 0)).toBe(false);
    expect(shouldCompactAnthropicRun(history, 1, 50_000)).toBe(false);
    expect(shouldCompactAnthropicRun(history, 1, 2_000)).toBe(true);
    expect(shouldCompactAnthropicRun(history, history.length, 2_000)).toBe(false);
    const summary = compactAnthropicToolHistory(history.slice(1));
    expect(summary).toContain('read_file');
    expect(summary).toContain('-> ok');
    expect(summary.length).toBeLessThan(big.length);
  });

  it('keeps every other provider strict about its key', async () => {
    const settings = createDefaultSettings();
    settings.directApi = { ...settings.directApi, enabled: true, model: 'gpt-5.5' };
    const runtime = new DesktopDirectProviderRuntime({ load: async () => settings }, { isAvailable: () => true, has: async () => false, get: async () => undefined });
    await expect(runtime.capability()).resolves.toMatchObject({ available: false, unavailableReason: expect.stringContaining('Save the provider.openai credential') });
  });

  it('runs a chat with a placeholder bearer, streams the reply, and records it as free', async () => {
    const seen: Array<{ url?: string; authorization?: string; body?: Record<string, unknown> }> = [];
    const baseUrl = await listen(lmStudio(['gpt-oss-20b'], seen));
    // "gpt-oss" looks like a paid GPT to the price table; a local run must still cost nothing.
    const runtime = new DesktopDirectProviderRuntime({ load: async () => lmStudioSettings(baseUrl, 'gpt-oss-20b') }, noVault());

    const result = await runtime.run(request(), emptyProject());

    expect(result).toMatchObject({ status: 'completed', output: 'Local model ready.' });
    const chat = seen.find((entry) => entry.url === '/v1/chat/completions')!;
    expect(chat.authorization).toBe('Bearer lm-studio');
    expect(chat.body).toMatchObject({ model: 'gpt-oss-20b', stream: true });
    const cost = result.events.filter((event) => event.type === 'cost.update').at(-1);
    expect(cost).toMatchObject({ provider: 'lmstudio', model: 'gpt-oss-20b', inputTokens: 40, outputTokens: 6, amountUsd: 0 });
  });

  it('lets a local model work past 30 tool rounds, and still wraps up at a limit that is set', async () => {
    const requests: Array<{ messages: Array<Record<string, unknown>> }> = [];
    const projectRoot = emptyProject();
    fs.writeFileSync(path.join(projectRoot, 'notes.txt'), Array.from({ length: 40 }, (_, index) => `line ${index + 1}`).join('\n'));
    const server = http.createServer((incoming, response) => {
      let raw = '';
      incoming.setEncoding('utf8');
      incoming.on('data', (chunk) => { raw += chunk; });
      incoming.on('end', () => {
        if (incoming.url === '/v1/models') {
          response.writeHead(200, { 'Content-Type': 'application/json' });
          response.end(JSON.stringify({ data: [{ id: 'qwen2.5-coder-7b-instruct' }] }));
          return;
        }
        const body = JSON.parse(raw) as { messages: Array<Record<string, unknown>> };
        requests.push(body);
        const wrappingUp = body.messages.some((message) => typeof message.content === 'string' && message.content.includes('Stop calling tools'));
        response.writeHead(200, { 'Content-Type': 'text/event-stream' });
        if (wrappingUp) {
          response.end('data: {"choices":[{"delta":{"content":"I read the file; the task is unfinished."},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
          return;
        }
        const call = { index: 0, id: `call_${requests.length}`, type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ path: 'notes.txt', start_line: requests.length }) } };
        response.end(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [call] } }] })}\n\ndata: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\ndata: [DONE]\n\n`);
      });
    });
    const baseUrl = await listen(server);
    const runtime = new DesktopDirectProviderRuntime({ load: async () => lmStudioSettings(baseUrl) }, noVault(), undefined, { maxToolRounds: 35 });

    const result = await runtime.run({ ...request(), autonomy: 'full' }, projectRoot);

    expect(result).toMatchObject({ status: 'completed', output: 'I read the file; the task is unfinished.' });
    expect(requests).toHaveLength(37); // 35 executed tool rounds, one refused round, then the tool-free wrap-up.
    expect(requests[36]!.messages.some((message) => typeof message.content === 'string' && message.content.includes('Stop calling tools'))).toBe(true);
  }, 30_000);

  it('hands repeated tool calls from a split Implementer to the Architect', async () => {
    let calls = 0;
    const server = http.createServer((incoming, response) => {
      let raw = '';
      incoming.setEncoding('utf8');
      incoming.on('data', (chunk) => { raw += chunk; });
      incoming.on('end', () => {
        if (incoming.url === '/v1/models') {
          response.writeHead(200, { 'Content-Type': 'application/json' });
          response.end(JSON.stringify({ data: [{ id: 'qwen2.5-coder-7b-instruct' }] }));
          return;
        }
        calls += 1;
        const call = { index: 0, id: `call_${calls}`, type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ path: 'notes.txt' }) } };
        response.writeHead(200, { 'Content-Type': 'text/event-stream' });
        response.end(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [call] } }] })}\n\ndata: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\ndata: [DONE]\n\n`);
      });
    });
    const baseUrl = await listen(server);
    const projectRoot = emptyProject();
    fs.writeFileSync(path.join(projectRoot, 'notes.txt'), 'hello\n');
    const runtime = new DesktopDirectProviderRuntime({ load: async () => lmStudioSettings(baseUrl) }, noVault());
    let handedOff = false;
    const stopListening = onRepeatDetected('conv-local', () => { handedOff = true; runtime.cancel('conv-local'); });

    try {
      const result = await runtime.run({ ...request(), splitRole: 'implementer', autonomy: 'full' }, projectRoot);

      expect(handedOff).toBe(true);
      expect(result.cancelled).toBe(true);
      expect(calls).toBe(5);
    } finally {
      stopListening();
    }
  }, 30_000);

  it('uses a key when the user stored one (LM Studio can require API tokens)', async () => {
    const seen: Array<{ url?: string; authorization?: string }> = [];
    const baseUrl = await listen(lmStudio(['qwen2.5-coder-7b-instruct'], seen));
    const vault = { isAvailable: () => true, has: async (id: string) => id === 'provider.lmstudio', get: async (id: string) => (id === 'provider.lmstudio' ? 'lm-token' : undefined) };
    const runtime = new DesktopDirectProviderRuntime({ load: async () => lmStudioSettings(baseUrl) }, vault);

    await runtime.run(request(), emptyProject());

    expect(seen.find((entry) => entry.url === '/v1/chat/completions')!.authorization).toBe('Bearer lm-token');
  });

  it('refuses a run when the server is down instead of sending it anywhere', async () => {
    const runtime = new DesktopDirectProviderRuntime({ load: async () => lmStudioSettings('http://127.0.0.1:9/v1') }, noVault());
    const result = await runtime.run(request(), emptyProject());
    expect(result.status).toBe('failed');
    expect(result.error).toContain('not reachable');
  });
});

describe('a local model on the agent team', () => {
  const ALL = ['claude', 'codex', 'qwen', 'gemini', 'kimi'] as const;
  function environment(local: boolean): AssignmentEnvironment {
    return {
      capabilities: ALL.map((id) => ({ id, displayName: id, available: true, state: 'ready' as const, supportsRoutes: ['direct', 'proxy'] as Array<'direct' | 'proxy'> })),
      api: { available: true, displayName: 'LM Studio (local models)', local },
      proxyReady: true,
    };
  }
  const tests = { id: 't', title: 'Tests', role: 'tests' as const, prompt: 'Write tests', dependsOn: [], paths: [] };

  it('labels the local model as free and other API use as per-token', () => {
    expect(billingFor('api', 'direct', true)).toBe('local');
    expect(billingFor('api', 'direct', false)).toBe('api');
    expect(billingFor('api', 'proxy', true)).toBe('api');
    expect(billingFor('claude', 'direct', true)).toBe('subscription');
  });

  it('gives routine parts to the free local model on the Budget preset only', () => {
    const budget = { ...createDefaultSettings().agentTeam, preset: 'budget' as const };
    const balanced = { ...createDefaultSettings().agentTeam, preset: 'balanced' as const };

    expect(assignTeam([tests], budget, environment(true)).assignments[0]).toMatchObject({ assignee: 'api', billing: 'local' });
    expect(assignTeam([tests], budget, environment(false)).assignments[0]!.assignee).not.toBe('api');
    expect(assignTeam([tests], balanced, environment(true)).assignments[0]!.assignee).not.toBe('api');
  });
});

describe('folding counts the conversation, not what rides along with every request', () => {
  const big = 'x'.repeat(8_000);
  const history: ChatMessage[] = [
    { role: 'system', content: 'y'.repeat(40_000) },
    { role: 'user', content: big },
    { role: 'assistant', content: null, tool_calls: [{ id: 'a', type: 'function', function: { name: 'read_file', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'a', content: big },
  ];
  it('leaves the system message and the tool list out of the size', () => {
    // About 4,000 tokens of conversation under a 10,000-token system message and a 6,000-token tool list.
    expect(shouldCompactRun(history, 1, 3_000)).toBe(true);
    expect(shouldCompactRun(history, 1, 6_000)).toBe(false);
    expect(shouldCompactRun(history, 1, 3_000, 20_000, 16_000)).toBe(true);
    expect(shouldCompactRun(history, 1, 6_000, 20_000, 16_000)).toBe(false);
  });
});

it('finishes a Lead handoff without nudging it into Builder execution', async () => {
 const bodies: Array<{tools?: Array<{function: {name: string}}>; messages: unknown[]}> = [];
 const server = http.createServer((incoming, response) => {
  let raw = ''; incoming.setEncoding('utf8'); incoming.on('data', (part) => { raw += part; });
  incoming.on('end', () => {
   if (incoming.url === '/v1/models') { response.setHeader('Content-Type', 'application/json'); response.end(JSON.stringify({data: [{id: 'local-test'}]})); return; }
   bodies.push(JSON.parse(raw));
   response.setHeader('Content-Type', 'text/event-stream');
   response.end(`data: ${JSON.stringify({choices:[{delta:{content: 'BUILDER TASK:\nRun the project check.\nEND BUILDER TASK\n\nI will run the check now.'},finish_reason:'stop'}]})}\n\ndata: [DONE]\n\n`);
  });
 });
 const baseUrl = await listen(server);
 const runtime = new DesktopDirectProviderRuntime({load: async () => lmStudioSettings(baseUrl, 'local-test')}, noVault());
 const leadRequest = scopeConversationRequest({origin:{kind:'lead',projectId:'project-a'}}, {...request(),prompt:'Prepare the task for Builder.',autonomy:'plan'});
 await runtime.run(leadRequest, emptyProject());
 expect(bodies).toHaveLength(1);
 const tools = bodies[0]!.tools!.map((tool) => tool.function.name);
 expect(tools).toEqual(expect.arrayContaining(['read_file','search_files','list_files']));
 for (const name of ['run_command','write_file','update_plan','task','create_file']) expect(tools).not.toContain(name);
});

it.each(['write_file', 'task'])('refuses hallucinated Lead %s calls and wraps up without retrying', async (toolName) => {
  const bodies: Array<{ tools?: unknown[]; messages: Array<{ content?: string }> }> = [];
  const server = http.createServer((incoming, response) => {
    let raw = '';
    incoming.setEncoding('utf8');
    incoming.on('data', (part) => { raw += part; });
    incoming.on('end', () => {
      if (incoming.url === '/v1/models') {
        response.setHeader('Content-Type', 'application/json');
        response.end(JSON.stringify({ data: [{ id: 'local-test' }] }));
        return;
      }
      bodies.push(JSON.parse(raw));
      response.setHeader('Content-Type', 'text/event-stream');
      const delta = bodies.length === 1
        ? { tool_calls: [0, 1].map((index) => ({ index, id: `blocked-${index}`, type: 'function', function: { name: toolName, arguments: JSON.stringify({ path: 'notes.txt', content: 'overwritten', prompt: 'Overwrite notes.txt', role: 'implement' }) } })) }
        : { content: 'I will run the check now.' };
      response.end(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: bodies.length === 1 ? 'tool_calls' : 'stop' }] })}\n\ndata: [DONE]\n\n`);
    });
  });
  const baseUrl = await listen(server);
  const projectRoot = emptyProject();
  fs.writeFileSync(path.join(projectRoot, 'notes.txt'), 'original');
  const runtime = new DesktopDirectProviderRuntime({ load: async () => lmStudioSettings(baseUrl, 'local-test') }, noVault());
  const leadRequest = scopeConversationRequest({ origin: { kind: 'lead', projectId: 'project-a' } }, request());

  await runtime.run(leadRequest, projectRoot);

  expect(bodies).toHaveLength(2);
  expect(bodies[1]!.tools).toBeUndefined();
  expect(bodies[1]!.messages.some((message) => message.content?.includes('Lead is read-only. This tool is not available'))).toBe(true);
  expect(fs.readFileSync(path.join(projectRoot, 'notes.txt'), 'utf8')).toBe('original');
});

it('tells a refused Lead that only that tool was refused and its reading tools still work', async () => {
  const bodies: Array<{ tools?: unknown[]; messages: Array<{ content?: string }> }> = [];
  const server = http.createServer((incoming, response) => {
    let raw = '';
    incoming.setEncoding('utf8');
    incoming.on('data', (part) => { raw += part; });
    incoming.on('end', () => {
      if (incoming.url === '/v1/models') {
        response.setHeader('Content-Type', 'application/json');
        response.end(JSON.stringify({ data: [{ id: 'local-test' }] }));
        return;
      }
      bodies.push(JSON.parse(raw));
      response.setHeader('Content-Type', 'text/event-stream');
      const delta = bodies.length === 1
        ? { tool_calls: [{ index: 0, id: 'blocked-0', type: 'function', function: { name: 'write_file', arguments: JSON.stringify({ path: 'notes.txt', content: 'overwritten' }) } }] }
        : { content: 'I will run the check now.' };
      response.end(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: bodies.length === 1 ? 'tool_calls' : 'stop' }] })}\n\ndata: [DONE]\n\n`);
    });
  });
  const baseUrl = await listen(server);
  const projectRoot = emptyProject();
  fs.writeFileSync(path.join(projectRoot, 'notes.txt'), 'original');
  const runtime = new DesktopDirectProviderRuntime({ load: async () => lmStudioSettings(baseUrl, 'local-test') }, noVault());
  const leadRequest = scopeConversationRequest({ origin: { kind: 'lead', projectId: 'project-a' } }, request());

  await runtime.run(leadRequest, projectRoot);

  expect(bodies).toHaveLength(2);
  const refusal = bodies[1]!.messages.find((message) => message.content?.includes('Lead is read-only'))?.content ?? '';
  expect(refusal).not.toContain('Stop trying');
  expect(refusal).toContain('reading tools');
  expect(refusal).toContain('still work');
  expect(fs.readFileSync(path.join(projectRoot, 'notes.txt'), 'utf8')).toBe('original');
});
