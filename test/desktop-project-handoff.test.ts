import { describe, expect, it } from 'vitest';
import { leaveProjectHandoff, peekProjectHandoff, takeProjectHandoff } from '../apps/desktop/src/renderer/src/components/project-handoff';

const memory = () => {
  const values = new Map<string, string>();
  return { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => void values.set(key, value), removeItem: (key: string) => void values.delete(key) };
};

describe('handing a plan to the whole-project screen', () => {
  it('is taken once, and only by the project it is for', () => {
    const store = memory();
    const handoff = { projectId: 'p1', from: { kind: 'crew' as const, runId: 'r1' }, supervision: 'lead' as const };
    leaveProjectHandoff(handoff, store);
    expect(takeProjectHandoff('p2', store)).toBeNull();
    expect(peekProjectHandoff('p1', store)).toEqual(handoff);
    expect(takeProjectHandoff('p1', store)).toEqual(handoff);
    expect(takeProjectHandoff('p1', store)).toBeNull();
  });

  it('ignores something unreadable, and works with nowhere to keep it', () => {
    const store = memory();
    store.setItem('kai.projectImport', '{nope');
    expect(peekProjectHandoff('p1', store)).toBeNull();
    expect(takeProjectHandoff('p1', undefined)).toBeNull();
  });
});
