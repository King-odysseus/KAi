import { describe, expect, it } from 'vitest';
import { builderForLead, handoffAnchor, runnableLeadTask } from '../apps/desktop/src/renderer/src/components/lead-handoff';
import { leadOpenQuestion } from '../apps/desktop/src/renderer/src/components/lead-model-selection';
import type { ConversationRecord } from '@kai/contracts';
import { leadResultReview } from '../apps/desktop/src/renderer/src/components/lead-delivery';

const task = 'BUILDER TASK:\n### Goal\nCollect the check output. Change nothing.\n### Steps\n1. Run the check.\nEND BUILDER TASK';
const record = (text: string) => ({ turns: [{ id: 'reply', role: 'assistant', text }] }) as unknown as ConversationRecord;

describe('a Lead reply that still asks something', () => {
  it('holds its task when there is a question section', () => {
    const reply = `The next step is a read-only run.\n\n## Question\n\n- Do you approve removing both entries and keeping the labels?\n\n${task}`;
    expect(leadOpenQuestion(reply)).toContain('Do you approve');
    expect(runnableLeadTask(record(reply), 'reply')).toBeNull();
  });

  it('holds its task when the last word before it, or after it, is a question', () => {
    expect(runnableLeadTask(record(`I recommend the smaller change. Shall I go ahead with it?\n\n${task}`), 'reply')).toBeNull();
    expect(runnableLeadTask(record(`Here is the plan.\n\n${task}\n\nWhich folder should the file live in?`), 'reply')).toBeNull();
  });

  it('leaves an agreed task alone, including one that only explains why', () => {
    const reply = `## Why\n\nWhy change it? The label is wrong, so this fixes it.\n\n## Questions\n\nNone.\n\n${task}`;
    expect(leadOpenQuestion(reply)).toBeNull();
    expect(runnableLeadTask(record(reply), 'reply')).toContain('Collect the check output');
  });

  it('does not count a question mark inside the task or a code block', () => {
    const reply = `Agreed.\n\n\`\`\`ts\nconst label = ready ? 'yes' : 'no'?\n\`\`\`\n\nBUILDER TASK:\n### Goal\nAdd a "Need help?" link.\nEND BUILDER TASK`;
    expect(leadOpenQuestion(reply)).toBeNull();
  });
});

describe('where a Lead task goes', () => {
  const builder = (turns: number, leadId?: string) => ({
    turns: Array.from({ length: turns }, () => ({})),
    leadHandoffs: leadId ? [{ leadConversationId: leadId }] : undefined,
  }) as unknown as ConversationRecord;

  it('uses an empty conversation or this Lead’s own, never one busy with other work', () => {
    expect(builderForLead(builder(0), 'lead')).toBe(true);
    expect(builderForLead(builder(4, 'lead'), 'lead')).toBe(true);
    expect(builderForLead(builder(4), 'lead')).toBe(false);
    expect(builderForLead(builder(4, 'another-lead'), 'lead')).toBe(false);
  });
});

describe('where a Builder result is shown', () => {
  const turns = [{ id: 'a', createdAt: '2026-01-01T01:00:00Z' }, { id: 'b', createdAt: '2026-01-01T02:00:00Z' }, { id: 'c', createdAt: '2026-01-01T03:00:00Z' }];

  it('stays under the reply that sent the task, as the chat moves on', () => {
    expect(handoffAnchor(turns, { sourceTurnId: 'a', createdAt: '2026-01-01T02:30:00Z' })).toBe('a');
    expect(handoffAnchor(turns, { createdAt: '2026-01-01T02:30:00Z' })).toBe('b');
  });
});

describe('what the Lead is shown of a Builder run', () => {
  it('keeps the end of a long failed check, and does not spend the room on empty commands', () => {
    const at = '2026-01-01T00:00:01Z';
    const call = (command: string, stdout: string, exitCode: number, index: number) => ({ type: 'tool.call', name: 'run_command', status: exitCode ? 'failed' : 'completed', timestamp: at, id: `e${index}`, input: { command }, output: { stdout, stderr: '', exitCode } });
    const conversation = {
      id: 'builder',
      turns: [{ id: 'u', role: 'user', text: 'Do it', createdAt: '2026-01-01T00:00:00Z' }, { id: 'a', role: 'assistant', text: 'x'.repeat(9_000), createdAt: '2026-01-01T00:00:02Z' }],
      events: [
        ...Array.from({ length: 6 }, (_, index) => call(`git diff -- file${index}`, '', 0, index)),
        call('git status', 'M file\n'.repeat(2_000), 0, 10),
        call('npm run guard', `${'line\n'.repeat(3_000)}RESULT: FAIL - 4 checks failed`, 1, 11),
      ],
    } as unknown as ConversationRecord;
    const text = leadResultReview(conversation, { id: 'h', leadConversationId: 'lead', task: 'Do it', createdAt: at, userTurnCount: 0 }, null);
    expect(text).toContain('RESULT: FAIL - 4 checks failed');
    expect(text).toContain('printed nothing');
    expect(text.length).toBeLessThan(11_000);
  });
});
