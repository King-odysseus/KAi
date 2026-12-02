import { describe, expect, it } from 'vitest';
import { readReplyObjects, lastReplyObject } from '../apps/desktop/src/main/reply-json';
import { parseCoverage, parsePlanFull, parseStuckDecision } from '../apps/desktop/src/main/crew-prompts';
import { parseReview } from '../apps/desktop/src/main/crew-engine';

describe('reply JSON reader', () => {
  it('reads balanced top-level objects in order, including braces inside strings', () => {
    expect(readReplyObjects('draft {"text":"{x}"} then {"ok":true}')).toEqual([{ text: '{x}' }, { ok: true }]);
  });

  it('repairs common model JSON mistakes and strips fences', () => {
    expect(readReplyObjects("before ```json\n{'complete': true,}\n``` after")).toEqual([{ complete: true }]);
  });

  it('skips invalid candidates and returns the last matching object', () => {
    expect(readReplyObjects('noise {not json} {"complete":false,}')).toEqual([{ complete: false }]);
    expect(lastReplyObject(' {"x":1} {"x":2}', (value): value is { x: number } => !!value && typeof value === 'object' && 'x' in value)).toEqual({ x: 2 });
  });
});

describe('Crew parsers use the final readable answer', () => {
  it('reads coverage and ignores an earlier draft', () => {
    expect(parseCoverage('{"complete":true} then {complete: false, remaining: [\'Phase 1\',],}')).toEqual({ remaining: ['Phase 1'] });
    expect(parseCoverage('garbage')).toBeNull();
  });

  it('reads a plan and its approvals from repaired JSON', () => {
    expect(parsePlanFull("draft {\"tasks\":[{\"id\":\"old\",\"title\":\"Old\",\"role\":\"builder\"}]} final {'tasks':[{'id':'new','title':'New','role':'builder'}], 'approvals':[{'what':'pkg','why':'needed'}],}")).toMatchObject({ tasks: [{ id: 'new', title: 'New' }], approvals: [{ what: 'pkg', why: 'needed' }] });
    expect(parsePlanFull('garbage')).toBeNull();
  });

  it('keeps retry guidance required and reads nested repaired review replies', () => {
    expect(parseStuckDecision('{"decision":"skip","reason":"draft"} {decision: retry, guidance: \'Do this\',}')).toEqual({ decision: 'retry', text: 'Do this' });
    expect(parseStuckDecision('garbage')).toBeNull();
    expect(parseReview("{'verdict':'accept','feedback':'code { braces }',}" )).toEqual({ verdict: 'accept', feedback: 'code { braces }', notes: [] });
    expect(parseReview('{"verdict":"sendBack"}')).toBeNull();
  });
});
