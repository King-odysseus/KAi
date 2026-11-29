import { describe, expect, it } from 'vitest';
import { failureHint } from '../apps/desktop/src/main/failure-hints';

describe('failure hints', () => {
  it('explains Testing Library timeouts when the written test enables Vitest fake timers', () => {
    const hint = failureHint('FAIL test timed out after 5000ms (Vitest)', [
      "import { render, screen, waitFor } from '@testing-library/react';\nvi.useFakeTimers();",
    ]);
    expect(hint).toContain('advanceTimers');
    expect(hint).toContain('shouldAdvanceTime');
  });

  it.each(['document is not defined', 'window is not defined'])('explains missing browser environment: %s', (error) => {
    expect(failureHint(`Vitest Error: ${error}`)).toContain('jsdom or happy-dom');
  });

  it('checks import paths and package.json before suggesting installation', () => {
    expect(failureHint("Failed to resolve import './missing' from 'src/test.ts'"))
      .toContain('import path and package.json');
  });

  it('explains an invalid DOM matcher', () => {
    expect(failureHint('expect(...).toBeInTheDocument is not a function')).toContain('jest-dom');
  });

  it('does not guess at ordinary assertions, passing checks or unrelated timeouts', () => {
    expect(failureHint('AssertionError: expected 1 to equal 2')).toBeUndefined();
    expect(failureHint('Tests 4 passed')).toBeUndefined();
    expect(failureHint('Test timed out after 5000ms (Vitest)', 'import { test } from "vitest";'))
      .toBeUndefined();
  });
});

describe('look-alike failures', () => {
  it('gives no hint for a host that will not resolve, or an element a matcher did not find', () => {
    expect(failureHint('Error: could not resolve host: registry.example.test')).toBeUndefined();
    expect(failureHint('expect(element).toBeVisible()\nUnable to find an element with the text: Save. Element not found.')).toBeUndefined();
  });
});

