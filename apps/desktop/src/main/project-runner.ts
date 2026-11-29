import { randomUUID } from 'node:crypto';
import type {
  ModelChoice, ProjectFeature, ProjectQuestion, ProjectReport, ProjectRun, ProjectSpend, ProjectStopReason, Supervision,
} from '@kai/contracts';
import type { FeatureBuilder, FeatureProgress } from './feature-builder';
import { projectSpend } from './project-budget';
import type { ProjectState, ProjectStateStore } from './project-state-store';
import type { ExternalPaidRun } from './usage-budget';

export interface FeatureInput {
  /** Absent for a new feature. */
  id?: string;
  title: string;
  summary: string;
  dependsOn: string[];
}

export interface ProjectRunnerPorts {
  builder: FeatureBuilder;
  paidRuns(): Promise<ExternalPaidRun[]>;
  /** Why this folder cannot give a build its own branch and commits yet, or null when it can. */
  notReady(projectId: string): Promise<string | null>;
  /** The readable copy of the list, kept in the project. */
  writeNotes(projectId: string, markdown: string): Promise<void>;
  /** The Lead's answer to a question, or null to leave it for the person. */
  lead?(projectId: string, asked: Pick<ProjectQuestion, 'question' | 'detail' | 'choices'>, models: ModelChoice, ownerWindowId: number): Promise<ProjectAnswer | null>;
  now?(): string;
  /** How often a run is looked at. */
  pollMs?: number;
}

export interface ProjectAnswer {
  choiceId: string | null;
  text: string | null;
}

/** The choices offered about a feature that could not be finished. */
const RETRY = 'retry';
const SKIP = 'skip';
const LEAVE = 'leave';
const DECIDE = 'decide';
const CLOSED = 'KAI closed while this was running. Start it again to go on.';

/**
 * Works down a project's feature list: takes the next feature whose needs are met, has it planned and built, and moves
 * on. With "ask" it waits for the person at each brief; with "continue" it goes on alone, and what it cannot settle
 * becomes a question while the features that do not depend on it carry on.
 */
export class DesktopProjectRunner {
  private readonly live = new Map<string, { ownerWindowId: number; timer: ReturnType<typeof setTimeout> | null; stepping: Promise<void> }>();

  constructor(private readonly store: ProjectStateStore, private readonly ports: ProjectRunnerPorts) {}

  async view(projectId: string): Promise<ProjectState & { spend: ProjectSpend }> {
    let state = await this.store.read(projectId);
    if (state.run && (state.run.state === 'running' || state.run.state === 'waiting') && !this.live.has(projectId)) {
      state = await this.store.update(projectId, (current) => this.ended(current, 'stopped', CLOSED));
    }
    return { ...state, spend: projectSpend(state.budget, projectId, await this.ports.paidRuns()) };
  }

  /** Replaces the list. A feature that is kept holds on to what has happened to it. */
  async setFeatures(projectId: string, features: readonly FeatureInput[]): Promise<ProjectState> {
    const next = await this.store.update(projectId, (state) => {
      const before = new Map(state.plan.features.map((feature) => [feature.id, feature]));
      const list = features.map((input): ProjectFeature => {
        const old = input.id ? before.get(input.id) : undefined;
        return {
          ...(old ?? { state: 'planned' as const, note: null, commits: [], costUsd: null, startedAt: null, finishedAt: null }),
          id: input.id ?? `feature_${randomUUID()}`, title: input.title, summary: input.summary, dependsOn: [...input.dependsOn],
        };
      });
      const ids = new Set(list.map((feature) => feature.id));
      if (ids.size !== list.length) throw new Error('Two features have the same id.');
      const unknown = list.find((feature) => feature.dependsOn.some((id) => !ids.has(id) || id === feature.id));
      if (unknown) throw new Error(`“${unknown.title}” depends on a feature that is not in the list, or on itself.`);
      const building = state.plan.features.find((feature) => feature.state === 'building');
      if (building && !ids.has(building.id)) throw new Error(`“${building.title}” is being built. Stop the run before removing it.`);
      return {
        ...state,
        plan: { ...state.plan, features: list, updatedAt: this.now() },
        questions: state.questions.filter((question) => question.holds.kind !== 'feature' || ids.has(question.holds.id)),
      };
    });
    await this.notes(next);
    return next;
  }

