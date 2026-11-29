import { z } from 'zod';
import { roleTargetSchema } from './architect';
import { BUILD_MODES } from './build-with-me';

/**
 * A whole project, built feature by feature: the feature list, the cloud budget, the questions waiting for the person,
 * the run working down the list and its report. See docs/desktop/WHOLE_PROJECT_PLAN.md.
 */
export const FEATURE_STATES = ['planned', 'building', 'done', 'set-aside', 'skipped'] as const;
export type FeatureState = (typeof FEATURE_STATES)[number];

const featureId = z.string().regex(/^feature_[A-Za-z0-9-]{1,60}$/);
const money = z.number().min(0);

export const projectCommitSchema = z.object({ hash: z.string().min(1).max(64), message: z.string().max(300) }).strict();
export type ProjectCommit = z.infer<typeof projectCommitSchema>;

export const projectFeatureSchema = z.object({
  id: featureId,
  title: z.string().trim().min(1).max(120),
  summary: z.string().trim().max(2_000),
  /** Features that must be done before this one can start. */
  dependsOn: z.array(featureId).max(30),
  state: z.enum(FEATURE_STATES),
  /** Why it stands where it does, in a sentence. */
  note: z.string().max(2_000).nullable(),
  commits: z.array(projectCommitSchema).max(60),
  costUsd: money.nullable(),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
}).strict();
export type ProjectFeature = z.infer<typeof projectFeatureSchema>;

export const featurePlanSchema = z.object({
  schemaVersion: z.literal(1),
  projectId: z.string().min(1),
  features: z.array(projectFeatureSchema).max(60),
  updatedAt: z.string().min(1),
}).strict();
export type FeaturePlan = z.infer<typeof featurePlanSchema>;

/** The most a project's cloud calls may cost. Null: no limit. Spending is counted from `since`. */
export const projectBudgetSchema = z.object({
  schemaVersion: z.literal(1),
  projectId: z.string().min(1),
  limitUsd: money.nullable(),
  since: z.string().min(1),
}).strict();
export type ProjectBudget = z.infer<typeof projectBudgetSchema>;

export interface ProjectSpend {
  limitUsd: number | null;
  spentUsd: number;
  /** Null when there is no limit. Never below zero. */
  leftUsd: number | null;
  since: string;
}

export const QUESTION_SOURCES = ['workspace', 'build', 'crew', 'learn', 'studio'] as const;

export const projectQuestionSchema = z.object({
  id: z.string().min(1).max(120),
  projectId: z.string().min(1),
  source: z.enum(QUESTION_SOURCES),
  question: z.string().trim().min(1).max(500),
  detail: z.string().max(4_000).nullable(),
  choices: z.array(z.object({
    id: z.string().min(1).max(60),
    label: z.string().trim().min(1).max(120),
    description: z.string().max(300).optional(),
  }).strict()).min(2).max(4),
  /** What waits until this is answered. */
  holds: z.object({ kind: z.enum(['task', 'feature', 'project']), id: z.string().min(1).max(120), title: z.string().max(200) }).strict(),
  askedAt: z.string().min(1),
  answer: z.object({
    choiceId: z.string().min(1).max(60).nullable(),
    text: z.string().max(4_000).nullable(),
    by: z.enum(['person', 'lead']),
    at: z.string().min(1),
  }).strict().nullable(),
}).strict();
export type ProjectQuestion = z.infer<typeof projectQuestionSchema>;

/** Who does the work: the same choice everywhere. */
export const modelChoiceSchema = z.object({ mode: z.enum(BUILD_MODES), cloud: roleTargetSchema.nullable() }).strict();
export type ModelChoice = z.infer<typeof modelChoiceSchema>;

/**
 * ask: the person approves each feature's brief. continue: it works down the list, stopping only for questions.
 * lead: as continue, and the Lead answers a question once before it is left for the person.
 */
export const SUPERVISION = ['ask', 'continue', 'lead'] as const;
export type Supervision = (typeof SUPERVISION)[number];

export const PROJECT_RUN_STATES = ['running', 'waiting', 'stopped', 'finished'] as const;
export const PROJECT_STOP_REASONS = ['finished', 'budget', 'time', 'questions', 'stopped', 'failed'] as const;
export type ProjectStopReason = (typeof PROJECT_STOP_REASONS)[number];

