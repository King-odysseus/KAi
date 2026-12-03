import { describe, expect, it } from 'vitest';
import { buildCrewMorningSummary, createDefaultCrewConfig, crewRunSchema } from '@kai/contracts';

const T0 = '2026-11-01T10:00:00.000Z';
const T1 = '2026-11-01T10:05:00.000Z';
const T2 = '2026-11-01T10:10:00.000Z';
const T3 = '2026-11-01T10:15:00.000Z';

function run() {
  return crewRunSchema.parse({
    schemaVersion: 1,
    id: 'run_1',
    projectId: 'project_1',
    goal: 'Build a small feature',
    status: 'needsYou',
    config: createDefaultCrewConfig(),
    startedAt: T0,
    updatedAt: T3,
    tasks: [
      { id: 'accepted', title: 'Add the feature', role: 'builder', assignedTo: 'builder', status: 'accepted', round: 1, tier: 'local', updatedAt: T3, reviews: [
        { round: 1, verdict: 'accept', feedback: '', reviewer: 'check', at: T2 },
        { round: 1, verdict: 'accept', feedback: '', reviewer: 'lead', at: T3 },
      ] },
      { id: 'untested', title: 'Add the follow-up check', role: 'builder', assignedTo: 'builder', status: 'accepted', round: 1, tier: 'cloud', updatedAt: T3, reviews: [
        { round: 1, verdict: 'accept', feedback: '', reviewer: 'lead', at: T3 },
      ] },
      { id: 'waiting', title: 'Add the follow-up', role: 'builder', status: 'needsYou', round: 1, updatedAt: T3 },
    ],
    feed: [
      { id: 'old', at: '2026-11-01T10:00:01.000Z', who: 'lead', kind: 'accepted', text: 'Accepted old card.', taskId: 'accepted' },
      { id: 'interaction', at: T1, who: 'you', kind: 'info', text: 'Resumed the crew.' },
      { id: 'accepted-now', at: T3, who: 'lead', kind: 'accepted', text: 'Accepted the feature.', taskId: 'accepted' },
      { id: 'untested-now', at: T3, who: 'lead', kind: 'accepted', text: 'Accepted the follow-up check.', taskId: 'untested' },
      { id: 'send-back', at: T2, who: 'lead', kind: 'sentBack', text: 'Sent "Add the follow-up" back: Add the missing check.', taskId: 'waiting' },
      { id: 'crash', at: T2, who: 'builder', kind: 'info', text: 'The model crashed while it built "Add the follow-up". Retrying.' , taskId: 'waiting' },
      { id: 'refusal', at: T2, who: 'crew', kind: 'info', text: 'KAI automatically refused tool approval for a command: Refused by policy.' },
    ],
    chat: [],
    ask: { reason: 'securityBlock', message: 'Choose whether to allow the requested change.' },
    approvals: [{ id: 'approval_1', what: 'New dependency', status: 'pending' }],
    spentUsd: 1.25,
  });
}

describe('Crew morning summary', () => {
  it('summarizes only saved events after the last person interaction', () => {
    const summary = buildCrewMorningSummary(run());

    expect(summary.period).toBe('last interaction');
    expect(summary.since).toBe(T1);
    expect(summary.accepted).toEqual([
      { task: 'Add the feature', tested: true, finishedBy: 'Builder · own hardware' },
      { task: 'Add the follow-up check', tested: false, finishedBy: 'Builder · stronger model' },
    ]);
    expect(summary.sentBack).toEqual(['Sent "Add the follow-up" back: Add the missing check.']);
    expect(summary.modelCrashes).toHaveLength(1);
    expect(summary.repeatingReplyCutoffs).toBe('not recorded');
    expect(summary.refusals).toHaveLength(1);
    expect(summary.waitingOnYou).toEqual(['Choose whether to allow the requested change.', 'Approval needed: New dependency', 'Task needs you: Add the follow-up']);
    expect(summary.estimatedCostAddedUsd).toBeNull();
  });

  it('uses run start when no person interaction is saved and labels unavailable data plainly', () => {
    const saved = run();
    const summary = buildCrewMorningSummary({ ...saved, feed: saved.feed.filter((entry) => entry.who !== 'you'), chat: [] });

    expect(summary.period).toBe('run start');
    expect(summary.since).toBe(T0);
    expect(summary.accepted.length).toBe(2);
    expect(summary.estimatedCostAddedUsd).toBe(1.25);
    expect(summary.repeatingReplyCutoffs).toBe('not recorded');
  });
});
