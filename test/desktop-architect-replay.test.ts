import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ARCHITECT_BRIEF_SENTINEL, ARCHITECT_REPORT_SENTINEL, ARCHITECT_VERDICT_SENTINEL, architectRunInputSchema,
  type AgentRunRequest, type AgentRunResult, type ArchitectSplit, type ArchitectStatus, type RoleTarget,
} from '@kai/contracts';
import { ArchitectLoop, keepEnds, parseBrief, parseVerdict, reviewPrompt, type ArchitectLoopPorts } from '../apps/desktop/src/main/architect-loop';
import { expectVerdict, readVerdict, submitVerdict, takeVerdict, verdictExpected } from '../apps/desktop/src/main/architect-reply';
import { holdToFinishLine, newLedger, samePoint, startNextPiece } from '../apps/desktop/src/main/architect-ledger';
import type { TreeSnapshot } from '../apps/desktop/src/main/review-evidence';

/**
 * Real Architect replies from real runs, as shapes: every string is stored as its length, so the form that broke KAI is
 * kept and none of the words are. A third of these were once refused, and each refusal sent finished work back.
 */
const recorded = JSON.parse(readFileSync(path.join(__dirname, 'fixtures', 'architect-replies.json'), 'utf8')) as { verdicts: unknown[]; briefs: unknown[] };

function words(value: unknown, seed = 'w'): unknown {
  if (Array.isArray(value)) return value.map((item, index) => words(item, `${seed}${index}`));
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    if (typeof record.s === 'number' && Object.keys(record).length === 1) return `${seed} `.repeat(Math.ceil(record.s / (seed.length + 1))).slice(0, record.s).replace(/ $/, 'x');
    return Object.fromEntries(Object.entries(record).map(([key, item]) => [key, words(item, key)]));
  }
  return value;
}

describe('replaying recorded Architect replies', () => {
  it('reads every recorded verdict, and as the verdict that was given', () => {
    for (const shape of recorded.verdicts) {
      const raw = words(shape) as { verdict: string };
      const read = readVerdict(`Reviewed.\n${ARCHITECT_VERDICT_SENTINEL} ${JSON.stringify(raw)}\n\nFOLLOW_UP: Something :: else {entirely}`);
      expect(read.why, JSON.stringify(shape).slice(0, 300)).toBeUndefined();
      expect(read.value?.verdict).toBe(raw.verdict);
    }
    expect(recorded.verdicts.length).toBeGreaterThan(150);
  });

  it('reads every recorded brief that says what done means', () => {
    const usable = recorded.briefs.filter((shape) => Array.isArray((shape as { doneChecks?: unknown }).doneChecks));
    for (const shape of usable) {
      expect(parseBrief(`${ARCHITECT_BRIEF_SENTINEL} ${JSON.stringify(words(shape))}`), JSON.stringify(shape).slice(0, 300)).not.toBeNull();
    }
    expect(usable.length).toBeGreaterThan(150);
  });
});

const line = (body: string): string => `${ARCHITECT_VERDICT_SENTINEL} ${body}`;

describe('reading a verdict', () => {
  it('takes null as left out', () => {
    expect(parseVerdict(line('{"verdict":"approve","summary":"ok","brief":null,"closing":null,"routine":null}'))).toEqual({ verdict: 'approve', summary: 'ok', corrections: [] });
  });
  it('keeps a replan whose brief is prose, so a brief can be asked for', () => {
    const read = parseVerdict(line('{"verdict":"replan","summary":"wrong way","brief":"start with the parser"}'));
    expect(read?.verdict).toBe('replan');
    expect(read?.brief).toBeUndefined();
  });
  it('mends a line break in a string, a trailing comma, an inflected word and a missing marker', () => {
    expect(parseVerdict(line('{"verdict":"approved","summary":"two\nlines",}'))?.verdict).toBe('approve');
    expect(parseVerdict('My verdict:\n```json\n{"verdict":"revise","summary":"no","corrections":"rename it"}\n```')?.corrections).toEqual(['rename it']);
  });
  it('still refuses prose, an unknown verdict and the template itself', () => {
    expect(parseVerdict('Looks fine, ship it.')).toBeNull();
    expect(parseVerdict(line('{"verdict":"maybe","summary":"x"}'))).toBeNull();
    expect(parseVerdict(line('{"verdict": "approve" | "revise", "summary": "one"}'))).toBeNull();
  });
  it('takes a verdict through the tool, and says what is wrong with a bad one', () => {
    expect(submitVerdict('c', { verdict: 'approve', summary: 's' }).ok).toBe(false);
    expectVerdict('c');
    expect(submitVerdict('c', { verdict: 'perhaps', summary: 's' })).toMatchObject({ ok: false, error: expect.stringContaining('verdict') });
    expect(submitVerdict('c', { verdict: 'approve', summary: 's', closing: null })).toEqual({ ok: true });
    expect(takeVerdict('c')?.verdict).toBe('approve');
    expect(verdictExpected('c')).toBe(false);
  });
});

