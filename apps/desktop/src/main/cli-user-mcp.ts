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

const serverKey = (server: McpServerSettings): string => server.id.replace(/[^A-Za-z0-9_-]/g, '-');

const defaultDirectory = (): string => path.join(tmpdir(), 'kai-cli-mcp');

/**
 * The tools the person added under MCP servers that a command-line run may be given.
 *
 * A server that needs a stored credential is left out: the key would have to go where the agent can read it.
 */
function offeredServers(agent: AgentId, servers: readonly McpServerSettings[], policies?: PolicySettings): McpServerSettings[] {
  return servers.filter((server) => server.enabled
    && !BUILT_IN.has(server.id)
    && !policyDenies(policies, 'mcp', server.id) && !policyDenies(policies, 'mcp', server.name)
    && Object.keys(server.transport === 'http' ? server.headerCredentialIds : server.envCredentialIds).length === 0
    // Claude's config has no working folder, so a server that needs one would start in the wrong place.
    && !(agent === 'claude' && server.transport !== 'http' && server.cwd));
}

/** Writes a config file named by its content, so runs with the same tools share one and never overwrite each other's. */
function writeConfig(value: unknown, directory: string): string {
  const content = JSON.stringify(value, null, 2);
  const file = path.join(directory, `${createHash('sha256').update(content).digest('hex').slice(0, 16)}.json`);
  mkdirSync(directory, { recursive: true });
  writeFileSync(file, content);
  return file;
}

/** Qwen Code and Gemini CLI share a shape. `url` means the old SSE transport to them, so HTTP goes in `httpUrl`. */
const geminiShape = (servers: McpServerSettings[]): Record<string, unknown> => Object.fromEntries(servers.map((server) => [serverKey(server), server.transport === 'http'
  ? { httpUrl: server.url }
  : { command: server.command, args: server.args, ...(server.cwd ? { cwd: server.cwd } : {}) }]));

/**
 * The person's tools as flags for one Claude, Codex or Qwen run. Nothing is written to the CLI's own settings, so
 * removing or switching off a tool in KAI takes it away from the next run.
 *
 * Gemini is left out: it has no flag, and it refuses a settings file kept anywhere the person's account can write.
 */
export function userMcpArgs(
  agent: AgentId,
  servers: readonly McpServerSettings[],
  policies?: PolicySettings,
  directory = defaultDirectory(),
): string[] {
  if (agent !== 'claude' && agent !== 'codex' && agent !== 'qwen') return [];
  const offered = offeredServers(agent, servers, policies);
  if (offered.length === 0) return [];

  if (agent === 'codex') {
    return offered.flatMap((server) => {
      const name = `mcp_servers.${serverKey(server)}`;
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

  const mcpServers = agent === 'qwen'
    ? geminiShape(offered)
    : Object.fromEntries(offered.map((server) => [serverKey(server), server.transport === 'http'
      ? { type: 'http', url: server.url }
      : { type: 'stdio', command: server.command, args: server.args }]));
  return ['--mcp-config', writeConfig({ mcpServers }, directory)];
}
