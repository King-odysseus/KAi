import type { BuildQuestion, BuildView, ModelChoice, ProjectCommit } from '@kai/contracts';
import type { DesktopBuildWithMe } from './build-with-me-service';

/** Where one feature's build stands. */
export type FeatureProgress =
  | { at: 'idle' }
  | { at: 'planning' }
  | { at: 'questions'; questions: BuildQuestion[] }
  | { at: 'brief' }
  | { at: 'tasks' }
  | { at: 'building' }
  | { at: 'paused'; reason: string }
  | { at: 'failed'; reason: string }
  | { at: 'finished'; passed: boolean; reason: string | null; commits: ProjectCommit[]; uncommitted: boolean };

/** The one way a feature gets built, whoever is working down the project's list. */
export interface FeatureBuilder {
  /** Puts away whatever was there and starts planning this request. */
  begin(projectId: string, request: string, models: ModelChoice, ownerWindowId: number): Promise<void>;
  look(projectId: string): Promise<FeatureProgress>;
  approveBrief(projectId: string, ownerWindowId: number): Promise<void>;
  /** Approves the tasks to be built with nobody watching, each passed task committed. */
  approveTasks(projectId: string, models: ModelChoice, maxHelpUsd: number | null | undefined, ownerWindowId: number): Promise<void>;
  /** Commits passed work that is not committed yet. */
  commit(projectId: string, ownerWindowId: number): Promise<void>;
  stop(projectId: string): Promise<void>;
}

export function progressOf({ session, queue }: BuildView): FeatureProgress {
  if (!session) return { at: 'idle' };
  if (session.planning) return { at: 'planning' };
  if (session.step === 'build' || session.step === 'report') {
    if (!queue) return { at: 'failed', reason: session.error ?? 'The build’s task list is gone.' };
    if (queue.state === 'running') return { at: 'building' };
    const held = queue.tasks.find((task) => task.state !== 'passed' && task.state !== 'skipped');
    if (queue.state === 'paused' || queue.state === 'draft') return { at: 'paused', reason: held?.reason ?? 'The build is waiting to go on.' };
    const commits = [...new Map(queue.tasks.flatMap((task) => (task.commit ? [[task.commit.hash, { hash: task.commit.hash, message: task.commit.message }] as const] : []))).values()];
    return {
      at: 'finished',
      passed: queue.tasks.every((task) => task.state === 'passed' || task.state === 'skipped'),
      reason: held ? `“${held.title}”: ${held.reason ?? 'its check did not pass.'}` : null,
      commits,
      uncommitted: queue.tasks.some((task) => task.state === 'passed' && !task.commit && Boolean(task.changedFiles?.length)),
    };
  }
  if (session.error) return { at: 'failed', reason: session.error };
  if (session.step === 'brief') return { at: 'brief' };
  if (session.step === 'tasks') return session.tasks.length ? { at: 'tasks' } : { at: 'failed', reason: 'No tasks were written.' };
  if (session.questions.length) return { at: 'questions', questions: session.questions };
  return session.messages.length ? { at: 'failed', reason: 'The Planner gave neither a question nor a brief.' } : { at: 'idle' };
}

/** Build with me's own session, driven the way a person would drive it, so that they can watch and step in. */
export function buildWithMeBuilder(service: DesktopBuildWithMe): FeatureBuilder {
  return {
    begin: async (projectId, request, models, ownerWindowId) => {
      await service.reset(projectId);
      await service.send({ projectId, text: request, mode: models.mode, cloud: models.cloud }, ownerWindowId);
    },
    look: async (projectId) => progressOf(await service.read(projectId)),
    approveBrief: async (projectId, ownerWindowId) => {
      const { session } = await service.read(projectId);
      if (!session?.brief) throw new Error('There is no brief to approve.');
      await service.approveBrief({ projectId, brief: session.brief }, ownerWindowId);
    },
    approveTasks: async (projectId, models, maxHelpUsd, ownerWindowId) => {
      const { session } = await service.read(projectId);
      if (!session) throw new Error('There is no task list to approve.');
      await service.approveTasks({
        projectId, tasks: session.tasks, mode: models.mode, cloud: models.cloud, pace: 'overnight', access: 'full', commit: 'auto',
        ...(maxHelpUsd === undefined ? {} : { maxHelpUsd }),
      }, ownerWindowId);
    },
    commit: async (projectId, ownerWindowId) => {
      const { queue } = await service.read(projectId);
      const task = queue?.tasks.find((item) => item.state === 'passed' && !item.commit && item.changedFiles?.length);
      if (task) await service.taskAction(projectId, task.id, 'commit', ownerWindowId);
    },
    stop: async (projectId) => { await service.stop(projectId); },
  };
}
