/**
 * Keeping the gateway's prompt cache warm between turns (O1), off unless the person turns it on.
 *
 * The gateway forgets a conversation's processed prompt after a few minutes idle, and the next turn then pays to process
 * it all again. With warming on, a conversation used in the last half hour gets a one-token "reply OK" request with the
 * same prompt every four minutes, which keeps it cached. Never while a run is going, and on the single-slot gateway a
 * warm request gives way to any real one instead of waiting for its turn.
 */

export const WARM_EVERY_MS = 4 * 60_000;
export const WARM_FOR_MS = 30 * 60_000;
export const WARM_PROMPT = 'Reply with OK. Do nothing else and call no tools.';

interface Target {
  send: () => Promise<void>;
  lastActive: number;
  timer?: ReturnType<typeof setTimeout>;
}

export interface CacheWarmerOptions {
  enabled: () => Promise<boolean>;
  busy: () => boolean;
  now?: () => number;
  schedule?: (work: () => void, ms: number) => ReturnType<typeof setTimeout>;
  cancel?: (timer: ReturnType<typeof setTimeout>) => void;
}

export class CacheWarmer {
  private readonly targets = new Map<string, Target>();
  private readonly now: () => number;
  private readonly schedule: (work: () => void, ms: number) => ReturnType<typeof setTimeout>;
  private readonly cancel: (timer: ReturnType<typeof setTimeout>) => void;

  constructor(private readonly options: CacheWarmerOptions) {
    this.now = options.now ?? Date.now;
    this.schedule = options.schedule ?? ((work, ms) => {
      const timer = setTimeout(work, ms);
      timer.unref?.();
      return timer;
    });
    this.cancel = options.cancel ?? clearTimeout;
  }

  /** The latest request of a conversation, and how to send its warm copy. Restarts that conversation's half hour. */
  remember(conversationId: string, send: () => Promise<void>): void {
    this.forget(conversationId);
    const target: Target = { send, lastActive: this.now() };
    this.targets.set(conversationId, target);
    this.arm(conversationId, target);
  }

  forget(conversationId: string): void {
    const target = this.targets.get(conversationId);
    if (target?.timer) this.cancel(target.timer);
    this.targets.delete(conversationId);
  }

  stop(): void {
    for (const id of [...this.targets.keys()]) this.forget(id);
  }

  get size(): number {
    return this.targets.size;
  }

  private arm(conversationId: string, target: Target): void {
    target.timer = this.schedule(() => void this.fire(conversationId, target), WARM_EVERY_MS);
  }

  private async fire(conversationId: string, target: Target): Promise<void> {
    if (this.targets.get(conversationId) !== target) return;
    if (this.now() - target.lastActive >= WARM_FOR_MS) {
      this.targets.delete(conversationId);
      return;
    }
    if (!this.options.busy() && await this.options.enabled().catch(() => false)) await target.send().catch(() => undefined);
    if (this.targets.get(conversationId) === target) this.arm(conversationId, target);
  }
}
