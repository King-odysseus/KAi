import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { AgentId } from '@kai/contracts';
import { AGENT_NPM_PACKAGES, agentCliCommand } from './agent-runtime';

/** How often the startup check may actually update, so a busy day does not reinstall the CLIs every launch. */
export const AUTO_UPDATE_INTERVAL_MS = 24 * 60 * 60_000;

export interface CliUpdateCommand {
  command: string;
  args: string[];
}

/**
 * The npm global update for an agent KAI installs, or null for the ones it does not. The package names come from
 * the same map the install command uses, so there is only one list to keep true.
 */
export function updateCommandFor(agentId: AgentId): CliUpdateCommand | null {
  const pkg = AGENT_NPM_PACKAGES[agentId];
  if (!pkg) return null;
  return { command: 'npm', args: ['install', '-g', `${pkg}@latest`] };
}

export interface AgentUpdateRunner {
  /** The CLI's current version line, or null when the CLI is not installed. */
  readVersion(agentId: AgentId): Promise<string | null>;
  /** Runs a command to completion and resolves with its combined output; rejects when it fails. */
  run(command: string, args: string[]): Promise<string>;
}

export interface AgentUpdateResult {
  updated: boolean;
  from?: string;
  to?: string;
  detail: string;
}

/**
 * Updates each agent through npm, one at a time. Never throws: an agent that is not installed, already current, or
 * fails to update comes back as a reported result, so one bad package cannot end the sweep or the app.
 */
export async function updateAgents(
  agentIds: readonly AgentId[],
  runner: AgentUpdateRunner,
): Promise<Record<string, AgentUpdateResult>> {
  const results: Record<string, AgentUpdateResult> = {};
  for (const agentId of agentIds) {
    results[agentId] = await updateOneAgent(agentId, runner);
  }
  return results;
}

async function updateOneAgent(agentId: AgentId, runner: AgentUpdateRunner): Promise<AgentUpdateResult> {
  const command = updateCommandFor(agentId);
  if (!command) return { updated: false, detail: 'KAI does not install this agent through npm, so it is not updated here.' };
  let from: string | null = null;
  try {
    from = await runner.readVersion(agentId);
    if (from === null) return { updated: false, detail: 'Not installed; nothing to update.' };
    await runner.run(command.command, command.args);
    const to = await runner.readVersion(agentId);
    if (to === null) return { updated: false, from, detail: 'The CLI no longer reports a version after the update.' };
    if (to === from) return { updated: false, from, to, detail: 'Already up to date.' };
    return { updated: true, from, to, detail: `Updated from ${from} to ${to}.` };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { updated: false, ...(from !== null ? { from } : {}), detail: `The update failed: ${detail}` };
  }
}

export interface AutoUpdateDecisionInput {
  enabled: boolean;
  /** When the last sweep ran, epoch milliseconds, or null when it has never run. */
  lastRunAt: number | null;
  now: number;
  /** True while a conversation run, autopilot turn or schedule is active; the sweep waits for it. */
  busy: boolean;
  intervalMs?: number;
}

export type AutoUpdateDecision =
  | { run: true }
  | { run: false; reason: 'disabled' | 'busy' | 'interval-not-elapsed' };

/** The pure decision behind the startup hook: on, not busy, and the last sweep is old enough. */
export function maybeUpdateAgents(input: AutoUpdateDecisionInput): AutoUpdateDecision {
  const interval = input.intervalMs ?? AUTO_UPDATE_INTERVAL_MS;
  if (!input.enabled) return { run: false, reason: 'disabled' };
  if (input.busy) return { run: false, reason: 'busy' };
  if (input.lastRunAt !== null && input.now - input.lastRunAt < interval) return { run: false, reason: 'interval-not-elapsed' };
  return { run: true };
}

/** Remembers when the last sweep ran, so the once-a-day rule survives a restart. */
export class CliAutoUpdateStore {
  constructor(private readonly filePath: string) {}

  read(): { lastRunAt: number | null } {
    try {
      if (!existsSync(this.filePath)) return { lastRunAt: null };
      const parsed = JSON.parse(readFileSync(this.filePath, 'utf8')) as { lastRunAt?: unknown };
      return { lastRunAt: typeof parsed.lastRunAt === 'number' && Number.isFinite(parsed.lastRunAt) ? parsed.lastRunAt : null };
    } catch {
      return { lastRunAt: null };
    }
  }

  write(state: { lastRunAt: number | null }): void {
    try {
      mkdirSync(path.dirname(this.filePath), { recursive: true });
      writeFileSync(this.filePath, JSON.stringify(state, null, 2));
    } catch {
      // A store that cannot be written only means the next launch may sweep again; never fatal.
    }
  }
}

/** The real runner: spawns the CLI for versions and npm for the update, the way the rest of KAI spawns on Windows. */
export function createSpawnRunner(): AgentUpdateRunner {
  return {
    readVersion(agentId) {
      return new Promise((resolve) => {
        const child = spawn(agentCliCommand(agentId), ['--version'], {
          shell: process.platform === 'win32',
          windowsHide: true,
          env: process.env,
        });
        let output = '';
        let settled = false;
        const finish = (value: string | null): void => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(value);
        };
        const timer = setTimeout(() => {
          try { child.kill(); } catch { /* already exited */ }
          finish(null);
        }, 10_000);
        timer.unref?.();
        child.stdout?.on('data', (chunk) => { output += chunk.toString(); });
        child.on('error', () => finish(null));
        child.on('close', (code) => finish(code === 0 && output.trim() ? output.trim().split('\n')[0]!.trim() : null));
      });
    },
    run(command, args) {
      return new Promise((resolve, reject) => {
        const child = spawn(command, args, {
          shell: process.platform === 'win32',
          windowsHide: true,
          env: process.env,
        });
        let output = '';
        let settled = false;
        const finish = (done: () => void): void => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          done();
        };
        const timer = setTimeout(() => {
          try { child.kill(); } catch { /* already exited */ }
          finish(() => reject(new Error(`${command} ${args.join(' ')} timed out.`)));
        }, 10 * 60_000);
        timer.unref?.();
        child.stdout?.on('data', (chunk) => { output += chunk.toString(); });
        child.stderr?.on('data', (chunk) => { output += chunk.toString(); });
        child.on('error', (error) => finish(() => reject(error)));
        child.on('close', (code) => finish(() => {
          if (code === 0) resolve(output.trim());
          else reject(new Error(`${command} exited with ${code}: ${output.trim().slice(-500) || 'no output'}`));
        }));
      });
    },
  };
}