import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const workspace = readFileSync(new URL('../apps/desktop/src/renderer/src/components/Workspace.tsx', import.meta.url), 'utf8');
const app = readFileSync(new URL('../apps/desktop/src/renderer/src/App.tsx', import.meta.url), 'utf8');

describe('old Guided Build conversations in Workspace', () => {
  it('shows a dismissible handoff to Build with me', () => {
    expect(workspace).toContain('Guided Build is now part of Build with me. Choose the Watch me pace there to approve each edit.');
    expect(workspace).toContain('Open Build with me');
    expect(app).toContain("onOpenBuild={() => setView('build')}");
    expect(workspace).toContain('onDismiss={() => setDismissedGuidedNotice(activeConversation.id)}');
  });
});
