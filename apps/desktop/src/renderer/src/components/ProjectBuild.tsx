import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { defaultBuildMode, type AppSettings, type IpcResponse, type ModelChoice, type ProjectReport, type ProjectStart, type ProjectView, type Supervision } from '@kai/contracts';
import { unwrap } from '../types';
import type { CloudChoice } from './build-with-me';
import { confirmDialog } from './AppDialog';
import { takeProjectHandoff } from './project-handoff';
import { ProjectPanel } from './ProjectPanel';
import { UiButton } from './UiButton';

const REFRESH_MS = 2_000;

/** The whole-project side of Build with me: loads what the project is doing and passes on what the person decides. */
export function ProjectBuild({ projectId, settings, choices, onOpenFeature }: {
  projectId: string;
  settings: AppSettings;
  choices: CloudChoice[];
  /** Shows the feature being built, where its brief and tasks are approved. */
  onOpenFeature: () => void;
}): ReactNode {
  const [view, setView] = useState<ProjectView | null>(null);
  const [report, setReport] = useState<ProjectReport | null>(null);
  const [folder, setFolder] = useState<ProjectStart | null>(null);
  const [busy, setBusy] = useState(false);
  const [drafting, setDrafting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [chosen, setChosen] = useState<ModelChoice | null>(null);
  const [supervision, setSupervision] = useState<Supervision>('ask');
  const open = useRef(projectId);
  open.current = projectId;

  const cloud = chosen?.cloud ?? view?.run?.models.cloud ?? choices[0]?.target ?? null;
  const models: ModelChoice = chosen ?? view?.run?.models ?? { mode: defaultBuildMode({ settings, cloud }), cloud };

  const show = useCallback((next: ProjectView): void => {
    if (open.current === next.plan.projectId) setView(next);
  }, []);
  const load = useCallback(async (): Promise<void> => {
    const [nextView, nextReport] = await Promise.all([window.kaiDesktop.readProjectBuild(projectId), window.kaiDesktop.readProjectReport(projectId)]);
    if (open.current !== projectId) return;
    show(unwrap(nextView));
    setReport(unwrap(nextReport));
  }, [projectId, show]);
  const inspect = useCallback(async (): Promise<void> => {
    const next = unwrap(await window.kaiDesktop.inspectProjectFolder(projectId));
    if (open.current === projectId) setFolder(next);
  }, [projectId]);
  const said = useCallback((caught: unknown): void => { if (open.current === projectId) setError(caught instanceof Error ? caught.message : String(caught)); }, [projectId]);

  useEffect(() => {
    setView(null);
    setReport(null);
    setFolder(null);
    setError(null);
    setChosen(null);
    void Promise.all([load(), inspect()]).catch(said);
  }, [load, inspect, said]);

  const active = view?.run?.state === 'running' || view?.run?.state === 'waiting';
  useEffect(() => {
    if (!active) return undefined;
    const timer = window.setInterval(() => void load().catch(said), REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [active, load, said]);

  const act = async (work: () => Promise<IpcResponse<ProjectView>>): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      show(unwrap(await work()));
      await load();
    } catch (caught) {
      said(caught);
    } finally {
      setBusy(false);
    }
  };
  // Features handed over by Studio or a Crew run are added to the list, once the person says so.
  const loaded = view?.plan.projectId === projectId;
  useEffect(() => {
    if (!loaded || !view) return;
    const handoff = takeProjectHandoff(projectId);
    if (!handoff) return;
    setSupervision(handoff.supervision);
    const from = handoff.from;
    if (!from) return;
    void (async () => {
      const found = unwrap(await window.kaiDesktop.importProjectFeatures({ projectId, from }));
      if (!found.length) { setError('There is nothing left to build from there.'); return; }
      const source = from.kind === 'studio' ? 'the Studio board' : 'the Crew run';
      const sure = await confirmDialog({ title: `Add ${found.length} ${found.length === 1 ? 'feature' : 'features'} from ${source}?`, detail: found.map((feature) => feature.title).join('\n'), confirmLabel: 'Add them' });
      if (!sure || open.current !== projectId) return;
      const kept = view.plan.features.map(({ id, title, summary, dependsOn }) => ({ id, title, summary, dependsOn }));
      await act(() => window.kaiDesktop.setProjectFeatures({ projectId, features: [...kept, ...found].slice(0, 60) }));
    })().catch(said);
  }, [loaded, projectId]);

  const draft = async (description: string): Promise<void> => {
    setDrafting(true);
    setError(null);
    try {
      const features = unwrap(await window.kaiDesktop.draftProjectFeatures({ projectId, description, models }));
      // Saved at once, so that nothing is lost; the person edits the saved list.
      await act(() => window.kaiDesktop.setProjectFeatures({ projectId, features }));
    } catch (caught) {
      said(caught);
    } finally {
      setDrafting(false);
    }
  };
  const prepare = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const result = unwrap(await window.kaiDesktop.startProjectFolder(projectId));
      if ('note' in result) setError(result.note);
      await inspect();
    } catch (caught) {
      said(caught);
    } finally {
      setBusy(false);
    }
  };

  return <div className="bwm-body">
    <div className="bwm-column bwm-project">
      {error && <div className="bwm-card bwm-attention" role="alert">{error}</div>}
      {!view && !error && <p className="bwm-empty">Loading the project…</p>}
      {view?.run?.state === 'waiting' && <section className="bwm-card bwm-attention">
        <p>{view.run.message}</p>
        <div className="bwm-actions"><UiButton type="button" className="primary-button" onClick={onOpenFeature}>Open this feature</UiButton></div>
      </section>}
      {view && <ProjectPanel
        view={view} report={report} folder={folder} busy={busy} drafting={drafting} settings={settings} choices={choices} models={models}
        initialSupervision={view.run?.supervision ?? supervision}
        onModels={setChosen}
        onDraft={(description) => void draft(description)}
        onSaveFeatures={(features) => void act(() => window.kaiDesktop.setProjectFeatures({ projectId, features }))}
        onBudget={(limitUsd) => void act(() => window.kaiDesktop.setProjectBudget(projectId, limitUsd))}
        onStart={(supervision, maxHours) => void act(() => window.kaiDesktop.startProjectRun({ projectId, supervision, models, maxHours }))}
        onStop={() => void act(() => window.kaiDesktop.stopProjectRun(projectId))}
        onAnswer={(questionId, answer) => void act(() => window.kaiDesktop.answerProjectQuestion({ projectId, questionId, ...answer }))}
        onPrepareFolder={() => void prepare()}
      />}
    </div>
  </div>;
}
