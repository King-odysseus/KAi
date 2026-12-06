/** A job is over when nothing in it has asked for this text for this long. */
export const JOB_CONTEXT_IDLE_MS = 20 * 60_000;

interface Held<T> { value: T; lastUsedAt: number; }

/**
 * The instructions a local or gateway model is sent, kept the same for a whole job. The server only stays fast when
 * each request starts with exactly the text of the one before; rebuilding this for every step re-ran recall and the
 * repo map, and a different answer each time made the model read the whole prompt again. The first text built for a
 * kind of run in a project is reused until the job has been quiet for twenty minutes. What changes from step to step
 * belongs in the newest message, not here.
 */
export class JobCache<T> {
  private readonly held = new Map<string, Held<T>>();

  constructor(private readonly now: () => number = Date.now) {}

  /** What is held for this key, or `built` when there is nothing (or the job has ended), which is then held. */
  stable(key: string, built: () => T): T {
    const now = this.now();
    const existing = this.held.get(key);
    if (existing && now - existing.lastUsedAt < JOB_CONTEXT_IDLE_MS) {
      existing.lastUsedAt = now;
      return existing.value;
    }
    const value = built();
    this.held.set(key, { value, lastUsedAt: now });
    for (const [other, entry] of this.held) if (now - entry.lastUsedAt >= JOB_CONTEXT_IDLE_MS) this.held.delete(other);
    return value;
  }

  clear(): void {
    this.held.clear();
  }
}

/** The instructions text, held per kind of run in a project. */
export class JobContextCache extends JobCache<string> {}
