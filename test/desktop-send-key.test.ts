import { describe, expect, it } from 'vitest';
import { enterAction } from '../apps/desktop/src/renderer/src/send-key';

const press = (mods: Partial<{ shiftKey: boolean; ctrlKey: boolean; metaKey: boolean; altKey: boolean }> = {}, key = 'Enter') => ({ key, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, ...mods });

describe('composer send key', () => {
  it('keeps Enter to send and Shift+Enter for a line by default', () => {
    expect(enterAction(press())).toBe('send');
    expect(enterAction(press({ shiftKey: true }))).toBe('newline');
    expect(enterAction(press({}, 'a'))).toBeNull();
  });
  it('sends on Ctrl+Enter and breaks the line on Enter when chosen', () => {
    expect(enterAction(press(), 'ctrl-enter')).toBe('newline');
    expect(enterAction(press({ ctrlKey: true }), 'ctrl-enter')).toBe('send');
    expect(enterAction(press({ metaKey: true }), 'ctrl-enter', true)).toBe('send');
    expect(enterAction(press({ altKey: true }), 'ctrl-enter', true)).toBe('steer');
  });
  it('sends on Shift+Enter when chosen', () => {
    expect(enterAction(press(), 'shift-enter')).toBe('newline');
    expect(enterAction(press({ shiftKey: true }), 'shift-enter')).toBe('send');
  });
  it('steers a running turn with Ctrl or Alt+Enter as before', () => {
    expect(enterAction(press({ ctrlKey: true }), 'enter', true)).toBe('steer');
    expect(enterAction(press({ ctrlKey: true }), 'enter', false)).toBe('send');
  });
});

describe('send key hints', () => {
  it('names the chosen keys', async () => {
    const { enterHint } = await import('../apps/desktop/src/renderer/src/send-key');
    expect(enterHint('send', 'enter')).toBe('Enter to send · Shift+Enter for a new line');
    expect(enterHint('ask', 'ctrl-enter')).toBe('Ctrl+Enter to ask · Enter for a new line');
  });
  it('ignores Enter that confirms an input method word', () => {
    expect(enterAction({ ...press(), nativeEvent: { isComposing: true } })).toBeNull();
  });
});
