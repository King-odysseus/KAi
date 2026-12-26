/** FIFO turns for requests sent to the same own-hardware model: one at a time unless the person's gateway takes more. */
interface Waiter { resolve: (release: () => void) => void; reject: (error: unknown) => void; signal: AbortSignal; abort: () => void; }
interface Lane { active: number; capacity: number; queue: Waiter[]; }
const lanes = new Map<string, Lane>();

/** How many requests the person's own gateway is sent at once: one, unless they turned helpers on for it. */
export function gatewayCapacity(settings: { gatewayNoHelpers?: boolean; gatewayParallel?: number } | undefined): number {
  return settings?.gatewayNoHelpers ?? true ? 1 : Math.max(1, settings?.gatewayParallel ?? 1);
}

export function gatewayModelKey(baseUrl: string, model: string): string {
  return `${baseUrl.trim().replace(/\/+$/, '').toLowerCase()}\n${model.trim()}`;
}

export function acquireGatewayLane(key: string, signal: AbortSignal, onWaiting: () => void, capacity = 1): Promise<() => void> {
  if (signal.aborted) return Promise.reject(signal.reason ?? new Error('Cancelled.'));
  const lane = lanes.get(key) ?? { active: 0, capacity, queue: [] };
  lanes.set(key, lane);
  lane.capacity = capacity;
  if (lane.active < lane.capacity && !lane.queue.length) {
    lane.active += 1;
    return Promise.resolve(makeRelease(key, lane));
  }
  onWaiting();
  return new Promise((resolve, reject) => {
    const waiter: Waiter = {
      signal, resolve, reject,
      abort: () => {
        const index = lane.queue.indexOf(waiter);
        if (index >= 0) lane.queue.splice(index, 1);
        signal.removeEventListener('abort', waiter.abort);
        reject(signal.reason ?? new Error('Cancelled.'));
      },
    };
    lane.queue.push(waiter);
    signal.addEventListener('abort', waiter.abort, { once: true });
  });
}

/** The lane if nobody holds it, or null: for a request that should give way rather than wait (a cache warm). */
export function tryAcquireGatewayLane(key: string): (() => void) | null {
  if (lanes.get(key)?.active) return null;
  const lane: Lane = { active: 1, capacity: 1, queue: [] };
  lanes.set(key, lane);
  return makeRelease(key, lane);
}

function makeRelease(key: string, lane: Lane): () => void {
  let released = false;
  return () => {
    if (released) return;
    released = true;
    lane.active -= 1;
    while (lane.queue.length && lane.active < lane.capacity) {
      const next = lane.queue.shift()!;
      next.signal.removeEventListener('abort', next.abort);
      if (next.signal.aborted) { next.reject(next.signal.reason ?? new Error('Cancelled.')); continue; }
      lane.active += 1;
      next.resolve(makeRelease(key, lane));
    }
    if (!lane.active && !lane.queue.length) lanes.delete(key);
  };
}

/** Keep the lane until the streamed body ends or is cancelled. */
export function holdGatewayLane(response: Response, release: () => void): Response {
  if (!response.body) { release(); return response; }
  const reader = response.body.getReader();
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const result = await reader.read();
        if (result.done) { release(); controller.close(); }
        else controller.enqueue(result.value);
      } catch (error) { release(); controller.error(error); }
    },
    async cancel(reason) { try { await reader.cancel(reason); } finally { release(); } },
  });
  return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
}

/**
 * A job's hold on a model, kept from its first request to its last, so another job's requests cannot slip in between
 * and make the gateway read its prompt again. Jobs take turns in the order they asked. A job that is only waiting for
 * the person (an approval) can `pause()` and let the next one in, and `resume()` queues it behind them.
 */
export interface JobLane {
  /** Marks one request of the job as in flight. The job already holds the lane, so this never waits. */
  hold(): () => void;
  /** The job is idle for now: let the next waiting job use the model. */
  pause(): void;
  /** Take the lane back after a pause; waits behind jobs that arrived meanwhile. */
  resume(signal: AbortSignal, onWaiting: () => void): Promise<void>;
  /** The job is over. Safe to call more than once. */
  finish(): void;
}

interface JobTurn { jobId: string; signal: AbortSignal; abort: () => void; resolve: () => void; reject: (error: unknown) => void; }
interface JobLaneState { owners: Set<string>; capacity: number; queue: JobTurn[]; handles: Map<string, JobLane>; }
const jobLanes = new Map<string, JobLaneState>();