describe('the finish line', () => {
  const tree = (files: Record<string, string>): TreeSnapshot => ({ top: '/p', head: 'a', files, at: 0 });
  const options = { doneChecks: ['the parser reads quoted values', 'the tests pass'], stepMode: false, snapshot: tree({ 'src/parser.ts': '1' }), changedNow: [] as string[] };
  const revise = (corrections: string[], checklist: Array<{ item: string; met: boolean; evidence: string }> = []) => ({ verdict: 'revise' as const, summary: 'Not yet.', corrections, checklist });

  it('passes work whose asked-for fixes are done, and notes a new point for later', () => {
    const ledger = newLedger();
    expect(holdToFinishLine(ledger, revise(['Handle escaped quotes in parseValue']), options).verdict.verdict).toBe('revise');
    const second = holdToFinishLine(ledger, revise(['Rewrite the documentation introduction']), options);
    expect(second.verdict.verdict).toBe('approve');
    expect(ledger.followUps).toEqual(['Rewrite the documentation introduction']);
  });
  it('holds the work for the same point, and for something the last round broke', () => {
    const ledger = newLedger();
    holdToFinishLine(ledger, revise(['Handle escaped quotes in parseValue']), options);
    expect(holdToFinishLine(ledger, revise(['parseValue still does not handle escaped quotes']), options).verdict.verdict).toBe('revise');
    expect(holdToFinishLine(ledger, revise(['src/parser.ts:10 now throws on empty input']), { ...options, changedNow: ['src/parser.ts'] }).verdict.verdict).toBe('revise');
  });
  it('holds the work while a "Done when" item is open', () => {
    const ledger = newLedger();
    holdToFinishLine(ledger, revise(['First thing entirely']), options);
    expect(holdToFinishLine(ledger, revise(['Another matter altogether'], [{ item: 'the tests pass', met: false, evidence: 'exit 1' }]), options).verdict.verdict).toBe('revise');
  });
  it('keeps a passed item passed until its file changes', () => {
    const ledger = newLedger();
    const met = [{ item: 'the parser reads quoted values', met: true, evidence: 'src/parser.ts:12' }];
    expect(holdToFinishLine(ledger, revise(['Make the tests pass'], met), options).progress).toBe(true);
    const flipped = [{ item: 'the parser reads quoted values', met: false, evidence: 'src/parser.ts:12' }];
    expect(holdToFinishLine(ledger, revise(['Something unrelated entirely'], flipped), options).verdict.verdict).toBe('approve');
    startNextPiece(ledger);
    holdToFinishLine(ledger, revise(['Something unrelated entirely']), options);
    expect(holdToFinishLine(ledger, revise(['Brand new matter'], flipped), { ...options, snapshot: tree({ 'src/parser.ts': '2' }) }).verdict.verdict).toBe('revise');
  });
  it('does not lock the whole brief from one step of it', () => {
    const ledger = newLedger();
    holdToFinishLine(ledger, { verdict: 'approve', summary: 's', corrections: [], checklist: [{ item: 'the tests pass', met: true, evidence: 'deferred to later steps' }] }, { ...options, stepMode: true });
    expect(ledger.passed.size).toBe(0);
  });
  it('knows a point made again in other words', () => {
    expect(samePoint('Add the SEEN: line to the report', 'The report still lacks its SEEN: line')).toBe(true);
    expect(samePoint('Add the SEEN: line to the report', 'Rename parseValue in the config loader')).toBe(false);
  });
});

