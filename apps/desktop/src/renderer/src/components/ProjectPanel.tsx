import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import type { AppSettings, ModelChoice, ProjectFeaturesInput, ProjectStart, ProjectView, ProjectReport, Supervision } from '@kai/contracts';
import { Textarea } from 'flowbite-react';
import { ModelChoiceMenu } from './ModelChoiceMenu';
import type { CloudChoice } from './build-with-me';
import { ProjectReportView } from './ProjectReport';
import { QuestionList } from './QuestionCard';
import { UiButton } from './UiButton';
import { UiTextInput } from './UiTextInput';
import { Composer, ComposerInput, ComposerToolbar } from './ui/Composer';
import { PromptWandButton, usePromptWand } from './PromptWand';
import { moveFeature, parseProjectAmount, projectFeatureInput, startDisabledReason, type EditableFeature } from './project-panel';

const stateWords = { planned: 'Waiting', building: 'Building', done: 'Done', 'set-aside': 'Set aside', skipped: 'Skipped' } as const;

export function ProjectPanel({ view, report, folder, busy, drafting, settings, choices, models, initialSupervision = 'ask', onModels, onDraft, onSaveFeatures, onBudget, onStart, onStop, onAnswer, onPrepareFolder }: {
  initialSupervision?: Supervision;
  view: ProjectView; report: ProjectReport | null; folder: ProjectStart | null; busy: boolean; drafting: boolean;
  settings: AppSettings; choices: CloudChoice[]; models: ModelChoice;
  onModels(value: ModelChoice): void;
  onDraft(description: string): void;
  onSaveFeatures(features: ProjectFeaturesInput['features']): void;
  onBudget(limitUsd: number | null): void;
  onStart(supervision: Supervision, maxHours: number | null): void;
  onStop(): void;
  onAnswer(questionId: string, answer: { choiceId: string | null; text: string | null }): void;
  onPrepareFolder(): void;
}): ReactNode {
  const fromPlan = (): EditableFeature[] => view.plan.features.map(({ id, title, summary, dependsOn }) => ({ id, title, summary, dependsOn }));
  const [features, setFeatures] = useState<EditableFeature[]>(fromPlan);
  const [savedFeatures, setSavedFeatures] = useState<EditableFeature[]>(fromPlan);
  const [description, setDescription] = useState('');
  const wand = usePromptWand(description, setDescription, view.plan.projectId);
  const [budget, setBudget] = useState(view.spend.limitUsd === null ? '' : String(view.spend.limitUsd));
  const [budgetError, setBudgetError] = useState('');
  const [hours, setHours] = useState('');
  const [supervision, setSupervision] = useState<Supervision>(initialSupervision);
  useEffect(() => setSupervision(initialSupervision), [initialSupervision]);
  const unsaved = JSON.stringify(features) !== JSON.stringify(savedFeatures);
  const runActive = view.run?.state === 'running' || view.run?.state === 'waiting';

  // The list is read again only when it really changed, and never over edits that are not saved yet.
  useEffect(() => {
    const next = fromPlan();
    if (!unsaved) setFeatures(next);
    setSavedFeatures(next);
  }, [view.plan.updatedAt]);
  useEffect(() => setBudget(view.spend.limitUsd === null ? '' : String(view.spend.limitUsd)), [view.spend.limitUsd]);

  const saveFeatures = (): void => {
    onSaveFeatures(projectFeatureInput(features));
    setSavedFeatures(features);
  };
  const submitBudget = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const amount = parseProjectAmount(budget);
    if (amount === undefined) { setBudgetError('Enter 0 or more.'); return; }
    setBudgetError('');
    onBudget(amount);
  };
  const reason = startDisabledReason(view, folder, features, unsaved);
  const append = (): void => setFeatures([...features, { title: '', summary: '', dependsOn: [] }]);
  const update = (index: number, patch: Partial<EditableFeature>): void => setFeatures(features.map((feature, at) => at === index ? { ...feature, ...patch } : feature));

  return <div className="bwm-project-grid">
    <div className="bwm-project-main">
      {folder && (folder.state === 'no-git' || folder.state === 'no-commit') && <section className="bwm-card" aria-label="Set up folder">
        <h2>This folder needs a first saved version</h2>
        <p>KAI uses a Git commit to keep this project’s changes safe.</p>
        <h3>Files to include</h3><ul>{folder.willCommit.slice(0, 20).map((file) => <li key={file}>{file}</li>)}</ul>
        {folder.moreFiles > 0 && <p>and {folder.moreFiles} more</p>}
        {folder.leftOut.length > 0 && <><h3>Left out because they may hold keys</h3><ul>{folder.leftOut.map((file) => <li key={file}>{file}</li>)}</ul></>}
        <UiButton type="button" className="primary-button" disabled={busy} onClick={onPrepareFolder}>Set up this folder</UiButton>
      </section>}
      {folder?.state === 'unavailable' && <p className="bwm-empty">{folder.note ?? 'This folder is not ready yet.'}</p>}

      {view.questions.some((question) => !question.answer) && <QuestionList questions={view.questions.filter((question) => !question.answer)} busy={busy} onAnswer={onAnswer} />}

      {/* An empty list is the message box itself; a card around it would draw a box inside a box. */}
    <section className={features.length ? 'bwm-card' : 'bwm-features-new'} aria-label="Features">
        <h2>Features</h2>
        {features.length === 0 ? <>
          <p className="bwm-features-lede">Describe your project and the Planner turns it into a feature list.</p>
          <p className="bwm-hint">You can edit, reorder and remove features before anything is built.</p>
        <Composer>
          <ComposerInput rows={5} className="!min-h-[150px]" aria-label="Describe the whole app" placeholder="Describe the whole app: what it is for, who uses it, and what it must be able to do" maxLength={8000} value={description} disabled={drafting || wand.enhancing} onChange={(event) => setDescription(event.target.value)} />
          <ComposerToolbar actions={<>
            <PromptWandButton wand={wand} disabled={drafting} />
            <UiButton type="button" className="primary-button" disabled={drafting || wand.enhancing || !description.trim()} onClick={() => onDraft(description.trim())}>{drafting ? 'The Planner is drafting…' : 'Draft the features'}</UiButton>
          </>} />
        </Composer>
        {wand.error && <small role="alert">{wand.error}</small>}
        </> : <>
          {features.map((feature, index) => {
            const live = feature.id ? view.plan.features.find((item) => item.id === feature.id) : undefined;
            const canRemove = live?.state !== 'building';
            return <article className="bwm-task-report" key={feature.id ?? `new-${index}`}>
              <div className="bwm-row"><strong>{index + 1}. {feature.title || 'New feature'}</strong><span>{live ? stateWords[live.state] : 'Waiting'}</span></div>
              <p>{feature.summary}</p>
              {live?.note && <p>{live.note}</p>}
              {live?.commits.map((commit) => <p key={`${commit.hash}:${commit.message}`}>Commit {commit.hash.slice(0, 7)}: {commit.message}</p>)}
              <details><summary>Edit feature</summary>
                <label className="bwm-field">Title<UiTextInput value={feature.title} onChange={(event) => update(index, { title: event.target.value })} /></label>
                <label className="bwm-field">Summary<Textarea rows={3} value={feature.summary} onChange={(event) => update(index, { summary: event.target.value })} /></label>
                <fieldset className="bwm-options"><legend>Needs</legend>{features.map((other, otherIndex) => otherIndex !== index && <label key={other.id ?? `new-${otherIndex}`}><input type="checkbox" checked={feature.dependsOn.includes(other.id ?? '')} disabled={!other.id} onChange={(event) => update(index, { dependsOn: event.target.checked ? [...feature.dependsOn, other.id!] : feature.dependsOn.filter((id) => id !== other.id) })} /> {other.title || `Feature ${otherIndex + 1}`}</label>)}</fieldset>
                <div className="bwm-actions">
                  <UiButton type="button" className="secondary-button" disabled={index === 0} onClick={() => setFeatures(moveFeature(features, index, -1))}>Move up</UiButton>
                  <UiButton type="button" className="secondary-button" disabled={index === features.length - 1} onClick={() => setFeatures(moveFeature(features, index, 1))}>Move down</UiButton>
                  <UiButton type="button" className="link-button" disabled={!canRemove} onClick={() => setFeatures(features.filter((_, at) => at !== index))}>Remove feature</UiButton>
                </div>
              </details>
            </article>;
          })}
          <UiButton type="button" className="secondary-button" disabled={busy} onClick={append}>Add a feature</UiButton>
          {unsaved && <div className="bwm-actions"><UiButton type="button" className="primary-button" disabled={busy || features.some((feature) => !feature.title.trim())} onClick={saveFeatures}>Save the list</UiButton><UiButton type="button" className="secondary-button" disabled={busy} onClick={() => setFeatures(savedFeatures)}>Discard changes</UiButton></div>}
        </>}
      </section>

      {report?.runId && <ProjectReportView report={report} renderQuestions={() => null} />}
    </div>
    <aside className="bwm-project-side">
      <section className="bwm-card" aria-label="Running"><h2>Running</h2><ModelChoiceMenu value={models} settings={settings} choices={choices} disabled={busy || runActive} onChange={onModels} />
        <fieldset className="bwm-options"><legend>How much on its own</legend><label><input type="radio" name="project-supervision" checked={supervision === 'ask'} disabled={busy || runActive} onChange={() => setSupervision('ask')} /> Ask me at each feature</label><label><input type="radio" name="project-supervision" checked={supervision === 'continue'} disabled={busy || runActive} onChange={() => setSupervision('continue')} /> Continue through the list</label><label><input type="radio" name="project-supervision" checked={supervision === 'lead'} disabled={busy || runActive} onChange={() => setSupervision('lead')} /> Let the Lead decide what it can (Crew)</label></fieldset>
        <label className="bwm-field">Time limit in hours (optional)<UiTextInput inputMode="decimal" value={hours} onChange={(event) => setHours(event.target.value)} /></label>
        {runActive ? <><p role="status">{view.run?.message ?? 'The project is running.'}</p><UiButton type="button" className="secondary-button" disabled={busy} onClick={onStop}>Stop</UiButton></> : <><UiButton type="button" className="primary-button" disabled={busy || Boolean(reason)} title={reason ?? undefined} onClick={() => { const value = parseProjectAmount(hours); if (value !== undefined && (value === null || value > 0)) onStart(supervision, value); }}>{busy ? 'Please wait…' : 'Start'}</UiButton>{reason && <small>{reason}</small>}</>}
      </section>

      <section className="bwm-card" aria-label="Spending"><h2>Spending</h2><p>${view.spend.spentUsd.toFixed(2)} spent so far. Cloud limit: {view.spend.limitUsd === null ? 'No limit' : `$${view.spend.limitUsd.toFixed(2)}`}.</p>
        <form className="bwm-actions" onSubmit={submitBudget}><label className="bwm-field">Cloud limit in dollars<UiTextInput inputMode="decimal" value={budget} onChange={(event) => setBudget(event.target.value)} /></label><UiButton type="submit" className="secondary-button" disabled={busy}>Save</UiButton>{budgetError && <small role="alert">{budgetError}</small>}</form>
      </section>
    </aside>
  </div>;
}
