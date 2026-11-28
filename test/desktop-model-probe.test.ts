import { describe, expect, it } from 'vitest';
import { modelProbeGate } from '../packages/contracts/src/model-probe';
import { probeModel, type ModelProbeFetcher } from '../apps/desktop/src/main/model-probe';

const input = { provider: 'lmstudio' as const, baseUrl: 'http://127.0.0.1:1234/v1', credentialId: 'provider.lmstudio', model: 'qwen-coder' };
const target = { provider: 'lmstudio', baseUrl: input.baseUrl, model: input.model, host: 'this-computer' as const };

function fakeServer(failPart?: 'toolCall' | 'toolFollowUp' | 'jsonSchema' | 'image' | 'timing'): { fetcher: ModelProbeFetcher; requests: Array<Record<string, unknown>> } {
  const requests: Array<Record<string, unknown>> = [];
  const fetcher: ModelProbeFetcher = async (_url, init) => {
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    requests.push(body);
    const messages = body.messages as Array<{ role?: string; content?: unknown }>;
    const hasToolChoice = Array.isArray(body.tools);
    const hasToolResult = messages.some((message) => message.role === 'tool');
    const hasSchema = Boolean(body.response_format);
    const imageMessage = messages.find((message) => Array.isArray(message.content) && JSON.stringify(message.content).includes('image_url'));
    const timingMessage = messages.find((message) => typeof message.content === 'string' && message.content.length > 80_000);
    const isFailed = (hasToolChoice && failPart === 'toolCall')
      || (hasToolResult && failPart === 'toolFollowUp')
      || (hasSchema && failPart === 'jsonSchema')
      || (Boolean(imageMessage) && failPart === 'image')
      || (Boolean(timingMessage) && failPart === 'timing');
    if (isFailed) return Response.json({ error: { message: `${failPart} rejected` } }, { status: 400 });
    return hasToolChoice
      ? Response.json({ choices: [{ message: { tool_calls: [{ id: 'call-1', function: { name: 'kai_probe_echo' } }] } }] })
      : Response.json({ choices: [{ message: { content: hasSchema ? '{"ok":true}' : 'probe-ok' } }] });
  };
  return { fetcher, requests };
}

describe('model capability probe', () => {
  it('checks tool call plus result follow-up, JSON schema, image input, and a 20k timing prompt', async () => {
    const fake = fakeServer();
    const result = await probeModel(input, target, fake.fetcher);
    expect(result.checks).toMatchObject({
      toolCall: { passed: true }, toolFollowUp: { passed: true }, jsonSchema: { passed: true }, image: { passed: true }, timing: { passed: true },
    });
    expect(fake.requests.some((request) => (request.messages as Array<{ content?: string }>)[0]?.content?.length! > 80_000)).toBe(true);
  });

  it.each(['toolCall', 'toolFollowUp', 'jsonSchema', 'image', 'timing'] as const)('returns the failing %s reason and gates roles that need it', async (failedPart) => {
    const result = await probeModel(input, target, fakeServer(failedPart).fetcher);
    const check = failedPart === 'toolCall' ? result.checks.toolCall
      : failedPart === 'toolFollowUp' ? result.checks.toolFollowUp
        : failedPart === 'jsonSchema' ? result.checks.jsonSchema
          : failedPart === 'image' ? result.checks.image : result.checks.timing;
    expect(check).toMatchObject({ passed: false });
    expect(check.reason).toContain(`${failedPart} rejected`);
    if (failedPart === 'toolCall' || failedPart === 'toolFollowUp') {
      expect(modelProbeGate(result, ['tools'])).toMatchObject({ allowed: false, reason: expect.stringContaining(`${failedPart} rejected`) });
    } else if (failedPart === 'jsonSchema') {
      expect(modelProbeGate(result, ['structured-output'])).toMatchObject({ allowed: false, reason: expect.stringContaining('jsonSchema rejected') });
    } else if (failedPart === 'image') {
      expect(modelProbeGate(result, ['images'])).toMatchObject({ allowed: false, reason: expect.stringContaining('image rejected') });
    }
  });
});
