import { useState, type ReactNode } from 'react';
import { buildChoice, BUILD_MODES, type AppSettings, type BuildBrief, type BuildMode, type BuildPace, type BuildQuestion, type BuildTask, type RoleTarget, type TaskQueue } from '@kai/contracts';
import { Textarea } from 'flowbite-react';
import { CircleAlert, Eye, Plus, Trash2 } from 'lucide-react';
import { answersText, briefOfDraft, cloudKey, draftOfBrief, limitCannotCount, type BriefDraft, type CloudChoice } from './build-with-me';
import { Select } from './ui/Select';
import { UiButton } from './UiButton';
import { UiTextInput } from './UiTextInput';
import { BuildTaskReport, confirmUndo, suspectOf, type OnBuildTask } from './BuildTaskReport';
import { confirmDialog } from './AppDialog';

export const MODE_NAMES: Record<BuildMode, { name: string; note: string }> = {
  own: { name: 'Gateway only', note: 'Free and private. A failed task waits for you.' },
  'own-with-cloud': { name: 'Gateway + cloud help', note: 'Cloud plans. Gateway builds.' },
  cloud: { name: 'Cloud only', note: 'Paid. Works without a gateway.' },
};

export const PACE_NAMES: Record<BuildPace, { name: string; note: string }> = {
  watch: { name: 'Watch me', note: 'You approve each edit, and each task before the next.' },
  between: { name: 'Ask between tasks', note: 'See each result before the next starts.' },
  through: { name: 'Work down the list', note: 'Goes on while tasks pass. It may still ask before commands.' },
  overnight: { name: 'Run on your own', note: 'Never waits for you. A task that cannot pass is set aside.' },
};

export function QuestionsCard({ questions, busy, onAnswer }: { questions: BuildQuestion[]; busy: boolean; onAnswer: (text: string) => void }): ReactNode {
  const [answers, setAnswers] = useState<Record<number, string>>({});
  const text = answersText(questions, answers);
  return <section className="bwm-card" aria-label="Questions">
    {questions.map((question, index) => <fieldset className="bwm-question" key={`${index}:${question.text}`}>
      <legend>{index + 1}. {question.text}</legend>
      {question.options.map((option) => <UiButton key={option} type="button" className={answers[index] === option ? 'primary-button' : 'secondary-button'} aria-pressed={answers[index] === option} onClick={() => setAnswers({ ...answers, [index]: option })}>{option}</UiButton>)}
      <UiTextInput aria-label={`Your own answer to question ${index + 1}`} placeholder="Or say it your way" value={question.options.includes(answers[index] ?? '') ? '' : answers[index] ?? ''} onChange={(event) => setAnswers({ ...answers, [index]: event.target.value })} />
    </fieldset>)}
    <div className="bwm-actions">
      <UiButton type="button" className="primary-button" disabled={busy || !text} onClick={() => onAnswer(text)}>Answer and continue</UiButton>
      <small>Nothing is changed until you approve the tasks.</small>
    </div>
  </section>;
}

export function BriefCard({ brief, busy, onApprove }: { brief: BuildBrief; busy: boolean; onApprove: (brief: BuildBrief) => void }): ReactNode {
  const [draft, setDraft] = useState<BriefDraft | null>(null);
  const shown = draft ? briefOfDraft(draft) : brief;
  const field = (key: keyof BriefDraft, label: string, rows = 3): ReactNode => draft && <label className="bwm-field">{label}<Textarea rows={rows} value={draft[key]} onChange={(event) => setDraft({ ...draft, [key]: event.target.value })} /></label>;
  const list = (title: string, items: string[]): ReactNode => items.length > 0 && <div><h3>{title}</h3><ul>{items.map((item, index) => <li key={`${index}:${item}`}>{item}</li>)}</ul></div>;
  return <>
    <article className="bwm-card" aria-label="Brief">
      {draft ? <>
        {field('title', 'Name', 1)}{field('building', 'What we are building')}{field('included', 'Included, one per line')}{field('excluded', 'Not included, one per line')}{field('works', 'How we will know it works, one per line')}
      </> : <>
        <h2>{brief.title}</h2>
        <div><h3>What we are building</h3><p>{brief.building}</p></div>
        <div className="bwm-columns">{list('Included', brief.included)}{list('Not included', brief.excluded)}</div>
        {list('How we will know it works', brief.works)}
      </>}
      <small>Saved in the project as .kai/brief.md when you approve it.</small>
    </article>
    <div className="bwm-actions">
      <UiButton type="button" className="primary-button" disabled={busy || !shown.title || !shown.building} onClick={() => onApprove(shown)}>Approve brief</UiButton>
      <UiButton type="button" className="secondary-button" disabled={busy} onClick={() => setDraft(draft ? null : draftOfBrief(brief))}>{draft ? 'Discard my edits' : 'Edit it myself'}</UiButton>
    </div>
  </>;
}

