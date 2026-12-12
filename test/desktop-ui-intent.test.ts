import { describe, expect, it } from 'vitest';
import { isUiWork } from '../apps/desktop/src/main/ui-intent';
import { whyRelevant } from '../apps/desktop/src/main/job-tool-selection';
import { preloadToolNames } from '../apps/desktop/src/main/deferred-tools';

const COMPOSER = 'In the AI composer, move the plus-sign popup so it appears at the top right instead of directly above the plus sign';

describe('isUiWork', () => {
  it('is true for work on the visible interface', () => {
    for (const text of [
      COMPOSER,
      'fix the padding on the settings card',
      'src/components/Header.tsx',
      'make the button blue',
    ]) expect(isUiWork(text)).toBe(true);
  });

  it('is false for code work with nothing on screen to look at', () => {
    for (const text of [
      'fix the failing unit test in parser.ts',
      'bump the version and commit',
      'refactor the database query',
      'add retry logic to the HTTP client',
    ]) expect(isUiWork(text)).toBe(false);
  });

  it('reads a UI file in any casing, with a folder or a bare name', () => {
    expect(isUiWork('edit src/styles/App.CSS')).toBe(true);
    expect(isUiWork('the Footer.vue needs work')).toBe(true);
  });
});

describe('UI work brings in the browser tools', () => {
  it('says what in the task makes the playwright server relevant', () => {
    expect(whyRelevant('playwright-browser', COMPOSER)).toBeDefined();
  });

  it('leaves the other servers to their own words', () => {
    expect(whyRelevant('open-pencil', COMPOSER)).toBeUndefined();
    expect(whyRelevant('blender', COMPOSER)).toBeUndefined();
  });

  it('preloads a playwright browser tool for the task', () => {
    const names = ['mcp_playwright-browser_browser_navigate', 'mcp_playwright_browser_click', 'mcp_open-pencil_render'];
    expect(preloadToolNames(COMPOSER, names)).toEqual(['mcp_playwright-browser_browser_navigate', 'mcp_playwright_browser_click']);
  });
});