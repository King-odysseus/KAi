export type PatchOp =
  | { kind: 'update'; path: string; hunks: Array<{ oldText: string; newText: string }> }
  | { kind: 'add'; path: string; content: string }
  | { kind: 'delete'; path: string };

/** Parse the Codex V4A envelope without reading or changing any files. */
export function parseApplyPatch(patch: string): { ops: PatchOp[] } {
  const lines = patch.replace(/\r\n/g, '\n').split('\n');
  if (lines.at(-1) === '') lines.pop();
  if (lines[0] !== '*** Begin Patch') throw new Error('Patch must start with *** Begin Patch.');
  if (lines.at(-1) !== '*** End Patch') throw new Error('Patch must end with *** End Patch.');
  const ops: PatchOp[] = [];
  let index = 1;
  const end = lines.length - 1;
  while (index < end) {
    const header = /^\*\*\* (Update|Add|Delete) File: (.+)$/.exec(lines[index]!);
    if (!header || !header[2]!.trim()) throw new Error(`Line ${index + 1}: expected an Update, Add or Delete File header with a path.`);
    const [, kind, filePath] = header;
    index += 1;
    const bodyStart = index;
    while (index < end && !lines[index]!.startsWith('*** ')) index += 1;
    const body = lines.slice(bodyStart, index);
    if (kind === 'Delete') {
      if (body.length) throw new Error(`Delete File ${filePath} must have no body.`);
      ops.push({ kind: 'delete', path: filePath! });
    } else if (kind === 'Add') {
      if (!body.length) throw new Error(`Add File ${filePath} must have a non-empty body.`);
      if (body.some((line) => !line.startsWith('+'))) throw new Error(`Add File ${filePath}: every body line must start with +.`);
      ops.push({ kind: 'add', path: filePath!, content: body.map((line) => line.slice(1)).join('\n') });
    } else {
      const hunks: Array<{ oldText: string; newText: string }> = [];
      let oldLines: string[] = [];
      let newLines: string[] = [];
      let lineCount = 0;
      const flush = () => {
        if (!lineCount) return;
        hunks.push({ oldText: oldLines.join('\n'), newText: newLines.join('\n') });
        oldLines = [];
        newLines = [];
        lineCount = 0;
      };
      for (const [offset, line] of body.entries()) {
        if (line === '@@' || line.startsWith('@@ ')) {
          flush();
          continue;
        }
        const prefix = line[0];
        if (prefix !== ' ' && prefix !== '-' && prefix !== '+') throw new Error(`Line ${bodyStart + offset + 1}: update hunk lines must start with a space, - or +.`);
        if (prefix !== '+') oldLines.push(line.slice(1));
        if (prefix !== '-') newLines.push(line.slice(1));
        lineCount += 1;
      }
      flush();
      if (!hunks.length) throw new Error(`Update File ${filePath} must contain at least one hunk.`);
      ops.push({ kind: 'update', path: filePath!, hunks });
    }
  }
  return { ops };
}