describe('what the reviewer is shown', () => {
  const brief = { goal: 'g', files: [], avoid: [], doneChecks: ['d'] };
  it('keeps the step rule and both ends of a long report, however long the notes are', () => {
    const report = `OPENING ${'x'.repeat(30_000)} ${ARCHITECT_REPORT_SENTINEL} {"filesChanged":[]}`;
    const prompt = reviewPrompt(brief, 't', '', report, 'A', null, false, null, { scope: 'STEP RULE', stepNotes: 'n'.repeat(20_000), open: ['fix it'], settled: ['done thing'] });
    expect(prompt).toContain('STEP RULE');
    expect(prompt.indexOf('STEP RULE')).toBeLessThan(prompt.indexOf('Original request'));
    expect(prompt).toContain('OPENING');
    expect(prompt).toContain(ARCHITECT_REPORT_SENTINEL);
    expect(prompt).toContain('done thing');
    expect(prompt).toContain('1. fix it');
  });
  it('cuts the middle and says so', () => {
    const cut = keepEnds(`a${'b'.repeat(500)}c`, 100);
    expect(cut.startsWith('a')).toBe(true);
    expect(cut.endsWith('c')).toBe(true);
    expect(cut).toContain('left out by KAI');
  });
});

// The loop, with a local builder and a cloud Architect.
const CLAUDE: RoleTarget = { execution: 'cli', agent: 'claude', model: 'opus' };
const CODEX: RoleTarget = { execution: 'cli', agent: 'codex' };
const LOCAL: RoleTarget = { execution: 'api', api: { provider: 'ollama', model: 'qwen2.5-coder' } };
const verdict = (kind: string, extra: Record<string, unknown> = {}): string => line(JSON.stringify({ verdict: kind, summary: `${kind} it`, corrections: kind === 'revise' ? ['Fix the off-by-one in parse()'] : [], ...extra }));

const loops: ArchitectLoop[] = [];
afterEach(() => { for (const loop of loops.splice(0)) loop.stop('c1'); });

function run(options: { verdicts: string[]; steps?: string[]; split?: Partial<ArchitectSplit>; limited?: string[]; built?: string[] }) {
  const builds: AgentRunRequest[] = [];
  const reviews: AgentRunRequest[] = [];
  let asked = 0;
  const ports: ArchitectLoopPorts = {
    runAgent: async (request): Promise<AgentRunResult> => {
      const reply = (output: string): AgentRunResult => ({ conversation: {} as never, status: 'completed', output, costUsd: 0 });
      if (request.execution === 'cli' && options.limited?.includes(request.agent)) return { ...reply(''), status: 'failed', error: 'You have hit your usage limit. It resets at 3pm.' };
      if (!request.freshSession) { builds.push(request); return reply(options.built?.[Math.min(builds.length, options.built.length) - 1] ?? 'Built it.'); }
      if (/reviewing the Implementer|could not read the verdict/.test(request.prompt)) {
        reviews.push(request);
        asked += 1;
        return reply(options.verdicts[Math.min(asked, options.verdicts.length) - 1]!);
      }
      return reply(`${ARCHITECT_BRIEF_SENTINEL} ${JSON.stringify({ goal: 'Add the parser', files: ['src/parser.ts'], doneChecks: ['it parses'], ...(options.steps ? { steps: options.steps } : {}) })}`);
    },
    ready: async () => ({ ready: true }),
    reviewMaterial: async () => `--- src/parser.ts\n+ build ${builds.length}`,
    cancelAgent: () => true,
    announce: () => {},
    now: () => Date.now(),
    agentNames: () => ({ claude: 'Claude', codex: 'Codex' }),
  };
  const loop = new ArchitectLoop(ports);
  loops.push(loop);
  const settle = async (): Promise<ArchitectStatus> => {
    await vi.waitFor(() => { if (loop.isRunning('c1') && loop.status('c1')?.phase !== 'waiting-for-you') throw new Error('running'); }, { timeout: 4_000 });
    return loop.status('c1')!;
  };
  const start = async (): Promise<ArchitectStatus> => {
    await loop.start(architectRunInputSchema.parse({
      conversationId: 'c1', projectId: 'p1', prompt: 'Add a parser for the config file.', route: 'direct', autonomy: 'full', agent: 'claude',
      split: { enabled: true, architect: CLAUDE, implementer: LOCAL, fallback: null, ...options.split },
    }), 1);
    return settle();
  };
  return { loop, start, settle, builds, reviews };
}

