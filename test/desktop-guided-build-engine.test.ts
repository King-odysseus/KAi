import { describe, expect, it } from 'vitest';
import {
  defaultLocalBuilder,
  leadCoachPrompt,
  coachPrompt,
  briefFromLaunchPrompt,
  builderStepPrompt,
  writeCodePrompt,
  builderStuckReason,
  planFromBriefPrompt,
  describeRole,
  localBuilderStepPrompt,
  diffText,
  evidenceText,
  gateReview,
  guidedTitle,
  guidedTurnIndexes,
  isGuidedLabel,
  isReadOnlyStep,
  planLocation,
  readGuidedPlan,
  readGuidedReview,
  reviewPrompt,
} from '../apps/desktop/src/renderer/src/components/guided-build-engine';
import { seeItFor, SEEN_REVIEW_RULE } from '../apps/desktop/src/main/see-it';
import { seeItRuleFor, SEEN_REVIEW_RULE as RENDERER_SEEN_REVIEW_RULE } from '../apps/desktop/src/renderer/src/components/see-it-rule';

describe('planLocation', () => {
  it('keeps one clean path as it is', () => {
    expect(planLocation('src/main/store.js')).toEqual({ where: 'src/main/store.js', related: [] });
    expect(planLocation('src/App.tsx:42')).toEqual({ where: 'src/App.tsx:42', related: [] });
  });

  it('splits two file names glued together, as in the Zeta plan', () => {
    expect(planLocation('README.mdpackage.json')).toEqual({ where: 'README.md', related: ['package.json'] });
  });

  it('opens the first file of a list and keeps the rest as related files', () => {
    expect(planLocation('src/a.ts, src/b.ts and test/a.test.ts')).toEqual({ where: 'src/a.ts', related: ['src/b.ts', 'test/a.test.ts'] });
  });

  it('does not cut a .jsx or .json name in the middle', () => {
    expect(planLocation('web/src/App.jsx')).toEqual({ where: 'web/src/App.jsx', related: [] });
    expect(planLocation('package.json')).toEqual({ where: 'package.json', related: [] });
  });

  it('turns "around line 42" into a line', () => {
    expect(planLocation('src/App.tsx, around line 42').where).toBe('src/App.tsx:42');
  });

  it('leaves text with no file in it alone', () => {
    expect(planLocation('the settings screen')).toEqual({ where: 'the settings screen', related: [] });
  });
});

describe('leadCoachPrompt', () => {
  it('uses a development Lead identity with read-only guidance', () => {
    const prompt = leadCoachPrompt('Why is the card blank?', 'tutor', 'step-by-step', 'blocked');
    expect(prompt).toContain('You are the Lead');
    expect(prompt).not.toContain('You are the Coach in Guided Build');
    expect(prompt).toContain('always read-only');
    expect(prompt).toContain('never create, edit, delete or run a command that changes files');
    expect(prompt).toContain('risks and one simpler option');
    expect(prompt).toContain('multi-step implementation plans');
    expect(prompt).toContain('keep that scope');
    expect(prompt).toContain('without asking them to choose again');
    expect(prompt).toContain('never mark a failed verification as accepted');
    expect(prompt).toContain('do not retry');
  });

  it('takes a direct instruction as agreement and writes the task instead of asking again', () => {
    const prompt = leadCoachPrompt('Commit and push the changes.', 'tutor', 'step-by-step', 'blocked');
    expect(prompt).toContain('A direct instruction from the person is agreement');
    expect(prompt).toContain('agreement you already have');
    expect(prompt).toContain('missing decision would change the task');
    expect(prompt).toContain('BUILDER TASK: None');
    expect(prompt).toContain('never answer a clear task request with only a request to confirm');
    expect(prompt).not.toContain('Questions come before tasks');
    expect(prompt).not.toContain('wait for their agreement');
  });
});

describe('coachPrompt', () => {
  it('names the Builder action for a clear request instead of waiting for input', () => {
    const prompt = coachPrompt('Add a dark mode toggle', 'tutor', 'step-by-step', 'blocked', { title: 'Save a theme' });
    expect(prompt).toContain('the Builder action will do it');
    expect(prompt).toContain('Save a theme');
    expect(prompt).toContain('Never reply with only a request to press a button');
    expect(prompt).toContain('waiting for input the person already gave');
    expect(prompt).toContain('Do not run Builder or edit files');
  });
});