function nextJobTurn(key: string, lane: JobLaneState, leaving: string): void {
  lane.owners.delete(leaving);
  while (lane.queue.length && lane.owners.size < lane.capacity) {
    const turn = lane.queue.shift()!;
    turn.signal.removeEventListener('abort', turn.abort);
    if (turn.signal.aborted) { turn.reject(turn.signal.reason ?? new Error('Cancelled.')); continue; }
    lane.owners.add(turn.jobId);
    turn.resolve();
  }
  if (!lane.handles.size) jobLanes.delete(key);
}

/**
 * A job that would queue behind a job of its own parent (or the parent's parent). The parent is waiting for it, so
 * neither would ever move: the job fails at once instead of waiting forever.
 */
export class LaneHeldByAncestorError extends Error {
  constructor() {
    super('This helper needs the gateway, but the run that started it is holding the gateway while it waits for this helper. KAI stopped the helper instead of letting both wait forever.');
    this.name = 'LaneHeldByAncestorError';
  }
}

/** The conversation a job id belongs to: job ids are `<conversation id>:<random>`. */
function conversationOfJob(jobId: string): string {
  const at = jobId.lastIndexOf(':');
  return at > 0 ? jobId.slice(0, at) : jobId;
}

function waitForJobTurn(key: string, lane: JobLaneState, jobId: string, signal: AbortSignal, onWaiting: () => void, ancestors: readonly string[] = []): Promise<void> {
  if (signal.aborted) return Promise.reject(signal.reason ?? new Error('Cancelled.'));
  if (lane.owners.size < lane.capacity && !lane.queue.length) { lane.owners.add(jobId); return Promise.resolve(); }
  // Only hopeless when every place is taken by a run that is waiting for this one.
  if ([...lane.owners].every((owner) => ancestors.includes(conversationOfJob(owner)))) return Promise.reject(new LaneHeldByAncestorError());
  onWaiting();
  return new Promise<void>((resolve, reject) => {
    const turn: JobTurn = {
      jobId, signal, resolve, reject,
      abort: () => {
        const index = lane.queue.indexOf(turn);
        if (index >= 0) lane.queue.splice(index, 1);
        reject(signal.reason ?? new Error('Cancelled.'));
      },
    };
    lane.queue.push(turn);
    signal.addEventListener('abort', turn.abort, { once: true });
  });
}

/**
 * `ancestors` are the conversation ids of the runs that started this job, nearest first. A lane one of them holds is
 * never waited for: see LaneHeldByAncestorError.
 */
export async function acquireJobLane(key: string, jobId: string, signal: AbortSignal, onWaiting: () => void, ancestors: readonly string[] = [], capacity = 1): Promise<JobLane> {
  if (signal.aborted) throw signal.reason ?? new Error('Cancelled.');
  let lane = jobLanes.get(key);
  if (!lane) { lane = { owners: new Set(), capacity, queue: [], handles: new Map() }; jobLanes.set(key, lane); }
  const state = lane;
  state.capacity = capacity;
  const known = state.handles.get(jobId);
  if (known) { if (!state.owners.has(jobId)) await waitForJobTurn(key, state, jobId, signal, onWaiting, ancestors); return known; }
  let finished = false;
  const handle: JobLane = {
    hold: () => { let released = false; return () => { released = true; void released; }; },
    pause: () => { if (!finished && state.owners.has(jobId)) nextJobTurn(key, state, jobId); },
    resume: (nextSignal, nextOnWaiting) => {
      if (finished) return Promise.reject(new Error('Job lane is finished.'));
      if (state.owners.has(jobId)) return Promise.resolve();
      return waitForJobTurn(key, state, jobId, nextSignal, nextOnWaiting);
    },
    finish: () => {
      if (finished) return;
      finished = true;
      state.handles.delete(jobId);
      for (const turn of [...state.queue]) if (turn.jobId === jobId) { state.queue.splice(state.queue.indexOf(turn), 1); turn.signal.removeEventListener('abort', turn.abort); turn.reject(new Error('Job lane is finished.')); }
      if (state.owners.has(jobId)) nextJobTurn(key, state, jobId);
      else if (!state.handles.size && !state.owners.size && !state.queue.length) jobLanes.delete(key);
    },
  };
  state.handles.set(jobId, handle);
  try {
    await waitForJobTurn(key, state, jobId, signal, onWaiting, ancestors);
  } catch (error) {
    state.handles.delete(jobId);
    if (!state.handles.size && !state.owners.size && !state.queue.length) jobLanes.delete(key);
    throw error;
  }
  return handle;
}
