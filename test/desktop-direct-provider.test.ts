import * as http from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDefaultSettings, type AgentRunRequest, type AppSettings } from '../packages/contracts/src';
import {
  DesktopDirectProviderRuntime,
  appendUserInput,
  nestedHelperAccess,
  outputBudgetRejected,
  type DirectApiApprovalRequest,
  type DirectApiSupervisorPort,
} from '../apps/desktop/src/main/direct-provider-runtime';
import { expectVerdict, takeVerdict } from '../apps/desktop/src/main/architect-reply';

const servers: http.Server[] = [];
const temporaryDirectories: string[] = [];
let isolatedProjectRoot: string;

beforeEach(async () => {
  // Local task plans must not trigger continuations in unrelated provider tests.
  isolatedProjectRoot = await mkdtemp(path.join(tmpdir(), 'kai-provider-test-'));
  temporaryDirectories.push(isolatedProjectRoot);
});

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
  );
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 100,
  })));
});

describe('desktop direct provider runtime', () => {
  it('delivers a viewed local image to the next chat request as pixels, after tool replies', async () => {
    const data = 'iVBORw0KGgoAAAANSUhEUg==';
    await writeFile(path.join(isolatedProjectRoot, 'shot.png'), Buffer.from(data, 'base64'));
    const requests: Array<{ messages: Array<Record<string, unknown>> }> = [];
    const server = http.createServer((request, response) => {
      let raw = '';
      request.setEncoding('utf8');
      request.on('data', (chunk) => { raw += chunk; });
      request.on('end', () => {
        requests.push(JSON.parse(raw));
        response.writeHead(200, { 'Content-Type': 'text/event-stream' });
        const delta = requests.length === 1
          ? { tool_calls: [{ index: 0, id: 'view-1', type: 'function', function: { name: 'view_image', arguments: JSON.stringify({ path: 'shot.png' }) } }] }
          : { content: 'Image inspected.' };
        response.end(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: requests.length === 1 ? 'tool_calls' : 'stop' }] })}\n\ndata: [DONE]\n\n`);
      });
    });
    const baseUrl = await listen(server);
    const runtime = new DesktopDirectProviderRuntime(settingsPort(chatProviderSettings(baseUrl, 'deepseek', 'deepseek-flash')), credentialPort('provider.deepseek', 'test'));
    const result = await runtime.run(runRequest(), isolatedProjectRoot);
    expect(result).toMatchObject({ status: 'completed', output: 'Image inspected.' });
    expect(requests).toHaveLength(2);
    const messages = requests[1]!.messages;
    const toolIndex = messages.findIndex((message) => message.tool_call_id === 'view-1');
    expect(toolIndex).toBeGreaterThan(-1);
    expect(typeof messages[toolIndex]!.content).toBe('string');
    expect(messages[toolIndex]!.content).not.toContain(data);
    expect(messages[toolIndex + 1]).toMatchObject({ role: 'user', content: [expect.any(Object), { type: 'image_url', image_url: { url: `data:image/png;base64,${data}` } }] });
  });

  it('takes a review verdict as a tool call, sends a bad one back, and offers the tool only during a review', async () => {
    const requests: Array<{ messages: Array<Record<string, unknown>>; tools?: Array<{ function: { name: string } }> }> = [];
    const replies = [{ verdict: 'perhaps', summary: 'Hm.' }, { verdict: 'approve', summary: 'It holds.', closing: null }];
    const server = http.createServer((request, response) => {
      let raw = '';
      request.setEncoding('utf8');
      request.on('data', (chunk) => { raw += chunk; });
      request.on('end', () => {
        requests.push(JSON.parse(raw));
        const given = replies[requests.length - 1];
        response.writeHead(200, { 'Content-Type': 'text/event-stream' });
        const delta = given
          ? { tool_calls: [{ index: 0, id: `v-${requests.length}`, type: 'function', function: { name: 'submit_verdict', arguments: JSON.stringify(given) } }] }
          : { content: 'Done.' };
        response.end(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: given ? 'tool_calls' : 'stop' }] })}\n\ndata: [DONE]\n\n`);
      });
    });
    const baseUrl = await listen(server);
    const runtime = new DesktopDirectProviderRuntime(settingsPort(chatProviderSettings(baseUrl, 'deepseek', 'deepseek-flash')), credentialPort('provider.deepseek', 'test'));
    const review = { ...runRequest(), splitRole: 'architect', autonomy: 'plan' } as AgentRunRequest;
    expectVerdict(review.conversationId);
    const result = await runtime.run(review, isolatedProjectRoot);
    expect(result.status).toBe('completed');
    expect(JSON.stringify(requests[1]!.messages)).toContain('The verdict could not be used');
    expect(takeVerdict(review.conversationId)).toMatchObject({ verdict: 'approve', summary: 'It holds.' });
    const offered = (at: number): string[] => (requests[at]!.tools ?? []).map((tool) => tool.function.name);
    expect(offered(0)).toContain('submit_verdict');
    await runtime.run(review, isolatedProjectRoot);
    expect(offered(requests.length - 1)).not.toContain('submit_verdict');
  });

  it('sends a tool call back with the arguments the gateway gave, even when it sent them as an object', async () => {
    await writeFile(path.join(isolatedProjectRoot, 'note.txt'), 'hello');
    const requests: Array<{ messages: Array<Record<string, unknown>> }> = [];
    const server = http.createServer((request, response) => {
      let raw = '';
      request.setEncoding('utf8');
      request.on('data', (chunk) => { raw += chunk; });
      request.on('end', () => {
        requests.push(JSON.parse(raw));
        response.writeHead(200, { 'Content-Type': 'text/event-stream' });
        const delta = requests.length === 1
          ? { tool_calls: [{ index: 0, id: 'read-1', type: 'function', function: { name: 'read_file', arguments: { path: 'note.txt' } } }] }
          : { content: 'Read it.' };
        response.end(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: requests.length === 1 ? 'tool_calls' : 'stop' }] })}

data: [DONE]

`);
      });
    });
    const baseUrl = await listen(server);
    const runtime = new DesktopDirectProviderRuntime(settingsPort(chatProviderSettings(baseUrl, 'deepseek', 'deepseek-flash')), credentialPort('provider.deepseek', 'test'));
    const result = await runtime.run(runRequest(), isolatedProjectRoot);
    expect(result).toMatchObject({ status: 'completed', output: 'Read it.' });
    const assistant = requests[1]!.messages.find((message) => Array.isArray(message.tool_calls)) as { tool_calls: Array<{ function: { arguments: string } }> };
    expect(assistant.tool_calls[0]!.function.arguments).toBe('{"path":"note.txt"}');
  });

  it('preserves pending Responses tool results when adding an in-run message', () => {
    const toolResult = { type: 'function_call_output', call_id: 'call-1', output: 'test passed' };
    expect(appendUserInput([toolResult], 'also check lint')).toEqual([
      toolResult,
      { role: 'user', content: 'also check lint' },
    ]);
  });

  it('puts a supervisor redirect after completed chat tool results for the next request', async () => {
    const scenario = await runSupervisionScenario(async () => ({ action: 'redirect', instruction: 'Check the existing test before changing code.' }));
    expect(scenario.requests).toHaveLength(4);
    const messages = scenario.requests[3]!.messages;
    const resultIndex = messages.findIndex((message) => message.role === 'tool');
    const redirectIndex = messages.findIndex((message) => String(message.content ?? '').includes('[Cloud supervisor redirect]'));
    expect(resultIndex).toBeGreaterThan(-1);
    expect(redirectIndex).toBeGreaterThan(resultIndex);
    expect(messages[redirectIndex]).toMatchObject({ role: 'user' });
    expect(scenario.result).toMatchObject({ status: 'completed', output: 'Finished.' });
    expect(scenario.result.events.some((event) => event.type === 'notice' && event.message.includes('Cloud supervision look 1 (redirects 1, stops 0)'))).toBe(true);
  });

  it('ends the builder turn on a supervisor stop and keeps the reason', async () => {
    const scenario = await runSupervisionScenario(async () => ({ action: 'stop', instruction: 'The requested change conflicts with the acceptance check.' }));
    expect(scenario.requests).toHaveLength(3);
    expect(scenario.result.status).toBe('failed');
    expect(scenario.result.output).toContain('Cloud supervision stopped this turn');
    expect(scenario.result.output).toContain('conflicts with the acceptance check');
  });

  it('carries on unchanged when a supervisor look fails', async () => {
    const scenario = await runSupervisionScenario(async () => { throw new Error('cloud unavailable'); });
    expect(scenario.requests).toHaveLength(4);
    expect(JSON.stringify(scenario.requests[3]!.messages)).not.toContain('Cloud supervisor');
    expect(scenario.result).toMatchObject({ status: 'completed', output: 'Finished.' });
  });

  it('keeps the original loop behavior when no supervisor port is provided', async () => {
    const scenario = await runSupervisionScenario(undefined);
    expect(scenario.requests).toHaveLength(4);
    expect(JSON.stringify(scenario.requests[3]!.messages)).not.toContain('Cloud supervisor');
    expect(scenario.result).toMatchObject({ status: 'completed', output: 'Finished.' });
  });

  it('persists redacted loop evidence without sending it back to the model', async () => {
    const requests: Array<{ messages: Array<Record<string, unknown>> }> = [];
    const secret = 'sk-abcdefghijklmnop';
    const repeated = `The model repeated this diagnostic token ${secret} while drafting its answer. `;
    const server = http.createServer((request, response) => {
      if (request.method === 'GET') { response.writeHead(200, { 'Content-Type': 'application/json' }); response.end(JSON.stringify({ data: [{ id: 'deepseek-chat' }] })); return; }
      let raw = '';
      request.setEncoding('utf8');
      request.on('data', (chunk) => { raw += chunk; });
      request.on('end', () => {
        requests.push(JSON.parse(raw));
        response.writeHead(200, { 'Content-Type': 'text/event-stream' });
        const content = requests.length === 1 ? repeated.repeat(12) : 'Finished.';
        response.end(`data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
      });
    });
    const baseUrl = await listen(server);
    const settings = enabledSettings(baseUrl, 'deepseek-chat');
    settings.directApi.provider = 'ollama';
    const runtime = new DesktopDirectProviderRuntime(
      settingsPort(settings),
      credentialPort(),
    );

    const result = await runtime.run(runRequest(), isolatedProjectRoot);

    const evidence = result.events.find((event) => event.type === 'notice' && event.message.includes('Repeated block:'));
    expect(evidence).toMatchObject({ type: 'notice' });
    if (!evidence || evidence.type !== 'notice') throw new Error('The loop evidence notice was not persisted.');
    expect(evidence.message).toContain('visible text');
    expect(evidence.message).toMatch(/\(\d+ repetitions\)/);
    expect(evidence.message).toContain('[redacted]');
    expect(evidence.message).not.toContain(secret);
    expect(requests).toHaveLength(2);
    expect(JSON.stringify(requests[1]!.messages)).not.toContain('Repeated block:');
  });

  it('records hidden reasoning loops without sending the reasoning evidence back', async () => {
    const requests: Array<{ messages: Array<Record<string, unknown>> }> = [];
    const repeated = 'The hidden reasoning keeps revisiting the same decision without reaching an answer. ';
    const server = http.createServer((request, response) => {
      if (request.method === 'GET') { response.writeHead(200, { 'Content-Type': 'application/json' }); response.end(JSON.stringify({ data: [{ id: 'deepseek-chat' }] })); return; }
      let raw = '';
      request.setEncoding('utf8');
      request.on('data', (chunk) => { raw += chunk; });
      request.on('end', () => {
        requests.push(JSON.parse(raw));
        response.writeHead(200, { 'Content-Type': 'text/event-stream' });
        const delta = requests.length === 1 ? { reasoning_content: repeated.repeat(12) } : { content: 'Finished.' };
        response.end(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
      });
    });
    const baseUrl = await listen(server);
    const settings = enabledSettings(baseUrl, 'deepseek-chat');
    settings.directApi.provider = 'ollama';
    const runtime = new DesktopDirectProviderRuntime(
      settingsPort(settings),
      credentialPort(),
    );

    const result = await runtime.run(runRequest(), isolatedProjectRoot);

    const evidence = result.events.find((event) => event.type === 'notice' && event.message.includes('Repeated block:'));
    expect(evidence).toMatchObject({ type: 'notice' });
    if (!evidence || evidence.type !== 'notice') throw new Error('The hidden reasoning evidence notice was not persisted.');
    expect(evidence.message).toContain('hidden reasoning');
    expect(evidence.message).toContain(repeated.trim());
    expect(requests).toHaveLength(2);
    expect(JSON.stringify(requests[1]!.messages)).not.toContain(repeated);
    expect(JSON.stringify(requests[1]!.messages)).not.toContain('Repeated block:');
  });

  it('asks the supervisor on every second loop cutoff and adds a redirect beside the retry nudge', async () => {
    const requests: Array<{ messages: Array<Record<string, unknown>> }> = [];
    const repeated = 'The reply repeats this complete diagnostic sentence while drafting the next step. ';
    const lookInputs: Array<{ reason: string; round: { results: string } }> = [];
    const server = http.createServer((request, response) => {
      if (request.method === 'GET') { response.writeHead(200, { 'Content-Type': 'application/json' }); response.end(JSON.stringify({ data: [{ id: 'deepseek-chat' }] })); return; }
      let raw = '';
      request.setEncoding('utf8');
      request.on('data', (chunk) => { raw += chunk; });
      request.on('end', () => {
        requests.push(JSON.parse(raw));
        response.writeHead(200, { 'Content-Type': 'text/event-stream' });
        const content = requests.length <= 4 ? repeated.repeat(12) : 'Finished.';
        response.end(`data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
      });
    });
    const baseUrl = await listen(server);
    const settings = enabledSettings(baseUrl, 'deepseek-chat');
    settings.directApi.provider = 'ollama';
    const runtime = new DesktopDirectProviderRuntime(settingsPort(settings), credentialPort());

    const result = await runtime.run(
      runRequest(), isolatedProjectRoot, undefined, undefined, { request: async () => true }, undefined, undefined, undefined,
      { consult: async (input) => { lookInputs.push(input); return { action: 'redirect', instruction: 'Use one concrete next step.' }; } },
    );

    expect(requests).toHaveLength(5);
    expect(lookInputs).toHaveLength(2);
    expect(lookInputs[0]!.reason).toContain('repeating visible text');
    expect(lookInputs[0]!.reason).toContain('Repeated block:');
    expect(lookInputs[0]!.round.results).toContain(repeated.trim());
    expect(lookInputs[0]!.round.results.length).toBeLessThanOrEqual(416);
    for (const index of [2, 4]) {
      const messages = requests[index]!.messages;
      const nudgeIndex = messages.findIndex((message) => message.role === 'user' && String(message.content).includes('Your last reply repeated'));
      const redirectIndex = messages.findIndex((message) => message.role === 'user' && String(message.content).includes('[Cloud supervisor redirect]'));
      expect(nudgeIndex).toBeGreaterThan(-1);
      expect(redirectIndex).toBeGreaterThan(nudgeIndex);
    }
    expect(result.events.some((event) => event.type === 'notice' && event.message.includes('Cloud supervision look 2'))).toBe(true);
  });

  it('ends a looping reply when the cutoff supervisor says stop', async () => {
    const repeated = 'The reply repeats this complete diagnostic sentence while drafting the next step. ';
    let requests = 0;
    const server = http.createServer((request, response) => {
      if (request.method === 'GET') { response.writeHead(200, { 'Content-Type': 'application/json' }); response.end(JSON.stringify({ data: [{ id: 'deepseek-chat' }] })); return; }
      request.resume();
      request.on('end', () => {
        requests += 1;
        response.writeHead(200, { 'Content-Type': 'text/event-stream' });
        const content = repeated.repeat(12);
        response.end(`data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
      });
    });
    const settings = enabledSettings(await listen(server), 'deepseek-chat');
    settings.directApi.provider = 'ollama';
    const runtime = new DesktopDirectProviderRuntime(settingsPort(settings), credentialPort());
    let looks = 0;

    const result = await runtime.run(
      runRequest(), isolatedProjectRoot, undefined, undefined, undefined, undefined, undefined, undefined,
      { consult: async () => { looks += 1; return { action: 'stop', instruction: 'Stop retrying this reply.' }; } },
    );

    expect(looks).toBe(1);
    expect(requests).toBe(2);
    expect(result.output).toContain('Cloud supervision stopped this turn');
  });

  it('reports missing model and credential setup without making a request', async () => {
    const settings = createDefaultSettings();
    settings.directApi.model = '';
    const runtime = new DesktopDirectProviderRuntime(settingsPort(settings), credentialPort());

    await expect(runtime.capability()).resolves.toMatchObject({
      available: false,
      provider: 'openai',
      unavailableReason: 'Set a direct API model in Settings.',
    });
  });

  it('routes direct API runs through the authenticated Universal Proxy without reading the provider key', async () => {
    const requests: Array<{ path?: string; authorization?: string; body: Record<string, unknown> }> = [];
    const server = http.createServer((request, response) => {
      let raw = '';
      request.setEncoding('utf8');
      request.on('data', (chunk) => { raw += chunk; });
      request.on('end', () => {
        requests.push({
          path: request.url,
          authorization: request.headers.authorization,
          body: JSON.parse(raw) as Record<string, unknown>,
        });
        response.writeHead(200, { 'Content-Type': 'text/event-stream' });
        response.end('event: response.completed\ndata: {"type":"response.completed","response":{"id":"resp-proxy","output":[{"type":"message","content":[{"type":"output_text","text":"Proxy ready."}]}]}}\n\n');
      });
    });
    const baseUrl = await listen(server);
    const settings = enabledSettings('https://api.openai.com/v1', 'test-model');
    const runtime = new DesktopDirectProviderRuntime(
      settingsPort(settings),
      credentialPort(),
      undefined,
      {
        resolveProxyRoute: async () => ({ baseUrl, apiKey: 'loopback-token' }),
      },
    );

    const result = await runtime.run({ ...runRequest(), route: 'proxy' }, isolatedProjectRoot);

    expect(result).toMatchObject({ status: 'completed', output: 'Proxy ready.', sessionId: 'resp-proxy' });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      path: '/v1/responses',
      authorization: 'Bearer loopback-token',
      body: { model: 'test-model', stream: true },
    });
  });

  it('streams Responses API text and records measured usage', async () => {
    const requests: Array<{ authorization?: string; body: Record<string, unknown> }> = [];
    const server = http.createServer((request, response) => {
      let raw = '';
      request.setEncoding('utf8');
      request.on('data', (chunk) => { raw += chunk; });
      request.on('end', () => {
        requests.push({
          authorization: request.headers.authorization,
          body: JSON.parse(raw) as Record<string, unknown>,
        });
        response.writeHead(200, { 'Content-Type': 'text/event-stream' });
        response.write('event: response.created\ndata: {"type":"response.created","response":{"id":"resp-1"}}\n\n');
        response.write('event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"Hel');
        response.write('lo "}\n\n');
        response.write('event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"world"}\n\n');
        response.end('event: response.completed\ndata: {"type":"response.completed","response":{"id":"resp-1","usage":{"input_tokens":12,"output_tokens":4},"output":[]}}\n\n');
      });
    });
    const baseUrl = await listen(server);
    const settings = enabledSettings(baseUrl, 'test-model');
    const runtime = new DesktopDirectProviderRuntime(
      settingsPort(settings),
      credentialPort('provider.openai', 'sk-test-secret'),
    );
    const streamed: string[] = [];

    const result = await runtime.run(runRequest(), isolatedProjectRoot, undefined, (event) => {
      if (event.type === 'text.delta') streamed.push(event.text);
    });

    expect(result).toMatchObject({
      status: 'completed',
      output: 'Hello world',
      sessionId: 'resp-1',
    });
    expect(streamed).toEqual(['Hello ', 'world']);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      authorization: 'Bearer sk-test-secret',
      body: {
        model: 'test-model',
        input: 'Inspect the project',
        stream: true,
        tool_choice: 'auto',
      },
    });
    expect(requests[0].body.tools).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'function', name: 'read_file' }),
      expect.objectContaining({ type: 'function', name: 'replace_in_file' }),
    ]));
    expect(result.events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'text.delta', text: 'Hello world' }),
        expect.objectContaining({ type: 'cost.update', inputTokens: 12, outputTokens: 4, estimateProvenance: 'measured' }),
      ]),
    );
    // A model with no known price is tagged as a paid run but gets no invented dollar amount.
    const cost = result.events.filter((event) => event.type === 'cost.update').at(-1);
    expect(cost).toMatchObject({ model: 'test-model', provider: expect.any(String) });
    expect(cost).not.toHaveProperty('amountUsd');
  });

  it('offers image generation and keeps a generated image in an image-only reply', async () => {
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScL/nwAAAABJRU5ErkJggg==', 'base64').toString('base64');
    const requests: Array<Record<string, unknown>> = [];
    const server = http.createServer((request, response) => {
      let raw = '';
      request.setEncoding('utf8');
      request.on('data', (chunk) => { raw += chunk; });
      request.on('end', () => {
        requests.push(JSON.parse(raw) as Record<string, unknown>);
        response.writeHead(200, { 'Content-Type': 'text/event-stream' });
        response.end(`event: response.completed\ndata: ${JSON.stringify({ type: 'response.completed', response: { id: 'resp-image', output: [{ id: 'ig-1', type: 'image_generation_call', status: 'completed', result: png }] } })}\n\n`);
      });
    });
    const baseUrl = await listen(server);
    const runtime = new DesktopDirectProviderRuntime(settingsPort(enabledSettings(baseUrl, 'gpt-6-astra')), credentialPort('provider.openai', 'test'));
    const result = await runtime.run(runRequest(), isolatedProjectRoot);
    expect(result).toMatchObject({ status: 'completed', output: 'Generated an image.', sessionId: 'resp-image' });
    expect(result.generatedImages).toEqual([{ name: 'Generated image 1.png', dataUrl: `data:image/png;base64,${png}` }]);
    expect(requests[0]?.tools).toEqual(expect.arrayContaining([{ type: 'image_generation', model: 'gpt-image-2.5-flare', output_format: 'png' }]));
  });

  it('streams OpenRouter Chat Completions with attribution and measured usage', async () => {
    const requests: Array<{ path?: string; authorization?: string; title?: string; body: Record<string, unknown> }> = [];
    const server = http.createServer((request, response) => {
      let raw = '';
      request.setEncoding('utf8');
      request.on('data', (chunk) => { raw += chunk; });
      request.on('end', () => {
        requests.push({
          path: request.url,
          authorization: request.headers.authorization,
          title: request.headers['x-title'] as string | undefined,
          body: JSON.parse(raw) as Record<string, unknown>,
        });
        response.writeHead(200, { 'Content-Type': 'text/event-stream' });
        response.write('data: {"choices":[{"delta":{"content":"Router "},"finish_reason":null}]}\n\n');
        response.end('data: {"choices":[{"delta":{"content":"ready."},"finish_reason":"stop"}],"usage":{"prompt_tokens":9,"completion_tokens":2}}\n\ndata: [DONE]\n\n');
      });
    });
    const baseUrl = await listen(server);
    const runtime = new DesktopDirectProviderRuntime(
      settingsPort(chatProviderSettings(baseUrl, 'openrouter', 'anthropic/claude-3.7-sonnet')),
      credentialPort('provider.openrouter', 'or-test-secret'),
    );

    const result = await runtime.run(
      runRequest(),
      isolatedProjectRoot,
      undefined,
      undefined,
      undefined,
      '# KAI project context\nRouter context.',
      [{ role: 'user', text: 'Inspect the project' }],
    );

    expect(result).toMatchObject({ status: 'completed', output: 'Router ready.' });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      path: '/v1/chat/completions',
      authorization: 'Bearer or-test-secret',
      title: 'KAI Desktop',
      body: {
        model: 'anthropic/claude-3.7-sonnet',
        stream: true,
      },
    });
    expect(requests[0].body.messages).toEqual([
      { role: 'system', content: '# KAI project context\nRouter context.' },
      { role: 'user', content: 'Inspect the project' },
    ]);
    expect(requests[0].body.tools).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'function', function: expect.objectContaining({ name: 'read_file' }) }),
    ]));
    expect(result.events).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'cost.update', inputTokens: 9, outputTokens: 2, provider: 'openrouter', model: 'anthropic/claude-3.7-sonnet' }),
    ]));
    const cost = result.events.filter((event) => event.type === 'cost.update').at(-1);
    expect(cost).toMatchObject({ amountUsd: (9 * 5 + 2 * 25) / 1_000_000 });
  });

  it('supports DeepSeek Chat Completions and ignores reasoning deltas', async () => {
    const requests: Array<{ path?: string; body: Record<string, unknown> }> = [];
    const server = http.createServer((request, response) => {
      let raw = '';
      request.setEncoding('utf8');
      request.on('data', (chunk) => { raw += chunk; });
      request.on('end', () => {
        requests.push({ path: request.url, body: JSON.parse(raw) as Record<string, unknown> });
        response.writeHead(200, { 'Content-Type': 'text/event-stream' });
        response.write('data: {"choices":[{"delta":{"reasoning_content":"hidden"},"finish_reason":null}]}\n\n');
        response.end('data: {"choices":[{"delta":{"content":"DeepSeek ready."},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
      });
    });
    const baseUrl = await listen(server);
    const runtime = new DesktopDirectProviderRuntime(
      settingsPort(chatProviderSettings(baseUrl, 'deepseek', 'deepseek-reasoner')),
      credentialPort('provider.deepseek', 'ds-test-secret'),
    );

    const result = await runtime.run(runRequest(), isolatedProjectRoot);

    expect(result).toMatchObject({ status: 'completed', output: 'DeepSeek ready.' });
    expect(requests[0]).toMatchObject({ path: '/v1/chat/completions', body: { model: 'deepseek-reasoner' } });
    expect(result).toMatchObject({
      performance: {
        timeline: {
          requestSentAt: expect.any(String),
          httpResponseReceivedAt: expect.any(String),
          firstStreamEventAt: expect.any(String),
          firstReasoningContentAt: expect.any(String),
          firstVisibleAnswerAt: expect.any(String),
          completedAt: expect.any(String),
        },
      },
    });
    expect(result.events).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'agent.lifecycle', stage: 'reasoning' }),
      expect.objectContaining({ type: 'agent.lifecycle', stage: 'writing' }),
    ]));
  });

  it('keeps the first Chat Completions request at full effort and lowers successful routine tool steps', async () => {
    await writeFile(path.join(isolatedProjectRoot, 'notes.txt'), 'Useful context.\n');
    const requests: Array<Record<string, unknown>> = [];
    const server = http.createServer((request, response) => {
      let raw = '';
      request.setEncoding('utf8');
      request.on('data', (chunk) => { raw += chunk; });
      request.on('end', () => {
        requests.push(JSON.parse(raw) as Record<string, unknown>);
        response.writeHead(200, { 'Content-Type': 'text/event-stream' });
        if (requests.length === 1) {
          const call = { index: 0, id: 'read-note', type: 'function', function: { name: 'read_file', arguments: '{"path":"notes.txt"}' } };
          response.end(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [call] }, finish_reason: 'tool_calls' }] })}\n\ndata: [DONE]\n\n`);
        } else response.end('data: {"choices":[{"delta":{"content":"Read it."},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
      });
    });
    const baseUrl = await listen(server);
    const runtime = new DesktopDirectProviderRuntime(settingsPort(chatProviderSettings(baseUrl, 'deepseek', 'deepseek-chat')), credentialPort('provider.deepseek', 'test'));
    const result = await runtime.run({ ...runRequest(), reasoning: 'low' }, isolatedProjectRoot);

    expect(result.output).toBe('Read it.');
    expect(requests).toHaveLength(2);
    // The first request asks at the model's level default (Y3), not the lowered routine effort.
    expect(requests[0]).toMatchObject({ reasoning_effort: 'medium' });
    expect(requests[1]).toMatchObject({ reasoning_effort: 'low' });
    expect(result.performance?.timeline?.firstToolCallAt).toEqual(expect.any(String));
    expect((requests[1]!.messages as Array<Record<string, unknown>>).some((message) => message.tool_call_id === 'read-note')).toBe(true);
  });

  it('asks again without the effort field when the provider refuses it, and leaves it out from then on', async () => {
    const requests: Array<Record<string, unknown>> = [];
    const server = http.createServer((request, response) => {
      let raw = '';
      request.setEncoding('utf8');
      request.on('data', (chunk) => { raw += chunk; });
      request.on('end', () => {
        const body = JSON.parse(raw) as Record<string, unknown>;
        requests.push(body);
        if ('reasoning_effort' in body) {
          response.writeHead(400, { 'Content-Type': 'application/json' });
          response.end('{"error":{"message":"Unrecognized request argument supplied: reasoning_effort"}}');
          return;
        }
        response.writeHead(200, { 'Content-Type': 'text/event-stream' });
        response.end('data: {"choices":[{"delta":{"content":"Done."},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
      });
    });
    const baseUrl = await listen(server);
    const runtime = new DesktopDirectProviderRuntime(settingsPort(chatProviderSettings(baseUrl, 'deepseek', 'deepseek-effort-refuser')), credentialPort('provider.deepseek', 'test'));
    const result = await runtime.run(runRequest(), isolatedProjectRoot);
    expect(result.output).toBe('Done.');
    expect(requests.map((body) => body.reasoning_effort)).toEqual(['medium', undefined]);
    await runtime.run(runRequest(), isolatedProjectRoot);
    expect(requests).toHaveLength(3);
    expect(requests[2]).not.toHaveProperty('reasoning_effort');
  });

  it('requires a tool call on the request after a reply that only said what it would do, then goes back to auto', async () => {
    await writeFile(path.join(isolatedProjectRoot, 'notes.txt'), 'Useful context.\n');
    const requests: Array<Record<string, unknown>> = [];
    const server = http.createServer((request, response) => {
      let raw = '';
      request.setEncoding('utf8');
      request.on('data', (chunk) => { raw += chunk; });
      request.on('end', () => {
        requests.push(JSON.parse(raw) as Record<string, unknown>);
        response.writeHead(200, { 'Content-Type': 'text/event-stream' });
        if (requests.length === 1) {
          response.end('data: {"choices":[{"delta":{"content":"I will now read notes.txt and update it."},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
        } else if (requests.length === 2) {
          const call = { index: 0, id: 'read-note', type: 'function', function: { name: 'read_file', arguments: '{"path":"notes.txt"}' } };
          response.end(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [call] }, finish_reason: 'tool_calls' }] })}\n\ndata: [DONE]\n\n`);
        } else response.end('data: {"choices":[{"delta":{"content":"Read it; nothing to change."},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
      });
    });
    const baseUrl = await listen(server);
    const runtime = new DesktopDirectProviderRuntime(settingsPort(chatProviderSettings(baseUrl, 'deepseek', 'deepseek-chat')), credentialPort('provider.deepseek', 'test'));
    await runtime.run(runRequest(), isolatedProjectRoot);
    expect(requests.map((body) => body.tool_choice)).toEqual(['auto', 'required', 'auto']);
  });

  it('falls back to auto when the provider refuses a required tool call', async () => {
    const requests: Array<Record<string, unknown>> = [];
    const server = http.createServer((request, response) => {
      let raw = '';
      request.setEncoding('utf8');
      request.on('data', (chunk) => { raw += chunk; });
      request.on('end', () => {
        const body = JSON.parse(raw) as Record<string, unknown>;
        requests.push(body);
        if (body.tool_choice === 'required') {
          response.writeHead(400, { 'Content-Type': 'application/json' });
          response.end('{"error":{"message":"tool_choice required is not supported"}}');
          return;
        }
        response.writeHead(200, { 'Content-Type': 'text/event-stream' });
        const text = requests.length === 1 ? 'I will now read notes.txt.' : 'There was nothing to do.';
        response.end(`data: ${JSON.stringify({ choices: [{ delta: { content: text }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
      });
    });
    const baseUrl = await listen(server);
    const runtime = new DesktopDirectProviderRuntime(settingsPort(chatProviderSettings(baseUrl, 'deepseek', 'deepseek-tool-choice-refuser')), credentialPort('provider.deepseek', 'test'));
    const result = await runtime.run(runRequest(), isolatedProjectRoot);
    expect(result.output).toContain('There was nothing to do.');
    expect(requests.map((body) => body.tool_choice)).toEqual(['auto', 'required', 'auto']);
  });

  it('hands a weak model\'s stalled run to the model named in Settings, once', async () => {
    const models: string[] = [];
    const server = http.createServer((request, response) => {
      let raw = '';
      request.setEncoding('utf8');
      request.on('data', (chunk) => { raw += chunk; });
      request.on('end', () => {
        const body = JSON.parse(raw) as { model: string };
        models.push(body.model);
        response.writeHead(200, { 'Content-Type': 'text/event-stream' });
        const text = body.model === 'big-model' ? 'Done: the login page is in place.' : 'I will now create the login page.';
        response.end(`data: ${JSON.stringify({ choices: [{ delta: { content: text }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
      });
    });
    const baseUrl = await listen(server);
    const settings = { ...chatProviderSettings(baseUrl, 'deepseek', 'mystery-small-model'), escalationModel: 'big-model', escalationAllowPaid: true };
    const runtime = new DesktopDirectProviderRuntime(settingsPort(settings), credentialPort('provider.deepseek', 'test'));
    const events: Array<{ type: string; message?: string }> = [];
    const result = await runtime.run(runRequest(), isolatedProjectRoot, undefined, (event) => events.push(event as never));
    expect(result.output).toContain('Done: the login page is in place.');
    expect(models.filter((model) => model === 'big-model')).toHaveLength(1);
    expect(models.filter((model) => model === 'mystery-small-model').length).toBeGreaterThan(1);
    expect(events.some((event) => event.type === 'notice' && event.message?.startsWith('Handed to big-model'))).toBe(true);
  });

  it('leaves a stalled run ended when no handoff model is set', async () => {
    const models: string[] = [];
    const server = http.createServer((request, response) => {
      let raw = '';
      request.setEncoding('utf8');
      request.on('data', (chunk) => { raw += chunk; });
      request.on('end', () => {
        models.push((JSON.parse(raw) as { model: string }).model);
        response.writeHead(200, { 'Content-Type': 'text/event-stream' });
        response.end(`data: ${JSON.stringify({ choices: [{ delta: { content: 'I will now create the login page.' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
      });
    });
    const baseUrl = await listen(server);
    const runtime = new DesktopDirectProviderRuntime(settingsPort(chatProviderSettings(baseUrl, 'deepseek', 'mystery-small-model')), credentialPort('provider.deepseek', 'test'));
    await runtime.run(runRequest(), isolatedProjectRoot);
    expect(new Set(models)).toEqual(new Set(['mystery-small-model']));
  });

  it('uses full effort after a failed routine tool step', async () => {
    const requests: Array<Record<string, unknown>> = [];
    const server = http.createServer((request, response) => {
      let raw = '';
      request.setEncoding('utf8');
      request.on('data', (chunk) => { raw += chunk; });
      request.on('end', () => {
        requests.push(JSON.parse(raw) as Record<string, unknown>);
        response.writeHead(200, { 'Content-Type': 'text/event-stream' });
        if (requests.length === 1) {
          const call = { index: 0, id: 'read-missing', type: 'function', function: { name: 'read_file', arguments: '{"path":"missing.txt"}' } };
          response.end(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [call] }, finish_reason: 'tool_calls' }] })}\n\ndata: [DONE]\n\n`);
        } else response.end('data: {"choices":[{"delta":{"content":"The file is missing."},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
      });
    });
    const baseUrl = await listen(server);
    const runtime = new DesktopDirectProviderRuntime(settingsPort(chatProviderSettings(baseUrl, 'deepseek', 'deepseek-chat')), credentialPort('provider.deepseek', 'test'));
    await runtime.run({ ...runRequest(), reasoning: 'none' }, isolatedProjectRoot);

    expect(requests).toHaveLength(2);
    expect(requests[0]).toMatchObject({ reasoning_effort: 'medium' });
    expect(requests[1]).toMatchObject({ reasoning_effort: 'medium' });
  });

  it('keeps a DeepSeek run going past its per-request tool limit instead of handing the task back', async () => {
    const requests: Array<{ messages: Array<Record<string, unknown>>; tools?: unknown[] }> = [];
    const projectRoot = await mkdtemp(path.join(tmpdir(), 'kai-deepseek-'));
    temporaryDirectories.push(projectRoot);
    await writeFile(path.join(projectRoot, 'notes.txt'), 'hello' + String.fromCharCode(10));
    const server = http.createServer((request, response) => {
      let raw = '';
      request.setEncoding('utf8');
      request.on('data', (chunk) => { raw += chunk; });
      request.on('end', () => {
        const body = JSON.parse(raw) as { messages: Array<Record<string, unknown>>; tools?: unknown[] };
        requests.push(body);
        response.writeHead(200, { 'Content-Type': 'text/event-stream' });
        // Nineteen tool rounds, then the answer: well past DeepSeek's seven per request.
        if (requests.length <= 19) {
          const call = { index: 0, id: `call_${requests.length}`, type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ path: 'notes.txt', start_line: requests.length }) } };
          response.end(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [call] } }] })}

data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}

data: [DONE]

`);
          return;
        }
        response.end(`data: {"choices":[{"delta":{"content":"All done."},"finish_reason":"stop"}]}

data: [DONE]

`);
      });
    });
    const baseUrl = await listen(server);
    const runtime = new DesktopDirectProviderRuntime(
      settingsPort(chatProviderSettings(baseUrl, 'deepseek', 'deepseek-chat')),
      credentialPort('provider.deepseek', 'ds-test-secret'),
    );

    const result = await runtime.run({ ...runRequest(), autonomy: 'full' }, projectRoot);

    expect(result).toMatchObject({ status: 'completed', output: 'All done.' });
    expect(requests).toHaveLength(20);
    // No request carries more than seven tool rounds, and every one still offers tools until the answer.
    for (const request of requests) {
      const rounds = request.messages.filter((message) => message.role === 'assistant' && Array.isArray(message.tool_calls)).length;
      expect(rounds).toBeLessThanOrEqual(7);
      expect(Array.isArray(request.tools) && request.tools.length > 0).toBe(true);
    }
    // The request after the seventh round starts fresh, with the earlier work summarised instead of replayed.
    const continued = requests[7]!.messages;
    expect(continued.some((message) => message.role === 'tool')).toBe(false);
    const summary = continued.find((message) => typeof message.content === 'string' && message.content.includes('Progress so far'));
    expect(String(summary?.content)).toContain('read_file');
    expect(String(summary?.content)).toContain('Run any remaining commands and edits yourself');
  });

  it('keeps an Anthropic-shaped run going well past 100 tool rounds instead of stopping it', async () => {
    // The shape of DeepSeek's Anthropic-style endpoint, which is the path an official DeepSeek run actually takes.
    // It used to end at a flat 100 rounds with "The provider exceeded the 100-round tool limit." mid-task.
    const requests: Array<{ tools?: unknown[] }> = [];
    const projectRoot = await mkdtemp(path.join(tmpdir(), 'kai-anthropic-'));
    temporaryDirectories.push(projectRoot);
    await writeFile(path.join(projectRoot, 'notes.txt'), 'hello' + String.fromCharCode(10));
    const server = http.createServer((request, response) => {
      let raw = '';
      request.setEncoding('utf8');
      request.on('data', (chunk) => { raw += chunk; });
      request.on('end', () => {
        const body = JSON.parse(raw) as { tools?: unknown[] };
        requests.push(body);
        response.writeHead(200, { 'Content-Type': 'text/event-stream' });
        response.write('event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":5,"output_tokens":0}}}\n\n');
        // A hundred and twenty rounds: past the old ceiling, and every call differs so repeat detection leaves it alone.
        if (requests.length <= 120) {
          response.end(`event: content_block_start\ndata: ${JSON.stringify({ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: `toolu_${requests.length}`, name: 'read_file', input: { path: 'notes.txt', start_line: requests.length } } })}

event: message_stop
data: {"type":"message_stop"}

`);
          return;
        }
        response.end(`event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"All done."}}

event: message_stop
data: {"type":"message_stop"}

`);
      });
    });
    const baseUrl = await listen(server);
    const runtime = new DesktopDirectProviderRuntime(
      settingsPort(directProviderSettings(baseUrl, 'anthropic', 'claude-sonnet-5')),
      credentialPort('provider.anthropic', 'anthropic-secret'),
    );

    const result = await runtime.run({ ...runRequest(), autonomy: 'full' }, projectRoot);

    expect(result.status).toBe('completed');
    expect(result.output).toContain('All done.');
    expect(result.error).toBeUndefined();
    expect(requests.length).toBeGreaterThan(120);
  }, 60_000);

  it('asks a run at its tool ceiling to sum up, with the tools taken away, instead of failing it', async () => {
    const requests: Array<{ tools?: unknown[]; messages: Array<Record<string, unknown>> }> = [];
    const projectRoot = await mkdtemp(path.join(tmpdir(), 'kai-ceiling-'));
    temporaryDirectories.push(projectRoot);
    await writeFile(path.join(projectRoot, 'notes.txt'), 'hello' + String.fromCharCode(10));
    const server = http.createServer((request, response) => {
      let raw = '';
      request.setEncoding('utf8');
      request.on('data', (chunk) => { raw += chunk; });
      request.on('end', () => {
        const body = JSON.parse(raw) as { tools?: unknown[]; messages: Array<Record<string, unknown>> };
        requests.push(body);
        const wrappingUp = body.messages.some((message) => typeof message.content === 'string' && message.content.includes('Stop calling tools'));
        response.writeHead(200, { 'Content-Type': 'text/event-stream' });
        response.write('event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":5,"output_tokens":0}}}\n\n');
        if (wrappingUp) {
          response.end(`event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"I changed notes.txt; the parser is still unwritten."}}