describe('the loop', () => {
  it('finishes on an approval that writes null in the fields it does not use', async () => {
    const h = run({ verdicts: [verdict('approve', { brief: null, closing: null })] });
    const final = await h.start();
    expect(final.phase).toBe('finished');
    expect(h.builds).toHaveLength(1);
    expect(h.reviews).toHaveLength(1);
  });

  it('asks another model for a review it cannot read, and never the builder', async () => {
    const h = run({ verdicts: ['no verdict', 'still none', verdict('approve')], split: { fallback: CODEX } });
    expect((await h.start()).phase).toBe('finished');
    expect(h.reviews.map((request) => request.agent)).toEqual(['claude', 'claude', 'codex']);
    expect(h.builds).toHaveLength(1);
  });

  it('reviews the same work again when the person says to carry on', async () => {
    const h = run({ verdicts: ['none', 'none', verdict('approve')] });
    const parked = await h.start();
    expect(parked.ask?.kind).toBe('unreadable');
    h.loop.answer('c1', true);
    await vi.waitFor(() => expect(h.loop.isRunning('c1')).toBe(false));
    expect(h.loop.status('c1')?.phase).toBe('finished');
    expect(h.builds).toHaveLength(1);
  });

  it('does not grow the plan with later issues; it names them at the end', async () => {
    const h = run({ steps: ['one in a.ts', 'two in b.ts'], verdicts: [verdict('approve', { laterIssues: ['The footer colour is off'] })] });
    const final = await h.start();
    expect(final.phase).toBe('finished');
    expect(h.builds).toHaveLength(2);
    expect(final.closing?.text).toContain('The footer colour is off');
  });

  it('starts counting again after an approval', async () => {
    const revise = verdict('revise');
    const h = run({ steps: ['one in a.ts', 'two in b.ts', 'three in c.ts'], verdicts: [revise, revise, verdict('approve'), revise, revise, verdict('approve'), revise, revise, verdict('approve')] });
    const final = await h.start();
    expect(final.phase).toBe('finished');
    expect(final.round).toBe(9);
    expect(final.log.some((entry) => /Stepped in/.test(entry.text))).toBe(false);
  });

  it('gives a stronger model one turn before it asks the person', async () => {
    const h = run({ verdicts: [verdict('revise')] });
    const final = await h.start();
    expect(final.phase).toBe('waiting-for-you');
    const byArchitect = h.builds.filter((request) => request.execution === 'cli');
    expect(byArchitect).toHaveLength(1);
    expect(byArchitect[0]!.autonomy).not.toBe('plan');
    expect(h.builds.at(-1)).toBe(byArchitect[0]);
    expect(final.log.some((entry) => /reviewing its own work/.test(entry.text))).toBe(true);
  });

  it('says so when the Implementer has to review its own work', async () => {
    const h = run({ verdicts: [verdict('approve')], split: { architect: CODEX, fallback: CODEX }, limited: ['codex'] });
    const final = await h.start();
    expect(final.phase).toBe('finished');
    expect(final.log.some((entry) => /reviews its own work: choose a Fallback/.test(entry.text))).toBe(true);
    expect(final.log.some((entry) => /APPROVE \(.*reviewing its own work\)/.test(entry.text))).toBe(true);
  });
});
