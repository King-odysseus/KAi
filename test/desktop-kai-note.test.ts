import { describe, expect, it } from 'vitest';
import { openPlanReminder } from '../packages/contracts/src';
import { kaiNote } from '../apps/desktop/src/renderer/src/components/kai-note';
import { runCheckCommand } from '../apps/desktop/src/main/verification';

const ESC = String.fromCharCode(27);

describe('a message KAI sent by itself', () => {
  it('is named by why it was sent, and keeps the full words without terminal codes', () => {
    const note = kaiNote(`The task is not finished: the check \`npm test\` did not pass.\n${ESC}[31m${ESC}[1mFAIL${ESC}[22m${ESC}[39m a.test.js`);
    expect(note.summary).toBe('KAI sent the agent back: npm test did not pass');
    expect(note.detail).toContain('FAIL a.test.js');
    expect(note.detail).not.toContain(ESC);
  });

  it('reads the plan reminder, and falls back for anything else', () => {
    const reminder = openPlanReminder({ schemaVersion: 1, items: [{ text: 'Push', state: 'pending' }], updatedAt: new Date(0).toISOString() });
    expect(kaiNote(reminder).summary).toBe('KAI asked the agent to carry on: 1 plan item left');
    expect(kaiNote('Carry on: your recorded plan is not finished.\n- Sign In\n- Home\nContinue.').summary).toBe('KAI asked the agent to carry on: 2 plan steps left');
    expect(kaiNote('Build step 2.').summary).toBe('KAI gave the agent its next step');
  });
});

describe('the output of a check', () => {
  it('carries no colour codes, even from a tool that colours into a pipe', async () => {
    const script = "process.stdout.write(String.fromCharCode(27)+'[31mFAIL'+String.fromCharCode(27)+'[39m colour='+process.env.FORCE_COLOR)";
    const check = await runCheckCommand(process.cwd(), `node -e "${script}"`);
    expect(check.output).toBe('FAIL colour=0');
  }, 30_000);
});
