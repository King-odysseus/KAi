/** FIFO serialization for requests sent to the same own-hardware model. */
interface Waiter { resolve: (release: () => void) => void; reject: (error: unknown) => void; signal: AbortSignal; abort: () => void; }
const lanes = new Map<string, { active: boolean; queue: Waiter[] }>();

export function gatewayModelKey(baseUrl: string, model: string): string {
  return `${baseUrl.trim().replace(/\/+$/, '').toLowerCase()}\n${model.trim()}`;
}

export function acquireGatewayLane(key: string, signal: AbortSignal, onWaiting: () => void): Promise<() => void> {
  if (signal.aborted) return Promise.reject(signal.reason ?? new Error('Cancelled.'));
  const lane = lanes.get(key) ?? { active: false, queue: [] };
  lanes.set(key, lane);
  if (!lane.active) {
    lane.active = true;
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

function makeRelease(key: string, lane: { active: boolean; queue: Waiter[] }): () => void {
  let released = false;
  return () => {
    if (released) return;
    released = true;
    while (lane.queue.length) {
      const next = lane.queue.shift()!;
      next.signal.removeEventListener('abort', next.abort);
      if (next.signal.aborted) { next.reject(next.signal.reason ?? new Error('Cancelled.')); continue; }
      next.resolve(makeRelease(key, lane));
      return;
    }
    lane.active = false;
    lanes.delete(key);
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