  /** Null limit means no limit. Spending already counted stays counted. */
  async setBudget(projectId: string, limitUsd: number | null): Promise<ProjectState> {
    return this.store.update(projectId, (state) => ({ ...state, budget: { schemaVersion: 1, projectId, limitUsd, since: state.budget?.since ?? this.now() } }));
  }

  async start(projectId: string, input: { supervision: Supervision; models: ModelChoice; maxHours: number | null }, ownerWindowId: number): Promise<ProjectState> {
    if (this.live.has(projectId)) throw new Error('This project is already being built.');
    // Claimed before anything is awaited, so two starts cannot both run.
    const claim = { ownerWindowId, timer: null, stepping: Promise.resolve() };
    this.live.set(projectId, claim);
    try {
      const state = await this.store.read(projectId);
      if (!state.plan.features.some((feature) => feature.state === 'planned' || feature.state === 'building')) throw new Error('There is no feature left to build. Add one to the list, or answer a question that is waiting.');
      const notReady = await this.ports.notReady(projectId);
      if (notReady) throw new Error(notReady);
      const at = this.now();
      const next = await this.store.update(projectId, (current) => ({
        ...current,
        // A feature left half way by an earlier run is started again.
        plan: { ...current.plan, features: current.plan.features.map((feature) => (feature.state === 'building' ? { ...feature, state: 'planned' } : feature)), updatedAt: at },
        run: { schemaVersion: 1, id: `projectrun_${randomUUID()}`, projectId, ...input, state: 'running', stopReason: null, message: 'Starting', featureId: null, startedAt: at, finishedAt: null, updatedAt: at },
        featureStartedSpend: null,
      }));
      this.schedule(projectId, 0);
      return next;
    } catch (error) {
      this.live.delete(projectId);
      throw error;
    }
  }

  async stop(projectId: string): Promise<ProjectState> {
    const live = this.live.get(projectId);
    if (live?.timer) clearTimeout(live.timer);
    this.live.delete(projectId);
    // A step on its way finishes first, so that it cannot write over the stop.
    await live?.stepping;
    const state = await this.store.read(projectId);
    if (!state.run || state.run.state === 'finished' || state.run.state === 'stopped') return state;
    await this.ports.builder.stop(projectId);
    return this.store.update(projectId, (current) => this.ended(current, 'stopped', 'Stopped by you.'));
  }

  /** The person's answer. What the question held up becomes ready again, unless they chose otherwise. */
  async answer(projectId: string, questionId: string, answer: ProjectAnswer, ownerWindowId: number): Promise<ProjectState> {
    if ((answer.choiceId === null) === (answer.text === null)) throw new Error('Choose one answer, or write your own.');
    const next = await this.store.update(projectId, (state) => {
      const question = state.questions.find((item) => item.id === questionId);
      if (!question || question.answer) throw new Error('That question is no longer waiting.');
      const choice = question.choices.find((item) => item.id === answer.choiceId);
      if (answer.choiceId !== null && !choice) throw new Error('That is not one of the choices.');
      const features = state.plan.features.map((feature): ProjectFeature => {
        if (question.holds.kind !== 'feature' || feature.id !== question.holds.id || feature.state !== 'set-aside') return feature;
        if (answer.choiceId === LEAVE) return { ...feature, note: 'Left for you.' };
        if (answer.choiceId === SKIP) return { ...feature, state: 'skipped', note: 'Skipped by you.' };
        // The answer itself stays with the question, and goes to the Planner with every later try.
        return { ...feature, state: 'planned', note: null };
      });
      return {
        ...state,
        plan: { ...state.plan, features, updatedAt: this.now() },
        questions: state.questions.map((item) => (item.id === questionId ? { ...item, answer: { ...answer, by: 'person' as const, at: this.now() } } : item)),
      };
    });
    await this.notes(next);
    // A run that stopped only for questions goes on by itself once there is something to do again.
    const run = next.run;
    if (run?.state === 'stopped' && run.stopReason === 'questions' && !this.live.has(projectId) && this.pick(next.plan.features)) {
      return this.start(projectId, { supervision: run.supervision, models: run.models, maxHours: run.maxHours }, ownerWindowId);
    }
    return next;
  }

