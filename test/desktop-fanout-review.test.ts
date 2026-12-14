import { describe, expect, it } from 'vitest';
import {
  DesktopChangeReviewer,
  REVIEW_LENSES,
  buildFilesReviewPrompt,
  buildLensReviewPrompt,
  mergeFindings,
  type ChangeReviewPorts,
} from '../apps/desktop/src/main/change-review';
import type { ReviewFinding } from '@kai/contracts';

const finding = (file: string, severity: ReviewFinding['severity'], note: string, line?: number): ReviewFinding => ({
  file,
  ...(line ? { line } : {}),
  severity,
  note,
});

describe('mergeFindings', () => {
  it('dedupes the same file and note, ignoring case and whitespace, keeping the first wording', () => {
    const merged = mergeFindings([
      [finding('a.ts', 'low', 'The  loop misses  the zero case.')],
      [finding('a.ts', 'high', 'the loop misses the zero case.')],
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0].note).toBe('The  loop misses  the zero case.');
  });

  it('raises a merged duplicate to the highest severity any pass gave it', () => {
    const merged = mergeFindings([
      [finding('a.ts', 'medium', 'The guard is wrong.')],
      [finding('a.ts', 'high', 'The guard is wrong.')],
      [finding('a.ts', 'low', 'The guard is wrong.')],
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0].severity).toBe('high');
  });

  it('treats findings on different files, or with different notes, as different', () => {
    const merged = mergeFindings([
      [finding('a.ts', 'low', 'Off by one.'), finding('b.ts', 'low', 'Off by one.'), finding('a.ts', 'low', 'Guard inverted.')],
    ]);
    expect(merged.map((item) => `${item.file}:${item.note}`)).toEqual(['a.ts:Off by one.', 'b.ts:Off by one.', 'a.ts:Guard inverted.']);
  });

  it('keeps first-appearance order across passes', () => {
    const merged = mergeFindings([
      [finding('a.ts', 'low', 'First.'), finding('b.ts', 'low', 'Second.')],
      [finding('c.ts', 'low', 'Third.'), finding('a.ts', 'medium', 'First.')],
    ]);
    expect(merged.map((item) => item.file)).toEqual(['a.ts', 'b.ts', 'c.ts']);
    expect(merged[0].severity).toBe('medium');
  });

  it('caps the merged list at 20 findings', () => {
    const many = Array.from({ length: 25 }, (_, index) => finding(`f${index}.ts`, 'low', `Problem ${index}.`));
    const merged = mergeFindings([many.slice(0, 15), many.slice(15)]);
    expect(merged).toHaveLength(20);
    expect(merged[0].note).toBe('Problem 0.');
    expect(merged[19].note).toBe('Problem 19.');
  });
});

describe('buildLensReviewPrompt', () => {
  it('appends the lens focus to the system prompt and leaves the user prompt untouched', () => {
    const base = buildFilesReviewPrompt('Add a constant', '=== FILE: a.ts ===\n+x', ['a.ts'], 'expert');
    const prompt = buildLensReviewPrompt('Add a constant', '=== FILE: a.ts ===\n+x', ['a.ts'], 'expert', 'Focus on secrets.');
    expect(prompt.system).toBe(`${base.system}\nFocus on secrets.`);
    expect(prompt.user).toBe(base.user);
  });
});

