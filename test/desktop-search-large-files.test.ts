import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { DesktopProjectToolRuntime } from '../apps/desktop/src/main/project-tools';

const folders: string[] = [];
afterEach(() => { for (const folder of folders.splice(0)) fs.rmSync(folder, { recursive: true, force: true }); });

function project(files: Record<string, string>) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'search-large-'));
  folders.push(root);
  for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(root, name), content);
  return new DesktopProjectToolRuntime(root);
}
type Found = { matches: Array<{ path: string; line: number }>; kaiNotice?: string };
const filler = (characters: number) => '# filler line\n'.repeat(Math.ceil(characters / 14));

describe('searching a project with large files', () => {
  it('finds a definition near the end of a file of several hundred kilobytes', async () => {
    const tools = project({ 'views.py': `${filler(400_000)}def require_member(request):\n    pass\n` });
    for (const input of [{ query: 'def require_member' }, { query: 'require_member', path: 'views.py', regex: true }]) {
      const result = await tools.execute('search_files', input);
      expect((result.output as Found).matches).toHaveLength(1);
    }
  });

  it('says so when a file was too large to look at', async () => {
    const tools = project({ 'huge.txt': filler(4_300_000), 'small.txt': 'nothing here\n' });
    const result = (await tools.execute('search_files', { query: 'absent' })).output as Found;
    expect(result.matches).toEqual([]);
    expect(result.kaiNotice).toContain('huge.txt');
  });
});
