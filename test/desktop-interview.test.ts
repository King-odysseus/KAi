import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDefaultSettings, clipOption, clipToLength, interviewAnswerInputSchema, interviewGivenAnswers, interviewOpenQuestions, interviewRecap, interviewStateSchema, INTERVIEW_TOPICS, projectTitleFrom, stackRecommendationFromHistory, STUDIO_MAX_ASSUMPTION_CHARS, STUDIO_MAX_OPTIONS, STUDIO_MAX_OPTION_CHARS, STUDIO_MAX_QUESTION_CHARS, STUDIO_MAX_QUESTIONS, STUDIO_MAX_ROUNDS, studioBriefChangeDiff, studioCrewGoal, type InterviewState } from '../packages/contracts/src';
import { briefMarkdown, buildInterviewPrompt, DesktopInterview, YOUR_CALL, parseInterviewIdeaRead, parseInterviewLongAnswer, parseInterviewReply, type InterviewPorts } from '../apps/desktop/src/main/interview';
import { SpecStore, specHistoryPath } from '../apps/desktop/src/main/spec-store';

const NOW = '2026-09-28T12:00:00.000Z';
/** Asked by KAI itself before any of the model's questions. */
const PRIORITY = 'What matters most for the first version of this project?';
/** Stands for the model's reply to the opening turn, whose questions give way to the priority one. */
const OPENING = JSON.stringify({ goal: 'Build it.', assumptions: [], questions: [] });
let root = '';

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'kai-interview-'));
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

function state(overrides: Partial<InterviewState> = {}): InterviewState {
  return interviewStateSchema.parse({
    projectId: 'p1',
    linkedProjectId: null,
    idea: 'A booking site for a barber shop.',
    goal: '',
    assumptions: [],
    rounds: [],
    status: 'asking',
    briefPath: null,
    archivedAt: null,
    updatedAt: NOW,
    ...overrides,
  });
}

/** Starts an interview and skips the opening priority question, so the model's questions are what follows. */
async function begin(interview: DesktopInterview, input: Parameters<DesktopInterview['start']>[0]): Promise<InterviewState> {
  await interview.start(input);
  return interview.answer({ projectId: input.projectId, answers: [] });
}

describe('finished interview recap', () => {
  it('keeps answers, skipped questions and assumptions available to the finished view', () => {
    const finished = state({
      status: 'done',
      assumptions: ['Payments are handled offline.', 'Staff manage appointments.'],
      rounds: [
        { questions: ['Who books?', 'How do they pay?', 'Who manages the calendar?'], options: [], answers: [
          { question: 'Who books?', answer: 'Customers book online.' },
          { question: 'How do they pay?', answer: '' },
        ] },
        { questions: ['Which region?'], options: [], answers: [{ question: 'Which region?', answer: 'Accra.' }] },
      ],
    });

    expect(interviewRecap(finished)).toEqual({
      asked: 4,
      decided: [
        { question: 'Who books?', answer: 'Customers book online.' },
        { question: 'Which region?', answer: 'Accra.' },
      ],
      leftToAgents: ['How do they pay?', 'Who manages the calendar?'],
    });
    expect(finished.assumptions).toHaveLength(2);
  });
});

describe('assumption controls', () => {
  it('loads saved string assumptions with a safe medium risk and assumed status', () => {
    const restored = interviewStateSchema.parse({
      projectId: 'legacy', idea: 'A booking site.', updatedAt: NOW, assumptions: ['Payments are offline.'],
    });
    expect(restored.assumptions).toEqual([{ text: 'Payments are offline.', risk: 'medium', status: 'assumed' }]);
  });

  it('confirms or changes an assumption without dropping rounds and rewrites a finished brief', async () => {
    const assumption = { text: 'Payments are offline.', risk: 'high' as const, status: 'assumed' as const };
    const seed = state({ status: 'done', assumptions: [assumption], rounds: [{ questions: ['Who books?'], options: [], answers: [{ question: 'Who books?', answer: 'Customers.' }] }] });
    const memory = memoryStore(seed);
    const interview = new DesktopInterview(ports({ store: memory }));
    const kept = await interview.assumption({ projectId: 'p1', text: assumption.text, action: 'confirm' });
    expect(kept.assumptions[0]?.status).toBe('confirmed');
    expect(kept.rounds).toEqual(seed.rounds);
    const changed = await interview.assumption({ projectId: 'p1', text: assumption.text, action: 'change', replacement: 'Kuza processes card payments.' });
    expect(changed.assumptions[0]).toMatchObject({ text: 'Kuza processes card payments.', status: 'changed' });
    expect(changed.rounds).toEqual(seed.rounds);
    expect(changed.assumptionDecisions).toEqual([{ question: assumption.text, answer: 'Kuza processes card payments.' }]);
    expect(await new SpecStore().read(root, 'brief.md')).toContain('Kuza processes card payments.');
  });

  it('turns an assumption into the next question and refuses when the question budget is spent', async () => {
    const assumption = { text: 'Payments are offline.', risk: 'medium' as const, status: 'assumed' as const };
    const seed = state({ assumptions: [assumption] });
    const interview = new DesktopInterview(ports({ store: memoryStore(seed) }));
    const queued = await interview.assumption({ projectId: 'p1', text: assumption.text, action: 'ask' });
    expect(queued.status).toBe('asking');
    expect(queued.rounds.at(-1)?.questions[0]).toContain(assumption.text);
    const spent = state({ assumptions: [assumption], rounds: Array.from({ length: STUDIO_MAX_QUESTIONS }, (_value, index) => ({ questions: [`Question ${index}`], options: [], answers: [] })) });
    const noBudget = new DesktopInterview(ports({ store: memoryStore(spent) }));
    await expect(noBudget.assumption({ projectId: 'p1', text: assumption.text, action: 'ask' })).rejects.toThrow(/budget is spent/);
  });
});

