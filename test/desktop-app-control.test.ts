import { describe, expect, it } from 'vitest';
import { cdpInput } from '../apps/desktop/src/main/app-cdp';
import { AppControl, prepareLaunch, type AppControlContext } from '../apps/desktop/src/main/app-control';
import type { NativeRequest } from '../apps/desktop/src/main/app-native';
import { BuildGuard } from '../apps/desktop/src/main/build-guard';
import { withoutTerminalTools } from '../apps/desktop/src/main/direct-provider-runtime';
import { selectJobTools } from '../apps/desktop/src/main/job-tool-selection';
import { terminalCallTimeout } from '../apps/desktop/src/main/mcp-runtime';

const root = process.platform === 'win32' ? 'C:\\work\\proj' : '/work/proj';

function harness(options: { allow?: boolean; invoke?: boolean; scale?: number; exit?: number | null } = {}) {
  const requests: NativeRequest[] = [];
  const killed: number[][] = [];
  const asked: string[] = [];
  const context: AppControlContext = {
    projectFolders: async () => [root],
    activeFolder: async () => root,
    confirmRealInput: async (name) => { asked.push(name); return options.allow ?? true; },
    freePort: async () => 9333,
    pages: async () => [],
    launch: () => ({ pid: 100, exitCode: () => options.exit ?? null, output: () => 'panicked at src/main.rs', kill: async (pids) => { killed.push(pids); } }),
    native: async (request) => {
      requests.push(request);
      if (request.op === 'windows') return { windows: [{ handle: '55', title: 'Greeter', pid: 101, width: 600, height: 300 }], pids: [101] };
      if (request.op === 'snapshot') return { scale: options.scale ?? 1, elements: [{ runtimeId: '4.2', role: 'button', name: 'Greet', x: 10, y: 20, width: 40, height: 20 }] };
      return { done: options.invoke ?? true };
    },
  };
  return { apps: new AppControl(context), requests, killed, asked };
}

