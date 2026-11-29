import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { z } from 'zod';
import { featurePlanSchema, projectBudgetSchema, projectQuestionSchema, projectRunSchema, type ProjectBudget } from '@kai/contracts';
import { replaceFile } from './replace-file';

/** Everything KAI keeps about one whole project's building, in one file so that it can never half change. */
export const projectStateSchema = z.object({
  schemaVersion: z.literal(1),
  plan: featurePlanSchema,
  /** Null until the person sets one: then each build keeps its own usual limit. */
  budget: projectBudgetSchema.nullable(),
  questions: z.array(projectQuestionSchema).max(200),
  run: projectRunSchema.nullable(),
  /** What the project had spent when the feature in hand was started, to say what it cost. */
  featureStartedSpend: z.number().min(0).nullable(),
}).strict();
export type ProjectState = z.infer<typeof projectStateSchema>;

export class ProjectStateStore {
  private tail: Promise<unknown> = Promise.resolve();

  constructor(private readonly directory: string, private readonly now: () => string = () => new Date().toISOString()) {}

  async read(projectId: string): Promise<ProjectState> {
    await this.tail;
    return this.load(projectId);
  }

  /** The only way a project changes, one change at a time. */
  update(projectId: string, change: (state: ProjectState) => ProjectState): Promise<ProjectState> {
    const next = this.tail.then(async () => {
      const before = await this.load(projectId);
      const after = change(before);
      if (after === before) return before;
      const saved = projectStateSchema.parse(after);
      const file = this.file(projectId);
      await fs.mkdir(this.directory, { recursive: true });
      const temporary = `${file}.${randomUUID()}.tmp`;
      await fs.writeFile(temporary, JSON.stringify(saved, null, 2), 'utf8');
      await replaceFile(temporary, file);
      return saved;
    });
    this.tail = next.catch(() => undefined);
    return next;
  }

  async budget(projectId: string): Promise<ProjectBudget | null> {
    return (await this.read(projectId)).budget;
  }

  private file(projectId: string): string {
    // Dots are encoded too, so an id can never name a folder above this one.
    return path.join(this.directory, `${encodeURIComponent(projectId).replace(/\./g, '%2E')}.json`);
  }

  private async load(projectId: string): Promise<ProjectState> {
    let text: string;
    try {
      text = await fs.readFile(this.file(projectId), 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      return { schemaVersion: 1, plan: { schemaVersion: 1, projectId, features: [], updatedAt: this.now() }, budget: null, questions: [], run: null, featureStartedSpend: null };
    }
    // A file that cannot be read is an error, never an empty project that the next change would write over it.
    return projectStateSchema.parse(JSON.parse(text));
  }
}
