import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readPlan, seedPlanFromSteps, tickNextPlanItem, writePlan } from '../apps/desktop/src/main/plan-store';

vi.setConfig({ testTimeout: 30_000 });

describe('the Architect seeds the plan from its steps', () => {
  let root = '';
  const now = '2026-12-08T00:00:00.000Z';
  beforeEach(async () => { root = await fs.mkdtemp(path.join(os.tmpdir(), 'kai-plan-seed-')); });
  afterEach(async () => { await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });

  it('writes the steps as the plan, the first one active, without the numbering', async () => {
    await seedPlanFromSteps(root, 'conv_a', ['1. Edit a.ts', '2) Edit b.ts', 'Run the tests'], now);
    const plan = await readPlan(root, 'conv_a');
    expect(plan?.items).toEqual([
      { text: 'Edit a.ts', state: 'active' },
      { text: 'Edit b.ts', state: 'pending' },
      { text: 'Run the tests', state: 'pending' },
    ]);
  });

  it('ticks steps in order and moves the active marker on', async () => {
    await seedPlanFromSteps(root, 'conv_a', ['one', 'two', 'three'], now);
    await tickNextPlanItem(root, 'conv_a', now);
    expect((await readPlan(root, 'conv_a'))?.items.map((item) => item.state)).toEqual(['done', 'active', 'pending']);
    await tickNextPlanItem(root, 'conv_a', now);
    await tickNextPlanItem(root, 'conv_a', now);
    expect((await readPlan(root, 'conv_a'))?.items.every((item) => item.state === 'done')).toBe(true);
    // Ticking a finished plan changes nothing.
    await tickNextPlanItem(root, 'conv_a', now);
    expect((await readPlan(root, 'conv_a'))?.items).toHaveLength(3);
  });

  it('keeps finished work when the Architect re-briefs with only what is left', async () => {
    await writePlan(root, 'conv_a', [{ text: 'done one', state: 'done' }, { text: 'stuck two', state: 'active' }], now);
    await seedPlanFromSteps(root, 'conv_a', ['smaller two a', 'smaller two b'], now);
    expect((await readPlan(root, 'conv_a'))?.items).toEqual([
      { text: 'done one', state: 'done' },
      { text: 'smaller two a', state: 'active' },
      { text: 'smaller two b', state: 'pending' },
    ]);
  });

  it('does nothing without steps or without a plan', async () => {
    expect(await seedPlanFromSteps(root, 'conv_a', [], now)).toBeNull();
    expect(await tickNextPlanItem(root, 'conv_none', now)).toBeNull();
  });
});
