import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { McpServerSettings } from '../packages/contracts/src';
import { buildAgentArgs } from '../apps/desktop/src/main/agent-runtime';
import { userMcpArgs } from '../apps/desktop/src/main/cli-user-mcp';

const stdio = (id: string, over: Partial<Record<string, unknown>> = {}): McpServerSettings => ({
  id, name: id, enabled: true, transport: 'stdio', command: 'C:\\Apps\\My Tool\\tool.exe', args: ['mcp'], cwd: null,
  envCredentialIds: {}, ...over,
}) as McpServerSettings;

describe('the person\'s own tools in command-line runs', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'kai-cli-mcp-test-'));

  it('gives Claude a config file with the added tools and leaves out the rest', () => {
    const args = userMcpArgs('claude', [
      stdio('figcraft'),
      stdio('off', { enabled: false }),
      stdio('keyed', { envCredentialIds: { TOKEN: 'x' } }),
      stdio('kai-window'),
    ], undefined, directory);
    expect(args[0]).toBe('--mcp-config');
    const config = JSON.parse(fs.readFileSync(args[1]!, 'utf8'));
    expect(Object.keys(config.mcpServers)).toEqual(['figcraft']);
    expect(config.mcpServers.figcraft).toEqual({ type: 'stdio', command: 'C:\\Apps\\My Tool\\tool.exe', args: ['mcp'] });
  });

  it('gives Codex config overrides without double quotes', () => {
    expect(userMcpArgs('codex', [stdio('figcraft')], undefined, directory)).toEqual([
      '-c', "mcp_servers.figcraft.command='C:\\Apps\\My Tool\\tool.exe'",
      '-c', "mcp_servers.figcraft.args=['mcp']",
    ]);
  });

  it('leaves out a server the policies forbid, and other agents', () => {
    expect(userMcpArgs('claude', [stdio('figcraft')], { deny: [{ kind: 'mcp', name: 'figcraft' }] } as never, directory)).toEqual([]);
    expect(userMcpArgs('qwen', [stdio('figcraft')], undefined, directory)).toEqual([]);
  });

  it('puts the flags into the command line', () => {
    const request = { agent: 'claude' as const, prompt: 'x', autonomy: 'full' as const };
    const args = buildAgentArgs(request, '.', undefined, undefined, undefined, undefined, [], undefined, ['--mcp-config', 'f.json']);
    expect(args.slice(args.indexOf('--mcp-config'), args.indexOf('--mcp-config') + 2)).toEqual(['--mcp-config', 'f.json']);
    const codex = buildAgentArgs({ ...request, agent: 'codex' }, '.', 's1', undefined, undefined, undefined, [], undefined, ['-c', 'a=1']);
    expect(codex).toContain('a=1');
    expect(codex.at(-1)).toBe('-');
  });
});