describe('topic coverage', () => {
  it('asks about an open required topic before entering review', async () => {
    const topics = Object.fromEntries(Object.keys(INTERVIEW_TOPICS).map((key) => [key, { status: 'assumed', source: 'idea' }])) as InterviewState['topics'];
    topics.design = { status: 'open', source: 'not stated' };
    const interview = new DesktopInterview(ports({}, [JSON.stringify({ goal: 'Build a booking web app.', assumptions: [], topics, questions: [] })]));
    const started = await begin(interview, { projectId: 'p1', idea: 'A booking web app.' });
    expect(started.status).toBe('asking');
    expect(started.rounds[1]?.questions[0]).toContain('visual style');
  });

  it('allows assumed topics and includes their sources in the brief coverage table', async () => {
    const topics = Object.fromEntries(Object.keys(INTERVIEW_TOPICS).map((key) => [key, { status: 'assumed', source: 'assumed: simplest fit' }])) as InterviewState['topics'];
    const interview = new DesktopInterview(ports({}, [JSON.stringify({ goal: 'Build a booking web app.', assumptions: [], topics, questions: [] })]));
    const reviewed = await begin(interview, { projectId: 'p1', idea: 'A booking web app.' });
    expect(reviewed.status).toBe('reviewing');
    const brief = briefMarkdown(reviewed, NOW);
    expect(brief).toContain('## Coverage');
    expect(brief).toContain('| Design | not weighed | assumed | assumed: simplest fit |');
  });

  it('queues assumed topics only up to the remaining question budget', async () => {
    const topics = Object.fromEntries(Object.keys(INTERVIEW_TOPICS).map((key) => [key, { status: 'assumed', source: 'assumed: simplest fit' }])) as InterviewState['topics'];
    const rounds = Array.from({ length: STUDIO_MAX_QUESTIONS - 1 }, (_value, index) => ({ questions: [`Question ${index}`], options: [], answers: [] }));
    const interview = new DesktopInterview(ports({ store: memoryStore(state({ status: 'reviewing', topics, rounds })) }));
    const queued = await interview.askAssumedTopics({ projectId: 'p1' });
    expect(queued.status).toBe('asking');
    expect(queued.rounds.flatMap((round) => round.questions)).toHaveLength(STUDIO_MAX_QUESTIONS);
    expect(queued.rounds.at(-1)?.questions).toHaveLength(1);
  });

  it('queues a selected open topic on the current question round', async () => {
    const interview = new DesktopInterview(ports({ store: memoryStore(state({ rounds: [{ questions: ['Who books?'], options: [], answers: [] }] })) }));
    const queued = await interview.askTopic({ projectId: 'p1', topic: 'design' });
    expect(queued.rounds).toHaveLength(1);
    expect(queued.rounds[0]?.questions).toEqual(['Who books?', 'What should the visual style look like?']);
    expect(queued.rounds[0]?.options).toHaveLength(2);
  });
});

describe('which topics matter for this project', () => {
  const idea = (importance: unknown[], gaps: string[] = ['payments']) => JSON.stringify({ summary: 'An internal tool.', stated: [], gaps, importance });
  const reply = (topics: Record<string, unknown>, extra: Record<string, unknown> = {}) => JSON.stringify({ goal: 'Build an internal tool.', assumptions: [], topics, questions: [], ...extra });
  const assumed = (patch: Record<string, unknown> = {}) => ({
    ...Object.fromEntries(Object.keys(INTERVIEW_TOPICS).map((key) => [key, { status: 'assumed', source: 'assumed: simplest fit' }])),
    ...patch,
  });

  it('reads how each topic was weighed from the idea, keeping only real topics, levels and reasons', () => {
    const read = parseInterviewIdeaRead(idea([
      { topic: 'payments', importance: 'skip', reason: 'An internal tool with no billing.' },
      { topic: 'nonsense', importance: 'must', reason: 'Not a topic.' },
      { topic: 'users', importance: 'sometimes', reason: 'Not a level.' },
    ]));
    expect(read.importance).toEqual({ payments: { level: 'skip', reason: 'An internal tool with no billing.' } });
  });

  it('neither asks about a gap marked not needed nor forces an open topic marked not needed', async () => {
    const interview = new DesktopInterview(ports({}, [reply(assumed({ payments: { status: 'open', source: 'not discussed' } }))], idea([{ topic: 'payments', importance: 'skip', reason: 'No billing.' }])));
    const started = await begin(interview, { projectId: 'p1', idea: 'An internal tool.' });
    expect(started.status).toBe('reviewing');
    expect(started.rounds.slice(1)).toEqual([]);
    expect(started.importance.payments).toMatchObject({ level: 'skip', reason: 'No billing.' });
  });

  it('forces an open topic the model marked as needing a decision, including a newer topic', async () => {
    const interview = new DesktopInterview(ports({}, [reply(assumed({ security: { status: 'open', source: 'not discussed' } }))], idea([{ topic: 'security', importance: 'must', reason: 'It holds customer records.' }], [])));
    const started = await begin(interview, { projectId: 'p1', idea: 'A records app.' });
    expect(started.status).toBe('asking');
    expect(started.rounds[1]?.questions[0]).toContain('How private');
  });

  it('does not force the newer topics for an interview that was never weighed', async () => {
    const interview = new DesktopInterview(ports({}, [reply(assumed({ security: { status: 'open', source: 'not discussed' } }))], idea([], [])));
    const started = await begin(interview, { projectId: 'p1', idea: 'A records app.' });
    expect(started.status).toBe('reviewing');
  });

  it('learns as it goes, and keeps the person\'s own call over a later change of mind', async () => {
    const first = reply(assumed(), { importance: [{ topic: 'security', importance: 'worth', reason: 'Some records.' }], questions: [{ question: 'Who uses it?', options: [] }] });
    const second = reply(assumed(), { importance: [{ topic: 'security', importance: 'must', reason: 'Customer records.' }, { topic: 'quality', importance: 'must', reason: 'It runs payroll.' }] });
    const store = memoryStore();
    const interview = new DesktopInterview(ports({ store }, [first, second], idea([], [])));
    const started = await interview.start({ projectId: 'p1', idea: 'A records app.' });
    expect(started.importance.security).toMatchObject({ level: 'worth' });

    await interview.setImportance({ projectId: 'p1', topic: 'security', level: 'skip' });
    const next = await interview.answer({ projectId: 'p1', answers: [{ question: 'Who uses it?', answer: 'Staff.' }] });
    expect(next.importance.security).toEqual({ level: 'skip', reason: YOUR_CALL });
    expect(next.importance.quality).toMatchObject({ level: 'must', reason: 'It runs payroll.' });
  });

  it('writes how each topic was weighed into the brief, and rewrites it when the person changes one', async () => {
    const done = state({ status: 'done', briefPath: 'brief.md', importance: { security: { level: 'must', reason: 'Customer records.' } } });
    const interview = new DesktopInterview(ports({ store: memoryStore(done) }));
    const changed = await interview.setImportance({ projectId: 'p1', topic: 'security', level: 'skip' });
    expect(changed.importance.security).toEqual({ level: 'skip', reason: YOUR_CALL });
    expect(changed.briefPath).not.toBeNull();
    expect(briefMarkdown(changed, NOW)).toContain(`| Security and privacy | Not needed: ${YOUR_CALL} |`);
    expect(briefMarkdown(done, NOW)).toContain('| Security and privacy | Needs deciding: Customer records. |');
  });
});

