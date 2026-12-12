import { describe, expect, it } from 'vitest';
import type { ConversationRecord } from '@kai/contracts';
import {
  deliveryHandoffTask,
  deliveryOnlyTask,
  directDeliveryInstruction,
} from '../apps/desktop/src/renderer/src/components/lead-handoff';

const createdAt = '2026-12-12T00:00:00.000Z';
const deliveryTask = [
  '### Goal',
  'Commit and push the current changes.',
  '### Files',
  '- none',
  '### Steps',
  '1. Run git commit and git push. Do not edit files.',
  '### Done checks',
  '- The push succeeds.',
  '### Check command',
  'git status',
].join('\n');
const changeTask = [
  '### Goal',
  'Fix the empty form.',
  '### Files',
  '- src/form.ts',
  '### Done checks',
  '- The form validates.',
  '### Check command',
  'npm test',
].join('\n');
const replyFor = (taskText: string): string => `Done.\nBUILDER TASK:\n${taskText}\nEND BUILDER TASK`;

function lead(mode: 'discuss' | 'ask' | 'auto', user: string | null, reply: string): ConversationRecord {
  const turns: ConversationRecord['turns'] = [];
  if (user !== null) turns.push({ id: 'user-a', role: 'user', text: user, createdAt });
  turns.push({ id: 'reply-a', role: 'assistant', text: reply, createdAt });
  return {
    schemaVersion: 1,
    id: 'lead-a',
    projectId: 'project-a',
    title: 'Lead',
    createdAt,
    updatedAt: createdAt,
    archived: false,
    unread: false,
    activeAgent: null,
    route: null,
    autonomy: null,
    origin: { kind: 'lead', projectId: 'project-a' },
    leadHandoffMode: mode,
    turns,
    events: [],
  };
}

describe('directDeliveryInstruction', () => {
  it.each([
    'commit and push',
    'push it',
    'rebuild and reinstall',
    'run the app',
    'launch it',
    'Commit and push the changes.',
  ])('takes %s as a direct delivery instruction', (text) => {
    expect(directDeliveryInstruction(text)).toBe(true);
  });

  it.each([
    '',
    'can you explain how to commit?',
    'fix the bug and push',
    'run the tests',
    'add a settings page',
    'build a settings page',
    'what does push do',
  ])('does not take %s as a direct delivery instruction', (text) => {
    expect(directDeliveryInstruction(text)).toBe(false);
  });
});

describe('deliveryOnlyTask', () => {
  it('accepts a task that only commits and pushes', () => {
    expect(deliveryOnlyTask(deliveryTask)).toBe(true);
  });

  it('accepts a task that only rebuilds and installs the app', () => {
    expect(deliveryOnlyTask('### Goal\nRebuild the desktop app and install it.\n### Check command\nnpm run desktop:typecheck')).toBe(true);
  });

  it.each([
    ['a task that edits a source file', changeTask],
    ['a task that asks for a change in words', '### Goal\nCommit and push, then update the README.\n### Check command\nnpm test'],
    ['a task that builds a page', '### Goal\nBuild the new login page.\n### Check command\nnpm test'],
    ['an empty task', ''],
  ])('rejects %s', (_label, text) => {
    expect(deliveryOnlyTask(text)).toBe(false);
  });
});

describe('deliveryHandoffTask', () => {
  it('starts the one delivery task in Ask mode after a direct instruction', () => {
    const record = lead('ask', 'commit and push', replyFor(deliveryTask));
    expect(deliveryHandoffTask(record, 'reply-a')).toBe(deliveryTask);
  });

  it.each(['discuss', 'auto'] as const)('leaves %s mode to the person', (mode) => {
    const record = lead(mode, 'commit and push', replyFor(deliveryTask));
    expect(deliveryHandoffTask(record, 'reply-a')).toBeNull();
  });

  it('still waits in Ask mode when the instruction asks for a source change', () => {
    const record = lead('ask', 'fix the bug and push', replyFor(deliveryTask));
    expect(deliveryHandoffTask(record, 'reply-a')).toBeNull();
  });

  it('still waits in Ask mode when the task changes source', () => {
    const record = lead('ask', 'commit and push', replyFor(changeTask));
    expect(deliveryHandoffTask(record, 'reply-a')).toBeNull();
  });

  it('still waits when the person asked a question about delivery', () => {
    const record = lead('ask', 'can you explain how to commit?', replyFor(deliveryTask));
    expect(deliveryHandoffTask(record, 'reply-a')).toBeNull();
  });

  it('needs exactly one runnable task', () => {
    const record = lead('ask', 'commit and push', `${replyFor(deliveryTask)}\nBUILDER TASK:\n${deliveryTask}\nEND BUILDER TASK`);
    expect(deliveryHandoffTask(record, 'reply-a')).toBeNull();
  });
});
