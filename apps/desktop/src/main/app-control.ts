/**
 * Lets an agent start an app it built and look at and operate that app's windows.
 *
 * It reaches only what it started: every window is found through the process tree of the command given to `open`, and
 * the debugging port is one KAI picked for that launch. Electron and Tauri apps are driven through that port; any
 * other app through Windows' accessibility interface. Real mouse and keyboard input, which takes over the person's
 * own, is asked about first, once per opened app.
 */
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import path from 'node:path';
import { CdpConnection, listCdpPages, type CdpPage } from './app-cdp';
import type { NativeDriver, NativeElement, NativeWindow } from './app-native';
import { WindowControl } from './window-control';

const MAX_LOG_CHARS = 40_000;
const DEFAULT_WAIT_MS = 30_000;

export interface AppProcess {
  pid: number;
  exitCode(): number | null;
  output(): string;
  kill(pids: number[]): Promise<void>;
}

export interface AppControlContext {
  /** Every project folder KAI knows; an app can only be started inside one of them. */
  projectFolders(): Promise<string[]>;
  activeFolder(): Promise<string | null>;
  /** Asks the person whether the real mouse and keyboard may be used on this app. */
  confirmRealInput(app: string): Promise<boolean>;
  native: NativeDriver;
  launch?: (command: string, cwd: string, env: NodeJS.ProcessEnv) => AppProcess;
  pages?: (port: number) => Promise<CdpPage[]>;
  connect?: (url: string) => Promise<CdpConnection>;
  freePort?: () => Promise<number>;
}

interface Session {
  id: string;
  command: string;
  cwd: string;
  port: number;
  startedAt: number;
  process: AppProcess;
  pids: Set<number>;
  connections: Map<string, CdpConnection>;
  /** The controls of the last native snapshot, by ref. */
  refs: Map<string, NativeElement & { handle: string }>;
  /** Screenshot pixels to window pixels, by native window handle. */
  scales: Map<string, number>;
  realInputAllowed: boolean;
}

export interface AppTarget { app?: string; window?: string }

type Surface =
  | { kind: 'web'; id: string; title: string; page: CdpPage }
  | { kind: 'native'; id: string; title: string; window: NativeWindow };

const VK: Record<string, number> = {
  Enter: 13, Tab: 9, Escape: 27, Backspace: 8, Delete: 46, Space: 32, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40,
  Home: 36, End: 35, PageUp: 33, PageDown: 34,
  F1: 112, F2: 113, F3: 114, F4: 115, F5: 116, F6: 117, F7: 118, F8: 119, F9: 120, F10: 121, F11: 122, F12: 123,
};
const MODIFIER_VK = { shift: 16, control: 17, alt: 18 } as const;