describe('idea read before the interview', () => {
  it('records the gaps in a detailed idea and asks the model’s question after the priority one', async () => {
    const read = JSON.stringify({ summary: 'A barber booking service with online accounts, bookings and a defined visual style.', stated: ['users', 'data', 'stack', 'hosting', 'design', 'acceptance'], gaps: ['payments', 'integrations', 'auth'] });
    const interview = new DesktopInterview(ports({}, [JSON.stringify({ goal: 'Build a booking app.', assumptions: [], questions: [{ question: 'What are your payment options?', options: [] }] })], read));
    const started = await begin(interview, { projectId: 'p1', idea: 'A detailed multi-page idea describing customer roles, stored bookings, online payments to be decided, brand colours and many more requirements.' });
    expect(started.ideaStated).toContain('design');
    expect(started.ideaGaps).toEqual(['payments', 'integrations', 'auth']);
    expect(started.rounds[1]?.questions[0]).toBe('What are your payment options?');
  });

  it('keeps the normal first question for a short idea and uses a compact summary later', () => {
    const first = buildInterviewPrompt({ idea: 'A booking site.', ideaSummary: 'A booking site.', ideaGaps: ['users'], ideaStated: [], goal: '', assumptions: [], rounds: [] }, null);
    const later = buildInterviewPrompt({ idea: 'A booking site.', ideaSummary: 'A booking site.', ideaGaps: ['users'], ideaStated: [], goal: '', assumptions: [], rounds: [{ questions: ['Who books?'], options: [], answers: [{ question: 'Who books?', answer: 'Customers' }] }] }, null);
    expect(first.user).toContain('Original idea:');
    expect(later.user).toContain('Read idea summary:');
    expect(later.user).not.toContain('Original idea:');
  });
});

describe('resuming an interrupted interview', () => {
  const REPLY = JSON.stringify({ goal: 'Build a booking app.', assumptions: [], questions: [{ question: 'Who books?', options: [] }] });

  /** A requester whose interview calls fail while `broken.on` is set, so a recovery can be tested. */
  function flaky(): { requester: InterviewPorts['requester']; broken: { on: boolean } } {
    const broken = { on: true };
    const working = requesterOf([REPLY, REPLY]);
    return {
      broken,
      requester: {
        structuredRequest: (...args) => (broken.on ? Promise.reject(new Error('The model timed out.')) : working.structuredRequest(...args)),
      },
    };
  }

  it('keeps the idea when the first questions fail, and resumes from it', async () => {
    const { requester, broken } = flaky();
    const store = memoryStore();
    const interview = new DesktopInterview(ports({ requester, store }));
    const started = await interview.start({ projectId: 'p1', idea: 'A booking site for a barber shop.' });
    expect(started.pending).toBe('start');
    expect(started.pendingError).toContain('timed out');
    expect(store.current?.idea).toBe('A booking site for a barber shop.');

    broken.on = false;
    const resumed = await interview.resume({ projectId: 'p1' });
    expect(resumed.pending).toBeNull();
    expect(resumed.pendingError).toBeNull();
    expect(resumed.rounds[0]?.questions).toEqual([PRIORITY]);
  });

  it('keeps the answers when the next questions fail, and resumes without asking for them again', async () => {
    const { requester, broken } = flaky();
    broken.on = false;
    const store = memoryStore();
    const interview = new DesktopInterview(ports({ requester, store }));
    await begin(interview, { projectId: 'p1', idea: 'A booking site for a barber shop.' });

    broken.on = true;
    const answered = await interview.answer({ projectId: 'p1', answers: [{ question: 'Who books?', answer: 'Customers.' }] });
    expect(answered.pending).toBe('next');
    expect(store.current?.rounds[1]?.answers[0]?.answer).toBe('Customers.');

    broken.on = false;
    const resumed = await interview.resume({ projectId: 'p1' });
    expect(resumed.pending).toBeNull();
    expect(resumed.rounds[1]?.answers[0]?.answer).toBe('Customers.');
  });

  it('seeds the topic map from the idea read', async () => {
    const read = JSON.stringify({ summary: 'A booking site.', stated: ['users'], gaps: ['stack'] });
    const interview = new DesktopInterview(ports({}, [REPLY], read));
    const started = await interview.start({ projectId: 'p1', idea: 'A booking site for a barber shop.' });
    expect(started.topics.users?.status).toBe('decided');
  });

  it('keeps answers typed for the open round', async () => {
    const store = memoryStore(state({ rounds: [{ questions: ['Who books?', 'How do they pay?'], options: [], answers: [] }] }));
    const interview = new DesktopInterview(ports({ store }));
    const saved = await interview.saveDraft({ projectId: 'p1', answers: ['Customers.', ''] });
    expect(saved.draftAnswers).toEqual(['Customers.', '']);
    expect(store.current?.draftAnswers[0]).toBe('Customers.');
  });

  it('loads an interview saved before pending steps existed', () => {
    const old = state();
    expect(old.pending).toBeNull();
    expect(old.draftAnswers).toEqual([]);
  });
});

describe('long interview answers', () => {
  it('keeps the full answer, records its summary and topics, and sends only the summary in later prompts', async () => {
    const longAnswer = 'A detailed pasted plan covering users, workflows, design, storage and a chosen stack. '.repeat(12).trim();
    const prompts: Array<{ schemaName: string; user: string }> = [];
    const requester = requesterOf([
      OPENING,
      JSON.stringify({ goal: 'Build a booking app.', assumptions: [], questions: ['What should the project do?'] }),
      JSON.stringify({ goal: 'Build a booking app.', assumptions: [], questions: ['Who manages it?'] }),
    ], undefined, JSON.stringify({ summaries: [{ question: 'What should the project do?', summary: 'A barber booking app with customer accounts, saved appointments and a branded look.', topics: ['stack', 'design'] }] }), (schemaName, user) => prompts.push({ schemaName, user }));
    const interview = new DesktopInterview(ports({ requester }));
    const started = await begin(interview, { projectId: 'p1', idea: 'A booking site.' });
    const next = await interview.answer({ projectId: 'p1', answers: [{ question: 'What should the project do?', answer: longAnswer }] });
    const storedAnswer = next.rounds[1]?.answers[0];
    expect(storedAnswer?.answer).toBe(longAnswer);
    expect(storedAnswer?.summary).toContain('barber booking app');
    expect(next.topics.stack).toEqual({ status: 'decided', source: 'answer 1' });
    expect(next.topics.design).toEqual({ status: 'decided', source: 'answer 1' });
    const followup = prompts.filter((item) => item.schemaName === 'kai_project_interview').at(-1);
    expect(followup?.user).toContain(storedAnswer?.summary ?? '');
    expect(followup?.user).not.toContain(longAnswer);
    expect(briefMarkdown(next, NOW)).toContain(longAnswer);
    expect(started.status).toBe('asking');
  });
});

