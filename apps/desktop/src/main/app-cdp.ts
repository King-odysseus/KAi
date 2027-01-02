/**
 * Talks to an Electron or WebView2 (Tauri) app through its debugging port, and presents one of its pages the way
 * `WindowControl` expects a KAI window, so the same snapshot, click and type code drives both.
 */
import type { ControlledWebContents } from './window-control';

export interface CdpPage {
  id: string;
  title: string;
  url: string;
  webSocketDebuggerUrl: string;
}

interface Socket {
  send(data: string): void;
  close(): void;
  addEventListener(type: string, listener: (event: { data?: unknown }) => void): void;
}

const CALL_TIMEOUT_MS = 20_000;
const MAX_CONSOLE_LINES = 200;

/** The pages a debugging port offers, or an empty list when nothing is listening there. */
export async function listCdpPages(port: number): Promise<CdpPage[]> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(2_000) });
    if (!response.ok) return [];
    const targets = await response.json() as Array<CdpPage & { type?: string }>;
    return targets.filter((target) => target.type === 'page' && target.webSocketDebuggerUrl && !target.url.startsWith('devtools://'));
  } catch {
    return [];
  }
}

const VIRTUAL_KEYS: Record<string, number> = {
  Enter: 13, Tab: 9, Escape: 27, Backspace: 8, Delete: 46, Space: 32, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40,
  Home: 36, End: 35, PageUp: 33, PageDown: 34,
  F1: 112, F2: 113, F3: 114, F4: 115, F5: 116, F6: 117, F7: 118, F8: 119, F9: 120, F10: 121, F11: 122, F12: 123,
};

/** An Electron-style input event as the protocol's own method and parameters. */
export function cdpInput(event: Record<string, unknown>): { method: string; params: Record<string, unknown> } | null {
  const type = String(event.type);
  const x = Number(event.x ?? 0);
  const y = Number(event.y ?? 0);
  if (type === 'mouseMove') return { method: 'Input.dispatchMouseEvent', params: { type: 'mouseMoved', x, y } };
  if (type === 'mouseDown' || type === 'mouseUp') {
    return { method: 'Input.dispatchMouseEvent', params: { type: type === 'mouseDown' ? 'mousePressed' : 'mouseReleased', x, y, button: event.button ?? 'left', clickCount: event.clickCount ?? 1 } };
  }
  // Electron counts a positive wheel delta as up; the protocol counts it as down.
  if (type === 'mouseWheel') return { method: 'Input.dispatchMouseEvent', params: { type: 'mouseWheel', x, y, deltaX: 0, deltaY: -Number(event.deltaY ?? 0) } };
  if (type !== 'keyDown' && type !== 'keyUp') return null;
  const keyCode = String(event.keyCode);
  const held = (event.modifiers as string[] | undefined) ?? [];
  const modifiers = (held.includes('alt') ? 1 : 0) + (held.includes('control') ? 2 : 0) + (held.includes('shift') ? 8 : 0);
  const single = keyCode.length === 1;
  const key = single ? (held.includes('shift') ? keyCode.toUpperCase() : keyCode.toLowerCase()) : keyCode === 'Space' ? ' ' : keyCode;
  const code = single ? keyCode.toUpperCase().charCodeAt(0) : VIRTUAL_KEYS[keyCode] ?? 0;
  const plain = !held.includes('control') && !held.includes('alt');
  const text = type === 'keyDown' && plain ? (single || keyCode === 'Space' ? key : keyCode === 'Enter' ? '\r' : undefined) : undefined;
  return {
    method: 'Input.dispatchKeyEvent',
    params: {
      type: type === 'keyUp' ? 'keyUp' : text ? 'keyDown' : 'rawKeyDown',
      key,
      windowsVirtualKeyCode: code,
      modifiers,
      ...(text ? { text } : {}),
      // A synthetic Ctrl+A does not select anything on its own.
      ...(type === 'keyDown' && held.includes('control') && keyCode.toUpperCase() === 'A' ? { commands: ['selectAll'] } : {}),
    },
  };
}

export class CdpConnection implements ControlledWebContents {
  private nextId = 0;
  private readonly pending = new Map<number, { resolve(value: Record<string, unknown>): void; reject(error: Error): void; timer: NodeJS.Timeout }>();
  private queue: Promise<unknown> = Promise.resolve();
  private queueError: Error | null = null;
  readonly console: string[] = [];
  closed = false;

