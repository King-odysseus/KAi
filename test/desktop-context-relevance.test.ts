import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { rankProjectContextFiles } from '../apps/desktop/src/main/context-relevance';
import { loadProjectContext } from '../apps/desktop/src/main/learning-tutor';

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe('project context relevance', () => {
  it('prefers a basename mention over a directory match', () => {
    expect(rankProjectContextFiles('auth', ['src/auth.ts', 'auth/client.ts'])[0]).toBe('src/auth.ts');
  });

  it('splits camelCase identifiers', () => {
    expect(rankProjectContextFiles('change SettingsView behavior', ['src/settings/SettingsView.tsx'])).toEqual(['src/settings/SettingsView.tsx']);
  });

  it('ignores stopwords and returns no unrelated paths', () => {
    expect(rankProjectContextFiles('please update the project and make this work', ['src/auth.ts'])).toEqual([]);
    expect(rankProjectContextFiles('settings', ['src/auth.ts'])).toEqual([]);
  });

  it('inserts focused files while preserving the no-focus selection', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'kai-context-relevance-'));
    temporaryDirectories.push(root);
    await mkdir(path.join(root, 'src'), { recursive: true });
    await writeFile(path.join(root, 'README.md'), 'Project notes.\n', 'utf8');
    await writeFile(path.join(root, 'src', 'index.ts'), 'export const start = true;\n', 'utf8');
    for (let index = 0; index < 26; index += 1) {
      await writeFile(path.join(root, 'src', `file${String(index).padStart(2, '0')}.ts`), `export const value${index} = ${index};\n`, 'utf8');
    }
    await writeFile(path.join(root, 'src', 'zzBillingSettings.ts'), 'export const billingSnapshot = "focused billing content";\n', 'utf8');

    const baseline = await loadProjectContext(root);
    const withoutFocus = await loadProjectContext(root, undefined, undefined, false);
    const withFocus = await loadProjectContext(root, undefined, undefined, false, 'billing settings');

    expect(withoutFocus).toBe(baseline);
    expect(withFocus).toContain('File: src/zzBillingSettings.ts');
    expect(withFocus).toContain('focused billing content');
    expect(baseline).not.toContain('File: src/zzBillingSettings.ts');
  });
});