event: message_stop
data: {"type":"message_stop"}

`);
          return;
        }
        response.end(`event: content_block_start\ndata: ${JSON.stringify({ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: `toolu_${requests.length}`, name: 'read_file', input: { path: 'notes.txt', start_line: requests.length } } })}

event: message_stop
data: {"type":"message_stop"}

`);
      });
    });
    const baseUrl = await listen(server);
    const runtime = new DesktopDirectProviderRuntime(
      settingsPort(directProviderSettings(baseUrl, 'anthropic', 'claude-sonnet-5')),
      credentialPort('provider.anthropic', 'anthropic-secret'),
      undefined,
      { maxToolRounds: 3 },
    );

    const result = await runtime.run({ ...runRequest(), autonomy: 'full' }, projectRoot);

    // The work is reported rather than thrown away with an error, and the run still ends cleanly.
    expect(result.status).toBe('completed');
    expect(result.output).toContain('the parser is still unwritten');
    expect(result.error).toBeUndefined();
    // The last request has no tools at all, so the model answers in words rather than calling again.
    expect(requests.length).toBeGreaterThan(3);
    expect(requests.at(-1)?.tools ?? []).toHaveLength(0);
  });

  it.each(['runtime', 'request'] as const)('asks before a %s spend limit ends the run, once, and carries on when told to', async (limitSource) => {
    const questions: DirectApiApprovalRequest[] = [];
    const projectRoot = await mkdtemp(path.join(tmpdir(), 'kai-spend-'));
    temporaryDirectories.push(projectRoot);
    await writeFile(path.join(projectRoot, 'notes.txt'), 'hello' + String.fromCharCode(10));
    const server = http.createServer((request, response) => {
      let raw = '';
      request.setEncoding('utf8');
      request.on('data', (chunk) => { raw += chunk; });
      request.on('end', () => {
        const body = JSON.parse(raw) as { messages: Array<Record<string, unknown>> };
        const wrappingUp = body.messages.some((message) => typeof message.content === 'string' && message.content.includes('Stop calling tools'));
        response.writeHead(200, { 'Content-Type': 'text/event-stream' });
        response.write('event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":1200,"output_tokens":900}}}\n\n');
        if (wrappingUp || body.messages.length > 6) {
          response.end('event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"All done."}}\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n');
          return;
        }
        response.end(`event: content_block_start\ndata: ${JSON.stringify({ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: `toolu_${body.messages.length}`, name: 'read_file', input: { path: 'notes.txt', start_line: body.messages.length } } })}