export function ModePicker({ mode, cloud, settings, choices, disabled, onMode, onCloud }: {
  mode: BuildMode; cloud: RoleTarget | null; settings: AppSettings; choices: CloudChoice[]; disabled: boolean;
  onMode: (mode: BuildMode) => void; onCloud: (key: string) => void;
}): ReactNode {
  return <fieldset className="bwm-card bwm-options">
    <legend>Who does the work</legend>
    {BUILD_MODES.map((value) => {
      const choice = buildChoice(value, { settings, cloud });
      const unavailable = 'unavailable' in choice ? choice.unavailable : null;
      return <label key={value}>
        <input type="radio" name="bwm-mode" checked={mode === value} disabled={disabled} onChange={() => onMode(value)} />
        <span>{MODE_NAMES[value].name}<small>{unavailable ?? MODE_NAMES[value].note}</small></span>
      </label>;
    })}
    {mode !== 'own' && <label className="bwm-field">Cloud model
      <Select value={cloudKey(cloud)} disabled={disabled} onChange={(event) => onCloud(event.target.value)}>
        <option value="" disabled>Choose…</option>
        {choices.map((choice) => <option key={choice.key} value={choice.key}>{choice.label}</option>)}
      </Select>
    </label>}
  </fieldset>;
}

export function TasksCard({ tasks, pace, busy, blocked, onChange, onPace, onApprove, children }: {
  tasks: BuildTask[]; pace: BuildPace; busy: boolean; blocked: string | null;
  onChange: (tasks: BuildTask[]) => void; onPace: (pace: BuildPace) => void; onApprove: () => void; children: ReactNode;
}): ReactNode {
  const update = (index: number, patch: Partial<BuildTask>): void => onChange(tasks.map((task, at) => (at === index ? { ...task, ...patch } : task)));
  const unfinished = tasks.filter((task) => !task.title.trim() || !task.instructions.trim() || !task.check.trim()).length;
  return <>
    <section className="bwm-card" aria-label="Tasks">
      <h2>{tasks.length === 1 ? '1 task, with its own check' : `${tasks.length} small tasks, each with its own check`}</h2>
      {tasks.map((task, index) => <details key={index} className="bwm-task">
        <summary>{index + 1}. {task.title || 'Untitled task'}{task.check.trim() ? '' : ' · needs a check'}{task.weakCheck ? ' · weak check' : ''}</summary>
        {task.weakCheck && <small>This check runs only test files that already exist, so it may pass before any work is done. A new test file would prove more. The review is told if it does pass early.</small>}
        <label className="bwm-field">Title<UiTextInput value={task.title} onChange={(event) => update(index, { title: event.target.value })} /></label>
        <label className="bwm-field">What to change<Textarea rows={4} value={task.instructions} onChange={(event) => update(index, { instructions: event.target.value })} /></label>
        <label className="bwm-field">Files it may change, one per line<Textarea rows={2} value={task.files.join('\n')} onChange={(event) => update(index, { files: event.target.value.split('\n') })} /></label>
        <label className="bwm-field">Check command<UiTextInput value={task.check} onChange={(event) => update(index, { check: event.target.value, weakCheck: undefined })} /></label>
        {tasks.length < 12 && <UiButton type="button" className="link-button" disabled={busy} onClick={() => onChange([...tasks.slice(0, index + 1), { title: '', instructions: '', files: [], check: '' }, ...tasks.slice(index + 1)])}><Plus size={13} /> Add a split step after this</UiButton>}
        <UiButton type="button" className="link-button" disabled={tasks.length === 1} onClick={() => onChange(tasks.filter((_, at) => at !== index))}><Trash2 size={13} /> Remove task</UiButton>
      </details>)}
      <small>For a task that feels too big, add a step after it and divide the work between both tasks. Each step needs its own files and check before it can start.</small>
    </section>
    <div className="bwm-columns">
      {children}
      <fieldset className="bwm-card bwm-options">
        <legend>How much on its own</legend>
        {(Object.keys(PACE_NAMES) as BuildPace[]).map((value) => <label key={value}>
          <input type="radio" name="bwm-pace" checked={pace === value} onChange={() => onPace(value)} />
          <span>{PACE_NAMES[value].name}<small>{PACE_NAMES[value].note}</small></span>
        </label>)}
      </fieldset>
    </div>
    <div className="bwm-actions bwm-approve">
      <UiButton type="button" className="primary-button" disabled={busy || unfinished > 0 || Boolean(blocked)} onClick={onApprove}>Approve and start</UiButton>
      <small>{blocked ?? (unfinished ? 'Every task needs a title, what to change and a check.' : 'Say what to change below to have the list redone.')}</small>
    </div>
  </>;
}

