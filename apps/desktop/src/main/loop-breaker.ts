/**
 * Catches a model that has stopped making sense: the same block of text, character for character, over and over. A
 * small model that falls into this does not climb out, and every copy takes more of its window. It is only called a
 * loop when the copies are exact, back to back and long, which writing that is merely repetitive never is.
 */

/** How much of the end of a reply is looked at, and so the longest block that can be recognised. */
const TAIL_CHARS = 24_000;
/** Looked at again after this much new text. */
const CHECK_EVERY = 400;
const ANCHOR_CHARS = 80;
const MIN_BLOCK = 40;
/** The shorter the block, the more often it has to come back before it is a loop. */
const LONG_BLOCK = 600;
const MIDDLE_BLOCK = 200;
const LONG_REPEATS = 3;
const MIDDLE_REPEATS = 4;
const SHORT_REPEATS = 8;
const CANDIDATES = 40;

/** Where the looping starts to add nothing: the length of the text up to the end of its first copy. */
export function loopStart(text: string): number | undefined {
  const tail = text.slice(-TAIL_CHARS);
  const anchor = tail.slice(-ANCHOR_CHARS);
  if (anchor.length < ANCHOR_CHARS) return undefined;
  let at = tail.lastIndexOf(anchor, tail.length - ANCHOR_CHARS - 1);
  for (let tried = 0; at !== -1 && tried < CANDIDATES; tried += 1) {
    const block = tail.length - ANCHOR_CHARS - at;
    const repeats = block >= LONG_BLOCK ? LONG_REPEATS : block >= MIDDLE_BLOCK ? MIDDLE_REPEATS : SHORT_REPEATS;
    const span = block * repeats;
    if (block >= MIN_BLOCK && span <= tail.length) {
      const last = tail.slice(tail.length - span);
      // Equal to itself shifted by one block: every copy is the same as the one before.
      if (last.slice(block) === last.slice(0, span - block) && /\p{L}/u.test(last.slice(0, block))) {
        let start = text.length - span;
        while (start - block >= 0 && text.slice(start - block, start) === text.slice(start, start + block)) start -= block;
        return start + block;
      }
    }
    at = at === 0 ? -1 : tail.lastIndexOf(anchor, at - 1);
  }
  return undefined;
}

/** Fed a reply as it streams. */
export class LoopWatch {
  private text = '';
  private checkedAt = 0;

  /** The length worth keeping, the moment the reply is found to be looping; otherwise undefined. */
  feed(delta: string): number | undefined {
    this.text += delta;
    if (this.text.length - this.checkedAt < CHECK_EVERY) return undefined;
    this.checkedAt = this.text.length;
    return loopStart(this.text);
  }
}