  async report(projectId: string): Promise<ProjectReport> {
    const state = await this.view(projectId);
    const { run } = state;
    const waiting = state.questions.filter((question) => !question.answer);
    const left = state.plan.features.filter((feature) => feature.state === 'planned').length;
    const aside = state.plan.features.filter((feature) => feature.state === 'set-aside').length;
    const next = [
      ...(waiting.length ? [`Answer ${waiting.length === 1 ? 'the question' : `the ${waiting.length} questions`} waiting for you.`] : []),
      ...(run?.stopReason === 'budget' ? ['Raise the project’s cloud limit, or build the rest on your gateway only.'] : []),
      ...(left && run && run.state !== 'running' && run.state !== 'waiting' ? ['Start the run again to build what is left.'] : []),
      ...(aside && !waiting.length ? ['Look at the features that were set aside.'] : []),
      ...(state.plan.features.some((feature) => feature.commits.length) ? ['Review the commits on the build branch, then merge them yourself.'] : []),
    ];
    return {
      projectId, runId: run?.id ?? null, startedAt: run?.startedAt ?? null, finishedAt: run?.finishedAt ?? null, stopReason: run?.stopReason ?? null,
      features: state.plan.features.map((feature) => ({
        id: feature.id, title: feature.title, state: feature.state, commits: feature.commits, costUsd: feature.costUsd,
        minutes: feature.startedAt && feature.finishedAt ? Math.max(0, (Date.parse(feature.finishedAt) - Date.parse(feature.startedAt)) / 60_000) : null,
        note: feature.note,
      })),
      questions: waiting, spentUsd: state.spend.spentUsd, limitUsd: state.spend.limitUsd, next,
    };
  }

  /** Ends every loop, for a quit. The runs say they were closed when next looked at. */
  dispose(): void {
    for (const live of this.live.values()) if (live.timer) clearTimeout(live.timer);
    this.live.clear();
  }

  // -- The loop ----------------------------------------------------------------------------------------------------

  private schedule(projectId: string, ms: number = this.ports.pollMs ?? 1_500): void {
    const live = this.live.get(projectId);
    if (!live) return;
    live.timer = setTimeout(() => {
      live.stepping = this.step(projectId, live.ownerWindowId)
        .catch(async (error: unknown) => {
          await this.finish(projectId, 'failed', error instanceof Error ? error.message : String(error));
        })
        .catch(() => undefined)
        .then(() => { if (this.live.get(projectId) === live) this.schedule(projectId); });
    }, ms);
    live.timer.unref?.();
  }

  private async step(projectId: string, ownerWindowId: number): Promise<void> {
    const state = await this.store.read(projectId);
    const { run } = state;
    if (!run || (run.state !== 'running' && run.state !== 'waiting')) { this.live.delete(projectId); return; }
    const spend = projectSpend(state.budget, projectId, await this.ports.paidRuns());
    const hours = (Date.parse(this.now()) - Date.parse(run.startedAt)) / 3_600_000;
    if (run.maxHours !== null && hours >= run.maxHours) {
      await this.ports.builder.stop(projectId);
      await this.finish(projectId, 'time', `The time limit of ${run.maxHours} hours is reached.`);
      return;
    }
    const feature = state.plan.features.find((item) => item.id === run.featureId && item.state === 'building');
    if (!feature) { await this.startNext(state, run, spend, ownerWindowId); return; }
    await this.follow(state, run, feature, await this.ports.builder.look(projectId), spend, ownerWindowId);
  }