describe('isReadOnlyStep', () => {
  it('flags a step that only reads', () => {
    expect(isReadOnlyStep({ title: 'Start with the product map', instructions: 'Read the README and note the apps.' })).toBe(true);
    expect(isReadOnlyStep({ title: 'Understand the Zeta app', instructions: 'Look through package.json.' })).toBe(true);
  });

  it('keeps a step that changes something, even with a reading word in the title', () => {
    expect(isReadOnlyStep({ title: 'Read the theme from the store', instructions: 'Add a getTheme function to store.js.' })).toBe(false);
    expect(isReadOnlyStep({ title: 'Add the toggle', instructions: 'Add a switch.' })).toBe(false);
  });

  it('keeps a step that carries code to type', () => {
    expect(isReadOnlyStep({ title: 'Review the handler', instructions: 'See below.', code: 'const x = 1;' })).toBe(false);
  });
});

describe('readGuidedPlan', () => {
  const plan = JSON.stringify({
    title: 'Dark mode',
    steps: [
      { id: 'a', title: 'Start with the product map', why: 'Know the app.', where: 'README.mdpackage.json', instructions: 'Read the README.', acceptanceCriteria: ['You can explain it'] },
      { id: 'b', title: 'Save a theme choice', why: 'It must persist.', where: 'src/main/store.js', instructions: 'Add a theme field.', acceptanceCriteria: ['npm test passes'] },
      { title: 'Add the toggle', where: ['web/src/Settings.jsx', 'web/src/theme.css'], instructions: 'Add a switch.', acceptanceCriteria: [] },
    ],
  });

  it('drops the reading step, activates the first real one and names what it dropped', () => {
    const read = readGuidedPlan(`Here is the plan.\n${plan}`)!;
    expect(read.title).toBe('Dark mode');
    expect(read.steps.map((step) => step.title)).toEqual(['Save a theme choice', 'Add the toggle']);
    expect(read.steps.map((step) => step.status)).toEqual(['active', 'pending']);
    expect(read.droppedReadOnly).toEqual(['Start with the product map']);
  });

  it('puts the extra files of a step in its instructions and keeps one file in where', () => {
    const toggle = readGuidedPlan(plan)!.steps[1]!;
    expect(toggle.where).toBe('web/src/Settings.jsx');
    expect(toggle.instructions).toContain('Related files: web/src/theme.css.');
  });

  it('gives a step with no id one', () => {
    expect(readGuidedPlan(plan)!.steps[1]!.id).toBe('step-3');
  });

  it('keeps a plan made only of reading steps rather than returning nothing', () => {
    const onlyReading = JSON.stringify({ title: 'Tour', steps: [{ title: 'Explore the code', where: 'README.md', instructions: 'Read it.', acceptanceCriteria: [] }] });
    const read = readGuidedPlan(onlyReading)!;
    expect(read.steps).toHaveLength(1);
    expect(read.droppedReadOnly).toEqual([]);
  });

  it('returns null for a reply that is not a plan', () => {
    expect(readGuidedPlan('Sure, what would you like to build?')).toBeNull();
  });
});

describe('readGuidedReview', () => {
  it('reads a review and refuses an unknown status', () => {
    expect(readGuidedReview('{"status":"ready","summary":"Meets every check."}')).toEqual({ status: 'ready', summary: 'Meets every check.' });
    expect(readGuidedReview('{"status":"great","summary":"x"}')).toBeNull();
    expect(readGuidedReview('Looks good to me.')).toBeNull();
  });
});

describe('chat labels and titles', () => {
  it('knows its own requests', () => {
    expect(isGuidedLabel('Coach: add a dark mode')).toBe(true);
    expect(isGuidedLabel('Builder: implement this step')).toBe(true);
    expect(isGuidedLabel('fix the login bug')).toBe(false);
  });

  it('keeps only guided exchanges, with their replies', () => {
    const turns = [
      { role: 'user', text: 'fix the login bug' },
      { role: 'assistant', text: 'Done.' },
      { role: 'user', text: 'Coach: make a plan' },
      { role: 'assistant', text: 'Plan.' },
      { role: 'user', text: 'Builder: implement this step' },
      { role: 'assistant', text: 'Built.' },
    ];
    expect([...guidedTurnIndexes(turns)]).toEqual([2, 3, 4, 5]);
  });

  it('names a conversation from what the person typed, not from the wrapped prompt', () => {
    expect(guidedTitle('Coach: Add a dark-mode toggle', 'Create a coding plan for this request: Add a dark-mode toggle ...')).toBe('Add a dark-mode toggle');
    expect(guidedTitle(undefined, '  Fix   the login  ')).toBe('Fix the login');
  });
});

