import { useState, type ReactNode } from 'react';
import type { TaskQueue, TaskQueueTask } from '@kai/contracts';
import { Textarea } from 'flowbite-react';
import { Check, Circle, CircleAlert, ExternalLink, ListChecks, LoaderCircle, Plus, Trash2 } from 'lucide-react';
import { UiButton } from './UiButton';
import { UiTextInput } from './UiTextInput';

type Editable = 'title' | 'instructions' | 'allowedFiles' | 'checkCommand';

/** A saved task needs a title and instructions; an unfinished one is kept on screen until it has both. */
export const incompleteTask = (task: TaskQueueTask): boolean => !task.title.trim() || !task.instructions.trim() || !task.checkCommand.trim();

export function TaskQueuePanel({ queue, onChange, onApprove, onStop, onOpenTask, busy = false }: {
  queue: TaskQueue;
  onChange: (queue: TaskQueue) => void;
  onApprove: () => void;
  onStop: () => void;
  onOpenTask?: (conversationId: string) => void;
  busy?: boolean;
}): ReactNode {
  const [openTask, setOpenTask] = useState<string | null>(null);
  const active = queue.state === 'running';
  const passed = queue.tasks.filter((task) => task.state === 'passed').length;
  const draft = (tasks: TaskQueueTask[]): void => onChange({ ...queue, state: 'draft', currentTaskId: null, tasks });
  const update = (id: string, field: Editable, value: string): void => draft(queue.tasks.map((task) => task.id !== id ? task : {
    ...task,
    [field]: field === 'allowedFiles' ? value.split('\n') : value,
    state: 'pending',
    reason: null,
  }));
  const unfinished = queue.tasks.filter(incompleteTask).length;

  return <section className="lead-builder-task task-queue-panel" aria-label="Task queue">
    <strong><ListChecks size={14} /> Task queue · {passed} of {queue.tasks.length} passed</strong>
    {queue.tasks.map((task, index) => <details key={task.id} open={openTask === task.id} onToggle={(event) => { const open = event.currentTarget.open; setOpenTask((current) => (open ? task.id : current === task.id ? null : current)); }}>
      <summary>
        {task.state === 'passed' ? <Check size={13} /> : task.state === 'running' ? <LoaderCircle size={13} className="spin" /> : task.state === 'parked' ? <CircleAlert size={13} /> : <Circle size={13} />}
        {' '}{index + 1}. {task.title || 'Untitled task'}{task.checkCommand.trim() ? '' : ' · needs a check'}
      </summary>
      <label>Title<UiTextInput value={task.title} disabled={active} onChange={(event) => update(task.id, 'title', event.target.value)} /></label>
      <label>Instructions<Textarea rows={4} value={task.instructions} disabled={active} onChange={(event) => update(task.id, 'instructions', event.target.value)} /></label>
      <label>Files it may change, one per line<Textarea rows={2} value={task.allowedFiles.join('\n')} disabled={active} onChange={(event) => update(task.id, 'allowedFiles', event.target.value)} /></label>
      <label>Check command<UiTextInput value={task.checkCommand} disabled={active} placeholder="Required before approval" onChange={(event) => update(task.id, 'checkCommand', event.target.value)} /></label>
      {task.conversationId && onOpenTask && <UiButton type="button" className="link-button" onClick={() => onOpenTask(task.conversationId!)}><ExternalLink size={13} /> Open its conversation</UiButton>}
      {!active && <UiButton type="button" className="link-button" disabled={queue.tasks.length === 1} onClick={() => draft(queue.tasks.filter((item) => item.id !== task.id))}><Trash2 size={13} /> Remove task</UiButton>}
    </details>)}
    {queue.tasks.filter((task) => task.reason).map((task) => <p key={task.id} role="status">{task.title}: {task.reason}</p>)}
    <div className="lead-idea-actions">
      {active
        ? <UiButton type="button" className="secondary-button" disabled={busy} onClick={onStop}>Stop queue</UiButton>
        : <>
          {queue.state !== 'finished' && <UiButton type="button" className="primary-button" disabled={busy || unfinished > 0} onClick={onApprove}>{queue.state === 'parked' || queue.state === 'paused' ? 'Approve and continue' : 'Approve and start'}</UiButton>}
          <UiButton type="button" className="link-button" disabled={busy} onClick={() => { const id = `task_${globalThis.crypto.randomUUID()}`; setOpenTask(id); draft([...queue.tasks, { id, title: '', instructions: '', allowedFiles: [], checkCommand: '', state: 'pending', reason: null, conversationId: null }]); }}><Plus size={13} /> Add task</UiButton>
        </>}
    </div>
    {!active && unfinished > 0 && <small>{unfinished === 1 ? '1 task needs' : `${unfinished} tasks need`} a title, instructions and a check command before approval.</small>}
  </section>;
}