  private async startNext(state: ProjectState, run: ProjectRun, spend: ProjectSpend, ownerWindowId: number): Promise<void> {
    const projectId = run.projectId;
    const next = this.pick(state.plan.features);
    if (!next) {
      const features = state.plan.features;
      if (features.every((feature) => feature.state === 'done' || feature.state === 'skipped')) await this.finish(projectId, 'finished', 'Every feature is done.');
      else if (features.some((feature) => feature.state === 'set-aside')) await this.finish(projectId, 'questions', 'What is left waits for your answer.');
      else await this.finish(projectId, 'failed', 'The features that are left depend on each other, or on one that was skipped.');
      return;
    }
    if (spend.leftUsd !== null && spend.leftUsd <= 0 && run.models.mode !== 'own') {
      await this.finish(projectId, 'budget', `The project’s cloud limit of $${spend.limitUsd!.toFixed(2)} is used up.`);
      return;
    }
    const started = await this.store.update(projectId, (current) => ({
      ...current,
      plan: this.changed(current, next.id, { state: 'building', startedAt: this.now(), finishedAt: null }),
      run: { ...current.run!, state: 'running', featureId: next.id, message: `Planning “${next.title}”`, updatedAt: this.now() },
      featureStartedSpend: spend.spentUsd,
    }));
    await this.notes(started);
    await this.ports.builder.begin(projectId, featureRequest(next, started.plan.features, started.questions), run.models, ownerWindowId);
  }

  private async follow(state: ProjectState, run: ProjectRun, feature: ProjectFeature, progress: FeatureProgress, spend: ProjectSpend, ownerWindowId: number): Promise<void> {
    const projectId = run.projectId;
    const alone = run.supervision !== 'ask';
    const name = `“${feature.title}”`;
    switch (progress.at) {
      case 'planning': return this.say(projectId, 'running', `Planning ${name}`);
      case 'building': return this.say(projectId, 'running', `Building ${name}`);
      case 'brief':
        if (!alone) return this.say(projectId, 'waiting', `Read the brief for ${name} in Build with me and approve it.`);
        return this.ports.builder.approveBrief(projectId, ownerWindowId);
      case 'tasks': {
        if (!alone) return this.say(projectId, 'waiting', `Approve the tasks for ${name} in Build with me.`);
        // A project with its own limit gives a build what is left of it; one without keeps the build's usual limit.
        const help = state.budget ? spend.leftUsd : undefined;
        return this.ports.builder.approveTasks(projectId, run.models, help, ownerWindowId);
      }
      case 'paused':
        return this.say(projectId, 'waiting', `${name} is waiting in Build with me: ${progress.reason}`);
      case 'questions': {
        if (!alone) return this.say(projectId, 'waiting', `The Planner has questions about ${name}. Answer them in Build with me.`);
        const first = progress.questions[0]!;
        const offered = first.options.slice(0, 3).map((label, index) => ({ id: `option${index + 1}`, label }));
        const choices = [...offered, { id: SKIP, label: 'Skip this feature' }];
        if (choices.length < 2) choices.unshift({ id: DECIDE, label: 'Let KAI decide' });
        return this.settle(run, feature, 'The Planner needs an answer first.', {
          question: first.text, detail: progress.questions.slice(1).map((item) => item.text).join('\n') || null, choices,
        }, [], ownerWindowId);
      }
      case 'failed':
      case 'finished': {
        if (progress.at === 'finished' && progress.passed) return this.done(state, run, feature, progress, spend, ownerWindowId);
        const reason = progress.reason ?? 'A task did not pass.';
        if (!alone) return this.say(projectId, 'waiting', `${name} needs you in Build with me: ${reason}`);
        return this.settle(run, feature, reason, {
          question: `${name} could not be finished. What now?`.slice(0, 500), detail: reason.slice(0, 4_000),
          choices: [
            { id: RETRY, label: 'Try it again', description: 'Plans and builds it once more. Add advice in your own words if you have any.' },
            { id: SKIP, label: 'Skip it', description: 'Features that depend on it stay waiting.' },
            { id: LEAVE, label: 'Leave it for me' },
          ],
        }, progress.at === 'finished' ? progress.commits : [], ownerWindowId);
      }
      case 'idle': {
        // The session was put away by hand, so the feature goes back to the list.
        await this.store.update(projectId, (current) => ({ ...current, plan: this.changed(current, feature.id, { state: 'planned', startedAt: null }) }));
        return this.finish(projectId, 'stopped', `The build of ${name} was put away in Build with me.`);
      }
    }
  }

