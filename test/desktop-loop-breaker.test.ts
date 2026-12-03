import { describe, expect, it } from 'vitest';
import { loopEvidence, loopStart, LoopWatch } from '../apps/desktop/src/main/loop-breaker';

const paragraph = (n: number) => `Step ${n}: the helper reads item ${n * 7} and writes the total for group ${n % 5}.`;
const block = [
  'The problem in the last case is that the stand-in server answers every request with success.',
  'Looking at the stand-in:',
  'return { ok: true, status: 200, json: async () => ({ status: \'ok\' }) }',
  'Looking at the setup, the stand-in matches part of the address and ignores the method.',
].join('\n\n') + '\n\n';

describe('a reply that loops', () => {
  it('is found after a few copies of a block, keeping the lead-in and one copy', () => {
    const text = `Let me look.\n\n${block.repeat(5)}`;
    expect(loopStart(text)).toBeLessThanOrEqual('Let me look.\n\n'.length + block.length + 100);
    expect(loopStart(`Let me look.\n\n${block.repeat(2)}`)).toBeUndefined();
  });

  it('is found with no line breaks, and for a short line only after many copies', () => {
    const sentence = 'I will now run the tests to check the result of that change. ';
    expect(loopStart(sentence.repeat(30))).toBeDefined();
    expect(loopStart(`Plan:\n${sentence.repeat(3)}`)).toBeUndefined();
  });

  it('leaves alone long writing that is only alike', () => {
    expect(loopStart(Array.from({ length: 400 }, (_, index) => paragraph(index)).join('\n'))).toBeUndefined();
    expect(loopStart(`${'| - |\n'.repeat(4)}A short table.`)).toBeUndefined();
    expect(loopStart('-'.repeat(5_000))).toBeUndefined();
  });

  it('is noticed while the reply streams', () => {
    const watch = new LoopWatch();
    const whole = block.repeat(12);
    let found: number | undefined;
    let fed = 0;
    for (; fed < whole.length && found === undefined; fed += 37) found = watch.feed(whole.slice(fed, fed + 37));
    expect(found).toBeDefined();
    expect(fed).toBeLessThan(block.length * 7);
  });

  it('keeps the repeated block and the repeat count with the cutoff', () => {
    const repeated = `${'This is the repeated sentence used to identify a model loop. '}`;
    const watch = new LoopWatch();
    const found = watch.feed(repeated.repeat(12));
    expect(found).toBeDefined();
    expect(watch.evidence).toMatchObject({ block: repeated, repeats: 11 });
    expect(loopEvidence(repeated.repeat(12))).toMatchObject({ block: repeated, repeats: 11 });
  });
});
