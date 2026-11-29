import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { createDefaultSettings, type ModelChoice } from '@kai/contracts';
import { ModelChoiceMenu, describeModelChoice } from '../apps/desktop/src/renderer/src/components/ModelChoiceMenu';
import { cloudKey, type CloudChoice } from '../apps/desktop/src/renderer/src/components/build-with-me';

const settings = createDefaultSettings();
const target = { execution: 'api' as const, api: { provider: 'openai' as const, model: 'deepseek-chat' } };
const choices: CloudChoice[] = [{ key: cloudKey(target), label: 'DeepSeek', target }];
const choice: ModelChoice = { mode: 'own-with-cloud', cloud: choices[0].target };

describe('model choice', () => {
  it('describes the selected workers in one short line', () => {
    expect(describeModelChoice(choice, settings, choices)).toBe('Gateway builds, DeepSeek helps');
    expect(describeModelChoice({ mode: 'own', cloud: null }, settings, choices)).toBe('Gateway builds');
    expect(describeModelChoice({ mode: 'cloud', cloud: choices[0].target }, settings, choices)).toBe('DeepSeek builds');
  });

  it('shows both compact controls and the unavailable reason for a missing gateway', () => {
    const html = renderToStaticMarkup(createElement(ModelChoiceMenu, { value: { mode: 'own', cloud: null }, settings: { ...settings, localFirst: false }, choices, onChange: vi.fn() }));
    expect(html).toContain('Who does the work');
    expect(html).not.toContain('Cloud model');
    expect(html).toContain('role="status"');
    expect(html).toContain('No model on your own hardware is set up.');
  });
});