  private async done(state: ProjectState, run: ProjectRun, feature: ProjectFeature, progress: Extract<FeatureProgress, { at: 'finished' }>, spend: ProjectSpend, ownerWindowId: number): Promise<void> {
    let commits = progress.commits;
    if (progress.uncommitted) {
      // Each feature is committed before the next begins, or the next could not be committed on its own.
      await this.ports.builder.commit(run.projectId, ownerWindowId);
      const after = await this.ports.builder.look(run.projectId);
      if (after.at === 'finished') commits = after.commits;
    }
    const cost = state.featureStartedSpend === null ? null : Math.max(0, spend.spentUsd - state.featureStartedSpend);
    const next = await this.store.update(run.projectId, (current) => ({
      ...current,
      plan: this.changed(current, feature.id, { state: 'done', finishedAt: this.now(), commits: commits.slice(-60), costUsd: cost, note: null }),
      run: { ...current.run!, featureId: null, state: 'running', message: `“${feature.title}” is done.`, updatedAt: this.now() },
      featureStartedSpend: null,
    }));
    await this.notes(next);
  }

  /** Puts a question to the Lead where it leads the run, once per feature, and otherwise to the person. */
  private async settle(
    run: ProjectRun, feature: ProjectFeature, reason: string,
    asked: Pick<ProjectQuestion, 'question' | 'detail' | 'choices'>, commits: ProjectFeature['commits'], ownerWindowId: number,
  ): Promise<void> {
    const projectId = run.projectId;
    if (run.supervision === 'lead' && this.ports.lead) {
      const before = await this.store.read(projectId);
      if (!before.questions.some((item) => item.holds.id === feature.id && item.answer?.by === 'lead')) {
        await this.say(projectId, 'running', `The Lead is deciding about “${feature.title}”`);
        const answer = await this.ports.lead(projectId, asked, run.models, ownerWindowId).catch(() => null);
        // Leaving out a feature is the person's decision, never the Lead's.
        if (answer && answer.choiceId !== SKIP && answer.choiceId !== LEAVE) {
          await this.ports.builder.stop(projectId);
          const at = this.now();
          const next = await this.store.update(projectId, (current) => ({
            ...current,
            plan: this.changed(current, feature.id, { state: 'planned', note: reason.slice(0, 2_000), ...(commits.length ? { commits: commits.slice(-60) } : {}) }),
            questions: [...current.questions, {
              id: `question_${randomUUID()}`, projectId, source: 'crew' as const, ...asked,
              holds: { kind: 'feature' as const, id: feature.id, title: feature.title }, askedAt: at, answer: { ...answer, by: 'lead' as const, at },
            }].slice(-200),
            run: { ...current.run!, featureId: null, state: 'running', message: `The Lead decided about “${feature.title}”.`, updatedAt: at },
            featureStartedSpend: null,
          }));
          await this.notes(next);
          return;
        }
      }
    }
    await this.setAside(projectId, feature, reason, asked, commits);
  }

  private async setAside(
    projectId: string, feature: ProjectFeature, reason: string,
    asked: Pick<ProjectQuestion, 'question' | 'detail' | 'choices'>, commits: ProjectFeature['commits'] = [],
  ): Promise<void> {
    await this.ports.builder.stop(projectId);
    const at = this.now();
    const next = await this.store.update(projectId, (current) => ({
      ...current,
      plan: this.changed(current, feature.id, { state: 'set-aside', finishedAt: at, note: reason.slice(0, 2_000), ...(commits.length ? { commits: commits.slice(-60) } : {}) }),
      questions: [...current.questions.filter((item) => !(item.holds.id === feature.id && !item.answer)), {
        id: `question_${randomUUID()}`, projectId, source: 'build' as const, ...asked,
        holds: { kind: 'feature' as const, id: feature.id, title: feature.title }, askedAt: at, answer: null,
      }].slice(-200),
      run: { ...current.run!, featureId: null, state: 'running', message: `“${feature.title}” is set aside with a question.`, updatedAt: at },
      featureStartedSpend: null,
    }));
    await this.notes(next);
  }

  /** The first feature in the list that is ready: planned, with everything it needs done. */
  private pick(features: readonly ProjectFeature[]): ProjectFeature | undefined {
    const done = new Set(features.filter((feature) => feature.state === 'done').map((feature) => feature.id));
    return features.find((feature) => feature.state === 'planned' && feature.dependsOn.every((id) => done.has(id)));
  }

