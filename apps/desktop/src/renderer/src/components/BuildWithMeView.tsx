import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { AssistantMarkdown, ThinkingBox } from './AssistantMarkdown';
import { buildChoice, defaultBuildMode, BUILD_STEPS, type AgentCapability, type AppSettings, type BuildAccess, type BuildCommit, type BuildMode, type BuildPace, type BuildTask, type BuildView, type IpcResponse, type RoleTarget } from '@kai/contracts';
import { Cloud, GitCommitHorizontal, Settings2, Gauge, LoaderCircle, RotateCcw, ShieldCheck, Sparkles, Wallet } from 'lucide-react';
import { unwrap } from '../types';
import { confirmDialog, promptDialog } from './AppDialog';
import { BuildTaskWatch } from './BuildTaskWatch';
import { BuildApprovals, type BuildApprovalRequest } from './BuildApprovals';
import { cloudChoices, cloudKey, helpLimitOptions, limitCannotCount, limitValue, NO_LIMIT, OTHER_AMOUNT, typedAmount, type CloudChoice } from './build-with-me';
import { BriefCard, ModePicker, MODE_NAMES, PACE_NAMES, QuestionsCard, QueueCard, TasksCard } from './BuildWithMeSteps';
import { Composer, ComposerInput, ComposerPause, ComposerSend, ComposerStop, ComposerToolbar } from './ui/Composer';
import { useRunActivity } from './use-run-activity';
import { IconButton } from './ui/IconButton';
import { OptionMenu } from './ui/OptionMenu';
import { ProjectBuild } from './ProjectBuild';
import { peekProjectHandoff } from './project-handoff';
import { PromptWandButton, usePromptWand } from './PromptWand';
import { UiButton } from './UiButton';
import { takeBuildLearning } from './build-learn';
import { Switch } from './ui/Switch';

const STEP_NAMES = { describe: 'Describe', brief: 'Brief', tasks: 'Tasks', build: 'Build', report: 'Report' } as const;
const REFRESH_MS = 1_500;

const COMMIT_KEY = 'kai.buildCommit';
const rememberedCommit = (): BuildCommit => (globalThis.localStorage?.getItem(COMMIT_KEY) === 'auto' ? 'auto' : 'ask');

/**
 * "Build with me": one conversation from a sentence to a checked change. The work is held by the main process; this
 * screen shows it and passes on what the person decides.
 */