/** The build while it runs, and the report once nothing more will happen by itself. */
export function QueueCard({ queue, report, busy, onAction, onContinue, onOpenConversation, onReviewChanges, onExplain }: {
  queue: TaskQueue; report: boolean; busy: boolean; onAction: OnBuildTask;
  onContinue: (pace?: BuildPace) => void; onOpenConversation: (id: string) => void; onReviewChanges: () => void;
  onExplain?: (taskId: string) => Promise<string>;
}): ReactNode {
  const count = (state: TaskQueue['tasks'][number]['state']): number => queue.tasks.filter((task) => task.state === state).length;
  const passed = count('passed');
  const stuck = queue.tasks.find((task) => task.state === 'parked');
  const toJudge = queue.tasks.filter((task) => task.state === 'needs-look');
  const running = queue.state === 'running';
  const limit = queue.settings.maxHelpUsd === null ? null : queue.settings.maxHelpUsd ?? 1;
  const others = [
    count('set-aside') ? `${count('set-aside')} set aside` : '',
    count('skipped') ? `${count('skipped')} skipped` : '',
    count('undone') ? `${count('undone')} undone` : '',
    toJudge.length ? `${toJudge.length} ${toJudge.length === 1 ? 'needs' : 'need'} your look` : '',
    stuck ? '1 needs you' : '',
  ].filter(Boolean);
  const commits = [...new Map(queue.tasks.flatMap((task) => (task.commit ? [[task.commit.hash, task.commit] as const] : []))).values()];
  const uncommitted = queue.tasks.filter((task) => task.state === 'passed' && !task.commit && task.changedFiles?.length);
  const commit = async (): Promise<void> => {
    const files = [...new Set(uncommitted.flatMap((task) => task.changedFiles ?? []))];
    const sure = await confirmDialog({ title: 'Commit the passed work?', detail: `One commit on ${queue.branch}, with these files:\n${files.join('\n')}\n\nNothing is pushed.`, confirmLabel: 'Commit' });
    if (sure) onAction(uncommitted[0]!.id, 'commit');
  };
  const heading = report
    ? passed === queue.tasks.length ? `All ${passed} tasks passed.` : [`${passed} of ${queue.tasks.length} passed`, ...others].join(' · ')
    : queue.state === 'paused' ? `${passed} of ${queue.tasks.length} passed. Ready for the next one.` : `Building: ${passed} of ${queue.tasks.length} passed`;
  return <>
    <h2 className="bwm-heading">{heading}</h2>
    {queue.branch && <p className="bwm-branch">Changes are on the branch <code>{queue.branch}</code>. {queue.settings.autoCommit ? 'KAI commits each task that passes there. Nothing is pushed: review the commits, then merge yourself.' : commits.length ? 'Nothing is pushed: review the commits, then merge yourself.' : 'Nothing is committed until you ask. Review the changes, commit them, then merge yourself.'}</p>}
    {queue.branchNote && <p className="bwm-branch">No branch of its own: {queue.branchNote} Changes are in your working files.</p>}
    {queue.gateNote && <p className="bwm-branch" role="status">Project checks: {queue.gateNote}</p>}
    {queue.screenNote && <p className="bwm-branch" role="status">Screens: {queue.screenNote}</p>}
    {queue.settings.rescue
      ? <p className="bwm-branch">Cloud help is on ({queue.settings.rescue.apiConnection?.model ?? queue.settings.rescue.model ?? queue.settings.rescue.apiConnection?.provider ?? queue.settings.rescue.agent}). It steps in when a try fails. {limitCannotCount(queue.settings.rescue) ? 'It reports no cost, so the spending limit cannot stop it.' : `$${(queue.helpUsd ?? 0).toFixed(2)} ${limit === null ? 'used, with no limit' : `of $${limit.toFixed(2)} used`}, $${(queue.reviewUsd ?? 0).toFixed(2)} of it on reviews.`}</p>
      : <p className="bwm-branch bwm-no-help">No cloud help for this build. To add it, {running ? 'stop the build, ' : ''}choose it below, then continue or try again.</p>}
    {report && stuck && <StuckTask key={stuck.id} task={stuck} busy={busy} onAction={onAction} onOpenConversation={onOpenConversation} onExplain={onExplain} />}
    {!running && toJudge.map((task) => <JudgeTask key={task.id} task={task} busy={busy} onAction={onAction} onOpenConversation={onOpenConversation} onExplain={onExplain} />)}
    {report && queue.settings.unattended && <section className="bwm-card bwm-morning-report" aria-label="Morning report">
      <h2>Morning report</h2>
      <p>{passed} passed. {count('set-aside') ? `${count('set-aside')} set aside for you:` : 'Nothing was set aside.'}</p>
      {count('set-aside') > 0 && <ul>{queue.tasks.filter((task) => task.state === 'set-aside').map((task) => <li key={task.id}>{task.title}: {task.reason ?? 'The check did not pass.'}</li>)}</ul>}
      {toJudge.length > 0 && <p>{toJudge.length} passed {toJudge.length === 1 ? 'its' : 'their'} check but {toJudge.length === 1 ? 'needs' : 'need'} your look. The changes are in your files for you to judge.</p>}
    </section>}
    <section className="bwm-card" aria-label="Task progress">
      {queue.tasks.map((task, index) => <BuildTaskReport key={task.id} task={task} index={index} running={running} busy={busy} onAction={onAction} onOpenConversation={onOpenConversation} onExplain={onExplain} />)}
    </section>
    {commits.length > 0 && <section className="bwm-card" aria-label="Commits">
      <h2>{commits.length === 1 ? 'The commit' : `${commits.length} commits`}</h2>
      <ul>{commits.map((item) => <li key={item.hash}><code>{item.hash}</code> {item.message}<br /><small>{item.files.join(', ')}</small></li>)}</ul>
    </section>}
    <div className="bwm-actions">
      {!running && queue.branch && uncommitted.length > 0 && <UiButton type="button" className="secondary-button" disabled={busy} onClick={() => void commit()}>Commit the passed work</UiButton>}
      {queue.state === 'paused' && <>
        <UiButton type="button" className="primary-button" disabled={busy} onClick={() => onContinue()}>Continue to the next task</UiButton>
        <UiButton type="button" className="secondary-button" disabled={busy} title="Goes on while tasks pass. It may still ask before commands." onClick={() => onContinue('through')}>Continue without stopping</UiButton>
      </>}
      {report && !stuck && queue.tasks.some((task) => task.state === 'set-aside' || task.state === 'undone' || task.state === 'pending') && <UiButton type="button" className="secondary-button" disabled={busy} onClick={() => onContinue()}>Try the unfinished tasks again</UiButton>}
      {passed > 0 && <UiButton type="button" className={report && !stuck ? 'primary-button' : 'secondary-button'} onClick={onReviewChanges}>Review the changes</UiButton>}
    </div>
  </>;
}

