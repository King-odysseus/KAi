import { useEffect, useState, type ReactNode } from 'react';
import { ThumbsDown, ThumbsUp } from 'lucide-react';
import { UiButton } from './UiButton';
import { UiTextInput } from './UiTextInput';

/** What the person chose this session, so a mark is still shown after looking at another conversation. */
const chosen = new Map<string, boolean>();
const MESSAGE_SHOWN_MS = 12_000;
const SENDING = 'Sending…';

/** Thumbs up or down on a finished answer from the person's own gateway. Never blocks, and never asks twice. */
export function GatewayFeedback({ requestId }: { requestId: string }): ReactNode {
  const [good, setGood] = useState(() => chosen.get(requestId));
  const [noting, setNoting] = useState(false);
  const [note, setNote] = useState('');
  /** What came of the last click. Every click ends in words, so none looks ignored. */
  const [said, setSaid] = useState('');

  useEffect(() => {
    if (!said || said === SENDING) return;
    const timer = window.setTimeout(() => setSaid(''), MESSAGE_SHOWN_MS);
    return () => window.clearTimeout(timer);
  }, [said]);

  const send = (value: boolean, text?: string): void => {
    setSaid(SENDING);
    void window.kaiDesktop.gatewayFeedback({ requestId, good: value, ...(text ? { note: text } : {}) }).then((response) => {
      if (!response.ok) {
        setSaid('Not saved: KAi could not send it.');
        return;
      }
      if (response.data.state !== 'recorded') {
        setSaid(response.data.state === 'refused' ? response.data.message : response.data.reason);
        return;
      }
      const recorded = response.data.outcome === 'good';
      chosen.set(requestId, recorded);
      setGood(recorded);
      setNoting(!recorded && !text);
      setSaid(recorded ? 'Saved as good.' : 'Saved as bad.');
    }).catch(() => setSaid('Not saved: KAi could not send it.'));
  };

  return (
    <div className="gateway-feedback">
      <UiButton type="button" className="message-action" title="Good" aria-label="Good answer" aria-pressed={good === true} onClick={() => send(true)}><ThumbsUp size={12} /></UiButton>
      <UiButton type="button" className="message-action" title="Bad" aria-label="Bad answer" aria-pressed={good === false} onClick={() => send(false)}><ThumbsDown size={12} /></UiButton>
      {noting && (
        <form onSubmit={(event) => { event.preventDefault(); setNoting(false); if (note.trim()) send(false, note.trim()); }}>
          <UiTextInput aria-label="What was wrong (optional)" placeholder="What was wrong? (optional, Enter to send)" maxLength={300} value={note} onChange={(event) => setNote(event.currentTarget.value)} />
        </form>
      )}
      {said && <small role="status">{said}</small>}
    </div>
  );
}
