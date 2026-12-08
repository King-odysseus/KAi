import { describe, expect, it } from 'vitest';
import { readableMarkers } from '../apps/desktop/src/renderer/src/readable-markers';

/**
 * The marker-and-JSON rewrite is shared by every surface that shows an assistant reply: Workspace, Lead chat,
 * Build-with-me, Studio chats, Crew chat. A regression here would put arrows and JSON back on all of them.
 */
describe('a brief in any assistant message reads as a readable section', () => {
  it('rewrites the Architect brief on every surface, not just the Workspace', () => {
    const brief = { goal: 'Short goal', files: ['a.ts'], doneChecks: ['tests pass'] };
    for (const surface of ['Workspace', 'Lead chat', 'Build with me', 'Studio chat', 'Crew chat']) {
      const text = `[On ${surface}]\nI'll draft the brief.\n\n<<KAI_BRIEF>>\n${JSON.stringify(brief)}`;
      const out = readableMarkers(text);
      expect(out, surface).not.toContain('<<');
      expect(out, surface).toContain('#### Brief');
      expect(out, surface).toContain('**Goal:** Short goal');
    }
  });
});