describe('reviewPrompt', () => {
  it('says which files changed and carries any evidence KAI collected', () => {
    const step = { id: 's', title: 'Save a theme', why: 'It persists.', where: 'src/store.js', instructions: 'Add a field.', acceptanceCriteria: ['npm test passes'], status: 'active' as const };
    const text = reviewPrompt(step, ['src/store.js', 'src/store.js'], 'KAI ran npm test: 214 passed');
    expect(text).toContain('Recent changed files: src/store.js.');
    expect(text).toContain('KAI ran npm test: 214 passed');
  });
});

describe('defaultLocalBuilder', () => {
  const direct = (provider: string, model = '', baseUrl = 'http://192.168.1.20:8080/v1') => ({ enabled: true, provider, model, baseUrl, credentialId: 'provider.local' }) as never;

  it('uses the direct API server when it runs on this network', () => {
    expect(defaultLocalBuilder({ directApi: direct('lmstudio', 'gateway/coding'), savedLocalModels: {} })).toEqual({
      execution: 'api',
      api: { provider: 'lmstudio', baseUrl: 'http://192.168.1.20:8080/v1', credentialId: 'provider.local', model: 'gateway/coding' },
    });
  });

  it('falls back to the first local server with a remembered model', () => {
    expect(defaultLocalBuilder({ directApi: direct('openai', '', 'https://api.openai.com/v1'), savedLocalModels: { ollama: ['qwen3-coder'] } })).toEqual({
      execution: 'api',
      api: { provider: 'ollama', model: 'qwen3-coder' },
    });
  });

  it('returns null when nothing local is set up, so the Builder keeps the agent in use', () => {
    expect(defaultLocalBuilder({ directApi: direct('openai', '', 'https://api.openai.com/v1'), savedLocalModels: {} })).toBeNull();
  });

  it('takes a gateway on the home network as the person\'s own, whatever the provider is called', () => {
    const gateway = defaultLocalBuilder({ directApi: { enabled: true, provider: 'openai-compatible', model: 'gateway/coding', baseUrl: 'http://192.168.1.30:8000/v1', credentialId: 'provider.custom' } as never, savedLocalModels: {} });
    expect(gateway).toEqual({ execution: 'api', api: { provider: 'openai-compatible', baseUrl: 'http://192.168.1.30:8000/v1', model: 'gateway/coding' } });
  });

  it('does not take a gateway on the public internet as local', () => {
    expect(defaultLocalBuilder({ directApi: { enabled: true, provider: 'openai-compatible', model: 'x', baseUrl: 'https://gateway.example.com/v1', credentialId: 'provider.custom' } as never, savedLocalModels: {} })).toBeNull();
  });

  it('uses the Local-first owned gateway route before a local server is considered', () => {
    expect(defaultLocalBuilder({
      directApi: direct('lmstudio', 'local-coder'),
      savedLocalModels: { ollama: ['another-local-model'] },
      localFirst: true,
      gatewayOwnHardware: true,
      gatewayAwayUrl: 'https://gateway.example/v1',
      gatewayHomeUrl: null,
      gatewayCredentialId: 'gateway-key',
    })).toEqual({ execution: 'api', api: {
      provider: 'openai-compatible', baseUrl: 'https://gateway.example/v1', credentialId: 'gateway-key', model: 'gateway/coding',
    } });
  });
});

describe('describeRole', () => {
  it('names a CLI agent with its model', () => {
    expect(describeRole({ execution: 'cli', agent: 'claude', model: 'opus' }, { claude: 'Claude' })).toEqual({ label: 'Claude · opus', local: false });
  });

  it('says a local server runs on this computer', () => {
    const described = describeRole({ execution: 'api', api: { provider: 'ollama', model: 'qwen3-coder' } });
    expect(described.local).toBe(true);
    expect(described.label).toBe('qwen3-coder (on this computer)');
  });

  it('marks a paid API as not local', () => {
    expect(describeRole({ execution: 'api', api: { provider: 'openai', model: 'gpt-x' } }).local).toBe(false);
  });

  it('marks a saved gateway role Local even while the default API provider is DeepSeek', () => {
    const described = describeRole(
      { execution: 'api', api: { provider: 'openai-compatible', model: 'gateway/coding', baseUrl: 'https://relay.example/v1' } },
      {},
      { gatewayOwnHardware: true, gatewayAwayUrl: 'https://relay.example/v1', gatewayHomeUrl: null },
    );
    expect(described.local).toBe(true);
    expect(described.label).toContain('(my hardware)');
  });

  it('says so when no role is set', () => {
    expect(describeRole(null)).toEqual({ label: 'the agent in use', local: false });
  });
});

