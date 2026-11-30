import * as http from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDefaultSettings, type AgentRunRequest, type PersistedEvent } from '../packages/contracts/src';
import { DesktopDirectProviderRuntime } from '../apps/desktop/src/main/direct-provider-runtime';
import { hasImageParts, imagesInMessage, withoutImageParts } from '../apps/desktop/src/main/image-attachments';
import { visionConnection } from '../apps/desktop/src/main/vision-route';

/**
 * A coding model that cannot see used to lose the picture: the run said "switch models" and carried on blind, then sent
 * the refused image again with every later step until the gateway throttled the run to death.
 */

const BASE64 = 'iVBORw0KGgoAAAANSUhEUg==';
const PNG = `data:image/png;base64,${BASE64}`;
const IMAGE_CHIP = { type: 'image' as const, name: 'shot.png', path: 'attachments/shot.png', dataUrl: PNG };

const servers: http.Server[] = [];
const directories: string[] = [];
let projectRoot: string;

beforeEach(async () => {
  projectRoot = await mkdtemp(path.join(tmpdir(), 'kai-vision-route-'));
  directories.push(projectRoot);
});

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

type Body = Record<string, unknown>;
interface Reply { status: number; text: string; headers?: Record<string, string> }

async function serve(respond: (body: Body, index: number) => Reply): Promise<{ baseUrl: string; requests: Body[] }> {
  const requests: Body[] = [];
  const server = http.createServer((incoming, outgoing) => {
    let raw = '';
    incoming.setEncoding('utf8');
    incoming.on('data', (chunk) => { raw += chunk; });
    incoming.on('end', () => {
      const body = JSON.parse(raw) as Body;
      requests.push(body);
      const { status, text, headers } = respond(body, requests.length);
      outgoing.writeHead(status, { 'Content-Type': status === 200 ? 'text/event-stream' : 'application/json', ...headers });
      outgoing.end(text);
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Test server did not bind to a TCP port.');
  return { baseUrl: `http://127.0.0.1:${address.port}/v1`, requests };
}

const say = (content: string): Reply => ({ status: 200, text: `data: {"choices":[{"delta":{"content":${JSON.stringify(content)}},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n` });
const call = (name: string, args: unknown): Reply => ({
  status: 200,
  text: `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call-1', type: 'function', function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: 'tool_calls' }] })}\n\ndata: [DONE]\n\n`,
});
const described = (text: string): Reply => ({ status: 200, text: JSON.stringify({ choices: [{ message: { content: text } }] }), headers: { 'Content-Type': 'application/json' } });
const refused: Reply = { status: 400, text: '{"error":{"message":"image_url is not supported by this model"}}' };

function runtimeFor(baseUrl: string, gateway = true): DesktopDirectProviderRuntime {
  const settings = createDefaultSettings();
  settings.directApi = { enabled: true, provider: 'openai-compatible', model: 'gateway/coding', baseUrl, credentialId: 'provider.custom' };
  settings.gatewayOwnHardware = gateway;
  settings.gatewayAwayUrl = gateway ? baseUrl : null;
  return new DesktopDirectProviderRuntime(
    { load: async () => structuredClone(settings) },
    { isAvailable: () => true, has: async () => true, get: async () => 'test-key' },
    undefined,
    { retryBaseDelayMs: 1 },
  );
}

function request(overrides: Partial<AgentRunRequest> = {}): AgentRunRequest {
  return { conversationId: 'conv-vision', prompt: 'The forms are too close to the edge', agent: 'codex', execution: 'api', route: 'direct', autonomy: 'ask', ...overrides };
}

const notices = (events: readonly PersistedEvent[]): string[] => events.flatMap((event) => (event.type === 'notice' ? [event.message] : []));
const sentTo = (requests: Body[], model: string): string[] => requests.filter((body) => body.model === model).map((body) => JSON.stringify(body));

describe('an image the working model cannot read', () => {
  it('is read by gateway/vision, and the description is passed to the working model', async () => {
    const { baseUrl, requests } = await serve((body) => {
      if (body.model === 'gateway/vision') return described('A form flush against the left edge.');
      return JSON.stringify(body).includes('image_url') ? refused : say('Padding added.');
    });
    const result = await runtimeFor(baseUrl).run(request({ contextChips: [IMAGE_CHIP] }), projectRoot);

    expect(result.status).toBe('completed');
    expect(requests.map((body) => body.model)).toEqual(['gateway/coding', 'gateway/vision', 'gateway/coding']);
    const asked = sentTo(requests, 'gateway/vision')[0]!;
    expect(asked).toContain(PNG);
    expect(asked).toContain('The forms are too close to the edge');
    const answered = sentTo(requests, 'gateway/coding')[1]!;
    expect(answered).toContain('A form flush against the left edge.');
    expect(answered).not.toContain('image_url');
    expect(notices(result.events).filter((message) => message.includes('gateway/vision looked at it'))).toHaveLength(1);
  });

  it('is not sent again on later steps, and a later picture goes to the vision model first', async () => {
    await writeFile(path.join(projectRoot, 'after.png'), Buffer.from(BASE64, 'base64'));
    let codingTurns = 0;
    const { baseUrl, requests } = await serve((body) => {
      if (body.model === 'gateway/vision') return described('A form.');
      if (JSON.stringify(body).includes('image_url')) return refused;
      codingTurns += 1;
      if (codingTurns === 1) return call('view_image', { path: 'after.png' });
      return say('Done.');
    });
    const result = await runtimeFor(baseUrl).run(request({ contextChips: [IMAGE_CHIP] }), projectRoot);

    expect(result.status).toBe('completed');
    // Only the very first request ever carried a picture to the model that cannot read it.
    expect(sentTo(requests, 'gateway/coding').filter((body) => body.includes('image_url'))).toHaveLength(1);
    expect(sentTo(requests, 'gateway/vision')).toHaveLength(2);
    expect(notices(result.events).some((message) => message.includes('would not take'))).toBe(false);
  });

  it('is dropped with the reason when the vision model fails too', async () => {
    const { baseUrl, requests } = await serve((body) => {
      if (body.model === 'gateway/vision') return { status: 404, text: '{"error":{"message":"no such route"}}' };
      return JSON.stringify(body).includes('image_url') ? refused : say('I cannot see it.');
    });
    const result = await runtimeFor(baseUrl).run(request({ contextChips: [IMAGE_CHIP] }), projectRoot);

    expect(result.status).toBe('completed');
    expect(sentTo(requests, 'gateway/coding')[1]).toContain('do not search the file system for it');
    expect(notices(result.events).some((message) => message.includes('would not take the attached image') && message.includes('no such route'))).toBe(true);
  });

  it('stays on the old path when there is no gateway of your own', async () => {
    const { baseUrl, requests } = await serve((body) => (JSON.stringify(body).includes('image_url') ? refused : say('ok')));
    const result = await runtimeFor(baseUrl, false).run(request({ contextChips: [IMAGE_CHIP] }), projectRoot);

    expect(result.status).toBe('completed');
    expect(requests.map((body) => body.model)).toEqual(['gateway/coding', 'gateway/coding']);
    expect(visionConnection(createDefaultSettings())).toBeNull();
  });
});

describe('a throttled request', () => {
  it('waits as the gateway asks instead of ending the run after three tries', async () => {
    const { baseUrl, requests } = await serve((_body, index) => (index <= 5
      ? { status: 429, text: '{"detail":"Request was throttled. Expected available in 0 seconds."}' }
      : say('ok')));
    const result = await runtimeFor(baseUrl).run(request(), projectRoot);

    expect(result.status).toBe('completed');
    expect(requests).toHaveLength(6);
  });

  it('still ends when the throttling never lifts', async () => {
    const { baseUrl, requests } = await serve(() => ({ status: 429, text: '{"detail":"Request was throttled."}', headers: { 'Retry-After': '0' } }));
    const result = await runtimeFor(baseUrl).run(request(), projectRoot);

    expect(result.status).toBe('failed');
    expect(result.error).toContain('429');
    // Six waits as asked, then the usual three attempts.
    expect(requests).toHaveLength(9);
  });

  it('does not let a refused image use up an attempt', async () => {
    const { baseUrl } = await serve((body, index) => {
      if (body.model === 'gateway/vision') return described('A form.');
      if (JSON.stringify(body).includes('image_url')) return refused;
      return index <= 3 ? { status: 503, text: '{}' } : say('ok');
    });
    // A refusal and then two failures still leave the third attempt.
    const result = await runtimeFor(baseUrl, false).run(request({ contextChips: [IMAGE_CHIP] }), projectRoot);

    expect(result.status).toBe('completed');
  });
});

describe('taking pictures out of a history', () => {
  const image = { type: 'input_image', image_url: PNG };

  it('finds one in a Responses tool result and leaves a part that API accepts', () => {
    const item = { type: 'function_call_output', call_id: 'a', output: [{ type: 'input_text', text: 'shot' }, image] };
    expect(hasImageParts([item])).toBe(true);
    expect(imagesInMessage(item)).toEqual([{ mediaType: 'image/png', base64: BASE64 }]);
    expect(withoutImageParts([item], 'note')[0]!.output).toEqual([{ type: 'input_text', text: 'shot' }, { type: 'input_text', text: 'note' }]);
  });

  it('does the same for Gemini parts and Anthropic tool results', () => {
    const gemini = { role: 'user', parts: [{ inline_data: { mime_type: 'image/png', data: BASE64 } }] };
    expect(imagesInMessage(gemini)).toHaveLength(1);
    expect(withoutImageParts([gemini], 'note')[0]!.parts).toEqual([{ text: 'note' }]);

    const anthropic = { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'a', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: BASE64 } }] }] };
    expect(imagesInMessage(anthropic)).toHaveLength(1);
    const stripped = withoutImageParts([anthropic], 'note')[0]!;
    expect(hasImageParts([stripped])).toBe(false);
    expect(stripped.content.at(-1)).toEqual({ type: 'text', text: 'note' });
  });
});
