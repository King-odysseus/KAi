import { describe, expect, it } from 'vitest';
import { acquireJobLane } from '../apps/desktop/src/main/gateway-lane';

const idle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));
const acquire = (key: string, id: string, signal = new AbortController().signal) => acquireJobLane(key, id, signal, () => undefined);

describe('gateway job lane', () => {
  it('is re-entrant for the same job', async () => {
    const a = await acquire('reentrant', 'job-a');
    expect(await acquire('reentrant', 'job-a')).toBe(a);
    a.finish();
  });
  it('holds other jobs until finish', async () => {
    const a = await acquire('finish', 'a'); let entered = false;
    const b = acquire('finish', 'b').then((lane) => { entered = true; return lane; });
    await idle(); expect(entered).toBe(false);
    a.finish(); (await b).finish(); expect(entered).toBe(true);
  });
  it('pause lets the next job in', async () => {
    const a = await acquire('pause', 'a'); let entered = false;
    const b = acquire('pause', 'b').then((lane) => { entered = true; return lane; });
    a.pause(); expect(await b).toBeTruthy(); expect(entered).toBe(true); a.finish();
  });
  it('resume queues behind jobs that entered during pause', async () => {
    const a = await acquire('resume', 'a'); a.pause();
    const b = await acquire('resume', 'b'); let resumed = false;
    const resume = a.resume(new AbortController().signal, () => undefined).then(() => { resumed = true; });
    await idle(); expect(resumed).toBe(false);
    b.finish(); await resume; expect(resumed).toBe(true); a.finish();
  });
  it('rejects a waiting job when aborted', async () => {
    const a = await acquire('abort', 'a'); const controller = new AbortController();
    const b = acquire('abort', 'b', controller.signal); controller.abort(new Error('cancelled'));
    await expect(b).rejects.toThrow('cancelled'); a.finish();
  });
  it('finish is idempotent', async () => {
    const a = await acquire('idempotent', 'a'); let count = 0;
    const b = acquire('idempotent', 'b').then((lane) => { count++; return lane; });
    a.finish(); a.finish(); (await b).finish(); expect(count).toBe(1);
  });
  it('skips an aborted waiter', async () => {
    const a = await acquire('skip', 'a'); const c = new AbortController();
    const b = acquire('skip', 'b', c.signal); const d = acquire('skip', 'd');
    c.abort(new Error('gone')); await expect(b).rejects.toThrow('gone'); a.finish(); (await d).finish();
  });
});
