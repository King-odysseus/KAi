import { useRef, useState, type ReactNode } from 'react';
import { LoaderCircle, Play, Sparkles } from 'lucide-react';
import type { CrewLeadTurn } from '@kai/contracts';
import { unwrap } from '../types';
import { AssistantMarkdown } from './AssistantMarkdown';
import { PromptWandButton, usePromptWand } from './PromptWand';
import { Composer, ComposerInput, ComposerSend, ComposerToolbar } from './ui/Composer';
import { UiButton } from './UiButton';

/**
 * Talk to the Lead before a crew exists, to flesh out what to build. Each message carries the last few turns, so the
 * Lead reads it as a conversation. When the Lead says it has enough, a brief appears with a button to start the crew.
 */
export function CrewLeadChat({ projectId, busy, onHandOff }: {
  projectId: string;
  /** The screen is working (a crew is being started), so the composer and hand-off are disabled. */
  busy: boolean;
  /** Start the crew from the brief the Lead wrote. */
  onHandOff: (goal: string) => void;
}): ReactNode {
  const [turns, setTurns] = useState<CrewLeadTurn[]>([]);
  const [message, setMessage] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [goal, setGoal] = useState('');
  const bodyRef = useRef<HTMLDivElement>(null);
  const wand = usePromptWand(message, setMessage, projectId);

  const send = async (): Promise<void> => {
    const text = message.trim();
    if (!text || sending) return;
    setError(null);
    setNote(null);
    const history = turns.slice(-16);
    const withUser: CrewLeadTurn[] = [...turns, { role: 'user', text }];
    setTurns(withUser);
    setMessage('');
    setSending(true);
    try {
      const reply = unwrap(await window.kaiDesktop.crewLeadChat(projectId, text, history));
      setTurns([...withUser, { role: 'assistant', text: reply.reply }]);
      if (reply.ready && reply.goal.trim()) setGoal(reply.goal.trim());
      if (reply.note) setNote(reply.reply);
      requestAnimationFrame(() => { bodyRef.current?.scrollTo({ top: bodyRef.current.scrollHeight }); });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
      // Drop the optimistic user turn back into the box so nothing is lost.
      setTurns(turns);
      setMessage(text);
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="crew-lead-chat">
      <div className="crew-lead-chat-body" ref={bodyRef}>
        {turns.length === 0 && !note && (
          <div className="crew-lead-chat-intro">
            <Sparkles size={16} />
            <div>
              <strong>Talk it through with the Lead first</strong>
              <p>Say what you want to build. The Lead asks a few questions, and when there is enough it writes a brief you can hand straight to the crew.</p>
            </div>
          </div>
        )}
        {turns.map((turn, index) => (
          <div key={index} className={`crew-lead-turn ${turn.role}`}>
            {turn.role === 'assistant' ? <AssistantMarkdown text={turn.text} /> : <p>{turn.text}</p>}
          </div>
        ))}
        {sending && <div className="crew-lead-turn assistant pending"><LoaderCircle size={14} className="spin" /><span>The Lead is thinking…</span></div>}
        {note && <p className="crew-lead-note" role="status">{note}</p>}
        {error && <p className="crew-lead-error" role="alert">{error}</p>}
        {wand.error && <p className="crew-lead-error" role="alert">{wand.error}</p>}
      </div>

      {goal && (
        <section className="crew-lead-brief" aria-label="Brief for the crew">
          <h2>The Lead's brief</h2>
          <p>{goal}</p>
          <div className="crew-lead-brief-actions">
            <UiButton type="button" className="primary-button" disabled={busy} onClick={() => onHandOff(goal)}><Play size={14} /><span>Hand this to the crew</span></UiButton>
          </div>
        </section>
      )}

      <form className="crew-lead-compose" onSubmit={(event) => { event.preventDefault(); void send(); }}>
        <Composer>
          <ComposerInput
            rows={1}
            aria-label="Message the Lead"
            placeholder="Say what you want to build, or answer the Lead…"
            value={message}
            disabled={sending || busy || wand.enhancing}
            onChange={(event) => setMessage(event.target.value)}
            onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void send(); } }}
          />
          <ComposerToolbar actions={<>
            <PromptWandButton wand={wand} disabled={sending || busy} />
            <ComposerSend submit label="Send" sending={sending} disabled={sending || busy || wand.enhancing || !message.trim()} />
          </>} />
        </Composer>
      </form>
    </div>
  );
}
