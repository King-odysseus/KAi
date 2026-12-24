import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { accentTextColors, contrastRatio } from '../apps/desktop/src/renderer/src/custom-colors';

describe('text on and in the accent, from the colours a person chose', () => {
  const panel = '#1c1b35';

  it('puts the chosen text colour on accent buttons when it reads there', () => {
    expect(accentTextColors({ accent: '#1d3fe0', text: '#ffffff', panel, textChosen: true }).onAccent).toBe('#ffffff');
  });

  it('uses black or white instead when the chosen text would not read on the accent', () => {
    expect(accentTextColors({ accent: '#ffe066', text: '#ffffff', panel, textChosen: true }).onAccent).toBe('#08080f');
  });

  it('leaves the theme\'s own button text when no text colour was chosen', () => {
    expect(accentTextColors({ accent: '#1d3fe0', text: '#e8e6ff', panel, textChosen: false }).onAccent).toBeUndefined();
  });

  it('lifts an accent too dark to read as words on the panels, and leaves a readable one alone', () => {
    const lifted = accentTextColors({ accent: '#1d3fe0', text: '#ffffff', panel, textChosen: true }).accentText!;
    expect(contrastRatio(lifted, panel)).toBeGreaterThanOrEqual(4.5);
    expect(accentTextColors({ accent: '#ff9e02', text: '#ffffff', panel, textChosen: true }).accentText).toBeUndefined();
  });

  it('leaves no dark text hard-coded on accent buttons in the styles', () => {
    const css = ['styles.css', 'workspace-polish.css', 'uap-dashboard.css', 'vscode.css']
      .map((file) => readFileSync(`apps/desktop/src/renderer/src/${file}`, 'utf8')).join('\n');
    expect(css).not.toMatch(/(?<![-\w])color:\s*#04120e/);
    expect(css).not.toMatch(/\.primary-button[^{]*\{[^}]*(?<![-\w])color:\s*#[0-9a-f]{6}/i);
  });
});
