import * as http from 'node:http';
import * as fs from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createDefaultSettings, type AgentRunRequest } from '../packages/contracts/src';
import { DesktopDirectProviderRuntime } from '../apps/desktop/src/main/direct-provider-runtime';
import { checkRequestPrefix, configureRequestWatch, createRequestWatch } from '../apps/desktop/src/main/request-watch';
import { configureSentTurns, forgetSentTurns, rememberSentTurn, sentTurnText } from '../apps/desktop/src/main/sent-turn-text';

const servers: http.Server[] = [];
const folders: string[] = [];
afterEach(async () => {
  configureSentTurns(undefined);
  forgetSentTurns();
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
  await Promise.all(folders.splice(0).map((folder) => rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })));
});

type Body = { messages: Array<Record<string, unknown>> };

/** A gateway that asks for a tool on its first `steps` requests and then answers. */
async function gateway(steps: number): Promise<{ baseUrl: string; bodies: Body[] }> {
  const bodies: Body[] = [];
  const server = http.createServer((request, response) => {
    let raw = '';
    request.setEncoding('utf8');
    request.on('data', (chunk) => { raw += chunk; });
    request.on('end', () => {
      if (!request.url?.endsWith('/chat/completions')) { response.writeHead(200, { 'Content-Type': 'application/json' }); response.end(JSON.stringify({ data: [{ id: 'coding' }] })); return; }
      bodies.push(JSON.parse(raw) as Body);
      const more = bodies.length <= steps;
      const delta = more
        ? { tool_calls: [{ index: 0, id: `c${bodies.length}`, type: 'function', function: { name: 'list_files', arguments: JSON.stringify({ path: ".", step: bodies.length }) } }] }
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
  );
  runtime.setHistoryAccess({ turns: async () => [] });
  runtime.setBrainAccess({ recall: async () => ({ ok: true, entries: [] }), remember: async () => ({ ok: true }) } as unknown as Parameters<DesktopDirectProviderRuntime['setBrainAccess']>[0]);
  return runtime;
}

const request = (prompt: string): AgentRunRequest => ({ conversationId: 'conv-prefix', prompt, agent: 'codex', execution: 'api', route: 'direct', autonomy: 'full' });

/** Every request after the first starts with exactly the messages of the one before it. */
function expectEveryEarlierMessageUnchanged(bodies: Body[]): void {
  for (let index = 1; index < bodies.length; index += 1) {
    const before = bodies[index - 1]!.messages;
    const now = bodies[index]!.messages;
    expect(now.length).toBeGreaterThan(before.length - 1);
    for (let message = 0; message < before.length; message += 1) expect(JSON.stringify(now[message])).toBe(JSON.stringify(before[message]));
  }
}

describe('a gateway job resends every message it has sent, byte for byte', () => {
  it('over twelve steps, and again when the conversation is resumed with the turn as it was sent', async () => {
    const model = await gateway(11);
    const folder = await mkdtemp(path.join(tmpdir(), 'kai-gw-prefix-'));
    folders.push(folder);
    const runtime = runtimeFor(model.baseUrl);
    const sentFirst = 'Plan in progress: add the cards.\n\nBuild the dashboard.';
    await runtime.run(request(sentFirst), folder, undefined, undefined, undefined, 'The project context.', [{ role: 'user', text: sentFirst }]);
    expect(model.bodies).toHaveLength(12);
    expectEveryEarlierMessageUnchanged(model.bodies);
    const firstStart = JSON.stringify(model.bodies[11]!.messages.slice(0, 2));

    // The same conversation again, as a restart would find it: the turn is saved as the person wrote it, and what it was
    // sent with comes back from the sent-turn memory (here read from disk by a fresh in-memory state).
    const memory = path.join(folder, 'sent-turns');
    configureSentTurns(memory);
    rememberSentTurn('conv-prefix', 0, sentFirst);
    forgetSentTurns();
    const again = sentTurnText('conv-prefix', 0, 'Build the dashboard.');
    expect(again).toBe(sentFirst);
    const resumed = await gateway(11);
    await runtimeFor(resumed.baseUrl).run(request('Now fix the failing test'), folder, undefined, undefined, undefined, 'The project context.', [
      { role: 'user', text: again! },
      { role: 'assistant', text: 'Done.' },
      { role: 'user', text: 'Now fix the failing test' },
    ]);
    expect(resumed.bodies).toHaveLength(12);
    expectEveryEarlierMessageUnchanged(resumed.bodies);
    // The system message and the task message at the top are what the first job began with.
    expect(JSON.stringify(resumed.bodies[0]!.messages.slice(0, 2))).toBe(firstStart);
  });
});

describe('the sent-turn memory across a restart', () => {
  it('comes back from disk, takes the latest send of a turn, and is ignored for a turn that is not the one saved there', () => {
    const folder = fs.mkdtempSync(path.join(tmpdir(), 'kai-sent-'));
    folders.push(folder);
    configureSentTurns(folder);
    rememberSentTurn('conv-x', 2, 'Step brief.\n\nFix the header.');
    rememberSentTurn('conv-x', 2, 'Step brief v2.\n\nFix the header.');
    forgetSentTurns();
    expect(sentTurnText('conv-x', 2, 'Fix the header.')).toBe('Step brief v2.\n\nFix the header.');
    expect(sentTurnText('conv-x', 2, 'A different message')).toBeUndefined();
  });
});

describe('the request watch', () => {
  it('says nothing when messages are only added, and names the message, the old and new text and the cause when one changes', () => {
    const notes: string[] = [];
    configureRequestWatch({ observe: (note) => notes.push(note) });
    const watch = createRequestWatch();
    const system = { role: 'system', content: 'rules' };
    const task = { role: 'user', content: 'Build the dashboard.' };
    expect(checkRequestPrefix(watch, [system, task])).toBeNull();
    expect(checkRequestPrefix(watch, [system, task, { role: 'assistant', content: 'ok' }])).toBeNull();
    watch.cause = 'the working-memory fold';
    const note = checkRequestPrefix(watch, [system, task, { role: 'user', content: 'Working memory: files in use.' }]);
    expect(note).toContain('message 3');
    expect(note).toContain('"ok"');
    expect(note).toContain('"Working memory: files in use."');
    expect(note).toContain('working-memory fold');
    expect(note).toMatch(/#[0-9a-f]{8}/);
    expect(notes).toHaveLength(1);
    expect(checkRequestPrefix(watch, [system, { ...task, content: 'Changed.' }])).toContain('unexplained');
  });
});
