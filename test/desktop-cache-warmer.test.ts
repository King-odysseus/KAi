import { describe, expect, it } from 'vitest';
import { CacheWarmer, WARM_EVERY_MS, WARM_FOR_MS } from '../apps/desktop/src/main/cache-warmer';
import { tryAcquireGatewayLane } from '../apps/desktop/src/main/gateway-lane';

function harness(options: { enabled?: boolean; busy?: () => boolean } = {}) {
  let now = 0;
  const timers: Array<{ at: number; work: () => void; done: boolean }> = [];
  const warmer = new CacheWarmer({
    enabled: async () => options.enabled ?? true,
    busy: options.busy ?? (() => false),
    now: () => now,
    schedule: (work, ms) => { const timer = { at: now + ms, work, done: false }; timers.push(timer); return timer as never; },
    cancel: (timer) => { (timer as unknown as { done: boolean }).done = true; },
  });
  const advance = async (ms: number) => {
    now += ms;
    for (const timer of timers.filter((candidate) => !candidate.done && candidate.at <= now)) { timer.done = true; timer.work(); }
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
  return { warmer, advance };
}

describe('keeping the gateway cache warm', () => {
  it('warms once per interval, and stops half an hour after the conversation was last used', async () => {
    const { warmer, advance } = harness();
    let sent = 0;
    warmer.remember('chat', async () => { sent += 1; });
    await advance(WARM_EVERY_MS - 1);
    expect(sent).toBe(0);
    await advance(1);
    expect(sent).toBe(1);
    for (let elapsed = WARM_EVERY_MS; elapsed < WARM_FOR_MS + WARM_EVERY_MS; elapsed += WARM_EVERY_MS) await advance(WARM_EVERY_MS);
    expect(sent).toBe(Math.floor((WARM_FOR_MS - 1) / WARM_EVERY_MS));
    expect(warmer.size).toBe(0);
  });

  it('skips a warm while a run is going, or when the setting is off', async () => {
    let busy = true;
    const running = harness({ busy: () => busy });
    let sent = 0;
    running.warmer.remember('chat', async () => { sent += 1; });
    await running.advance(WARM_EVERY_MS);
    expect(sent).toBe(0);
    busy = false;
    await running.advance(WARM_EVERY_MS);
    expect(sent).toBe(1);
    const off = harness({ enabled: false });
    off.warmer.remember('chat', async () => { sent += 1; });
    await off.advance(WARM_EVERY_MS);
    expect(sent).toBe(1);
  });

  it('restarts the half hour on each new request, and forgets a conversation when told', async () => {
    const { warmer, advance } = harness();
    let sent = 0;
    warmer.remember('chat', async () => { sent += 1; });
    await advance(WARM_EVERY_MS);
    warmer.remember('chat', async () => { sent += 10; });
    await advance(WARM_EVERY_MS);
    expect(sent).toBe(11);
    warmer.forget('chat');
    await advance(WARM_EVERY_MS);
    expect(sent).toBe(11);
  });

  it('gives way on the gateway: a taken lane is not waited for', () => {
    const release = tryAcquireGatewayLane('warm-test');
    expect(release).not.toBeNull();
    expect(tryAcquireGatewayLane('warm-test')).toBeNull();
    release!();
    const again = tryAcquireGatewayLane('warm-test');
    expect(again).not.toBeNull();
    again!();
  });
});
