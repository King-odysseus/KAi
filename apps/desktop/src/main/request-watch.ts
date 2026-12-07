import { createHash } from 'node:crypto';

/**
 * Notices when a request to a model on the person's own hardware no longer starts the way the last one did.
 *
 * Such a server reuses its work only while every earlier message is byte for byte what it was; the first message that
 * differs makes it read everything after it again. This keeps a short fingerprint of each message sent, and when the
 * next request changes one that was already sent, says which, what it was and what it is now, and what did it.
 */
export interface RequestWatch {
  hashes: string[];
  heads: string[];
  /** What rewrote the history on purpose since the last request (a fold, a picture read), when something did. */
  cause?: string;
}

export function createRequestWatch(): RequestWatch {
  return { hashes: [], heads: [] };
}

let observe: ((note: string) => void) | undefined;
/** Where the notes go. Set once at start-up. */
export function configureRequestWatch(options: { observe?: (note: string) => void }): void {
  if (options.observe) observe = options.observe;
}

function headOf(message: unknown): string {
  const content = (message as { content?: unknown })?.content;
  const text = typeof content === 'string' ? content : JSON.stringify(content ?? message);
  return text.replace(/\s+/g, ' ').slice(0, 80);
}

function hashOf(message: unknown): string {
  return createHash('sha1').update(JSON.stringify(message)).digest('hex').slice(0, 8);
}

/**
 * Compares the messages about to be sent with the ones last sent, then remembers these. Returns the note, or null when
 * everything already sent is unchanged (new messages added at the end are the normal case).
 */
export function checkRequestPrefix(watch: RequestWatch, messages: readonly unknown[], label?: string): string | null {
  let note: string | null = null;
  const shared = Math.min(watch.hashes.length, messages.length);
  for (let index = 0; index < shared; index += 1) {
    if (hashOf(messages[index]) === watch.hashes[index]) continue;
    note = `Request to the model changed at message ${index + 1} (the last request had ${watch.hashes.length}, this one has ${messages.length})`
      + `${label ? ` [${label}]` : ''}: was #${watch.hashes[index]} "${watch.heads[index]}", now #${hashOf(messages[index])} "${headOf(messages[index])}". `
      + `Cause: ${watch.cause ?? 'none of the known rewrites, so this one is unexplained'}.`;
    break;
  }
  if (!note && messages.length < watch.hashes.length && watch.cause) {
    note = `Request to the model is shorter than the last (${watch.hashes.length} messages, now ${messages.length})${label ? ` [${label}]` : ''}. Cause: ${watch.cause}.`;
  }
  watch.hashes = messages.map(hashOf);
  watch.heads = messages.map(headOf);
  watch.cause = undefined;
  if (note) observe?.(note);
  return note;
}