describe('evidence and the check gate', () => {
  const passed = { command: 'npm test', passed: true, exitCode: 0, testsPassed: 214, testsFailed: 0, outputTail: 'Tests 214 passed' };
  const failed = { ...passed, passed: false, exitCode: 1, testsPassed: 200, testsFailed: 14, outputTail: 'FAIL store.test.ts' };

  it('states a passing run with its counts', () => {
    const text = evidenceText(passed);
    expect(text).toContain('`npm test`');
    expect(text).toContain('PASSED');
    expect(text).toContain('214 passed, 0 failed');
  });

  it('states a failing run and its exit code', () => {
    expect(evidenceText(failed)).toContain('FAILED (exit 1)');
  });

  it('says when no check ran, so the Coach cannot imply one', () => {
    const text = evidenceText(null, 'no test command found');
    expect(text).toContain('did not run a project check');
    expect(text).toContain('no test command found');
  });

  it('turns ready into changes-needed when the check KAI ran failed', () => {
    const gated = gateReview({ status: 'ready', summary: 'Looks right.' }, failed);
    expect(gated.status).toBe('changes-needed');
    expect(gated.summary).toContain('failed');
    expect(gated.summary).toContain('Looks right.');
  });

  it('leaves a passing review, a non-ready review and a missing check alone', () => {
    expect(gateReview({ status: 'ready', summary: 'ok' }, passed).status).toBe('ready');
    expect(gateReview({ status: 'changes-needed', summary: 'no' }, failed).status).toBe('changes-needed');
    expect(gateReview({ status: 'ready', summary: 'ok' }, null).status).toBe('ready');
  });
});

describe('diffText', () => {
  it('shows each changed file with its diff', () => {
    const text = diffText([{ path: 'src/a.ts', diff: '+one' }, { path: 'src/b.ts', diff: '-two' }]);
    expect(text).toContain('2 files changed.');
    expect(text).toContain('--- src/a.ts\n+one');
    expect(text).toContain('--- src/b.ts\n-two');
  });

  it('names a file with no diff instead of dropping it', () => {
    expect(diffText([{ path: 'logo.png', diff: '' }])).toContain('--- logo.png (no text diff');
  });

  it('gives every file an equal share and says it cut', () => {
    const big = 'x'.repeat(5_000);
    const text = diffText([{ path: 'big.ts', diff: big }, { path: 'small.ts', diff: '+kept' }], 1_000);
    expect(text).toContain('--- small.ts\n+kept');
    expect(text).toContain('left out');
    expect(text.length).toBeLessThan(2_000);
  });

  it('says so when there are no files', () => {
    expect(diffText([])).toContain('No changed files');
  });
});

describe('local Builder', () => {
  const step = { id: 's', title: 'Save a theme', why: 'It persists.', where: 'src/store.js', instructions: 'Add a field.', acceptanceCriteria: ['npm test passes'], status: 'active' as const };

  it('tells a small model how to say it is stuck', () => {
    const text = localBuilderStepPrompt(step);
    expect(text).toContain('Implement only this Guided Build step.');
    expect(text).toContain('<<KAI_STUCK>>');
  });

  it('reads why the Builder gave up', () => {
    expect(builderStuckReason('I tried.\n<<KAI_STUCK>> The store file is generated, so I cannot edit it.\n')).toBe('The store file is generated, so I cannot edit it.');
  });

  it('returns null when the Builder did not ask for help', () => {
    expect(builderStuckReason('Done. Added the field.')).toBeNull();
  });

  it('gives a reason even when none was written', () => {
    expect(builderStuckReason('<<KAI_STUCK>>')).toBe('it did not say why');
  });
});

describe('Guided Build record', () => {
  it('opens a conversation saved before the dial and the lock existed, with the defaults', async () => {
    const { guidedBuildSchema } = await import('@kai/contracts');
    const old = { enabled: true, planTitle: 'Dark mode', steps: [], currentStep: 0 };
    const parsed = guidedBuildSchema.parse(old);
    expect(parsed.handsOn).toBe('guided');
    expect(parsed.builderLock).toBe('escalate');
    expect(parsed.planTitle).toBe('Dark mode');
  });

  it('keeps a chosen dial and lock', async () => {
    const { guidedBuildSchema } = await import('@kai/contracts');
    const parsed = guidedBuildSchema.parse({ handsOn: 'auto', builderLock: 'pinned' });
    expect(parsed.handsOn).toBe('auto');
    expect(parsed.builderLock).toBe('pinned');
  });

  it('refuses an unknown dial value', async () => {
    const { guidedBuildSchema } = await import('@kai/contracts');
    expect(() => guidedBuildSchema.parse({ handsOn: 'turbo' })).toThrow();
  });
});

