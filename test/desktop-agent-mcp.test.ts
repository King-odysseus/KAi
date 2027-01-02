import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  PLAYWRIGHT_MCP_FEATURE_ID,
  PLAYWRIGHT_MCP_SERVER_ID,
  createDefaultSettings,
} from '../packages/contracts/src';
import {
  installCognitive1McpForAgents,
  installKaiTerminalMcpForAgents,
  preparePlaywrightMcpSettings,
  withPlaywrightMcpSetting,
} from '../apps/desktop/src/main/agent-mcp-config';
import { PLAYWRIGHT_MCP_VERSION } from '../apps/desktop/src/main/playwright-host';

const directories: string[] = [];

async function temporaryHome(): Promise<string> {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'kai-playwright-mcp-'));
  directories.push(directory);
  return directory;
}

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true })));
});

describe('Playwright MCP installation', () => {
  it('ships the desktop MCP entry but leaves the CLI completion marker unset', () => {
    const settings = createDefaultSettings();
    expect(settings.mcpServers).toEqual([
      expect.objectContaining({
        id: PLAYWRIGHT_MCP_SERVER_ID,
        command: 'npx',
        args: ['-y', '@playwright/mcp@latest'],
      }),
    ]);
    expect(settings.installedFeatures).not.toContain(PLAYWRIGHT_MCP_FEATURE_ID);
  });

  it('normalizes the desktop launcher for Node on Windows', () => {
    const updated = withPlaywrightMcpSetting(createDefaultSettings(), 'win32');
    expect(updated.changed).toBe(true);
    expect(updated.settings.mcpServers[0]).toMatchObject({
      id: PLAYWRIGHT_MCP_SERVER_ID,
      command: 'cmd.exe',
      args: ['/d', '/s', '/c', 'npx -y @playwright/mcp@latest'],
    });
  });

  it('installs for every CLI without discarding existing configuration', async () => {
    const home = await temporaryHome();
    await fs.writeFile(
      path.join(home, '.claude.json'),
      JSON.stringify({ theme: 'dark', mcpServers: { existing: { command: 'node', args: ['server.js'] } } }),
    );
    await fs.mkdir(path.join(home, '.codex'), { recursive: true });
    await fs.writeFile(path.join(home, '.codex', 'config.toml'), 'model = "gpt-5.5"\n');
    await fs.mkdir(path.join(home, '.qwen'), { recursive: true });
    await fs.writeFile(
      path.join(home, '.qwen', 'settings.json'),
      JSON.stringify({ model: { name: 'qwen-proxy' }, mcpServers: {} }),
    );

    const prepared = await preparePlaywrightMcpSettings(createDefaultSettings(), {
      homeDirectory: home,
      platform: 'win32',
    });

    expect(prepared.agentsInstalled).toBe(true);
    expect(prepared.cliResults).toHaveLength(4);
    expect(prepared.cliResults.every((result) => !result.error && result.changed)).toBe(true);
    expect(prepared.settings.installedFeatures).toContain(PLAYWRIGHT_MCP_FEATURE_ID);

    const claude = JSON.parse(await fs.readFile(path.join(home, '.claude.json'), 'utf8')) as Record<string, unknown>;
    expect(claude.theme).toBe('dark');
    expect(claude.mcpServers).toMatchObject({
      existing: { command: 'node', args: ['server.js'] },
      playwright: { command: 'npx', args: ['-y', `@playwright/mcp@${PLAYWRIGHT_MCP_VERSION}`] },
    });

    const codex = await fs.readFile(path.join(home, '.codex', 'config.toml'), 'utf8');
    expect(codex).toContain('model = "gpt-5.5"');
    expect(codex).toContain('[mcp_servers.playwright]');
    expect(codex).toContain(`args = ["-y", "@playwright/mcp@${PLAYWRIGHT_MCP_VERSION}"]`);

    const qwen = JSON.parse(await fs.readFile(path.join(home, '.qwen', 'settings.json'), 'utf8')) as Record<string, unknown>;
    expect(qwen.model).toEqual({ name: 'qwen-proxy' });
    expect(qwen.mcpServers).toMatchObject({ playwright: { command: 'npx' } });

    const gemini = JSON.parse(await fs.readFile(path.join(home, '.gemini', 'settings.json'), 'utf8')) as Record<string, unknown>;
    expect(gemini.mcpServers).toMatchObject({ playwright: { command: 'npx' } });
  });

  it('is idempotent after every CLI has been configured', async () => {
    const home = await temporaryHome();
    const first = await preparePlaywrightMcpSettings(createDefaultSettings(), {
      homeDirectory: home,
      platform: 'win32',
    });
    const second = await preparePlaywrightMcpSettings(first.settings, {
      homeDirectory: home,
      platform: 'win32',
    });

    expect(second.changed).toBe(false);
    expect(second.cliResults).toEqual([]);
    expect(second.agentsInstalled).toBe(true);
    expect(second.settings.installedFeatures.filter((feature) => feature === PLAYWRIGHT_MCP_FEATURE_ID)).toHaveLength(1);
  });

  it('does not mark installation complete when one agent configuration fails', async () => {
    const home = await temporaryHome();
    await fs.mkdir(path.join(home, '.qwen', 'settings.json'), { recursive: true });

    const prepared = await preparePlaywrightMcpSettings(createDefaultSettings(), {
      homeDirectory: home,
      platform: 'win32',
    });

    expect(prepared.agentsInstalled).toBe(false);
    expect(prepared.cliResults.find((result) => result.agent === 'qwen')?.error).toBeTruthy();
    expect(prepared.settings.installedFeatures).not.toContain(PLAYWRIGHT_MCP_FEATURE_ID);
  });

  it('registers the authenticated Cognitive1 HTTP MCP endpoint for every CLI', async () => {
    const home = await temporaryHome();
    await fs.writeFile(path.join(home, '.claude.json'), JSON.stringify({ theme: 'dark' }));
    await fs.mkdir(path.join(home, '.codex'), { recursive: true });
    await fs.writeFile(path.join(home, '.codex', 'config.toml'), 'model = "gpt-5.5"\n');

    const results = await installCognitive1McpForAgents({
      homeDirectory: home,
      endpoint: 'http://127.0.0.1:9877',
      token: 'brain-token',
    });

    expect(results.every((result) => !result.error && result.changed)).toBe(true);
    expect(results.filter((result) => result.backupPath)).toHaveLength(2);

    const claude = JSON.parse(await fs.readFile(path.join(home, '.claude.json'), 'utf8')) as {
      mcpServers: Record<string, unknown>;
    };
    expect(claude.mcpServers.cognitive1).toEqual({
      type: 'http',
      url: 'http://127.0.0.1:9877/mcp',
      headers: { Authorization: 'Bearer brain-token' },
    });

    const qwen = JSON.parse(await fs.readFile(path.join(home, '.qwen', 'settings.json'), 'utf8')) as {
      mcpServers: Record<string, unknown>;
    };
    expect(qwen.mcpServers.cognitive1).toEqual({
      httpUrl: 'http://127.0.0.1:9877/mcp',
      headers: { Authorization: 'Bearer brain-token' },
    });
    const gemini = JSON.parse(await fs.readFile(path.join(home, '.gemini', 'settings.json'), 'utf8')) as {
      mcpServers: Record<string, unknown>;
    };
    expect(gemini.mcpServers.cognitive1).toEqual(qwen.mcpServers.cognitive1);

    const codex = await fs.readFile(path.join(home, '.codex', 'config.toml'), 'utf8');
    expect(codex).toContain('model = "gpt-5.5"');
    expect(codex).toContain('# >>> KAI cognitive1 MCP');
    expect(codex).toContain('[mcp_servers.cognitive1]');
    expect(codex).toContain('url = "http://127.0.0.1:9877/mcp"');
    expect(codex).toContain('http_headers = { Authorization = "Bearer brain-token" }');
  });

  it('reconciles a stale Cognitive1 entry and is idempotent once current', async () => {
    const home = await temporaryHome();
    await fs.writeFile(path.join(home, '.claude.json'), JSON.stringify({
      mcpServers: {
        cognitive1: { type: 'http', url: 'http://127.0.0.1:9999/mcp', headers: { Authorization: 'Bearer stale' } },
      },
    }));
    await fs.mkdir(path.join(home, '.codex'), { recursive: true });
    await fs.writeFile(path.join(home, '.codex', 'config.toml'), [
      '[mcp_servers.cognitive1]',
      'url = "http://127.0.0.1:9999/mcp"',
      'http_headers = { Authorization = "Bearer stale" }',
      '',
      '[mcp_servers.existing]',
      'command = "keep-me"',
      '',
    ].join('\n'));

    const first = await installCognitive1McpForAgents({
      homeDirectory: home,
      endpoint: 'http://127.0.0.1:9877/mcp',
      token: 'fresh-token',
    });
    expect(first.every((result) => !result.error && result.changed)).toBe(true);

    const claude = JSON.parse(await fs.readFile(path.join(home, '.claude.json'), 'utf8')) as {
      mcpServers: Record<string, { url: string }>;
    };
    expect(claude.mcpServers.cognitive1.url).toBe('http://127.0.0.1:9877/mcp');
    const codex = await fs.readFile(path.join(home, '.codex', 'config.toml'), 'utf8');
    expect(codex).toContain('[mcp_servers.existing]');
    expect(codex).toContain('command = "keep-me"');
    expect(codex).toContain('http://127.0.0.1:9877/mcp');
    expect(codex).not.toContain('http://127.0.0.1:9999/mcp');

    const second = await installCognitive1McpForAgents({
      homeDirectory: home,
      endpoint: 'http://127.0.0.1:9877/mcp',
      token: 'fresh-token',
    });
    expect(second.every((result) => !result.error && !result.changed)).toBe(true);
  });
});

