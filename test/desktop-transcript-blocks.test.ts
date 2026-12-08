import { describe, expect, it } from 'vitest';
import type { PersistedEvent } from '@kai/contracts';
import { compactThresholdFor, modelContextFor } from '../packages/contracts/src';
import { isStepBlock, toolStepLabel } from '../apps/desktop/src/renderer/src/components/Workspace';
import { stepInput, stepOutput, toolPlainName } from '../apps/desktop/src/renderer/src/components/ToolStepBlock';
import { readableMarkers } from '../apps/desktop/src/renderer/src/readable-markers';
import { kaiNote } from '../apps/desktop/src/renderer/src/components/kai-note';

describe('cloud models compact by their own window', () => {
  it('knows the published windows of the big hosted models, and leaves the rest on the setting', () => {
    const budget = { compactAtTokens: 60_000, compactAtTokensLocal: 20_000 };
    const at = (provider: string, model: string): number => compactThresholdFor(budget, provider, modelContextFor({}, model));
    expect(at('deepseek', 'deepseek-flash')).toBe(400_000);
    expect(at('openrouter', 'deepseek/deepseek-v4.1-flash')).toBe(400_000);
    expect(at('anthropic', 'claude-opus-5-5')).toBe(400_000);
    expect(at('openrouter', 'anthropic/claude-sonnet-5.5')).toBe(400_000);
    expect(at('openai', 'gpt-6-astra')).toBe(400_000);
    expect(at('moonshot', 'kimi-k3')).toBe(400_000);
    expect(at('zai', 'glm-5.3')).toBe(400_000);
    expect(at('zai', 'glm-5.1')).toBe(100_000);
    expect(at('zai', 'glm-4.7')).toBe(60_000);
    expect(at('anthropic', 'claude-haiku-4-5-20251001')).toBe(60_000);
    // The person's own override still wins.
    expect(compactThresholdFor(budget, 'anthropic', modelContextFor({ modelContextOverride: { 'claude-opus-5-5': 200_000 } }, 'claude-opus-5-5'))).toBe(100_000);
  });
});

describe("the Architect's instructions in its transcript", () => {
  it('fold under one line that names its task', () => {
    const note = kaiNote('[Architect · DeepSeek API · deepseek-v4-pro]\n\nYou are the Architect.\n\nTask:\ncontinue\n\nWrite a brief');
    expect(note.summary).toBe("KAI's instructions to the Architect: continue");
  });
});

type ToolCall = Extract<PersistedEvent, { type: 'tool.call' }>;
const call = (name: string, input?: unknown, output?: unknown): ToolCall => ({
  schemaVersion: 1, id: name, taskId: 'conv', timestamp: '2026-12-08T14:00:00.000Z', agent: 'claude', type: 'tool.call', name, status: 'completed', input, output,
}) as ToolCall;

describe('tool calls drawn as blocks in the transcript', () => {
  it('draws commands and tools without a preview as blocks, and leaves edits to their diff cards', () => {
    expect(isStepBlock(call('mcp_kai-terminal_terminal_run', { command: 'npm test' }))).toBe(true);
    expect(isStepBlock(call('run_command', { command: 'npm test' }))).toBe(true);
    expect(isStepBlock(call('read_file', { path: 'a.ts' }))).toBe(true);
    expect(isStepBlock(call('replace_in_file', { path: 'a.ts' }))).toBe(false);
    expect(isStepBlock(call('write_file', { path: 'a.ts' }))).toBe(false);
  });

  it('shows what went in and what came out, whatever shape the tool answered in', () => {
    expect(toolPlainName('mcp_kai-terminal_terminal_run')).toBe('terminal run');
    expect(toolPlainName('mcp__playwright__browser_snapshot')).toBe('browser snapshot');
    expect(stepInput(call('t', { command: 'curl -s localhost:3000', session_id: 's1' }))).toBe('curl -s localhost:3000');
    expect(stepInput(call('t', { a: 1, b: 'x' }))).toBe('a: 1\nb: x');
    expect(stepOutput('plain')).toBe('plain');
    expect(stepOutput({ content: [{ type: 'text', text: 'line 1' }, { type: 'text', text: 'line 2' }] })).toBe('line 1\nline 2');
    expect(stepOutput({ stdout: 'ok', stderr: 'warn', exitCode: 0 })).toBe('ok\nwarn');
    expect(stepOutput(undefined)).toBe('');
    expect(toolStepLabel(call('mcp_kai-terminal_terminal_run', { command: 'curl -s\n localhost:3000' }))).toBe('terminal run · curl -s');
  });
});

describe('the Architect\'s brief in the transcript', () => {
  const brief = {
    goal: 'Scaffold Django in backend/',
    files: ['backend/manage.py', 'backend/core/models.py'],
    avoid: ['do not touch app/'],
    doneChecks: ['python manage.py check passes'],
    steps: ['Write requirements.txt', 'Write the models'],
  };

  it('reads as a section with headings and lists instead of a marker and JSON', () => {
    const text = readableMarkers(`I have what I need.\n\n<<KAI_BRIEF>>\n${JSON.stringify(brief)}`);
    expect(text).not.toContain('<<');
    expect(text).not.toContain('{"');
    expect(text).toContain('#### Brief');
    expect(text).toContain('**Goal:** Scaffold Django in backend/');
    expect(text).toContain('- `backend/manage.py`');
    expect(text).toContain('1. Write requirements.txt\n2. Write the models');
    expect(text).toContain('**Done when**');
    expect(text.startsWith('I have what I need.')).toBe(true);
  });

  it('names a verdict, and says a brief is being written while its JSON is still streaming', () => {
    expect(readableMarkers('<<KAI_VERDICT>>\n{"verdict":"revise","summary":"Two gaps","corrections":["add the test"]}')).toContain('#### Review: Needs changes');
    expect(readableMarkers('Planning.\n<<KAI_BRIEF>>\n{"goal": "half')).toBe('Planning.\n_Writing the brief…_');
    expect(readableMarkers('No markers here')).toBe('No markers here');
  });
});

describe('a hosted model with a large window', () => {
  it('knows DeepSeek V4 holds a million tokens and folds well past the 60,000 setting', () => {
    expect(modelContextFor({}, 'deepseek-v4-pro')).toBe(1_000_000);
    expect(modelContextFor({}, 'deepseek/deepseek-v4-flash')).toBe(1_000_000);
    expect(modelContextFor({}, 'deepseek-chat')).toBeUndefined();
    const budget = { compactAtTokens: 60_000, compactAtTokensLocal: 20_000 };
    expect(compactThresholdFor(budget, 'deepseek', modelContextFor({}, 'deepseek-v4-pro'))).toBe(400_000);
    expect(compactThresholdFor(budget, 'deepseek', undefined)).toBe(60_000);
    expect(compactThresholdFor({ ...budget, compactAtTokens: 0 }, 'deepseek', 1_000_000)).toBe(0);
  });
});