event: message_stop
data: {"type":"message_stop"}

`);
      });
    });
    const baseUrl = await listen(server);
    const runtime = new DesktopDirectProviderRuntime(
      settingsPort(directProviderSettings(baseUrl, 'anthropic', 'claude-sonnet-5')),
      credentialPort('provider.anthropic', 'anthropic-secret'),
      undefined,
      // A limit small enough that the first usage report passes it, so the question is reached quickly.
      limitSource === 'runtime' ? { maxRunCostUsd: 0.000001 } : {},
    );

    const result = await runtime.run(
      { ...runRequest(), autonomy: 'full', ...(limitSource === 'request' ? { maxCostUsd: 0.000001 } : {}) },
      projectRoot,
      undefined,
      undefined,
      { request: async (approval) => { questions.push(approval); return true; } },
    );

    expect(result.status).toBe('completed');
    expect(result.error).toBeUndefined();
    expect(questions).toHaveLength(1);
    expect(questions[0]!.title).toContain('limit');
    expect(questions[0]!.detail).toContain('Continue');
    // The prompt the person sees is built from these. Without them the dialog offered "Deny / Allow once / Allow &
    // use full access" for a question about spending money, and the third of those lifts the limit for good.
    expect(questions[0]!.runQuestion).toEqual({ continueLabel: 'Continue', finishLabel: 'Finish' });
  }, 30_000);

  it('asks before a repeated call ends the run, and carries on when told to', async () => {
    const questions: DirectApiApprovalRequest[] = [];
    const projectRoot = await mkdtemp(path.join(tmpdir(), 'kai-repeat-'));
    temporaryDirectories.push(projectRoot);
    await writeFile(path.join(projectRoot, 'notes.txt'), 'hello' + String.fromCharCode(10));
    let calls = 0;
    const server = http.createServer((request, response) => {
      request.setEncoding('utf8');
      request.on('data', () => undefined);
      request.on('end', () => {
        calls += 1;
        response.writeHead(200, { 'Content-Type': 'text/event-stream' });
        response.write('event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":5,"output_tokens":5}}}\n\n');
        // The same call with the same arguments and the same result, five times over.
        if (calls <= 6) {
          response.end(`event: content_block_start\ndata: ${JSON.stringify({ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: `toolu_${calls}`, name: 'read_file', input: { path: 'notes.txt' } } })}