describe('KAI terminal MCP installation', () => {
  it('writes the live endpoint to every CLI agent and rewrites it when the launch changes it', async () => {
    const home = await temporaryHome();
    const first = await installKaiTerminalMcpForAgents({ homeDirectory: home, endpoint: 'http://127.0.0.1:50001/mcp', authorization: 'Bearer one' });
    expect(first.every((result) => !result.error && result.changed)).toBe(true);
    const claude = JSON.parse(await fs.readFile(path.join(home, '.claude.json'), 'utf8')) as { mcpServers: Record<string, unknown> };
    expect(claude.mcpServers['kai-terminal']).toEqual({ type: 'http', url: 'http://127.0.0.1:50001/mcp', headers: { Authorization: 'Bearer one' } });
    expect(await fs.readFile(path.join(home, '.codex', 'config.toml'), 'utf8')).toContain('url = "http://127.0.0.1:50001/mcp"');

    const same = await installKaiTerminalMcpForAgents({ homeDirectory: home, endpoint: 'http://127.0.0.1:50001/mcp', authorization: 'Bearer one' });
    expect(same.some((result) => result.changed)).toBe(false);
    const next = await installKaiTerminalMcpForAgents({ homeDirectory: home, endpoint: 'http://127.0.0.1:50002/mcp', authorization: 'Bearer two' });
    expect(next.every((result) => result.changed)).toBe(true);
    const codex = await fs.readFile(path.join(home, '.codex', 'config.toml'), 'utf8');
    expect(codex).toContain('50002');
    expect(codex).not.toContain('50001');
  });
});
