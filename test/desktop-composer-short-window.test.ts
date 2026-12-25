import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (path: string): string => readFileSync(new URL(`../apps/desktop/src/renderer/src/${path}`, import.meta.url), 'utf8');
const workspace = read('components/Workspace.tsx');
const css = read('ui-upgrade.css');
const rule = (selector: string): string => {
  const start = css.indexOf(`\n${selector} {`);
  expect(start, selector).toBeGreaterThan(-1);
  return css.slice(start, css.indexOf('}', start));
};

describe('the composer in a short window', () => {
  it('scrolls the open run options instead of running off the bottom', () => {
    const options = rule('.kai-composer > .composer-run-options');
    expect(options).toContain('overflow-y: auto');
    expect(options).toContain('min-height: 0');
    expect(options).toContain('max-height: 50vh');
  });

  it('lets the transcript give up its room before the composer shrinks', () => {
    expect(rule('.workspace-view > .conversation-canvas')).toContain('flex: 1 1 0');
    expect(rule('.workspace-view > div.composer')).toContain('flex: 0 1 auto');
  });

  it('keeps the custom permissions inside the part that scrolls', () => {
    const start = workspace.indexOf('composer-run-options');
    const end = workspace.indexOf('</Composer>', start);
    expect(start).toBeGreaterThan(-1);
    expect(workspace.slice(start, end)).toContain('className="permission-grid"');
  });
});
