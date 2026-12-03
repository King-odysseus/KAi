import { describe, expect, it } from 'vitest';
import { buildAgentArgs } from '../apps/desktop/src/main/agent-runtime';
import { claudeCrewPermissions } from '../apps/desktop/src/main/crew-cli-commands';

const base = { agent: 'claude' as const, prompt: 'x', reasoning: undefined, permissionRules: [] };
const between = (args: string[], from: string, to: string): string[] => args.slice(args.indexOf(from) + 1, args.indexOf(to));

describe('a command-line Claude in a crew while the person is away', () => {
  it('lets a builder run development commands, never publish, and install only when allowed', () => {
    const args = buildAgentArgs({ ...base, autonomy: 'autoEdit', crewCommands: 'build' }, '/p');
    expect(args).toContain('acceptEdits');
    const allowed = between(args, '--allowedTools', '--disallowedTools');
    expect(allowed).toEqual(expect.arrayContaining(['Bash(npm test*)', 'PowerShell(npm test*)', 'Bash(mkdir *)', 'mcp__kai-project']));
    expect(allowed).not.toContain('Bash(npm install*)');
    expect(args).toContain('Bash(git push*)');
    expect(claudeCrewPermissions('build-with-installs').allowed).toContain('Bash(npm install*)');
  });

  it('lets a Lead or reviewer run checks without plan mode, and without editing', () => {
    const args = buildAgentArgs({ ...base, autonomy: 'plan', crewCommands: 'check' }, '/p');
    expect(args[args.indexOf('--permission-mode') + 1]).toBe('default');
    expect(args.slice(args.indexOf('--disallowedTools'))).toEqual(expect.arrayContaining(['Edit', 'Write', 'NotebookEdit']));
    expect(claudeCrewPermissions('check').allowed).not.toContain('Bash(mkdir *)');
  });

  it('changes nothing when the crew did not ask for it', () => {
    const args = buildAgentArgs({ ...base, autonomy: 'plan' }, '/p');
    expect(args).not.toContain('--allowedTools');
    expect(args[args.indexOf('--permission-mode') + 1]).toBe('plan');
  });
});
