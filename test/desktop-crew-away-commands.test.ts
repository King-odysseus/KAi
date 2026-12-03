import { describe, expect, it } from 'vitest';
import { createDefaultCrewConfig, crewConfigSchema, crewRunSchema } from '@kai/contracts';
import type { CrewRun } from '@kai/contracts';
import { DesktopCrewRunner } from '../apps/desktop/src/main/crew-runner';

const at = '2026-12-03T00:00:00.000Z';

function run(): CrewRun {
  return crewRunSchema.parse({
    schemaVersion: 1, id: 'crew-test', projectId: 'project-test', goal: 'Build it', status: 'running',
    config: crewConfigSchema.parse(createDefaultCrewConfig('claude', 'codex')),
    tasks: [], feed: [], startedAt: at, updatedAt: at,
    away: { enabled: true, minutes: 0, since: at, picked: [] },
  });
}

async function decide(command: string, tool = 'run_command'): Promise<unknown> {
  const live = run();
  const self = { get: async () => live, commit: async () => undefined, info: (value: CrewRun) => value, now: () => new Date(at) };
  const method = (DesktopCrewRunner.prototype as unknown as { decideToolApproval: (...args: unknown[]) => Promise<unknown> }).decideToolApproval;
  return method.call(self, { run: live, cancelled: false, children: new Set(), runQuestionContinues: new Map() }, {
    requestId: 'r1', tool, title: 'Run a project command?', risk: 'high',
    detail: `Commands run with your permissions.\n\n${JSON.stringify({ command }, null, 2)}`,
  });
}

describe('commands while the person is away', () => {
  it('runs ordinary project commands, although every command is marked high risk', async () => {
    for (const command of ['echo ok', 'npm --prefix app test 2>&1 | tail -40', 'cd app && npm run typecheck', 'mkdir -p app/app', 'npm test -- permission-policy']) {
      expect(await decide(command), command).toBe(true);
    }
    expect(await decide('npm test', 'mcp_kai-terminal_terminal_run')).toBe(true);
  });

  it('refuses publishing and destructive commands, and says why', async () => {
    for (const command of ['git push origin main', 'rm -rf app', 'npm publish']) {
      expect(await decide(command), command).toMatchObject({ approved: false, reason: expect.stringContaining('away') });
    }
  });
});
