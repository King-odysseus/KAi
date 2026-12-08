import { type ReactNode } from 'react';
import { Loader2 } from 'lucide-react';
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
 * A live preview of what the model is thinking, while it has not yet acted or answered. The same wherever it is shown
 * (Workspace, Lead chat). Gone as soon as text or a tool arrives.
 */
export function ThinkingBox({ text, label = 'Thinking' }: { text: string; label?: string }): ReactNode {
  if (!text.trim()) return null;
  return (
    <section className="assistant-thinking" aria-label={`KAI is ${label.toLowerCase()}`}>
      <div className="assistant-thinking-head"><Loader2 className="spin" size={12} /><span>{label}</span></div>
      <p className="assistant-thinking-body">{text.slice(-700)}</p>
    </section>
  );
}