describe('app control', () => {
  it('starts nothing outside a KAI project', async () => {
    const { apps, requests } = harness();
    await expect(apps.open({ command: 'cargo run', cwd: process.platform === 'win32' ? 'C:\\Windows' : '/etc' })).rejects.toThrow('not inside a project');
    await expect(apps.open({ command: 'cargo run', cwd: `${root}-other` })).rejects.toThrow('not inside a project');
    expect(requests).toEqual([]);
  });

  it('looks for windows only under the process it started, and clicks by ref without the mouse', async () => {
    const { apps, requests, asked } = harness();
    await apps.open({ command: 'cargo run', waitMs: 1000 });
    const snapshot = await apps.snapshot({}) as { elements: Array<{ ref: string; runtimeId?: string }> };
    expect(snapshot.elements[0]).not.toHaveProperty('runtimeId');
    await apps.click({ ref: snapshot.elements[0]!.ref });
    expect(requests[0]).toMatchObject({ op: 'windows', pids: [100] });
    expect(requests.at(-1)).toEqual({ op: 'invoke', handle: '55', runtimeId: '4.2' });
    expect(asked).toEqual([]);
    await expect(apps.screenshot({ window: '999' })).rejects.toThrow('no window 999');
  });

  it('asks once before using the real mouse, and does nothing when refused', async () => {
    const yes = harness({ scale: 1.5 });
    await yes.apps.open({ command: 'cargo run', waitMs: 1000 });
    await yes.apps.snapshot({});
    await yes.apps.realInput({ action: 'click', ref: 'n1' });
    // Snapshot positions are image pixels; the mouse gets window pixels.
    expect(yes.requests.at(-1)).toMatchObject({ op: 'mouse', x: 45, y: 45 });
    await yes.apps.realInput({ action: 'click', x: 100, y: 10 });
    expect(yes.asked).toHaveLength(1);

    const no = harness({ allow: false });
    await no.apps.open({ command: 'cargo run', waitMs: 1000 });
    await expect(no.apps.realInput({ action: 'type', text: 'hi' })).rejects.toThrow('did not allow');
    expect(no.requests.map((request) => request.op)).not.toContain('text');
  });

  it('says to use the real mouse when a control cannot be pressed for it', async () => {
    const { apps } = harness({ invoke: false });
    await apps.open({ command: 'cargo run', waitMs: 1000 });
    await apps.snapshot({});
    await expect(apps.click({ ref: 'n1' })).rejects.toThrow('app_real_input');
    await expect(apps.key({ key: 'Enter' })).rejects.toThrow('app_real_input');
  });

  it('shows the output, and ends only what is still running when closed', async () => {
    const { apps, killed } = harness();
    await apps.open({ command: 'cargo run', waitMs: 1000 });
    expect(apps.logs({})).toContain('panicked');
    await apps.close({});
    expect(killed).toEqual([[101]]);
    await expect(apps.snapshot({})).rejects.toThrow('No app is open');
  });

  it('gives Electron and WebView2 the debugging port', () => {
    const base = { ELECTRON_RUN_AS_NODE: '1' };
    const direct = prepareLaunch('"C:\\p\\node_modules\\electron\\dist\\electron.exe" .', 9333, base);
    expect(direct.command).toContain('--remote-debugging-port=9333');
    expect(direct.env).not.toHaveProperty('ELECTRON_RUN_AS_NODE');
    expect(direct.env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS).toBe('--remote-debugging-port=9333');
    expect(prepareLaunch('npm run dev', 9333, base).command).toBe('npm run dev');
    expect(prepareLaunch('npx electron-builder --dir', 9333, base).command).toBe('npx electron-builder --dir');
    expect(prepareLaunch('x.exe --remote-debugging-port={debug_port}', 9333, base).command).toBe('x.exe --remote-debugging-port=9333');
  });

  it('translates input events for the debugging port', () => {
    expect(cdpInput({ type: 'mouseWheel', x: 1, y: 2, deltaY: -300 })?.params).toMatchObject({ deltaY: 300 });
    expect(cdpInput({ type: 'keyDown', keyCode: 'Enter' })?.params).toMatchObject({ text: '\r', windowsVirtualKeyCode: 13 });
    expect(cdpInput({ type: 'keyDown', keyCode: 'A', modifiers: ['control'] })?.params).toMatchObject({ commands: ['selectAll'], modifiers: 2 });
  });

  it('offers the app tools to a gateway job about a desktop app', () => {
    const tools = ['mcp_kai-window_app_open', 'mcp_kai-terminal_terminal_run'].map((name) => ({ name }));
    for (const prompt of ['Fix the button in our Tauri app', 'Add a menu to the Electron app', 'Build the egui settings screen']) {
      expect(selectJobTools(tools, prompt)).toHaveLength(2);
    }
    expect(selectJobTools(tools, 'Fix the login bug')).toHaveLength(1);
  });
});

describe('app_open is held to the same rules as a terminal command', () => {
  it('cannot publish or destroy in an unattended build, but can drive the app it opened', () => {
    const guard = new BuildGuard();
    guard.set('c1', { unattended: true, checkCommand: 'npm test' });
    expect(guard.judge('c1', 'mcp_kai-window_app_open', { command: 'git push origin main' })?.decision).toBe('deny');
    expect(guard.judge('c1', 'mcp_kai-window_app_open', { command: 'cargo run' })?.decision).toBe('allow');
    expect(guard.judge('c1', 'mcp_kai-window_app_click', { ref: 'e1' })?.decision).toBe('allow');
    expect(guard.judge('c1', 'mcp_kai-window_app_real_input', { action: 'click' })?.decision).toBe('deny');
  });

  it('is not available to a run working in a copy of the project', () => {
    const filtered = withoutTerminalTools({ definitions: async () => [], policy: () => ({ decision: 'allow' }), execute: async () => ({ ok: true, output: '' }) });
    expect(filtered.policy('mcp_kai-window_app_open', 'full')).toMatchObject({ decision: 'deny' });
    expect(filtered.policy('mcp_kai-window_window_list', 'full')).toMatchObject({ decision: 'allow' });
  });
});

describe('app tool waits', () => {
  it('outlasts a long first build and the person deciding', () => {
    expect(terminalCallTimeout('app_open', { wait_ms: 300_000 })).toBe(360_000);
    expect(terminalCallTimeout('app_real_input', {})).toBe(600_000);
  });
});
