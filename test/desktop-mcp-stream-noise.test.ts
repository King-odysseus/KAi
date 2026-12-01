import { describe, expect, it } from 'vitest';
import { isExpectedSseDisconnect } from '../apps/desktop/src/main/mcp-runtime';

describe('expected HTTP stream disconnects', () => {
  it('is quiet about a quiet stream being cut, in the words the SDK uses', () => {
    // The SDK builds exactly this, with no cause attached.
    expect(isExpectedSseDisconnect(new Error(`SSE stream disconnected: ${new TypeError('terminated')}`))).toBe(true);
  });

  it('still reports every other failure', () => {
    expect(isExpectedSseDisconnect(new Error('Failed to reconnect SSE stream: fetch failed'))).toBe(false);
    expect(isExpectedSseDisconnect(new Error('Maximum reconnection attempts (2) exceeded.'))).toBe(false);
    expect(isExpectedSseDisconnect(new Error('SSE stream disconnected: TypeError: other side closed'))).toBe(false);
  });
});
