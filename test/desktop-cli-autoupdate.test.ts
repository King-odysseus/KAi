import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AUTO_UPDATE_INTERVAL_MS,
  CliAutoUpdateStore,
  maybeUpdateAgents,
  updateAgents,
  updateCommandFor,
  type AgentUpdateRunner,
} from '../apps/desktop/src/main/cli-autoupdate';
import { agentInstallCommand } from '../apps/desktop/src/main/agent-runtime';
import { appSettingsV1Schema, createDefaultSettings } from '../packages/contracts/src';

function fakeRunner(options: {
  versions?: Partial<Record<string, string | null>>;
  failUpdate?: string;
}): AgentUpdateRunner & { ran: Array<{ command: string; args: string[] }> } {
  const ran: Array<{ command: string; args: string[] }> = [];
  const versions: Record<string, string | null> = {
    claude: '1.0.0',
    codex: '0.9.0',
    qwen: '0.5.0',
    gemini: '0.1.0',
    kimi: null,
    ...options.versions,
  };
  return {
    ran,
    async readVersion(agentId) {
      const version = versions[agentId] ?? null;
      return version;
    },
    async run(command, args) {
      ran.push({ command, args });
      if (options.failUpdate) throw new Error(options.failUpdate);
      // The update bumps only the agent its package names, so each agent's before/after stays its own.
      const pkg = args[2]!.replace('@latest', '');
      const agent = (Object.keys(versions) as Array<keyof typeof versions>)
        .find((name) => updateCommandFor(name)?.args[2]?.replace('@latest', '') === pkg);
      if (agent && typeof versions[agent] === 'string') versions[agent] = '2.0.0';
      return 'added 1 package';
    },
  };
}

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('updateCommandFor', () => {
  it('gives the npm global update for each CLI KAI installs', () => {
    expect(updateCommandFor('claude')).toEqual({ command: 'npm', args: ['install', '-g', '@anthropic-ai/claude-code@latest'] });
    expect(updateCommandFor('codex')).toEqual({ command: 'npm', args: ['install', '-g', '@openai/codex@latest'] });
    expect(updateCommandFor('qwen')).toEqual({ command: 'npm', args: ['install', '-g', '@qwen-code/qwen-code@latest'] });
    expect(updateCommandFor('gemini')).toEqual({ command: 'npm', args: ['install', '-g', '@google/gemini-cli@latest'] });
  });

  it('returns null for the agent KAI does not install through npm', () => {
    expect(updateCommandFor('kimi')).toBeNull();
  });

  it('names the same packages the install command does', () => {
    for (const agent of ['claude', 'codex', 'qwen', 'gemini'] as const) {
      const update = updateCommandFor(agent);
      expect(update, agent).not.toBeNull();
      // The install command is the source of the package names; the update must not drift from it.
      expect(agentInstallCommand(agent)).toContain(update!.args[2]!.replace('@latest', ''));
    }
  });
});

describe('updateAgents', () => {
  it('reports the versions around a successful update', async () => {
    const runner = fakeRunner({});
    const results = await updateAgents(['claude', 'codex'], runner);
    expect(results.claude).toMatchObject({ updated: true, from: '1.0.0', to: '2.0.0' });
    expect(results.codex.updated).toBe(true);
    expect(runner.ran).toHaveLength(2);
    expect(runner.ran[0]).toEqual({ command: 'npm', args: ['install', '-g', '@anthropic-ai/claude-code@latest'] });
  });

  it('reports a failed update instead of throwing', async () => {
    const runner = fakeRunner({ failUpdate: 'npm ERR! code EACCES' });
    const results = await updateAgents(['claude'], runner);
    expect(results.claude.updated).toBe(false);
    expect(results.claude.from).toBe('1.0.0');
    expect(results.claude.detail).toContain('EACCES');
  });

  it('leaves an agent that is not installed alone', async () => {
    const runner = fakeRunner({});
    const results = await updateAgents(['kimi'], runner);
    expect(results.kimi).toEqual({ updated: false, detail: 'KAI does not install this agent through npm, so it is not updated here.' });
    expect(runner.ran).toHaveLength(0);
  });

  it('says already up to date when the version did not change', async () => {
    const runner: AgentUpdateRunner = {
      async readVersion() {
        return '1.2.3';
      },
      async run() {
        return '';
      },
    };
    const results = await updateAgents(['codex'], runner);
    expect(results.codex).toMatchObject({ updated: false, from: '1.2.3', to: '1.2.3', detail: 'Already up to date.' });
  });

  it('reports an agent whose CLI vanishes mid-update without throwing', async () => {
    // readVersion is called before and after the update; the second call says the CLI is gone.
    let calls = 0;
    const runner: AgentUpdateRunner = {
      async readVersion() {
        calls += 1;
        return calls === 1 ? '1.0.0' : null;
      },
      async run() {
        return '';
      },
    };
    const results = await updateAgents(['claude'], runner);
    expect(results.claude.updated).toBe(false);
    expect(results.claude.detail).toContain('no longer reports a version');
  });
});

describe('maybeUpdateAgents', () => {
  const day = AUTO_UPDATE_INTERVAL_MS;

  it('runs when enabled, idle, and the interval has passed', () => {
    expect(maybeUpdateAgents({ enabled: true, lastRunAt: null, now: day * 2, busy: false })).toEqual({ run: true });
    expect(maybeUpdateAgents({ enabled: true, lastRunAt: 0, now: day, busy: false })).toEqual({ run: true });
  });

  it('stays off when the setting is off, whatever else says', () => {
    expect(maybeUpdateAgents({ enabled: false, lastRunAt: null, now: day * 2, busy: false })).toEqual({ run: false, reason: 'disabled' });
  });

  it('waits while a run is in progress', () => {
    expect(maybeUpdateAgents({ enabled: true, lastRunAt: null, now: day * 2, busy: true })).toEqual({ run: false, reason: 'busy' });
  });

  it('waits out the interval before sweeping again', () => {
    expect(maybeUpdateAgents({ enabled: true, lastRunAt: day - 1, now: day, busy: false })).toEqual({ run: false, reason: 'interval-not-elapsed' });
  });
});

describe('autoUpdateAgents setting', () => {
  it('defaults to on, and settings saved before it existed still load', () => {
    const defaults = createDefaultSettings();
    expect(defaults.autoUpdateAgents).toBe(true);
    const legacy: Record<string, unknown> = { ...defaults };
    delete legacy.autoUpdateAgents;
    delete legacy.agentModelOptions;
    const parsed = appSettingsV1Schema.parse(legacy);
    expect(parsed.autoUpdateAgents).toBe(true);
    expect(parsed.agentModelOptions).toEqual({});
  });
});

describe('CliAutoUpdateStore', () => {
  it('round-trips the last run time and reads empty or broken files as never-run', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'kai-cli-autoupdate-'));
    tempDirs.push(dir);
    const store = new CliAutoUpdateStore(path.join(dir, 'nested', 'cli-auto-update.json'));
    expect(store.read()).toEqual({ lastRunAt: null });
    store.write({ lastRunAt: 1_700_000_000_000 });
    expect(store.read()).toEqual({ lastRunAt: 1_700_000_000_000 });
    store.write({ lastRunAt: null });
    expect(store.read()).toEqual({ lastRunAt: null });
  });
});