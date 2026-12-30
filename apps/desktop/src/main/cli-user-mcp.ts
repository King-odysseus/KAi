import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  KAI_TERMINAL_MCP_SERVER_ID,
  KAI_WINDOW_MCP_SERVER_ID,
  OPENPENCIL_MCP_SERVER_ID,
  PLAYWRIGHT_MCP_SERVER_ID,
  policyDenies,
  type AgentId,
  type McpServerSettings,
  type PolicySettings,
} from '@kai/contracts';

/** KAI writes these into each CLI's own settings file, so a run already has them. */
const BUILT_IN = new Set<string>([PLAYWRIGHT_MCP_SERVER_ID, OPENPENCIL_MCP_SERVER_ID, KAI_TERMINAL_MCP_SERVER_ID, KAI_WINDOW_MCP_SERVER_ID]);

/** A TOML string. The literal form is preferred: it has no double quotes for a Windows .cmd shim to trip on. */
const tomlString = (value: string): string => (/['\r\n]/.test(value) ? JSON.stringify(value) : `'${value}'`);

/**
 * The tools the person added under MCP servers, as flags for one Claude or Codex run. Nothing is written to the CLI's
 * own settings, so removing or switching off a tool in KAI takes it away from the next run.
 *
 * A server that needs a stored credential is left out: the key would have to go where the agent can read it.
 */
export function userMcpArgs(
  agent: AgentId,
  servers: readonly McpServerSettings[],
  policies?: PolicySettings,
  directory = path.join(tmpdir(), 'kai-cli-mcp'),
): string[] {
  if (agent !== 'claude' && agent !== 'codex') return [];
  const offered = servers.filter((server) => server.enabled
    && !BUILT_IN.has(server.id)
    && !policyDenies(policies, 'mcp', server.id) && !policyDenies(policies, 'mcp', server.name)
    && Object.keys(server.transport === 'http' ? server.headerCredentialIds : server.envCredentialIds).length === 0
    // Claude's config has no working folder, so a server that needs one would start in the wrong place.
    && !(agent === 'claude' && server.transport !== 'http' && server.cwd));
  if (offered.length === 0) return [];
  const key = (server: McpServerSettings): string => server.id.replace(/[^A-Za-z0-9_-]/g, '-');

  if (agent === 'codex') {
    return offered.flatMap((server) => {
      const name = `mcp_servers.${key(server)}`;
      const values = server.transport === 'http'
        ? [`${name}.url=${tomlString(server.url)}`]
        : [
            `${name}.command=${tomlString(server.command)}`,
            `${name}.args=[${server.args.map(tomlString).join(',')}]`,
            ...(server.cwd ? [`${name}.cwd=${tomlString(server.cwd)}`] : []),
          ];
      return values.flatMap((value) => ['-c', value]);
    });
  }

  const content = JSON.stringify({
    mcpServers: Object.fromEntries(offered.map((server) => [key(server), server.transport === 'http'
      ? { type: 'http', url: server.url }
      : { type: 'stdio', command: server.command, args: server.args }])),
  }, null, 2);
  // Named by content, so runs with the same tools share a file and never overwrite each other's.
  const file = path.join(directory, `${createHash('sha256').update(content).digest('hex').slice(0, 16)}.json`);
  mkdirSync(directory, { recursive: true });
  writeFileSync(file, content);
  return ['--mcp-config', file];
}