describe('plans from a Studio brief', () => {
  it('strips the line Studio puts in front of the brief', () => {
    const launch = 'Use this Project Studio brief as the source of truth. Start by confirming the smallest implementation plan, then build it.\n\n# Kuza\n\nInvoices by link.';
    expect(briefFromLaunchPrompt(launch)).toBe('# Kuza\n\nInvoices by link.');
  });

  it('leaves a prompt that has no such line alone', () => {
    expect(briefFromLaunchPrompt('Build this project from the Project Studio plan.\n\nA thing')).toContain('A thing');
  });

  it('tells the Coach to honour decisions and to flag high-risk assumptions', () => {
    const text = planFromBriefPrompt('# Kuza', 'tutor', 'step-by-step', 'blocked');
    expect(text).toContain('# Kuza');
    expect(text).toContain('chosen by the person');
    expect(text).toContain('needsApproval');
    expect(text).toContain('high risk');
  });

  it('carries needsApproval onto a step and drops an empty one', () => {
    const plan = JSON.stringify({ title: 'T', steps: [
      { title: 'Mark an invoice paid by hand', where: 'web/src/InvoiceRow.jsx', instructions: 'Add a button.', acceptanceCriteria: [], needsApproval: 'Payments are not handled by Kuza.' },
      { title: 'Add the route', where: 'server/routes/invoices.js', instructions: 'Add a route.', acceptanceCriteria: [], needsApproval: '  ' },
    ] });
    const read = readGuidedPlan(plan)!;
    expect(read.steps[0]!.needsApproval).toBe('Payments are not handled by Kuza.');
    expect(read.steps[1]!.needsApproval).toBeUndefined();
  });
});

describe('learnPrompt', () => {
  const step = { title: 'Save a theme', where: 'src/store.js', instructions: 'Add a field.' };

  it('asks for exactly one question when quizzing, and never edits', async () => {
    const { learnPrompt } = await import('../apps/desktop/src/renderer/src/components/guided-build-engine');
    const text = learnPrompt('quiz', step, 'tutor', 'step-by-step');
    expect(text).toContain('exactly one short question');
    expect(text).toContain('Do not edit files.');
    expect(text).toContain('src/store.js');
  });

  it('walks through a step and explains simply', async () => {
    const { learnPrompt } = await import('../apps/desktop/src/renderer/src/components/guided-build-engine');
    expect(learnPrompt('walk', step, 'tutor', 'line-by-line')).toContain('Walk me through this step');
    expect(learnPrompt('simpler', undefined, 'senior-dev', 'brief')).toContain('simpler words');
  });
});

describe('guidedUsage', () => {
  it('counts only what was actually sent', async () => {
    const { guidedUsage } = await import('../apps/desktop/src/renderer/src/components/guided-build-engine');
    const turns = [
      { role: 'user', text: 'Coach: create my plan' },
      { role: 'assistant', text: 'Plan.' },
      { role: 'user', text: 'Builder: implement this step' },
      { role: 'assistant', text: 'Built.' },
      { role: 'user', text: 'Coach: check my changes' },
      { role: 'user', text: 'Builder: implement this step (retry with Claude · opus)' },
      { role: 'user', text: 'Builder: implement this step (with Codex)' },
      { role: 'user', text: 'fix the login bug' },
    ];
    expect(guidedUsage(turns)).toEqual({ coachAsks: 2, builderRuns: 3, strongerRuns: 2 });
  });

  it('is zero for an empty conversation', async () => {
    const { guidedUsage } = await import('../apps/desktop/src/renderer/src/components/guided-build-engine');
    expect(guidedUsage([])).toEqual({ coachAsks: 0, builderRuns: 0, strongerRuns: 0 });
  });
});

