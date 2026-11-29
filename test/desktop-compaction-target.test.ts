import { describe, expect, it } from 'vitest';
import { parseIpcInput } from '@kai/contracts';
import { compactionTarget } from '../apps/desktop/src/main/compaction-target';

const own = { provider: 'openai-compatible' as const, baseUrl: 'https://gateway.example/v1', credentialId: 'gateway-key', model: 'gateway/coding' };
const conversation = { activeAgent: 'claude' as const, execution: 'cli' as const, route: 'direct' as const };

describe('who summarises a long conversation', () => {
  it('is the model about to run it, even when the chat last ran somewhere else', () => {
    expect(compactionTarget(conversation, 'codex', { agent: 'claude', execution: 'api', route: 'direct', apiConnection: own }))
      .toEqual({ agent: 'claude', execution: 'api', route: 'direct', apiConnection: own });
  });

  it('never carries an API connection into a command-line run', () => {
    expect(compactionTarget(conversation, 'codex', { agent: 'codex', execution: 'cli', route: 'direct', apiConnection: own })).not.toHaveProperty('apiConnection');
  });

  it('falls back to how the conversation was run', () => {
    expect(compactionTarget({ activeAgent: null, execution: undefined, route: null }, 'codex')).toEqual({ agent: 'codex', execution: 'cli', route: 'direct' });
  });

  it('accepts the connection chosen on screen when asked to summarise', () => {
    expect(() => parseIpcInput('conversations:compact', { conversationId: 'c', apiConnection: own })).not.toThrow();
  });
});
