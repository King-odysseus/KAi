import { describe, expect, it } from 'vitest';
import { LaneHeldByAncestorError, acquireGatewayLane, acquireJobLane, gatewayCapacity, holdGatewayLane } from '../apps/desktop/src/main/gateway-lane';

const wait = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe('gateway model lane', () => {
  it('runs one request at a time and preserves FIFO order', async () => {
    const first = await acquireGatewayLane('m', new AbortController().signal, () => undefined);
    const order: number[] = [];
    const secondPromise = acquireGatewayLane('m', new AbortController().signal, () => undefined).then((release) => { order.push(2); return release; });
    const thirdPromise = acquireGatewayLane('m', new AbortController().signal, () => undefined).then((release) => { order.push(3); return release; });
    first();
    const second = await secondPromise;
    expect(order).toEqual([2]);
    second();
    const third = await thirdPromise;
    expect(order).toEqual([2, 3]);
    third();
  });

  it('does not block another model or cloud work (cloud does not use the lane)', async () => {
    const release = await acquireGatewayLane('model-a', new AbortController().signal, () => undefined);
    let independent = false;
    const other = await acquireGatewayLane('model-b', new AbortController().signal, () => undefined);
    independent = true;
    expect(independent).toBe(true);
    other(); release();
  });

  it('cancels a waiter without granting it a slot', async () => {
    const release = await acquireGatewayLane('m', new AbortController().signal, () => undefined);
    const controller = new AbortController();
    const waiting = acquireGatewayLane('m', controller.signal, () => undefined);
    controller.abort(new Error('cancelled'));
    await expect(waiting).rejects.toThrow('cancelled');
    release();
  });

  it('releases an abandoned response only after its body is cancelled', async () => {
    const release = await acquireGatewayLane('m', new AbortController().signal, () => undefined);
    const response = new Response(new ReadableStream<Uint8Array>({ cancel() { /* connection close */ } }));
    const held = holdGatewayLane(response, release);
    let acquired = false;
    const next = acquireGatewayLane('m', new AbortController().signal, () => undefined).then((done) => { acquired = true; return done; });
    await wait();
    expect(acquired).toBe(false);
    await held.body!.cancel();
    const nextRelease = await next;
    expect(acquired).toBe(true);
    nextRelease();
  });
});

describe('a gateway the person says takes several at once', () => {
  it('lets that many requests run together and queues the next one', async () => {
    const signal = new AbortController().signal;
    const first = await acquireGatewayLane('two', signal, () => undefined, 2);
    const second = await acquireGatewayLane('two', signal, () => undefined, 2);
    let third = false;
    const waiting = acquireGatewayLane('two', signal, () => undefined, 2).then((release) => { third = true; return release; });
    await wait();
    expect(third).toBe(false);
    first();
    const release = await waiting;
    expect(third).toBe(true);
    second(); release();
  });

  it('lets that many jobs share it, and refuses a helper only when its own parents fill every place', async () => {
    const signal = new AbortController().signal;
    const nothing = (): void => undefined;
    const main = await acquireJobLane('jobs', 'main:1', signal, nothing, [], 2);
    const other = await acquireJobLane('jobs', 'other:1', signal, nothing, [], 2);
    main.pause();
    const helper = await acquireJobLane('jobs', 'sub_main_a:1', signal, nothing, ['main'], 2);
    other.finish();
    const second = await acquireJobLane('jobs', 'sub_main_b:1', signal, nothing, ['main'], 2);
    await expect(acquireJobLane('jobs', 'sub_sub_main_a_c:1', signal, nothing, ['sub_main_a', 'sub_main_b'], 2)).rejects.toBeInstanceOf(LaneHeldByAncestorError);
    helper.finish(); second.finish(); main.finish();
  });

  it('is one at a time unless helpers are allowed there', () => {
    expect(gatewayCapacity(undefined)).toBe(1);
    expect(gatewayCapacity({ gatewayNoHelpers: true, gatewayParallel: 8 })).toBe(1);
    expect(gatewayCapacity({ gatewayNoHelpers: false, gatewayParallel: 8 })).toBe(8);
  });
});

describe('a caller that stops reading at [DONE]', () => {
  it('cancels the body so the lane is released and the next request is not left waiting', async () => {
    const { readSseEvents } = await import('../apps/desktop/src/main/direct-provider-runtime');
    const { acquireGatewayLane, holdGatewayLane } = await import('../apps/desktop/src/main/gateway-lane');
    const key = 'http://gateway.example/v1\ngateway/coding';
    const controller = new AbortController();
    const first = await acquireGatewayLane(key, controller.signal, () => undefined);
    const encoder = new TextEncoder();
    // The server keeps the connection open after [DONE], as a real one may.
    const upstream = new ReadableStream<Uint8Array>({ start(stream) { stream.enqueue(encoder.encode('data: {"x":1}\n\ndata: [DONE]\n\n')); } });
    const held = holdGatewayLane(new Response(upstream), first);
    let next = false;
    const second = acquireGatewayLane(key, controller.signal, () => undefined).then((release) => { next = true; release(); });
    for await (const event of readSseEvents(held.body!)) { if (event.data === '[DONE]') break; }
    await second;
    expect(next).toBe(true);
  });
});
