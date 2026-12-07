/** A job is over when nothing in it has asked for this text for this long. */
export const JOB_CONTEXT_IDLE_MS = 20 * 60_000;
/**
 * Even a busy chain of jobs gets a fresh copy this often, so recall and the repo map cannot go stale for a whole day.
 * It must be long. It used to be ten minutes, and a chain of jobs in one project was handed a different system message
 * every ten minutes, each one making the gateway read the whole prompt again (07:39 and 07:49 on 7 December).
 */
export const JOB_CONTEXT_MAX_AGE_MS = 6 * 60 * 60_000;

interface Held<T> { value: T; lastUsedAt: number; createdAt: number; }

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
    if (existing && this.live(existing, now)) {
      existing.lastUsedAt = now;
      return existing.value;
    }
    return this.keep(key, built(), now);
  }

  /**
   * For things a job reads once at its start (the tool list): what is held is reused only while `fresh` still has the
   * same shape. A server that connected since, or a tool that went away, replaces it - at the start of the next job,
   * never inside one, because a running job holds its own copy.
   */
  stableUnless(key: string, fresh: T, same: (held: T, fresh: T) => boolean): T {
    const now = this.now();
    const existing = this.held.get(key);
    if (existing && this.live(existing, now) && same(existing.value, fresh)) {
      existing.lastUsedAt = now;
      return existing.value;
    }
    return this.keep(key, fresh, now);
  }

  /**
   * For a list that may only grow: what is held is reused, with whatever `merge` finds new in `fresh` added to it.
   * `merge` returns `held` itself when there is nothing new. A server that is late to connect, or one that drops out for
   * a minute, then never changes the start of the prompt; only a real addition does, and only once.
   */
  stableGrowing(key: string, fresh: T, merge: (held: T, fresh: T) => T): T {
    const now = this.now();
    const existing = this.held.get(key);
    if (existing && this.live(existing, now)) {
      existing.lastUsedAt = now;
      existing.value = merge(existing.value, fresh);
      return existing.value;
    }
    return this.keep(key, fresh, now);
  }

  private live(entry: Held<T>, now: number): boolean {
    return now - entry.lastUsedAt < JOB_CONTEXT_IDLE_MS && now - entry.createdAt < JOB_CONTEXT_MAX_AGE_MS;
  }

  private keep(key: string, value: T, now: number): T {
    this.held.set(key, { value, lastUsedAt: now, createdAt: now });
    for (const [other, entry] of this.held) if (!this.live(entry, now)) this.held.delete(other);
    return value;
  }

  clear(): void {
    this.held.clear();
  }
}

/** The instructions text, held per kind of run in a project. */
export class JobContextCache extends JobCache<string> {}
