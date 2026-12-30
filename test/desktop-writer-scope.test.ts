import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createDefaultSettings } from '../packages/contracts/src';
import { DesktopDirectProviderRuntime } from '../apps/desktop/src/main/direct-provider-runtime';

const folders: string[] = [];
const servers: http.Server[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))));
  for (const folder of folders.splice(0)) fs.rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

/** A gateway whose model writes the named files on its first turn, then stops. */
async function gateway(files: string[]): Promise<string> {
  let turns = 0;
  const server = http.createServer((incoming, response) => {
    incoming.resume();
    incoming.on('end', () => {
      // Anything but a chat request (a model listing, say) is not part of the script.
      if (incoming.method !== 'POST') { response.writeHead(404); response.end(); return; }
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      turns += 1;
      if (turns > 1) {
        response.end('data: {"choices":[{"delta":{"content":"Done."},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
        return;
      }
      const calls = files.map((file, index) => ({ index, id: `call_${index}`, type: 'function', function: { name: 'write_file', arguments: JSON.stringify({ path: file, content: 'export const nav = [];\n' }) } }));
      response.end(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: calls } }] })}\n\ndata: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\ndata: [DONE]\n\n`);
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Test server did not bind.');
  return `http://127.0.0.1:${address.port}/v1`;
}

describe('a hand-off that also asks for tests', () => {
  it('lets the writer change the files it was given, and no others', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kai-writer-scope-'));
    folders.push(root);
    const baseUrl = await gateway(['src/nav.js', 'src/other.js']);
    const settings = createDefaultSettings();
    settings.gatewayOwnHardware = true;
    settings.directApi = { enabled: true, provider: 'openai-compatible', model: 'gateway/coding', baseUrl, credentialId: 'provider.custom' };
    const runtime = new DesktopDirectProviderRuntime(
      { load: async () => settings },
      { isAvailable: () => true, has: async () => true, get: async () => 'test-key' },
      undefined,
      { resolveGatewayAddress: async () => ({ baseUrl, label: 'home' }) },
    );
    const result = await runtime.runWriter({
      conversationId: 'conv-writer-scope', projectRoot: root, prompt: 'Make the nav file, and add tests for it.',
      connection: { provider: 'openai-compatible', model: 'gateway/coding', baseUrl, credentialId: 'provider.custom' },
      files: ['src/nav.js'], signal: new AbortController().signal, onProgress: () => undefined,
    });

    expect(fs.existsSync(path.join(root, 'src/nav.js')), JSON.stringify(result.events)).toBe(true);
    expect(fs.existsSync(path.join(root, 'src/other.js'))).toBe(false);
    expect(JSON.stringify(result.events)).toContain('Nobody is here to approve changing src/other.js');
  }, 90_000);
});
