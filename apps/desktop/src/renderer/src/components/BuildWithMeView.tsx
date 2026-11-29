import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { buildChoice, defaultBuildMode, BUILD_STEPS, type AgentCapability, type AppSettings, type BuildMode, type BuildPace, type BuildTask, type BuildView, type IpcResponse, type RoleTarget } from '@kai/contracts';
import { ArrowUp, Cloud, LoaderCircle, RotateCcw } from 'lucide-react';
import { unwrap } from '../types';
import { confirmDialog } from './AppDialog';
import { cloudChoices, cloudKey, type CloudChoice } from './build-with-me';
import { BriefCard, ModePicker, MODE_NAMES, QuestionsCard, QueueCard, TasksCard } from './BuildWithMeSteps';
import { Composer, ComposerInput, ComposerToolbar } from './ui/Composer';
import { IconButton } from './ui/IconButton';
import { OptionMenu } from './ui/OptionMenu';
import { UiButton } from './UiButton';

const STEP_NAMES = { describe: 'Describe', brief: 'Brief', tasks: 'Tasks', build: 'Build', report: 'Report' } as const;
const REFRESH_MS = 1_500;

/**
 * "Build with me": one conversation from a sentence to a checked change. The work is held by the main process; this
 * screen shows it and passes on what the person decides.
 */
