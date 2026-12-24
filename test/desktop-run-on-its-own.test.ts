import { describe, expect, it } from 'vitest';
import { agentRunRequestSchema, buildSessionSchema, conversationRecordV1Schema } from '../packages/contracts/src';
import { buildAgentArgs } from '../apps/desktop/src/main/agent-runtime';
import { decideItsOwnApproval, itsOwnCliCommands } from '../apps/desktop/src/main/run-on-its-own-policy';

describe('Run on its own shared decisions', () => {
  it('defaults conversations and Build with me sessions to off', () => {
    const at = '2026-12-03T00:00:00.000Z';
    expect(conversationRecordV1Schema.parse({ schemaVersion: 1, id: 'c', projectId: null, title: '', createdAt: at, updatedAt: at, archived: false, unread: false, activeAgent: null, route: null, autonomy: null, turns: [], events: [] }).runOnItsOwn).toBeUndefined();
    expect(buildSessionSchema.parse({ schemaVersion: 1, id: 'b', projectId: 'p', step: 'describe', mode: 'own', cloud: null, pace: 'between', access: 'ask', commit: 'ask', messages: [], questions: [], brief: null, tasks: [], queueId: null, planning: null, error: null, updatedAt: at }).runOnItsOwn).toBe(false);
  });

  it('shares safe command, forbidden command and model decision classifications', () => {
    const approval = (command: string) => ({ requestId: 'a', tool: 'run_command', title: 'Run a command', detail: `Run this.\n\n{"command":${JSON.stringify(command)}}`, risk: 'medium' as const });
    expect(decideItsOwnApproval(approval('npm test')).decision).toBe('allow');
    expect(decideItsOwnApproval(approval('git push')).decision).toBe('refuse');
    expect(decideItsOwnApproval({ ...approval(''), tool: 'write_file' }).decision).toBe('ask');
  });

  it('lets a run on its own commit and push where the project admits it, and no further', () => {
    const approval = (command: string) => ({ requestId: 'a', tool: 'run_command', title: 'Run a command', detail: `Run this.\n\n{"command":${JSON.stringify(command)}}`, risk: 'medium' as const });
    // The commit and the push the project admits run instead of being refused.
    expect(decideItsOwnApproval(approval('git commit -m "Ledger page"'), { commit: true }).decision).toBe('allow');
    expect(decideItsOwnApproval(approval('git add -A && git commit -m "Ledger page"'), { commit: true }).decision).toBe('allow');
    expect(decideItsOwnApproval(approval('git push origin main'), { push: true }).decision).toBe('allow');
    // Without the project's admission, both stay refused as before.
    expect(decideItsOwnApproval(approval('git commit -m "Ledger page"')).decision).toBe('refuse');
    expect(decideItsOwnApproval(approval('git push origin main')).decision).toBe('refuse');
    // A commit admission does not admit a push, and a push admission does not admit a commit on its own.
    expect(decideItsOwnApproval(approval('git push origin main'), { commit: true }).decision).toBe('refuse');
    // Only the plain forms: force-push, deleting remote refs and history-rewriting pushes stay refused even with canPush.
    expect(decideItsOwnApproval(approval('git push --force'), { push: true }).decision).toBe('refuse');
    expect(decideItsOwnApproval(approval('git push origin :main'), { push: true }).decision).toBe('refuse');
    expect(decideItsOwnApproval(approval('git push origin +main'), { push: true }).decision).toBe('refuse');
    // And so does anything git that is not one of the two.
    expect(decideItsOwnApproval(approval('git reset --hard'), { commit: true, push: true }).decision).toBe('refuse');
    expect(decideItsOwnApproval(approval('git -c alias.own=!git push push'), { push: true }).decision).toBe('refuse');
  });

  it('refuses an approval carrying the person ask rule, whatever the command', () => {
    const approval = (command: string, rule?: string) => ({ requestId: 'a', tool: 'run_command', title: 'Run a command', detail: `Run this.\n\n{"command":${JSON.stringify(command)}}`, risk: 'medium' as const, ...(rule ? { rule } : {}) });
    // An ordinary command is refused once the person rule asked, not allowed as an ordinary development command.
    const ordinary = decideItsOwnApproval(approval('npm test', 'ask-tests'));
    expect(ordinary.decision).toBe('refuse');
    expect(ordinary.reason).toBe('Refused: your project rule asks you before this, and the run is on its own.');
    // Nor is the git a run on its own may do: the rule asks first, even with publishing.commit admitted.
    const commit = decideItsOwnApproval(approval('git commit -m "Ledger page"', 'ask-commit'), { commit: true });
    expect(commit.decision).toBe('refuse');
    expect(commit.reason).toBe('Refused: your project rule asks you before this, and the run is on its own.');
  });

  it('never doubles the full stop in a refusal reason', () => {
    // The risk reason already ends with a full stop, so the refusal text must not add a second one.
    for (const command of ['git push', 'git restore lint/plugin.js', 'git reset --hard', 'rm -rf src', 'gh pr create']) {
      const decision = decideItsOwnApproval({ requestId: 'a', tool: 'run_command', title: 'Run a command', detail: `Run this.\n\n{"command":${JSON.stringify(command)}}`, risk: 'high' as const });
      expect(decision.decision).toBe('refuse');
      expect(decision.reason).not.toContain('..');
    }
  });

  it('gives Claude the bounded build list, leaves Codex sandboxed, and keeps Plan read-only', () => {
    expect(itsOwnCliCommands({ agent: 'claude', execution: 'cli', autonomy: 'autoEdit' })).toBe('build');
    expect(itsOwnCliCommands({ agent: 'claude', execution: 'cli', autonomy: 'plan' })).toBe('check');
    expect(itsOwnCliCommands({ agent: 'codex', execution: 'cli', autonomy: 'autoEdit' })).toBeUndefined();
    expect(buildAgentArgs({ prompt: 'x', agent: 'codex', autonomy: 'autoEdit' }, '/p')).toContain('workspace-write');
    const checks = buildAgentArgs({ prompt: 'x', agent: 'claude', autonomy: 'plan', permissionRules: [], crewCommands: 'check' }, '/p');
    expect(checks).toContain('Bash(npm test*)');
    expect(checks).toContain('Edit');
    expect(agentRunRequestSchema.safeParse({ conversationId: 'c', prompt: 'x', agent: 'codex', route: 'direct', autonomy: 'autoEdit', runOnItsOwn: true }).success).toBe(true);
  });
});

describe('notes to other conversations on its own', () => {
  it('refuses a note to another conversation, which only the person may approve', () => {
    const decision = decideItsOwnApproval({ requestId: 'n', tool: 'message_conversation', title: 'Leave a note in another conversation?', detail: '', risk: 'high' });
    expect(decision.decision).toBe('refuse');
  });
});