describe('describeModelCheck', () => {
  const live = (patch: Record<string, unknown> = {}) => ({ models: ['qwen3-coder', 'llama3'], source: 'live' as const, error: null, ...patch });

  it('reports a server that did not answer', async () => {
    const { describeModelCheck } = await import('../apps/desktop/src/renderer/src/components/guided-build-engine');
    expect(describeModelCheck(live({ error: 'connect ECONNREFUSED' }), 'qwen3-coder')).toMatchObject({ tone: 'error', text: expect.stringContaining('ECONNREFUSED') });
    expect(describeModelCheck(live({ source: 'preset' }), 'qwen3-coder').tone).toBe('warning');
  });

  it('reports a model the server does not list', async () => {
    const { describeModelCheck } = await import('../apps/desktop/src/renderer/src/components/guided-build-engine');
    expect(describeModelCheck(live(), 'missing-model')).toMatchObject({ tone: 'error', text: expect.stringContaining('does not list') });
  });

  it('warns about a small window and passes a large one', async () => {
    const { describeModelCheck } = await import('../apps/desktop/src/renderer/src/components/guided-build-engine');
    expect(describeModelCheck(live({ contextLengths: { 'qwen3-coder': 8_192 } }), 'qwen3-coder').tone).toBe('warning');
    expect(describeModelCheck(live({ contextLengths: { 'qwen3-coder': 32_768 } }), 'qwen3-coder')).toMatchObject({ tone: 'success', text: expect.stringContaining('32,768') });
  });

  it('is honest when the server does not say how large the window is, or no model is chosen', async () => {
    const { describeModelCheck } = await import('../apps/desktop/src/renderer/src/components/guided-build-engine');
    expect(describeModelCheck(live(), 'qwen3-coder').text).toContain('did not say');
    expect(describeModelCheck(live(), '').tone).toBe('warning');
  });
});

describe('the model a role will really use', () => {
  const settings = (provider: string, model: string, saved: Record<string, string[]> = {}, baseUrl = 'http://192.168.1.20:8080/v1') => ({
    directApi: { enabled: true, provider, model, baseUrl, credentialId: 'provider.local' },
    savedLocalModels: saved,
  }) as never;

  it('fills in the model from Settings when a provider was picked without one', async () => {
    const { withSettingsModel } = await import('../apps/desktop/src/renderer/src/components/guided-build-engine');
    const picked = { execution: 'api' as const, api: { provider: 'lmstudio' as const } };
    expect(withSettingsModel(picked, settings('lmstudio', 'gateway/coding'))).toEqual({ execution: 'api', api: { provider: 'lmstudio', baseUrl: 'http://192.168.1.20:8080/v1', credentialId: 'provider.local', model: 'gateway/coding' } });
  });

  it('uses the first model remembered for that server when it is not the direct API', async () => {
    const { withSettingsModel } = await import('../apps/desktop/src/renderer/src/components/guided-build-engine');
    const picked = { execution: 'api' as const, api: { provider: 'ollama' as const } };
    expect(withSettingsModel(picked, settings('openai', 'gpt-x', { ollama: ['qwen3-coder', 'other'] }, 'https://api.openai.com/v1')).api?.model).toBe('qwen3-coder');
  });

  it('leaves a target that already has a model, a CLI target, and an unknown model alone', async () => {
    const { withSettingsModel } = await import('../apps/desktop/src/renderer/src/components/guided-build-engine');
    const chosen = { execution: 'api' as const, api: { provider: 'lmstudio' as const, model: 'mine', baseUrl: 'http://192.168.1.20:8080/v1', credentialId: 'provider.local' } };
    expect(withSettingsModel(chosen, settings('lmstudio', 'gateway/coding'))).toBe(chosen);
    // A model that was named stays, even when its server has a different one saved; only the address is filled in.
    expect(withSettingsModel({ execution: 'api', api: { provider: 'lmstudio', model: 'mine' } }, settings('lmstudio', 'gateway/coding')).api).toEqual({ provider: 'lmstudio', model: 'mine', baseUrl: 'http://192.168.1.20:8080/v1', credentialId: 'provider.local' });
    const cli = { execution: 'cli' as const, agent: 'codex' as const };
    expect(withSettingsModel(cli, settings('lmstudio', 'x'))).toBe(cli);
    const nothing = { execution: 'api' as const, api: { provider: 'ollama' as const } };
    expect(withSettingsModel(nothing, settings('openai', 'gpt-x', {}, 'https://api.openai.com/v1'))).toBe(nothing);
  });

  it('never repeats the provider name in the label', async () => {
    const { describeRole } = await import('../apps/desktop/src/renderer/src/components/guided-build-engine');
    const { directProviderPreset } = await import('@kai/contracts');
    const name = directProviderPreset('openai').displayName;
    expect(describeRole({ execution: 'api', api: { provider: 'openai', model: 'gpt-x' } }).label).toBe('gpt-x · ' + name);
    const parts = describeRole({ execution: 'api', api: { provider: 'openai' } }).label.split(' · ');
    expect(parts.length).toBeLessThanOrEqual(2);
    expect(new Set(parts).size).toBe(parts.length);
  });
});