/** A task whose check passes but whose review objects: the person decides. */
function JudgeTask({ task, busy, onAction, onOpenConversation, onExplain }: {
  task: TaskQueue['tasks'][number]; busy: boolean; onAction: OnBuildTask; onOpenConversation: (id: string) => void;
  onExplain?: (taskId: string) => Promise<string>;
}): ReactNode {
  const [explanation, setExplanation] = useState<string | null>(null);
  const [explainError, setExplainError] = useState<string | null>(null);
  const [explaining, setExplaining] = useState(false);
  const explain = async (): Promise<void> => { if (!onExplain || explaining) return; setExplaining(true); setExplainError(null); try { setExplanation(await onExplain(task.id)); } catch (error) { setExplainError(error instanceof Error ? error.message : String(error)); } finally { setExplaining(false); } };
  return <section className="bwm-card bwm-judge" aria-label={`Needs your look: ${task.title}`}>
    <strong><Eye size={16} /> {task.title}</strong>
    <p>The check passes, but the review objects. The changes are kept.</p>
    {explanation && <p>{explanation}</p>}
    {explainError && <p role="alert">Could not explain this task: {explainError}</p>}
    {onExplain && <UiButton type="button" className="link-button" disabled={explaining} onClick={() => void explain()}>{explaining ? 'Explaining…' : 'Explain this'}</UiButton>}
    {Boolean(task.review?.problems.length) && <ul>{task.review!.problems.map((problem, at) => <li key={`${at}:${problem}`}>{problem}</li>)}</ul>}
    <div className="bwm-actions">
      <UiButton type="button" className="primary-button" disabled={busy} onClick={() => onAction(task.id, 'accept')}>Accept it</UiButton>
      <UiButton type="button" className="secondary-button" disabled={busy} onClick={() => onAction(task.id, 'retry')}>Fix these problems</UiButton>
      {task.checkpoint && <UiButton type="button" className="secondary-button" disabled={busy} onClick={() => { void confirmUndo(task.title).then((yes) => { if (yes) onAction(task.id, 'undo'); }); }}>Undo its changes</UiButton>}
      {task.savedWork && <UiButton type="button" className="secondary-button" disabled={busy} onClick={() => onAction(task.id, 'bring-back')}>Bring back the later try</UiButton>}
      {task.conversationId && <UiButton type="button" className="link-button" onClick={() => onOpenConversation(task.conversationId!)}>See what happened</UiButton>}
    </div>
  </section>;
}