event: message_stop
data: {"type":"message_stop"}

`);
          return;
        }
        response.end('event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"All done."}}\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n');
      });
    });
    const baseUrl = await listen(server);
    const runtime = new DesktopDirectProviderRuntime(
      settingsPort(directProviderSettings(baseUrl, 'anthropic', 'claude-sonnet-5')),
      credentialPort('provider.anthropic', 'anthropic-secret'),
    );

    const result = await runtime.run(
      { ...runRequest(), autonomy: 'full' },
      projectRoot,
      undefined,
      undefined,
      { request: async (approval) => { questions.push(approval); return true; } },
    );

    expect(questions).toHaveLength(1);
    expect(questions[0]!.title).toContain('repeating');
    expect(questions[0]!.runQuestion).toEqual({ continueLabel: 'Continue', finishLabel: 'Finish' });
    // Told to carry on, so the run does rather than ending at the fifth identical call.
    expect(result.status).toBe('completed');
    expect(result.output).toContain('All done.');
  }, 30_000);

  it('wraps a limited run up with a summary when there is nobody to ask', async () => {
    const projectRoot = await mkdtemp(path.join(tmpdir(), 'kai-headless-'));
    temporaryDirectories.push(projectRoot);
    await writeFile(path.join(projectRoot, 'notes.txt'), 'hello' + String.fromCharCode(10));
    let calls = 0;
    let sawWrapUp = false;
    const server = http.createServer((request, response) => {
      let raw = '';
      request.setEncoding('utf8');
      request.on('data', (chunk) => { raw += chunk; });
      request.on('end', () => {
        calls += 1;
        const body = JSON.parse(raw) as { messages: Array<Record<string, unknown>> };
        const wrappingUp = body.messages.some((message) => typeof message.content === 'string' && message.content.includes('Stop calling tools'));
        if (wrappingUp) sawWrapUp = true;
        response.writeHead(200, { 'Content-Type': 'text/event-stream' });
        response.write('event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":5,"output_tokens":5}}}\n\n');
        if (calls <= 5) {
          response.end(`event: content_block_start\ndata: ${JSON.stringify({ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: `toolu_${calls}`, name: 'read_file', input: { path: 'notes.txt' } } })}

event: message_stop
data: {"type":"message_stop"}

