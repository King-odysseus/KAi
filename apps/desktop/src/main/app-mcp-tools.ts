import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { AppControl } from './app-control';

/** The `app_*` tools: start an app the agent built and check it. Registered on the same server as KAI's own windows. */

const appField = z.string().optional().describe('Which app (from app_open or app_list). Omit for the last one opened.');
const windowField = z.string().optional().describe('Which of its windows. Omit for the first.');
const modifiers = z.array(z.enum(['shift', 'control', 'alt'])).max(3).optional();

type Content = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string };

/** Drops the fields the caller left out, which `exactOptionalPropertyTypes` will not take as undefined. */
function given<T extends Record<string, unknown>>(input: T): { [K in keyof T]?: Exclude<T[K], undefined> } {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) as { [K in keyof T]?: Exclude<T[K], undefined> };
}

async function reply(work: () => Promise<unknown>): Promise<{ content: Content[]; isError?: true }> {
  try {
    const value = await work();
    return { content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }] };
  } catch (error) {
    return { content: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }], isError: true };
  }
}

export function registerAppTools(server: McpServer, apps: AppControl): void {
  server.registerTool('app_open', {
    description: 'Start a desktop app you built (Electron, Tauri, Rust, .NET and so on) so you can see and operate it. Give the command that runs it, such as `npm run dev`, `cargo run`, `npm run tauri dev` or a path to the built .exe. Electron run through electron-vite or `electron .` and Tauri get a debugging port by themselves; for another Electron launch put `--remote-debugging-port={debug_port}` in the command. Only apps started here can be seen or operated. A first build can take minutes: if no window is back yet, call app_list again.',
    inputSchema: {
      command: z.string().min(1),
      cwd: z.string().optional().describe('Folder to run in, inside a KAI project. Defaults to the open project.'),
      wait_ms: z.number().int().min(1000).max(300_000).optional().describe('How long to wait for a window, 30000 by default.'),
    },
  }, async ({ command, cwd, wait_ms }) => reply(() => apps.open({ command, ...given({ cwd, waitMs: wait_ms }) })));

  server.registerTool('app_list', {
    description: 'The apps started with app_open and their windows.',
    inputSchema: {},
    annotations: { readOnlyHint: true },
  }, async () => reply(() => apps.list()));

  server.registerTool('app_screenshot', {
    description: 'See a window of an app started with app_open, as a PNG.',
    inputSchema: { app: appField, window: windowField },
    annotations: { readOnlyHint: true },
  }, async ({ app, window }) => {
    try {
      const shot = await apps.screenshot(given({ app, window }));
      return { content: [{ type: 'image' as const, data: shot.png.toString('base64'), mimeType: 'image/png' }, { type: 'text' as const, text: shot.note }] };
    } catch (error) {
      return { content: [{ type: 'text' as const, text: error instanceof Error ? error.message : String(error) }], isError: true as const };
    }
  });

  server.registerTool('app_snapshot', {
    description: 'List the controls in an app window with a ref, name and position for each. Pass a ref to app_click or app_type. Take a fresh snapshot after acting.',
    inputSchema: { app: appField, window: windowField },
    annotations: { readOnlyHint: true },
  }, async ({ app, window }) => reply(() => apps.snapshot(given({ app, window }))));

  server.registerTool('app_logs', {
    description: 'What an app started with app_open printed (build errors, panics) and, for Electron and Tauri, its page console.',
    inputSchema: { app: appField },
    annotations: { readOnlyHint: true },
  }, async ({ app }) => reply(async () => apps.logs(given({ app }))));

  server.registerTool('app_click', {
    description: 'Click a control in an app window, by ref from app_snapshot. Electron and Tauri apps also take x,y from app_screenshot.',
    inputSchema: { app: appField, window: windowField, ref: z.string().optional(), x: z.number().optional(), y: z.number().optional(), double: z.boolean().optional(), right: z.boolean().optional() },
  }, async (input) => reply(() => apps.click(given(input))));

  server.registerTool('app_type', {
    description: 'Type text into an app. With a ref it goes into that field; with clear it replaces what the field held.',
    inputSchema: { app: appField, window: windowField, text: z.string().max(20_000), ref: z.string().optional(), clear: z.boolean().optional() },
  }, async ({ text, ...input }) => reply(() => apps.type({ text, ...given(input) })));

  server.registerTool('app_key', {
    description: 'Press a key in an Electron or Tauri app: a single character, or Enter, Tab, Escape, Backspace, Delete, Space, an arrow, Home, End, PageUp, PageDown or F1-F12.',
    inputSchema: { app: appField, window: windowField, key: z.string().min(1).max(12), modifiers },
  }, async ({ key, ...input }) => reply(() => apps.key({ key, ...given(input) })));

  server.registerTool('app_scroll', {
    description: 'Scroll an Electron or Tauri app by a number of pixels (positive scrolls down).',
    inputSchema: { app: appField, window: windowField, delta_y: z.number().min(-5000).max(5000), x: z.number().optional(), y: z.number().optional() },
  }, async ({ delta_y, ...input }) => reply(() => apps.scroll({ deltaY: delta_y, ...given(input) })));

  server.registerTool('app_real_input', {
    description: 'For a native app only, when app_click or app_type say the real mouse or keyboard is needed. It takes over the person\'s mouse and keyboard for a moment, so KAI asks them first. x,y are pixels in the last app_screenshot.',
    inputSchema: {
      app: appField,
      window: windowField,
      action: z.enum(['click', 'type', 'key', 'scroll']),
      ref: z.string().optional(),
      x: z.number().optional(),
      y: z.number().optional(),
      double: z.boolean().optional(),
      right: z.boolean().optional(),
      text: z.string().max(2_000).optional(),
      key: z.string().max(12).optional(),
      modifiers,
      delta_y: z.number().min(-5000).max(5000).optional(),
    },
  }, async ({ action, delta_y, ...input }) => reply(() => apps.realInput({ action, ...given({ ...input, deltaY: delta_y }) })));

  server.registerTool('app_close', {
    description: 'Close an app you started with app_open.',
    inputSchema: { app: appField },
  }, async ({ app }) => reply(() => apps.close(given({ app }))));
}
