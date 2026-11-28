import { describe, expect, it } from 'vitest';
import { crewTitle } from '../apps/desktop/src/renderer/src/crew-title';

describe('naming a crew in a list', () => {
  it('reduces a quoted file path to its file name, keeping what was asked of it', () => {
    expect(crewTitle('"<projects>\\Sample\\docs\\zetacopilot-plan.md"  implement this plan'))
      .toBe('zetacopilot-plan.md implement this plan');
  });

  it('does the same for an unquoted path, and for forward slashes', () => {
    expect(crewTitle('build from /home/dev/projects/zeta/docs/plan.md please')).toBe('build from plan.md please');
  });

  it('leaves an ordinary goal alone, and clips a long one', () => {
    expect(crewTitle('Build the Zeta log viewer')).toBe('Build the Zeta log viewer');
    const long = crewTitle('x'.repeat(100));
    expect(long.length).toBeLessThanOrEqual(60);
    expect(long.endsWith('…')).toBe(true);
  });

  it('gives an empty goal a name', () => {
    expect(crewTitle('   ')).toBe('Untitled crew');
  });

  it('tells two crews on different plans apart, which the old clipped path could not', () => {
    const a = crewTitle('"<projects>\\Sample\\docs\\plan-a.md" implement this');
    const b = crewTitle('"<projects>\\Sample\\docs\\plan-b.md" implement this');
    expect(a).not.toBe(b);
  });
});
