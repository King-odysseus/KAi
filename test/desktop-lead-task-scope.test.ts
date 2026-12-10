import { describe, expect, it } from 'vitest';
import { leadTaskScope } from '../apps/desktop/src/main/lead-task-scope';

describe('leadTaskScope', () => {
  it('reads files, done checks and the check command from a full task', () => {
    const task = [
      '### Goal',
      'Add a login form.',
      '### Files',
      '- src/login.ts',
      '- `src/login.test.ts`',
      '### Steps',
      '1. Add the form.',
      '### Done checks',
      '- the form submits',
      '### Check command',
      '```sh',
      'npm test -- login',
      '```',
    ].join('\n');
    expect(leadTaskScope(task)).toEqual({
      files: ['src/login.ts', 'src/login.test.ts'],
      checks: ['the form submits'],
      checkCommand: 'npm test -- login',
    });
  });

  it('omits the check command when no real check is available', () => {
    const scope = leadTaskScope(
      '### Check command\nNo real check is available.'
    );
    expect(scope).not.toBeNull();
    expect(scope!.checkCommand).toBeUndefined();
  });

  it('returns null when the task has none of the sections', () => {
    expect(leadTaskScope('Just do the thing.')).toBeNull();
  });

  it('accepts a two-hash heading and an inline-code command', () => {
    const scope = leadTaskScope('## Check command\n`npm run check`');
    expect(scope!.checkCommand).toBe('npm run check');
  });
});