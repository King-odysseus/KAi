import { modelProbeResultSchema, type ModelProbeInput, type ModelProbeResult } from '@kai/contracts';
import type { ModelFetchOptions } from './model-transport';

export interface ModelProbeTarget {
  provider: string;
  baseUrl: string;
  model: string;
  apiKey?: string;
  host: ModelFetchOptions['host'];
  statusRoot?: string;
}

export type ModelProbeFetcher = (
  url: string,
  init: RequestInit & { signal: AbortSignal },
  options: ModelFetchOptions,
) => Promise<Response>;

/** A cheap preflight for local agent workflows: verify the selected model returns a valid tool call. */
export async function probeToolCalling(
  target: ModelProbeTarget,
  fetchModel: ModelProbeFetcher,
): Promise<void> {
  const headers: Record<string, string> = { 'content-type': 'application/json', accept: 'application/json' };
  if (target.apiKey) headers.authorization = `Bearer ${target.apiKey}`;
  // Real runs use tool_choice "auto" and models that think first need room to finish before they call. Some servers
  // ignore a forced choice, so a model passes if either way produces the call.
  const attempt = async (toolChoice: unknown, content: string): Promise<boolean> => {
    const response = await fetchModel(chatCompletionUrl(target.baseUrl), {
      method: 'POST', headers,
      body: JSON.stringify({
        model: target.model,
        messages: [{ role: 'user', content }],
        tools: [ECHO_TOOL],
        tool_choice: toolChoice,
        max_tokens: 1024,
      }),
      signal: AbortSignal.timeout(target.host === 'cloud' ? 30_000 : 120_000),
    }, { host: target.host, statusRoot: target.statusRoot, apiKey: target.apiKey });
    const body = await readBody(response);
    if (!response.ok) throw providerError(response.status, body);
    const call = body.choices?.[0]?.message?.tool_calls?.[0];
    return call?.function?.name === 'kai_probe_echo' && Boolean(call.id);
  };
  if (await attempt({ type: 'function', function: { name: 'kai_probe_echo' } }, 'Call kai_probe_echo with value "ready".')) return;
  if (await attempt('auto', 'Use the kai_probe_echo tool now, with value "ready". Do not answer in text.')) return;
  throw new Error('The model did not return the requested tool call. It may not be suitable for Crew or Build with me tool workflows');
}

const ECHO_TOOL = {
  type: 'function',
  function: {
    name: 'kai_probe_echo',
    description: 'Return the value unchanged.',
    parameters: { type: 'object', properties: { value: { type: 'string' } }, required: ['value'], additionalProperties: false },
  },
};
const IMAGE = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/pCYAAAAASUVORK5CYII=';

