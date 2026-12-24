import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createDefaultSettings, type AppSettings } from '../packages/contracts/src';
import { feedbackUrl, sendGatewayFeedback } from '../apps/desktop/src/main/gateway-feedback';
import { configureGatewayRequests, gatewayProjectName, inGatewayProject, withGatewayFields } from '../apps/desktop/src/main/gateway-request';

const folders: string[] = [];
afterEach(() => {
  configureGatewayRequests(undefined);
  for (const folder of folders.splice(0)) fs.rmSync(folder, { recursive: true, force: true });
});

/** A repository called `shop_desktop`, with a subfolder and a worktree copy of it somewhere else. */
function repository(): { root: string; inside: string; copy: string } {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'kai-gateway-'));
  folders.push(base);
  const root = path.join(base, 'shop_desktop');
  const inside = path.join(root, 'src');
  const copy = path.join(base, 'copies', 'card-42');
  fs.mkdirSync(path.join(root, '.git', 'worktrees', 'card-42'), { recursive: true });
  fs.mkdirSync(inside);
  fs.mkdirSync(copy, { recursive: true });
  fs.writeFileSync(path.join(copy, '.git'), `gitdir: ${path.join(root, '.git', 'worktrees', 'card-42')}\n`);
  return { root, inside, copy };
}

const URL_CHAT = 'http://gateway.test/v1/chat/completions';
const init = (extra: Record<string, unknown> = {}): RequestInit => ({ method: 'POST', body: JSON.stringify({ model: 'gateway/coding', ...extra }) });
const bodyOf = (sent: RequestInit): Record<string, unknown> => JSON.parse(String(sent.body)) as Record<string, unknown>;

function configure(change: Partial<AppSettings> = {}): void {
  configureGatewayRequests(async () => ({ ...createDefaultSettings(), ...change }));
}

describe('gateway project name', () => {
  it('is the repository folder name, from a subfolder and from a worktree copy too', async () => {
    const { root, inside, copy } = repository();
    for (const folder of [root, inside, copy]) expect(await gatewayProjectName(folder)).toBe('shop_desktop');
    expect(await gatewayProjectName(copy, { [root]: 'Zuri' })).toBe('Zuri');
  });
});

describe('gateway request fields', () => {
  it('adds only the project when effort is left to the gateway', async () => {
    const { root } = repository();
    configure();
    const sent = await inGatewayProject(root, () => withGatewayFields(URL_CHAT, init()));
    expect(bodyOf(sent)).toEqual({ model: 'gateway/coding', gateway_project: 'shop_desktop' });
  });

  it('adds the chosen effort and never sends reasoning_effort', async () => {
    configure({ gatewayEffort: 'max' });
    const sent = await withGatewayFields(URL_CHAT, init({ reasoning_effort: 'low' }));
    expect(bodyOf(sent)).toEqual({ model: 'gateway/coding', gateway_effort: 'max' });
  });

  it('keeps the effort for the model\'s level when the person left it to default, and replaces it when they chose', async () => {
    configure();
    expect(bodyOf(await withGatewayFields(URL_CHAT, init({ gateway_effort: 'low' })))).toMatchObject({ gateway_effort: 'low' });
    configure({ gatewayEffort: 'high' });
    expect(bodyOf(await withGatewayFields(URL_CHAT, init({ gateway_effort: 'low' })))).toMatchObject({ gateway_effort: 'high' });
  });

  it('leaves other routes, and everything before startup has set it up, as they were', async () => {
    const before = init({ reasoning_effort: 'low' });
    expect(await withGatewayFields(URL_CHAT, before)).toBe(before);
    configure({ gatewayEffort: 'low' });
    expect(await withGatewayFields('http://gateway.test/v1/messages', before)).toBe(before);
  });
});

describe('gateway feedback', () => {
  const settings: AppSettings = { ...createDefaultSettings(), gatewayOwnHardware: true, gatewayAwayUrl: 'https://gateway.test/v1', gatewayCredentialId: 'gateway' };
  const send = (status: number, body: unknown, seen: Array<{ url: string; body: string }> = []) => sendGatewayFeedback(
    { requestId: 'kai-1', good: false, note: 'missed the tests' },
    settings,
    async () => 'key',
    {
      resolveAddress: async () => ({ baseUrl: 'https://gateway.test/v1', label: 'away' }),
      fetch: async (url, request) => { seen.push({ url: String(url), body: String(request?.body) }); return new Response(JSON.stringify(body), { status }); },
    },
  );

  it('posts once to the feedback route and reports what was recorded', async () => {
    const seen: Array<{ url: string; body: string }> = [];
    expect(await send(200, { run_id: 3, outcome: 'bad' }, seen)).toEqual({ state: 'recorded', outcome: 'bad' });
    expect(seen).toEqual([{ url: 'https://gateway.test/v1/gateway/feedback', body: '{"request_id":"kai-1","good":false,"note":"missed the tests"}' }]);
    expect(feedbackUrl('https://gateway.test')).toBe('https://gateway.test/v1/gateway/feedback');
  });

  it('gives a reason when the rating is not kept, and the gateway\'s words when it refuses', async () => {
    expect(await send(404, { error: 'No such run.' })).toMatchObject({ state: 'ignored', status: 404, reason: expect.stringContaining('Learn from good runs') });
    expect(await send(404, 'Not found')).toMatchObject({ reason: 'Not saved: the away gateway address has no feedback route.' });
    expect(await send(500, {})).toMatchObject({ reason: 'Not saved: the gateway answered 500.' });
    expect(await send(409, { error: 'The run is still going.' })).toEqual({ state: 'refused', message: 'The run is still going.' });
  });
});
