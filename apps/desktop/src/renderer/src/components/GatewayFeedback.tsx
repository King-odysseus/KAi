import { useEffect, useState, type ReactNode } from 'react';
import { ThumbsDown, ThumbsUp } from 'lucide-react';
import { UiButton } from './UiButton';
import { UiTextInput } from './UiTextInput';

/** What the person chose this session, so a mark is still shown after looking at another conversation. */
const chosen = new Map<string, boolean>();
const REFUSAL_SHOWN_MS = 8_000;

/** Thumbs up or down on a finished answer from the person's own gateway. Never blocks, and never asks twice. */
export function GatewayFeedback({ requestId }: { requestId: string }): ReactNode {
  const [good, setGood] = useState(() => chosen.get(requestId));
  const [noting, setNoting] = useState(false);
  const [note, setNote] = useState('');
  const [refused, setRefused] = useState('');

  useEffect(() => {
    if (!refused) return;
    const timer = window.setTimeout(() => setRefused(''), REFUSAL_SHOWN_MS);
    return () => window.clearTimeout(timer);
  }, [refused]);

  const send = (value: boolean, text?: string): void => {
    setRefused('');
    void window.kaiDesktop.gatewayFeedback({ requestId, good: value, ...(text ? { note: text } : {}) }).then((response) => {
      // A gateway that is not recording, or cannot be reached, is not something to report.
      if (!response.ok || response.data.state === 'ignored') return;
      if (response.data.state === 'refused') {
        setRefused(response.data.message);
        return;
      }
      const recorded = response.data.outcome === 'good';
      chosen.set(requestId, recorded);
      setGood(recorded);
      setNoting(!recorded && !text);
    }).catch(() => undefined);
  };

  return (
    <div className="gateway-feedback">
      <UiButton type="button" className="message-action" title="This answer was good" aria-label="Good answer" aria-pressed={good === true} onClick={() => send(true)}><ThumbsUp size={12} /></UiButton>
      <UiButton type="button" className="message-action" title="This answer was not good" aria-label="Bad answer" aria-pressed={good === false} onClick={() => send(false)}><ThumbsDown size={12} /></UiButton>
      {noting && (
        <form onSubmit={(event) => { event.preventDefault(); setNoting(false); if (note.trim()) send(false, note.trim()); }}>
          <UiTextInput aria-label="What was wrong (optional)" placeholder="What was wrong? (optional, Enter to send)" maxLength={300} value={note} onChange={(event) => setNote(event.currentTarget.value)} />
        </form>
      )}
      {refused && <small role="status">{refused}</small>}
    </div>
  );
}