/** Electron takes the port on its command line; electron-vite and WebView2 read it from the environment. */
export function prepareLaunch(command: string, port: number, base: NodeJS.ProcessEnv = process.env): { command: string; env: NodeJS.ProcessEnv } {
  const env: NodeJS.ProcessEnv = {
    ...base,
    REMOTE_DEBUGGING_PORT: String(port),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`,
  };
  // With this set, Electron runs as plain Node and the app exits without a window.
  delete env.ELECTRON_RUN_AS_NODE;
  let prepared = command.replaceAll('{debug_port}', String(port));
  const runsElectron = /(^|[\\/\s"])electron(\.cmd|\.exe)?["']?(\s|$)/i.test(prepared);
  if (runsElectron && !/remote-debugging-port/.test(prepared)) prepared = `${prepared} --remote-debugging-port=${port}`;
  return { command: prepared, env };
}

function launchProcess(command: string, cwd: string, env: NodeJS.ProcessEnv): AppProcess {
  const child = spawn(command, { cwd, env, shell: true, windowsHide: true, detached: process.platform !== 'win32' });
  let log = '';
  const keep = (chunk: Buffer): void => { log = (log + chunk.toString('utf8')).slice(-MAX_LOG_CHARS); };
  child.stdout?.on('data', keep);
  child.stderr?.on('data', keep);
  child.on('error', (error) => { log += `\n${error.message}`; });
  return {
    pid: child.pid ?? 0,
    exitCode: () => child.exitCode,
    output: () => log,
    kill: async (pids) => {
      if (process.platform !== 'win32') {
        try { process.kill(-(child.pid ?? 0), 'SIGTERM'); } catch { /* already gone */ }
        return;
      }
      const targets = [...new Set([...(child.exitCode === null && child.pid ? [child.pid] : []), ...pids])];
      if (!targets.length) return;
      await new Promise<void>((resolve) => {
        const killer = spawn('taskkill.exe', ['/T', '/F', ...targets.flatMap((pid) => ['/PID', String(pid)])], { windowsHide: true });
        killer.once('close', () => resolve());
        killer.once('error', () => resolve());
      });
    },
  };
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => (address && typeof address === 'object' ? resolve(address.port) : reject(new Error('No free port.'))));
    });
  });
}

function inside(folder: string, root: string): boolean {
  const relative = path.relative(path.resolve(root), path.resolve(folder));
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export class AppControl {
  private readonly sessions = new Map<string, Session>();
  private counter = 0;

  constructor(private readonly context: AppControlContext) {}

  async open(input: { command: string; cwd?: string; waitMs?: number }): Promise<Record<string, unknown>> {
    const command = input.command.trim();
    if (!command) throw new Error('`command` is empty.');
    const cwd = input.cwd?.trim() || await this.context.activeFolder();
    if (!cwd) throw new Error('No project is open, so there is no folder to start in. Pass `cwd`.');
    if (!(await this.context.projectFolders()).some((root) => inside(cwd, root))) {
      throw new Error(`${cwd} is not inside a project KAI knows, so nothing was started.`);
    }
    for (const session of this.sessions.values()) {
      if (session.command === command && path.resolve(session.cwd) === path.resolve(cwd) && session.process.exitCode() === null) {
        return { ...await this.status(session), note: 'This app is already open. Close it with app_close first to start it again.' };
      }
    }
    const port = await (this.context.freePort ?? freePort)();
    const prepared = prepareLaunch(command, port);
    const session: Session = {
      id: `app${++this.counter}`,
      command,
      cwd,
      port,
      startedAt: Date.now(),
      process: (this.context.launch ?? launchProcess)(prepared.command, cwd, prepared.env),
      pids: new Set(),
      connections: new Map(),
      refs: new Map(),
      scales: new Map(),
      realInputAllowed: false,
    };
    if (session.process.pid) session.pids.add(session.process.pid);
    this.sessions.set(session.id, session);

    const deadline = Date.now() + Math.min(Math.max(input.waitMs ?? DEFAULT_WAIT_MS, 1_000), 300_000);
    let nativeSeenAt = 0;
    while (Date.now() < deadline) {
      const surfaces = await this.surfaces(session);
      if (surfaces.some((surface) => surface.kind === 'web')) break;
      // A web app shows its window a moment before its debugging port answers, so give the port that moment.
      if (surfaces.length) nativeSeenAt ||= Date.now();
      if (nativeSeenAt && Date.now() - nativeSeenAt > 3_000) break;
      if (!surfaces.length && session.process.exitCode() !== null) break;
      await pause(500);
    }
    return this.status(session);
  }

  private async status(session: Session): Promise<Record<string, unknown>> {
    const surfaces = await this.surfaces(session);
    const exit = session.process.exitCode();
    return {
      app: session.id,
      command: session.command,
      windows: surfaces.map((surface) => ({ window: surface.id, title: surface.title, driven_by: surface.kind === 'web' ? 'debugging port' : 'accessibility' })),
      ...(exit === null ? {} : { launcher_exit_code: exit }),
      ...(surfaces.length ? {} : {
        note: exit === null ? 'No window yet. It may still be building: call app_list again shortly, and app_logs for its output.' : 'The command ended and left no window. Read app_logs.',
        output: session.process.output().slice(-3_000),
      }),
    };
  }

  async list(): Promise<Record<string, unknown>[]> {
    return Promise.all([...this.sessions.values()].map((session) => this.status(session)));
  }

  private session(id?: string): Session {
    if (id) {
      const found = this.sessions.get(id);
      if (!found) throw new Error(`There is no open app ${id}. Call app_list.`);
      return found;
    }
    const latest = [...this.sessions.values()].at(-1);
    if (!latest) throw new Error('No app is open. Start one with app_open.');
    return latest;
  }

  private async surfaces(session: Session): Promise<Surface[]> {
    const pages = await (this.context.pages ?? listCdpPages)(session.port);
    if (pages.length) return pages.map((page) => ({ kind: 'web' as const, id: page.id, title: page.title || page.url, page }));
    const found = await this.context.native({ op: 'windows', pids: [...session.pids], since: session.startedAt }).catch(() => null) as { windows: NativeWindow[]; pids: number[] } | null;
    if (!found) return [];
    for (const pid of found.pids) session.pids.add(pid);
    return found.windows.map((window) => ({ kind: 'native' as const, id: window.handle, title: window.title, window }));
  }

  private async surface(target: AppTarget): Promise<{ session: Session; surface: Surface }> {
    const session = this.session(target.app);
    const surfaces = await this.surfaces(session);
    const surface = target.window ? surfaces.find((entry) => entry.id === target.window) : surfaces[0];
    if (!surface) throw new Error(target.window ? `There is no window ${target.window} in ${session.id}. Call app_list.` : `${session.id} has no window. Call app_list, then app_logs if it stays empty.`);
    return { session, surface };
  }

  private async page(session: Session, page: CdpPage): Promise<{ connection: CdpConnection; control: WindowControl }> {
    let connection = session.connections.get(page.id);
    if (!connection || connection.closed) {
      connection = await (this.context.connect ?? CdpConnection.connect)(page.webSocketDebuggerUrl);
      session.connections.set(page.id, connection);
    }
    const webContents = connection;
    return { connection, control: new WindowControl(() => [{ id: 1, title: page.title, projectId: null, focused: true, webContents }]) };
  }

  async screenshot(target: AppTarget): Promise<{ png: Buffer; note: string }> {
    const { session, surface } = await this.surface(target);
    if (surface.kind === 'web') {
      const shot = await (await this.page(session, surface.page)).control.screenshot();
      return { png: shot.png, note: `${session.id} "${surface.title}", ${shot.width}x${shot.height}.` };
    }
    const shot = await this.context.native({ op: 'screenshot', handle: surface.id }) as { png: string; width: number; height: number; scale: number };
    session.scales.set(surface.id, shot.scale);
    return { png: Buffer.from(shot.png, 'base64'), note: `${session.id} "${surface.title}", ${shot.width}x${shot.height}. Give x,y in these image pixels.` };
  }

  async snapshot(target: AppTarget): Promise<Record<string, unknown>> {
    const { session, surface } = await this.surface(target);
    if (surface.kind === 'web') {
      const { window_id: _windowId, approvalOpen: _approval, ...snapshot } = await (await this.page(session, surface.page)).control.snapshot();
      return { app: session.id, window: surface.id, ...snapshot };
    }
    const answer = await this.context.native({ op: 'snapshot', handle: surface.id }) as { elements: NativeElement[]; scale: number };
    session.scales.set(surface.id, answer.scale);
    session.refs.clear();
    const elements = answer.elements.map((element, index) => {
      const ref = `n${index + 1}`;
      session.refs.set(ref, { ...element, handle: surface.id });
      const { runtimeId: _runtimeId, ...shown } = element;
      return { ref, ...shown };
    });
    return {
      app: session.id,
      window: surface.id,
      title: surface.title,
      elements,
      ...(elements.length < 3 ? { note: 'This app describes few of its controls. Use app_screenshot and click by position with app_real_input.' } : {}),
    };
  }

  private element(session: Session, ref: string): NativeElement & { handle: string } {
    const element = session.refs.get(ref);
    if (!element) throw new Error(`No control ${ref}. Call app_snapshot again; references change with every snapshot.`);
    return element;
  }

  async click(input: AppTarget & { ref?: string; x?: number; y?: number; double?: boolean; right?: boolean }): Promise<string> {
    const { session, surface } = await this.surface(input);
    if (surface.kind === 'web') {
      const { connection, control } = await this.page(session, surface.page);
      const done = await control.click({
        ...(input.ref ? { ref: input.ref } : {}),
        ...(input.x === undefined ? {} : { x: input.x }),
        ...(input.y === undefined ? {} : { y: input.y }),
        ...(input.double ? { double: true } : {}),
        ...(input.right ? { right: true } : {}),
      });
      await connection.flush();
      return done;
    }
    if (input.ref && !input.double && !input.right) {
      const element = this.element(session, input.ref);
      const answer = await this.context.native({ op: 'invoke', handle: element.handle, runtimeId: element.runtimeId }) as { done: boolean };
      if (answer.done) return `Clicked ${input.ref}.`;
    }
    throw new Error('This needs the real mouse. Use app_real_input with action "click", which asks the person first.');
  }

  async type(input: AppTarget & { text: string; ref?: string; clear?: boolean }): Promise<string> {
    const { session, surface } = await this.surface(input);
    if (surface.kind === 'web') {
      const { connection, control } = await this.page(session, surface.page);
      const done = await control.type({ text: input.text, ...(input.ref ? { ref: input.ref } : {}), ...(input.clear ? { clear: true } : {}) });
      await connection.flush();
      return done;
    }
    if (input.ref) {
      const element = this.element(session, input.ref);
      // Setting the value replaces it, so appending means sending the old value back with the new text.
      const text = input.clear ? input.text : `${element.value ?? ''}${input.text}`;
      const answer = await this.context.native({ op: 'setValue', handle: element.handle, runtimeId: element.runtimeId, text }) as { done: boolean };
      if (answer.done) return `Typed ${input.text.length} characters.`;
    }
    throw new Error('This needs the real keyboard. Use app_real_input with action "type", which asks the person first.');
  }

  async key(input: AppTarget & { key: string; modifiers?: Array<'shift' | 'control' | 'alt'> }): Promise<string> {
    const { session, surface } = await this.surface(input);
    if (surface.kind !== 'web') throw new Error('A key press in a native app needs the real keyboard. Use app_real_input with action "key".');
    const { connection, control } = await this.page(session, surface.page);
    const done = await control.pressKey({ key: input.key, ...(input.modifiers ? { modifiers: input.modifiers } : {}) });
    await connection.flush();
    return done;
  }

  async scroll(input: AppTarget & { deltaY: number; x?: number; y?: number }): Promise<string> {
    const { session, surface } = await this.surface(input);
    if (surface.kind !== 'web') throw new Error('Scrolling a native app needs the real mouse. Use app_real_input with action "scroll".');
    const { connection, control } = await this.page(session, surface.page);
    const done = await control.scroll({ deltaY: input.deltaY, ...(input.x === undefined ? {} : { x: input.x }), ...(input.y === undefined ? {} : { y: input.y }) });
    await connection.flush();
    return done;
  }

  /** The person's own mouse and keyboard, for native apps that cannot be driven any other way. */
  async realInput(input: AppTarget & {
    action: 'click' | 'type' | 'key' | 'scroll';
    ref?: string; x?: number; y?: number; double?: boolean; right?: boolean;
    text?: string; key?: string; modifiers?: Array<'shift' | 'control' | 'alt'>; deltaY?: number;
  }): Promise<string> {
    const { session, surface } = await this.surface(input);
    if (surface.kind === 'web') throw new Error('This app is driven through its debugging port; use app_click, app_type, app_key or app_scroll.');
    const handle = surface.id;
    const scale = session.scales.get(handle) ?? 1;
    const element = input.ref ? this.element(session, input.ref) : null;
    // Refs and screenshots both give positions in image pixels; the mouse works in window pixels.
    const picked = element
      ? { x: element.x + element.width / 2, y: element.y + element.height / 2 }
      : input.x === undefined || input.y === undefined ? null : { x: input.x, y: input.y };
    const point = picked && { x: Math.round(picked.x * scale), y: Math.round(picked.y * scale) };
    let vk = 0;
    if (input.action === 'click' && !point) throw new Error('Give a ref, or x and y from app_screenshot.');
    if (input.action === 'type' && !input.text) throw new Error('Give the text to type.');
    if (input.action === 'key') {
      const key = input.key ?? '';
      vk = key.length === 1 && /[a-z0-9]/i.test(key) ? key.toUpperCase().charCodeAt(0) : VK[key] ?? 0;
      if (!vk) throw new Error(`Unknown key ${key}. Use a letter, a digit or one of: ${Object.keys(VK).join(', ')}.`);
    }
    if (input.action === 'scroll' && !input.deltaY) throw new Error('Give delta_y.');
    if (!session.realInputAllowed) {
      if (!await this.context.confirmRealInput(`${surface.title || session.command} (${session.command})`)) {
        throw new Error('The person did not allow the real mouse and keyboard for this app. Do not retry; say what you could not check.');
      }
      session.realInputAllowed = true;
    }
    if (input.action === 'click') {
      await this.context.native({ op: 'mouse', handle, ...point!, ...(input.double ? { double: true } : {}), ...(input.right ? { right: true } : {}) });
    } else if (input.action === 'scroll') {
      await this.context.native({ op: 'wheel', handle, ...(point ?? { x: Math.round(surface.window.width / 2), y: Math.round(surface.window.height / 2) }), delta: input.deltaY! });
    } else {
      if (point) await this.context.native({ op: 'mouse', handle, ...point });
      if (input.action === 'type') await this.context.native({ op: 'text', handle, text: input.text! });
      else await this.context.native({ op: 'key', handle, vk, modifiers: (input.modifiers ?? []).map((modifier) => MODIFIER_VK[modifier]) });
    }
    return `Done: ${input.action}. Check the result with app_screenshot.`;
  }

  logs(target: { app?: string }): string {
    const session = this.session(target.app);
    const page = [...session.connections.values()].flatMap((connection) => connection.console);
    return [
      '--- process output ---',
      session.process.output().slice(-8_000) || '(none)',
      ...(page.length ? ['--- page console (since first looked at) ---', page.slice(-100).join('\n')] : []),
    ].join('\n');
  }

  /** Closes an app this control started: its windows are asked to close, then whatever is left of it is ended. */
  async close(target: { app?: string }): Promise<string> {
    const session = this.session(target.app);
    const surfaces = await this.surfaces(session);
    for (const connection of session.connections.values()) connection.close();
    let asked = false;
    for (const surface of surfaces) {
      if (surface.kind !== 'native') continue;
      await this.context.native({ op: 'close', handle: surface.id }).catch(() => undefined);
      asked = true;
    }
    if (asked) await pause(1_500);
    const found = await this.context.native({ op: 'windows', pids: [...session.pids], since: session.startedAt }).catch(() => null) as { pids: number[] } | null;
    // Only what is still running in this app's tree: a number remembered from earlier may have been reused since.
    await session.process.kill(found?.pids ?? []);
    this.sessions.delete(session.id);
    return `Closed ${session.id}.`;
  }
}