describe('mergePlanProgress', () => {
  const step = (id: string, title: string, status: 'pending' | 'active' | 'review' | 'complete' = 'pending', needsApproval?: string) => ({
    id, title, why: '', where: 'src/a.ts', instructions: 'Do it.', acceptanceCriteria: [], status, ...(needsApproval ? { needsApproval } : {}),
  });

  it('keeps finished steps finished and moves to the first one still to do', async () => {
    const { mergePlanProgress } = await import('../apps/desktop/src/renderer/src/components/guided-build-engine');
    const before = [step('a', 'Save a theme', 'complete'), step('b', 'Send it to the window', 'active'), step('c', 'Add the toggle')];
    const after = [step('a', 'Save a theme'), step('x', 'Add a settings page'), step('b', 'Send it to the window'), step('c', 'Add the toggle')];
    const merged = mergePlanProgress(after, before);
    expect(merged.steps.map((item) => item.status)).toEqual(['complete', 'active', 'pending', 'pending']);
    expect(merged.currentStep).toBe(1);
    expect(merged.steps[1]!.title).toBe('Add a settings page');
  });

  it('matches by title when the Coach gives a step a new id', async () => {
    const { mergePlanProgress } = await import('../apps/desktop/src/renderer/src/components/guided-build-engine');
    const merged = mergePlanProgress([step('new-1', '  save a theme ')], [step('a', 'Save a theme', 'complete')]);
    expect(merged.steps[0]!.status).toBe('complete');
  });

  it('does not ask again about a step the person already approved, and keeps asking about one still waiting', async () => {
    const { mergePlanProgress } = await import('../apps/desktop/src/renderer/src/components/guided-build-engine');
    const before = [step('a', 'Mark paid by hand'), step('b', 'Send reminders', 'pending', 'Emails are out of scope.')];
    const after = [step('a', 'Mark paid by hand', 'pending', 'Payments are not handled.'), step('b', 'Send reminders', 'pending', 'Emails are out of scope.'), step('c', 'Export CSV', 'pending', 'Is CSV enough?')];
    const merged = mergePlanProgress(after, before);
    expect(merged.steps[0]!.needsApproval).toBeUndefined();
    expect(merged.steps[1]!.needsApproval).toBe('Emails are out of scope.');
    expect(merged.steps[2]!.needsApproval).toBe('Is CSV enough?');
  });

  it('behaves like a first plan when there is no earlier one', async () => {
    const { mergePlanProgress } = await import('../apps/desktop/src/renderer/src/components/guided-build-engine');
    const merged = mergePlanProgress([step('a', 'One'), step('b', 'Two')], []);
    expect(merged.steps.map((item) => item.status)).toEqual(['active', 'pending']);
    expect(merged.currentStep).toBe(0);
  });

  it('stays on the last step when everything is already done', async () => {
    const { mergePlanProgress } = await import('../apps/desktop/src/renderer/src/components/guided-build-engine');
    const done = [step('a', 'One', 'complete'), step('b', 'Two', 'complete')];
    const merged = mergePlanProgress(done, done);
    expect(merged.currentStep).toBe(1);
    expect(merged.steps.every((item) => item.status === 'complete')).toBe(true);
  });
});

