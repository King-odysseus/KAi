import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { PLAYWRIGHT_MCP_SERVER_ID, UI_CHECK_VIEWPORTS, type PreviewState } from '@kai/contracts';
import { DEV_PROBE_SCRIPT, judgeDevProbe, parseDevProbe } from './dev-check';
import type { Gate, GateRun } from './build-gates';
import { waitForPreviewUrl } from './preview-runtime';

/**
 * Whether a build's app still starts and draws its first page, and what that page looks like. A project can pass every
 * test it has and still show an error where the home page should be.
 *
 * Both are skipped, not failed, when they cannot be done: a project with no front end, no browser to open it in, or no
 * model of the person's own to look at it. Only the local development server is ever touched.
 */
export const APP_GATE: Gate = { id: 'app', command: 'the app on its development server' };

const FRONT_END = ['react', 'react-dom', 'vite', 'next', 'nuxt', 'react-scripts', '@angular/core', 'svelte', 'vue', 'astro', 'solid-js'];
const SCREEN_FILE = /\.(?:[jt]sx|vue|svelte|astro|html?|css|scss|sass|less)$/i;
const TEST_FILE = /(?:^|\/)(?:tests?|__tests__)\/|\.(?:test|spec)\./i;
/** How long a page is given to draw before it is judged. */
const SETTLE_MS = 1_500;

export const SCREEN_QUESTION = 'These are two screenshots of the home page of a web app after a code change: the first at phone width, the second at desktop width. Report only faults a person would plainly notice: an error message, a blank area where content belongs, overlapping or cut-off text, sideways scrolling, or text too faint to read. Do not suggest improvements. If there are none, reply exactly: No obvious problems. Otherwise reply with at most five short lines.';

export interface AppCheckPorts {
  /** Null when the browser server is not running. */
  browser(tool: string, input: Record<string, unknown>): Promise<unknown[] | null>;
  preview: {
    start(projectId: string, projectPath: string, command?: string): Promise<PreviewState>;
    status(projectId: string, projectPath: string): Promise<PreviewState>;
    stop(projectId: string, projectPath: string): Promise<unknown>;
  };
  /** Shows the screenshots to a model on the person's own hardware. Null when there is none. */
  look(question: string, images: Array<{ mediaType: string; base64: string }>): Promise<{ model: string; answer: string } | null>;
  sleep(ms: number): Promise<void>;
}

/** True when a build changed something a person would see. */
export function changesScreens(files: readonly string[]): boolean {
  return files.some((file) => {
    const path = file.replace(/\\/g, '/');
    return SCREEN_FILE.test(path) && !TEST_FILE.test(path);
  });
}

/**
 * True for a project with pages to open. Anything else is left alone: a start script can be a service that does real
 * work, such as sending messages, and is not run just to see whether it starts.
 */
export async function hasFrontEnd(projectPath: string): Promise<boolean> {
  if (await isFile(join(projectPath, 'manage.py')) || await isFile(join(projectPath, 'index.html'))) return true;
  try {
    const manifest = JSON.parse(await readFile(join(projectPath, 'package.json'), 'utf8')) as { dependencies?: object; devDependencies?: object };
    const used = { ...manifest.dependencies, ...manifest.devDependencies };
    return FRONT_END.some((name) => name in used);
  } catch {
    return false;
  }
}

export class DesktopAppCheck {
  constructor(private readonly ports: AppCheckPorts) {}

  /** Starts the app and loads its first page. Null when this project or this computer cannot be checked that way. */
  async gate(projectId: string, projectPath: string): Promise<GateRun | null> {
    if (!(await hasFrontEnd(projectPath))) return null;
    return this.withTab(projectId, projectPath, async (url) => {
      await this.ports.browser('browser_navigate', { url });
      await this.ports.sleep(SETTLE_MS);
      const read = await this.ports.browser('browser_evaluate', { function: DEV_PROBE_SCRIPT });
      if (read === null) return null;
      const verdict = judgeDevProbe(parseDevProbe(textOf(read)));
      return { gate: APP_GATE, passed: verdict.ok, output: verdict.problem || `The first page drew at ${url}.` };
    }, (problem) => ({ gate: APP_GATE, passed: false, output: `The app would not start: ${problem}` }));
  }

  /** What a vision model makes of the first page at phone and desktop width, in one note. Null when nobody can look. */
  async screens(projectId: string, projectPath: string): Promise<string | null> {
    if (!(await hasFrontEnd(projectPath))) return null;
    return this.withTab(projectId, projectPath, async (url) => {
      await this.ports.browser('browser_navigate', { url });
      const images: Array<{ mediaType: string; base64: string }> = [];
      for (const name of ['phone', 'desktop']) {
        const size = UI_CHECK_VIEWPORTS.find((viewport) => viewport.name === name);
        if (!size) continue;
        await this.ports.browser('browser_resize', { width: size.width, height: size.height });
        await this.ports.sleep(SETTLE_MS);
        const shot = imageOf(await this.ports.browser('browser_take_screenshot', { type: 'png' }));
        if (shot) images.push({ mediaType: 'image/png', base64: shot });
      }
      if (!images.length) return null;
      const seen = await this.ports.look(SCREEN_QUESTION, images);
      return seen ? `${seen.model} looked at the home page: ${seen.answer.trim()}` : null;
    }, () => null);
  }

  /**
   * Runs `work` on the app's address in a browser tab of its own, so the tab somebody is looking at is never moved or
   * resized. A server already running is used and left running; one started here is stopped afterwards.
   */
  private async withTab<T>(projectId: string, projectPath: string, work: (url: string) => Promise<T>, notStarted: (problem: string) => T): Promise<T | null> {
    // Asked first, so no server is started on a computer with no browser to open it.
    if (await this.ports.browser('browser_tabs', { action: 'list' }) === null) return null;
    const running = await this.ports.preview.status(projectId, projectPath);
    let started = false;
    try {
      // A server that has stopped keeps the address it had.
      let url = running.status === 'running' ? running.url : null;
      if (!url) {
        started = true;
        try {
          url = await waitForPreviewUrl(this.ports.preview, projectId, projectPath, { sleep: (ms) => this.ports.sleep(ms) });
        } catch (error) {
          const problem = error instanceof Error ? error.message : String(error);
          // Not knowing how to start a project says nothing about the work.
          return /No start command/i.test(problem) ? null : notStarted(problem);
        }
      }
      await this.ports.browser('browser_tabs', { action: 'new' });
      try {
        return await work(url);
      } finally {
        await this.ports.browser('browser_tabs', { action: 'close' }).catch(() => undefined);
      }
    } finally {
      if (started) await this.ports.preview.stop(projectId, projectPath).catch(() => undefined);
    }
  }
}

async function isFile(path: string): Promise<boolean> {
  return stat(path).then((found) => found.isFile(), () => false);
}

function records(blocks: unknown[] | null): Array<Record<string, unknown>> {
  return (blocks ?? []).filter((block): block is Record<string, unknown> => Boolean(block) && typeof block === 'object');
}

function textOf(blocks: unknown[] | null): string {
  return records(blocks).map((block) => (block.type === 'text' && typeof block.text === 'string' ? block.text : '')).join('');
}

function imageOf(blocks: unknown[] | null): string | null {
  const image = records(blocks).find((block) => block.type === 'image' && typeof block.data === 'string');
  return image ? image.data as string : null;
}