export function BuildWithMeView({ project, settings, agentCapabilities, approvals, onRespond, onTaskConversations, onOpenConversation, onReviewChanges, streams }: {
  /** What each running conversation is writing and thinking right now, by conversation id. */
  streams?: { text: Record<string, string>; thinking: Record<string, string> };
  project: { id: string; name: string } | null;
  settings: AppSettings;
  agentCapabilities: AgentCapability[];
  /** Everything any run is waiting on; the ones belonging to this build are answered here. */
  approvals: BuildApprovalRequest[];
  onRespond: (requestId: string, approved: boolean, answer?: string) => void;
  /** Says which conversations this screen answers for, so they get no pop-up as well. */
  onTaskConversations: (ids: string[]) => void;
  onOpenConversation: (id: string) => void;
  onReviewChanges: () => void;
}): ReactNode {
  const [view, setView] = useState<BuildView>({ session: null, queue: null });
  const [choices, setChoices] = useState<CloudChoice[]>([]);
  const [mode, setMode] = useState<BuildMode | null>(null);
  const [cloud, setCloud] = useState<RoleTarget | null>(null);
  const [pace, setPace] = useState<BuildPace>('between');
  const [access, setAccess] = useState<BuildAccess>('ask');
  const [commit, setCommit] = useState<BuildCommit>(rememberedCommit);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [runOnItsOwn, setRunOnItsOwn] = useState(false);
  /** The task whose work is shown here, in place of the build's page. */
  const [watching, setWatching] = useState<string | null>(null);
  useEffect(() => { setWatching(null); }, [project?.id]);
  /** What KAI decided for the person while this screen was open: the build's own choices, written down as they happen. */
  const [decisions, setDecisions] = useState<Array<{ conversationId: string; message: string }>>([]);
  useEffect(() => { setDecisions([]); }, [project?.id]);
  useEffect(() => window.kaiDesktop.onAgentEvent?.(({ conversationId, event }) => {
    if (event.type === 'notice' && event.message.startsWith('KAI decided')) setDecisions((kept) => [...kept, { conversationId, message: event.message.replace(/^KAI decided:\s*/, '') }].slice(-200));
  }), []);
  /** One change at a time, or the project's whole feature list. */
  const [scope, setScope] = useState<'feature' | 'project'>('feature');
  // Studio and Crew open this screen on the whole project.
  useEffect(() => { setScope(project && peekProjectHandoff(project.id) ? 'project' : 'feature'); }, [project?.id]);
  const [maxHelp, setMaxHelp] = useState('1');
  const chooseHelpLimit = (value: string): void => {
    if (value !== OTHER_AMOUNT) { setMaxHelp(value); return; }
    void promptDialog({ title: 'Most to spend on cloud help in a build', label: 'Amount in dollars', initialValue: maxHelp === NO_LIMIT ? '' : maxHelp, placeholder: '50', confirmLabel: 'Set limit', validate: (text) => (typedAmount(text) === null ? 'Type an amount, such as 50 or 7.50.' : null) })
      .then((text) => { const amount = text === null ? null : typedAmount(text); if (amount !== null) setMaxHelp(amount); });
  };
  const [tasks, setTasks] = useState<BuildTask[]>([]);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const projectId = project?.id ?? null;
  const wand = usePromptWand(message, setMessage, projectId ?? '');
  const open = useRef(projectId);
  open.current = projectId;
  const teaching = useRef(false);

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
    teaching.current = false;
    if (projectId && globalThis.sessionStorage) {
      const learning = takeBuildLearning(globalThis.sessionStorage);
      if (learning.draft !== null) setMessage(learning.draft);
      if (learning.teach) { teaching.current = true; setPace('watch'); }
    }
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
  useEffect(() => { if (session && !teaching.current) setPace(session.pace); }, [session?.id, session?.pace]);
  useEffect(() => { setAccess(session?.access ?? 'ask'); }, [session?.id, session?.access]);
  useEffect(() => { setRunOnItsOwn(session?.runOnItsOwn === true); }, [session?.id, session?.runOnItsOwn]);
  // The choice made last carries to the next build, so it is picked once.
  useEffect(() => { setCommit(session?.queueId ? session.commit : rememberedCommit()); }, [session?.id, session?.commit, session?.queueId]);
  useEffect(() => { setMaxHelp(session?.maxHelpUsd === null ? NO_LIMIT : String(session?.maxHelpUsd ?? 1)); }, [session?.id, session?.maxHelpUsd]);

  const taskIds = (queue?.tasks ?? []).map((item) => item.conversationId).filter((id): id is string => Boolean(id)).join('\n');
  useEffect(() => {
    onTaskConversations(taskIds ? taskIds.split('\n') : []);
    return () => onTaskConversations([]);
  }, [taskIds, onTaskConversations]);
  const watchedTask = watching ? queue?.tasks.find((item) => item.conversationId === watching) : undefined;
  const taskDecisions = decisions.filter((item) => taskIds.split('\n').includes(item.conversationId));
  const waiting = approvals.filter((item) => taskIds.split('\n').includes(item.conversationId));

  // Whatever has just arrived, and the button that answers it, is at the end of the page, so the end comes into view.
  const body = useRef<HTMLDivElement>(null);
  const arrived = JSON.stringify([projectId, session?.step, session?.messages.length, session?.planning, error ?? session?.error, tasks.length, waiting.length, queue?.state, queue?.tasks.map((item) => item.state)]);
  useEffect(() => { if (body.current) body.current.scrollTop = body.current.scrollHeight; }, [arrived]);

  // The run on screen now: the Planner's, or the task being built.
  const runningId = session?.planning ?? (building ? queue?.tasks.find((task) => task.state === 'running')?.conversationId ?? null : null);
  const activity = useRunActivity(runningId, session?.planning ? session.updatedAt : undefined);
  const [pausedId, setPausedId] = useState<string | null>(null);
  const paused = Boolean(runningId) && pausedId === runningId;

  if (!project) return <div className="bwm"><h1 className="visually-hidden">Build with me</h1><p className="bwm-empty">Open a project to build with KAI.</p></div>;

  const chosenCloud = cloud ?? session?.cloud ?? choices[0]?.target ?? null;
  const chosenMode = mode ?? (session && session.messages.length ? session.mode : defaultBuildMode({ settings, cloud: chosenCloud }));
  const choice = buildChoice(chosenMode, { settings, cloud: chosenCloud });
  const blocked = 'unavailable' in choice ? choice.unavailable : null;
  const step = session?.step ?? 'describe';
  /** Sent whenever a build is told to go on, so it uses the choices on screen and not the ones it started with. */
  const helpNow = blocked ? undefined : { mode: chosenMode, cloud: chosenCloud, maxHelpUsd: limitValue(maxHelp) };
  const pickCloud = (key: string): void => setCloud(choices.find((item) => item.key === key)?.target ?? null);
  /** What the hidden options are set to, said on the button that opens them. */
  const optionsSummary = [
    chosenMode !== 'own' ? choices.find((item) => item.key === cloudKey(chosenCloud))?.label : '',
    chosenMode !== 'own' ? helpLimitOptions(maxHelp).find((option) => option.value === maxHelp)?.label : '',
    access === 'full' ? 'Full access' : 'Ask before commands',
    commit === 'auto' ? 'Auto commit' : 'I commit',
    PACE_NAMES[pace].name,
  ].filter(Boolean).join(' · ');
  const send = async (text: string): Promise<void> => {
    // Sent while the Planner or the build is running too: KAI reads the message against the run, answers questions
    // and keeps answers, corrections and new work, instead of refusing it.
    if (!text.trim() || busy || blocked || wand.enhancing) return;
    setMessage('');
    if (!await act(() => window.kaiDesktop.sendBuild({ projectId: project.id, text, mode: chosenMode, cloud: chosenCloud }))) setMessage(text);
  };
  /** Holds the run where it is. A build's task is also stopped from starting another turn. */
  const pause = async (): Promise<void> => {
    if (!runningId) return;
    setError(null);
    if (building) await window.kaiDesktop.pauseAuto({ conversationId: runningId }).catch(() => undefined);
    const held = await window.kaiDesktop.pauseAgent(runningId).then(unwrap).catch(() => false);
    if (held) setPausedId(runningId);
    else setError('This run cannot be paused from here. Use Stop to end it.');
  };
  const resume = async (): Promise<void> => {
    if (!runningId) return;
    if (building) await window.kaiDesktop.resumeAuto({ conversationId: runningId }).catch(() => undefined);
    await window.kaiDesktop.resumeAgent(runningId).catch(() => undefined);
    setPausedId(null);
  };
  const task = building ? queue?.tasks.findIndex((item) => item.state === 'running') ?? -1 : -1;
  const between = task >= 0 ? queue!.tasks[task]!.busyWith?.label : undefined;
  const doing = paused ? 'Paused. It carries on from the same point.'
    : planning ? `The Planner is working${activity.line ? ` · ${activity.line}` : ''}`
    : building ? `${task >= 0 ? `Task ${task + 1} of ${queue!.tasks.length}` : 'Starting the next task'}${between ? ` · ${between}` : activity.line ? ` · ${activity.line}` : ''}`
    : '';
  /** The pace is for the next approval, and for a build already under way. */
  const changePace = (value: BuildPace): void => {
    setPace(value);
    if (queue && session?.queueId) void act(() => window.kaiDesktop.setBuildPace(project.id, value));
  };
  const changeCommit = (value: BuildCommit): void => {
    setCommit(value);
    globalThis.localStorage?.setItem(COMMIT_KEY, value);
    if (session) void act(() => window.kaiDesktop.setBuildPace(project.id, pace, undefined, value));
  };
  const changeAccess = (value: BuildAccess): void => {
    setAccess(value);
    if (session) void act(() => window.kaiDesktop.setBuildPace(project.id, pace, value));
  };
  const changeRunOnItsOwn = (enabled: boolean): void => {
    setRunOnItsOwn(enabled);
    void act(() => window.kaiDesktop.setBuildPace(project.id, pace, undefined, undefined, enabled));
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
      {session && <IconButton aria-label="Start something new" title="Start something new" disabled={busy} onClick={() => void startOver()} icon={<RotateCcw size={14} />} />}
    </header>
    <div className="bwm-scope" role="tablist" aria-label="What to build">
      <UiButton type="button" role="tab" aria-selected={scope === 'feature'} className="bwm-scope-tab" onClick={() => setScope('feature')}>This feature</UiButton>
      <UiButton type="button" role="tab" aria-selected={scope === 'project'} className="bwm-scope-tab" onClick={() => setScope('project')}>Whole project</UiButton>
    </div>
    {scope === 'project' ? <ProjectBuild key={project.id} projectId={project.id} settings={settings} choices={choices} onOpenFeature={() => { setScope('feature'); void act(() => window.kaiDesktop.readBuild(project.id)); }} /> : <>
    <ol className="bwm-steps" aria-label="Steps">
      {BUILD_STEPS.map((item, index) => <li key={item} aria-current={item === step ? 'step' : undefined} className={BUILD_STEPS.indexOf(step) > index ? 'done' : ''}>{index + 1} {STEP_NAMES[item]}</li>)}
    </ol>

    {building && task >= 0 && <p className="bwm-health" role="status">Task {task + 1} of {queue!.tasks.length} · {activity.time || 'just started'} · {taskDecisions.length === 0 ? 'no decisions made for you' : `${taskDecisions.length} ${taskDecisions.length === 1 ? 'decision' : 'decisions'} made for you`} · {waiting.length > 0 ? `${waiting.length} ${waiting.length === 1 ? 'thing needs' : 'things need'} you` : 'nothing needs you'}</p>}
    <div className="bwm-body" ref={body}>
      {watchedTask && watching ? <div className="bwm-column"><BuildTaskWatch conversationId={watching} title={watchedTask.title} running={watchedTask.state === 'running'} decisions={taskDecisions.filter((item) => item.conversationId === watching).map((item) => item.message)} onBack={() => setWatching(null)} onOpenInWorkspace={onOpenConversation} /><BuildApprovals requests={waiting} onRespond={onRespond} /></div> : <div className="bwm-column">
        {!session && <p className="bwm-empty">Say what you want to build or change. The Planner reads the project, asks what it needs to know, and writes a one-page brief for you to correct. Nothing changes until you approve the tasks.</p>}
        {session?.messages.map((item) => <div key={item.id} className={`bwm-message ${item.role}`}><small>{item.role === 'you' ? 'You' : item.role === 'planner' ? 'Planner' : 'KAI'}</small>{item.role === 'you' ? <p>{item.text}</p> : <AssistantMarkdown text={item.text} />}</div>)}
        {session?.planning && streams?.thinking[session.planning] && <ThinkingBox text={streams.thinking[session.planning]!} live={planning} role="Planner" />}
        {planning && session?.planning && streams?.text[session.planning] && <div className="bwm-message planner"><small>Planner</small><AssistantMarkdown text={streams.text[session.planning]!} /></div>}
        {(error ?? session?.error) && <div className="bwm-card bwm-attention" role="alert">{error ?? session?.error}</div>}

        {!planning && session && step === 'describe' && session.questions.length > 0 && <QuestionsCard key={session.messages.at(-1)?.id} questions={session.questions} busy={busy || Boolean(blocked)} onAnswer={(text) => void send(text)} />}
        {!planning && session?.brief && step === 'brief' && <BriefCard key={JSON.stringify(session.brief)} brief={session.brief} busy={busy || Boolean(blocked)} onApprove={(brief) => void act(() => window.kaiDesktop.approveBuildBrief({ projectId: project.id, brief }))} />}
        {!planning && session && step === 'tasks' && session.brief && tasks.length === 0 && <div className="bwm-actions"><UiButton type="button" className="primary-button" disabled={busy} onClick={() => void act(() => window.kaiDesktop.approveBuildBrief({ projectId: project.id, brief: session.brief! }))}>Write the tasks again</UiButton></div>}
        {!planning && session && step === 'tasks' && tasks.length > 0 && <TasksCard tasks={tasks} pace={pace} busy={busy} blocked={blocked} onChange={setTasks} onPace={changePace} onApprove={() => void act(() => window.kaiDesktop.approveBuildTasks({
          projectId: project.id,
          tasks: tasks.map((task) => ({ ...task, title: task.title.trim(), instructions: task.instructions.trim(), check: task.check.trim(), files: task.files.map((file) => file.trim()).filter(Boolean) })),
          mode: chosenMode,
          cloud: chosenCloud,
          pace,
          access,
          commit,
          maxHelpUsd: limitValue(maxHelp),
        }))}>
          <ModePicker mode={chosenMode} cloud={chosenCloud} settings={settings} choices={choices} disabled={busy} onMode={setMode} onCloud={pickCloud} />
        </TasksCard>}
        {queue && (step === 'build' || step === 'report') && <QueueCard queue={queue} report={step === 'report'} busy={busy}
          onAction={(taskId, action, change) => void act(() => window.kaiDesktop.actOnBuildTask(project.id, taskId, action, change, helpNow))}
          onContinue={(next) => void act(() => window.kaiDesktop.continueBuild(project.id, next, helpNow))}
          onOpenConversation={setWatching}
          onExplain={async (taskId) => unwrap(await window.kaiDesktop.explainBuildTask(project.id, taskId)).text}
          onReviewChanges={onReviewChanges} />}
        <BuildApprovals requests={waiting} onRespond={onRespond} />
      </div>}
    </div>

    <form className="bwm-compose" onSubmit={(event) => { event.preventDefault(); void send(message); }}>
      <Composer onItsOwn={runOnItsOwn} tone={paused ? 'waiting' : 'idle'} status={doing ? <>{!paused && <LoaderCircle size={13} className="spin" />}<span className="bwm-doing">{doing}</span><span className="bwm-time">{activity.steps ? `${activity.steps} ${activity.steps === 1 ? 'step' : 'steps'} · ` : ''}{activity.time}</span></> : undefined}>
        <ComposerInput rows={1} aria-label="Message the Planner" placeholder={building ? 'Ask about the build, or say what to change for the next tasks…' : planning ? 'The Planner is working — ask, answer, or steer…' : step === 'report' ? 'Ask for the next change…' : step === 'describe' && !session ? 'What do you want to build?' : 'Answer, or say what to change…'} value={message} disabled={wand.enhancing} onChange={(event) => setMessage(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void send(message); } }} />
        <ComposerToolbar
          leading={<>
            <OptionMenu ariaLabel="Who does the work" icon={<Cloud size={14} />} disabled={planning || building} value={chosenMode} onChange={setMode} options={(Object.keys(MODE_NAMES) as BuildMode[]).map((value) => ({ value, label: MODE_NAMES[value].name, description: MODE_NAMES[value].note }))} />
            <IconButton aria-label="Build options" title={`Build options: ${optionsSummary}`} aria-expanded={optionsOpen} active={optionsOpen} onClick={() => setOptionsOpen((open) => !open)} icon={<Settings2 size={14} />} />
          </>}
          actions={<><PromptWandButton wand={wand} disabled={planning || building} />{planning || building
            ? <>
              {runningId && <ComposerPause paused={paused} onPause={() => void pause()} onResume={() => void resume()} />}
              <ComposerStop label={planning ? 'Stop the Planner' : 'Stop the build'} onClick={() => { setPausedId(null); void act(() => window.kaiDesktop.stopBuild(project.id)); }} />
            </>
            : <ComposerSend submit label="Send" disabled={busy || wand.enhancing || !message.trim() || Boolean(blocked)} />}</>}
        />
        {optionsOpen && <div className="bwm-build-options" aria-label="Build options">
          {chosenMode !== 'own' && choices.length > 0 && <div><span>Cloud model</span><OptionMenu ariaLabel="Cloud model" icon={<Sparkles size={14} />} disabled={planning || building} value={cloudKey(chosenCloud)} onChange={pickCloud} options={choices.map((item) => ({ value: item.key, label: item.label }))} /></div>}
          {chosenMode !== 'own' && <div><span>Cloud help limit</span><OptionMenu ariaLabel="Most to spend on cloud help in a build" icon={<Wallet size={14} />} disabled={planning || building} value={maxHelp} onChange={chooseHelpLimit} title={limitCannotCount(chosenCloud) ? 'This command-line agent reports no cost, so the limit cannot stop it.' : 'The most cloud advice, review and takeover may cost in one build'} options={helpLimitOptions(maxHelp)} /></div>}
          <div><span>Commands</span><OptionMenu ariaLabel="Access" icon={<ShieldCheck size={14} />} disabled={planning} value={access} onChange={changeAccess} options={[
              { value: 'ask' as BuildAccess, label: 'Ask before commands', description: 'KAI asks before it runs anything on this computer.' },
              { value: 'full' as BuildAccess, label: 'Full access', description: 'Runs commands without asking. A build still never commits or publishes, and asks before destroying.' },
            ]} /></div>
          <label className="flex items-center justify-between gap-3"><span className="min-w-0"><strong className="block text-xs">On its own</strong><small className="text-[var(--text-dim)]">Runs without asking you. Publishing, deploying and destructive commands are refused.</small>{runOnItsOwn && <small className="block text-[var(--text-dim)]">Claude gets a limited command list; Codex keeps its sandbox. Other command-line agents keep asking. File-scoped CLI tasks also keep asking.</small>}</span><Switch checked={runOnItsOwn} disabled={planning} onChange={(event) => changeRunOnItsOwn(event.target.checked)} /></label>
          <div><span>Commits</span><OptionMenu ariaLabel="Commits" icon={<GitCommitHorizontal size={14} />} disabled={planning} value={commit} onChange={changeCommit} options={[
              { value: 'ask' as BuildCommit, label: 'I commit', description: 'Nothing is committed until you press Commit.' },
              { value: 'auto' as BuildCommit, label: 'Auto commit', description: 'KAI commits each task that passes, on the build’s own branch. It never pushes.' },
            ]} /></div>
          <div><span>How much on its own</span><OptionMenu ariaLabel="How much on its own" icon={<Gauge size={14} />} disabled={planning} value={pace} onChange={changePace} options={(Object.keys(PACE_NAMES) as BuildPace[]).map((value) => ({ value, label: PACE_NAMES[value].name, description: PACE_NAMES[value].note }))} /></div>
        </div>}
      </Composer>
      {blocked && <small role="status">{blocked}</small>}
      {wand.error && <small role="alert">{wand.error}</small>}
    </form>
    </>}
  </div>;
}