export async function probeModel(
  input: ModelProbeInput,
  target: ModelProbeTarget,
  fetchModel: ModelProbeFetcher,
): Promise<ModelProbeResult> {
  const started = Date.now();
  const endpoint = chatCompletionUrl(target.baseUrl);
  const headers: Record<string, string> = { 'content-type': 'application/json', accept: 'application/json' };
  if (target.apiKey) headers.authorization = `Bearer ${target.apiKey}`;
  const timeoutMs = target.host === 'cloud' ? 120_000 : 3 * 60 * 60 * 1000;
  const request = async (body: Record<string, unknown>): Promise<Response> => fetchModel(endpoint, {
    method: 'POST', headers, body: JSON.stringify({ model: target.model, ...body }), signal: AbortSignal.timeout(timeoutMs),
  }, { host: target.host, statusRoot: target.statusRoot, apiKey: target.apiKey });
  const result = (checks: ModelProbeResult['checks']): ModelProbeResult => modelProbeResultSchema.parse({
    model: input.model,
    checks,
    totalDurationMs: Math.max(0, Date.now() - started),
  });

  let toolCallId = '';
  let toolCall: ModelProbeResult['checks']['toolCall'];
  const toolStart = Date.now();
  try {
    const response = await request({
      messages: [{ role: 'user', content: 'Call kai_probe_echo with value "probe-ok".' }],
      tools: [ECHO_TOOL], tool_choice: { type: 'function', function: { name: 'kai_probe_echo' } }, max_tokens: 64,
    });
    const body = await readBody(response);
    const call = body.choices?.[0]?.message?.tool_calls?.[0];
    if (!response.ok) throw providerError(response.status, body);
    if (call?.function?.name !== 'kai_probe_echo' || !call.id) throw new Error('The model did not return the requested tool call.');
    toolCallId = call.id;
    toolCall = { passed: true, durationMs: Date.now() - toolStart };
  } catch (error) { toolCall = fail(error, toolStart); }

  let toolFollowUp: ModelProbeResult['checks']['toolFollowUp'];
  const followStart = Date.now();
  if (!toolCallId) toolFollowUp = { passed: false, reason: 'Skipped because the tool-call probe did not pass.' };
  else try {
    const response = await request({
      messages: [
        { role: 'user', content: 'Call kai_probe_echo with value "probe-ok".' },
        { role: 'assistant', content: null, tool_calls: [{ id: toolCallId, type: 'function', function: { name: 'kai_probe_echo', arguments: '{"value":"probe-ok"}' } }] },
        { role: 'tool', tool_call_id: toolCallId, content: '{"value":"probe-ok"}' },
        { role: 'user', content: 'Confirm the tool returned probe-ok.' },
      ], max_tokens: 64,
    });
    const body = await readBody(response);
    if (!response.ok) throw providerError(response.status, body);
    if (!body.choices?.[0]?.message?.content) throw new Error('The model did not answer after receiving the tool result.');
    toolFollowUp = { passed: true, durationMs: Date.now() - followStart };
  } catch (error) { toolFollowUp = fail(error, followStart); }

  const jsonStart = Date.now();
  let jsonSchema: ModelProbeResult['checks']['jsonSchema'];
  try {
    const response = await request({
      messages: [{ role: 'user', content: 'Return ok as true.' }],
      response_format: { type: 'json_schema', json_schema: { name: 'kai_probe_result', strict: true, schema: {
        type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'], additionalProperties: false,
      } } }, max_tokens: 32,
    });
    const body = await readBody(response);
    if (!response.ok) throw providerError(response.status, body);
    const content = body.choices?.[0]?.message?.content;
    if (typeof content !== 'string' || JSON.parse(content).ok !== true) throw new Error('The model did not return the required JSON-schema result.');
    jsonSchema = { passed: true, durationMs: Date.now() - jsonStart };
  } catch (error) { jsonSchema = fail(error, jsonStart); }

  const imageStart = Date.now();
  let image: ModelProbeResult['checks']['image'];
  try {
    const response = await request({
      messages: [{ role: 'user', content: [{ type: 'text', text: 'Describe this image in one word.' }, { type: 'image_url', image_url: { url: IMAGE } }] }], max_tokens: 32,
    });
    const body = await readBody(response);
    if (!response.ok) throw providerError(response.status, body);
    if (!body.choices?.[0]?.message?.content) throw new Error('The model did not return a reply to the image.');
    image = { passed: true, durationMs: Date.now() - imageStart };
  } catch (error) { image = fail(error, imageStart); }

  const timingStart = Date.now();
  let timing: ModelProbeResult['checks']['timing'];
  try {
    // A repeated ordinary word is approximately one token in common tokenizers, giving a meaningful 20k-token prefill.
    const prompt = `Read this timing sample and reply READY: ${'word '.repeat(20_000)}`;
    const response = await request({ messages: [{ role: 'user', content: prompt }], max_tokens: 8 });
    const body = await readBody(response);
    if (!response.ok) throw providerError(response.status, body);
    if (!body.choices?.[0]?.message?.content) throw new Error('The model did not complete the timing request.');
    timing = { passed: true, durationMs: Date.now() - timingStart };
  } catch (error) { timing = fail(error, timingStart); }

  return result({ toolCall, toolFollowUp, jsonSchema, image, timing });
}

export function chatCompletionUrl(baseUrl: string): string {
  const clean = baseUrl.replace(/\/+$/, '');
  if (/\/chat\/completions$/i.test(clean)) return clean;
  return /\/v1$/i.test(clean) ? `${clean}/chat/completions` : `${clean}/v1/chat/completions`;
}

type ProbeBody = { choices?: Array<{ message?: { content?: unknown; tool_calls?: Array<{ id?: string; function?: { name?: string } }> } }> };
async function readBody(response: Response): Promise<ProbeBody> {
  return await response.json() as ProbeBody;
}
function providerError(status: number, body: ProbeBody): Error {
  return new Error(`Provider returned HTTP ${status}${JSON.stringify(body).slice(0, 300) ? `: ${JSON.stringify(body).slice(0, 300)}` : '.'}`);
}
function fail(error: unknown, startedAt: number): { passed: false; reason: string; durationMs: number } {
  return { passed: false, reason: error instanceof Error ? error.message.slice(0, 1_000) : String(error).slice(0, 1_000), durationMs: Date.now() - startedAt };
}