  private constructor(private readonly socket: Socket) {
    socket.addEventListener('message', (event) => this.receive(String(event.data)));
    socket.addEventListener('close', () => this.drop());
    socket.addEventListener('error', () => this.drop());
  }

  static async connect(url: string, open: (url: string) => Socket = (target) => new (globalThis as unknown as { WebSocket: new (url: string) => Socket }).WebSocket(target)): Promise<CdpConnection> {
    const socket = open(url);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('The app did not answer on its debugging port.')), CALL_TIMEOUT_MS);
      socket.addEventListener('open', () => { clearTimeout(timer); resolve(); });
      socket.addEventListener('error', () => { clearTimeout(timer); reject(new Error('Could not connect to the app\'s debugging port.')); });
    });
    const connection = new CdpConnection(socket);
    await connection.call('Runtime.enable');
    await connection.call('Log.enable').catch(() => undefined);
    return connection;
  }

  private drop(): void {
    this.closed = true;
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(new Error('The app closed the connection.'));
    }
    this.pending.clear();
  }

  private receive(data: string): void {
    const message = JSON.parse(data) as { id?: number; method?: string; params?: Record<string, any>; result?: Record<string, unknown>; error?: { message: string } };
    if (message.id !== undefined) {
      const entry = this.pending.get(message.id);
      if (!entry) return;
      this.pending.delete(message.id);
      clearTimeout(entry.timer);
      if (message.error) entry.reject(new Error(message.error.message));
      else entry.resolve(message.result ?? {});
      return;
    }
    const params = message.params ?? {};
    let line: string | undefined;
    if (message.method === 'Runtime.consoleAPICalled') {
      line = `${params.type}: ${(params.args as Array<{ value?: unknown; description?: string }>).map((arg) => arg.value !== undefined ? String(arg.value) : arg.description ?? '').join(' ')}`;
    } else if (message.method === 'Runtime.exceptionThrown') {
      line = `uncaught: ${params.exceptionDetails?.exception?.description ?? params.exceptionDetails?.text}`;
    } else if (message.method === 'Log.entryAdded') {
      line = `${params.entry?.level}: ${params.entry?.text}`;
    }
    if (line === undefined) return;
    this.console.push(line.slice(0, 1_000));
    if (this.console.length > MAX_CONSOLE_LINES) this.console.shift();
  }

  call(method: string, params: Record<string, unknown> = {}): Promise<Record<string, any>> {
    if (this.closed) return Promise.reject(new Error('The app closed the connection.'));
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`The app did not answer ${method}.`));
      }, CALL_TIMEOUT_MS);
      this.pending.set(id, { resolve, reject, timer });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  /** Waits for input already sent, and reports the first of it that failed. */
  async flush(): Promise<void> {
    await this.queue;
    const error = this.queueError;
    this.queueError = null;
    if (error) throw error;
  }

  sendInputEvent(event: Record<string, unknown>): void {
    const input = cdpInput(event);
    if (!input) return;
    this.queue = this.queue.then(() => this.call(input.method, input.params)).catch((error: Error) => { this.queueError ??= error; });
  }

  async insertText(text: string): Promise<void> {
    await this.flush();
    await this.call('Input.insertText', { text });
  }

  async executeJavaScript(code: string): Promise<unknown> {
    await this.flush();
    const answer = await this.call('Runtime.evaluate', { expression: code, returnByValue: true, awaitPromise: true });
    if (answer.exceptionDetails) throw new Error(answer.exceptionDetails.exception?.description ?? answer.exceptionDetails.text);
    return answer.result?.value;
  }

  /** The visible page at one image pixel per page pixel, narrowed to at most 1280 wide. */
  async capturePage(): ReturnType<ControlledWebContents['capturePage']> {
    const view = await this.executeJavaScript('({ width: innerWidth, height: innerHeight, ratio: devicePixelRatio, x: scrollX, y: scrollY })') as { width: number; height: number; ratio: number; x: number; y: number };
    const fit = Math.min(1, 1280 / view.width);
    const answer = await this.call('Page.captureScreenshot', { format: 'png', clip: { x: view.x, y: view.y, width: view.width, height: view.height, scale: fit / view.ratio } });
    const png = Buffer.from(String(answer.data), 'base64');
    const size = { width: Math.round(view.width * fit), height: Math.round(view.height * fit) };
    return { toPNG: () => png, getSize: () => size, resize: () => ({ toPNG: () => png }) };
  }

  close(): void {
    this.drop();
    this.socket.close();
  }
}