describe('the models a step can be built with', () => {
  const gateway = {
    directApi: { enabled: true, provider: 'openai-compatible', model: 'gateway/coding', baseUrl: 'http://192.168.1.30:8000/v1', credentialId: 'provider.custom' },
    savedLocalModels: { 'openai-compatible': ['gateway/auto', 'gateway/coding', 'gateway/general', 'gateway/research'] },
  } as never;
  const agents = [{ id: 'codex', displayName: 'Codex', available: true }, { id: 'claude', displayName: 'Claude', available: true }, { id: 'qwen', displayName: 'Qwen Code', available: false }] as never;

  it('lists each model on the gateway by name, with the one in Settings first', async () => {
    const { stepModelChoices } = await import('../apps/desktop/src/renderer/src/components/guided-build-engine');
    const labels = stepModelChoices({ settings: gateway, agents }).map((choice) => choice.label);
    expect(labels.slice(0, 4)).toEqual(['Gateway · gateway/coding (your network)', 'Gateway · gateway/auto (your network)', 'Gateway · gateway/general (your network)', 'Gateway · gateway/research (your network)']);
  });

  it('adds what the server lists right now, without repeating a model', async () => {
    const { stepModelChoices } = await import('../apps/desktop/src/renderer/src/components/guided-build-engine');
    const labels = stepModelChoices({ settings: gateway, agents, liveModels: ['gateway/auto', 'gateway/vision'] }).map((choice) => choice.label);
    expect(labels.filter((label) => label.includes('gateway/auto'))).toHaveLength(1);
    expect(labels.some((label) => label.includes('gateway/vision'))).toBe(true);
  });

  it('puts the Coach\'s model after the gateway, then the agents that are ready, never one that is not', async () => {
    const { stepModelChoices } = await import('../apps/desktop/src/renderer/src/components/guided-build-engine');
    const coach = { execution: 'cli' as const, agent: 'codex' as const, model: 'gpt-5.6-terra' };
    const labels = stepModelChoices({ settings: gateway, agents, coach, agentNames: { codex: 'Codex' } }).map((choice) => choice.label);
    expect(labels.indexOf("The Coach's model: Codex · gpt-5.6-terra")).toBeGreaterThan(3);
    expect(labels).toContain('Claude (subscription)');
    expect(labels.some((label) => label.includes('Qwen'))).toBe(false);
  });

  it('gives every choice the address and model it needs, and a value that names it', async () => {
    const { stepModelChoices } = await import('../apps/desktop/src/renderer/src/components/guided-build-engine');
    const choices = stepModelChoices({ settings: gateway, agents });
    expect(choices[1]!.target).toEqual({ execution: 'api', api: { provider: 'openai-compatible', model: 'gateway/auto', baseUrl: 'http://192.168.1.30:8000/v1', credentialId: 'provider.custom' } });
    expect(new Set(choices.map((choice) => choice.value)).size).toBe(choices.length);
    expect(choices[0]!.value).toBe('pick:0');
  });

  it('labels a gateway on the network as such, and this computer as this computer', async () => {
    const { describeRole } = await import('../apps/desktop/src/renderer/src/components/guided-build-engine');
    expect(describeRole({ execution: 'api', api: { provider: 'openai-compatible', model: 'gateway/coding', baseUrl: 'http://192.168.1.30:8000/v1' } })).toEqual({ label: 'gateway/coding (on your network)', local: true });
    expect(describeRole({ execution: 'api', api: { provider: 'ollama', model: 'qwen3-coder' } })).toEqual({ label: 'qwen3-coder (on this computer)', local: true });
    expect(describeRole({ execution: 'api', api: { provider: 'lmstudio', model: 'x', baseUrl: 'http://localhost:1234/v1' } }).label).toBe('x (on this computer)');
    expect(describeRole({ execution: 'api', api: { provider: 'openai-compatible', model: 'x', baseUrl: 'https://gateway.example.com/v1' } }).local).toBe(false);
  });
});

describe('see-it rule', () => {
  const uiStep = { id: 'ui', title: 'Build the settings page', why: 'People need it.', where: 'src/Settings.tsx', instructions: 'Add the page.', acceptanceCriteria: ['Renders'], status: 'active' as const };
  const codeStep = { id: 'code', title: 'Parse the import log', why: 'Rows fail.', where: 'src/parser.ts', instructions: 'Reject malformed rows.', acceptanceCriteria: ['npm test passes'], status: 'active' as const };

  it('tells the Builder to see a UI step and not a code-only step', () => {
    expect(builderStepPrompt(uiStep)).toContain('see it before saying it is done');
    expect(builderStepPrompt(codeStep)).not.toContain('see it before saying it is done');
  });

  it('adds the rule when writeCodePrompt edits a UI file', () => {
    expect(writeCodePrompt(undefined, 'Add a settings page in src/Settings.tsx')).toContain('see it before saying it is done');
    expect(writeCodePrompt(undefined, 'Make the parser reject malformed rows')).not.toContain('see it before saying it is done');
  });

  it('asks a UI step review for the SEEN line and leaves a code step alone', () => {
    expect(reviewPrompt(uiStep, ['src/Settings.tsx'])).toContain(SEEN_REVIEW_RULE);
    expect(reviewPrompt(codeStep, ['src/parser.ts'])).not.toContain(SEEN_REVIEW_RULE);
  });

  it('matches the shared main-process wording', () => {
    expect(seeItRuleFor('Add a settings page in src/Settings.tsx')).toBe(seeItFor('Add a settings page in src/Settings.tsx'));
    expect(RENDERER_SEEN_REVIEW_RULE).toBe(SEEN_REVIEW_RULE);
  });
});