describe('reviewFilesFanOut', () => {
  const FILES = [{ path: 'src/a.ts', diff: '--- a\n+++ b\n @@\n+const x = 1;\n' }];

  it('runs every lens in parallel, merges the findings, and lets the sceptical pass dismiss one', async () => {
    let lensCalls = 0;
    const ports: ChangeReviewPorts = {
      pickConnection: async () => ({ connection: {} as never }),
      requester: {
        structuredRequest: async (_connection, _meta, _prompt, schemaName, _schema, parse) => {
          if (schemaName === 'kai_change_review_verify') {
            // Rejects the finding every lens duplicates (merged to index 0), keeps the unique one (index 1).
            return parse(JSON.stringify({
              verdicts: [
                { index: 0, verdict: 'rejected', reason: 'The diff contradicts it.' },
                { index: 1, verdict: 'plausible', reason: 'Cannot tell from the diff.' },
              ],
            })) as never;
          }
          const call = (lensCalls += 1);
          const replies = [
            // Every lens finds the same note; the security lens calls it high, so the merged severity is high.
            { ok: false, summary: 'Correctness summary.', issues: [{ file: 'src/a.ts', line: 3, severity: 'medium', note: 'The constant is never used.' }] },
            { ok: false, summary: 'Security summary.', issues: [{ file: 'src/a.ts', line: null, severity: 'high', note: 'the constant is  never   used.' }] },
            { ok: false, summary: 'Regression summary.', issues: [{ file: 'src/a.ts', line: 4, severity: 'low', note: 'Unrelated formatting change.' }] },
          ];
          return parse(JSON.stringify(replies[(call - 1) % replies.length])) as never;
        },
      },
    };
    const result = await new DesktopChangeReviewer(ports).reviewFilesFanOut('Add a constant', FILES, 'expert');
    // Three lenses ran, plus one verify pass over the merged set.
    expect(lensCalls).toBe(REVIEW_LENSES.length);
    expect(result.findings).toEqual([
      { file: 'src/a.ts', line: 4, severity: 'low', note: 'Unrelated formatting change.', verdict: 'plausible' },
    ]);
    expect(result.dismissed).toBe(1);
    // The only kept finding is low, so the recomputed ok is true even though the lenses said otherwise.
    expect(result.ok).toBe(true);
    expect(result.summary).toContain('Correctness summary.');
    expect(result.reviewedFiles).toEqual(['src/a.ts']);
    expect(result.skippedFiles).toEqual([]);
  });

  it('does not let a clean lens mask a high finding from another lens', async () => {
    let lensCalls = 0;
    const ports: ChangeReviewPorts = {
      pickConnection: async () => ({ connection: {} as never }),
      requester: {
        structuredRequest: async (_connection, _meta, _prompt, schemaName, _schema, parse) => {
          if (schemaName === 'kai_change_review_verify') {
            // The single high finding (merged index 0) survives the sceptical pass.
            return parse(JSON.stringify({
              verdicts: [{ index: 0, verdict: 'plausible', reason: 'Cannot tell from the diff.' }],
            })) as never;
          }
          const call = (lensCalls += 1);
          const replies = [
            { ok: true, summary: 'Clean.', issues: [] },
            { ok: false, summary: 'Found it.', issues: [{ file: 'src/a.ts', line: 2, severity: 'high', note: 'Hard-coded secret added.' }] },
            { ok: true, summary: 'Clean.', issues: [] },
          ];
          return parse(JSON.stringify(replies[(call - 1) % replies.length])) as never;
        },
      },
    };
    const result = await new DesktopChangeReviewer(ports).reviewFilesFanOut('Add a constant', FILES, 'expert');
    expect(lensCalls).toBe(REVIEW_LENSES.length);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0].severity).toBe('high');
    // Two lenses came back clean, but the surviving high finding must still fail the review.
    expect(result.ok).toBe(false);
  });

  it('returns ok with no findings when every lens comes back clean, without a verify pass', async () => {
    let calls = 0;
    const ports: ChangeReviewPorts = {
      pickConnection: async () => ({ connection: {} as never }),
      requester: {
        structuredRequest: async (_connection, _meta, _prompt, _schemaName, _schema, parse) => {
          calls += 1;
          return parse(JSON.stringify({ ok: true, summary: 'Nothing to worry about.', issues: [] })) as never;
        },
      },
    };
    const result = await new DesktopChangeReviewer(ports).reviewFilesFanOut('Add a constant', FILES, 'intermediate');
    expect(calls).toBe(REVIEW_LENSES.length);
    expect(result.ok).toBe(true);
    expect(result.findings).toEqual([]);
    expect(result.summary).toBe('Nothing to worry about. Nothing to worry about. Nothing to worry about.');
    expect(result.reviewedFiles).toEqual(['src/a.ts']);
  });

  it('explains what to set up when there is no model, instead of quietly returning nothing', async () => {
    const ports: ChangeReviewPorts = {
      pickConnection: async () => ({ reason: 'No model.' }),
      requester: { structuredRequest: async () => { throw new Error('should not be called'); } },
    };
    await expect(new DesktopChangeReviewer(ports).reviewFilesFanOut('', FILES, 'novice'))
      .rejects.toThrow(/No model\..*Settings/);
  });

  it('returns ok with nothing read when every diff is blank', async () => {
    const ports: ChangeReviewPorts = {
      pickConnection: async () => ({ connection: {} as never }),
      requester: { structuredRequest: async () => { throw new Error('should not be called'); } },
    };
    const result = await new DesktopChangeReviewer(ports).reviewFilesFanOut('', [{ path: 'empty.ts', diff: '   ' }], 'novice');
    expect(result.ok).toBe(true);
    expect(result.findings).toEqual([]);
    expect(result.reviewedFiles).toEqual([]);
    expect(result.skippedFiles).toEqual([{ file: 'empty.ts', reason: 'No text changes to read' }]);
  });
});