  private changed(state: ProjectState, featureId: string, patch: Partial<ProjectFeature>): ProjectState['plan'] {
    return { ...state.plan, features: state.plan.features.map((feature) => (feature.id === featureId ? { ...feature, ...patch } : feature)), updatedAt: this.now() };
  }

  private async say(projectId: string, runState: 'running' | 'waiting', message: string): Promise<void> {
    await this.store.update(projectId, (current) => {
      const text = message.slice(0, 2_000);
      if (!current.run || (current.run.state === runState && current.run.message === text)) return current;
      return { ...current, run: { ...current.run, state: runState, message: text, updatedAt: this.now() } };
    });
  }

  private async finish(projectId: string, reason: ProjectStopReason, message: string): Promise<void> {
    const next = await this.store.update(projectId, (current) => this.ended(current, reason, message));
    this.live.delete(projectId);
    await this.notes(next);
  }

  private ended(state: ProjectState, reason: ProjectStopReason, message: string): ProjectState {
    if (!state.run) return state;
    const at = this.now();
    return {
      ...state,
      run: { ...state.run, state: reason === 'finished' ? 'finished' : 'stopped', stopReason: reason, message: message.slice(0, 2_000), featureId: null, finishedAt: at, updatedAt: at },
      plan: { ...state.plan, features: state.plan.features.map((feature) => (feature.state === 'building' ? { ...feature, state: 'planned' } : feature)), updatedAt: at },
      featureStartedSpend: null,
    };
  }

  private async notes(state: ProjectState): Promise<void> {
    // A copy for reading. Not being able to write it is not worth stopping a build for.
    await this.ports.writeNotes(state.plan.projectId, featureNotes(state.plan.features)).catch(() => undefined);
  }

  private now(): string { return this.ports.now?.() ?? new Date().toISOString(); }
}

/**
 * What the Planner is asked for one feature: this one only, with what is already there, what comes later, and everything
 * the person has answered about it.
 */
export function featureRequest(feature: ProjectFeature, all: readonly ProjectFeature[], questions: readonly ProjectQuestion[] = []): string {
  const answered = questions.flatMap((item) => {
    if (item.holds.kind !== 'feature' || item.holds.id !== feature.id || !item.answer) return [];
    const { choiceId, text } = item.answer;
    // "Try it again" and "skip" say what to do with the feature, not how to build it.
    const said = text ?? (choiceId === RETRY || choiceId === SKIP || choiceId === LEAVE ? null : item.choices.find((choice) => choice.id === choiceId)?.label);
    return said ? [`Asked: ${item.question} Answered: ${said}`] : [];
  });
  const titles = (state: ProjectFeature['state']): string => all.filter((item) => item.state === state && item.id !== feature.id).map((item) => item.title).join('; ');
  const done = titles('done');
  const later = titles('planned');
  return [
    `Build this one feature of the project: ${feature.title}`,
    feature.summary,
    done ? `Already built: ${done}.` : '',
    later ? `Other features come later and are not part of this: ${later}.` : '',
    ...answered.slice(-8),
  ].filter(Boolean).join('\n\n').slice(0, 8_000);
}

export function featureNotes(features: readonly ProjectFeature[]): string {
  const title = new Map(features.map((feature) => [feature.id, feature.title]));
  const lines = features.map((feature, index) => [
    `${index + 1}. [${feature.state === 'done' ? 'x' : ' '}] ${feature.title} (${feature.state})`,
    feature.summary ? `   ${feature.summary.replace(/\n+/g, ' ')}` : '',
    feature.dependsOn.length ? `   Needs: ${feature.dependsOn.map((id) => title.get(id) ?? id).join(', ')}` : '',
    feature.commits.length ? `   Commits: ${feature.commits.map((commit) => commit.hash).join(', ')}` : '',
  ].filter(Boolean).join('\n'));
  return `# Features\n\nWritten by KAI from the project’s feature list. Change the list in KAI, not here.\n\n${lines.join('\n') || 'No features yet.'}\n`;
}
