import { CheckCircle2, CircleHelp, Loader2, PenLine, Square, Undo2, XCircle } from 'lucide-react';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { WRITER_WORKING, type CodeWriterStatus, type WriterCheck, type WriterTaskView } from '@kai/contracts';
import { unwrap } from '../types';
import { confirmDialog } from './AppDialog';
import { UiButton } from './UiButton';

export function useCodeWriterStatus(conversationId: string | null | undefined): [CodeWriterStatus | null, () => void] {
  const [status, setStatus] = useState<CodeWriterStatus | null>(null);
  const load = useCallback(() => {
    if (!conversationId) return;
    void window.kaiDesktop.codeWriterStatus(conversationId).then(unwrap)
      .then((next) => setStatus((current) => (next.conversationId === conversationId ? next : current))).catch(() => undefined);
  }, [conversationId]);
  useEffect(() => {
    setStatus(null);
    if (!conversationId) return undefined;
    load();
    return window.kaiDesktop.onCodeWriterChanged((changed) => { if (changed === conversationId) load(); });
  }, [conversationId, load]);
  return [status && status.conversationId === conversationId ? status : null, load];
}

const CHECK_WORDS: Record<WriterCheck['state'], string> = {
  passed: 'passed', failed: 'failed', 'already-failing': 'was failing before', 'too-slow': 'took too long',
};

export function taskFacts(task: WriterTaskView): string {
  const added = task.files.reduce((total, file) => total + file.added, 0);
  return [
    task.files.length ? `${added} line${added === 1 ? '' : 's'} in ${task.files.length} file${task.files.length === 1 ? '' : 's'}` : '',
    ...task.checks.map((check) => `${check.name} ${CHECK_WORDS[check.state]}`),
    task.selfFixes ? `fixed its own checks ${task.selfFixes === 1 ? 'once' : `${task.selfFixes} times`}` : '',
  ].filter(Boolean).join(' · ');
}

function StateIcon({ task }: { task: WriterTaskView }): ReactNode {
  if (task.state === 'needs-you') return <CircleHelp size={14} className="text-[var(--waiting)]" aria-hidden="true" />;
  if (WRITER_WORKING.has(task.state)) return <Loader2 size={14} className="spin text-[var(--accent)]" aria-hidden="true" />;
  if (task.state === 'done' && !task.checks.some((check) => check.state === 'failed')) return <CheckCircle2 size={14} className="text-[var(--mint)]" aria-hidden="true" />;
  if (task.state === 'undone') return <Undo2 size={14} className="text-[var(--text-dim)]" aria-hidden="true" />;
  return <XCircle size={14} className="text-[var(--failed)]" aria-hidden="true" />;
}

/**
 * Splits hand-offs by the request that asked for them: `before` is keyed by the next request, so a box is drawn just
 * above it, and `trailing` belongs to the newest request.
 */
export function groupWriterTasks(
  tasks: readonly WriterTaskView[],
  turns: ReadonlyArray<{ id: string; role: string; createdAt: string }>,
): { before: Map<string, WriterTaskView[]>; trailing: WriterTaskView[] } {
  const before = new Map<string, WriterTaskView[]>();
  const trailing: WriterTaskView[] = [];
  for (const task of tasks) {
    const next = turns.find((turn) => turn.role === 'user' && turn.createdAt > task.startedAt);
    if (next) before.set(next.id, [...(before.get(next.id) ?? []), task]);
    else trailing.push(task);
  }
  return { before, trailing };
}

