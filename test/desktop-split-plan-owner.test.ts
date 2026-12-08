import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentRunRequest } from '@kai/contracts';
import { splitLoopOwnsPlan } from '../apps/desktop/src/main/direct-provider-runtime';
import { stepFilePath } from '../apps/desktop/src/main/step-file';

vi.setConfig({ testTimeout: 30_000 });

const run = (splitRole?: 'architect' | 'implementer'): AgentRunRequest =>
  ({ conversationId: 'conv_split', prompt: 'x', agent: 'codex', ...(splitRole ? { splitRole } : {}) }) as unknown as AgentRunRequest;

describe('who carries an open plan on in a split run', () => {
  let root = '';
  beforeEach(async () => { root = await fs.mkdtemp(path.join(os.tmpdir(), 'kai-split-plan-')); });
  afterEach(async () => { await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });

  it('never nudges the Architect with the open plan: it rewrote its brief each time', async () => {
    expect(await splitLoopOwnsPlan(root, run('architect'))).toBe(true);
  });

  it('leaves a stepping Implementer to one step a turn', async () => {
    expect(await splitLoopOwnsPlan(root, run('implementer'))).toBe(false);
    const file = path.join(root, stepFilePath('conv_split'));
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, '# Steps\n', 'utf8');
    expect(await splitLoopOwnsPlan(root, run('implementer'))).toBe(true);
  });

  it('keeps nudging an ordinary run', async () => {
    expect(await splitLoopOwnsPlan(root, run())).toBe(false);
  });
});