describe('Studio to Crew handoff', () => {
  it('includes coverage and open assumptions when the Crew goal fits, and keeps the pointer when it does not', () => {
    const small = state({
      goal: 'Build a booking site.',
      topics: { stack: { status: 'decided', source: 'answer 2' } },
      assumptions: [{ text: 'Staff manage refunds.', risk: 'medium', status: 'assumed' }],
    });
    const full = studioCrewGoal(small);
    expect(full).toContain('## Coverage');
    expect(full).toContain('| Technology stack | decided | answer 2 |');
    expect(full).toContain('Staff manage refunds.');
    expect(full.length).toBeLessThanOrEqual(4_000);

    const large = studioCrewGoal(state({ goal: 'A'.repeat(3_950), assumptions: small.assumptions, topics: small.topics }));
    expect(large.length).toBeLessThanOrEqual(4_000);
    expect(large).toContain('Read .kai/spec/brief.md first');
    expect(large).not.toContain('## Coverage');
  });

  it('detects a changed brief and returns the diff guidance used by the Crew banner', () => {
    const diff = studioBriefChangeDiff('# Booking\n\nPayments: offline', '# Booking\n\nPayments: card');
    expect(diff).toContain('Brief changed since this run began');
    expect(diff).toContain('- Payments: offline');
    expect(diff).toContain('+ Payments: card');
    expect(studioBriefChangeDiff('same', 'same')).toBeNull();
  });
});

describe('local stack recommendations', () => {
  it('recommends a shared stack from three finished projects and falls back with no history', () => {
    const history = ['p1', 'p2', 'p3'].map((projectId, index) => state({
      projectId,
      status: 'done',
      updatedAt: `2026-10-0${index + 1}T00:00:00.000Z`,
      rounds: [{ questions: ['What stack should it be built with?'], options: [], answers: [{ question: 'What stack should it be built with?', answer: 'Django + PostgreSQL on Railway' }] }],
    }));
    expect(stackRecommendationFromHistory(history)).toEqual({ stack: 'Django + PostgreSQL on Railway', projectCount: 3 });
    expect(stackRecommendationFromHistory([])).toBeNull();
  });

  it('offers the shared local stack first in the stack topic question', async () => {
    const history = ['old1', 'old2', 'old3'].map((projectId) => state({
      projectId, status: 'done', rounds: [{ questions: ['What technology stack?'], options: [], answers: [{ question: 'What technology stack?', answer: 'Django + PostgreSQL on Railway' }] }],
    }));
    const store = memoryStore();
    store.list = () => Promise.resolve(history);
    const read = JSON.stringify({ summary: 'A booking application.', stated: [], gaps: ['stack'] });
    const interview = new DesktopInterview(ports({ store }, [JSON.stringify({ goal: 'Build an app.', assumptions: [], questions: [] })], read));
    const started = await begin(interview, { projectId: 'new-project', idea: 'An application.' });
    expect(started.rounds[1]?.options[0]?.[0]).toContain('Django + PostgreSQL on Railway');
    expect(started.rounds[1]?.options[0]?.[0]).toContain('recommended');
  });
});

/** A requester that replays canned replies in order; the last one repeats if the interview asks again. */
function requesterOf(replies: string[], ideaRead = JSON.stringify({ summary: 'A project idea.', stated: [], gaps: [] }), longAnswer = JSON.stringify({ summaries: [{ question: 'What should the project do?', summary: 'The answer covers the key requirements.', topics: ['stack', 'design'] }] }), capturePrompt?: (schemaName: string, user: string) => void): InterviewPorts['requester'] {
  let call = 0;
  return {
    structuredRequest: <T,>(_connection, _names, prompt, schemaName) => {
      capturePrompt?.(schemaName, prompt.user);
      if (schemaName === 'kai_project_idea_read') return Promise.resolve(parseInterviewIdeaRead(ideaRead) as unknown as T);
      if (schemaName === 'kai_project_long_answer') return Promise.resolve(parseInterviewLongAnswer(longAnswer) as unknown as T);
      const reply = replies[call] ?? replies[replies.length - 1] ?? '{}';
      call += 1;
      return Promise.resolve(parseInterviewReply(reply) as unknown as T);
    },
  };
}

function ports(overrides: Partial<InterviewPorts> = {}, replies: string[] = [], ideaRead?: string): InterviewPorts {
  const settings = createDefaultSettings();
  return {
    settings: () => Promise.resolve({ ...settings, promptGuide: { ...settings.promptGuide, enabled: true } }),
    projectRoot: () => Promise.resolve(root),
    credentialStored: () => Promise.resolve(true),
    vaultAvailable: () => true,
    requester: requesterOf(replies, ideaRead),
    store: memoryStore(),
    spec: { write: (projectRoot, relativePath, content) => new SpecStore().write(projectRoot, relativePath, content) },
    now: () => NOW,
    ...overrides,
  };
}

function memoryStore(seed: InterviewState | null = null): InterviewPorts['store'] & { current: InterviewState | null } {
  const holder = {
    current: seed,
    list: () => Promise.resolve(holder.current ? [holder.current] : []),
    read: () => Promise.resolve(holder.current),
    write: (next: InterviewState) => { holder.current = next; return Promise.resolve(); },
    clear: () => { holder.current = null; return Promise.resolve(); },
  };
  return holder;
}

/**
 * A project's name, out of its goal.
 *
 * The goal is a full statement of what "done" looks like and can run to 4,000 characters. Using it whole made a
 * project's name its entire brief: it filled the project list and the Studio header, became the brief's own `#`
 * heading, and was repeated into every design prompt under the heading it had already been given.
 */