/** What the code writer did for one request: live while it works, with Stop, and Undo for each piece afterwards. */
export function CodeWriterCard({ conversationId, running, tasks, status, reload, showLearned }: {
  conversationId: string;
  running: boolean;
  tasks: readonly WriterTaskView[];
  status: CodeWriterStatus;
  reload: () => void;
  /** What KAI has learned is shown once, on the newest box. */
  showLearned: boolean;
}): ReactNode {
  const [message, setMessage] = useState('');
  const act = (work: Promise<unknown>): void => {
    void work.then(reload).catch((error: unknown) => setMessage(error instanceof Error ? error.message : String(error)));
  };
  const undo = async (task: WriterTaskView): Promise<void> => {
    const first = unwrap(await window.kaiDesktop.undoCodeWriter(conversationId, task.id));
    if (first.undone || first.changedSince.length === 0) { setMessage(first.message); return; }
    const sure = await confirmDialog({ title: 'Undo later changes too?', detail: `${first.message}\n\n${first.changedSince.join('\n')}`, confirmLabel: 'Undo anyway' });
    if (sure) setMessage(unwrap(await window.kaiDesktop.undoCodeWriter(conversationId, task.id, true)).message);
  };
  const waiting = tasks.some((task) => task.state === 'needs-you');
  return (
    <section className={`my-3 flex flex-col gap-2 rounded-[var(--radius-card)] border bg-[var(--bg-panel)] p-3 text-xs text-[var(--text)] ${waiting ? 'border-[color:var(--waiting)]' : 'border-[color:var(--border)]'}`} aria-label="Code writer">
      <header className="flex items-center gap-2 font-semibold"><PenLine size={14} aria-hidden="true" /><span>Code writer</span></header>
      <ol className="m-0 flex list-none flex-col gap-2 p-0">
        {tasks.map((task) => (
          <li key={task.id} className="flex flex-wrap items-start gap-2">
            <span className="mt-0.5 shrink-0"><StateIcon task={task} /></span>
            <span className="flex min-w-0 flex-[1_1_16rem] flex-col gap-0.5">
              <span className="line-clamp-2" title={task.goal}>{task.fixes ? 'Correction: ' : ''}{task.goal}</span>
              <small className="text-[11px] leading-snug text-[var(--text-dim)]" role={WRITER_WORKING.has(task.state) ? 'status' : undefined}>{task.writer} · {task.detail}</small>
              {taskFacts(task) && <small className="text-[11px] leading-snug text-[var(--text-muted)]">{taskFacts(task)}</small>}
              {task.backupOffer && (
                <span className="mt-1 flex flex-wrap items-center gap-2">
                  <span>Use {task.backupOffer} for the rest of this message? It costs money.</span>
                  <UiButton type="button" className="primary-button" onClick={() => act(window.kaiDesktop.answerCodeWriter(conversationId, task.id, true).then(unwrap))}>Use {task.backupOffer}</UiButton>
                  <UiButton type="button" className="secondary-button" onClick={() => act(window.kaiDesktop.answerCodeWriter(conversationId, task.id, false).then(unwrap))}>No</UiButton>
                </span>
              )}
            </span>
            {WRITER_WORKING.has(task.state) && <UiButton type="button" className="secondary-button" aria-label="Stop this hand-off" onClick={() => act(window.kaiDesktop.stopCodeWriter(conversationId, task.id).then(unwrap))}><Square size={11} /> Stop</UiButton>}
            {task.canUndo && <UiButton type="button" className="secondary-button" disabled={running} title={running ? 'Available once the run has ended' : `Put ${task.files.length === 1 ? 'its file' : `its ${task.files.length} files`} back as before`} onClick={() => act(undo(task))}><Undo2 size={12} /> Undo</UiButton>}
          </li>
        ))}
      </ol>
      {message && <p className="m-0 text-[var(--text-muted)]" role="status">{message}</p>}
      {showLearned && (status.notes.length > 0 || status.advice.length > 0) && (
        <details className="text-[var(--text-muted)]">
          <summary className="cursor-pointer">What KAI has learned in this project</summary>
          <ul className="m-0 flex list-none flex-col gap-1.5 p-0 pt-1.5">
            {status.advice.map((line) => <li key={line}>{line}</li>)}
            {status.notes.map((note) => (
              <li key={note.id} className="flex flex-wrap items-center gap-2">
                <span className="min-w-0 flex-[1_1_16rem]">The writer is always told: {note.text} (corrected {note.count} times)</span>
                <UiButton type="button" className="composer-text-button" onClick={() => act(window.kaiDesktop.forgetCodeWriterNote(conversationId, note.id).then(unwrap))}>Forget</UiButton>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