export function BuildWithMeView({ project, settings, agentCapabilities, onOpenConversation, onReviewChanges }: {
  project: { id: string; name: string } | null;
  settings: AppSettings;
  agentCapabilities: AgentCapability[];
  onOpenConversation: (id: string) => void;
  onReviewChanges: () => void;
}): ReactNode {
  const [view, setView] = useState<BuildView>({ session: null, queue: null });
  const [choices, setChoices] = useState<CloudChoice[]>([]);
  const [mode, setMode] = useState<BuildMode | null>(null);
  const [cloud, setCloud] = useState<RoleTarget | null>(null);
  const [pace, setPace] = useState<BuildPace>('between');
  const [tasks, setTasks] = useState<BuildTask[]>([]);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const projectId = project?.id ?? null;
  const open = useRef(projectId);
  open.current = projectId;

  /** Runs one request and shows what came back, unless the person has moved to another project meanwhile. */
  const act = useCallback(async (work: () => Promise<IpcResponse<BuildView>>): Promise<boolean> => {
    const asked = open.current;
    setBusy(true);
    setError(null);
    try {
      const next = unwrap(await work());
      if (open.current === asked) setView(next);
      return true;
    } catch (caught) {
      if (open.current === asked) setError(caught instanceof Error ? caught.message : String(caught));
      return false;
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    setView({ session: null, queue: null });
    setMode(null);
    setCloud(null);
    setMessage('');
    if (projectId) void act(() => window.kaiDesktop.readBuild(projectId));
  }, [projectId, act]);

  useEffect(() => {
    let current = true;
    void window.kaiDesktop.credentialStatus().then(unwrap).then((status) => {
      if (current) setChoices(cloudChoices(settings, status.ids, agentCapabilities));
    }).catch(() => undefined);
    return () => { current = false; };
  }, [settings, agentCapabilities]);

  const { session, queue } = view;
  const planning = Boolean(session?.planning);
  const building = queue?.state === 'running';
  useEffect(() => {
    if (!projectId || (!planning && !building)) return undefined;
    const timer = window.setInterval(() => {
      void window.kaiDesktop.readBuild(projectId).then((response) => { if (response.ok && open.current === projectId) setView(response.data); });
    }, REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [projectId, planning, building]);

  // The list on screen follows the Planner's; the person's edits last until it sends a new one.
  const proposed = JSON.stringify(session?.tasks ?? []);
  useEffect(() => { setTasks(JSON.parse(proposed) as BuildTask[]); }, [proposed]);
  useEffect(() => { if (session) setPace(session.pace); }, [session?.id]);

  if (!project) return <div className="bwm"><p className="bwm-empty">Open a project to build with KAI.</p></div>;

  const chosenCloud = cloud ?? session?.cloud ?? choices[0]?.target ?? null;
  const chosenMode = mode ?? (session && session.messages.length ? session.mode : defaultBuildMode({ settings, cloud: chosenCloud }));
  const choice = buildChoice(chosenMode, { settings, cloud: chosenCloud });
  const blocked = 'unavailable' in choice ? choice.unavailable : null;
  const step = session?.step ?? 'describe';
  const pickCloud = (key: string): void => setCloud(choices.find((item) => item.key === key)?.target ?? null);
  const send = async (text: string): Promise<void> => {
    if (!text.trim() || busy || planning || building || blocked) return;
    setMessage('');
    if (!await act(() => window.kaiDesktop.sendBuild({ projectId: project.id, text, mode: chosenMode, cloud: chosenCloud }))) setMessage(text);
  };
  const startOver = async (): Promise<void> => {
    if (!await confirmDialog({ title: 'Start something new?', detail: 'This puts away the conversation and task list here, and stops anything running. Changes already made and .kai/brief.md stay in the project.', confirmLabel: 'Start new' })) return;
    setMode(null);
    await act(() => window.kaiDesktop.resetBuild(project.id));
  };

  return <div className="bwm">
    <header className="bwm-header">
      <h1>Build with me</h1>
      <span>{project.name}{session?.brief ? ` · ${session.brief.title}` : ''}</span>
      <OptionMenu ariaLabel="Who does the work" icon={<Cloud size={14} />} disabled={planning || building} value={chosenMode} onChange={setMode} options={(Object.keys(MODE_NAMES) as BuildMode[]).map((value) => ({ value, label: MODE_NAMES[value].name, description: MODE_NAMES[value].note }))} />
      {chosenMode !== 'own' && choices.length > 0 && <OptionMenu ariaLabel="Cloud model" disabled={planning || building} value={cloudKey(chosenCloud)} onChange={pickCloud} options={choices.map((item) => ({ value: item.key, label: item.label }))} />}
      {session && <IconButton aria-label="Start something new" title="Start something new" disabled={busy} onClick={() => void startOver()} icon={<RotateCcw size={14} />} />}
    </header>
    <ol className="bwm-steps" aria-label="Steps">
      {BUILD_STEPS.map((item, index) => <li key={item} aria-current={item === step ? 'step' : undefined} className={BUILD_STEPS.indexOf(step) > index ? 'done' : ''}>{index + 1} {STEP_NAMES[item]}</li>)}
    </ol>

    <div className="bwm-body">
      <div className="bwm-column">
        {!session && <p className="bwm-empty">Say what you want to build or change. The Planner reads the project, asks what it needs to know, and writes a one-page brief for you to correct. Nothing changes until you approve the tasks.</p>}
        {session?.messages.map((item) => <div key={item.id} className={`bwm-message ${item.role}`}><small>{item.role === 'you' ? 'You' : item.role === 'planner' ? 'Planner' : 'KAI'}</small><p>{item.text}</p></div>)}
        {planning && <div className="bwm-working" role="status"><LoaderCircle size={15} className="spin" /> The Planner is reading the project and thinking…<UiButton type="button" className="secondary-button" disabled={busy} onClick={() => void act(() => window.kaiDesktop.stopBuild(project.id))}>Stop</UiButton></div>}
        {(error ?? session?.error) && <div className="bwm-card bwm-attention" role="alert">{error ?? session?.error}</div>}

        {!planning && session && step === 'describe' && session.questions.length > 0 && <QuestionsCard key={session.messages.at(-1)?.id} questions={session.questions} busy={busy || Boolean(blocked)} onAnswer={(text) => void send(text)} />}
        {!planning && session?.brief && step === 'brief' && <BriefCard key={JSON.stringify(session.brief)} brief={session.brief} busy={busy || Boolean(blocked)} onApprove={(brief) => void act(() => window.kaiDesktop.approveBuildBrief({ projectId: project.id, brief }))} />}
        {!planning && session && step === 'tasks' && session.brief && tasks.length === 0 && <div className="bwm-actions"><UiButton type="button" className="primary-button" disabled={busy} onClick={() => void act(() => window.kaiDesktop.approveBuildBrief({ projectId: project.id, brief: session.brief! }))}>Write the tasks again</UiButton></div>}
        {!planning && session && step === 'tasks' && tasks.length > 0 && <TasksCard tasks={tasks} pace={pace} busy={busy} blocked={blocked} onChange={setTasks} onPace={setPace} onApprove={() => void act(() => window.kaiDesktop.approveBuildTasks({
          projectId: project.id,
          tasks: tasks.map((task) => ({ ...task, title: task.title.trim(), instructions: task.instructions.trim(), check: task.check.trim(), files: task.files.map((file) => file.trim()).filter(Boolean) })),
          mode: chosenMode,
          cloud: chosenCloud,
          pace,
        }))}>
          <ModePicker mode={chosenMode} cloud={chosenCloud} settings={settings} choices={choices} disabled={busy} onMode={setMode} onCloud={pickCloud} />
        </TasksCard>}
        {queue && (step === 'build' || step === 'report') && <QueueCard queue={queue} report={step === 'report'} busy={busy}
          onContinue={() => void act(() => window.kaiDesktop.continueBuild(project.id))}
          onStop={() => void act(() => window.kaiDesktop.stopBuild(project.id))}
          onOpenConversation={onOpenConversation}
          onReviewChanges={onReviewChanges} />}
      </div>
    </div>

    <form className="bwm-compose" onSubmit={(event) => { event.preventDefault(); void send(message); }}>
      <Composer>
        <ComposerInput rows={1} aria-label="Message the Planner" placeholder={building ? 'Stop the build to change the plan' : step === 'report' ? 'Ask for the next change…' : step === 'describe' && !session ? 'What do you want to build?' : 'Answer, or say what to change…'} value={message} disabled={planning || building} onChange={(event) => setMessage(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void send(message); } }} />
        <ComposerToolbar actions={<UiButton type="submit" className="primary-button" aria-label="Send" disabled={busy || planning || building || !message.trim() || Boolean(blocked)}><ArrowUp size={15} /></UiButton>} />
      </Composer>
      {blocked && <small role="status">{blocked}</small>}
    </form>
  </div>;
}
