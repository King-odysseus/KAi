import { describe, expect, it } from 'vitest';
import { createDefaultCrewConfig, crewConfigSchema, crewRunSchema } from '@kai/contracts';
import { MAX_MODEL_CRASH_RETRIES, failBuild, isModelCrash } from '../apps/desktop/src/main/crew-engine';

const at = '2026-12-03T10:00:00.000Z';
const crash = 'The model has crashed without additional information. (Exit code: null)';

const run = () => crewRunSchema.parse({
  schemaVersion: 1, id: 'crew-test', projectId: 'p', goal: 'Build it', status: 'running',
  config: crewConfigSchema.parse(createDefaultCrewConfig('claude', 'codex')), feed: [], startedAt: at, updatedAt: at,
  tasks: [{ id: 'card', title: 'A card', role: 'builder', description: 'x', acceptance: ['y'], dependsOn: [], status: 'building', round: 1, reviews: [], designRef: null, createdBy: 'lead', proposed: false, assignedTo: 'builder', files: [], phase: null, checkpoint: null, costUsd: 0, tier: null, escalated: false, note: '', updatedAt: at }],
});

describe('a model crash during a crew build', () => {
  it('gives the attempt back a limited number of times', () => {
    expect(isModelCrash(crash)).toBe(true);
    let state = run();
    for (let index = 1; index <= MAX_MODEL_CRASH_RETRIES; index += 1) {
      state = failBuild(state, 'card', crash, at);
      expect(state.tasks[0]).toMatchObject({ status: 'backlog', round: 0 });
      state = { ...state, tasks: state.tasks.map((task) => ({ ...task, status: 'building' as const, round: task.round + 1 })) };
    }
    expect(failBuild(state, 'card', crash, at).tasks[0]!.round).toBe(1);
  });

  it('leaves an ordinary failure counting as before', () => {
    expect(isModelCrash('Local builder is stuck.')).toBe(false);
    expect(failBuild(run(), 'card', 'Local builder is stuck.', at).tasks[0]!.round).toBe(1);
  });
});
