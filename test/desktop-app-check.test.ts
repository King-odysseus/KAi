import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import type { PreviewState } from '@kai/contracts';
import { changesScreens, DesktopAppCheck, hasFrontEnd, type AppCheckPorts } from '../apps/desktop/src/main/app-check';
import { askVision } from '../apps/desktop/src/main/vision-route';

const state = (patch: Partial<PreviewState> = {}): PreviewState => ({ projectId: 'p1', status: 'stopped', command: '', url: null, outputTail: '', startedAt: null, exitCode: null, message: null, ...patch });

describe('the build’s look at the app', () => {
  let root: string;
  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'kai-app-check-'));
    await fs.writeFile(path.join(root, 'package.json'), JSON.stringify({ dependencies: { react: '18' }, scripts: { dev: 'vite' } }));
  });
  afterEach(async () => { await fs.rm(root, { recursive: true, force: true }); });

  function ports(options: { running?: boolean; browser?: boolean; page?: Record<string, unknown>; startFails?: string } = {}) {
    const calls: string[] = [];
    let current = options.running ? state({ status: 'running', url: 'http://localhost:5173' }) : state();
    const value: AppCheckPorts = {
      browser: async (tool, input) => {
        if (options.browser === false) return null;
        calls.push(tool === 'browser_tabs' ? `tab:${String(input.action)}` : tool);
        if (tool === 'browser_evaluate') return [{ type: 'text', text: JSON.stringify(options.page ?? { errorOverlay: '', textLength: 40, appChildren: 1 }) }];
        if (tool === 'browser_take_screenshot') return [{ type: 'image', data: 'cGl4' }];
        return [];
      },
      preview: {
        start: async () => { calls.push('start'); current = options.startFails ? state({ status: 'failed', message: options.startFails }) : state({ status: 'running', url: 'http://localhost:5173' }); return current; },
        status: async () => current,
        stop: async () => { calls.push('stop'); return state(); },
      },
      look: async (_question, images) => ({ model: 'gateway/vision', answer: `Saw ${images.length}. No obvious problems.` }),
      sleep: async () => undefined,
    };
    return { value, calls };
  }

  it('passes an app that draws its first page, in a tab of its own, and stops only a server it started', async () => {
    const started = ports();
    await expect(new DesktopAppCheck(started.value).gate('p1', root)).resolves.toMatchObject({ passed: true, gate: { id: 'app' } });
    expect(started.calls).toEqual(['tab:list', 'start', 'tab:new', 'browser_navigate', 'browser_evaluate', 'tab:close', 'stop']);

    const running = ports({ running: true });
    await new DesktopAppCheck(running.value).gate('p1', root);
    expect(running.calls).not.toContain('start');
    expect(running.calls).not.toContain('stop');

    const dead = ports();
    const status = dead.value.preview.status;
    dead.value.preview.status = async (id, folder) => (dead.calls.includes('start') ? status(id, folder) : state({ status: 'failed', url: 'http://localhost:9' }));
    await new DesktopAppCheck(dead.value).gate('p1', root);
    expect(dead.calls).toContain('start');
  });

  it('fails an app showing an error, or one that will not start', async () => {
    const broken = ports({ page: { errorOverlay: 'Failed to resolve import', textLength: 10, appChildren: 0 } });
    await expect(new DesktopAppCheck(broken.value).gate('p1', root)).resolves.toMatchObject({ passed: false, output: expect.stringContaining('Failed to resolve import') });
    const dead = ports({ startFails: 'port in use' });
    await expect(new DesktopAppCheck(dead.value).gate('p1', root)).resolves.toMatchObject({ passed: false, output: expect.stringContaining('port in use') });
  });

  it('is skipped, not failed, with no browser, no start command or no front end', async () => {
    const none = ports({ browser: false });
    await expect(new DesktopAppCheck(none.value).gate('p1', root)).resolves.toBeNull();
    expect(none.calls).toEqual([]);
    const unknown = ports({ startFails: 'No start command was found.' });
    await expect(new DesktopAppCheck(unknown.value).gate('p1', root)).resolves.toBeNull();
    await fs.writeFile(path.join(root, 'package.json'), JSON.stringify({ dependencies: { 'discord.js': '14' }, scripts: { start: 'node bot.js' } }));
    const bot = ports();
    await expect(new DesktopAppCheck(bot.value).gate('p1', root)).resolves.toBeNull();
    expect(bot.calls).toEqual([]);
    await expect(hasFrontEnd(root)).resolves.toBe(false);
  });

  it('shows a phone and a desktop screenshot to the vision model', async () => {
    const looked = ports();
    await expect(new DesktopAppCheck(looked.value).screens('p1', root)).resolves.toBe('gateway/vision looked at the home page: Saw 2. No obvious problems.');
  });

  it('knows which changed files a person would see', () => {
    expect(changesScreens(['src\\App.jsx'])).toBe(true);
    expect(changesScreens(['tasks/views.py', 'src/App.test.jsx', 'test/a.tsx'])).toBe(false);
  });

  it('waits out a busy gateway when asking the vision model', async () => {
    const replies = [new Response('', { status: 429 }), new Response(JSON.stringify({ choices: [{ message: { content: ' Fine. ' } }] }), { status: 200 })];
    let sent = '';
    const answer = await askVision({ url: 'http://gateway/v1/chat/completions', apiKey: 'k' }, 'Look.', [{ mediaType: 'image/png', base64: 'cGl4' }], {
      fetch: async (_url, init) => { sent = String(init?.body); return replies.shift()!; },
      sleep: async () => undefined,
    });
    expect(answer).toBe('Fine.');
    expect(sent).toContain('data:image/png;base64,cGl4');
  });
});