`);
          return;
        }
        response.end('event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"I read notes.txt and did not get further."}}\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n');
      });
    });
    const baseUrl = await listen(server);
    const runtime = new DesktopDirectProviderRuntime(
      settingsPort(directProviderSettings(baseUrl, 'anthropic', 'claude-sonnet-5')),
      credentialPort('provider.anthropic', 'anthropic-secret'),
    );

    // No approval port: a scheduled or team run, where nobody can answer a question.
    const result = await runtime.run({ ...runRequest(), autonomy: 'full' }, projectRoot);

    expect(sawWrapUp).toBe(true);
    expect(result.status).toBe('completed');
    expect(result.error).toBeUndefined();
    expect(result.output).toContain('did not get further');
  }, 30_000);

  it('streams native Anthropic Messages with the Anthropic credential headers', async () => {
    const requests: Array<{ path?: string; apiKey?: string; version?: string; body: Record<string, unknown> }> = [];
    const server = http.createServer((request, response) => {
      let raw = '';
      request.setEncoding('utf8');
      request.on('data', (chunk) => { raw += chunk; });
      request.on('end', () => {
        requests.push({
          path: request.url,
          apiKey: request.headers['x-api-key'] as string | undefined,
          version: request.headers['anthropic-version'] as string | undefined,
          body: JSON.parse(raw) as Record<string, unknown>,
        });
        response.writeHead(200, { 'Content-Type': 'text/event-stream' });
        response.write('event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":7,"output_tokens":0}}}\n\n');
        response.end('event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Claude ready."}}\n\nevent: message_delta\ndata: {"type":"message_delta","usage":{"output_tokens":3}}\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n');
      });
    });
    const baseUrl = await listen(server);
    const settings = directProviderSettings(baseUrl, 'anthropic', 'claude-sonnet-5');
    const runtime = new DesktopDirectProviderRuntime(
      settingsPort(settings),
      credentialPort('provider.anthropic', 'anthropic-secret'),
    );

    const result = await runtime.run(runRequest(), isolatedProjectRoot, undefined, undefined, undefined, '# KAI project context\nAnthropic context.');

    expect(result).toMatchObject({ status: 'completed', output: 'Claude ready.' });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      path: '/v1/messages',
      apiKey: 'anthropic-secret',
      version: '2023-06-01',
      body: {
        model: 'claude-sonnet-5',
        system: '# KAI project context\nAnthropic context.',
        stream: true,
      },
    });
    expect(result.events).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'cost.update', inputTokens: 7, outputTokens: 3, provider: 'anthropic' }),
    ]));
  });

  it('resumes a turn that ran out of output budget instead of ending the run with nothing', async () => {
    const bodies: Record<string, unknown>[] = [];
    const server = http.createServer((request, response) => {
      let raw = '';
      request.setEncoding('utf8');
      request.on('data', (chunk) => { raw += chunk; });
      request.on('end', () => {
        bodies.push(JSON.parse(raw) as Record<string, unknown>);
        response.writeHead(200, { 'Content-Type': 'text/event-stream' });
        if (bodies.length === 1) {
          // A reasoning model that spends the whole output budget thinking: a thinking block, no visible text and no
          // tool call. This is the shape that used to end the run as "the provider returned no output".
          response.end('event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":""}}\n\nevent: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"Weighing the options."}}\n\nevent: message_delta\ndata: {"type":"message_delta","usage":{"output_tokens":20},"delta":{"stop_reason":"max_tokens"}}\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n');
          return;
        }
        response.end('event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Carried on and finished."}}\n\nevent: message_delta\ndata: {"type":"message_delta","usage":{"output_tokens":5},"delta":{"stop_reason":"end_turn"}}\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n');
      });
    });
    const baseUrl = await listen(server);
    const runtime = new DesktopDirectProviderRuntime(
      settingsPort(directProviderSettings(baseUrl, 'anthropic', 'claude-sonnet-5')),
      credentialPort('provider.anthropic', 'anthropic-secret'),
    );

    const result = await runtime.run(runRequest(), isolatedProjectRoot);

    expect(result).toMatchObject({ status: 'completed', output: 'Carried on and finished.' });
    expect(bodies).toHaveLength(2);
    expect(bodies[0]!.max_tokens).toBe(32_768);
  });

  it('asks for the smaller output budget when the endpoint refuses the larger one', () => {
    expect(outputBudgetRejected('Provider request failed (400): max_tokens is too large')).toBe(true);
    expect(outputBudgetRejected('Provider request failed (400): invalid model')).toBe(false);
    expect(outputBudgetRejected(undefined)).toBe(false);
  });

  it('streams native Gemini generative AI responses with the Google credential header', async () => {
    const requests: Array<{ path?: string; apiKey?: string; body: Record<string, unknown> }> = [];
    const server = http.createServer((request, response) => {
      let raw = '';
      request.setEncoding('utf8');
      request.on('data', (chunk) => { raw += chunk; });
      request.on('end', () => {
        requests.push({
          path: request.url,
          apiKey: request.headers['x-goog-api-key'] as string | undefined,
          body: JSON.parse(raw) as Record<string, unknown>,
        });
        response.writeHead(200, { 'Content-Type': 'text/event-stream' });
        response.end('data: {"candidates":[{"content":{"parts":[{"text":"Gemini ready."}],"role":"model"},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":5,"candidatesTokenCount":2,"totalTokenCount":7}}\n\n');
      });
    });
    const baseUrl = await listen(server);
    const settings = directProviderSettings(baseUrl, 'google', 'gemini-3.8-flash');
    const runtime = new DesktopDirectProviderRuntime(
      settingsPort(settings),
      credentialPort('provider.google', 'google-secret'),
    );

    const result = await runtime.run(runRequest(), isolatedProjectRoot);

    expect(result).toMatchObject({ status: 'completed', output: 'Gemini ready.' });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      path: '/v1/models/gemini-3.8-flash:streamGenerateContent?alt=sse',
      apiKey: 'google-secret',
      body: { contents: [{ role: 'user', parts: [{ text: 'Inspect the project' }] }] },
    });
    expect(result.events).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'cost.update', inputTokens: 5, outputTokens: 2, provider: 'google' }),
    ]));
  });

  it('cancels an in-flight Chat Completions stream', async () => {
    const server = http.createServer((_request, response) => {
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.write('data: {"choices":[{"delta":{"content":"working"}}]}\n\n');
      const timer = setInterval(() => response.write(': keep-alive\n\n'), 100);
      response.on('close', () => clearInterval(timer));
    });
    const baseUrl = await listen(server);
    const runtime = new DesktopDirectProviderRuntime(
      settingsPort(chatProviderSettings(baseUrl, 'openrouter', 'openai/gpt-4o-mini')),
      credentialPort('provider.openrouter', 'or-test-secret'),
    );

    const pending = runtime.run(runRequest(), isolatedProjectRoot);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(runtime.cancel('conv-direct')).toBe(true);

    // A run the person stopped is not an error: it still did not complete, but nothing went wrong, and reporting it
    // as one put a red "run cancelled" box in the transcript for something they had just done deliberately.
    const outcome = await pending;
    expect(outcome.status).toBe('failed');
    expect(outcome.error).toBeUndefined();
    expect(outcome.events).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'agent.lifecycle', status: 'cancelled' }),
    ]));
  });

  it('executes fragmented Chat Completions tool calls and returns durable results', async () => {
    const projectRoot = await mkdtemp(path.join(tmpdir(), 'kai-chat-tools-'));
    temporaryDirectories.push(projectRoot);
    await writeFile(path.join(projectRoot, 'router.txt'), 'openrouter tool result\n', 'utf8');
    const bodies: Record<string, unknown>[] = [];
    let count = 0;
    const server = http.createServer((request, response) => {
      let raw = '';
      request.setEncoding('utf8');
      request.on('data', (chunk) => { raw += chunk; });
      request.on('end', () => {
        count += 1;
        bodies.push(JSON.parse(raw) as Record<string, unknown>);
        response.writeHead(200, { 'Content-Type': 'text/event-stream' });
        if (count === 1) {
          response.write('data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_router","type":"function","function":{"name":"read_file","arguments":"{\\"path\\":\\"router"}}]}}]}\n\n');
          response.write('data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":".txt\\"}"}}]}}]}\n\n');
          response.end('data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\ndata: [DONE]\n\n');
          return;
        }
        response.write('data: {"choices":[{"delta":{"content":"OpenRouter tools."},"finish_reason":"stop"}]}\n\n');
        response.end('data: {"choices":[],"usage":{"prompt_tokens":4,"completion_tokens":3}}\n\ndata: [DONE]\n\n');
      });
    });
    const baseUrl = await listen(server);
    const runtime = new DesktopDirectProviderRuntime(
      settingsPort(chatProviderSettings(baseUrl, 'openrouter', 'deepseek/deepseek-chat')),
      credentialPort('provider.openrouter', 'or-test-secret'),
    );

    const result = await runtime.run(runRequest(), projectRoot);

    expect(result).toMatchObject({ status: 'completed', output: 'OpenRouter tools.' });
    expect(bodies).toHaveLength(2);
    const followUp = bodies[1].messages as Array<Record<string, unknown>>;
    expect(followUp).toEqual(expect.arrayContaining([
      expect.objectContaining({ role: 'assistant', tool_calls: [expect.objectContaining({ id: 'call_router' })] }),
      expect.objectContaining({ role: 'tool', tool_call_id: 'call_router', content: expect.stringContaining('openrouter tool result') }),
    ]));
  });

  it('prepends collected project context to the provider input', async () => {
    let body: Record<string, unknown> | undefined;
    const server = http.createServer((request, response) => {
      let raw = '';
      request.setEncoding('utf8');
      request.on('data', (chunk) => { raw += chunk; });
      request.on('end', () => {
        body = JSON.parse(raw) as Record<string, unknown>;
        response.writeHead(200, { 'Content-Type': 'text/event-stream' });
        response.end('event: response.completed\ndata: {"type":"response.completed","response":{"id":"resp-context","output":[{"type":"message","content":[{"type":"output_text","text":"Context received."}]}]}}\n\n');
      });
    });
    const baseUrl = await listen(server);
    const runtime = new DesktopDirectProviderRuntime(
      settingsPort(enabledSettings(baseUrl, 'test-model')),
      credentialPort('provider.openai', 'sk-test-secret'),
    );

    const result = await runtime.run(
      runRequest(),
      isolatedProjectRoot,
      undefined,
      undefined,
      undefined,
      '# KAI project context\nFollow the project rules.',
    );

    expect(result).toMatchObject({ status: 'completed', output: 'Context received.' });
    expect(body?.input).toContain('Follow the project rules.');
    expect(body?.input).toContain('User request:\nInspect the project');
  });

  it('continues through previous_response_id and surfaces provider errors', async () => {
    const bodies: Record<string, unknown>[] = [];
    let requestCount = 0;
    const server = http.createServer((request, response) => {
      let raw = '';
      request.setEncoding('utf8');
      request.on('data', (chunk) => { raw += chunk; });
      request.on('end', () => {
        requestCount += 1;
        bodies.push(JSON.parse(raw) as Record<string, unknown>);
        if (requestCount === 1) {
          response.writeHead(200, { 'Content-Type': 'text/event-stream' });
          response.end('event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"first"}\n\nevent: response.completed\ndata: {"type":"response.completed","response":{"id":"resp-parent","usage":{"input_tokens":1,"output_tokens":1}}}\n\n');
          return;
        }
        response.writeHead(429, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ error: { message: 'Rate limit reached' } }));
      });
    });
    const baseUrl = await listen(server);
    const runtime = new DesktopDirectProviderRuntime(
      settingsPort(enabledSettings(baseUrl, 'test-model')),
      credentialPort('provider.openai', 'sk-test-secret'),
      undefined,
      { retryBaseDelayMs: 1 },
    );

    await expect(runtime.run(runRequest(), isolatedProjectRoot, undefined)).resolves.toMatchObject({ status: 'completed', sessionId: 'resp-parent' });
    const failed = await runtime.run(runRequest(), isolatedProjectRoot, 'resp-parent');

    expect(failed.status).toBe('failed');
    expect(failed.error).toContain('429');
    expect(failed.error).toContain('Rate limit reached');
    expect(bodies).toHaveLength(4);
    expect(bodies[1]).toMatchObject({ previous_response_id: 'resp-parent' });
  });

  it('retries a rate-limited provider request and persists retry evidence', async () => {
    let requestCount = 0;
    const server = http.createServer((_request, response) => {
      requestCount += 1;
      if (requestCount === 1) {
        response.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': '0' });
        response.end(JSON.stringify({ error: { message: 'Slow down' } }));
        return;
      }
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.end('event: response.completed\ndata: {"type":"response.completed","response":{"id":"resp-retry","output":[{"type":"message","content":[{"type":"output_text","text":"Recovered."}]}]}}\n\n');
    });
    const baseUrl = await listen(server);
    const runtime = new DesktopDirectProviderRuntime(
      settingsPort(enabledSettings(baseUrl, 'test-model')),
      credentialPort('provider.openai', 'sk-test-secret'),
      undefined,
      { retryBaseDelayMs: 1 },
    );
    const events: Array<Record<string, unknown>> = [];

    const result = await runtime.run(runRequest(), isolatedProjectRoot, undefined, (event) => events.push(event as Record<string, unknown>));

    expect(result).toMatchObject({ status: 'completed', output: 'Recovered.', sessionId: 'resp-retry' });
    expect(requestCount).toBe(2);
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({
        type: 'agent.lifecycle',
        detail: expect.stringContaining('returned 429'),
      }),
    ]));
  });

  it('executes a bounded provider tool call and sends its durable result back', async () => {
    const projectRoot = await mkdtemp(path.join(tmpdir(), 'kai-direct-tools-'));
    temporaryDirectories.push(projectRoot);
    await writeFile(path.join(projectRoot, 'hello.txt'), 'hello from the project\n', 'utf8');
    const bodies: Record<string, unknown>[] = [];
    let requestCount = 0;
    const server = http.createServer((request, response) => {
      let raw = '';
      request.setEncoding('utf8');
      request.on('data', (chunk) => { raw += chunk; });
      request.on('end', () => {
        requestCount += 1;
        bodies.push(JSON.parse(raw) as Record<string, unknown>);
        response.writeHead(200, { 'Content-Type': 'text/event-stream' });
        if (requestCount === 1) {
          response.end('event: response.completed\ndata: {"type":"response.completed","response":{"id":"resp-tool-parent","usage":{"input_tokens":2,"output_tokens":3},"output":[{"type":"function_call","id":"fc_1","call_id":"call_1","name":"read_file","arguments":"{\\"path\\":\\"hello.txt\\"}"}]}}\n\n');
          return;
        }
        response.write('event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"The file says hello."}\n\n');
        response.end('event: response.completed\ndata: {"type":"response.completed","response":{"id":"resp-tool-final","usage":{"input_tokens":4,"output_tokens":5},"output":[]}}\n\n');
      });
    });
    const baseUrl = await listen(server);
    const runtime = new DesktopDirectProviderRuntime(
      settingsPort(enabledSettings(baseUrl, 'test-model')),
      credentialPort('provider.openai', 'sk-test-secret'),
    );
    const events: Array<Record<string, unknown>> = [];

    const result = await runtime.run(runRequest(), projectRoot, undefined, (event) => events.push(event as Record<string, unknown>));

    expect(result).toMatchObject({ status: 'completed', output: 'The file says hello.', sessionId: 'resp-tool-final' });
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).toMatchObject({ previous_response_id: 'resp-tool-parent' });
    expect(bodies[1].input).toEqual([
      expect.objectContaining({ type: 'function_call_output', call_id: 'call_1' }),
    ]);
    expect(JSON.stringify(bodies[1].input)).toContain('hello from the project');
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'tool.call', name: 'read_file', status: 'completed' }),
    ]));
  });

  it('requires approval before editing and then applies the change', async () => {
    const projectRoot = await mkdtemp(path.join(tmpdir(), 'kai-direct-edit-'));
    temporaryDirectories.push(projectRoot);
    const target = path.join(projectRoot, 'index.ts');
    await writeFile(target, 'export const value = 1;\n', 'utf8');
    let requestCount = 0;
    const server = http.createServer((_request, response) => {
      requestCount += 1;
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (requestCount === 1) {
        response.end('event: response.completed\ndata: {"type":"response.completed","response":{"id":"resp-edit-1","output":[{"type":"function_call","id":"fc_edit","call_id":"call_edit","name":"replace_in_file","arguments":"{\\"path\\":\\"index.ts\\",\\"old_text\\":\\"value = 1\\",\\"new_text\\":\\"value = 2\\"}"}]}}\n\n');
        return;
      }
      response.end('event: response.completed\ndata: {"type":"response.completed","response":{"id":"resp-edit-2","output":[{"type":"message","content":[{"type":"output_text","text":"Updated the value."}]}]}}\n\n');
    });
    const baseUrl = await listen(server);
    const runtime = new DesktopDirectProviderRuntime(
      settingsPort(enabledSettings(baseUrl, 'test-model')),
      credentialPort('provider.openai', 'sk-test-secret'),
    );
    const approvals: string[] = [];

    const result = await runtime.run(runRequest(), projectRoot, undefined, undefined, {
      request: async (approval) => {
        approvals.push(approval.tool);
        return true;
      },
    });

    expect(result).toMatchObject({ status: 'completed', output: 'Updated the value.' });
    expect(approvals).toEqual(['replace_in_file']);
    await expect(readText(target)).resolves.toBe('export const value = 2;\n');
  });

  it('requires approval before running a command and returns its output to the provider', async () => {
    const projectRoot = await mkdtemp(path.join(tmpdir(), 'kai-direct-command-'));
    temporaryDirectories.push(projectRoot);
    const command = nodeCommand("process.stdout.write('command-ok')");
    const bodies: Record<string, unknown>[] = [];
    let requestCount = 0;
    const server = http.createServer((request, response) => {
      let raw = '';
      request.setEncoding('utf8');
      request.on('data', (chunk) => { raw += chunk; });
      request.on('end', () => {
        requestCount += 1;
        bodies.push(JSON.parse(raw) as Record<string, unknown>);
        response.writeHead(200, { 'Content-Type': 'text/event-stream' });
        if (requestCount === 1) {
          const call = {
            type: 'function_call',
            id: 'fc_command',
            call_id: 'call_command',
            name: 'run_command',
            arguments: JSON.stringify({ command }),
          };
          response.end(`event: response.completed\ndata: ${JSON.stringify({ type: 'response.completed', response: { id: 'resp-command-1', output: [call] } })}\n\n`);
          return;
        }
        response.end('event: response.completed\ndata: {"type":"response.completed","response":{"id":"resp-command-2","output":[{"type":"message","content":[{"type":"output_text","text":"Command completed."}]}]}}\n\n');
      });
    });
    const baseUrl = await listen(server);
    const runtime = new DesktopDirectProviderRuntime(
      settingsPort(enabledSettings(baseUrl, 'test-model')),
      credentialPort('provider.openai', 'sk-test-secret'),
    );
    const approvals: string[] = [];

    const result = await runtime.run(runRequest(), projectRoot, undefined, undefined, {
      request: async (approval) => {
        approvals.push(approval.tool);
        return true;
      },
    });

    expect(result).toMatchObject({ status: 'completed', output: 'Command completed.' });
    expect(approvals).toEqual(['run_command']);
    expect(bodies).toHaveLength(2);
    expect(JSON.stringify(bodies[1].input)).toContain('command-ok');
  });

  describe('publishing commands', () => {
    async function runFullControl(command: string, approve: boolean, autonomy: 'full' | 'custom' = 'full', askBeforePublish = false, runOnItsOwn = false, settleReason = 'Refused automatically.', git: { canCommit?: boolean; canPush?: boolean } = {}) {
      const projectRoot = await mkdtemp(path.join(tmpdir(), 'kai-direct-publish-'));
      temporaryDirectories.push(projectRoot);
      const bodies: Record<string, unknown>[] = [];
      let requestCount = 0;
      const server = http.createServer((request, response) => {
        let raw = '';
        request.setEncoding('utf8');
        request.on('data', (chunk) => { raw += chunk; });
        request.on('end', () => {
          requestCount += 1;
          bodies.push(JSON.parse(raw) as Record<string, unknown>);
          response.writeHead(200, { 'Content-Type': 'text/event-stream' });
          if (requestCount === 1) {
            const call = { type: 'function_call', id: 'fc_1', call_id: 'call_1', name: 'run_command', arguments: JSON.stringify({ command }) };
            response.end(`event: response.completed\ndata: ${JSON.stringify({ type: 'response.completed', response: { id: 'r1', output: [call] } })}\n\n`);
            return;
          }
          response.end('event: response.completed\ndata: {"type":"response.completed","response":{"id":"r2","output":[{"type":"message","content":[{"type":"output_text","text":"Done."}]}]}}\n\n');
        });
      });
      const baseUrl = await listen(server);
      const runtime = new DesktopDirectProviderRuntime(
        settingsPort(enabledSettings(baseUrl, 'test-model')),
        credentialPort('provider.openai', 'sk-test-secret'),
      );
      const asked: Array<{ tool: string; title: string; always?: boolean }> = [];
      const result = await runtime.run({ ...runRequest(), autonomy, ...(askBeforePublish ? { askBeforePublish } : {}), ...(runOnItsOwn ? { runOnItsOwn: true } : {}), ...git }, projectRoot, undefined, undefined, {
        ...(runOnItsOwn ? { settle: async () => ({ approved: false, reason: settleReason }) } : {}),
        request: async (approval) => {
          asked.push({ tool: approval.tool, title: approval.title, ...(approval.always ? { always: true } : {}) });
          return approve;
        },
      }, undefined, undefined, { shellCommand: true });
      return { asked, followUp: JSON.stringify(bodies[1]?.input), events: result.events };
    }

    it('runs an ordinary command without asking', async () => {
      const { asked, followUp } = await runFullControl(nodeCommand("process.stdout.write('plain-ok')"), true);
      expect(asked).toEqual([]);
      expect(followUp).toContain('plain-ok');
    });

    it.each([
      'git push origin main',
      'git -C repo push --force-with-lease',
      'gh pr create --title x --body y',
      'npm publish',
    ])('runs "%s" without asking when the user chose Full access', async (command) => {
      const { asked } = await runFullControl(command, false);
      expect(asked).toEqual([]);
    // npm startup and local package validation can exceed Vitest's 5-second default on busy Windows workers.
    }, 30_000);

    it('asks before a push in a run that carries itself on, even with Full access, and every time', async () => {
      const { asked, followUp } = await runFullControl('git push origin main', false, 'full', true);
      expect(asked).toEqual([{ tool: 'run_command', title: 'Publish work off this machine?', always: true }]);
      expect(followUp).toContain('The user denied this project change.');
    }, 30_000);

    it('still runs ordinary commands without asking in such a run', async () => {
      const { asked } = await runFullControl(nodeCommand("process.stdout.write('plain-ok')"), false, 'full', true);
      expect(asked).toEqual([]);
    });

    it('settles an unattended refusal before emitting an approval event outside Crew', async () => {
      const { asked, events, followUp } = await runFullControl('git push origin main', false, 'full', true, true);
      expect(asked).toEqual([]);
      expect(events.some((event) => event.type === 'approval.request')).toBe(false);
      expect(followUp).toContain('Refused automatically.');
    });

    it('runs the plain push a run on its own may make, without asking or settling', async () => {
      // canPush, set from the person's toggle and the project's remote: the one publishing exception.
      const { asked, followUp, events } = await runFullControl('git push origin main', false, 'full', true, true, 'Refused automatically.', { canPush: true });
      expect(asked).toEqual([]);
      expect(events.some((event) => event.type === 'approval.request')).toBe(false);
      expect(followUp).not.toContain('denied');
      expect(followUp).not.toContain('Refused automatically.');
    }, 30_000);

    it('runs the plain commit a run on its own may make, without asking', async () => {
      const { asked, followUp } = await runFullControl('git commit -m "Ledger page"', false, 'full', true, true, 'Refused automatically.', { canCommit: true });
      expect(asked).toEqual([]);
      expect(followUp).not.toContain('denied');
      expect(followUp).not.toContain('Refused automatically.');
    }, 30_000);

    it('still refuses a commit or push a run on its own was not admitted to', async () => {
      // canCommit alone does not admit a push, and neither admits the force or delete forms.
      const push = await runFullControl('git push origin main', false, 'full', true, true, 'Refused automatically.', { canCommit: true });
      expect(push.followUp).toContain('Refused automatically.');
      const forced = await runFullControl('git push --force', false, 'full', true, true, 'Refused automatically.', { canCommit: true, canPush: true });
      expect(forced.followUp).toContain('Refused automatically.');
    }, 30_000);

    it('tells a refused run that only this action was refused, that other commands still work, and never doubles the full stop', async () => {
      // The real reason a run-on-its-own refusal carries: it already ends in a full stop, and the refusal used to
      // add a second one and say nothing about the tools that still work.
      const { followUp } = await runFullControl(
        'git update-index --assume-unchanged a.js',
        false,
        'full',
        true,
        true,
        'Refused: git update-index can hide or drop changes: only `git update-index --refresh` is allowed. This action can destroy data..',
      );
      expect(followUp).toContain('Not allowed: Refused: git update-index can hide or drop changes: only `git update-index --refresh` is allowed. This action can destroy data. Only this one action was refused');
      expect(followUp).not.toContain('destroy data..');
      expect(followUp).toMatch(/every other tool and command still works/);
      expect(followUp).not.toContain('Do not try it again');
    }, 30_000);

    it.each([
      'git push origin main',
      'git -C repo push --force-with-lease',
      'gh pr create --title x --body y',
      'npm publish',
    ])('still asks before "%s" under custom permissions and does not run it when denied', async (command) => {
      const { asked, followUp } = await runFullControl(command, false, 'custom');
      expect(asked).toEqual([{ tool: 'run_command', title: 'Publish work off this machine?' }]);
      expect(followUp).toContain('The user denied this project change.');
    });
  });

  it('cancels an in-flight provider stream', async () => {
    const server = http.createServer((_request, response) => {
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.write('event: response.created\ndata: {"type":"response.created","response":{"id":"resp-slow"}}\n\n');
      const timer = setInterval(() => response.write(': keep-alive\n\n'), 100);
      response.on('close', () => clearInterval(timer));
    });
    const baseUrl = await listen(server);
    const runtime = new DesktopDirectProviderRuntime(
      settingsPort(enabledSettings(baseUrl, 'test-model')),
      credentialPort('provider.openai', 'sk-test-secret'),
    );

    const pending = runtime.run(runRequest(), isolatedProjectRoot);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(runtime.cancel('conv-direct')).toBe(true);

    // Same as the chat path: stopped, not broken.
    const outcome = await pending;
    expect(outcome.status).toBe('failed');
    expect(outcome.error).toBeUndefined();
    expect(outcome.events).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'agent.lifecycle', status: 'cancelled' }),
    ]));
  });

  it('asks the user through ask_user and feeds the chosen option back as the tool result', async () => {
    const requests: Array<{ messages: Array<Record<string, unknown>> }> = [];
    const server = http.createServer((request, response) => {
      let raw = '';
      request.setEncoding('utf8');
      request.on('data', (chunk) => { raw += chunk; });
      request.on('end', () => {
        const body = JSON.parse(raw) as { messages: Array<Record<string, unknown>> };
        requests.push(body);
        response.writeHead(200, { 'Content-Type': 'text/event-stream' });
        if (requests.length === 1) {
          response.end(`event: content_block_start\ndata: ${JSON.stringify({ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'toolu_ask', name: 'ask_user', input: { question: 'Which branch should I use?', context: 'The change is ready; main publishes it now, while release holds it for the next batch.', options: ['main', 'release'] } } })}

