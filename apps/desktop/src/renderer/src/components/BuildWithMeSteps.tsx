import { useState, type ReactNode } from 'react';
import { buildChoice, BUILD_MODES, type AppSettings, type BuildBrief, type BuildMode, type BuildPace, type BuildQuestion, type BuildTask, type RoleTarget, type TaskQueue } from '@kai/contracts';
import { Textarea } from 'flowbite-react';
import { Check, Circle, CircleAlert, ExternalLink, LoaderCircle, Trash2 } from 'lucide-react';
import { answersText, briefOfDraft, cloudKey, draftOfBrief, type BriefDraft, type CloudChoice } from './build-with-me';
import { Select } from './ui/Select';
import { UiButton } from './UiButton';
import { UiTextInput } from './UiTextInput';

export const MODE_NAMES: Record<BuildMode, { name: string; note: string }> = {
  own: { name: 'Gateway only', note: 'Free and private. A failed task waits for you.' },
  'own-with-cloud': { name: 'Gateway + cloud help', note: 'Cloud plans. Gateway builds.' },
  cloud: { name: 'Cloud only', note: 'Paid. Works without a gateway.' },
};

export const PACE_NAMES: Record<BuildPace, { name: string; note: string }> = {
  watch: { name: 'Watch me', note: 'You approve each edit, and each task before the next.' },
  between: { name: 'Ask between tasks', note: 'See each result before the next starts.' },
  through: { name: 'Work down the list', note: 'Goes on while tasks pass. It may still ask before commands.' },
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
        <summary>{index + 1}. {task.title || 'Untitled task'}{task.check.trim() ? '' : ' · needs a check'}</summary>
        <label className="bwm-field">Title<UiTextInput value={task.title} onChange={(event) => update(index, { title: event.target.value })} /></label>
        <label className="bwm-field">What to change<Textarea rows={4} value={task.instructions} onChange={(event) => update(index, { instructions: event.target.value })} /></label>
        <label className="bwm-field">Files it may change, one per line<Textarea rows={2} value={task.files.join('\n')} onChange={(event) => update(index, { files: event.target.value.split('\n') })} /></label>
        <label className="bwm-field">Check command<UiTextInput value={task.check} onChange={(event) => update(index, { check: event.target.value })} /></label>
        <UiButton type="button" className="link-button" disabled={tasks.length === 1} onClick={() => onChange(tasks.filter((_, at) => at !== index))}><Trash2 size={13} /> Remove task</UiButton>
      </details>)}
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

function StateIcon({ state }: { state: TaskQueue['tasks'][number]['state'] }): ReactNode {
  if (state === 'passed') return <Check size={16} className="bwm-passed" aria-label="Passed" />;
  if (state === 'running') return <LoaderCircle size={16} className="spin" aria-label="Running" />;
  if (state === 'parked') return <CircleAlert size={16} className="bwm-needs-you" aria-label="Needs you" />;
  return <Circle size={16} aria-label="Waiting" />;
}

/** The build while it runs, and the report once nothing more will happen by itself. */
export function QueueCard({ queue, report, busy, onContinue, onOpenConversation, onReviewChanges }: {
  queue: TaskQueue; report: boolean; busy: boolean;
  onContinue: (pace?: BuildPace) => void; onOpenConversation: (id: string) => void; onReviewChanges: () => void;
}): ReactNode {
  const passed = queue.tasks.filter((task) => task.state === 'passed').length;
  const stuck = queue.tasks.find((task) => task.state === 'parked');
  const heading = report
    ? stuck ? `${passed} of ${queue.tasks.length} passed. 1 needs you.` : `All ${queue.tasks.length} tasks passed.`
    : queue.state === 'paused' ? `${passed} of ${queue.tasks.length} passed. Ready for the next one.` : `Building: ${passed} of ${queue.tasks.length} passed`;
  return <>
    <h2 className="bwm-heading">{heading}</h2>
    {report && stuck && <section className="bwm-card bwm-attention" role="alert">
      <strong><CircleAlert size={16} /> {stuck.title}</strong>
      <p>{stuck.reason ?? 'The check did not pass.'}</p>
      <div className="bwm-actions">
        <UiButton type="button" className="secondary-button" disabled={busy} onClick={() => onContinue()}>Try this task again</UiButton>
        {stuck.conversationId && <UiButton type="button" className="secondary-button" onClick={() => onOpenConversation(stuck.conversationId!)}>See what happened</UiButton>}
      </div>
    </section>}
    <section className="bwm-card" aria-label="Task progress">
      {queue.tasks.map((task, index) => <div className="bwm-row" key={task.id}>
        <StateIcon state={task.state} />
        <span>{index + 1}. {task.title}{task.state === 'running' && task.reason ? <small className="bwm-waiting">{task.reason}</small> : null}</span>
        {task.conversationId && <UiButton type="button" className="link-button" onClick={() => onOpenConversation(task.conversationId!)}><ExternalLink size={13} /> {task.state === 'running' ? 'Watch it work' : 'Open'}</UiButton>}
      </div>)}
    </section>
    <div className="bwm-actions">
      {queue.state === 'paused' && <>
        <UiButton type="button" className="primary-button" disabled={busy} onClick={() => onContinue()}>Continue to the next task</UiButton>
        <UiButton type="button" className="secondary-button" disabled={busy} title="Goes on while tasks pass. It may still ask before commands." onClick={() => onContinue('through')}>Continue without stopping</UiButton>
      </>}
      {passed > 0 && <UiButton type="button" className={report ? 'primary-button' : 'secondary-button'} onClick={onReviewChanges}>Review the changes</UiButton>}
    </div>
  </>;
}
