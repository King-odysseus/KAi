import { describe, expect, it } from 'vitest';
import { acceptsNaturalStop } from '../apps/desktop/src/main/direct-provider-runtime';
import { profileForModel } from '../apps/desktop/src/main/model-tier';

describe('acceptsNaturalStop', () => {
  it('accepts a strong model ending its turn naturally', () => {
    expect(acceptsNaturalStop(profileForModel('claude-opus-4-8', 'anthropic'))).toBe(true);
  });

  it('keeps completion scaffolding for a weak model', () => {
    expect(acceptsNaturalStop(profileForModel('qwen2.5-coder-7b'))).toBe(false);
  });

  it('keeps completion scaffolding for a capable model', () => {
    expect(acceptsNaturalStop(profileForModel('deepseek-chat', 'deepseek'))).toBe(false);
  });
});
