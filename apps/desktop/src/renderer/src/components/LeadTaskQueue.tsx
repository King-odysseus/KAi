import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { ConversationRecord, IpcResponse, TaskQueue, TaskQueueSettings } from '@kai/contracts';
import { ListChecks } from 'lucide-react';
import { draftFromLead, tidyQueue } from './lead-task-queue';
import { TaskQueuePanel } from './TaskQueuePanel';
import { UiButton } from './UiButton';

const REFRESH_MS = 2_000;

function value<T>(response: IpcResponse<T>): T {
  if (!response.ok) throw new Error(response.error.message);
  return response.data;
}

/**
 * The Lead chat's task queue: offered when the Lead has laid out steps, kept by the main process, and approved with
 * whichever model the composer has chosen at that moment.
 */
export function LeadTaskQueue({ projectId, conversation, settings, onOpenTask }: {
  projectId: string;
  conversation: ConversationRecord;
  settings: TaskQueueSettings;
  onOpenTask?: (conversationId: string) => void;
}): ReactNode {
  const [queue, setQueue] = useState<TaskQueue | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** True while what is on screen has edits the main process has not been given. */
  const edited = useRef(false);

  useEffect(() => {
    let current = true;
    edited.current = false;
    setQueue(null);
    setError(null);
    void window.kaiDesktop?.readTaskQueue?.({ projectId, sourceConversationId: conversation.id })
      .then((response) => { if (current && response.ok && !edited.current) setQueue(response.data); });
    return () => { current = false; };
  }, [projectId, conversation.id]);

  const running = queue?.state === 'running';
  useEffect(() => {
    if (!running) return undefined;
    let current = true;
    const timer = window.setInterval(() => {
      void window.kaiDesktop.readTaskQueue({ projectId, sourceConversationId: conversation.id })
        .then((response) => { if (current && response.ok) setQueue(response.data); });
    }, REFRESH_MS);
    return () => { current = false; window.clearInterval(timer); };
  }, [running, projectId, conversation.id]);

  const act = async (work: () => Promise<void>): Promise<void> => {
    setBusy(true);
    setError(null);
    try { await work(); } catch (caught) { setError(caught instanceof Error ? caught.message : String(caught)); } finally { setBusy(false); }
  };

  const draft = draftFromLead({ projectId, conversation, settings });
  const makeFromPlan = (label: string): ReactNode => draft && <UiButton type="button" className="link-button" disabled={busy} onClick={() => { edited.current = true; setError(null); setQueue(draft); }}><ListChecks size={13} /> {label}</UiButton>;

  if (!queue) return draft ? <div>{makeFromPlan(`Make a task queue from this plan (${draft.tasks.length})`)}</div> : null;

  const panel = <>
    <TaskQueuePanel
      queue={queue}
      busy={busy}
      onOpenTask={onOpenTask}
      onChange={(next) => { edited.current = true; setQueue(next); }}
      onApprove={() => void act(async () => {
        // The model is the one chosen now, when the person approves.
        const saved = value(await window.kaiDesktop.saveTaskQueue({ queue: tidyQueue({ ...queue, settings }) }));
        edited.current = false;
        setQueue(saved);
        setQueue(value(await window.kaiDesktop.approveTaskQueue({ queueId: saved.id })));
      })}
      onStop={() => void act(async () => { setQueue(value(await window.kaiDesktop.stopTaskQueue({ queueId: queue.id }))); })}
    />
    {queue.state === 'finished' && makeFromPlan('Make a new queue from the latest plan')}
    {error && <p className="lead-error" role="alert">{error}</p>}
  </>;
  return queue.state === 'finished' ? <details className="lead-context-used"><summary>Task queue finished</summary>{panel}</details> : <div>{panel}</div>;
}
