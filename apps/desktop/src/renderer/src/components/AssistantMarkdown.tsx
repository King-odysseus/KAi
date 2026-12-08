import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronRight, Loader2 } from 'lucide-react';
import { Markdown } from './Markdown';
import { readableMarkers } from '../readable-markers';

/**
 * How KAI's reply reads everywhere the person sees a model answer: Workspace, Lead chat, Build with me, Studio chats,
 * Crew chat. The marker-and-JSON closings the Architect, the Implementer and Auto use (<<KAI_BRIEF>> and the rest) are
 * rewritten as a short readable section before the Markdown renderer sees them.
 */
export function AssistantMarkdown({ text, onOpenFile }: { text: string; onOpenFile?: (path: string) => void }): ReactNode {
  return <Markdown text={readableMarkers(text)} onOpenFile={onOpenFile} />;
}

/**
 * What the model is thinking, kept for the whole run and after it, folded away like a Claude Code thinking block.
 *
 * It used to be deleted the moment the model acted or answered, which left no trace of how it reached the answer.
 * Now the reasoning stays: open while the run is still thinking, collapsed once it stops, and the person can reopen
 * it to trace the steps. The body scrolls rather than being cut to a fixed tail.
 */
export function ThinkingBox({ text, label = 'Thinking', live = false, role }: { text: string; label?: string; live?: boolean; /** Who is thinking, such as "Architect · deepseek-v4-pro", when more than one role can. */ role?: string }): ReactNode {
  const [open, setOpen] = useState(live);
  const bodyRef = useRef<HTMLParagraphElement>(null);
  /** Following the newest text, until the person scrolls up to read earlier reasoning; back at the bottom, it follows again. */
  const following = useRef(true);
  // A finished run closes the box, so the transcript keeps its shape; the text is still there, one click away.
  useEffect(() => { if (!live) setOpen(false); }, [live]);
  useEffect(() => {
    const body = bodyRef.current;
    if (body && open && following.current) body.scrollTop = body.scrollHeight;
  }, [text, open]);
  if (!text.trim()) return null;
  return (
    <details
      className={`assistant-thinking${live ? ' live' : ''}`}
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="assistant-thinking-head">
        <ChevronRight size={12} className="assistant-thinking-chevron" aria-hidden="true" />
        {live ? <Loader2 className="spin" size={12} /> : null}
        <span>{live ? label : 'Thought it through'}</span>
        {role && <span className="assistant-role-tag">{role}</span>}
      </summary>
      <p
        ref={bodyRef}
        className="assistant-thinking-body"
        onScroll={(event) => {
          const body = event.currentTarget;
          following.current = body.scrollHeight - body.scrollTop - body.clientHeight < 24;
        }}
      >{text}</p>
    </details>
  );
}