export const projectRunSchema = z.object({
  schemaVersion: z.literal(1),
  id: z.string().min(1),
  projectId: z.string().min(1),
  supervision: z.enum(SUPERVISION),
  models: modelChoiceSchema,
  state: z.enum(PROJECT_RUN_STATES),
  stopReason: z.enum(PROJECT_STOP_REASONS).nullable(),
  /** What it is doing or waiting for, in a sentence. */
  message: z.string().max(2_000).nullable(),
  featureId: featureId.nullable(),
  maxHours: z.number().positive().max(240).nullable(),
  startedAt: z.string().min(1),
  finishedAt: z.string().nullable(),
  updatedAt: z.string().min(1),
}).strict();
export type ProjectRun = z.infer<typeof projectRunSchema>;

export const projectReportSchema = z.object({
  projectId: z.string().min(1),
  runId: z.string().nullable(),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
  stopReason: z.enum(PROJECT_STOP_REASONS).nullable(),
  features: z.array(z.object({
    id: featureId,
    title: z.string(),
    state: z.enum(FEATURE_STATES),
    commits: z.array(projectCommitSchema),
    costUsd: money.nullable(),
    minutes: z.number().min(0).nullable(),
    note: z.string().nullable(),
  }).strict()),
  /** Questions still waiting. */
  questions: z.array(projectQuestionSchema),
  spentUsd: money,
  limitUsd: money.nullable(),
  /** What the person might do next, in short sentences. */
  next: z.array(z.string()),
}).strict();
export type ProjectReport = z.infer<typeof projectReportSchema>;

/** What a project folder needs before a build can have its own branch and commits. */
export const projectStartSchema = z.object({
  state: z.enum(['ready', 'no-git', 'no-commit', 'unavailable']),
  /** Why it is unavailable, such as Git not being installed. */
  note: z.string().nullable(),
  /** Files the first commit would hold, and those it would leave out because they usually hold keys. */
  willCommit: z.array(z.string()).max(500),
  moreFiles: z.number().int().min(0),
  leftOut: z.array(z.string()).max(500),
}).strict();
export type ProjectStart = z.infer<typeof projectStartSchema>;

/** What the screens show of one project. */
export interface ProjectView {
  plan: FeaturePlan;
  budget: ProjectBudget | null;
  questions: ProjectQuestion[];
  run: ProjectRun | null;
  spend: ProjectSpend;
}

const projectId = z.string().min(1);
export const projectIdInputSchema = z.object({ projectId }).strict();
export const projectFeaturesInputSchema = z.object({
  projectId,
  features: z.array(z.object({
    id: featureId.optional(),
    title: projectFeatureSchema.shape.title,
    summary: projectFeatureSchema.shape.summary,
    dependsOn: projectFeatureSchema.shape.dependsOn,
  }).strict()).max(60),
}).strict();
export type ProjectFeaturesInput = z.infer<typeof projectFeaturesInputSchema>;
/** Where a feature list can be taken from, besides a description. */
export const projectImportInputSchema = z.object({
  projectId,
  from: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('studio'), studioProjectId: z.string().min(1) }).strict(),
    z.object({ kind: z.literal('crew'), runId: z.string().min(1) }).strict(),
  ]),
}).strict();
export type ProjectImportInput = z.infer<typeof projectImportInputSchema>;
export const projectDraftInputSchema = z.object({ projectId, description: z.string().trim().min(1).max(8_000), models: modelChoiceSchema }).strict();
export type ProjectDraftInput = z.infer<typeof projectDraftInputSchema>;
export const projectBudgetInputSchema = z.object({ projectId, limitUsd: money.nullable() }).strict();
export const projectRunInputSchema = z.object({ projectId, supervision: z.enum(SUPERVISION), models: modelChoiceSchema, maxHours: projectRunSchema.shape.maxHours }).strict();
export type ProjectRunInput = z.infer<typeof projectRunInputSchema>;
export const projectAnswerInputSchema = z.object({
  projectId,
  questionId: z.string().min(1).max(120),
  choiceId: z.string().min(1).max(60).nullable(),
  text: z.string().trim().min(1).max(4_000).nullable(),
}).strict();
export type ProjectAnswerInput = z.infer<typeof projectAnswerInputSchema>;