describe('naming a project', () => {
  it('takes the first sentence, when the goal has one', () => {
    expect(projectTitleFrom('SharpSite, a locked-template website builder for Nigerian small businesses. Starting with ten fashion designers.'))
      .toBe('SharpSite, a locked-template website builder for Nigerian small businesses.');
  });

  it('cuts a long first sentence at a word boundary rather than mid-word', () => {
    const sentence = 'A very long single sentence with no full stop anywhere in it at all, running on and on well past any sensible length for a name';
    const title = projectTitleFrom(sentence);

    expect(title.length).toBeLessThanOrEqual(81);
    expect(title.endsWith('…')).toBe(true);
    // The kept text is a prefix of the sentence and the cut falls on a space, so no word is cut through.
    const kept = title.slice(0, -1);
    expect(kept).toBe(kept.trimEnd());
    expect(sentence.startsWith(kept)).toBe(true);
    expect(sentence[kept.length]).toBe(' ');
    expect(kept).toContain('A very long single sentence');
  });

  it('falls back through the sources it is given, and returns nothing when none has text', () => {
    expect(projectTitleFrom('', '   ', 'The idea.')).toBe('The idea.');
    expect(projectTitleFrom(undefined, null)).toBe('');
    expect(projectTitleFrom('', '')).toBe('');
  });

  it('leaves an ordinary short name exactly as it was', () => {
    expect(projectTitleFrom('SharpSite')).toBe('SharpSite');
  });
});

