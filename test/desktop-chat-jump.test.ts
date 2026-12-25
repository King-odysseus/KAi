import { describe, expect, it } from 'vitest';
import { cliModelChoices, rememberAgentModels } from '../apps/desktop/src/renderer/src/model-choices';
import { codexCachedModels } from '../apps/desktop/src/main/agent-models';
import { isAwayFromBottom, noticeHead } from '../apps/desktop/src/renderer/src/components/chat-helpers';

describe('isAwayFromBottom', () => {
  it('is false near the newest message and true once scrolled up', () => {
    expect(isAwayFromBottom({ scrollHeight: 2000, scrollTop: 1350, clientHeight: 600 })).toBe(false);
    expect(isAwayFromBottom({ scrollHeight: 2000, scrollTop: 200, clientHeight: 600 })).toBe(true);
  });
});

describe('noticeHead', () => {
  it('leaves a short notice whole', () => {
    expect(noticeHead('This run: 3 steps')).toEqual({ head: 'This run: 3 steps', rest: '' });
  });
  it('cuts a long one at a sentence end, losing nothing', () => {
    const text = `Cloud supervision look 1 after three tool rounds without a plan; ${'it said continue and more words follow. '.repeat(6)}`.trim();
    const { head, rest } = noticeHead(text);
    expect(head.endsWith(';')).toBe(true);
    expect(`${head} ${rest}`).toBe(text);
  });
  it('cuts at a space when there is no sentence end', () => {
    const { head } = noticeHead('word '.repeat(60).trim());
    expect(head.length).toBeLessThanOrEqual(160);
    expect(head.endsWith('word')).toBe(true);
  });
});

describe('model menus', () => {
  it('adds newer names the CLI can run, and nothing from other families', () => {
    rememberAgentModels({ claude: ['claude-new-9', 'gateway/coding'] });
    expect(cliModelChoices('claude')).toContain('claude-new-9');
    expect(cliModelChoices('claude')).not.toContain('gateway/coding');
    rememberAgentModels(undefined);
    expect(cliModelChoices('claude')).not.toContain('claude-new-9');
  });
  it('reads only the listed models from the Codex cache', () => {
    expect(codexCachedModels('{"models":[{"slug":"gpt-9","visibility":"list"},{"slug":"x","visibility":"hide"}]}')).toEqual(['gpt-9']);
    expect(codexCachedModels('not json')).toEqual([]);
  });
});