/** A task that could not pass: what happened, and every way forward. */
function StuckTask({ task, busy, onAction, onOpenConversation, onExplain }: {
  task: TaskQueue['tasks'][number]; busy: boolean; onAction: OnBuildTask; onOpenConversation: (id: string) => void;
  onExplain?: (taskId: string) => Promise<string>;
}): ReactNode {
  const [check, setCheck] = useState(task.checkCommand);
  const [note, setNote] = useState('');
  const [explanation, setExplanation] = useState<string | null>(null);
  const [explainError, setExplainError] = useState<string | null>(null);
  const [explaining, setExplaining] = useState(false);
  const explain = async (): Promise<void> => { if (!onExplain || explaining) return; setExplaining(true); setExplainError(null); try { setExplanation(await onExplain(task.id)); } catch (error) { setExplainError(error instanceof Error ? error.message : String(error)); } finally { setExplaining(false); } };
  const suspect = suspectOf(task);
  const change = { ...(check.trim() && check.trim() !== task.checkCommand ? { check: check.trim() } : {}), ...(note.trim() ? { note: note.trim() } : {}) };
  return <section className="bwm-card bwm-attention" role="alert">
    <strong><CircleAlert size={16} /> {task.title}</strong>
    <p>{task.reason ?? 'The check did not pass.'}</p>
    {explanation && <p>{explanation}</p>}
    {explainError && <p role="alert">Could not explain this task: {explainError}</p>}
    {onExplain && <UiButton type="button" className="link-button" disabled={explaining} onClick={() => void explain()}>{explaining ? 'Explaining…' : 'Explain this'}</UiButton>}
    {suspect && <p>The cloud model thinks the problem is {suspect}.</p>}
    <label className="bwm-field">Check command<UiTextInput value={check} onChange={(event) => setCheck(event.target.value)} /></label>
    <label className="bwm-field">Anything to add to the task<Textarea rows={2} value={note} onChange={(event) => setNote(event.target.value)} /></label>
    <div className="bwm-actions">
      <UiButton type="button" className="primary-button" disabled={busy} onClick={() => onAction(task.id, 'retry', change)}>{Object.keys(change).length ? 'Try again with this change' : 'Try again'}</UiButton>
      <UiButton type="button" className="secondary-button" disabled={busy} onClick={() => onAction(task.id, 'skip')}>Skip it</UiButton>
      {task.checkpoint && <UiButton type="button" className="secondary-button" disabled={busy} onClick={() => { void confirmUndo(task.title).then((yes) => { if (yes) onAction(task.id, 'undo'); }); }}>Undo its changes</UiButton>}
      {task.conversationId && <UiButton type="button" className="link-button" onClick={() => onOpenConversation(task.conversationId!)}>See what happened</UiButton>}
    </div>
  </section>;
}
