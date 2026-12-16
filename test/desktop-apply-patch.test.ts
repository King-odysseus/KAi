import { describe, expect, it } from 'vitest';
import { parseApplyPatch } from '../apps/desktop/src/main/apply-patch';

const envelope = (body: string) => `*** Begin Patch\n${body}\n*** End Patch`;

describe('Codex V4A parser', () => {
  it('turns update context, removals and additions into exact replacements', () => {
    expect(parseApplyPatch(envelope('*** Update File: src/main.ts\n@@ optional locator\n before\n-old\n+new\n after'))).toEqual({
      ops: [{ kind: 'update', path: 'src/main.ts', hunks: [{ oldText: 'before\nold\nafter', newText: 'before\nnew\nafter' }] }],
    });
  });

  it('creates a file from plus-prefixed lines', () => {
    expect(parseApplyPatch(envelope('*** Add File: new.ts\n+first\n+second\n+'))).toEqual({
      ops: [{ kind: 'add', path: 'new.ts', content: 'first\nsecond\n' }],
    });
  });

  it('deletes a file without a body', () => {
    expect(parseApplyPatch(envelope('*** Delete File: old.ts'))).toEqual({ ops: [{ kind: 'delete', path: 'old.ts' }] });
  });

  it('parses multiple files and multiple ordered hunks', () => {
    expect(parseApplyPatch(envelope('*** Update File: a.ts\n-old\n+new\n@@ another hint\n-second\n+next\n*** Add File: b.ts\n+created\n*** Delete File: c.ts')).ops).toEqual([
      { kind: 'update', path: 'a.ts', hunks: [{ oldText: 'old', newText: 'new' }, { oldText: 'second', newText: 'next' }] },
      { kind: 'add', path: 'b.ts', content: 'created' },
      { kind: 'delete', path: 'c.ts' },
    ]);
  });

  it('supports insertion with context', () => {
    expect(parseApplyPatch(envelope('*** Update File: a.ts\n context\n+inserted')).ops).toEqual([
      { kind: 'update', path: 'a.ts', hunks: [{ oldText: 'context', newText: 'context\ninserted' }] },
    ]);
  });

  it('supports deletion with context', () => {
    expect(parseApplyPatch(envelope('*** Update File: a.ts\n context\n-removed')).ops).toEqual([
      { kind: 'update', path: 'a.ts', hunks: [{ oldText: 'context\nremoved', newText: 'context' }] },
    ]);
  });

  it('normalizes CRLF envelopes and accepts a terminal newline', () => {
    expect(parseApplyPatch(`${envelope('*** Add File: a.ts\n+content')}\n`.replace(/\n/g, '\r\n')).ops).toEqual([
      { kind: 'add', path: 'a.ts', content: 'content' },
    ]);
  });

  it.each([
    ['*** Add File: a.ts\n+x\n*** End Patch', 'start with *** Begin Patch'],
    ['*** Begin Patch\n*** Delete File: a.ts', 'end with *** End Patch'],
    [envelope('*** Unknown File: a.ts'), 'expected an Update, Add or Delete File header'],
    [envelope('*** Add File: a.ts'), 'non-empty body'],
    [envelope('*** Add File: a.ts\ncontent'), 'every body line must start with +'],
    [envelope('*** Delete File: a.ts\n-content'), 'must have no body'],
    [envelope('*** Update File: a.ts\n@@ hint'), 'at least one hunk'],
    [envelope('*** Update File: a.ts\ninvalid'), 'update hunk lines must start'],
    [envelope('*** Update File: '), 'header with a path'],
  ])('rejects malformed patch %s', (patch, message) => {
    expect(() => parseApplyPatch(patch)).toThrow(message);
  });
});
