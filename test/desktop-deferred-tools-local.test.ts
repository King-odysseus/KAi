import { describe, expect, it } from 'vitest';
import { deferExternalTools, preloadToolNames, TOOL_SEARCH_NAME } from '../apps/desktop/src/main/deferred-tools';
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