event: message_stop
data: {"type":"message_stop"}

`);
          return;
        }
        response.end('event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Using main, as chosen."}}\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n');
      });
    });
    const baseUrl = await listen(server);
    const runtime = new DesktopDirectProviderRuntime(
      settingsPort(directProviderSettings(baseUrl, 'anthropic', 'claude-sonnet-5')),
      credentialPort('provider.anthropic', 'anthropic-secret'),
    );
    const approvalRequests: DirectApiApprovalRequest[] = [];
    const approvals = {
      request: async () => false,
      requestChoice: async (approval: DirectApiApprovalRequest) => {
        approvalRequests.push(approval);
        return 'main';
      },
    };

    const result = await runtime.run(runRequest(), isolatedProjectRoot, undefined, undefined, approvals);

    expect(result.status).toBe('completed');
    expect(result.output).toContain('Using main, as chosen.');
    expect(approvalRequests).toEqual([
      expect.objectContaining({ title: 'Which branch should I use?', detail: 'The change is ready; main publishes it now, while release holds it for the next batch.', options: ['main', 'release'] }),
    ]);
    const followUp = requests[1]!.messages;
    const toolResult = followUp.find((message) =>
      message.role === 'user'
      && Array.isArray(message.content)
      && (message.content as Array<Record<string, unknown>>).some((block) => block.type === 'tool_result'));
    expect(JSON.stringify(toolResult)).toContain('main');
  });

  it('asks the user through ask_user and reports it clearly when nobody is there to answer', async () => {
    let calls = 0;
    const server = http.createServer((request, response) => {
      let raw = '';
      request.setEncoding('utf8');
      request.on('data', (chunk) => { raw += chunk; });
      request.on('end', () => {
        calls += 1;
        response.writeHead(200, { 'Content-Type': 'text/event-stream' });
        if (calls === 1) {
          response.end(`event: content_block_start\ndata: ${JSON.stringify({ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'toolu_ask', name: 'ask_user', input: { question: 'Continue?', options: ['Yes', 'No'] } } })}

