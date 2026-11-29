import { describe, expect, it, vi } from 'vitest';
import { replaceFile } from '../apps/desktop/src/main/replace-file';

const busy = () => Object.assign(new Error('in use'), { code: 'EPERM' });

describe('replacing a file someone is reading', () => {
  it('tries again until it is free', async () => {
    const rename = vi.fn().mockRejectedValueOnce(busy()).mockRejectedValueOnce(busy()).mockResolvedValue(undefined);
    await replaceFile('a.tmp', 'a.json', rename);
    expect(rename).toHaveBeenCalledTimes(3);
  });

  it('gives up on a different failure at once, and on a file that stays in use', async () => {
    const gone = vi.fn().mockRejectedValue(Object.assign(new Error('gone'), { code: 'ENOENT' }));
    await expect(replaceFile('a.tmp', 'a.json', gone)).rejects.toThrow('gone');
    expect(gone).toHaveBeenCalledTimes(1);
    const stuck = vi.fn().mockRejectedValue(busy());
    await expect(replaceFile('a.tmp', 'a.json', stuck)).rejects.toThrow('in use');
    expect(stuck).toHaveBeenCalledTimes(12);
  });
});
