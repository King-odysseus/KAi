import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { ConversationRecord } from '@kai/contracts';
import { ArrowLeft, ExternalLink, LoaderCircle } from 'lucide-react';
import { unwrap } from '../types';
import { UiButton } from './UiButton';
import { BuildTaskSummary } from './BuildTaskSummary';
import { activityLine } from './use-run-activity';

const REFRESH_MS = 1_500;
const KEPT_STEPS = 60;

/**
 * One build task's work, shown inside Build with me: what the agent has said and each step it takes as it takes it.
 * It reads the task's conversation; it never opens the workspace and sends nothing to the agent.
 */
export function BuildTaskWatch({ conversationId, title, running, decisions = [], onBack, onOpenInWorkspace }: {
  conversationId: string;
  title: string;
  running: boolean;
  /** What KAI decided for the person during this task, such as allowing a file the list missed. */
  decisions?: string[];
  onBack: () => void;
  onOpenInWorkspace: (id: string) => void;
}): ReactNode {
  const [record, setRecord] = useState<ConversationRecord | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [steps, setSteps] = useState<string[]>([]);
  const end = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let current = true;
    setRecord(null);
    setFailed(null);
    setSteps([]);
    const load = (): void => {
      void window.kaiDesktop.getConversation(conversationId).then(unwrap).then((next) => { if (current) setRecord(next); })
        .catch((error: unknown) => { if (current) setFailed(error instanceof Error ? error.message : String(error)); });
    };
    load();
    const timer = running ? window.setInterval(load, REFRESH_MS) : undefined;
    const off = window.kaiDesktop.onAgentEvent?.(({ conversationId: id, event }) => {
      if (id !== conversationId) return;
      const line = activityLine(event);
      if (line) setSteps((kept) => [...kept, line].slice(-KEPT_STEPS));
    });
    return () => { current = false; if (timer) window.clearInterval(timer); off?.(); };
  }, [conversationId, running]);

  const turns = record?.turns ?? [];
  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }); }, [turns.length, steps.length, turns.at(-1)?.text.length]);

  return <div className="bwm-watch">
    <div className="bwm-watch-bar">
      <UiButton type="button" className="secondary-button compact" onClick={onBack}><ArrowLeft size={13} /> Back to the build</UiButton>
      <strong>{title}</strong>
      {running && <span className="bwm-watch-live"><LoaderCircle size={13} className="spin" /> Working</span>}
      <UiButton type="button" className="link-button" onClick={() => onOpenInWorkspace(conversationId)} title="Open this conversation in the workspace instead."><ExternalLink size={13} /> Workspace</UiButton>
    </div>
    {failed && <div className="bwm-card bwm-attention" role="alert">{failed}</div>}
    {!record && !failed && <p className="bwm-empty">Loading…</p>}
    {record && <BuildTaskSummary record={record} />}
    {turns.filter((turn) => turn.text.trim()).map((turn) => <div key={turn.id} className={`bwm-message ${turn.role === 'user' ? 'you' : 'planner'}`}>
      <small>{turn.role === 'user' ? 'Task' : 'Agent'}</small>
      <p className="bwm-watch-text">{turn.text}</p>
    </div>)}
    {decisions.length > 0 && <ul className="bwm-watch-decisions" aria-label="Decided for you">
      {decisions.map((line, index) => <li key={`${index}-${line}`}><strong>Decided for you:</strong> {line}</li>)}
    </ul>}
    {running && steps.length > 0 && <ul className="bwm-watch-steps" aria-label="What it is doing">
      {steps.map((line, index) => <li key={`${index}-${line}`}>{line}</li>)}
    </ul>}
    <div ref={end} />
  </div>;
}
