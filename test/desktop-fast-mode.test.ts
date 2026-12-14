import { describe, expect, it } from 'vitest';
import { fastModeActive, resolveFastModel } from '../apps/desktop/src/main/fast-mode';

describe('fast mode resolution', () => {
  it('uses the chosen fast model when fast mode is on and a model is set', () => {
    expect(resolveFastModel({ fastMode: true, fastModel: 'gateway/fast' }, 'gateway/coding')).toBe('gateway/fast');
  });

  it('keeps the requested model when fast mode is on but no fast model is chosen', () => {
    expect(resolveFastModel({ fastMode: true, fastModel: null }, 'gateway/coding')).toBe('gateway/coding');
  });

  it('keeps the requested model when fast mode is off even if a fast model is set', () => {
    expect(resolveFastModel({ fastMode: false, fastModel: 'gateway/fast' }, 'gateway/coding')).toBe('gateway/coding');
  });

  it('passes through an undefined requested model when fast mode is off', () => {
    expect(resolveFastModel({ fastMode: false, fastModel: null }, undefined)).toBeUndefined();
  });

  it('passes through an undefined requested model when fast mode is on with a fast model', () => {
    expect(resolveFastModel({ fastMode: true, fastModel: 'gateway/fast' }, undefined)).toBe('gateway/fast');
  });

  it('reports active only when the switch is on and a fast model is chosen', () => {
    expect(fastModeActive({ fastMode: true, fastModel: 'gateway/fast' })).toBe(true);
    expect(fastModeActive({ fastMode: true, fastModel: null })).toBe(false);
    expect(fastModeActive({ fastMode: false, fastModel: 'gateway/fast' })).toBe(false);
    expect(fastModeActive({ fastMode: false, fastModel: null })).toBe(false);
  });
});