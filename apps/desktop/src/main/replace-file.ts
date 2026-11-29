import * as fs from 'node:fs/promises';

/** What Windows answers while someone else has the file being replaced open, which passes in a moment. */
const IN_USE = new Set(['EPERM', 'EACCES', 'EBUSY']);

/** Puts a finished temporary file in another's place, waiting out a reader that has it open. */
export async function replaceFile(temporary: string, target: string, rename: typeof fs.rename = fs.rename): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await rename(temporary, target);
      return;
    } catch (error) {
      if (!IN_USE.has((error as NodeJS.ErrnoException).code ?? '') || attempt >= 12) throw error;
      await new Promise((resolve) => setTimeout(resolve, 10 * attempt));
    }
  }
}
