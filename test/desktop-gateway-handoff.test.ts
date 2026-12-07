import * as http from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createDefaultSettings, type AgentRunRequest } from '../packages/contracts/src';
import { DesktopDirectProviderRuntime } from '../apps/desktop/src/main/direct-provider-runtime';
import type { ExternalToolPort } from '../apps/desktop/src/main/project-tools';
import { BUILD_COMMAND_LIMITS, buildCommandRisk } from '../apps/desktop/src/main/build-safety';
import { handoffDue, handoffMessage, HANDOFF_REQUEST, readStreamedText } from '../apps/desktop/src/main/job-handoff';

const servers: http.Server[] = [];
const folders: string[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
  await Promise.all(folders.splice(0).map((folder) => rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })));
});

type Body = { messages: Array<{ role: string; content: unknown }>; tools?: unknown[] };
const NOTE = 'Goal: restyle the buttons. Done: header and cards. Left: the sidebar. Files changed: app/globals.css. Open problems: none. Next step: open app/sidebar.tsx.';

/** A gateway that reports a prompt size for each step, and answers the handoff request with a note. */
async function gateway(steps: number, promptTokens: (step: number) => number): Promise<{ baseUrl: string; bodies: Body[]; handoffAsks: Body[] }> {
  const bodies: Body[] = [];
  const handoffAsks: Body[] = [];
  const server = http.createServer((request, response) => {
    let raw = '';
    request.setEncoding('utf8');
    request.on('data', (chunk) => { raw += chunk; });
    request.on('end', () => {
      if (!request.url?.endsWith('/chat/completions')) { response.writeHead(200, { 'Content-Type': 'application/json' }); response.end(JSON.stringify({ data: [{ id: 'coding' }] })); return; }
      const parsed = JSON.parse(raw) as Body;
      const last = parsed.messages[parsed.messages.length - 1];
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (last?.role === 'user' && last.content === HANDOFF_REQUEST) {
        handoffAsks.push(parsed);
        response.end(`data: ${JSON.stringify({ choices: [{ delta: { content: NOTE }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
        return;
      }
      bodies.push(parsed);
      const more = bodies.length <= steps;
      const delta = more
        ? { tool_calls: [{ index: 0, id: `c${bodies.length}`, type: 'function', function: { name: 'list_files', arguments: JSON.stringify({ path: '.', step: bodies.length }) } }] }
        : { content: 'Done.' };
      response.end(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: more ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: promptTokens(bodies.length), completion_tokens: 10 } })}\n\ndata: [DONE]\n\n`);
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('no port');
  return { baseUrl: `http://127.0.0.1:${address.port}/v1`, bodies, handoffAsks };
}

function runtimeFor(baseUrl: string, outside?: ExternalToolPort): DesktopDirectProviderRuntime {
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

const request = (prompt: string, autonomy: AgentRunRequest['autonomy'] = 'full'): AgentRunRequest => ({ conversationId: 'conv-handoff', prompt, agent: 'codex', execution: 'api', route: 'direct', autonomy });

describe('handing a long gateway job off', () => {
  it('happens once when the prompt passes the limit, and the fresh job has the same system message and tool list', async () => {
    // Step 3's prompt is 120,000 tokens; the fresh job's are small.
    const model = await gateway(9, (step) => (step === 3 ? 120_000 : 8_000));
    const folder = await mkdtemp(path.join(tmpdir(), 'kai-gw-handoff-'));
    folders.push(folder);
    await runtimeFor(model.baseUrl).run(request('Restyle the buttons and the cards.'), folder, undefined, undefined, undefined, 'The project context.', [{ role: 'user', text: 'Restyle the buttons and the cards.' }]);
    expect(model.handoffAsks).toHaveLength(1);
    // The note is asked for with the job's own system message and tool list, so it is answered from the prompt already read.
    expect(JSON.stringify(model.handoffAsks[0]!.tools)).toBe(JSON.stringify(model.bodies[0]!.tools));
    expect(JSON.stringify(model.handoffAsks[0]!.messages[0])).toBe(JSON.stringify(model.bodies[0]!.messages[0]));
    // Requests 1-3 are the old job; request 4 is the fresh one.
    const fresh = model.bodies[3]!;
    expect(fresh.messages).toHaveLength(2);
    expect(JSON.stringify(fresh.messages[0])).toBe(JSON.stringify(model.bodies[0]!.messages[0]));
    expect(JSON.stringify(fresh.tools)).toBe(JSON.stringify(model.bodies[0]!.tools));
    expect(fresh.messages[1]!.role).toBe('user');
    expect(String(fresh.messages[1]!.content)).toContain(NOTE);
    expect(String(fresh.messages[1]!.content)).toContain('Restyle the buttons and the cards.');
    // Once past the limit is once: the fresh job's later requests build on the fresh start and the tool list never changes.
    for (let index = 4; index < model.bodies.length; index += 1) {
      expect(JSON.stringify(model.bodies[index]!.messages.slice(0, 2))).toBe(JSON.stringify(fresh.messages));
      expect(JSON.stringify(model.bodies[index]!.tools)).toBe(JSON.stringify(model.bodies[0]!.tools));
    }
    expect(model.bodies.length).toBeGreaterThan(8);
  });

  it('does not happen below the limit', async () => {
    const model = await gateway(5, () => 90_000);
    const folder = await mkdtemp(path.join(tmpdir(), 'kai-gw-nohandoff-'));
    folders.push(folder);
    await runtimeFor(model.baseUrl).run(request('Restyle the buttons.'), folder, undefined, undefined, undefined, 'The project context.', [{ role: 'user', text: 'Restyle the buttons.' }]);
    expect(model.handoffAsks).toHaveLength(0);
  });

  it('is due only at or past the limit, not in the first steps after one, and never when switched off', () => {
    expect(handoffDue({ limit: 100_000, promptTokens: 99_999, round: 5, lastHandoffRound: undefined })).toBe(false);
    expect(handoffDue({ limit: 100_000, promptTokens: 100_000, round: 5, lastHandoffRound: undefined })).toBe(true);
    expect(handoffDue({ limit: 100_000, promptTokens: 150_000, round: 6, lastHandoffRound: 5 })).toBe(false);
    expect(handoffDue({ limit: 100_000, promptTokens: 150_000, round: 8, lastHandoffRound: 5 })).toBe(true);
    expect(handoffDue({ limit: 0, promptTokens: 900_000, round: 50, lastHandoffRound: undefined })).toBe(false);
  });

  it('puts the note first and the start of the task after it, and reads a streamed reply', async () => {
    const message = handoffMessage('Do the thing.', ` ${NOTE} `);
    expect(message.indexOf(NOTE)).toBeLessThan(message.indexOf('Do the thing.'));
    const stream = `data: ${JSON.stringify({ choices: [{ delta: { content: 'Goal: a' } }] })}\n\ndata: ${JSON.stringify({ choices: [{ delta: { content: 'b' } }] })}\n\ndata: [DONE]\n\n`;
    expect(await readStreamedText(new Response(stream))).toBe('Goal: ab');
  });
});

describe('a tool the access mode refuses', () => {
  const dangerous = 'mcp_kai-terminal_terminal_run';
  const outside: ExternalToolPort = {
    definitions: async () => [
      { type: 'function', name: 'mcp_kai-terminal_terminal_list', description: 'Looks.', parameters: { type: 'object', properties: {} } },
      { type: 'function', name: dangerous, description: 'Changes things.', parameters: { type: 'object', properties: {} } },
    ],
    policy: (name, mode) => (name === dangerous && mode === 'plan' ? { decision: 'deny', reason: 'no' } : { decision: 'allow' }),
    execute: async () => ({ ok: true, output: 'ok' }),
  };

  it('is never offered, and the list is the same on every step of the job', async () => {
    const model = await gateway(4, () => 5_000);
    const folder = await mkdtemp(path.join(tmpdir(), 'kai-gw-refused-'));
    folders.push(folder);
    await runtimeFor(model.baseUrl, outside).run(request('Look around.', 'plan'), folder);
    expect(model.bodies.length).toBeGreaterThanOrEqual(5);
    const names = (body: Body): string[] => (body.tools as Array<{ function: { name: string } }>).map((tool) => tool.function.name);
    for (const body of model.bodies) {
      expect(names(body)).not.toContain(dangerous);
      expect(names(body)).not.toContain('run_command');
      expect(names(body)).toContain('mcp_kai-terminal_terminal_list');
    }
    expect(new Set(model.bodies.map((body) => JSON.stringify(body.tools))).size).toBe(1);
  });

  it('is offered under an access mode that allows it', async () => {
    const model = await gateway(1, () => 5_000);
    const folder = await mkdtemp(path.join(tmpdir(), 'kai-gw-allowed-'));
    folders.push(folder);
    await runtimeFor(model.baseUrl, outside).run(request('Look around.', 'full'), folder);
    expect((model.bodies[0]!.tools as Array<{ function: { name: string } }>).map((tool) => tool.function.name)).toContain(dangerous);
  });
});

describe('what a build is told about commands it will be refused', () => {
  it('names only commands the build guard really refuses, and leaves out ones it allows', () => {
    for (const refused of ['git commit -m x', 'git push origin main', 'git config user.name x', 'npm publish', 'rm -rf src', 'kill -9 123', 'taskkill /F /IM node.exe']) {
      expect(buildCommandRisk(refused), refused).not.toBeNull();
    }
    for (const allowed of ['git status', 'git diff', 'git log', 'git add -A', 'npm test', 'rm -rf .next']) {
      expect(buildCommandRisk(allowed), allowed).toBeNull();
    }
    expect(BUILD_COMMAND_LIMITS).toContain('git commit');
    expect(BUILD_COMMAND_LIMITS).toContain('git add');
  });
});
