import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Where a one-shot model request reports what it is writing while it writes it.
 *
 * The Studio chat, Build with me and the Crew chat ask for one structured reply and used to show nothing until all of
 * it had arrived. A caller wraps its request in `modelStream.run(sink, …)`; the request then asks the provider to
 * stream, hands the sink each piece, and still returns the same whole reply at the end. A provider or protocol that
 * cannot stream simply never calls the sink, so the caller needs no second path.
 */
export interface ModelStreamSink {
  /** The JSON field that holds the reply's words, such as "reply"; without it the whole streamed content is shown. */
  replyField?: string;
  /** The reply's own words so far, taken from the field the JSON answer keeps them in. */
  text(textSoFar: string): void;
  /** A piece of the model's reasoning, when the provider sends it. */
  thinking(piece: string): void;
  /** A new attempt starts (a plain retry after an empty structured reply): drop what was shown. */
  reset(): void;
}

export const modelStream = new AsyncLocalStorage<ModelStreamSink>();

/**
 * The value of one top-level string field in a JSON object that is still being written, decoded as far as it has
 * arrived. `{"reply":"Hello\nWor` gives "Hello\nWor". Returns '' until the field has started.
 */
export function partialJsonString(raw: string, field: string): string {
  const key = new RegExp(`"${field}"\\s*:\\s*"`).exec(raw);
  if (!key) return '';
  let out = '';
  for (let index = key.index + key[0].length; index < raw.length; index += 1) {
    const char = raw[index]!;
    if (char === '"') return out;
    if (char !== '\\') { out += char; continue; }
    const next = raw[index + 1];
    if (next === undefined) return out;
    if (next === 'u') {
      const hex = raw.slice(index + 2, index + 6);
      if (hex.length < 4) return out;
      out += String.fromCharCode(parseInt(hex, 16));
      index += 5;
      continue;
    }
    out += ({ n: '\n', t: '\t', r: '\r', b: '\b', f: '\f' } as Record<string, string>)[next] ?? next;
    index += 1;
  }
  return out;
}

/** Reads a chat-completions event stream to its end, calling the sink as pieces arrive. */
export async function readChatCompletionStream(
  response: Response,
  sink: ModelStreamSink,
  replyField: string | null,
): Promise<{ content: string; reasoning: string; usage: unknown; raw: Record<string, unknown> }> {
  if (!response.body) throw new Error('The provider sent no stream.');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let content = '';
  let reasoning = '';
  let usage: unknown;
  let finish: unknown;
  let lastSent = 0;
  const flushText = (force: boolean): void => {
    const now = Date.now();
    if (!force && now - lastSent < 60) return;
    lastSent = now;
    sink.text(replyField ? partialJsonString(content, replyField) : content);
  };
  const handle = (line: string): void => {
    const trimmed = line.trim();
    if (!trimmed.startsWith('data:')) return;
    const payload = trimmed.slice(5).trim();
    if (!payload || payload === '[DONE]') return;
    let chunk: Record<string, unknown>;
    try { chunk = JSON.parse(payload) as Record<string, unknown>; } catch { return; }
    if (chunk.usage) usage = chunk.usage;
    const choice = Array.isArray(chunk.choices) && chunk.choices[0] && typeof chunk.choices[0] === 'object' ? chunk.choices[0] as Record<string, unknown> : null;
    if (choice?.finish_reason) finish = choice.finish_reason;
    const delta = choice?.delta && typeof choice.delta === 'object' ? choice.delta as Record<string, unknown> : null;
    if (!delta) return;
    if (typeof delta.reasoning_content === 'string' && delta.reasoning_content) {
      reasoning += delta.reasoning_content;
      sink.thinking(delta.reasoning_content);
    }
    if (typeof delta.content === 'string' && delta.content) {
      content += delta.content;
      flushText(false);
    }
  };
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let newline = buffer.indexOf('\n');
    while (newline >= 0) {
      handle(buffer.slice(0, newline));
      buffer = buffer.slice(newline + 1);
      newline = buffer.indexOf('\n');
    }
  }
  if (buffer) handle(buffer);
  flushText(true);
  // Shaped like a non-streamed reply, so the caller's own checks (empty content, usage) read it unchanged.
  return {
    content,
    reasoning,
    usage,
    raw: { choices: [{ message: { content, ...(reasoning ? { reasoning_content: reasoning } : {}) }, finish_reason: finish ?? null }], ...(usage ? { usage } : {}) },
  };
}
