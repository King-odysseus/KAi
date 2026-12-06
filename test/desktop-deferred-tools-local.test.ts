import { describe, expect, it } from 'vitest';
import { deferExternalTools, preloadToolNames, TOOL_SEARCH_NAME } from '../apps/desktop/src/main/deferred-tools';
import { policyFilteredExternalTools } from '../apps/desktop/src/main/direct-provider-runtime';
import type { ExternalToolPort } from '../apps/desktop/src/main/project-tools';

const tool = (name: string, server = 'Example'): unknown => ({
  type: 'function', name, description: `MCP server ${server}: Tool ${name}`, parameters: { type: 'object', properties: {} },
});

const portOf = (definitions: unknown[]): ExternalToolPort => ({
  definitions: async () => definitions,
  policy: () => ({ decision: 'allow' }),
  execute: async (name) => ({ ok: true, output: name }),
});

describe('local deferred tools options', () => {
  it('keeps selected tools out of the catalogue and provides a live array with preloads', async () => {
    const defs = [tool('mcp_keep_this'), tool('mcp_playwright_browser_navigate', 'Playwright'), tool('mcp_playwright_browser_snapshot', 'Playwright'), ...Array.from({ length: 12 }, (_, i) => tool(`mcp_other_${i}`))];
    const port = deferExternalTools(portOf(defs), { force: true, keep: ['mcp_keep_this'], task: 'Check the website' })!;
    const live = await port.definitions() as Array<{ name: string; description?: string }>;
    expect(live.map((entry) => entry.name)).toEqual([TOOL_SEARCH_NAME, 'mcp_keep_this', 'mcp_playwright_browser_navigate', 'mcp_playwright_browser_snapshot']);
    expect(live[0]?.description).not.toContain('mcp_keep_this');
    await port.execute(TOOL_SEARCH_NAME, { query: 'select:mcp_playwright_browser_navigate' });
    expect(live.filter((entry) => entry.name === 'mcp_playwright_browser_navigate')).toHaveLength(1);
  });

  it('matches intent by whole words and only returns names present in the catalogue', () => {
    const names = ['mcp_playwright-browser_browser_navigate', 'mcp_playwright_browser_click', 'mcp_open-pencil_get_node', 'mcp_open-pencil_render', 'mcp_other_browser_navigate'];
    expect(preloadToolNames('Fix pagination in the package builder', names)).toEqual([]);
    expect(preloadToolNames('Check this page and match the design', names)).toEqual([
      'mcp_playwright-browser_browser_navigate', 'mcp_playwright_browser_click', 'mcp_open-pencil_get_node', 'mcp_open-pencil_render',
    ]);
  });

  it('describes all servers and resolves unprefixed select names within one server', async () => {
    const defs = [tool('mcp_alpha_read', 'Alpha'), tool('mcp_beta_read', 'Beta'), ...Array.from({ length: 12 }, (_, i) => tool(`mcp_misc_${i}`, 'Misc'))];
    const port = deferExternalTools(portOf(defs), true)!;
    const live = await port.definitions() as Array<{ name: string; description?: string }>;
    expect(live[0]?.description).toContain('Alpha');
    expect(live[0]?.description).toContain('Beta');
    await port.execute(TOOL_SEARCH_NAME, { query: 'select:read' });
    expect(live.map((entry) => entry.name)).not.toContain('mcp_alpha_read');

    const sameServer = deferExternalTools(portOf([tool('mcp_alpha_read', 'Alpha'), tool('mcp_alpha_write', 'Alpha'), ...Array.from({ length: 12 }, (_, i) => tool(`mcp_misc_${i}`, 'Misc'))]), true)!;
    const sameLive = await sameServer.definitions() as Array<{ name: string }>;
    await sameServer.execute(TOOL_SEARCH_NAME, { query: 'select:read' });
    expect(sameLive.map((entry) => entry.name)).toContain('mcp_alpha_read');
  });
});

describe('a job keeps one tool list', () => {
  it('starts a later run with the tools an earlier run loaded', async () => {
    const defs = Array.from({ length: 14 }, (_, i) => tool(`mcp_misc_${i}`, 'Misc'));
    const remembered = new Set<string>();
    const first = deferExternalTools(portOf(defs), { force: true, remembered })!;
    const liveFirst = await first.definitions() as Array<{ name: string }>;
    await first.execute(TOOL_SEARCH_NAME, { query: 'select:mcp_misc_3' });
    expect(liveFirst).toHaveLength(2);
    const second = deferExternalTools(portOf(defs), { force: true, remembered })!;
    const liveSecond = await second.definitions() as Array<{ name: string }>;
    expect(liveSecond.map((entry) => entry.name)).toEqual([TOOL_SEARCH_NAME, 'mcp_misc_3']);
  });

  it('refuses only the outside tools it hid, and leaves built-in names to the project policy', async () => {
    const port = policyFilteredExternalTools({
      definitions: async () => [tool('mcp_a_read'), tool('mcp_a_write')],
      policy: (name) => (name === 'mcp_a_write' ? { decision: 'deny', reason: 'no' } : { decision: 'allow' }),
      execute: async () => undefined,
    }, 'plan');
    expect((await port.definitions()).map((entry) => (entry as { name: string }).name)).toEqual(['mcp_a_read']);
    expect(port.policy('mcp_a_write', 'plan')?.decision).toBe('deny');
    expect(port.policy('write_file', 'full')?.decision).not.toBe('deny');
  });

  it('offers tools matching keepMatching in full, even for a small model', async () => {
    const defs = [tool('mcp_kai-terminal_terminal_run', 'kai-terminal'), ...Array.from({ length: 12 }, (_, i) => tool(`mcp_other_${i}`))];
    const port = deferExternalTools(portOf(defs), { force: true, keepMatching: /^mcp[-_]kai[-_]terminal[-_]terminal[-_]/ })!;
    const live = await port.definitions() as Array<{ name: string }>;
    expect(live.map((entry) => entry.name)).toEqual([TOOL_SEARCH_NAME, 'mcp_kai-terminal_terminal_run']);
  });

  it('keeps a tool preloaded for one task on the next task, whose words would not preload it', async () => {
    const defs = [tool('mcp_playwright_browser_navigate', 'Playwright'), ...Array.from({ length: 12 }, (_, index) => tool(`mcp_misc_${index}`))];
    const remembered = new Set<string>();
    const first = await deferExternalTools(portOf(defs), { force: true, task: 'Check the page in the browser', remembered })!.definitions() as Array<{ name: string }>;
    const second = await deferExternalTools(portOf(defs), { force: true, task: 'Rename a variable', remembered })!.definitions() as Array<{ name: string }>;
    expect(second.map((entry) => entry.name)).toEqual(first.map((entry) => entry.name));
  });
});