event: message_stop
data: {"type":"message_stop"}

`);
          return;
        }
        response.end('event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Nobody answered, so I stopped here."}}\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n');
      });
    });
    const baseUrl = await listen(server);
    const runtime = new DesktopDirectProviderRuntime(
      settingsPort(directProviderSettings(baseUrl, 'anthropic', 'claude-sonnet-5')),
      credentialPort('provider.anthropic', 'anthropic-secret'),
    );

    // No approvals port at all: the same as a scheduled or unattended run.
    const result = await runtime.run(runRequest(), isolatedProjectRoot);

    expect(result.status).toBe('completed');
    expect(result.output).toContain('Nobody answered, so I stopped here.');
    expect(result.events).toEqual(expect.arrayContaining([
      expect.objectContaining({
        type: 'tool.call',
        name: 'ask_user',
        status: 'failed',
        output: expect.objectContaining({ error: expect.stringContaining('Nobody answered') }),
      }),
    ]));
  });

  it('hands a question to explore and returns only its answer to the main run', async () => {
    const requests: Array<{ tools?: Array<{ name: string }>; messages: Array<Record<string, unknown>> }> = [];
    const server = http.createServer((request, response) => {
      let raw = '';
      request.setEncoding('utf8');
      request.on('data', (chunk) => { raw += chunk; });
      request.on('end', () => {
        const body = JSON.parse(raw) as { tools?: Array<{ name: string }>; messages: Array<Record<string, unknown>> };
        requests.push(body);
        response.writeHead(200, { 'Content-Type': 'text/event-stream' });
        const toolNames = (body.tools ?? []).map((tool) => tool.name);
        const isExploreSubRun = toolNames.length > 0 && toolNames.every((name) => ['view_image', 'read_file', 'outline_file', 'search_files', 'find_definition', 'find_usages', 'list_files'].includes(name));
        if (requests.length === 1) {
          // The main run's first turn: it hands the question off instead of reading files itself.
          response.end(`event: content_block_start\ndata: ${JSON.stringify({ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'toolu_explore', name: 'explore', input: { question: 'How does login work?' } } })}

event: message_stop
data: {"type":"message_stop"}

