import { describe, expect, it } from 'vitest';
import { CloudSupervisionObserver, parseSupervisionReply, safeSupervisionExcerpt, screenSupervisorInstruction, shellCommandWrites, shellCommandIsLongRunning, softenFirstStop, supervisionEligibility, supervisionPrompt, supervisionTrigger, type SupervisionActivity } from '../apps/desktop/src/main/cloud-supervision';

const state = (patch: Partial<SupervisionActivity> = {}): SupervisionActivity => ({
  rounds: 0, sinceLookMs: 0, changedFiles: [], previousFiles: [], planWritten: false, firstPlanLookDone: false,
  lastLookAt: 0, mode: 'key-moments', looks: 0, lookLimit: 6, warning: null, activitySinceLook: false, ...patch,
});

describe('cloud supervision policy', () => {
  it('only enables an editable own-hardware run when cloud help and a cloud reviewer are available', () => {
    const allowed = { builderOnOwnHardware: true, canEdit: true, mode: 'key-moments' as const, cloudReviewerAvailable: true, cloudAllowed: true };
    expect(supervisionEligibility(allowed)).toEqual({ eligible: true });
    expect(supervisionEligibility({ ...allowed, builderOnOwnHardware: false }).eligible).toBe(false);
    expect(supervisionEligibility({ ...allowed, cloudAllowed: false }).reason).toContain('cloud help is off');
    expect(supervisionEligibility({ ...allowed, cloudReviewerAvailable: false }).reason).toContain('no cloud reviewer');
    expect(supervisionEligibility({ ...allowed, canEdit: false }).reason).toContain('read-only');
    expect(supervisionEligibility({ ...allowed, mode: 'off' }).reason).toContain('off');
  });

  it('looks at the first plan and falls back after three rounds without one', () => {
    expect(supervisionTrigger(state({ planWritten: true }), 10)).toContain('first step plan');
    expect(supervisionTrigger(state({ rounds: 3 }), 10)).toContain('three tool rounds');
  });

  it('honours mode, cooldown and per-task limit', () => {
    const warning = { warning: 'repeated check failure' };
    expect(supervisionTrigger(state({ ...warning, lastLookAt: 100_000 }), 200_000)).toBeNull();
    expect(supervisionTrigger(state({ ...warning, lastLookAt: 100_000 }), 280_000)).toBe('repeated check failure');
    expect(supervisionTrigger(state({ ...warning, mode: 'off' }), 400_000)).toBeNull();
    expect(supervisionTrigger(state({ ...warning, looks: 6 }), 400_000)).toBeNull();
    expect(supervisionTrigger(state({ mode: 'close', activitySinceLook: true, lastLookAt: 1 }), 180_002)).toContain('three minutes');
  });

  it('carries on after a timed out cloud look and cancels the request signal', async () => {
    let requestSignal: AbortSignal | undefined;
    const observer = new CloudSupervisionObserver(async (_input, signal) => {
      requestSignal = signal;
      return new Promise(() => undefined);
    }, 6, Date.now, 1);
    const decision = await observer.afterToolRound({ round: 3, calls: [], results: '' }, new AbortController().signal);
    expect(decision).toBeNull();
    expect(requestSignal?.aborted).toBe(true);
  });

  it('allows cutoff looks during cooldown while enforcing the look limit and redacting the excerpt', async () => {
    let now = 10_000;
    const calls: Array<{ reason: string; round: { results: string } }> = [];
    const observer = new CloudSupervisionObserver(async (input) => {
      calls.push(input);
      return { action: 'continue', instruction: 'Carry on.' };
    }, 2, () => now, 100, 'key-moments');
    const signal = new AbortController().signal;

    await observer.afterToolRound({ round: 1, calls: [{ name: 'update_plan', arguments: '{"items":[{"text":"Build it","state":"active"}]}' }], results: '' }, signal);
    now += 1;
    const firstCutoff = await observer.afterReplyCutoff('The reply was cut off for repeating visible text', `Repeated token sk-abcdefghijklmnop and ${'x'.repeat(600)}`, signal);
    const secondCutoff = await observer.afterReplyCutoff('The reply was cut off again', 'another block', signal);

    expect(firstCutoff).toMatchObject({ action: 'continue', look: 2 });
    expect(secondCutoff).toBeNull();
    expect(calls).toHaveLength(2);
    expect(calls[1]!.reason).toContain('Repeated block:');
    expect(calls[1]!.reason).toContain('[redacted]');
    expect(calls[1]!.round.results.length).toBeLessThanOrEqual(416);
  });

  it('warns a run expected to write files when twelve rounds change nothing', async () => {
    let now = 1_000;
    const reasons: string[] = [];
    const looks: number[] = [];
    const observer = new CloudSupervisionObserver(async (input) => {
      reasons.push(input.reason);
      return { action: 'continue', instruction: 'Carry on.' };
    }, 6, () => now, 100, 'key-moments', undefined, (report) => { looks.push(report.look); }, () => true);
    const signal = new AbortController().signal;
    // A plan in round one, then twelve distinct read-only rounds: the only warning left to fire is the write stall.
    await observer.afterToolRound({ round: 1, calls: [{ name: 'update_plan', arguments: '{"items":[{"text":"Build it","state":"active"}]}' }], results: 'plan set' }, signal);
    for (let round = 2; round <= 13; round += 1) {
      now += 40_000; // past the look cooldown, still short of ten minutes
      await observer.afterToolRound({ round, calls: [{ name: `read_file_${round}`, arguments: `{"path":"src/file${round}.ts"}` }], results: `contents of file ${round}` }, signal);
    }
    expect(reasons).toContain('no file write in twelve tool rounds');
    // The write-stall warning spent a look of its own: the plan look and the warning look, nothing skipped in between.
    expect(looks).toEqual([1, 2]);
  });

  it('never warns a check-only run — no files to edit — that it wrote nothing', async () => {
    let now = 1_000;
    const reasons: string[] = [];
    const looks: number[] = [];
    const observer = new CloudSupervisionObserver(async (input) => {
      reasons.push(input.reason);
      return { action: 'continue', instruction: 'Carry on.' };
    }, 6, () => now, 100, 'key-moments', undefined, (report) => { looks.push(report.look); }, () => false);
    const signal = new AbortController().signal;
    await observer.afterToolRound({ round: 1, calls: [{ name: 'update_plan', arguments: '{"items":[{"text":"Run the checks","state":"active"}]}' }], results: 'plan set' }, signal);
    for (let round = 2; round <= 15; round += 1) {
      now += 40_000;
      await observer.afterToolRound({ round, calls: [{ name: `read_file_${round}`, arguments: `{"path":"src/file${round}.ts"}` }], results: `contents of file ${round}` }, signal);
    }
    // Only the first-plan look happens: the write-stall warnings never fire for a run with nothing to write, and
    // they spend no look of their own — the look count stays at the plan look.
    expect(reasons).toEqual(['the builder wrote its first step plan']);
    expect(looks).toEqual([1]);
  });

  it('counts commands that change files as writes', () => {
    expect(shellCommandWrites('sort data > sorted.txt')).toBe(true);
    expect(shellCommandWrites('cat part1 >> combined.log')).toBe(true);
    expect(shellCommandWrites('echo done | tee output.log')).toBe(true);
    expect(shellCommandWrites('sed -i s/a/b/ x.ts')).toBe(true);
    expect(shellCommandWrites('perl -i -pe s/a/b/ x.pl')).toBe(true);
    expect(shellCommandWrites('mv old.ts new.ts')).toBe(true);
    expect(shellCommandWrites('cp a.ts b.ts')).toBe(true);
    expect(shellCommandWrites('rm scratch.ts')).toBe(true);
    expect(shellCommandWrites('mkdir src/new')).toBe(true);
    expect(shellCommandWrites('touch placeholder.ts')).toBe(true);
    expect(shellCommandWrites('git apply fix.patch')).toBe(true);
    expect(shellCommandWrites('git mv old.ts new.ts')).toBe(true);
    expect(shellCommandWrites('patch < fix.patch')).toBe(true);
    expect(shellCommandWrites('npm install')).toBe(true);
    expect(shellCommandWrites('npm i')).toBe(true);
    expect(shellCommandWrites('pnpm add lodash')).toBe(true);
    expect(shellCommandWrites('yarn add lodash')).toBe(true);
    expect(shellCommandWrites('bun add lodash')).toBe(true);
    expect(shellCommandWrites('Set-Content notes.txt "done"')).toBe(true);
    expect(shellCommandWrites('Add-Content notes.txt "more"')).toBe(true);
    expect(shellCommandWrites('Out-File notes.txt')).toBe(true);
    expect(shellCommandWrites('New-Item temp.txt -ItemType File')).toBe(true);
  });

  it('recognizes long-running build, install, package and test commands', () => {
    expect(shellCommandIsLongRunning('bun run tauri build')).toBe(true);
    expect(shellCommandIsLongRunning('npm run build')).toBe(true);
    expect(shellCommandIsLongRunning('cargo build --release')).toBe(true);
    expect(shellCommandIsLongRunning('npx vitest run test/x.test.ts')).toBe(true);
    expect(shellCommandIsLongRunning("Start-Process -FilePath 'OpenPencilMod_0.15.0_x64-setup.exe' -ArgumentList '/S' -Wait")).toBe(true);
    expect(shellCommandIsLongRunning('ls -la')).toBe(false);
    expect(shellCommandIsLongRunning('git status')).toBe(false);
    expect(shellCommandIsLongRunning('cat README.md')).toBe(false);
  });

  it('does not raise a ten-minute write stall while a long build is running', async () => {
    let now = 1_000;
    const reasons: string[] = [];
    const looks: number[] = [];
    const observer = new CloudSupervisionObserver(async (input) => {
      reasons.push(input.reason);
      return { action: 'continue', instruction: 'Carry on.' };
    }, 6, () => now, 100, 'key-moments', undefined, (report) => { looks.push(report.look); }, () => true);
    const signal = new AbortController().signal;
    await observer.afterToolRound({ round: 1, calls: [{ name: 'update_plan', arguments: '{"items":[{"text":"Rebuild and install","state":"active"}]}' }], results: 'plan set' }, signal);
    // The build runs for eleven minutes as one command, writing no tracked file.
    now += 11 * 60_000;
    await observer.afterToolRound({ round: 2, calls: [{ name: 'run_command', arguments: '{"command":"bun run tauri build"}' }], results: 'BUILD_EXIT=0' }, signal);
    // A quick follow-up round soon after must not be read as a ten-minute idle stall.
    now += 40_000;
    await observer.afterToolRound({ round: 3, calls: [{ name: 'read_file_3', arguments: '{"path":"src/a.ts"}' }], results: 'contents' }, signal);
    expect(reasons).not.toContain('no file write for ten minutes');
    expect(looks).toEqual([1]);
  });

  it('leaves read-only commands alone', () => {
    expect(shellCommandWrites('git status')).toBe(false);
    expect(shellCommandWrites('ls')).toBe(false);
    expect(shellCommandWrites('cat a.ts')).toBe(false);
    expect(shellCommandWrites('npm test')).toBe(false);
    expect(shellCommandWrites('npx vitest run')).toBe(false);
    expect(shellCommandWrites('grep x > /dev/null')).toBe(false);
    expect(shellCommandWrites('npm run typecheck 2>&1')).toBe(false);
  });

  it('counts a shell command that changes files as a write, so the write-stall warning stays silent', async () => {
    const observe = async (command: string): Promise<{ reasons: string[]; looks: number[] }> => {
      let now = 1_000;
      const reasons: string[] = [];
      const looks: number[] = [];
      const observer = new CloudSupervisionObserver(async (input) => {
        reasons.push(input.reason);
        return { action: 'continue', instruction: 'Carry on.' };
      }, 6, () => now, 100, 'key-moments', undefined, (report) => { looks.push(report.look); }, () => true);
      const signal = new AbortController().signal;
      await observer.afterToolRound({ round: 1, calls: [{ name: 'update_plan', arguments: '{"items":[{"text":"Build it","state":"active"}]}' }], results: 'plan set' }, signal);
      for (let round = 2; round <= 13; round += 1) {
        now += 40_000; // past the look cooldown, still short of ten minutes
        await observer.afterToolRound({ round, calls: [{ name: 'run_command', arguments: JSON.stringify({ command: command.replace('{round}', String(round)) }) }], results: `ran in round ${round}` }, signal);
      }
      return { reasons, looks };
    };
    const editing = await observe('sed -i s/a/b/ src/file{round}.ts');
    // Only the first-plan look: a shell edit keeps lastWriteRound current, so no stall warning spends a look.
    expect(editing.reasons).toEqual(['the builder wrote its first step plan']);
    expect(editing.looks).toEqual([1]);
    // Distinct read-only commands each round, so no repetition warning fires before the write stall.
    const reading = await observe('cat src/file{round}.ts');
    expect(reading.reasons).toContain('no file write in twelve tool rounds');
  });

  it('reads expectsWrites each round, so a run that starts expecting writes picks the warning up mid-run', async () => {
    let now = 1_000;
    let expectsWrites = false;
    const reasons: string[] = [];
    const observer = new CloudSupervisionObserver(async (input) => {
      reasons.push(input.reason);
      return { action: 'continue', instruction: 'Carry on.' };
    }, 6, () => now, 100, 'key-moments', undefined, undefined, () => expectsWrites);
    const signal = new AbortController().signal;
    await observer.afterToolRound({ round: 1, calls: [{ name: 'update_plan', arguments: '{"items":[{"text":"Build it","state":"active"}]}' }], results: 'plan set' }, signal);
    // The run's brief arrives after the first round: from then on the write-stall warning is live again.
    expectsWrites = true;
    for (let round = 2; round <= 13; round += 1) {
      now += 40_000;
      await observer.afterToolRound({ round, calls: [{ name: `read_file_${round}`, arguments: `{"path":"src/file${round}.ts"}` }], results: `contents of file ${round}` }, signal);
    }
    expect(reasons).toContain('no file write in twelve tool rounds');
  });

  it('tolerantly reads valid reply objects and rejects invalid replies', () => {
    expect(parseSupervisionReply('Advice: ```json\n{"action":"redirect","instruction":"Run the focused check."}\n```'))
      .toEqual({ action: 'redirect', instruction: 'Run the focused check.' });
    expect(parseSupervisionReply('{"action":"approve","instruction":"ok"}')).toBeNull();
  });

  it('tells the reviewer which commands KAI refuses, so it never sends the builder to them', () => {
    const prompt = supervisionPrompt({ task: 't', acceptance: [], files: [], declined: [], plan: '', calls: [], changed: [], reason: 'test' });
    expect(prompt).toContain('KAI refuses commands that discard or rewrite work or history');
    expect(prompt).toContain('never instruct the builder to run them');
    expect(prompt).toContain('suggest a safe alternative or say what is blocked');
    expect(prompt.length).toBeLessThanOrEqual(6_000);
  });

  it('flags an instruction naming a refused command, and leaves an allowed one alone', () => {
    const refused = parseSupervisionReply('{"action":"redirect","instruction":"Run `git restore lint/plugin.js` and check again."}');
    expect(refused?.action).toBe('redirect');
    expect(refused!.instruction).toContain('Run `git restore lint/plugin.js` and check again.');
    expect(refused!.instruction).toContain('KAI will refuse `git restore lint/plugin.js`');
    expect(refused!.instruction).toContain('git restore can change repository history, branches, or remote settings');
    expect(refused!.instruction).toContain('so the builder must reach the same goal another way.');
    expect(screenSupervisorInstruction('Try `git clean -fd` now.')).toContain('KAI will refuse `git clean -fd`');

    const allowed = 'Check the tree with `git status --porcelain`, then run `npm test`.';
    expect(parseSupervisionReply(JSON.stringify({ action: 'redirect', instruction: allowed })))
      .toEqual({ action: 'redirect', instruction: allowed });
    expect(screenSupervisorInstruction(allowed)).toBe(allowed);
  });

  it('never alters a stop reply, even when it names a refused command', () => {
    const stop = 'Stop: the task asks to `git reset --hard`, which KAI refuses.';
    expect(parseSupervisionReply(JSON.stringify({ action: 'stop', instruction: stop })))
      .toEqual({ action: 'stop', instruction: stop });
    expect(screenSupervisorInstruction(stop)).toContain('KAI will refuse `git reset --hard`');
  });

  it('skips credential files, redacts key-like text, and caps the snapshot', () => {
    expect(safeSupervisionExcerpt('.env.production', 'secret')).toBeNull();
    expect(safeSupervisionExcerpt('src/config.ts', 'key sk-abcdefghijklmnop1234')).toContain('[redacted]');
    const prompt = supervisionPrompt({ task: 't'.repeat(8_000), acceptance: [], files: [], declined: [], plan: '', calls: [], changed: [], reason: 'test' });
    expect(prompt.length).toBeLessThanOrEqual(6_000);
  });
});

