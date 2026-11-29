import { useEffect, useState, type ReactNode } from 'react';
import type { BuildTaskAction, BuildTaskChange, TaskQueueTask } from '@kai/contracts';
import { ArchiveRestore, Check, Circle, CircleAlert, CircleSlash, ExternalLink, Eye, LoaderCircle, RotateCcw, SkipForward, Undo2 } from 'lucide-react';
import { confirmDialog } from './AppDialog';
import { UiButton } from './UiButton';

export type OnBuildTask = (taskId: string, action: BuildTaskAction, change?: BuildTaskChange) => void;

const STATE_NAMES: Record<TaskQueueTask['state'], string> = { pending: 'Waiting', running: 'Building', passed: 'Passed', parked: 'Needs you', 'needs-look': 'Needs your look', 'set-aside': 'Set aside', skipped: 'Skipped', undone: 'Undone' };
const REVIEW_NAMES = { pass: 'passed', changes: 'found problems', unavailable: 'could not be run' } as const;
const SUSPECT_NAMES = { code: 'the code', test: 'a test', check: 'the check command', task: 'the task itself' } as const;

function StateIcon({ state }: { state: TaskQueueTask['state'] }): ReactNode {
  const label = STATE_NAMES[state];
  if (state === 'passed') return <Check size={16} className="bwm-passed" aria-label={label} />;
  if (state === 'running') return <LoaderCircle size={16} className="spin" aria-label={label} />;
  if (state === 'parked' || state === 'set-aside') return <CircleAlert size={16} className="bwm-needs-you" aria-label={label} />;
  if (state === 'needs-look') return <Eye size={16} className="bwm-waiting" aria-label={label} />;
  if (state === 'skipped') return <CircleSlash size={16} aria-label={label} />;
  if (state === 'undone') return <Undo2 size={16} aria-label={label} />;
  return <Circle size={16} aria-label={label} />;
}