describe('Project Studio interview', () => {
  it('accepts a detailed requirements answer of up to 4,000 characters', () => {
    const answer = 'a'.repeat(4_000);
    expect(interviewAnswerInputSchema.parse({ projectId: 'p1', answers: [{ question: 'What is in scope?', answer }] }).answers[0]?.answer).toBe(answer);
    expect(() => interviewAnswerInputSchema.parse({ projectId: 'p1', answers: [{ question: 'What is in scope?', answer: `${answer}a` }] })).toThrow();
  });

  it('is off unless the Prompt Guide connection is set up, and says which key to fix', async () => {
    const off = new DesktopInterview(ports({ settings: async () => { const settings = createDefaultSettings(); return { ...settings, promptGuide: { ...settings.promptGuide, enabled: false } }; } }));
    expect((await off.readiness()).reason).toMatch(/Turn it on/);
    const noKey = new DesktopInterview(ports({ credentialStored: () => Promise.resolve(false) }));
    expect((await noKey.readiness()).reason).toMatch(/Save the provider.openai key/);
    expect((await new DesktopInterview(ports()).readiness()).ready).toBe(true);
  });

  it('asks a first round, keeping the reply on the model side of the contract', async () => {
    const interview = new DesktopInterview(ports({}, [JSON.stringify({
      goal: 'Let a barber shop take deposits online.',
      assumptions: [{ text: 'Card payments only', risk: 'medium', status: 'assumed' }],
      questions: ['How many chairs?', 'Who cancels a booking?', 'How many chairs?'],
    })]));
    const started = await begin(interview, { projectId: 'p1', idea: 'A booking site for a barber shop.' });
    expect(started.status).toBe('asking');
    expect(started.goal).toMatch(/deposits/);
    expect(started.assumptions).toEqual([{ text: 'Card payments only', risk: 'medium', status: 'assumed' }]);
    // Each model call asks one question, so the next one can react to the answer before it.
    expect(started.rounds[1]?.questions).toEqual(['How many chairs?']);
    expect(interviewOpenQuestions(started)).toHaveLength(1);
  });

  it('opens by asking what matters most, whatever the model wanted to ask first', async () => {
    const interview = new DesktopInterview(ports({}, [JSON.stringify({ goal: 'Take deposits.', assumptions: [], questions: ['Which database?'] })]));
    const started = await interview.start({ projectId: 'p1', idea: 'A booking site for a barber shop.' });
    expect(started.rounds[0]?.questions).toEqual([PRIORITY]);
    expect(started.rounds[0]?.options[0]?.[0]).toBe('Help customers complete the main task easily');
  });

  it('keeps a new plan independent unless a folder is explicitly linked', async () => {
    const roots: Array<string | null | undefined> = [];
    const interview = new DesktopInterview(ports({
      projectRoot: (_projectId, linkedProjectId) => {
        roots.push(linkedProjectId);
        return Promise.resolve(root);
      },
    }, [JSON.stringify({ goal: 'Build a booking site.', assumptions: [], questions: ['Who signs in?'] })]));

    const standalone = await interview.start({ projectId: 'studio_11111111-1111-4111-8111-111111111111', idea: 'Booking site.' });
    expect(standalone.linkedProjectId).toBeNull();
    expect(roots[0]).toBeNull();

    roots.length = 0;
    const linkedInterview = new DesktopInterview(ports({
      projectRoot: (_projectId, linkedProjectId) => {
        roots.push(linkedProjectId);
        return Promise.resolve(root);
      },
    }, [JSON.stringify({ goal: 'Build a booking site.', assumptions: [], questions: ['Who signs in?'] })]));
    const linked = await linkedInterview.start({
      projectId: 'studio_22222222-2222-4222-8222-222222222222',
      idea: 'Booking site for the open folder.',
      linkedProjectId: 'project_open_folder',
    });
    expect(linked.linkedProjectId).toBe('project_open_folder');
    expect(roots[0]).toBe('project_open_folder');
  });

  it('shows the model what was answered, and marks what was skipped', () => {
    const prompt = buildInterviewPrompt(state({
      goal: 'Take deposits online.',
      rounds: [{ questions: ['How many chairs?', 'Which card provider?'], answers: [{ question: 'How many chairs?', answer: 'Two' }, { question: 'Which card provider?', answer: '' }] }],
    }), null);
    expect(prompt.user).toContain('Q: How many chairs?\nA: Two');
    expect(prompt.user).toContain('Skipped (decide these yourself):\n- Which card provider?');
    expect(prompt.system).toContain('Never repeat a question the user has already answered');
    expect(prompt.system).toContain('Do not ask for secrets');
  });

  it('keeps an already-answered question out of the next round', async () => {
    const interview = new DesktopInterview(ports({}, [
      OPENING,
      JSON.stringify({ goal: 'Take deposits.', assumptions: [], questions: ['How many chairs?'] }),
      JSON.stringify({ goal: 'Take deposits.', assumptions: [], questions: ['How many chairs?', 'Who cancels?'] }),
    ]));
    await begin(interview, { projectId: 'p1', idea: 'Booking site.' });
    const answered = await interview.answer({ projectId: 'p1', answers: [{ question: 'How many chairs?', answer: 'Two' }] });
    expect(answered.rounds[2]?.questions).toEqual(['Who cancels?']);
  });

  it('waits for review confirmation before writing the brief when the model has nothing left to ask', async () => {
    const memory = memoryStore();
    const interview = new DesktopInterview(ports({ store: memory }, [
      OPENING,
      JSON.stringify({ goal: 'Take deposits.', assumptions: ['Two chairs'], questions: ['How many chairs?'] }),
      JSON.stringify({ goal: 'Take deposits.', assumptions: ['Two chairs'], questions: [] }),
    ]));
    await begin(interview, { projectId: 'p1', idea: 'Booking site in Next.js with a light colour palette.' });
    const review = await interview.answer({ projectId: 'p1', answers: [{ question: 'How many chairs?', answer: 'Two' }] });
    expect(review.status).toBe('reviewing');
    expect(review.briefPath).toBeNull();
    expect(await new SpecStore().read(root, 'brief.md')).toBeNull();
    const reopened = await interview.reopen({ projectId: 'p1' });
    expect(reopened.status).toBe('asking');
    expect(interviewGivenAnswers(reopened)).toEqual([{ question: 'How many chairs?', answer: 'Two' }]);
    const backToReview = await interview.finish({ projectId: 'p1' });
    expect(backToReview.status).toBe('reviewing');
    const done = await interview.confirm({ projectId: 'p1' });
    expect(done.status).toBe('done');
    expect(done.briefPath).toBe('.kai/spec/brief.md');
    // The brief is read back off disk, which is exactly what the board and the agents will do.
    const written = await new SpecStore().read(root, 'brief.md');
    expect(written).toContain('# Take deposits.');
    expect(written).toContain('**How many chairs?**');
    expect(written).toContain('Two');
    expect(memory.current?.status).toBe('done');
  });

  it('stops after the question budget instead of paying for another call', async () => {
    const replies = Array.from({ length: STUDIO_MAX_ROUNDS }, (_value, index) => JSON.stringify({
      goal: `Goal ${index + 1}`,
      assumptions: [],
      questions: [`Question ${index + 1}`],
    }));
    const interview = new DesktopInterview(ports({}, replies));
    let current = await interview.start({ projectId: 'p1', idea: 'Booking site.' });
    for (let answered = 1; answered < STUDIO_MAX_ROUNDS; answered += 1) {
      current = await interview.answer({ projectId: 'p1', answers: [] });
      expect(current.status).toBe('asking');
    }
    current = await interview.answer({ projectId: 'p1', answers: [] });
    expect(current.status).toBe('reviewing');
    expect(current.rounds).toHaveLength(STUDIO_MAX_ROUNDS);
  });

  it('never asks more than ten questions, one per call, even when the model offers more', async () => {
    const replies = Array.from({ length: 12 }, (_value, index) => JSON.stringify({
      goal: `Goal ${index + 1}`,
      assumptions: [],
      questions: [`Question ${index + 1} a`, `Question ${index + 1} b`, `Question ${index + 1} c`, `Question ${index + 1} d`],
    }));
    const interview = new DesktopInterview(ports({}, replies));
    let current = await begin(interview, { projectId: 'p1', idea: 'Booking site.' });
    expect(current.rounds[1]?.questions).toEqual(['Question 2 a']);
    while (current.status === 'asking') current = await interview.answer({ projectId: 'p1', answers: [] });
    expect(current.rounds.flatMap((round) => round.questions)).toHaveLength(STUDIO_MAX_QUESTIONS);
  });

  it('keeps the suggested answers the model gives for each question', async () => {
    const interview = new DesktopInterview(ports({}, [JSON.stringify({
      goal: 'Booking site.',
      assumptions: [],
      questions: [
        { question: 'Which platform?', options: ['React PWA', 'Web app', 'react pwa', 'Desktop app'] },
        'Who pays the deposit?',
      ],
    })]));
    const state = await begin(interview, { projectId: 'p1', idea: 'Booking site.' });
    expect(state.rounds[1]?.questions).toEqual(['Which platform?']);
    expect(state.rounds[1]?.options).toEqual([['React PWA', 'Web app', 'Desktop app']]);
  });

  it('rewrites an answer and asks again from there, dropping the rounds that followed it', async () => {
    const replies = [
      OPENING,
      JSON.stringify({ goal: 'Goal one', assumptions: [], questions: ['Which platform?'] }),
      JSON.stringify({ goal: 'Goal two', assumptions: [], questions: ['Who pays?'] }),
      JSON.stringify({ goal: 'Goal three', assumptions: [], questions: ['Which currency?'] }),
      JSON.stringify({ goal: 'Goal four', assumptions: [], questions: ['How do you take payment?'] }),
    ];
    const interview = new DesktopInterview(ports({}, replies));
    let current = await begin(interview, { projectId: 'p1', idea: 'Booking site.' });
    current = await interview.answer({ projectId: 'p1', answers: [{ question: 'Which platform?', answer: 'A web app' }] });
    current = await interview.answer({ projectId: 'p1', answers: [{ question: 'Who pays?', answer: 'The salon' }] });
    expect(current.rounds.flatMap((round) => round.questions)).toEqual([PRIORITY, 'Which platform?', 'Who pays?', 'Which currency?']);

    current = await interview.correct({ projectId: 'p1', question: 'Which platform?', answer: 'A native phone app' });

    // The corrected answer stands, and the questions chosen from the old one are gone rather than left arguing
    // with it. The model asks again from the corrected point.
    expect(current.rounds[1]?.answers).toEqual([{ question: 'Which platform?', answer: 'A native phone app' }]);
    expect(current.rounds.flatMap((round) => round.questions)).toEqual([PRIORITY, 'Which platform?', 'How do you take payment?']);
    expect(current.goal).toBe('Goal four');
  });

  it('discards no answered question when the most recent answer is the one corrected', async () => {
    const replies = [
      OPENING,
      JSON.stringify({ goal: 'Goal one', assumptions: [], questions: ['Which platform?'] }),
      JSON.stringify({ goal: 'Goal two', assumptions: [], questions: ['Who pays?'] }),
      JSON.stringify({ goal: 'Goal three', assumptions: [], questions: ['Who pays, then?'] }),
    ];
    const interview = new DesktopInterview(ports({}, replies));
    await begin(interview, { projectId: 'p1', idea: 'Booking site.' });
    await interview.answer({ projectId: 'p1', answers: [{ question: 'Which platform?', answer: 'A web app' }] });

    const current = await interview.correct({ projectId: 'p1', question: 'Which platform?', answer: 'A native app' });

    // Only the question nobody had answered yet is asked again.
    expect(current.rounds.flatMap((round) => round.answers).filter((answer) => answer.answer)).toEqual([
      { question: 'Which platform?', answer: 'A native app' },
    ]);
  });

  it('keeps the answers beside the corrected one when a round holds more than one', async () => {
    // Rounds normally ask one question, but the shape allows four; correcting one must not blank the others.
    const seeded = state({
      rounds: [{
        questions: ['Which platform?', 'Who pays?'],
        options: [['Web app'], ['The salon']],
        answers: [{ question: 'Which platform?', answer: 'A web app' }, { question: 'Who pays?', answer: 'The salon' }],
      }],
    });
    const interview = new DesktopInterview(ports({ store: memoryStore(seeded) }, [
      JSON.stringify({ goal: 'Goal', assumptions: [], questions: ['Which currency?'] }),
    ]));

    const current = await interview.correct({ projectId: 'p1', question: 'Who pays?', answer: 'The client' });

    expect(current.rounds[0]?.answers).toEqual([
      { question: 'Which platform?', answer: 'A web app' },
      { question: 'Who pays?', answer: 'The client' },
    ]);
  });

  it('refuses to correct a question the interview never asked', async () => {
    const interview = new DesktopInterview(ports({}, [JSON.stringify({ goal: 'Goal', assumptions: [], questions: ['Which platform?'] })]));
    await interview.start({ projectId: 'p1', idea: 'Booking site.' });

    await expect(interview.correct({ projectId: 'p1', question: 'Who pays?', answer: 'The salon' })).rejects.toThrow(/not part of this interview/);
  });

  it('lets a newcomer ask for five more questions at a time, up to twenty, and no further', async () => {
    const replies = Array.from({ length: 25 }, (_value, index) => JSON.stringify({ goal: `Goal ${index + 1}`, assumptions: [], questions: [`Question ${index + 1}`] }));
    const interview = new DesktopInterview(ports({}, replies));
    let current = await interview.start({ projectId: 'p1', idea: 'Booking site.' });
    expect(current.extraQuestions).toBe(0);
    current = await interview.extend({ projectId: 'p1' });
    expect(current.extraQuestions).toBe(5);
    current = await interview.extend({ projectId: 'p1' });
    expect(current.extraQuestions).toBe(10);
    await expect(interview.extend({ projectId: 'p1' })).rejects.toThrow(/20 questions/);
    while (current.status === 'asking') current = await interview.answer({ projectId: 'p1', answers: [] });
    expect(current.rounds.flatMap((round) => round.questions)).toHaveLength(20);
  });

  it('tells the model to cover technology and design, recommend an option, and look after a newcomer', () => {
    const { system } = buildInterviewPrompt({ idea: 'A booking site.', goal: '', assumptions: [], rounds: [], extraQuestions: 5 }, null);
    expect(system).toMatch(/the technology to build it with/);
    expect(system).toMatch(/visual design/);
    expect(system).toMatch(/Not sure, you decide/);
    expect(system).toMatch(/\(recommended\)/);
    expect(system).toMatch(/no more than 15 questions/);
  });

  it('feeds the described style images into the next question, and points the model at the image button', () => {
    const withImages = buildInterviewPrompt({ idea: 'A booking site.', goal: '', assumptions: [], rounds: [] }, null, '- Palette: deep navy, mint accent');
    expect(withImages.user).toContain('The user attached reference images');
    expect(withImages.user).toContain('deep navy, mint accent');
    expect(withImages.system).toMatch(/image button next to the answer box/);
    const without = buildInterviewPrompt({ idea: 'A booking site.', goal: '', assumptions: [], rounds: [] }, null);
    expect(without.user).not.toContain('reference images');
  });

  it('refuses a second interview while one is in progress, and a reset clears it', async () => {
    const interview = new DesktopInterview(ports({}, [JSON.stringify({ goal: 'Take deposits.', assumptions: [], questions: ['How many chairs?'] })]));
    await interview.start({ projectId: 'p1', idea: 'Booking site.' });
    await expect(interview.start({ projectId: 'p1', idea: 'Something else.' })).rejects.toThrow(/already in progress/);
    expect(await interview.reset({ projectId: 'p1' })).toBeNull();
    expect(await interview.read({ projectId: 'p1' })).toBeNull();
  });

  it('lists Studio projects by the discussion title rather than a filesystem name', async () => {
    const interview = new DesktopInterview(ports({}, [JSON.stringify({ goal: 'Build a tutor portal.', assumptions: [], questions: ['Who signs in?'] })]));
    await interview.start({ projectId: 'studio_11111111-1111-4111-8111-111111111111', idea: 'A portal for tutors.' });
    expect(await interview.list()).toEqual([
      expect.objectContaining({
        id: 'studio_11111111-1111-4111-8111-111111111111',
        title: 'Build a tutor portal.',
        idea: 'A portal for tutors.',
        status: 'asking',
      }),
    ]);
  });

  it('archives, restores, and deletes a Studio project', async () => {
    const memory = memoryStore();
    const interview = new DesktopInterview(ports({ store: memory }, [JSON.stringify({ goal: 'Build a tutor portal.', assumptions: [], questions: [] })]));
    const id = 'studio_11111111-1111-4111-8111-111111111111';
    await interview.start({ projectId: id, idea: 'A portal for tutors.' });

    const archived = await interview.setArchived({ projectId: id, archived: true });
    expect(archived.archivedAt).toBe(NOW);
    expect((await interview.list())[0]?.archivedAt).toBe(NOW);

    const restored = await interview.setArchived({ projectId: id, archived: false });
    expect(restored.archivedAt).toBeNull();

    expect(await interview.remove({ projectId: id })).toBeNull();
    expect(await interview.read({ projectId: id })).toBeNull();
    expect(await interview.list()).toEqual([]);
  });

  it('lists what was skipped in the brief rather than pretending it was decided', () => {
    const brief = briefMarkdown(state({
      goal: 'Take deposits online.',
      assumptions: ['Card payments only'],
      status: 'done',
      rounds: [{ questions: ['How many chairs?', 'Refunds?'], answers: [{ question: 'How many chairs?', answer: 'Two' }, { question: 'Refunds?', answer: '' }] }],
    }), NOW);
    expect(brief).toContain('# Take deposits online.');
    expect(brief).toContain('## Left to the agents');
    expect(brief).toContain('- Refunds?');
    expect(brief).toContain('_Written by the KAI Project Studio on 2026-09-28T12:00:00.000Z._');
  });

  it('fails clearly when the reply is missing the goal', () => {
    // Assumptions and questions default when absent, so the goal is the one field a reply cannot omit.
    expect(() => parseInterviewReply('{"assumptions":[],"questions":[]}')).toThrow(/did not match the expected shape/);
  });

  it('shortens an over-long suggested answer instead of failing the round', () => {
    // The reported failure: one option past the limit rejected the whole reply, and the question went with it.
    const long = 'Use a curated prompt template plus fixed settings for each mode, so staff pick a mode and the app fills in the provider, model, temperature, output format and the required inputs for it';
    expect(long.length).toBeGreaterThan(STUDIO_MAX_OPTION_CHARS);
    const reply = JSON.stringify({
      goal: 'Build ZetaAi.',
      assumptions: ['Naira pricing.'],
      questions: [{ question: 'How should a mode work?', options: [long, 'Not sure, you decide'] }],
    });

    const parsed = parseInterviewReply(reply);

    expect(parsed.goal).toBe('Build ZetaAi.');
    expect(parsed.assumptions).toEqual([{ text: 'Naira pricing.', risk: 'medium', status: 'assumed' }]);
    expect(parsed.questions[0].question).toBe('How should a mode work?');
    const [first] = parsed.questions[0].options;
    expect(first.length).toBeLessThanOrEqual(STUDIO_MAX_OPTION_CHARS);
    // Cut at a word boundary, so the chip reads as a shortened answer rather than one that stops mid-word.
    expect(first.endsWith('…')).toBe(true);
    expect(first).not.toMatch(/\s…$/);
    // The recommended answer is offered first, so it is shortened rather than dropped.
    expect(parsed.questions[0].options).toHaveLength(2);
  });

  it('keeps the question when the model offers more answers than there are chips', () => {
    const reply = JSON.stringify({
      goal: 'Build ZetaAi.',
      questions: [{ question: 'How should a mode work?', options: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'] }],
    });

    expect(parseInterviewReply(reply).questions[0].options).toHaveLength(STUDIO_MAX_OPTIONS);
  });

  it('cuts a suggested answer at a word boundary, and to the limit when there is no space to cut at', () => {
    expect(clipOption('  a   b  ')).toBe('a b');
    expect(clipOption('short enough')).toBe('short enough');

    const words = clipOption('alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigma tau upsilon phi chi psi omega and more words to push it well past the limit');
    expect(words.length).toBeLessThanOrEqual(STUDIO_MAX_OPTION_CHARS);
    expect(words.endsWith('…')).toBe(true);
    expect(words).not.toMatch(/\s…$/);

    // One enormous word has nowhere to break, so it is cut where it falls rather than returned over-length.
    expect(clipOption('x'.repeat(300)).length).toBe(STUDIO_MAX_OPTION_CHARS);
  });

  it('shortens an over-long assumption instead of failing the round', () => {
    // The reported failure, after the one about a long suggested answer. A reply is a single object, so a field
    // over its limit took the goal, the question and the other assumptions down with it.
    const long = 'The brief has to explain how spend is recorded in Naira at the current rate, and why provider fees are paid with a USD virtual card from a Nigerian fintech, because Naira debit cards often fail on foreign API charges. '.repeat(3).trim();
    expect(long.length).toBeGreaterThan(STUDIO_MAX_ASSUMPTION_CHARS);
    const reply = JSON.stringify({
      goal: 'Build ZetaAi.',
      assumptions: [long, 'Naira pricing.'],
      questions: ['How should a mode work?'],
    });

    const parsed = parseInterviewReply(reply);

    expect(parsed.goal).toBe('Build ZetaAi.');
    expect(parsed.questions[0].question).toBe('How should a mode work?');
    expect(parsed.assumptions).toHaveLength(2);
    for (const assumption of parsed.assumptions) expect(assumption.text.length).toBeLessThanOrEqual(STUDIO_MAX_ASSUMPTION_CHARS);
    expect(parsed.assumptions[0]?.text.endsWith('…')).toBe(true);
  });

  it('shortens an over-long question, and drops blank assumptions and blank answers', () => {
    const longQuestion = `Which of these best describes how a member of staff picks a mode and then a provider for it, given the choice changes the price and the speed ${'and then some more'.repeat(20)}`;
    const reply = JSON.stringify({
      goal: 'Build ZetaAi.',
      assumptions: ['   ', 'Naira pricing.'],
      questions: [{ question: longQuestion, options: ['', 'Web app', '  ', 'Desktop app'] }],
    });

    const parsed = parseInterviewReply(reply);

    expect(parsed.assumptions).toEqual([{ text: 'Naira pricing.', risk: 'medium', status: 'assumed' }]);
    expect(parsed.questions[0].question.length).toBeLessThanOrEqual(STUDIO_MAX_QUESTION_CHARS);
    expect(parsed.questions[0].options).toEqual(['Web app', 'Desktop app']);
  });

  it('cuts text at a word boundary, and to the limit when there is no space to cut at', () => {
    expect(clipToLength('a b', 400)).toBe('a b');
    const words = clipToLength('alpha beta gamma delta epsilon zeta eta theta iota kappa', 20);
    expect(words.length).toBeLessThanOrEqual(20);
    expect(words).not.toMatch(/\s…$/);
    // Nothing to break at, so it is cut where it falls rather than returned over-length.
    expect(clipToLength('y'.repeat(500), 20).length).toBe(20);
  });

  it('keeps the copy it replaced, so a regenerate never loses the last good brief', async () => {
    const store = new SpecStore();
    expect(await store.write(root, 'brief.md', 'first')).toEqual({ path: '.kai/spec/brief.md', version: 0 });
    expect(await store.write(root, 'brief.md', 'second')).toEqual({ path: '.kai/spec/brief.md', version: 1 });
    expect(await store.read(root, 'brief.md')).toBe('second');
    // The replaced copy sits beside the artifact, named by the version the write reported.
    expect(specHistoryPath('brief.md', 1)).toBe('.kai/spec/.history/brief/v1/brief.md');
    expect(fs.readFileSync(path.join(root, '.kai', 'spec', '.history', 'brief', 'v1', 'brief.md'), 'utf8')).toBe('first');
    // History is bookkeeping, not an artifact: the studio must not list it as something to build.
    expect(await store.list(root)).toEqual(['brief.md']);
  });
  it('asks for the stack instead of finishing when the model assumed it', async () => {
    const interview = new DesktopInterview(ports({ store: memoryStore() }, [
      JSON.stringify({ goal: 'A booking site.', assumptions: ['Web app'], questions: [] }),
    ]));
    const state = await begin(interview, { projectId: 'p2', idea: 'Booking site for a salon.' });
    expect(state.status).toBe('asking');
    expect(state.rounds[1]!.questions[0]).toMatch(/built with/i);
  });
});