describe('softenFirstStop', () => {
  const stop = { action: 'stop' as const, instruction: 'The run cannot be supervised.' };
  const redirect = { action: 'redirect' as const, instruction: 'Run the focused check.' };
  const carryOn = { action: 'continue' as const, instruction: 'Carry on.' };

  it('turns the first stop of a run into a redirect that carries the reason', () => {
    const softened = softenFirstStop(stop, 0);
    expect(softened.action).toBe('redirect');
    expect(softened.instruction).toContain('The supervisor would stop this run: The run cannot be supervised.');
    expect(softened.instruction).toContain('say in one or two sentences what is missing or blocking');
    expect(softened.instruction).toContain('if you cannot, stop and report why');
  });

  it('obeys a second stop in the same run as written', () => {
    expect(softenFirstStop(stop, 1)).toEqual(stop);
    expect(softenFirstStop(stop, 2)).toEqual(stop);
  });

  it('never touches a continue or a redirect', () => {
    expect(softenFirstStop(carryOn, 0)).toEqual(carryOn);
    expect(softenFirstStop(redirect, 0)).toEqual(redirect);
    expect(softenFirstStop(carryOn, 1)).toEqual(carryOn);
    expect(softenFirstStop(redirect, 3)).toEqual(redirect);
  });
});