/** How long something has been going on, counting up once a second. */
export function Since({ iso }: { iso: string }): ReactNode {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, []);
  const seconds = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1_000));
  return <>{seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`}</>;
}

/** What a cloud model thinks is wrong, from its latest advice. */
export function suspectOf(task: TaskQueueTask): string | null {
  const suspect = [...task.help ?? []].reverse().find((item) => item.suspect)?.suspect;
  return suspect ? SUSPECT_NAMES[suspect] : null;
}

/** Asks before a task's changes are put back, because later work goes with them. */
export function confirmUndo(title: string): Promise<boolean> {
  return confirmDialog({ title: `Undo “${title}”?`, detail: 'This puts the files back to how they were before this task. Later tasks that were built on it are undone too, including any edits you made to those files since.', confirmLabel: 'Undo' });
}

/**
 * One task of a build: a line that says where it stands, opening to the review, the cloud help, the changed files and
 * what can be done about it. Nothing can be changed while the build is running.
 */
export function BuildTaskReport({ task, index, running = false, busy = false, onAction, onOpenConversation, onExplain }: {
  task: TaskQueueTask;
  index: number;
  running?: boolean;
  busy?: boolean;
  onAction: OnBuildTask;
  onOpenConversation: (id: string) => void;
  onExplain?: (taskId: string) => Promise<string>;
}): ReactNode {
  const [open, setOpen] = useState(false);
  const [explanation, setExplanation] = useState<string | null>(null);
  const [explaining, setExplaining] = useState(false);
  const [explainError, setExplainError] = useState<string | null>(null);
  const unresolved = task.state === 'parked' || task.state === 'set-aside' || task.state === 'skipped' || task.state === 'undone';
  const judging = task.state === 'needs-look';
  const canUndo = !running && Boolean(task.checkpoint) && task.state !== 'undone' && task.state !== 'running' && task.state !== 'pending';
  const canBringBack = !running && Boolean(task.savedWork) && (unresolved || judging);
  const helping = task.state === 'running' ? task.help?.at(-1)?.kind : undefined;
  const stateName = helping === 'takeover' ? 'Cloud model is doing it' : helping === 'advice' ? 'Building with cloud advice' : STATE_NAMES[task.state];
  // A check that passed before the work proves little, unless a review judged the work. A task that is only its check
  // was meant to pass.
  const unproven = task.state === 'passed' && task.checkNote?.startsWith('This check already passed') && task.review?.verdict !== 'pass';
  const said = task.reason ?? (unproven ? 'Check this one: its check could not show much.' : null);
  const note = [said, task.commit ? `Committed ${task.commit.hash}` : task.commitNote].filter(Boolean).join(' · ') || null;
  const undo = async (): Promise<void> => {
    if (await confirmUndo(task.title)) onAction(task.id, 'undo');
  };
  const explain = async (): Promise<void> => {
    if (!onExplain || explaining) return;
    setOpen(true);
    setExplaining(true);
    setExplainError(null);
    try { setExplanation(await onExplain(task.id)); }
    catch (error) { setExplainError(error instanceof Error ? error.message : String(error)); }
    finally { setExplaining(false); }
  };
  const claimed = task.reason?.startsWith('Yours to write.') === true || task.reason?.startsWith('Not there yet.') === true;
  const canClaim = !running && !claimed && task.state !== 'passed' && task.state !== 'running';
  return <div className="bwm-task-report">
    <div className="bwm-row">
      <StateIcon state={task.state} />
      <button type="button" className="bwm-task-toggle" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
        <span>{index + 1}. {task.title}</span>
        <small className={task.state === 'running' || task.state === 'parked' || judging ? 'bwm-waiting' : undefined}>{stateName}{task.busyWith ? <> · {task.busyWith.label} · <Since iso={task.busyWith.since} /></> : note ? ` · ${note}` : ''}</small>
      </button>
      {task.busyWith?.kind === 'review' && <UiButton type="button" className="secondary-button" disabled={busy} title="Stop waiting. The task is judged by its check alone." onClick={() => onAction(task.id, 'skip-review')}><SkipForward size={13} /> Skip review</UiButton>}
      {task.conversationId && <UiButton type="button" className="link-button" onClick={() => onOpenConversation(task.conversationId!)}><ExternalLink size={13} /> {task.state === 'running' ? 'Watch it work' : 'Open'}</UiButton>}
      {!running && onExplain && <UiButton type="button" className="link-button" disabled={explaining} onClick={() => void explain()}>Explain this</UiButton>}
      {canClaim && <UiButton type="button" className="secondary-button" disabled={busy} onClick={() => onAction(task.id, 'claim')}>I’ll write this one</UiButton>}
      {claimed && !running && <UiButton type="button" className="secondary-button" disabled={busy} onClick={() => onAction(task.id, 'judge')}>Check my work</UiButton>}
    </div>
    {open && <div className="bwm-task-report-body">
      {explaining && <p role="status">Explaining…</p>}
      {explanation && <p>{explanation}</p>}
      {explainError && <p role="alert">Could not explain this task: {explainError}</p>}
      {claimed && <p>{task.state === 'passed' ? 'Your work passed.' : task.reason}</p>}
      {task.checkNote && <p>{task.checkNote}</p>}
      <p className="bwm-check">Check: <code>{task.checkCommand}</code></p>
      {task.seconds !== undefined && <p>Took {task.seconds < 60 ? `${task.seconds}s` : `${Math.floor(task.seconds / 60)}m ${task.seconds % 60}s`} · ${(task.costUsd ?? 0).toFixed(2)} of cloud help</p>}
      {task.review && <section>
        <h3>Review {REVIEW_NAMES[task.review.verdict]} · {task.review.model}</h3>
        <p>{task.review.summary}</p>
        {task.review.problems.length > 0 && <ul>{task.review.problems.map((problem, at) => <li key={`${at}:${problem}`}>{problem}</li>)}</ul>}
      </section>}
      {task.help?.map((help, at) => <section key={`${help.kind}:${at}`}>
        <h3>{help.kind === 'advice' ? 'Cloud advice' : 'Cloud took over'} · {help.model}{help.costUsd === null ? '' : ` · $${help.costUsd.toFixed(2)}`}</h3>
        <p>{help.summary}</p>
      </section>)}
      {Boolean(task.earlier?.length) && <section><h3>Earlier tries</h3><ul>{task.earlier!.map((line, at) => <li key={`${at}:${line}`}>{line}</li>)}</ul></section>}
      {Boolean(task.changedFiles?.length) && <section><h3>Changed files</h3><ul>{task.changedFiles!.map((file) => <li key={file}>{file}</li>)}</ul></section>}
      {!running && (unresolved || judging || canUndo) && <div className="bwm-actions">
        {judging && <UiButton type="button" className="secondary-button" disabled={busy} onClick={() => onAction(task.id, 'accept')}><Check size={13} /> Accept it</UiButton>}
        {canBringBack && <UiButton type="button" className="secondary-button" disabled={busy} onClick={() => onAction(task.id, 'bring-back')}><ArchiveRestore size={13} /> Bring back the attempt</UiButton>}
        {(unresolved || judging) && <UiButton type="button" className="secondary-button" disabled={busy} onClick={() => onAction(task.id, 'retry')}><RotateCcw size={13} /> Try again</UiButton>}
        {unresolved && task.state !== 'skipped' && <UiButton type="button" className="secondary-button" disabled={busy} onClick={() => onAction(task.id, 'skip')}><SkipForward size={13} /> Skip it</UiButton>}
        {canUndo && <UiButton type="button" className="secondary-button" disabled={busy} onClick={() => void undo()}><Undo2 size={13} /> Undo its changes</UiButton>}
      </div>}
    </div>}
  </div>;
}
