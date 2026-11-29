import { describe, expect, it } from 'vitest';
import { parseComposerCommand, soundsLikeBigJob } from '../apps/desktop/src/renderer/src/components/composer-commands';

describe('composer commands', () => {
  it.each([
    ['/plan improve the login', 'plan', 'improve the login'],
    ['/review', 'review', ''],
    ['/compare-design the header', 'equalizer', 'the header'],
  ])('parses %s', (input, intent, text) => {
    expect(parseComposerCommand(input)).toMatchObject({ command: { kind: 'task', intent }, text });
  });
  it.each([['/build app', 'build'], ['/crew', 'crew'], ['/commit', 'git']])('opens %s', (input, view) => {
    expect(parseComposerCommand(input)).toMatchObject({ command: { kind: 'view', view } });
  });
  it('does not parse a command inside a sentence or an unknown command', () => {
    expect(parseComposerCommand('Please /plan this')).toBeNull();
    expect(parseComposerCommand('/unknown')).toBeNull();
  });
});

describe('big job hint', () => {
  it.each(['Build a task board app', 'Create a website for my shop', 'Make a feature for team invites'])('flags %s', (text) => {
    expect(soundsLikeBigJob(text)).toBe(true);
  });
  it.each(['Can you build an app?', 'Fix the app bug', 'Build a small helper function'])('does not flag %s', (text) => {
    expect(soundsLikeBigJob(text)).toBe(false);
  });
});
