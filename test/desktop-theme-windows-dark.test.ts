import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = (name: string): string => readFileSync(new URL(`../apps/desktop/src/renderer/src/${name}`, import.meta.url), 'utf8');

describe('KAI themes on a computer in dark mode', () => {
  // Without this, Tailwind's `dark:` follows Windows and the component library paints its greys over the theme.
  it('does not let the Windows setting switch library colours on', () => {
    expect(css('design-system.css')).toMatch(/@custom-variant dark \(&:where\(\.kai-follow-windows-dark/);
  });

  it('leaves no band of another colour under the Workspace message box', () => {
    expect(css('ui-upgrade.css')).toContain('html[data-theme]:root .composer { background: transparent; }');
  });
});