`);
          return;
        }
        if (isExploreSubRun) {
          response.end('event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Login uses JWT in auth.ts."}}\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n');
          return;
        }
        // The main run's second turn, now holding the helper's answer as the tool result.
        response.end('event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Done: login uses JWT."}}\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n');
      });
    });
    const baseUrl = await listen(server);
    const runtime = new DesktopDirectProviderRuntime(
      settingsPort(directProviderSettings(baseUrl, 'anthropic', 'claude-sonnet-5')),
      credentialPort('provider.anthropic', 'anthropic-secret'),
    );

    const result = await runtime.run(runRequest(), isolatedProjectRoot);

    expect(result.status).toBe('completed');
    expect(result.output).toContain('Done: login uses JWT.');
    expect(requests).toHaveLength(3);
    // The helper was offered only the read-only tools, never the full project tool set.
    expect(requests[1]!.tools).toHaveLength(7);
    expect(JSON.stringify(requests[1]!.tools)).toContain('outline_file');
    expect(JSON.stringify(requests[1]!.tools)).not.toContain('replace_in_file');
    expect(JSON.stringify(requests[1]!.messages)).toContain('How does login work?');
    // Its answer, not its (nonexistent, in this test) intermediate reads, is what reaches the main run.
    expect(JSON.stringify(requests[2]!.messages)).toContain('Login uses JWT in auth.ts.');
    // Carries the call's own id, so the composer can count it as a sub-agent rather than an ordinary tool call.
    expect(result.events).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'tool.call', name: 'explore', status: 'started', callId: 'toolu_explore' }),
      expect.objectContaining({ type: 'tool.call', name: 'explore', status: 'completed', callId: 'toolu_explore' }),
    ]));
  });

  describe('helpers that write code', () => {
    const stop = '\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n';
    const toolUse = (index: number, id: string, name: string, input: unknown): string =>
      `event: content_block_start\ndata: ${JSON.stringify({ type: 'content_block_start', index, content_block: { type: 'tool_use', id, name, input } })}\n\n`;
    const text = (value: string): string =>
      `event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: value } })}${stop}`;

    /** A provider that plays the main run and its writing helpers: the helpers are told apart by the tools they are offered. */
    async function provider(mainCalls: Array<Record<string, unknown>>): Promise<{ baseUrl: string; bodies: Array<{ tools?: Array<{ name: string }>; messages: unknown[] }> }> {
      const bodies: Array<{ tools?: Array<{ name: string }>; messages: unknown[] }> = [];
      const server = http.createServer((request, response) => {
        let raw = '';
        request.setEncoding('utf8');
        request.on('data', (chunk) => { raw += chunk; });
        request.on('end', () => {
          const body = JSON.parse(raw) as { tools?: Array<{ name: string }>; messages: unknown[] };
          bodies.push(body);
          const names = (body.tools ?? []).map((tool) => tool.name);
          const answered = JSON.stringify(body.messages).includes('tool_result');
          response.writeHead(200, { 'Content-Type': 'text/event-stream' });
          if (names.includes('task')) {
            // The main run: ask for the helpers first, then sum up once their results are back.
            response.end(answered ? text('All done.') : mainCalls.map((input, index) => toolUse(index, `toolu_${index}`, 'task', input)).join('') + stop.trimStart());
            return;
          }
          // A writing helper: create the one file its task names, then report.
          const file = /FILE:([\w.-]+)/.exec(JSON.stringify(body.messages))?.[1];
          response.end(answered || !file ? text('Created the file.') : toolUse(0, 'toolu_write', 'create_file', { path: file, content: `made by ${file}` }) + stop.trimStart());
        });
      });
      return { baseUrl: await listen(server), bodies };
    }

    it('refuses a writing helper while edits are approved one by one, and says why', async () => {
      const { baseUrl, bodies } = await provider([{ prompt: 'FILE:a.txt', write: true }]);
      const runtime = new DesktopDirectProviderRuntime(settingsPort(directProviderSettings(baseUrl, 'anthropic', 'claude-sonnet-5')), credentialPort('provider.anthropic', 'anthropic-secret'));

      const result = await runtime.run(runRequest(), isolatedProjectRoot);

      expect(result.status).toBe('completed');
      // Only the main run's two turns: no helper was started.
      expect(bodies).toHaveLength(2);
      expect(JSON.stringify(bodies[1]!.messages)).toContain('needs Auto-edit or Full access');
      await expect(readText(path.join(isolatedProjectRoot, 'a.txt'))).rejects.toThrow();
    });

    it('lets one writing helper create a file, with only the tools a writer should have', async () => {
      const { baseUrl, bodies } = await provider([{ prompt: 'FILE:a.txt', write: true }]);
      const runtime = new DesktopDirectProviderRuntime(settingsPort(directProviderSettings(baseUrl, 'anthropic', 'claude-sonnet-5')), credentialPort('provider.anthropic', 'anthropic-secret'));

      const result = await runtime.run({ ...runRequest(), autonomy: 'autoEdit' }, isolatedProjectRoot);

      expect(result.status).toBe('completed');
      await expect(readText(path.join(isolatedProjectRoot, 'a.txt'))).resolves.toBe('made by a.txt');
      const helperTools = bodies.find((body) => !(body.tools ?? []).some((tool) => tool.name === 'task'))?.tools?.map((tool) => tool.name) ?? [];
      expect(helperTools).toContain('create_file');
      for (const forbidden of ['run_command', 'task', 'explore', 'ask_user', 'delete_file']) expect(helperTools).not.toContain(forbidden);
    });

    it('runs two writing helpers one after the other when the project has no git history, and tells the model', async () => {
      const { baseUrl, bodies } = await provider([{ prompt: 'FILE:a.txt', write: true }, { prompt: 'FILE:b.txt', write: true }]);
      const runtime = new DesktopDirectProviderRuntime(settingsPort(directProviderSettings(baseUrl, 'anthropic', 'claude-sonnet-5')), credentialPort('provider.anthropic', 'anthropic-secret'));

      const result = await runtime.run({ ...runRequest(), autonomy: 'autoEdit' }, isolatedProjectRoot);

      expect(result.status).toBe('completed');
      await expect(readText(path.join(isolatedProjectRoot, 'a.txt'))).resolves.toBe('made by a.txt');
      await expect(readText(path.join(isolatedProjectRoot, 'b.txt'))).resolves.toBe('made by b.txt');
      const final = JSON.stringify(bodies.at(-1)!.messages);
      expect(final).toContain('one after another');
      expect(result.events.filter((event) => event.type === 'tool.call' && event.name === 'task' && event.status === 'completed')).toHaveLength(2);
    });
  });

  describe('the composer\'s Agents choice, enforced where helpers are started', () => {
    const stop = '\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n';
    const toolUse = (index: number, id: string, name: string, input: unknown): string =>
      `event: content_block_start\ndata: ${JSON.stringify({ type: 'content_block_start', index, content_block: { type: 'tool_use', id, name, input } })}\n\n`;
    const text = (value: string): string =>
      `event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: value } })}${stop}`;

    /** A provider whose main run asks for `count` read-only helpers at once, and whose helpers take a moment to answer. */
    async function provider(count: number): Promise<{ baseUrl: string; peak: () => number; bodies: Array<{ tools?: Array<{ name: string }>; messages: unknown[] }> }> {
      const bodies: Array<{ tools?: Array<{ name: string }>; messages: unknown[] }> = [];
      let inFlight = 0;
      let peak = 0;
      const server = http.createServer((request, response) => {
        let raw = '';
        request.setEncoding('utf8');
        request.on('data', (chunk) => { raw += chunk; });
        request.on('end', () => {
          const body = JSON.parse(raw) as { tools?: Array<{ name: string }>; messages: unknown[] };
          bodies.push(body);
          const names = (body.tools ?? []).map((tool) => tool.name);
          const answered = JSON.stringify(body.messages).includes('tool_result');
          response.writeHead(200, { 'Content-Type': 'text/event-stream' });
          if (names.includes('task')) {
            response.end(answered ? text('All done.') : Array.from({ length: count }, (_, index) => toolUse(index, `toolu_${index}`, 'task', { prompt: `Look at part ${index}` })).join('') + stop.trimStart());
            return;
          }
          // A helper: counted while it is being answered, so the most that were going at once can be read afterwards.
          inFlight += 1;
          peak = Math.max(peak, inFlight);
          setTimeout(() => { inFlight -= 1; response.end(text('Found it.')); }, 150);
        });
      });
      return { baseUrl: await listen(server), peak: () => peak, bodies };
    }

    it('refuses every helper when the choice is 1, and tells the model why', async () => {
      const { baseUrl, bodies, peak } = await provider(2);
      const runtime = new DesktopDirectProviderRuntime(settingsPort(directProviderSettings(baseUrl, 'anthropic', 'claude-sonnet-5')), credentialPort('provider.anthropic', 'anthropic-secret'));

      const result = await runtime.run({ ...runRequest(), autonomy: 'autoEdit', helpers: 'off' }, isolatedProjectRoot);

      expect(result.status).toBe('completed');
      expect(peak()).toBe(0);
      expect(bodies).toHaveLength(2);
      expect(JSON.stringify(bodies[1]!.messages)).toContain('switched off');
    });

    it('runs no more helpers at once than the number chosen', async () => {
      const { baseUrl, peak } = await provider(5);
      const runtime = new DesktopDirectProviderRuntime(settingsPort(directProviderSettings(baseUrl, 'anthropic', 'claude-sonnet-5')), credentialPort('provider.anthropic', 'anthropic-secret'));

      const result = await runtime.run({ ...runRequest(), autonomy: 'autoEdit', helpers: '2' }, isolatedProjectRoot);

      expect(result.status).toBe('completed');
      expect(peak()).toBe(2);
      // All five were still done; the rest waited their turn.
      expect(result.events.filter((event) => event.type === 'tool.call' && event.name === 'task' && event.status === 'completed')).toHaveLength(5);
    });

    it('lets an agent on auto run as many as it asks for, up to the ceiling', async () => {
      const { baseUrl, peak } = await provider(5);
      const runtime = new DesktopDirectProviderRuntime(settingsPort(directProviderSettings(baseUrl, 'anthropic', 'claude-sonnet-5')), credentialPort('provider.anthropic', 'anthropic-secret'));

      await runtime.run({ ...runRequest(), autonomy: 'autoEdit', helpers: 'auto' }, isolatedProjectRoot);

      expect(peak()).toBe(5);
    });
  });

  describe('helpers of helpers', () => {
    const stop = '\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n';
    const toolUse = (index: number, id: string, name: string, input: unknown): string =>
      `event: content_block_start\ndata: ${JSON.stringify({ type: 'content_block_start', index, content_block: { type: 'tool_use', id, name, input } })}\n\n`;
    const text = (value: string): string =>
      `event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: value } })}${stop}`;

    it('decides the one question from the setting, the depth and whether helpers are off', () => {
      expect(nestedHelperAccess({ setting: false, depth: 1, helpersOff: false })).toBe(false);
      // At most two levels: the main run itself never asks through a helper, and a helper's helper cannot recurse.
      expect(nestedHelperAccess({ setting: true, depth: 0, helpersOff: false })).toBe(false);
      expect(nestedHelperAccess({ setting: true, depth: 2, helpersOff: false })).toBe(false);
      expect(nestedHelperAccess({ setting: true, depth: 1, helpersOff: true })).toBe(false);
      expect(nestedHelperAccess({ setting: true, depth: 1, helpersOff: false })).toBe(true);
    });

    /**
     * A provider that plays the main run, its helper, and the helper's helper. The requests arrive in a known order:
     * the first is the main run asking for its helper; a later request that is a helper's first turn (no tool result
     * yet) and is offered `task` beside the read-only tools is the helper asking for one of its own, as a writer;
     * any other first turn is a read-only helper or a helper's helper answering; a request carrying a tool result is
     * that generation's last turn, answering.
     */
    async function provider(): Promise<{ baseUrl: string; bodies: Array<{ tools?: Array<{ name: string }>; messages: unknown[] }> }> {
      const bodies: Array<{ tools?: Array<{ name: string }>; messages: unknown[] }> = [];
      const server = http.createServer((request, response) => {
        let raw = '';
        request.setEncoding('utf8');
        request.on('data', (chunk) => { raw += chunk; });
        request.on('end', () => {
          const body = JSON.parse(raw) as { tools?: Array<{ name: string }>; messages: unknown[] };
          bodies.push(body);
          const names = (body.tools ?? []).map((tool) => tool.name);
          const answered = JSON.stringify(body.messages).includes('tool_result');
          response.writeHead(200, { 'Content-Type': 'text/event-stream' });
          if (bodies.length === 1) {
            response.end(toolUse(0, 'toolu_main', 'task', { prompt: 'Look into the project.' }) + stop.trimStart());
            return;
          }
          if (!answered && names.includes('task') && names.includes('read_file')) {
            // The depth-1 helper, offered `task`: it asks for a helper of its own.
            response.end(toolUse(0, 'toolu_helper', 'task', { prompt: 'What is in the project?' }) + stop.trimStart());
            return;
          }
          response.end(text(answered ? 'All done.' : 'Helper answered.'));
        });
      });
      return { baseUrl: await listen(server), bodies };
    }

    it('offers a helper no `task` while the setting is off', async () => {
      const { baseUrl, bodies } = await provider();
      const settings = directProviderSettings(baseUrl, 'anthropic', 'claude-sonnet-5');
      settings.nestedHelpers = false;
      const runtime = new DesktopDirectProviderRuntime(settingsPort(settings), credentialPort('provider.anthropic', 'anthropic-secret'));

      const result = await runtime.run({ ...runRequest(), autonomy: 'autoEdit' }, isolatedProjectRoot);

      expect(result.status).toBe('completed');
      // The helper was started and answered, but the whole job was three requests: main, helper, main. It was never
      // offered `task`, so it could not ask another helper.
      expect(bodies).toHaveLength(3);
      const helper = bodies[1]!;
      expect((helper.tools ?? []).map((tool) => tool.name)).toContain('read_file');
      expect((helper.tools ?? []).map((tool) => tool.name)).not.toContain('task');
      expect(result.events.filter((event) => event.type === 'tool.call' && event.name === 'task' && event.status === 'completed')).toHaveLength(1);
    });

    it('lets a depth-1 helper ask one read-only helper when the setting is on, and a depth-2 one cannot ask again', async () => {
      const { baseUrl, bodies } = await provider();
      const settings = directProviderSettings(baseUrl, 'anthropic', 'claude-sonnet-5');
      settings.nestedHelpers = true;
      const runtime = new DesktopDirectProviderRuntime(settingsPort(settings), credentialPort('provider.anthropic', 'anthropic-secret'));

      const result = await runtime.run({ ...runRequest(), autonomy: 'autoEdit' }, isolatedProjectRoot);

      expect(result.status).toBe('completed');
      // Five requests: main, helper, grandchild, helper, main. The helper's helper was started and answered.
      expect(bodies).toHaveLength(5);
      const helper = bodies[1]!;
      expect((helper.tools ?? []).map((tool) => tool.name)).toContain('task');
      // The helper's helper saw the read-only set and no `task`: it cannot ask again, and it cannot write.
      const grandchild = bodies[2]!;
      const grandchildTools = (grandchild.tools ?? []).map((tool) => tool.name);
      expect(grandchildTools).toContain('read_file');
      for (const forbidden of ['task', 'create_file', 'run_command', 'ask_user']) expect(grandchildTools).not.toContain(forbidden);
      // It is a read-only helper, not a writing one: no writing brief reached it.
      expect(JSON.stringify(grandchild.messages)).not.toContain('You are a helper agent started by another agent');
      // The main run's one helper call completed, and the helper's answer rolled up to it. The helper's own call to
      // its helper happened inside the helper's run, so its events stay in that run's stream.
      expect(result.events.filter((event) => event.type === 'tool.call' && event.name === 'task' && event.status === 'completed')).toHaveLength(1);
      expect(JSON.stringify(bodies[4]!.messages)).toContain('All done.');
    });
  });

  it('fails a run whose every action was refused by the access level, rather than calling its prose a success', async () => {
    // Under Plan access the model cannot edit anything, so this is what a run that was asked to make a change looks
    // like: it tries, is refused, and then writes about it. Prose used to be enough for `completed`, which meant a
    // run that changed nothing was recorded as a finished one.
    const server = http.createServer((request, response) => {
      let raw = '';
      request.setEncoding('utf8');
      request.on('data', (chunk) => { raw += chunk; });
      request.on('end', () => {
        const body = JSON.parse(raw) as { messages: Array<{ role: string }> };
        response.writeHead(200, { 'Content-Type': 'text/event-stream' });
        const hasResult = JSON.stringify(body.messages).includes('tool_result');
        if (hasResult) {
          response.end('event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"I could not make that change."}}\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n');
          return;
        }
        response.end(`event: content_block_start\ndata: ${JSON.stringify({ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'toolu_write', name: 'write_file', input: { path: 'src/blocked.ts', content: 'export const blocked = true;\n' } } })}\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n`);
      });
    });
    const baseUrl = await listen(server);
    const runtime = new DesktopDirectProviderRuntime(
      settingsPort(directProviderSettings(baseUrl, 'anthropic', 'claude-sonnet-5')),
      credentialPort('provider.anthropic', 'anthropic-secret'),
    );

    const result = await runtime.run({ ...runRequest(), autonomy: 'plan' }, isolatedProjectRoot);

    expect(result.status).toBe('failed');
    expect(result.error).toContain('every action it tried was refused');
    expect(result.error).toContain('Plan');
  });

  it('still counts a run as completed when one action got through, even if another was refused', async () => {
    await writeFile(path.join(isolatedProjectRoot, 'package.json'), '{"name":"test-project"}');
    // The rule is "nothing got through", not "something was refused". A run that read a file and then had an edit
    // refused did real work, and its answer is the answer.
    const server = http.createServer((request, response) => {
      let raw = '';
      request.setEncoding('utf8');
      request.on('data', (chunk) => { raw += chunk; });
      request.on('end', () => {
        const body = JSON.parse(raw) as { messages: Array<{ role: string }> };
        response.writeHead(200, { 'Content-Type': 'text/event-stream' });
        const hasResult = JSON.stringify(body.messages).includes('tool_result');
        if (hasResult) {
          response.end('event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"I read the file; the edit needs more access."}}\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n');
          return;
        }
        const read = { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'toolu_read', name: 'read_file', input: { path: 'package.json' } } };
        const write = { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'toolu_write', name: 'write_file', input: { path: 'src/blocked.ts', content: 'x' } } };
        response.end(`event: content_block_start\ndata: ${JSON.stringify(read)}\n\nevent: content_block_start\ndata: ${JSON.stringify(write)}\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n`);
      });
    });
    const baseUrl = await listen(server);
    const runtime = new DesktopDirectProviderRuntime(
      settingsPort(directProviderSettings(baseUrl, 'anthropic', 'claude-sonnet-5')),
      credentialPort('provider.anthropic', 'anthropic-secret'),
    );

    const result = await runtime.run({ ...runRequest(), autonomy: 'plan' }, isolatedProjectRoot);

    expect(result.status).toBe('completed');
    expect(result.error).toBeUndefined();
  });
});

function runRequest(): AgentRunRequest {
  return {
    conversationId: 'conv-direct',
    prompt: 'Inspect the project',
    agent: 'codex',
    execution: 'api',
    route: 'direct',
    autonomy: 'ask',
  };
}

async function runSupervisionScenario(
  consult: DirectApiSupervisorPort['consult'] | undefined,
): Promise<{
  requests: Array<{ messages: Array<Record<string, unknown>> }>;
  result: Awaited<ReturnType<DesktopDirectProviderRuntime['run']>>;
}> {
  await writeFile(path.join(isolatedProjectRoot, 'notes.txt'), 'hello\n');
  const requests: Array<{ messages: Array<Record<string, unknown>> }> = [];
  const server = http.createServer((request, response) => {
    let raw = '';
    request.setEncoding('utf8');
    request.on('data', (chunk) => { raw += chunk; });
    request.on('end', () => {
      requests.push(JSON.parse(raw) as { messages: Array<Record<string, unknown>> });
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (requests.length <= 3) {
        const call = { index: 0, id: `supervision-${requests.length}`, type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ path: 'notes.txt' }) } };
        response.end(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [call] }, finish_reason: 'tool_calls' }] })}\n\ndata: [DONE]\n\n`);
        return;
      }
      response.end('data: {"choices":[{"delta":{"content":"Finished."},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
    });
  });
  const baseUrl = await listen(server);
  const runtime = new DesktopDirectProviderRuntime(
    settingsPort(chatProviderSettings(baseUrl, 'deepseek', 'deepseek-chat')),
    credentialPort('provider.deepseek', 'test'),
  );
  const result = await runtime.run(
    runRequest(), isolatedProjectRoot, undefined, undefined, undefined, undefined, undefined, undefined,
    consult ? { consult } : undefined,
  );
  return { requests, result };
}

function enabledSettings(baseUrl: string, model: string): AppSettings {
  const settings = createDefaultSettings();
  settings.directApi.enabled = true;
  settings.directApi.model = model;
  settings.directApi.baseUrl = baseUrl;
  return settings;
}

function chatProviderSettings(
  baseUrl: string,
  provider: AppSettings['directApi']['provider'],
  model: string,
): AppSettings {
  const settings = enabledSettings(baseUrl, model);
  settings.directApi.provider = provider;
  settings.directApi.credentialId = provider === 'openrouter' ? 'provider.openrouter' : 'provider.deepseek';
  return settings;
}

function directProviderSettings(
  baseUrl: string,
  provider: 'anthropic' | 'google',
  model: string,
): AppSettings {
  const settings = enabledSettings(baseUrl, model);
  settings.directApi.provider = provider;
  settings.directApi.credentialId = provider === 'anthropic' ? 'provider.anthropic' : 'provider.google';
  return settings;
}

function settingsPort(settings: AppSettings): { load(): Promise<AppSettings> } {
  return { load: async () => structuredClone(settings) };
}

function credentialPort(id?: string, value?: string): {
  isAvailable(): boolean;
  has(requestedId: string): Promise<boolean>;
  get(requestedId: string): Promise<string | undefined>;
} {
  return {
    isAvailable: () => true,
    has: async (requestedId) => requestedId === id,
    get: async (requestedId) => requestedId === id ? value : undefined,
  };
}

async function listen(server: http.Server): Promise<string> {
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Test server did not bind to a TCP port.');
  return `http://127.0.0.1:${address.port}/v1`;
}

async function readText(filePath: string): Promise<string> {
  const { readFile } = await import('node:fs/promises');
  return readFile(filePath, 'utf8');
}

function nodeCommand(script: string): string {
  return `"${process.execPath}" -e "${script}"`;
}
