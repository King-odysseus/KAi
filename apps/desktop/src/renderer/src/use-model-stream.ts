import { useCallback, useEffect, useRef, useState } from 'react';

export interface ModelStreamState {
  /** The reply's words so far. */
  text: string;
  /** The model's reasoning so far, when the provider sends it. */
  thinking: string;
  /** Forgets both, at the start of a turn. */
  clear(): void;
  /** What has arrived right now, readable from an async function that started before the last render. */
  latest(): { text: string; thinking: string };
}

/**
 * What a one-shot chat request is writing while it writes it, for the chat named by `scope`. The Workspace streams
 * through agent events; the Studio chat, Build with me and the Crew chat make one structured request instead, and the
 * main process reports its progress on this channel.
 */
export function useModelStream(scope: string | null): ModelStreamState {
  const [state, setState] = useState({ text: '', thinking: '' });
  const ref = useRef(state);
  ref.current = state;
  useEffect(() => {
    if (!scope) return undefined;
    return window.kaiDesktop.onModelStream((event) => {
      if (event.scope !== scope) return;
      if (event.kind === 'reset') setState((current) => ({ ...current, text: '' }));
      else if (event.kind === 'text') setState((current) => current.text === event.text ? current : { ...current, text: event.text });
      else setState((current) => ({ ...current, thinking: (current.thinking + event.text).slice(-40_000) }));
    });
  }, [scope]);
  const clear = useCallback(() => setState({ text: '', thinking: '' }), []);
  const latest = useCallback(() => ref.current, []);
  return { text: state.text, thinking: state.thinking, clear, latest };
}
