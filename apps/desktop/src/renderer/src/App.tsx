import { setSendKey } from './send-key';
import { hydrateLeadConversation, leadChatTitle, leadResultReview, handoffResult, type LeadHandoff } from './components/lead-delivery';
import { useLeadHandoff } from './components/use-lead-handoff';
import { useLeadCompletion } from './components/use-lead-completion';
import { readSelection } from './components/LeadModelControls';
import { deliverySettings, leadProgressContext } from './components/lead-completion';
import { WorkspaceCodePanel } from './components/WorkspaceCodePanel';
import { leadHandoffInstructions, leadHandoffMode, runnableLeadTask, builderForLead } from './components/lead-handoff';
import { useLeadEdits } from './components/use-lead-edits';
import { leadDevelopmentPrompt, hasLeadEdit } from './components/lead-edit-prompt';
import { isLeadRecoveryRequest, markLeadRecoveryReply, LEAD_RECOVERY_PREFIX } from './components/lead-recovery';
import { loadLeadBuilderEvidence } from './components/lead-builder-evidence';
import { preferredConversationId } from './workspace-conversation';
import { AlertTriangle, RefreshCw, ShieldCheck, X } from 'lucide-react';
import { Dialog } from './components/ui/Dialog';
import { isCrewConversation } from './crew-conversation';
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode, type SetStateAction } from 'react';
import { startingTargets } from './model-team';
import { LOCAL_BUILDER_ROUNDS, briefFromLaunchPrompt, describeRole, leadCoachPrompt, mergePlanProgress, stepModelChoices, type GuidedRunOverride } from './components/guided-build-engine';
import { buildLeadModelInventory, hasLocalBuilderRun, shouldConfirmLeadDraftReplacement } from './components/lead-model-selection';
import { providerChoiceKey, withComposerModel, workspaceConnection, workspaceProviders } from './conversation-api-provider';
import { CODE_WRITER_KEY, codeWriterFor, loadLastCodeWriter } from './code-writer-choice';
import { BuildWithMeView } from './components/BuildWithMeView';
import { localFirstConnection } from '@kai/contracts';
import { authoritativeLeadFiles, buildLeadRequestText, isLeadUiRequest, LEAD_DESIGN_FILES, LEAD_SPEC_FILES } from './components/lead-project-context';
import { isLeadIdeaRequest, leadIdeaCoachPrompt, type LeadIdeaProposal } from './components/lead-idea-proposal';
import { appendMarkdownEntry, leadIdeaFileChanges, leadProposalGuidedSteps, lineContentDiff } from './components/lead-idea-files';
import { LEAD_IDEA_CODE_SCAN_MAX_BYTES, leadIdeaScanCandidates, rankRelevantLeadIdeaCode } from './components/lead-idea-code-search';
import type {
  AgentCapability,
  AgentTeam,
  AgentId,
  AutonomyMode,
  BootstrapPayload,
  CheckpointReview,
  CompareRun,
  ConfigBackup,
  ConversationRecord,
  GuidedBuild,
  RoleTarget,
  ContextChip,
  ContextPreview,
  CredentialStatus,
  DirectApiCapability,
  ExecutionMode,
  LogEntry,
  ProjectPreferences,
  ReasoningEffort,
  RecoveryResume,
  HelperChoice,
  ResponseStyle,
  RouteMode,
  SettingsUpdate,
  SetupCheck,
  SetupStatus,
  SkillSummary,
  PlaywrightViewportStatus,
  TeamPlanDraft,
} from '@kai/contracts';
import { compactThresholdFor, modelContextFor, experienceProfile, CLI_EFFORT_LEVELS, COMPACTION_WARNING_TOKENS, REASONING_LABEL, helperChoiceSchema, responseStyleSchema, effortFitsAgent, modelBelongsToOtherAgent, contextChipSchema, estimateConversationTokens, skillSummarySchema, THEME_MODES, themeFamily, architectSplitActive, boardCardSchema, RESPONSE_STYLES, HELPER_CHOICES, ACCESS_LEVELS, REASONING_EFFORTS, type ThemeMode } from '@kai/contracts';
import { StatusBar } from './components/StatusBar';
import { hasArchitectConversation } from '@kai/contracts';
import { applyColorOverrides, loadColorOverrides } from './custom-colors';
import { applyAppearance, clampScale, loadAppearance, saveAppearance, type Appearance } from './appearance';
import { CommandPalette, ConversationSidebar, NavigationRail, TitleBar, navigation, type CommandPaletteItem } from './components/Chrome';
import { ReviewView } from './components/ReviewView';
import { ImportView } from './components/ImportView';
import { HistoryView, ProjectsView, ServiceView, WorkflowsView } from './components/Pages';
import { CrewView } from './components/CrewView';
import { Cognitive1Panel } from './components/Cognitive1Panel';
import { ProxyPanel } from './components/ProxyView';
import { RulesView } from './components/RulesView';
import { SettingsView } from './components/SettingsView';
import { CodeView } from './components/CodeView';
import { MarkdownProjectContext } from './components/Markdown';
import { GitView } from './components/GitView';
import { CommandsView } from './components/CommandsView';
import { TasksView } from './components/TasksView';
import { StudioView } from './components/StudioView';
import { NEW_TAB, adoptSplit, readLastSplit, readStoredSplit } from './components/architect-settings';
import { TerminalView } from './components/TerminalView';
import { PreviewView } from './components/PreviewView';
import { RightPane } from './components/RightPane';
import { UrgentBanner } from './components/CoordinationPanel';
import { UpdateBanner } from './components/UpdatesPanel';
import { OperationsView, type OperationsTab } from './components/OperationsView';
import { settleWithin } from './async-deadline';
import { UsageView } from './components/UsageView';
import {
  WorkspaceView,
  type WorkspaceSendOptions,
  type WorkspaceCommandKind,
  type WorkspaceCommandRequest,
} from './components/Workspace';
import { savedTaskIntent, type TaskIntent } from './components/personas';
import { GraphView } from './components/GraphView';
import { composerSettingsFor } from './components/composer-settings';
import { TourGuide } from './components/TourGuide';
import { TOUR_STORAGE_KEY, parseTourProgress, type TourProgress } from './tour-lessons';
import { clamp, unwrap, type ViewId } from './types';
import { rememberAgentModels } from './model-choices';
import { liveOpenTabs, readOpenTabs, writeOpenTabs } from './open-tabs';
import { rememberClosedTab, takeClosedTab } from './closed-tabs';
import { usePersistentChoice, usePersistentFlag } from './persistent-choice';
import { confirmDialog, DialogHost, optionDialog } from './components/AppDialog';
import { TooltipLayer } from './components/TooltipLayer';
import { isApprovalForConversation, shouldHandleAgentEvent } from './agent-events';
import { approvalActions } from './approval-actions';
import { AUTO_STOP_WAIT_MS, canPauseRun, canResumeRun, canStopRun, STOP_STILL_RUNNING_MS, type RunControlState } from './run-controls';
import { rememberAgentChoice, rememberedAgentChoice, startupAgentChoice } from './agent-memory';
import { SetupPanel } from './components/SetupPanel';
import { ShortcutSheet } from './components/ShortcutSheet';
import { matchingShortcutAction, shortcutLabel, shortcutsWithDefaults } from './shortcuts';
import { loadComposerQueue, queuedPromptWasAccepted, QUEUE_KEY, type QueuedPrompt } from './components/composer-queue';
import { UiButton } from './components/UiButton';

const emptyCredentials: CredentialStatus = { available: false, ids: [] };

interface PendingApproval {
  conversationId: string;
  requestId: string;
  title: string;
  detail: string;
  risk: 'low' | 'medium' | 'high';
  tool?: string;
  /** Set when the run is asking about itself, so the dialog offers these answers instead of allow and deny. */
  runQuestion?: { continueLabel: string; finishLabel: string };
  /** Set when the model asked a question via `ask_user`: the choices to show instead of allow/deny buttons. */
  options?: string[];
  /** Whether a typed answer is also acceptable for an `options` question, not only one of the choices. */
  allowFreeText?: boolean;
}

interface ComposerSelection {
  agent: AgentId;
  execution: ExecutionMode;
  route: RouteMode;
  autonomy: AutonomyMode;
  model: string;
  /** Thinking effort for this conversation; empty means the CLI's own default. */
  reasoning?: ReasoningEffort | '';
  /** How the agent words its replies in this conversation. */
  style?: ResponseStyle;
  /** How many helper agents this conversation's runs may use; auto lets the agent decide. */
  helpers?: HelperChoice;
  /** The provider that writes the code for this conversation; empty means the chat's own model does. */
  codeWriter?: string;
  /** The composer's Task selector for this conversation. */
  intent?: TaskIntent;
  /** The chosen recipe inside each Task selector, for this conversation. */
  recipes?: Record<string, string>;
  /** API provider selected for this conversation; the Settings default is not changed. */
  apiProvider?: string;
}

const COMPOSER_SELECTIONS_KEY = 'kai.composerSelections.v1';
/** The last Task/Recipe used anywhere, which is what a brand-new conversation starts with. */
const LAST_TASK_KEY = 'kai.composer.intent';
const LAST_RECIPES_KEY = 'kai.composer.recipes';
const COMPOSER_DRAFTS_KEY = 'kai.composerDrafts.v1';
const COMPOSER_CONTEXTS_KEY = 'kai.composerContexts.v1';
/**
 * The composer choices last used anywhere, across windows: agent, mode, route, access and the model for that pair.
 * Window storage is per-window on purpose, so a window opened anew would otherwise start at the app's defaults.
 */
const LAST_COMPOSER_CHOICE_KEY = 'kai.composerChoice.last.v1';
/** How long startup may wait on its own calls before saying so, generous because it starts services as well. */
const STARTUP_TIMEOUT_MS = 60_000;

interface ComposerContextDraft {
  selectedFiles: string[];
  contextChips: ContextChip[];
  selectedSkills: SkillSummary[];
}

const emptyComposerContext: ComposerContextDraft = { selectedFiles: [], contextChips: [], selectedSkills: [] };

function windowStorageKey(key: string, windowId?: number): string { return windowId === undefined ? key : `${key}:window:${windowId}`; }

function loadComposerContexts(windowId?: number): Record<string, ComposerContextDraft> {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(windowStorageKey(COMPOSER_CONTEXTS_KEY, windowId)) ?? '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed).flatMap(([key, value]) => {
      if (!value || typeof value !== 'object') return [];
      const draft = value as Partial<ComposerContextDraft>;
      return [[key, {
        selectedFiles: Array.isArray(draft.selectedFiles) ? draft.selectedFiles.filter((file): file is string => typeof file === 'string') : [],
        contextChips: Array.isArray(draft.contextChips) ? draft.contextChips.flatMap((chip) => {
          const parsed = contextChipSchema.safeParse(chip);
          return parsed.success ? [parsed.data] : [];
        }) : [],
        selectedSkills: Array.isArray(draft.selectedSkills) ? draft.selectedSkills.flatMap((skill) => {
          const parsed = skillSummarySchema.safeParse(skill);
          return parsed.success ? [parsed.data] : [];
        }) : [],
      }]];
    }));
  } catch {
    return {};
  }
}

function loadComposerDrafts(windowId?: number): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(windowStorageKey(COMPOSER_DRAFTS_KEY, windowId)) ?? '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
  } catch {
    return {};
  }
}

function projectFileLinkPath(href: string, projectRoot: string): string {
  let path = href;
  if (/^file:\/\//i.test(path)) {
    try { path = decodeURIComponent(new URL(path).pathname); } catch { /* Let the file reader report an invalid link. */ }
  }
  path = path.replace(/#.*$/, '').replace(/:\d+(?:-\d+)?$/, '').replace(/\\/g, '/').replace(/^\/(?=[a-z]:\/)/i, '');
  const root = projectRoot.replace(/\\/g, '/').replace(/\/$/, '');
  if (path.toLowerCase().startsWith(`${root.toLowerCase()}/`)) return path.slice(root.length + 1);
  return path.replace(/^\//, '');
}

/**
 * The model a conversation may use with this agent and mode. A saved model survives only while it still fits: a name
 * that belongs to another agent (what was left behind when the agent was switched) is dropped, so a Claude run is
 * never launched on a Codex model.
 */
function modelFor(agent: AgentId, execution: ExecutionMode, model: string | undefined): string {
  if (!model) return '';
  if (execution === 'cli' && agent === 'codex') {
    if (model === 'gpt-6-sol') return 'gpt-5.6-sol';
    if (model === 'gpt-6-luna') return 'gpt-5.6-luna';
  }
  return execution === 'cli' && modelBelongsToOtherAgent(agent, model) ? '' : model;
}

const RESPONSE_STYLE_KEY = 'kai.responseStyle.v1';

/** The wording a new conversation starts with: the one the person last chose, or plain words. */
function loadDefaultResponseStyle(): ResponseStyle {
  try {
    const parsed = responseStyleSchema.safeParse(window.localStorage.getItem(RESPONSE_STYLE_KEY));
    return parsed.success ? parsed.data : 'plain';
  } catch {
    return 'plain';
  }
}

const HELPERS_KEY = 'kai.helpers.v1';

/** The Agents choice a new conversation starts with: the one the person last chose, or auto. */
function loadDefaultHelperChoice(): HelperChoice {
  try {
    const parsed = helperChoiceSchema.safeParse(window.localStorage.getItem(HELPERS_KEY));
    return parsed.success ? parsed.data : 'auto';
  } catch {
    return 'auto';
  }
}

function reasoningFor(agent: AgentId, execution: ExecutionMode, reasoning: string | undefined): ReasoningEffort | '' {
  if (execution === 'api') return reasoning === 'none' || reasoning === 'low' ? reasoning : '';
  return execution === 'cli' && effortFitsAgent(agent, reasoning) ? reasoning : '';
}

/** The last Task/Recipe used, read once at startup; a new conversation inherits it. */
function loadLastTaskChoice(): { intent: TaskIntent; recipes: Record<string, string> } {
  try {
    const raw = JSON.parse(window.localStorage.getItem(LAST_RECIPES_KEY) ?? '{}') as unknown;
    const recipes = raw && typeof raw === 'object' && !Array.isArray(raw)
      ? Object.fromEntries(Object.entries(raw as Record<string, unknown>).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
      : {};
    return { intent: savedTaskIntent(window.localStorage.getItem(LAST_TASK_KEY)), recipes };
  } catch {
    return { intent: 'ask', recipes: {} };
  }
}

/** The last composer choices used in any window, read once at startup for a window with no choices of its own. */
function loadLastComposerChoice(): { autonomy?: AutonomyMode; agent?: AgentId; execution?: ExecutionMode; model?: string; style?: ResponseStyle; helpers?: HelperChoice; apiProvider?: string; reasoning?: ReasoningEffort | '' } {
  try {
    const raw: unknown = JSON.parse(window.localStorage.getItem(LAST_COMPOSER_CHOICE_KEY) ?? '{}');
    if (!raw || typeof raw !== 'object') return {};
    const value = raw as Record<string, unknown>;
    const autonomy = ACCESS_LEVELS.find((level) => level.value === value.autonomy)?.value;
    return {
      ...(autonomy ? { autonomy } : {}),
      ...(typeof value.agent === 'string' ? { agent: value.agent as AgentId } : {}),
      ...(value.execution === 'cli' || value.execution === 'api' ? { execution: value.execution } : {}),
      ...(typeof value.model === 'string' ? { model: value.model } : {}),
      ...(typeof value.style === 'string' && RESPONSE_STYLES.includes(value.style as ResponseStyle) ? { style: value.style as ResponseStyle } : {}),
      ...(typeof value.helpers === 'string' && HELPER_CHOICES.includes(value.helpers as HelperChoice) ? { helpers: value.helpers as HelperChoice } : {}),
      // The chosen connection (gateway, Direct "my key", a local route) and the reasoning effort are modes too, and a
      // brand-new window or a relaunch must keep them rather than snapping back to the gateway default.
      ...(typeof value.apiProvider === 'string' && value.apiProvider ? { apiProvider: value.apiProvider } : {}),
      ...(REASONING_EFFORTS.includes(value.reasoning as ReasoningEffort) ? { reasoning: value.reasoning as ReasoningEffort } : {}),
    };
  } catch {
    return {};
  }
}

function loadComposerSelections(windowId?: number): Record<string, ComposerSelection> {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(windowStorageKey(COMPOSER_SELECTIONS_KEY, windowId)) ?? '{}');
    if (!parsed || typeof parsed !== 'object') return {};
    return Object.fromEntries(Object.entries(parsed as Record<string, ComposerSelection>).map(([key, selection]) => [
      key,
      { ...selection, model: modelFor(selection.agent, selection.execution, selection.model), reasoning: reasoningFor(selection.agent, selection.execution, selection.reasoning) },
    ]));
  } catch {
    return {};
  }
}

export function App(): ReactNode {
  const [bootstrap, setBootstrap] = useState<BootstrapPayload | null>(null);
  const [conversations, setConversations] = useState<ConversationRecord[]>([]);
  const [selectedLeadChats, setSelectedLeadChats] = useState<Record<string, string>>({});
  const [leadBuilderModes, setLeadBuilderModes] = useState<Record<string, boolean>>({});
  const [activeConversationId, setActiveConversationId] = useState<string | null>(null);
  // The tabs that were open when KAI was last closed come back with it, not only the one that was active.
  const [openConversationIds, setOpenConversationIds] = useState<string[]>([]);
  const [closedTabNotice, setClosedTabNotice] = useState<{ id: string; title: string } | null>(null);
  useEffect(() => {
    if (!closedTabNotice) return undefined;
    const timer = window.setTimeout(() => setClosedTabNotice(null), 8_000);
    return () => window.clearTimeout(timer);
  }, [closedTabNotice]);
  const [credentials, setCredentials] = useState<CredentialStatus>(emptyCredentials);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [agentCapabilities, setAgentCapabilities] = useState<AgentCapability[]>([]);
  const [directApiCapability, setDirectApiCapability] = useState<DirectApiCapability | null>(null);
  const [setupStatus, setSetupStatus] = useState<SetupStatus | null>(null);
  const [setupOpen, setSetupOpen] = useState(false);
  const [projectPreferences, setProjectPreferences] = useState<ProjectPreferences | null>(null);
  const [contextPreview, setContextPreview] = useState<ContextPreview | null>(null);
  const [workspaceFilePath, setWorkspaceFilePath] = useState<string | null>(null);
  const [workspaceSurface, setWorkspaceSurface] = useState<'conversation' | 'code'>(() => {
    try { return localStorage.getItem('kai.workspace.surface') === 'code' ? 'code' : 'conversation'; } catch { return 'conversation'; }
  });
  const [workspaceFollow, setWorkspaceFollow] = useState(true);
  const [workspaceFileLine, setWorkspaceFileLine] = useState<number | undefined>();
  const [workspaceFileDirty, setWorkspaceFileDirty] = useState(false);
  // The same hand-off for a board card, rather than a file. The card travels whole, because the Studio is the view
  // that holds the board: the Code view is pointed at the card rather than left to look it up in another project.
  const [codeLearnRequest, setCodeLearnRequest] = useState<{ cardId: string; title: string; stale: boolean; staleReason: string | null; nonce: number } | null>(null);
  const [codeOpenRequest, setCodeOpenRequest] = useState<{ path: string; paths?: string[]; nonce: number } | null>(null);
  const [contextPreviewLoading, setContextPreviewLoading] = useState(false);
  const [selectedAgent, setSelectedAgent] = useState<AgentId>('codex');
  const signInAttempt = useRef(0);
  const [executionMode, setExecutionMode] = useState<ExecutionMode>('cli');
  const [selectedRoute, setSelectedRoute] = useState<RouteMode>('direct');
  const [selectedAutonomy, setSelectedAutonomy] = useState<AutonomyMode>('ask');
  // KAI opens on the screen it was closed on.
  const [view, setView] = usePersistentChoice<ViewId>('kai.view', 'workspace', navigation.map((item) => item.id));
  const [selectLeadNonce, setSelectLeadNonce] = useState(0);
  const [leadStudioHandoffProjectId, setLeadStudioHandoffProjectId] = useState<string | null>(null);
  // The Studio stays mounted once it has been opened, hidden rather than torn down when another screen is shown. A
  // design build runs inside it, and leaving it used to cancel the build: a trip to the composer, or anywhere else,
  // ended a run that was drawing, and coming back found it idle. The Code view is kept the same way.
  const [studioKept, setStudioKept] = useState(false);
  const [studioCardRequest, setStudioCardRequest] = useState<{ projectId: string; cardId: string; nonce: number } | null>(null);
  const [studioFirstRunRequest, setStudioFirstRunRequest] = useState<{ nonce: number } | null>(null);
  useEffect(() => { if (view === 'studio') setStudioKept(true); }, [view]);
  // The guided tour's progress is a per-viewer convenience, so it lives in this window's storage, not in settings.
  const [tourProgress, setTourProgress] = useState<TourProgress>(() => {
    try {
      return parseTourProgress(window.localStorage.getItem(TOUR_STORAGE_KEY));
    } catch {
      return parseTourProgress(null);
    }
  });
  const [tourListOpen, setTourListOpen] = useState(false);
  function changeTourProgress(next: TourProgress): void {
    setTourProgress(next);
    try {
      window.localStorage.setItem(TOUR_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // The tour still works for this session if storage is unavailable.
    }
  }
  // A plan the Project Studio built from the board, carried to the Workflows page so it opens for review there.
  const [incomingTeamPlan, setIncomingTeamPlan] = useState<TeamPlanDraft | null>(null);
  const [interruptedRuns, setInterruptedRuns] = useState(0);
  const [terminalOpen, setTerminalOpen] = usePersistentFlag('kai.terminalOpen', false);
  /** Shells an agent started while the terminal was closed. It does not open on its own; this is what says so. */
  const [agentTerminals, setAgentTerminals] = useState(0);
  const [appearance, setAppearanceState] = useState<Appearance>(loadAppearance);
  const [terminalCommand, setTerminalCommand] = useState<{ command: string; nonce: number } | null>(null);
  const [settingsDestination, setSettingsDestination] = useState<{ category: 'connections' | 'services'; nonce: number } | null>(null);
  // The composer's "Plan in Studio" request. The nonce makes a second press work even for the same project: the
  // Studio opens a fresh plan each time rather than treating the request as one it has already handled.
  const [crewGoalRequest, setCrewGoalRequest] = useState<{ goal: string; nonce: number } | null>(null);
  const [crewConversationFocus, setCrewConversationFocus] = useState<{ runId: string | null; nonce: number } | null>(null);
  const [studioPlanRequest, setStudioPlanRequest] = useState<{ projectId: string; nonce: number } | null>(null);
  const [previewOpen, setPreviewOpen] = useState(() => {
    try {
      return window.localStorage.getItem('kai.previewOpen') === 'true';
    } catch {
      return false;
    }
  });
  const [terminalHeight, setTerminalHeight] = useState(() => {
    try {
      return clamp(Number(window.localStorage.getItem('kai.terminalHeight')) || 260, 140, 700);
    } catch {
      return 260;
    }
  });
  const [modelChoices, setModelChoices] = useState<Record<string, string>>({});
  const [contextOpen, setContextOpen] = useState(() => {
    try {
      return window.localStorage.getItem('kai.contextOpen') === 'true';
    } catch {
      return false;
    }
  });
  const [threadsOpen, setThreadsOpen] = useState(() => {
    try {
      return window.localStorage.getItem('kai.threadsOpen') === 'true';
    } catch {
      return false;
    }
  });
  const [sidebarWidth, setSidebarWidth] = useState(() => {
    try {
      return clamp(Number(window.localStorage.getItem('kai.sidebarWidth')) || 248, 190, 480);
    } catch {
      return 248;
    }
  });
  const [contextWidth, setContextWidth] = useState(() => {
    try {
      return clamp(Number(window.localStorage.getItem('kai.contextWidth')) || 286, 300, 760);
    } catch {
      return 286;
    }
  });
  const [previewWidth, setPreviewWidth] = useState(() => {
    try {
      return clamp(Number(window.localStorage.getItem('kai.previewWidth')) || 460, 340, 760);
    } catch {
      return 460;
    }
  });
  const [resizing, setResizing] = useState<'sidebar' | 'context' | 'preview' | null>(null);
  /**
   * The status sentence shown while something is in flight, paired with the token of the call that set it. The
   * token is what makes clearing safe: every caller clears in a `finally`, so without it a slow caller finishing
   * late wipes a message a newer caller has already put up.
   */
  const [busy, setBusy] = useState<{ token: number; message: string } | null>({ token: 0, message: 'Starting KAI' });
  const busyToken = useRef(0);
  const [runningConversationIds, setRunningConversationIds] = useState<string[]>([]);
  const [pausedConversationIds, setPausedConversationIds] = useState<string[]>([]);
  /**
   * Conversations where an Auto run has stopped and is waiting for a person: a cap reached, a repeated wall, an
   * approval, no provider left. Auto keeps its session alive across turns, so from the composer's side this is a run
   * paused on you — and it is the reason Resume has to stay reachable once Auto's own buttons are gone.
   */
  const [autoWaitingConversationIds, setAutoWaitingConversationIds] = useState<string[]>([]);
  const [failedConversationIds, setFailedConversationIds] = useState<string[]>([]);
  const [streamingTextByConversation, setStreamingTextByConversation] = useState<Record<string, string>>({});
  /** The model's reasoning while it is reasoning, per conversation: shown live, dropped as soon as it acts or answers. */
  const [thinkingByConversation, setThinkingByConversation] = useState<Record<string, string>>({});
  const [composerDrafts, setComposerDrafts] = useState<Record<string, string>>(loadComposerDrafts);
  const [composerContexts, setComposerContexts] = useState<Record<string, ComposerContextDraft>>(loadComposerContexts);
  const [composerSelections, setComposerSelections] = useState<Record<string, ComposerSelection>>(loadComposerSelections);
  /**
   * A synchronous mirror of `composerSelections`. A run starts in the same tick the tab it belongs to is created,
   * before React has rendered the entry that tab was given; reading the ref is what lets that first run use the
   * choices the person had on screen instead of the defaults the new record carries.
   */
  const composerSelectionsRef = useRef<Record<string, ComposerSelection>>({});
  composerSelectionsRef.current = composerSelections;
  /** The last Task/Recipe used, so a new conversation starts where the person left off. */
  const [lastTaskChoice, setLastTaskChoice] = useState(loadLastTaskChoice);
  const [queuedPromptsByConversation, setQueuedPromptsByConversation] = useState<Record<string, QueuedPrompt[]>>({});
  const [composerQueueReady, setComposerQueueReady] = useState(false);
  const [playwrightViewport, setPlaywrightViewport] = useState<PlaywrightViewportStatus | null>(null);
  const [repairingPlaywrightViewport, setRepairingPlaywrightViewport] = useState(false);
  const dispatchingQueuedConversations = useRef(new Set<string>());
  const localRunsInFlight = useRef(new Set<string>());
  /**
   * Which run currently owns each conversation's client-side state.
   *
   * A run that was stopped from outside — by Stop everything — may still be waiting on a call that eventually
   * returns. Its `finally` would then clear the state of whatever run replaced it, so only the run whose
   * generation is still the current one is allowed to clean up.
   */
  const runGeneration = useRef(new Map<string, number>());
  const [pendingApprovals, setPendingApprovals] = useState<PendingApproval[]>([]);
  // The conversations Build with me answers for on its own screen.
  const [buildConversationIds, setBuildConversationIds] = useState<string[]>([]);
  const [agentNotice, setAgentNotice] = useState<string | null>(null);
  const [proxyContinuationAgent, setProxyContinuationAgent] = useState<AgentId | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [leadErrors, setLeadErrors] = useState<Record<string, string>>({});
  const leadIdeaSnapshots = useRef(new Map<string, Record<string, { hash: string; content: string; eol: 'lf' | 'crlf'; bom: boolean } | null>>());
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [shortcutSheetOpen, setShortcutSheetOpen] = useState(false);
  const [workspaceCommand, setWorkspaceCommand] = useState<WorkspaceCommandRequest | null>(null);
  const [operationsTab, setOperationsTab] = useState<OperationsTab>('recovery');
  const started = useRef(false);
  const commandNonce = useRef(0);
  const resizeOrigin = useRef<{ kind: 'sidebar' | 'context' | 'preview'; x: number; width: number } | null>(null);
  const runningConversationIdsRef = useRef<string[]>([]);
  const shortcutsRef = useRef(bootstrap?.settings.shortcuts ?? {});
  const shortcutSheetOpenRef = useRef(false);
  const globalPendingApprovals = pendingApprovals.filter((approval) => !conversations.some((conversation) => conversation.id === approval.conversationId && conversation.origin?.kind === 'lead')
    && !(view === 'build' && buildConversationIds.includes(approval.conversationId)));
  const pendingApproval = globalPendingApprovals.find((approval) => approval.conversationId === activeConversationId && !approval.options)
    ?? globalPendingApprovals.find((approval) => !approval.options)
    ?? null;
  const activeQuestion = globalPendingApprovals.find((approval) => approval.conversationId === activeConversationId && approval.options !== undefined);
  runningConversationIdsRef.current = runningConversationIds;
  shortcutsRef.current = bootstrap?.settings.shortcuts ?? {};
  // U8: every message box in this window reads the chosen send key from here.
  setSendKey(bootstrap?.settings.sendKey);
  rememberAgentModels(bootstrap?.settings.agentModelOptions, bootstrap?.settings.addedAgentModels);
  shortcutSheetOpenRef.current = shortcutSheetOpen;

  const activeProject = bootstrap?.projects.find((project) => project.id === bootstrap.activeProjectId) ?? null;
  // The window title is what the taskbar and Alt+Tab show. Every window used to read "KAI"; naming the project makes
  // several windows tell apart. The folder name is used when a project has no display name.
  const windowProjectName = activeProject ? (activeProject.name?.trim() || activeProject.path.replace(/[\\/]+$/, '').split(/[\\/]/).at(-1) || '') : '';
  useEffect(() => { document.title = windowProjectName ? `${windowProjectName} - KAI` : 'KAI'; }, [windowProjectName]);
  const markdownProject = useMemo(() => (activeProject ? { projectId: activeProject.id, projectPath: activeProject.path } : null), [activeProject?.id, activeProject?.path]);

  async function openWorkspaceFile(path: string, line?: number, automatic = false): Promise<void> {
    if (workspaceFileDirty && workspaceFilePath && path !== workspaceFilePath && !(await confirmDialog({
      title: 'Discard unsaved changes?', detail: `${workspaceFilePath} has unsaved changes.`, confirmLabel: 'Discard', destructive: true,
    }))) return;
    if (path !== workspaceFilePath) setWorkspaceFileDirty(false);
    if (!automatic) setWorkspaceFollow(false);
    setWorkspaceFilePath(path);
    setWorkspaceFileLine(line);
    setWorkspaceSurface('code');
    setView('workspace');
  }

  async function closeWorkspaceFile(): Promise<boolean> {
    if (workspaceFileDirty && workspaceFilePath && !(await confirmDialog({
      title: 'Discard unsaved changes?', detail: `${workspaceFilePath} has unsaved changes.`, confirmLabel: 'Discard', destructive: true,
    }))) return false;
    setWorkspaceFileDirty(false);
    setWorkspaceFileLine(undefined);
    setWorkspaceFilePath(null);
    return true;
  }
  const activeConversation = conversations.find((conversation) => conversation.id === activeConversationId && conversation.origin?.kind !== 'lead' && !isCrewConversation(conversation)) ?? null;
  const leadConversations = activeProject ? conversations
    .filter((conversation) => conversation.origin?.kind === 'lead' && conversation.origin.projectId === activeProject.id)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)) : [];
  const leadConversation = activeProject
    ? leadConversations.find((conversation) => conversation.id === (selectedLeadChats[activeProject.id] ?? (() => {
      try { return window.localStorage.getItem(`kai.lead.chat.${activeProject.id}`); } catch { return null; }
    })())) ?? leadConversations[0] ?? null
    : null;
  const leadBuilderEnabled = activeProject ? leadBuilderModes[activeProject.id] ?? (() => {
    try { return window.localStorage.getItem(`kai.lead-builder.${activeProject.id}`) !== 'false'; } catch { return true; }
  })() : true;
  useEffect(() => {
    if (!leadConversation || !('__summary' in leadConversation)) return;
    let live = true;
    void hydrateLeadConversation(leadConversation, (id) => window.kaiDesktop.getConversation(id).then(unwrap)).then((full) => {
      if (live) setConversations((items) => items.map((item) => item.id === full.id && '__summary' in item ? full : item));
    }).catch((caught) => { if (live) setLeadErrors((items) => ({ ...items, [leadConversation.id]: messageOf(caught) })); });
    return () => { live = false; };
  }, [leadConversation?.id, Boolean(leadConversation && '__summary' in leadConversation)]);
  // A side conversation is reached only from the side-question panel on the conversation it was asked from, never
  // from the ordinary thread list or history — it would otherwise read as a second, unexplained conversation.
  // A crew's work log belongs to the Crew screen, so it is left out of the thread list and history as well as the tabs.
  const visibleConversations = conversations.filter((conversation) => !conversation.sideOf && conversation.origin?.kind !== 'lead' && !isCrewConversation(conversation));
  const activeRunning = Boolean(activeConversationId && runningConversationIds.includes(activeConversationId));
  const activePaused = Boolean(
    activeConversationId
    && (pausedConversationIds.includes(activeConversationId) || autoWaitingConversationIds.includes(activeConversationId)),
  );
  const streamingText = activeConversationId ? streamingTextByConversation[activeConversationId] ?? '' : '';
  const openConversations = openConversationIds
    .map((id) => conversations.find((conversation) => conversation.id === id))
    // Crew transcripts are opened in Crew, never as workspace chat tabs.
    .filter((conversation): conversation is ConversationRecord => conversation !== undefined && conversation.projectId === activeProject?.id && conversation.origin?.kind !== 'lead' && !isCrewConversation(conversation));
  // Crew transcripts belong to the Crew screen. If an old saved workspace tab points at one, recover to a regular
  // project conversation (or the empty composer) instead of rendering the agent log as a normal chat.
  useEffect(() => {
    if (view !== 'workspace' || !activeConversationId || !bootstrap) return;
    const selected = conversations.find((conversation) => conversation.id === activeConversationId);
    if (!selected || !isCrewConversation(selected)) return;
    setActiveConversationId(preferredConversationId(bootstrap, conversations));
    setOpenConversationIds((ids) => ids.filter((id) => {
      const conversation = conversations.find((item) => item.id === id);
      return Boolean(conversation && !isCrewConversation(conversation));
    }));
  }, [view, activeConversationId, conversations, bootstrap]);
  // BrowserWindows share localStorage, so both saved values and new-chat keys are window scoped.
  const windowId = bootstrap?.windowId;
  const activeDraftKey = activeConversationId ?? `__new__:${windowId ?? 'boot'}:${activeProject?.id ?? 'none'}`;
  const activeContextKey = activeConversationId ?? `__new__:${activeProject?.id ?? 'none'}`;
  const activeComposerContext = composerContexts[activeContextKey] ?? emptyComposerContext;
  const activeComposerSelection = composerSelections[activeDraftKey];
  /** Task/Recipe belong to the conversation; a conversation with no choice yet inherits the last one used. */
  const activeTaskIntent = activeComposerSelection?.intent ?? lastTaskChoice.intent;
  const activeTaskRecipes = activeComposerSelection?.recipes ?? lastTaskChoice.recipes;
  // The saved selection only counts while it still names the agent and mode on screen; otherwise it is another
  // agent's leftover and the model remembered for this agent is shown instead.
  const selectionFits = activeComposerSelection?.agent === selectedAgent && activeComposerSelection?.execution === executionMode;
  const selectedWorkspaceModel = modelFor(selectedAgent, executionMode, selectionFits ? activeComposerSelection?.model : modelChoices[`${executionMode}:${selectedAgent}`]);
  const leadSavedCoach = bootstrap
    ? (activeConversation?.projectId === activeProject?.id ? activeConversation?.guidedBuild?.coachTarget : null)
      ?? startingTargets(bootstrap.settings).coach
    : null;
  const leadModelInventory = bootstrap ? buildLeadModelInventory({
    settings: bootstrap.settings,
    credentialIds: credentials.ids,
    agents: agentCapabilities,
    directApiStatus: directApiCapability ? { provider: directApiCapability.provider, available: directApiCapability.available, reason: directApiCapability.unavailableReason } : null,
    savedCoach: leadSavedCoach,
  }) : { apiProviders: [], cliAgents: [] };
  const workspaceLocalRoute = bootstrap ? localFirstConnection(bootstrap.settings, 'workspace', null) : null;
  const composerProviders = bootstrap ? workspaceProviders(leadModelInventory.apiProviders, bootstrap.settings.directApi, workspaceLocalRoute) : [];
  const selectedApiConnection = workspaceConnection(composerProviders, activeComposerSelection?.apiProvider, workspaceLocalRoute);
  const selectedApiProviderKey = selectedApiConnection
    ? providerChoiceKey(selectedApiConnection)
    : `${bootstrap?.settings.directApi.provider ?? ''}:${bootstrap?.settings.directApi.credentialId ?? ''}`;
  const leadComposerTarget: RoleTarget | null = bootstrap
    ? executionMode === 'api'
      ? { execution: 'api', api: {
        provider: bootstrap.settings.directApi.provider,
        credentialId: bootstrap.settings.directApi.credentialId,
        baseUrl: bootstrap.settings.directApi.baseUrl,
        ...(selectedWorkspaceModel ? { model: selectedWorkspaceModel } : {}),
      } }
      : { execution: 'cli', agent: selectedAgent, ...(selectedWorkspaceModel ? { model: selectedWorkspaceModel } : {}) }
    : null;
  const selectedWorkspaceStyle: ResponseStyle = activeComposerSelection?.style ?? loadDefaultResponseStyle();
  const leadEdits = useLeadEdits({ lead: leadConversation, projectId: activeProject?.id ?? null,
    saveLocal: (record) => setConversations((items) => [record, ...items.filter((item) => item.id !== record.id)]),
  });
  const leadCompletion = useLeadCompletion({
    projectId: activeProject?.id ?? null, lead: leadConversation,
    runningLead: Boolean(leadConversation && runningConversationIds.includes(leadConversation.id)),
    inventory: leadModelInventory,
    leadTarget: () => activeProject ? readSelection(activeProject.id, leadSavedCoach, leadComposerTarget).target : null,
    saveLocal: (record) => setConversations((items) => [record, ...items.filter((item) => item.id !== record.id)]),
    ask: (prompt, target, role, maxCostUsd) => askLead(prompt, target, undefined, { automated: true, role, maxCostUsd }),
    dispatch: (turnId, cycle) => leadHandoff.dispatch(turnId, true, leadConversation?.id, cycle),
    notice: (leadId, message) => setLeadErrors((items) => ({ ...items, [leadId]: message })),
  });
  const leadHandoff = useLeadHandoff({
    projectId: activeProject?.id ?? null, lead: leadConversation, builder: activeConversation,
    enabled: leadBuilderEnabled,
    builderTarget: leadComposerTarget,
    builderBusy: conversations.some((item) => item.projectId === activeProject?.id && item.origin?.kind !== 'lead' && runningConversationIds.includes(item.id)),
    builderIdentity: JSON.stringify([selectedAgent, executionMode, selectedRoute, selectedAutonomy, selectedWorkspaceModel, bootstrap?.settings.directApi]),
    saveLocal: (record) => setConversations((items) => [record, ...items.filter((item) => item.id !== record.id)]),
    openBuilder: (id) => { setActiveConversationId(id); setView('workspace'); },
    start: async (builder, task) => {
      const config = leadConversation ? deliverySettings(leadConversation) : null;
      const handoff = builder.leadHandoffs?.at(-1);
      const maxCostUsd = config ? Math.max(0.01, config.maxUsd - (handoff?.cycle?.spentUsd ?? 0)) : undefined;
      // The model chosen in the composer, even when the task opens a conversation that has no choice of its own yet.
      const apiConnection = executionMode === 'api' ? withComposerModel(selectedApiConnection, selectedWorkspaceModel) : undefined;
      const result = await runConversation(builder, task, { agent: selectedAgent, execution: executionMode, route: selectedRoute, autonomy: selectedAutonomy, model: selectedWorkspaceModel, maxCostUsd, ...(apiConnection ? { apiConnection } : {}) });
      if (!result) throw new Error('Builder did not complete this task. Open its conversation for errors or approvals; it has not been sent again.');
    },
  });
  const notifyLeadCompletionRef = useRef(leadCompletion.notify);
  notifyLeadCompletionRef.current = leadCompletion.notify;
  const selectedWorkspaceHelpers: HelperChoice = activeComposerSelection?.helpers ?? loadDefaultHelperChoice();
  const selectedCodeWriter = activeComposerSelection?.codeWriter ?? loadLastCodeWriter();
  const selectedWorkspaceReasoning = reasoningFor(selectedAgent, executionMode, selectionFits ? activeComposerSelection?.reasoning : '');
  const updateComposerDraft = useCallback((value: string) => {
    setComposerDrafts((current) => current[activeDraftKey] === value ? current : { ...current, [activeDraftKey]: value });
  }, [activeDraftKey]);
  async function sendLeadTaskToBuilder(task: string): Promise<void> {
    if (!activeProject || !leadBuilderEnabled) return;
    if (shouldConfirmLeadDraftReplacement(composerDrafts[activeDraftKey] ?? '', task) && !(await confirmDialog({
      title: 'Replace the Builder draft?', detail: 'The composer already has a draft. Replace it with this task from the Lead?', confirmLabel: 'Replace draft',
    }))) return;
    if (!leadConversation) return;
    const open = activeConversation ? unwrap(await window.kaiDesktop.getConversation(activeConversation.id)) : null;
    const builderId = open && builderForLead(open, leadConversation.id) ? open.id : await createEmptyConversation();
    if (!builderId) return;
    const builder = unwrap(await window.kaiDesktop.getConversation(builderId));
    if (!builder) throw new Error('Builder conversation no longer exists.');
    const handoff: LeadHandoff = { id: crypto.randomUUID(), leadConversationId: leadConversation.id, task, createdAt: new Date().toISOString(), userTurnCount: builder.turns.length };
    const linked = unwrap(await window.kaiDesktop.saveConversation({ ...builder, leadHandoffs: [...(builder.leadHandoffs ?? []), handoff] }));
    setConversations((current) => [linked, ...current.filter((item) => item.id !== linked.id)]);
    setComposerDrafts((current) => ({ ...current, [builderId]: task }));
    setView('workspace');
    window.setTimeout(() => document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Task prompt"]')?.focus(), 0);
  }
  async function reviewBuilderResult(id: string, handoff: LeadHandoff, target: RoleTarget): Promise<void> {
    if (!activeProject || handoff.leadConversationId !== leadConversation?.id) throw new Error('Open the Lead chat that owns this task first.');
    const builder = unwrap(await window.kaiDesktop.getConversation(id));
    if (!builder) throw new Error('Builder conversation no longer exists.');
    if (builder.projectId !== activeProject.id) throw new Error('This Builder belongs to another project.');
    const result = handoffResult(builder, handoff);
    if (!result) throw new Error('This task has no completed Builder reply yet. Send its draft and wait for the reply first.');
    setConversations((current) => [builder, ...current.filter((item) => item.id !== builder.id)]);
    const review = await window.kaiDesktop.reviewCheckpoint(builder.id, result.answer.id).then(unwrap).catch(() => null);
    await leadCompletion.review(builder.id, handoff.id, target);
  }
  async function createLeadChat(): Promise<void> {
    if (!activeProject) return;
    const fresh = await perform(() => window.kaiDesktop.createConversation(activeProject.id, '', { kind: 'lead', projectId: activeProject.id }).then(unwrap), 'Opening a new Lead chat');
    if (!fresh) return;
    const saved = await perform(() => window.kaiDesktop.saveConversation({ ...fresh, title: 'Lead', origin: { kind: 'lead', projectId: activeProject.id } }).then(unwrap));
    if (!saved) return;
    setConversations((current) => [saved, ...current.filter((item) => item.id !== saved.id)]);
    setSelectedLeadChats((current) => ({ ...current, [activeProject.id]: saved.id }));
    try { window.localStorage.setItem(`kai.lead.chat.${activeProject.id}`, saved.id); } catch { /* The current selection remains in memory. */ }
  }
  function selectLeadChat(id: string): void {
    if (!activeProject) return;
    setSelectedLeadChats((current) => ({ ...current, [activeProject.id]: id }));
    try { window.localStorage.setItem(`kai.lead.chat.${activeProject.id}`, id); } catch { /* The current selection remains in memory. */ }
  }
  function setLeadBuilderEnabled(enabled: boolean): void {
    if (!activeProject) return;
    setLeadBuilderModes((current) => ({ ...current, [activeProject.id]: enabled }));
    try { window.localStorage.setItem(`kai.lead-builder.${activeProject.id}`, String(enabled)); } catch { /* The current window still remembers the choice. */ }
  }
  const setComposerContextField = <K extends keyof ComposerContextDraft>(key: K, update: SetStateAction<ComposerContextDraft[K]>): void => {
    setComposerContexts((current) => {
      const draft = current[activeContextKey] ?? emptyComposerContext;
      const value = typeof update === 'function'
        ? (update as (previous: ComposerContextDraft[K]) => ComposerContextDraft[K])(draft[key]) : update;
      return { ...current, [activeContextKey]: { ...draft, [key]: value } };
    });
  };
  const queuePrompt = (item: QueuedPrompt, first = false): void => {
    void window.kaiDesktop.addQueuedPrompt(item, first).then(unwrap).then(setQueuedPromptsByConversation).catch((caught) => setError(messageOf(caught)));
  };
  const updateQueuedPrompt = (conversationId: string, id: string, update: 'remove' | 'retry' | 'promote'): void => {
    void window.kaiDesktop.updateQueuedPrompt({ conversationId, id, action: update }).then(unwrap).then(setQueuedPromptsByConversation).catch((caught) => setError(messageOf(caught)));
  };
  const updateComposerSelection = useCallback((patch: Partial<ComposerSelection>) => {
    setComposerSelections((current) => {
      const fallback: ComposerSelection = {
        agent: selectedAgent,
        execution: executionMode,
        route: selectedRoute,
        autonomy: selectedAutonomy,
        model: modelChoices[`${executionMode}:${selectedAgent}`] ?? '',
      };
      const next = { ...current, [activeDraftKey]: { ...fallback, ...(current[activeDraftKey] ?? {}), ...patch } };
      // Save in the selection event itself. This must survive an immediate app close,
      // before React has a chance to flush the state-effect below.
      try {
        window.localStorage.setItem(windowStorageKey(COMPOSER_SELECTIONS_KEY, windowId), JSON.stringify(next));
      } catch {
        // The rendered state remains usable when storage is unavailable.
      }
      return next;
    });
  }, [activeDraftKey, executionMode, modelChoices, selectedAgent, selectedAutonomy, selectedRoute, windowId]);

  /**
   * Gives a new conversation the composer the person is looking at, the moment it is created.
   *
   * Without its own entry the conversation falls back to whatever its record says it last ran with — the app's
   * defaults for a thread that has never run — so opening another tab and returning quietly reset the composer.
   * Writing the entry now is what makes "what I selected stays selected" true for a tab that was just opened.
   */
  const carryComposerSelection = useCallback((conversationId: string): void => {
    const current = composerSelectionsRef.current;
    if (current[conversationId]) return;
    const source = current[activeDraftKey];
    const next = {
      ...current,
      [conversationId]: {
        agent: source?.agent ?? selectedAgent,
        execution: source?.execution ?? executionMode,
        route: source?.route ?? selectedRoute,
        autonomy: source?.autonomy ?? selectedAutonomy,
        model: source?.model ?? modelChoices[`${executionMode}:${selectedAgent}`] ?? '',
        ...(source?.reasoning ? { reasoning: source.reasoning } : {}),
        ...(source?.style ? { style: source.style } : {}),
        ...(source?.helpers ? { helpers: source.helpers } : {}),
        ...(source?.codeWriter !== undefined ? { codeWriter: source.codeWriter } : {}),
        ...(source?.apiProvider ? { apiProvider: source.apiProvider } : {}),
        ...(source?.intent ? { intent: source.intent, recipes: source.recipes } : { intent: lastTaskChoice.intent, recipes: lastTaskChoice.recipes }),
      },
    };
    composerSelectionsRef.current = next;
    setComposerSelections(next);
    try {
      window.localStorage.setItem(windowStorageKey(COMPOSER_SELECTIONS_KEY, windowId), JSON.stringify(next));
    } catch {
      // The rendered state remains usable when storage is unavailable.
    }
  }, [activeDraftKey, executionMode, lastTaskChoice, modelChoices, selectedAgent, selectedAutonomy, selectedRoute, windowId]);

  /**
   * The last Task/Recipe chosen, kept for new conversations. It is not the source of truth for an open conversation:
   * that one has its own entry in `composerSelections`, so another tab changing the Task cannot move it.
   */
  const rememberTaskChoice = useCallback((intent: TaskIntent, recipes: Record<string, string>) => {
    setLastTaskChoice({ intent, recipes });
    try {
      window.localStorage.setItem(LAST_TASK_KEY, intent);
      window.localStorage.setItem(LAST_RECIPES_KEY, JSON.stringify(recipes));
    } catch {
      // The in-memory choice still works when storage is unavailable.
    }
  }, []);

  /**
   * Gives a conversation its own Task/Recipe the first time it becomes active. The effect deliberately does not
   * depend on `lastTaskChoice`: a later change in another tab must not move a conversation that is already open.
   */
  useEffect(() => {
    if (!activeConversationId) return;
    setComposerSelections((current) => {
      if (current[activeConversationId]?.intent) return current;
      const fallback: ComposerSelection = current[activeConversationId] ?? {
        agent: selectedAgent,
        execution: executionMode,
        route: selectedRoute,
        autonomy: selectedAutonomy,
        model: modelChoices[`${executionMode}:${selectedAgent}`] ?? '',
      };
      const next = {
        ...current,
        [activeConversationId]: { ...fallback, intent: lastTaskChoice.intent, recipes: lastTaskChoice.recipes },
      };
      try {
        window.localStorage.setItem(windowStorageKey(COMPOSER_SELECTIONS_KEY, windowId), JSON.stringify(next));
      } catch {
        // The rendered state remains usable when storage is unavailable.
      }
      return next;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeConversationId]);

  useEffect(() => {
    if (activeConversationId) setOpenConversationIds((current) => current.includes(activeConversationId) ? current : [...current, activeConversationId]);
  }, [activeConversationId]);

  // Remember the open tabs. Nothing is saved until the conversations have loaded, because until then every saved tab
  // would look like a deleted one and be forgotten.
  useEffect(() => {
    if (!bootstrap || conversations.length === 0) return;
    const projectConversations = conversations.filter((conversation) => conversation.projectId === bootstrap.activeProjectId && conversation.origin?.kind !== 'lead' && !isCrewConversation(conversation));
    writeOpenTabs(window.localStorage, liveOpenTabs(openConversationIds, projectConversations, activeConversationId), bootstrap.activeProjectId, bootstrap.windowId);
  }, [openConversationIds, conversations, activeConversationId, bootstrap?.activeProjectId]);

  useEffect(() => {
    try {
      window.localStorage.setItem(windowStorageKey(COMPOSER_SELECTIONS_KEY, bootstrap?.windowId), JSON.stringify(composerSelections));
    } catch {
      // Per-tab composer preferences are a convenience only.
    }
  }, [composerSelections, bootstrap?.windowId]);

  useEffect(() => {
    if (bootstrap) try { window.localStorage.setItem(windowStorageKey(COMPOSER_DRAFTS_KEY, bootstrap.windowId), JSON.stringify(composerDrafts)); } catch { /* Drafts remain available until the app closes. */ }
  }, [composerDrafts, bootstrap]);
  useEffect(() => {
    try {
      if (bootstrap) window.localStorage.setItem(windowStorageKey(COMPOSER_CONTEXTS_KEY, bootstrap.windowId), JSON.stringify(composerContexts, (key, value) => key === 'dataUrl' ? undefined : value));
    } catch { /* The selected context remains available until the app closes. */ }
  }, [composerContexts, bootstrap]);
  useEffect(() => window.kaiDesktop.onComposerQueueChanged(setQueuedPromptsByConversation), []);
  useEffect(() => window.kaiDesktop.onPlaywrightViewportStatus(setPlaywrightViewport), []);

  useEffect(() => {
    const selection = composerSelections[activeDraftKey];
    if (!selection) return;
    setSelectedAgent(selection.agent);
    setExecutionMode(selection.execution);
    setSelectedRoute(selection.route);
    setSelectedAutonomy(selection.autonomy);
    if (selection.model) setModelChoices((current) => ({ ...current, [`${selection.execution}:${selection.agent}`]: selection.model }));
  }, [activeDraftKey]);
  const shortcuts = shortcutsWithDefaults(bootstrap?.settings.shortcuts ?? {});
  const commandItems: CommandPaletteItem[] = [
    { id: 'workbench', label: 'Open Agent Workbench', description: 'Return to the active conversation and composer', shortcut: shortcutLabel(shortcuts, 'workbench'), run: () => setView('workspace') },
    { id: 'reopen-closed-tab', label: 'Reopen Closed Conversation', description: 'Bring back the conversation tab you closed last', shortcut: 'Ctrl+Shift+T', run: () => void reopenClosedTab() },
    { id: 'new-window', label: 'New Window', description: 'Open another independent KAI project window', shortcut: shortcutLabel(shortcuts, 'new-window'), run: () => void openNewWindow() },
    { id: 'goal', label: 'Start or Edit Goal', description: 'Define the outcome, constraints, and verification', run: () => openWorkspaceCommand('goal') },
    { id: 'skills', label: 'Browse Skills', description: 'Add a project or personal skill to the next run', run: () => openWorkspaceCommand('skills') },
    { id: 'selection', label: 'Add Selection to Chat', description: 'Attach a referenced file and line range as context', run: () => openWorkspaceCommand('context') },
    { id: 'checkpoint', label: 'Review Latest Turn Changes', description: 'Open the checkpoint viewer for the newest captured turn', run: () => openWorkspaceCommand('checkpoint') },
    { id: 'raw', label: 'Inspect Raw Fallback Events', description: 'Review and copy raw diagnostic payloads', run: () => openWorkspaceCommand('raw') },
    { id: 'compact-context', label: 'Compact Conversation Context', description: 'Summarize older turns and keep only the active tail in model context', run: () => void compactActiveConversation() },
    { id: 'handoff', label: 'Handoff to Another Agent', description: 'Start a handoff prompt in the active conversation', run: () => openWorkspaceCommand('handoff') },
    { id: 'rules', label: 'View and Edit Execution Rules', description: 'Manage the authoritative rules injected into agent runs', run: () => setView('rules') },
    { id: 'brain', label: 'Open C1 Brain', description: 'Search, inspect, and maintain the shared brain', run: () => setView('brain') },
    { id: 'proxy', label: 'Open Universal Proxy', description: 'Show proxy status, activity, health, history, and costs', run: () => setView('proxy') },
    { id: 'workflows', label: 'Open Workflows', description: 'Build, save, and run sequential agent work', run: () => setView('workflows') },
    { id: 'crew', label: 'Open Crew', description: 'A Lead and builders that plan, build and check a whole project from a task board', run: () => setView('crew') },
    { id: 'history', label: 'Open Conversation History', description: 'Search, rename, archive, fork, and reopen threads', run: () => setView('history') },
    { id: 'usage', label: 'Open Usage and Budgets', description: 'See estimated API spend and set warn or block limits', run: () => setView('usage') },
    { id: 'operations-recovery', label: 'Open Recovery (interrupted runs)', description: 'Resume or discard runs interrupted by a crash or close', run: () => openOperations('recovery') },
    { id: 'code', label: 'Open Code Editor', description: 'Browse and edit project files with the built-in editor', run: () => setView('code') },
    { id: 'preview', label: 'Toggle Live Preview Pane', description: 'Run the project, inspect rendered elements, and capture browser errors', run: () => setPreviewOpen((open) => !open) },
    { id: 'tasks', label: 'Open Tasks, Reviews and Handoffs', description: 'Shared task board, review queue, handoff inbox and decision log', run: () => setView('tasks') },
    { id: 'graph', label: 'Open Project Graph', description: 'See what blocks what on the board and which agent holds which card', run: () => setView('graph') },
    { id: 'studio', label: 'Open Project Studio', description: 'Interview a project idea and write the brief the board and agents work from', run: () => setView('studio') },
    { id: 'verification', label: 'Open Checks (test results per file)', description: 'See whether changed files are verified, stale or failing, and re-run checks', run: () => openOperations('verification') },
    { id: 'import', label: 'Scan this project for a first backlog', description: 'Find what an existing project is missing and add the fixes to the board', run: () => setView('import') },
    { id: 'review', label: 'Open Review', description: 'Read what the agent changed, file by file, and put back what you do not want', run: () => setView('review') },
    { id: 'git', label: 'Open Git and GitHub', description: 'Branches, changes, commits, push and pull requests', run: () => setView('git') },
    {
      id: 'project-knowledge',
      label: 'What KAI knows about this project',
      description: 'The folders, the files being worked on, and what earlier runs did, as agents are told it',
      run: () => {
        if (!activeProject) return;
        void window.kaiDesktop.projectKnowledge(activeProject.id).then(unwrap).then((text) => confirmDialog({ title: `What KAI knows about ${activeProject.name}`, detail: text, confirmLabel: 'Close' })).catch((caught: unknown) => setError(messageOf(caught)));
      },
    },
    { id: 'text-bigger', label: 'Text: Larger', description: 'Make text and controls bigger (Ctrl plus)', run: () => changeAppearance({ ...appearance, textScale: clampScale(appearance.textScale + 5) }) },
    { id: 'text-smaller', label: 'Text: Smaller', description: 'Make text and controls smaller (Ctrl minus)', run: () => changeAppearance({ ...appearance, textScale: clampScale(appearance.textScale - 5) }) },
    { id: 'text-reset', label: 'Text: Reset size', description: 'Back to the normal size (Ctrl 0)', run: () => changeAppearance({ ...appearance, textScale: 100 }) },
    { id: 'density-compact', label: 'Spacing: Compact', description: 'Tight rows and small controls, like an editor', run: () => changeAppearance({ ...appearance, density: 'compact' }) },
    { id: 'density-default', label: 'Spacing: Default', description: 'The original spacing', run: () => changeAppearance({ ...appearance, density: 'default' }) },
    { id: 'density-comfortable', label: 'Spacing: Comfortable', description: 'More room around everything', run: () => changeAppearance({ ...appearance, density: 'comfortable' }) },
    { id: 'terminal', label: 'Toggle Terminal Panel', description: 'Show or hide the command terminal at the bottom of the window', shortcut: shortcutLabel(shortcuts, 'terminal'), run: () => setTerminalOpen((open) => !open) },
    { id: 'threads', label: 'Toggle Threads Panel', description: 'Show or hide the conversation threads on the left', shortcut: shortcutLabel(shortcuts, 'threads'), run: () => setThreadsOpen((open) => !open) },
    { id: 'context-panel', label: 'Toggle Context Panel', description: 'Show or hide project context on the right', shortcut: shortcutLabel(shortcuts, 'context-panel'), run: () => setContextOpen((open) => !open) },
    { id: 'command-palette', label: 'Show Command Palette', description: 'Search commands, conversations, and the brain', shortcut: shortcutLabel(shortcuts, 'command-palette'), run: () => setCommandPaletteOpen(true) },
    { id: 'shortcut-sheet', label: 'Open Shortcut Sheet', description: 'Review and customize keyboard shortcuts', shortcut: shortcutLabel(shortcuts, 'shortcuts'), run: () => setShortcutSheetOpen(true) },
    { id: 'diagnostics', label: 'Open Diagnostics', description: 'Service health, engine checks and a copyable bug report', run: () => openOperations('diagnostics') },
    { id: 'settings', label: 'Open Settings', description: 'Configure agents, routes, API providers, services, and MCP', run: () => setView('settings') },
    { id: 'reconfigure', label: 'Reconfigure KAI', description: 'Run the setup wizard again and use KAI Guide', run: () => { setSetupOpen(true); void refreshSetupStatus(); } },
    { id: 'backups', label: 'Open Configuration Backups', description: 'Create, restore, or delete app-owned configuration backups', run: () => setView('settings') },
    { id: 'restart-proxy', label: 'Restart Universal Proxy', description: 'Stop and start the managed proxy service', run: () => controlService('universalProxy', 'restart') },
    ...agentCapabilities.map((agent): CommandPaletteItem => ({
      id: `agent-${agent.id}`,
      label: `Set Agent: ${agent.displayName}`,
      description: agent.available ? `Use ${agent.displayName} for CLI runs` : agent.unavailableReason ?? `${agent.displayName} is unavailable`,
      run: () => {
        setSelectedAgent(agent.id);
        setExecutionMode('cli');
        setSelectedRoute('direct');
        setAgentNotice(agent.available ? null : agent.unavailableReason ?? `${agent.displayName} is unavailable.`);
      },
    })),
    { id: 'route-direct', label: 'Set Route: Direct provider', description: 'Use API mode with the configured direct provider', run: () => { setExecutionMode('api'); setSelectedRoute('direct'); } },
    { id: 'route-proxy', label: 'Set Route: Universal Proxy', description: 'Use API mode through the managed Universal Proxy', run: () => { setExecutionMode('api'); setSelectedRoute('proxy'); } },
    { id: 'route-toggle', label: 'Toggle Direct/Proxy Route', description: 'Switch API mode to the other configured route', run: () => { setExecutionMode('api'); setSelectedRoute((route) => route === 'direct' ? 'proxy' : 'direct'); } },
    { id: 'autonomy-plan', label: 'Set Autonomy: Plan', description: 'Read-only planning before any project change', run: () => setSelectedAutonomy('plan') },
    { id: 'autonomy-ask', label: 'Set Autonomy: Ask', description: 'Ask before edits and commands', run: () => setSelectedAutonomy('ask') },
    { id: 'autonomy-auto', label: 'Set Autonomy: Auto-edit', description: 'Edit automatically and ask before risky commands', run: () => setSelectedAutonomy('autoEdit') },
    { id: 'autonomy-full', label: 'Set Autonomy: Full Control', description: 'Run without approval prompts', run: () => setSelectedAutonomy('full') },
    { id: 'autonomy-custom', label: 'Set Autonomy: Custom', description: 'Choose individual file, shell, network, and MCP permissions', run: () => setSelectedAutonomy('custom') },
    { id: 'autonomy-cycle', label: 'Cycle Autonomy Mode', description: 'Advance through Plan, Ask, Auto-edit, and Full Control', shortcut: 'Shift+Tab', run: cycleAutonomyMode },
  ];

  function openWorkspaceCommand(kind: WorkspaceCommandKind): void {
    commandNonce.current += 1;
    setView('workspace');
    setWorkspaceCommand({ kind, nonce: commandNonce.current });
  }

  function cycleAutonomyMode(): void {
    const modes: AutonomyMode[] = ['plan', 'ask', 'autoEdit', 'full'];
    setSelectedAutonomy((current) => modes[(Math.max(0, modes.indexOf(current)) + 1) % modes.length]);
  }

  useEffect(() => {
    if (!activeProject) {
      setContextPreview(null);
      setContextPreviewLoading(false);
      return;
    }
    let cancelled = false;
    setContextPreviewLoading(true);
    // Every run event changes this effect's inputs, and each preview is a full brain recall plus a project scan. Run
    // unthrottled that was hundreds of calls a minute: the brain answered "Too many requests" and the app ran out of
    // memory. Waiting for a quiet moment means a busy run asks once, after it settles.
    const timer = setTimeout(() => {
      void window.kaiDesktop
        .previewContext({
          projectId: activeProject.id,
          ...(activeConversation ? { conversationId: activeConversation.id } : {}),
        })
        .then(unwrap)
        .then((preview) => {
          if (!cancelled) setContextPreview(preview);
        })
        .catch(() => {
          if (!cancelled) setContextPreview(null);
        })
        .finally(() => {
          if (!cancelled) setContextPreviewLoading(false);
        });
    }, 2_000);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [activeProject?.id, activeConversation?.id, activeConversation?.updatedAt, activeConversation?.events.length]);

  useEffect(() => {
    if (!activeProject) {
      setProjectPreferences(null);
      return;
    }
    let cancelled = false;
    void window.kaiDesktop
      .getPreferences(activeProject.id)
      .then(unwrap)
      .then((preferences) => {
        if (!cancelled) setProjectPreferences(preferences);
      })
      .catch(() => {
        if (!cancelled) setProjectPreferences(null);
      });
    return () => {
      cancelled = true;
    };
  }, [activeProject?.id]);

  /** Claims a conversation for a new run and returns that run's generation. */
  function beginRunGeneration(conversationId: string): number {
    const next = (runGeneration.current.get(conversationId) ?? 0) + 1;
    runGeneration.current.set(conversationId, next);
    return next;
  }

  /** Ends whoever currently holds the conversation, so their cleanup can no longer touch it. */
  function retireRunGeneration(conversationId: string): void {
    runGeneration.current.set(conversationId, (runGeneration.current.get(conversationId) ?? 0) + 1);
  }

  /** Puts the status sentence up and returns the token that owns it. */
  function beginBusy(message: string): number {
    busyToken.current += 1;
    setBusy({ token: busyToken.current, message });
    return busyToken.current;
  }

  /** Clears the status only if this token still owns it. */
  function clearBusy(token: number): void {
    setBusy((current) => (current?.token === token ? null : current));
  }

  async function perform<T>(task: () => Promise<T>, message?: string): Promise<T | null> {
    // No message means this call is not the one the status sentence is about, so it neither claims the slot nor
    // clears it on the way out. It used to clear it, which took down whatever a slower caller had put up.
    const token = message ? beginBusy(message) : null;
    try {
      const result = await task();
      setError(null);
      return result;
    } catch (caught) {
      setError(messageOf(caught));
      return null;
    } finally {
      if (token !== null) clearBusy(token);
    }
  }

  async function searchEverything(query: string): Promise<CommandPaletteItem[]> {
    const result = unwrap(await window.kaiDesktop.globalSearch(query));
    const groups = { conversation: 'Conversations', entry: 'Brain entries', handoff: 'Handoffs', daily: 'Daily logs', knowledge: 'Knowledge files' } as const;
    return result.hits.map((hit, index) => ({
      id: `search-${hit.source}-${index}`,
      label: hit.label,
      description: hit.detail,
      group: groups[hit.source],
      run: () => (hit.conversationId ? openConversation(hit.conversationId) : setView('brain')),
    }));
  }

  async function refreshInterrupted(): Promise<void> {
    try {
      const listing = unwrap(await window.kaiDesktop.listInterruptedRuns());
      // Damaged records count too: each one is still a run that was interrupted, and leaving them out is how the
      // banner came to say two when eight were on disk.
      setInterruptedRuns(listing.records.length + listing.unreadable.length);
    } catch {
      setInterruptedRuns(0);
    }
  }

  async function resumeInterruptedRun(resume: RecoveryResume): Promise<void> {
    const listed = conversations.find((item) => item.id === resume.conversationId);
    const conversation = listed && !('__summary' in listed)
      ? listed : unwrap(await window.kaiDesktop.getConversation(resume.conversationId));
    if (!conversation) throw new Error('The conversation for this run no longer exists.');
    if (conversation.origin?.kind === 'lead') { selectLeadChat(conversation.id); setSelectLeadNonce(Date.now()); }
    else setActiveConversationId(conversation.id);
    setView('workspace');
    await runConversation(conversation, resume.prompt, {
      agent: resume.agent,
      execution: resume.execution,
      route: resume.route,
      autonomy: resume.autonomy,
    });
  }

  async function loadApplication(): Promise<void> {
    const token = beginBusy('Starting KAI');
    try {
      const started = await settleWithin(
        () => Promise.all([
          window.kaiDesktop.bootstrap().then(unwrap),
          window.kaiDesktop.listConversations().then(unwrap),
          window.kaiDesktop.credentialStatus().then(unwrap),
          window.kaiDesktop.recentLogs(50).then(unwrap),
          window.kaiDesktop.agentCapabilities().then(unwrap),
          window.kaiDesktop.directApiCapability().then(unwrap),
          window.kaiDesktop.setupStatus().then(unwrap),
        ]),
        STARTUP_TIMEOUT_MS,
      );
      // Bounded rather than open-ended: a startup call that never returns used to leave the boot screen saying
      // "Starting KAI" forever, with the message itself the only thing on screen and no way past it.
      if (!started.settled) {
        setError('KAI did not finish starting. Retry, or use Stop everything on the Operations screen.');
        return;
      }
      const [
        nextBootstrap,
        nextConversations,
        nextCredentials,
        nextLogs,
        nextAgentCapabilities,
        nextDirectApiCapability,
        nextSetupStatus,
      ] = started.value;
      const startConversationId = preferredConversationId(nextBootstrap, nextConversations);
      const startChoice = startupAgentChoice(
        nextConversations.find((conversation) => conversation.id === startConversationId),
        rememberedAgentChoice(window.localStorage, nextBootstrap.windowId),
        { agent: nextBootstrap.settings.defaultAgent, route: nextBootstrap.settings.defaultRoute, execution: 'cli' },
      );
      setBootstrap(nextBootstrap);
      setComposerDrafts(loadComposerDrafts(nextBootstrap.windowId));
      setComposerContexts(loadComposerContexts(nextBootstrap.windowId));
      setComposerSelections(loadComposerSelections(nextBootstrap.windowId));
      setOpenConversationIds(liveOpenTabs(
        readOpenTabs(window.localStorage, nextBootstrap.activeProjectId, nextBootstrap.windowId),
        nextConversations.filter((conversation) => conversation.projectId === nextBootstrap.activeProjectId),
        startConversationId,
      ));
      const initial = startConversationId
        ? await window.kaiDesktop.getConversation(startConversationId).then(unwrap)
        : null;
      setConversations(initial
        ? nextConversations.map((item) => item.id === initial.id ? initial : item)
        : nextConversations);
      setActiveConversationId(startConversationId);
      setCredentials(nextCredentials);
      setLogs(nextLogs);
      setAgentCapabilities(nextAgentCapabilities);
      setDirectApiCapability(nextDirectApiCapability);
      setSetupStatus(nextSetupStatus);
      setSetupOpen(!nextSetupStatus.complete);
      // A window with no saved choices of its own — a brand-new window — keeps the choices last used anywhere.
      const lastChoice = loadLastComposerChoice();
      setSelectedAgent(startChoice.agent);
      setExecutionMode(startChoice.execution);
      setSelectedRoute(startChoice.route);
      setSelectedAutonomy(lastChoice.autonomy ?? nextBootstrap.settings.defaultAutonomy);
      // The remembered model belongs to the agent and mode it was chosen for, so only apply it to that same pair.
      if (lastChoice.model && lastChoice.agent === startChoice.agent && lastChoice.execution === startChoice.execution) {
        setModelChoices((current) => ({ ...current, [`${startChoice.execution}:${startChoice.agent}`]: lastChoice.model! }));
      }
      // A window with no tab of its own starts on a new tab whose composer is the one last used anywhere: its agent,
      // mode, route, access, model, reply style and helpers, not the app defaults.
      const newDraftKey = `__new__:${nextBootstrap.windowId ?? 'boot'}:${nextBootstrap.activeProjectId ?? 'none'}`;
      setComposerSelections((current) => current[newDraftKey] ? current : ({
        ...current,
        [newDraftKey]: {
          agent: startChoice.agent,
          execution: startChoice.execution,
          route: startChoice.route,
          autonomy: lastChoice.autonomy ?? nextBootstrap.settings.defaultAutonomy,
          model: lastChoice.agent === startChoice.agent && lastChoice.execution === startChoice.execution ? lastChoice.model ?? '' : '',
          style: lastChoice.style ?? loadDefaultResponseStyle(),
          helpers: lastChoice.helpers ?? loadDefaultHelperChoice(),
          // The connection and reasoning effort are modes too: a new window or relaunch keeps the last-used ones.
          ...(lastChoice.apiProvider ? { apiProvider: lastChoice.apiProvider } : {}),
          ...(lastChoice.reasoning && lastChoice.agent === startChoice.agent && lastChoice.execution === startChoice.execution ? { reasoning: lastChoice.reasoning } : {}),
          intent: lastTaskChoice.intent,
          recipes: lastTaskChoice.recipes,
        },
      }));
      setAgentNotice(null);
      setError(null);
      void window.kaiDesktop.playwrightViewportStatus().then(unwrap).then(setPlaywrightViewport).catch(() => undefined);
      try {
        const legacyQueue = loadComposerQueue();
        const durableQueue = await window.kaiDesktop.loadComposerQueue(legacyQueue).then(unwrap);
        setQueuedPromptsByConversation(durableQueue);
        // Keep the migration source until the main process confirms a durable save.
        window.localStorage.removeItem(QUEUE_KEY);
        setComposerQueueReady(true);
      } catch (queueError) {
        setComposerQueueReady(false);
        setError(`Queued messages could not be recovered, so KAI will not send them automatically: ${messageOf(queueError)}`);
      }
      void refreshInterrupted();
    } catch (caught) {
      setError(messageOf(caught));
    } finally {
      clearBusy(token);
    }
  }

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void loadApplication();
  }, []);

  async function repairPlaywrightBrowser(): Promise<void> {
    if (runningConversationIdsRef.current.length > 0) {
      setError('Wait for active agent runs to finish before resetting their shared browser.');
      return;
    }
    if (!(await confirmDialog({
      title: 'Reset the shared Playwright browser?',
      detail: 'KAI will start a fresh maximized browser. If KAI owns the current browser, its open tabs will close. A browser owned by another process will be left running.',
      confirmLabel: 'Reset browser',
    }))) return;
    setRepairingPlaywrightViewport(true);
    try {
      const status = await window.kaiDesktop.repairPlaywrightViewport().then(unwrap);
      setPlaywrightViewport(status);
      if (status.status === 'ok') setAgentNotice(status.message ?? 'Playwright browser reset. Desktop pages now follow the browser window.');
      else setError(status.message ?? 'KAI could not confirm the Playwright browser reset.');
    } catch (caught) {
      setError(messageOf(caught));
    } finally {
      setRepairingPlaywrightViewport(false);
    }
  }

  // Whether the file trees show type icons (Material artwork) or the plain file and folder glyphs.
  const fileIconsOn = bootstrap?.settings.editor.fileIcons !== false;
  useEffect(() => {
    document.documentElement.dataset.fileIcons = fileIconsOn ? 'on' : 'off';
  }, [fileIconsOn]);

  useEffect(() => {
    const theme = bootstrap?.settings.theme ?? 'dark';
    document.documentElement.dataset.theme = theme;
    // The person's own colours for this theme go on top of it, replacing the last theme's.
    applyColorOverrides(loadColorOverrides(theme));
    // Which half of the palette this is, for the rules that are written once per family rather than once per theme:
    // the light-mode overrides in styles.css, and the code editor's own colours.
    document.documentElement.dataset.themeFamily = themeFamily(theme);

    /*
     * The window's minimise/maximise/close buttons are drawn by the operating system, not by the page, so no
     * stylesheet can reach them — they were given one dark palette when the window was created and kept it through
     * every theme, which on a light theme left a dark block where the rest of the title bar was cream.
     *
     * Their colours are read back out of the theme rather than listed again here, so they cannot drift from it. Read
     * after the attribute above, in a frame, because the computed style is what carries the new theme's values.
     */
    const frame = window.requestAnimationFrame(() => {
      const styles = getComputedStyle(document.documentElement);
      const background = toHex(styles.getPropertyValue('--bg-shell'));
      const symbols = toHex(styles.getPropertyValue('--text'));
      if (!background || !symbols) return;
      void window.kaiDesktop.setTitleBarOverlay(background, symbols).catch(() => undefined);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [bootstrap?.settings.theme]);

  const servicesStarting = Boolean(
    bootstrap &&
    ((bootstrap.settings.cognitive1.enabled && serviceNeedsPolling(serviceFor(bootstrap, 'cognitive1').status)) ||
      (bootstrap.settings.proxy.enabled && serviceNeedsPolling(serviceFor(bootstrap, 'universalProxy').status))),
  );

  useEffect(() => {
    if (!servicesStarting) return;
    const timer = window.setInterval(() => {
      void window.kaiDesktop
        .serviceStatus()
        .then(unwrap)
        .then((services) => {
          setBootstrap((current) => (current ? { ...current, services } : current));
        })
        .catch(() => undefined);
    }, 1_000);
    return () => window.clearInterval(timer);
  }, [servicesStarting]);

  useEffect(() => window.kaiDesktop.onSharedDesktopState((shared) => {
    setBootstrap((current) => current ? {
      ...current,
      settings: shared.settings,
      projects: shared.projects,
      services: shared.services,
    } : current);
    setCredentials(shared.credentials);
    void refreshDirectApiStatus();
  }), []);

  useEffect(() => window.kaiDesktop.onAgentEvent((payload) => {
    const { conversationId, event } = payload;
    if (!runningConversationIdsRef.current.includes(conversationId)) return;
    if (event.type === 'approval.request') {
      const requestId = event.requestId;
      if (!requestId) return;
      setPendingApprovals((current) => current.some((approval) => approval.requestId === requestId)
        ? current
        : [...current, {
            conversationId,
            requestId,
            title: event.title,
            detail: event.detail,
            risk: event.risk,
            tool: event.tool,
            runQuestion: event.runQuestion,
            options: event.options,
            allowFreeText: event.allowFreeText,
          }]);
      return;
    }
      if (event.type === 'text.delta' && event.channel === 'thinking') {
        setThinkingByConversation((current) => ({ ...current, [conversationId]: `${current[conversationId] ?? ''}${event.text}`.slice(-12_000) }));
        // And into the conversation itself, where it happened: one folded block per stretch of thinking, joined as it
        // streams. The saved record carries the same blocks, so nothing disappears when the run ends.
        setConversations((current) => current.map((conversation) => {
          if (conversation.id !== conversationId) return conversation;
          const last = conversation.events[conversation.events.length - 1];
          if (last && last.type === 'text.delta' && last.channel === 'thinking') {
            if (last.text.length >= 40_000) return conversation;
            return { ...conversation, events: [...conversation.events.slice(0, -1), { ...last, text: last.text + event.text }] };
          }
          return { ...conversation, events: [...conversation.events, event] };
        }));
        return;
      }
      // The reasoning stays for the whole run. It used to be dropped as soon as a tool call or the reply arrived,
      // which left no way to trace how the agent reached its answer. It is cleared when the next run starts.
      if (event.type === 'text.delta' && event.channel === 'assistant') {
        setStreamingTextByConversation((current) => ({ ...current, [conversationId]: `${current[conversationId] ?? ''}${event.text}` }));
        return;
      }
      // Keep tool and lifecycle events in the active transcript as they arrive.
      // The completed run later saves the authoritative event list; this only
      // fills the otherwise silent period while an agent is working.
      setConversations((current) => current.map((conversation) => (
        conversation.id !== conversationId || conversation.events.some((item) => item.id === event.id)
          ? conversation
          : { ...conversation, events: [...conversation.events, event] }
      )));
  }), []);

  // A run begun in the main process — Auto carrying a task, the board working a card, a schedule firing — announces
  // itself here, because the composer's own send is not the only way a conversation gets worked on. Taking it up is
  // what lets its events through the gate below, and pulling the record shows the turn the run was given: the window
  // was holding the conversation as it stood before that turn was saved, so Auto worked an empty-looking transcript.
  useEffect(() => window.kaiDesktop.onAgentRunState(({ conversationId, status }) => {
    if (status === 'started') {
      setRunningConversationIds((current) => current.includes(conversationId) ? current : [...current, conversationId]);
      setFailedConversationIds((current) => current.filter((id) => id !== conversationId));
      // A new run begins a new stretch of reasoning; the previous run's thinking has been read or passed by.
      setThinkingByConversation((current) => { if (!(conversationId in current)) return current; const next = { ...current }; delete next[conversationId]; return next; });
    } else {
      setRunningConversationIds((current) => current.filter((id) => id !== conversationId));
      // The reply itself becomes part of the saved turn, but the reasoning is not saved with it: keep it on screen so
      // the run can still be traced until the next run replaces it.
      setStreamingTextByConversation((current) => { const next = { ...current }; delete next[conversationId]; return next; });
    }
    // On both ends: the request is saved before the run starts, the reply and its events after it ends.
    void window.kaiDesktop.getConversation(conversationId).then(unwrap).then((record) => {
      if (!record) return;
      setConversations((current) => [record, ...current.filter((item) => item.id !== record.id)]);
      if (status !== 'started' && record.origin?.kind !== 'lead' && !record.guidedBuild?.enabled && record.leadHandoffs?.length) {
        const lifecycle = [...record.events].reverse().find((event) => event.type === 'agent.lifecycle');
        void notifyLeadCompletionRef.current(record, lifecycle?.type === 'agent.lifecycle' && lifecycle.status === 'completed').catch(() => undefined);
      }
    }).catch(() => undefined);
  }), []);

  // Auto parking on a person is not visible in the run's own state — the session stays alive across turns — so the
  // parked conversations are tracked here. Without it a run stopped at a cap would show a Pause button and no way to
  // carry on from the screen it was started on.
  useEffect(() => window.kaiDesktop.onAutoChanged((status) => {
    setAutoWaitingConversationIds((current) => status.phase === 'waiting-for-you'
      ? (current.includes(status.conversationId) ? current : [...current, status.conversationId])
      : current.filter((id) => id !== status.conversationId));
  }), []);

  useEffect(() => {
    void window.kaiDesktop.reportView(view, activeConversationId).catch(() => undefined);
  }, [view, activeConversationId]);

  const applicationLoaded = bootstrap !== null;
  useEffect(() => {
    // Wait for startup to restore the choice, so the placeholder state never overwrites it.
    if (!applicationLoaded) return;
    rememberAgentChoice({ agent: selectedAgent, route: selectedRoute, execution: executionMode }, window.localStorage, windowId);
    try {
      window.localStorage.setItem(LAST_COMPOSER_CHOICE_KEY, JSON.stringify({
        agent: selectedAgent,
        execution: executionMode,
        autonomy: selectedAutonomy,
        model: modelChoices[`${executionMode}:${selectedAgent}`] ?? '',
        style: selectedWorkspaceStyle,
        helpers: selectedWorkspaceHelpers,
        // The active draft's connection and reasoning effort, so a new window or relaunch restores them too.
        apiProvider: activeComposerSelection?.apiProvider ?? '',
        reasoning: activeComposerSelection?.reasoning ?? '',
      }));
    } catch {
      // Remembering the last choice is a convenience only.
    }
  }, [applicationLoaded, executionMode, selectedAgent, selectedRoute, selectedAutonomy, modelChoices, selectedWorkspaceStyle, selectedWorkspaceHelpers, activeComposerSelection?.apiProvider, activeComposerSelection?.reasoning]);

  useEffect(() => {
    try {
      window.localStorage.setItem('kai.threadsOpen', String(threadsOpen));
    } catch {
      // Remembering panel visibility is a convenience only.
    }
  }, [threadsOpen]);

  useEffect(() => {
    try {
      window.localStorage.setItem('kai.contextOpen', String(contextOpen));
    } catch {
      // Remembering panel visibility is a convenience only.
    }
  }, [contextOpen]);

  useEffect(() => {
    try {
      window.localStorage.setItem('kai.sidebarWidth', String(sidebarWidth));
      window.localStorage.setItem('kai.contextWidth', String(contextWidth));
      window.localStorage.setItem('kai.previewWidth', String(previewWidth));
    } catch {
      // Remembering pane widths is a convenience only.
    }
  }, [contextWidth, previewWidth, sidebarWidth]);

  useEffect(() => {
    try {
      window.localStorage.setItem('kai.previewOpen', String(previewOpen));
    } catch {
      // Remembering pane visibility is a convenience only.
    }
  }, [previewOpen]);

  const openConversationRef = useRef(openConversation);
  openConversationRef.current = openConversation;
  const openProjectRef = useRef(openProject);
  openProjectRef.current = openProject;
  const activeProjectIdRef = useRef<string | null>(null);
  activeProjectIdRef.current = bootstrap?.activeProjectId ?? null;
  /*
   * Which conversation is on screen *now*, for a run that has been going for a while.
   *
   * `runConversation` closes over the value from when it was sent, so a long run was comparing against a tab the
   * person had since left: start a run in one tab, switch to another, and the first tab's failure put its error
   * banner over the second one — an error about work that is not on screen, with nothing saying so.
   */
  const activeConversationIdRef = useRef<string | null>(null);
  activeConversationIdRef.current = activeConversationId;
  useEffect(() => window.kaiDesktop.onOpenConversation(({ conversationId, projectId, openTab, background }) => {
    void (async () => {
      // A run working unattended gets its tab and nothing more: no switch of project, view or open conversation, so
      // whatever the person is in the middle of (a design build in the Studio, say) carries on undisturbed.
      if (background) {
        const loaded = await window.kaiDesktop.getConversation(conversationId).then(unwrap).catch(() => null);
        if (loaded) setConversations((current) => [loaded, ...current.filter((item) => item.id !== conversationId)]);
        // An unattended crew run gets no tab: its log is read from the Crew screen.
        if (loaded && isCrewConversation(loaded)) return;
        if (loaded?.projectId === activeProjectIdRef.current) {
          setOpenConversationIds((current) => (current.includes(conversationId) ? current : [...current, conversationId]));
        }
        return;
      }
      // A conversation belongs to a project; switch to it first or the composer would show the wrong one.
      if (projectId && projectId !== activeProjectIdRef.current) await openProjectRef.current(projectId, 'stay');
      // Auto hands a split's remainder to a conversation of its own, so it needs a tab, not just to be shown.
      if (openTab) setOpenConversationIds((current) => current.includes(conversationId) ? current : [...current, conversationId]);
      await openConversationRef.current(conversationId);
    })();
  }), []);
  // Fork and rewind are main-process operations, so every other window needs to hear about the result. The window
  // that asked also receives this and simply replaces the same record.
  useEffect(() => window.kaiDesktop.onConversationChanged(({ conversationId }) => {
    void window.kaiDesktop.getConversation(conversationId).then((response) => {
      if (!response.ok || !response.data) return;
      const updated = response.data;
      setConversations((current) => [updated, ...current.filter((item) => item.id !== updated.id)]);
    });
  }), []);

  const appearanceRef = useRef(appearance);
  appearanceRef.current = appearance;
  const changeAppearance = useCallback((next: Appearance): void => {
    setAppearanceState(next);
    saveAppearance(next);
    applyAppearance(next);
  }, []);
  useEffect(() => { applyAppearance(appearanceRef.current); }, []);
  // Opening the terminal is how the person reads what an agent started in it, so the count clears.
  useEffect(() => { if (terminalOpen) setAgentTerminals(0); }, [terminalOpen]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent): void {
      // Ctrl + / Ctrl - / Ctrl 0 change the text size the way they do in an editor, from anywhere, even in a field.
      if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.defaultPrevented) {
        const grow = event.key === '=' || event.key === '+';
        const shrink = event.key === '-' || event.key === '_';
        if (grow || shrink || event.key === '0') {
          event.preventDefault();
          const current = appearanceRef.current;
          changeAppearance({ ...current, textScale: event.key === '0' ? 100 : clampScale(current.textScale + (grow ? 5 : -5)) });
          return;
        }
      }
      if (event.defaultPrevented || shortcutSheetOpenRef.current) return;
      // Ctrl+Shift+T brings back the last conversation tab that was closed, as in a browser.
      if ((event.ctrlKey || event.metaKey) && event.shiftKey && !event.altKey && event.key.toLowerCase() === 't') {
        event.preventDefault();
        void reopenClosedTabRef.current();
        return;
      }
      const action = matchingShortcutAction(event, shortcutsRef.current);
      if (!action) return;
      const target = event.target;
      const typing = target instanceof HTMLElement && (
        target.tagName === 'INPUT'
        || target.tagName === 'TEXTAREA'
        || target.tagName === 'SELECT'
        || target.isContentEditable
      );
      if (typing && action !== 'command-palette') return;
      event.preventDefault();
      if (action === 'workbench') setView('workspace');
      else if (action === 'code') setView('code');
      else if (action === 'new-window') void openNewWindow();
      else if (action === 'terminal') setTerminalOpen((open) => !open);
      else if (action === 'command-palette') setCommandPaletteOpen(true);
      else if (action === 'threads') setThreadsOpen((open) => !open);
      else if (action === 'context-panel') setContextOpen((open) => !open);
      else if (action === 'shortcuts') setShortcutSheetOpen(true);
    }

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  async function chooseProject(): Promise<void> {
    const project = await perform(() => window.kaiDesktop.chooseProject().then(unwrap), 'Opening project');
    if (!project) return;
    const next = await perform(() => window.kaiDesktop.bootstrap().then(unwrap), 'Refreshing workspace');
    if (next) {
      setBootstrap(next);
      const builderId = preferredConversationId(next, conversations);
      setActiveConversationId(builderId);
      restoreProjectTabs(next.activeProjectId, builderId);
      setView('workspace');
    }
  }

  function openOperations(tab: OperationsTab): void {
    setOperationsTab(tab);
    setView('operations');
  }

  function restoreProjectTabs(projectId: string | null, activeId: string | null): void {
    const projectConversations = conversations.filter((conversation) => conversation.projectId === projectId && conversation.origin?.kind !== 'lead' && !isCrewConversation(conversation));
    setOpenConversationIds(liveOpenTabs(
      readOpenTabs(window.localStorage, projectId, bootstrap?.windowId),
      projectConversations,
      activeId,
    ));
  }

  async function openProject(id: string, destination: 'workspace' | 'code' | 'import' | 'stay' = 'workspace'): Promise<BootstrapPayload | null> {
    const next = await perform(() => window.kaiDesktop.openProject(id).then(unwrap), 'Opening project');
    if (next) {
      setBootstrap(next);
      const activeId = preferredConversationId(next, conversations);
      setActiveConversationId(activeId);
      restoreProjectTabs(next.activeProjectId, activeId);
      if (destination !== 'stay') setView(destination);
    }
    return next ?? null;
  }

  /**
   * Takes the open Composer project into the Project Studio and starts a plan attached to its folder. This is the
   * entry point for a project that was started without a plan: the interview reads the code that is already there,
   * and the plan is written under the project's own `.kai/spec`.
   */
  function planInStudio(): void {
    if (!activeProject) return;
    setStudioPlanRequest({ projectId: activeProject.id, nonce: Date.now() });
    setView('studio');
  }

  async function openProjectInStudio(projectId: string): Promise<void> {
    const opened = await openProject(projectId, 'stay');
    if (!opened) return;
    setStudioPlanRequest({ projectId, nonce: Date.now() });
    setView('studio');
  }

  async function openProjectInBuild(projectId: string): Promise<void> {
    const opened = await openProject(projectId, 'stay');
    if (opened) setView('build');
  }

  async function openProjectInCrew(projectId: string): Promise<void> {
    const opened = await openProject(projectId, 'stay');
    if (opened) setView('crew');
  }

  async function openProjectInWorkflows(projectId: string): Promise<void> {
    const opened = await openProject(projectId, 'stay');
    if (opened) setView('workflows');
  }

  async function runCodeGuidedBuild(prompt: string, build: GuidedBuild, mode: 'coach' | 'plan' | 'review' | 'show-code' | 'write-code', userMessage?: string, override?: GuidedRunOverride): Promise<void> {
    if (!bootstrap || !activeProject) return;
    let conversation = activeConversation?.projectId === activeProject.id ? activeConversation : null;
    if (!conversation) {
      conversation = await perform(() => window.kaiDesktop.createConversation(activeProject.id, '').then(unwrap), 'Starting Guided Build');
      if (!conversation) return;
      setConversations((current) => [conversation!, ...current.filter((item) => item.id !== conversation!.id)]);
      setActiveConversationId(conversation.id);
    }
    // The Coach never falls back to the Builder: with a local default Builder that would hand planning to a small model.
    const fallback: RoleTarget = { execution: 'cli', agent: selectedAgent };
    const coachSide = mode === 'coach' || mode === 'plan' || mode === 'review';
    const team = bootstrap ? startingTargets(bootstrap.settings) : { coach: null, builder: null };
    const savedBuilder = build.builderTarget ?? team.builder ?? fallback;
    const saved = coachSide ? build.coachTarget ?? team.coach ?? fallback : savedBuilder;
    // A one-run choice (the "With..." menu, or a retry on the stronger model) is used for this run and never saved.
    const target = override?.target ?? saved;
    const state = { ...build, enabled: true, builderTarget: savedBuilder, coachTarget: build.coachTarget ?? team.coach ?? fallback };
    const prepared = { ...conversation, guidedBuild: state, updatedAt: new Date().toISOString() };
    await saveConversationRecord(prepared);
    const displayText = (mode === 'review' ? 'Coach: check my edit' : mode === 'show-code' ? `Builder: show code${userMessage ? ` for ${userMessage}` : ''}` : mode === 'write-code' ? `Builder: implement ${userMessage || 'this step'}` : `Coach: ${userMessage || (mode === 'plan' ? 'make my coding plan' : 'answer my question')}`).slice(0, 500);
    await runConversation(prepared, prompt, {
      learningRun: true,
      agent: target.agent ?? selectedAgent,
      execution: target.execution,
      route: 'direct',
      autonomy: mode === 'show-code' || mode === 'plan' || mode === 'review' || mode === 'coach' ? 'plan' : selectedAutonomy,
      ...(mode === 'write-code' && (override ? override.local : describeRole(target, {}, bootstrap.settings).local) ? { toolRoundLimit: LOCAL_BUILDER_ROUNDS } : {}),
      ...(target.execution === 'api' && target.api ? { apiConnection: target.api, ...(target.api.model ? { model: target.api.model } : {}) } : {}),
      ...(target.execution === 'cli' && target.model ? { model: target.model } : {}),
      displayText,
    });
  }

  async function updateGuidedBuildFromCode(build: GuidedBuild): Promise<void> {
    if (!activeConversation || activeConversation.projectId !== activeProject?.id) return;
    await saveConversationRecord({ ...activeConversation, guidedBuild: build, updatedAt: new Date().toISOString() });
  }

  async function openStudioProject(
    studioProjectId: string,
    destination: 'composer' | 'editor' | 'generate' | 'crew',
    guidedBuildTitle?: string,
  ): Promise<boolean> {
    const launch = await perform(
      () => window.kaiDesktop.launchStudioProject({ projectId: studioProjectId, destination }).then(unwrap),
      destination === 'crew' ? 'Preparing the crew' : destination === 'composer' ? 'Preparing the composer' : destination === 'generate' ? 'Starting project generation' : 'Opening the code editor',
    );
    if (!launch) return false;
    const next = await openProject(launch.projectId, 'stay');
    if (!next) return false;
    if (destination === 'composer') setLeadStudioHandoffProjectId(launch.projectId);
    if (destination === 'editor') {
      setView('code');
      return true;
    }
    if (destination === 'crew') {
      setCrewGoalRequest({ goal: launch.prompt, nonce: Date.now() });
      setView('crew');
      return true;
    }

    // Reopen the project's existing Guided Build session when moving from Studio back to code.
    // Starting a fresh conversation here used to discard the Coach discussion and current step.
    if (guidedBuildTitle) {
      const existingSummary = conversations.find((item) => item.projectId === launch.projectId && item.guidedBuild?.enabled);
      if (existingSummary) {
        const existing = await perform(() => window.kaiDesktop.getConversation(existingSummary.id).then(unwrap), 'Opening your Guided Build');
        if (existing) {
          setConversations((current) => [existing, ...current.filter((item) => item.id !== existing.id)]);
          setActiveConversationId(existing.id);
          setView('workspace');
          return true;
        }
      }
    }

    const conversation = await perform(
      () => window.kaiDesktop.createConversation(launch.projectId, launch.prompt).then(unwrap),
      'Creating conversation',
    );
    if (!conversation) return false;
    const initializedConversation = guidedBuildTitle ? {
      ...conversation,
      guidedBuild: {
        enabled: true,
        // A new plan starts with the person's saved Model team, else a local Builder.
        coachTarget: bootstrap ? startingTargets(bootstrap.settings).coach : null,
        builderTarget: bootstrap ? startingTargets(bootstrap.settings).builder : null,
        coachAgent: selectedAgent,
        coachModel: '',
        builderAgent: selectedAgent,
        builderModel: modelFor(selectedAgent, executionMode, modelChoices[`${executionMode}:${selectedAgent}`]),
        style: 'senior-dev' as const,
        detail: 'step-by-step' as const,
        questions: 'decisions' as const,
        followEdits: true,
        handsOn: 'guided' as const,
        builderLock: 'escalate' as const,
        planTitle: guidedBuildTitle,
        // The plan is made from the Studio brief, with the person's decisions kept and risky assumptions flagged.
        // Clipped to what the saved record allows: a brief edited by hand can be long, and a record over the limit would not load.
        brief: briefFromLaunchPrompt(launch.prompt).slice(0, 30_000),
        steps: [],
        currentStep: 0,
        review: null,
      },
    } : conversation;
    if (guidedBuildTitle) await saveConversationRecord(initializedConversation);
    // Studio can select a participation mode before this conversation has an id. Bind that exact
    // split to the newly created conversation before a generate run starts (or Composer is shown).
    adoptSplit(NEW_TAB, conversation.id, bootstrap?.windowId);
    setConversations((current) => [initializedConversation, ...current]);
    setActiveConversationId(initializedConversation.id);
    if (destination === 'generate') {
      setView('workspace');
      const split = readStoredSplit(initializedConversation.id, bootstrap?.windowId) ?? readLastSplit(bootstrap?.windowId);
      if (architectSplitActive(split)) {
        await perform(
          () => window.kaiDesktop.runArchitect({
            projectId: launch.projectId,
            conversationId: initializedConversation.id,
            prompt: launch.prompt,
            split,
            agent: selectedAgent,
            execution: executionMode,
            route: selectedRoute,
            autonomy: selectedAutonomy,
          }).then(unwrap),
          'Starting the Architect and Implementer',
        );
      } else {
        await runConversation(initializedConversation, launch.prompt);
      }
      return true;
    }
    setWorkspaceCommand({ kind: 'prompt', nonce: Date.now(), prompt: launch.prompt });
    setView('workspace');
    return true;
  }

  async function startStudioInWorkspace(studioProjectId: string, title: string): Promise<boolean> {
    if (!(await openStudioProject(studioProjectId, 'composer', title))) return false;
    setView('workspace');
    setSelectLeadNonce((value) => value + 1);
    return true;
  }

  async function openProjectInNewWindow(id: string): Promise<void> {
    await perform(() => window.kaiDesktop.newWindow(id).then(unwrap), 'Opening project in a new window');
  }

  async function openNewWindow(): Promise<void> {
    await perform(() => window.kaiDesktop.newWindow().then(unwrap), 'Opening a new window');
  }

  async function refreshSetupStatus(): Promise<void> {
    try {
      const status = await window.kaiDesktop.setupStatus().then(unwrap);
      setSetupStatus(status);
    } catch {
      // The setup panel keeps its last known state if the main process is busy.
    }
  }

  async function runSetupAction(action: NonNullable<SetupCheck['action']>): Promise<void> {
    if (action === 'open_project') {
      await chooseProject();
    } else if (action === 'open_settings') {
      setSetupOpen(false);
      setSettingsDestination({ category: 'connections', nonce: Date.now() });
      setView('settings');
    } else if (action === 'open_tutor') {
      setSetupOpen(false);
      setSettingsDestination({ category: 'connections', nonce: Date.now() });
      setView('settings');
      setAgentNotice('Open Learning Tutor in Settings to choose a provider and securely save its API key. It is optional and separate from your coding-agent connection.');
    } else if (action === 'open_github') {
      setSetupOpen(false);
      const githubCheck = setupStatus?.checks.find((check) => check.id === 'github');
      if (githubCheck?.detail.includes('not installed')) {
        window.open('https://cli.github.com/', '_blank', 'noopener,noreferrer');
        setAgentNotice('Install GitHub CLI, then choose Reconfigure KAI → Connect GitHub to sign in.');
      } else {
        setView('git');
        setTerminalCommand({ command: 'gh auth login', nonce: Date.now() });
        setTerminalOpen(true);
        setAgentNotice('GitHub sign-in is running in KAI’s Terminal. Follow the prompts and approve access in your browser; GitHub CLI stores the sign-in securely.');
      }
    } else if (action === 'open_remote') {
      setSetupOpen(false);
      setSettingsDestination({ category: 'services', nonce: Date.now() });
      setView('settings');
      setAgentNotice('Turn on KAI Remote in Services and access, then pair each device with its own link.');
    } else if (action === 'start_cognitive1') {
      await controlService('cognitive1', 'start');
    } else {
      await controlService('universalProxy', 'start');
    }
    await refreshSetupStatus();
  }

  async function completeSetup(): Promise<void> {
    const status = await perform(
      () => window.kaiDesktop.completeSetup(true).then(unwrap),
      'Finishing setup',
    );
    if (!status) return;
    setSetupStatus(status);
    setSetupOpen(false);
    setAgentNotice('Setup complete. KAI is ready for your first task.');
  }

  async function removeProject(id: string): Promise<void> {
    const next = await perform(() => window.kaiDesktop.removeProject(id).then(unwrap), 'Removing project');
    if (next) {
      setBootstrap(next);
      const activeId = preferredConversationId(next, conversations);
      setActiveConversationId(activeId);
      restoreProjectTabs(next.activeProjectId, activeId);
    }
  }

  /**
   * Empties the project list. Asked first, because the folders stay but KAI forgets which ones it had and every
   * per-project setting that went with them — the list is a convenience, and losing it by a stray click would not be.
   */
  async function clearProjects(): Promise<void> {
    const confirmed = await confirmDialog({
      title: 'Clear the project list?',
      detail: 'KAI forgets every project in the list, along with its per-project settings. The folders themselves are not touched — open one again and it comes back with a fresh start.',
      confirmLabel: 'Clear list',
    });
    if (!confirmed) return;
    const next = await perform(() => window.kaiDesktop.clearProjects().then(unwrap), 'Clearing projects');
    if (next) {
      setBootstrap(next);
      setActiveConversationId(null);
      restoreProjectTabs(next.activeProjectId, null);
    }
  }

  /**
   * Takes the composer's agent, mode, route and autonomy for the conversation about to be worked in.
   *
   * The order of who has the last word is in `composerSettingsFor`, and the first of the three is the point: the
   * choice the person made *in this conversation* outlives anything the record says, so opening it again — from a
   * thread, from the Studio, from Auto making its own tab — cannot quietly put the composer back to CLI and Ask.
   * Before this, a reopen overwrote what they had chosen, and the record's own last run (or its absence) decided.
   */
  function adoptConversationSettings(conversation: ConversationRecord): void {
    const chosen = composerSettingsFor({
      stored: composerSelections[conversation.id],
      recorded: {
        ...(conversation.activeAgent ? { agent: conversation.activeAgent } : {}),
        ...(conversation.execution ? { execution: conversation.execution } : {}),
        ...(conversation.route ? { route: conversation.route } : {}),
        ...(conversation.autonomy ? { autonomy: conversation.autonomy } : {}),
      },
      current: { agent: selectedAgent, execution: executionMode, route: selectedRoute, autonomy: selectedAutonomy },
    });
    setSelectedAgent(chosen.agent);
    setExecutionMode(chosen.execution);
    setSelectedRoute(chosen.route);
    setSelectedAutonomy(chosen.autonomy);
  }

  /** Closes a conversation tab and remembers it, so Ctrl+Shift+T or the notice can bring it back (U6). */
  function closeConversationTab(id: string, title: string): void {
    setOpenConversationIds((current) => current.filter((open) => open !== id));
    if (id === activeConversationId) setActiveConversationId(openConversations.find((item) => item.id !== id)?.id ?? null);
    rememberClosedTab(window.localStorage, id);
    setClosedTabNotice({ id, title });
  }

  async function reopenClosedTab(id?: string): Promise<void> {
    const live = new Set(conversations.map((conversation) => conversation.id));
    const target = id ?? takeClosedTab(window.localStorage, live, new Set(openConversationIds));
    setClosedTabNotice(null);
    if (target && live.has(target)) await openConversation(target);
  }
  const reopenClosedTabRef = useRef(reopenClosedTab);
  reopenClosedTabRef.current = reopenClosedTab;

  async function openConversation(id: string): Promise<void> {
    const existing = conversations.find((conversation) => conversation.id === id);
    const conversation = existing && !('__summary' in existing) ? existing : await perform(
      () => window.kaiDesktop.getConversation(id).then(unwrap),
      'Loading conversation',
    );
    if (!conversation) return;
    if (conversation.projectId && conversation.projectId !== activeProjectIdRef.current) {
      const opened = await openProjectRef.current(conversation.projectId, 'stay');
      if (!opened) return;
    }
    setConversations((current) => [conversation, ...current.filter((item) => item.id !== id)]);
    if (conversation.origin?.kind === 'lead') { selectLeadChat(id); setSelectLeadNonce(Date.now()); setView('workspace'); return; }
    if (isCrewConversation(conversation)) { setCrewConversationFocus({ runId: conversation.origin?.kind === 'crew' ? conversation.origin.runId : null, nonce: Date.now() }); setView('crew'); return; }
    setActiveConversationId(id);
    adoptConversationSettings(conversation);
    setAgentNotice(null);
    setProxyContinuationAgent(null);
    setView('workspace');
  }

  /** A Studio card can point to a conversation in a different linked project, so open that project first. */
  async function openLinkedRunConversation(id: string): Promise<void> {
    const conversation = await perform(() => window.kaiDesktop.getConversation(id).then(unwrap), 'Loading run conversation');
    if (!conversation) return;
    if (conversation.projectId && conversation.projectId !== activeProjectIdRef.current) {
      const opened = await openProjectRef.current(conversation.projectId, 'stay');
      if (!opened) return;
    }
    await openConversation(id);
  }

  async function createConversation(prompt: string, options: WorkspaceSendOptions = {}): Promise<void> {
    if (!bootstrap || !activeProject) return;
    const conversation = await perform(
      () => window.kaiDesktop.createConversation(activeProject.id, options.displayText?.replace(/^(?:Coach|Builder):\s*/i, '').trim() || prompt).then(unwrap),
      'Creating conversation',
    );
    if (!conversation) return;
    setConversations((current) => [conversation, ...current]);
    setActiveConversationId(conversation.id);
    carryComposerSelection(conversation.id);
    setError(null);
    setAgentNotice(null);
    setProxyContinuationAgent(null);
    setView('workspace');
    await runConversation(conversation, prompt, options);
  }

  /** Whether a different chat has a run going in this project; only one run at a time may edit it. */
  function otherRunInProject(projectId: string, conversationId: string | null, others: Iterable<string> = runningConversationIds): boolean {
    return [...others].some((id) => {
      if (id === conversationId) return false;
      const other = conversations.find((item) => item.id === id);
      return other?.projectId === projectId && other.origin?.kind !== 'crew';
    });
  }

  /** A suggested follow-up in its own tab: started at once, or queued there while the project is busy. */
  async function followUpInNewTab(prompt: string): Promise<void> {
    if (!activeProject || !otherRunInProject(activeProject.id, null)) {
      await createConversation(prompt);
      return;
    }
    const conversation = await perform(() => window.kaiDesktop.createConversation(activeProject.id, prompt).then(unwrap), 'Creating conversation');
    if (!conversation) return;
    setConversations((current) => [conversation, ...current]);
    setActiveConversationId(conversation.id);
    carryComposerSelection(conversation.id);
    setView('workspace');
    queuePrompt({ id: crypto.randomUUID(), conversationId: conversation.id, text: prompt, options: {}, status: 'queued' });
    setAgentNotice('Another run is still working in this project, so this is queued and starts when that one finishes.');
  }

  async function createEmptyConversation(): Promise<string | null> {
    if (!bootstrap) return null;
    const conversation = await perform(
      () => window.kaiDesktop.createConversation(activeProject?.id ?? null, '').then(unwrap),
      'Opening new conversation',
    );
    if (!conversation) return null;
    setConversations((current) => [conversation, ...current]);
    setOpenConversationIds((current) => current.includes(conversation.id) ? current : [...current, conversation.id]);
    setActiveConversationId(conversation.id);
    carryComposerSelection(conversation.id);
    // The composer keeps the choices it is showing. A new thread is the same person in the same moment, and this used
    // to hand them the app's defaults instead — including a hardcoded CLI, which undid an API choice on the way past.
    // The defaults still have their say where they belong: at startup, and in Settings.
    setError(null);
    setAgentNotice(null);
    setProxyContinuationAgent(null);
    setView('workspace');
    return conversation.id;
  }

  /** Opens a queued message in a new empty chat tab, ready to send there, and takes it out of the queue. */
  async function continueQueuedInNewTab(queuedId: string, text: string): Promise<void> {
    if (!activeConversationId) return;
    const sourceId = activeConversationId;
    const id = await createEmptyConversation();
    if (!id) return;
    setComposerDrafts((current) => ({ ...current, [id]: text }));
    updateQueuedPrompt(sourceId, queuedId, 'remove');
  }

  async function sendPrompt(prompt: string, options: WorkspaceSendOptions = {}): Promise<void> {
    if (!bootstrap || !activeConversation) {
      await createConversation(prompt, options);
      return;
    }
    await runConversation(activeConversation, prompt, options);
  }

  async function runConversation(
    conversation: ConversationRecord,
    prompt: string,
    options: WorkspaceSendOptions & { agent?: AgentId; execution?: ExecutionMode; route?: RouteMode; autonomy?: AutonomyMode; model?: string; clientMessageId?: string; learningRun?: boolean; maxCostUsd?: number } = {},
  ): Promise<ConversationRecord | undefined> {
    if (!bootstrap) return;
    const reportRunError = (message: string): void => {
      if (conversation.origin?.kind === 'lead') setLeadErrors((current) => ({ ...current, [conversation.id]: message }));
      else setError(message);
    };
    const runAgentId = options.agent ?? selectedAgent;
    const runExecution = options.execution ?? executionMode;
    const runAutonomy = options.autonomy ?? selectedAutonomy;
    const apiRun = runExecution === 'api';
    const capability = agentCapabilities.find((agent) => agent.id === runAgentId);
    const requestedRoute = options.route ?? selectedRoute;
    const runRoute = apiRun || !capability?.supportsRoutes.includes('proxy') ? 'direct' : requestedRoute;
    // The proxy supplies its own key, so a signed-out CLI can still run through it.
    const proxyWithoutAccount = runRoute === 'proxy' && capability?.state === 'signed_out';
    if (!apiRun && !capability?.available && !proxyWithoutAccount) {
      reportRunError(capability?.unavailableReason ?? `${runAgentId} CLI is not available.`);
      return;
    }
    if (runRoute === 'proxy' && serviceFor(bootstrap, 'universalProxy').status !== 'ready') {
      reportRunError('Start Universal Proxy before running an agent through its proxy route.');
      return;
    }
    // Retries, queued messages and side questions arrive without a connection: they follow the conversation's choice too.
    const apiConnection = options.apiConnection ?? (apiRun && conversation.origin?.kind !== 'lead' && !options.learningRun
      ? withComposerModel(
        workspaceConnection(composerProviders, composerSelectionsRef.current[conversation.id]?.apiProvider, workspaceLocalRoute),
        options.model ?? composerSelectionsRef.current[conversation.id]?.model,
      )
      : undefined);
    if (apiRun && !apiConnection && !directApiCapability?.available) {
      reportRunError(directApiCapability?.unavailableReason ?? 'Direct API mode is not available.');
      return;
    }

    // Warn (never block) when another agent has claimed a file this run will touch.
    const projectForCheck = conversation.projectId ?? activeProject?.id;
    if (projectForCheck && options.selectedPaths?.length) {
      try {
        const check = unwrap(await window.kaiDesktop.coordinationPreflight(projectForCheck, options.selectedPaths));
        if (check.conflicts.length > 0) {
          const detail = check.conflicts.map((conflict) => `${conflict.agent} (${conflict.project}): ${conflict.overlap.join(', ')}`).join('\n');
          if (!(await confirmDialog({
            title: 'Files are already claimed',
            detail: `Another agent is working on files you selected:\n\n${detail}\n\nRun anyway?`,
            confirmLabel: 'Run anyway',
          }))) return;
        }
      } catch {
        // The check is advisory; a failure must not stop the run.
      }
    }

    // A conversation that has grown long is summarised first, so every later request stays small. A failure here
    // never blocks the message: the run simply goes ahead with the full history.
    const runModel = apiConnection?.model || options.model || directApiCapability?.model || '';
    const compactAt = compactThresholdFor(bootstrap.settings.usageBudget, apiRun ? apiConnection?.provider ?? directApiCapability?.provider : null, modelContextFor(bootstrap.settings, runModel));
    if (conversation.origin?.kind !== 'lead' && compactAt > 0 && estimateConversationTokens(conversation) >= compactAt) {
      setAgentNotice('This conversation has grown long, so KAI is summarising the older turns first.');
      const compacted = await window.kaiDesktop.compactConversation(conversation.id, apiConnection ? { apiConnection } : undefined).then(unwrap).catch(() => null);
      if (compacted) {
        setConversations((current) => current.map((item) => item.id === compacted.id ? compacted : item));
        setAgentNotice(`Summarised ${compacted.compaction?.originalTurns ?? 0} earlier turns to keep this conversation fast.`);
      }
    } else {
      setAgentNotice(null);
    }
    setProxyContinuationAgent(null);
    const generation = beginRunGeneration(conversation.id);
    setStreamingTextByConversation((current) => ({ ...current, [conversation.id]: '' }));
    setThinkingByConversation((current) => { if (!(conversation.id in current)) return current; const next = { ...current }; delete next[conversation.id]; return next; });
    setPendingApprovals((current) => current.filter((approval) => approval.conversationId !== conversation.id));
    setRunningConversationIds((current) => current.includes(conversation.id) ? current : [...current, conversation.id]);
    setPausedConversationIds((current) => current.filter((id) => id !== conversation.id));
    setFailedConversationIds((current) => current.filter((id) => id !== conversation.id));
    localRunsInFlight.current.add(conversation.id);
    let builderResult: ConversationRecord | undefined;
    let builderSucceeded = false;
    try {
      const result = unwrap(await window.kaiDesktop.runAgent({
          conversationId: conversation.id,
          prompt,
          ...(options.clientMessageId ? { clientMessageId: options.clientMessageId } : {}),
          ...(options.maxCostUsd ? { maxCostUsd: options.maxCostUsd } : {}),
          ...(options.displayText ? { displayText: options.displayText } : {}),
          ...(options.toolRoundLimit ? { toolRoundLimit: options.toolRoundLimit } : {}),
          agent: runAgentId,
          execution: runExecution,
          route: runRoute,
          autonomy: runAutonomy,
          ...(apiConnection ? { apiConnection } : {}),
          ...(() => {
            const saved = composerSelectionsRef.current[conversation.id];
            const savedFits = saved?.agent === runAgentId && saved?.execution === runExecution;
            const model = modelFor(runAgentId, runExecution, options.model ?? (savedFits ? saved?.model : undefined) ?? modelChoices[`${runExecution}:${runAgentId}`]);
            return model ? { model } : {};
          })(),
          responseStyle: composerSelectionsRef.current[conversation.id]?.style ?? loadDefaultResponseStyle(),
          helpers: composerSelectionsRef.current[conversation.id]?.helpers ?? loadDefaultHelperChoice(),
          ...(() => {
            const codeWriter = codeWriterFor(composerProviders, composerSelectionsRef.current[conversation.id]?.codeWriter ?? loadLastCodeWriter(), leadModelInventory.cliAgents);
            return codeWriter ? { codeWriter } : {};
          })(),
          ...(() => {
            const saved = composerSelectionsRef.current[conversation.id];
            const savedFits = saved?.agent === runAgentId && saved?.execution === runExecution;
            const reasoning = reasoningFor(runAgentId, runExecution, savedFits ? saved?.reasoning : undefined);
            return reasoning ? { reasoning } : {};
          })(),
          ...(options.goal ? { goal: options.goal } : {}),
          ...(options.skills?.length ? { skills: options.skills } : {}),
          ...(options.selectedPaths?.length ? { selectedPaths: options.selectedPaths } : {}),
          // Files picked in the composer already travel as selectedPaths; the images and memory notes travel as chips.
          ...(() => {
            const chips = (options.contextChips ?? []).filter((chip) => chip.type !== 'file');
            return chips.length ? { contextChips: chips } : {};
          })(),
        }));
      setConversations((current) => [
        result.conversation,
        ...current.filter((item) => item.id !== result.conversation.id),
      ]);
      if (conversation.origin?.kind !== 'lead' && !options.learningRun && !conversation.guidedBuild?.enabled && result.conversation.leadHandoffs?.length) {
        builderResult = result.conversation;
        builderSucceeded = result.status === 'completed' && !result.cancelled && !result.error;
      }
      if (result.signInRequired && capability) {
        markSignedOut(capability);
      } else if (result.error) {
        if (!apiRun && runRoute === 'direct' && capability?.supportsRoutes.includes('proxy') && looksLikeAccountLimit(result.error)) {
          setProxyContinuationAgent(runAgentId);
          setAgentNotice(`${capability.displayName}'s usage limit on your subscription was reached. Continue this run through your paid Universal Proxy route instead?`);
        } else {
          setFailedConversationIds((current) => current.includes(conversation.id) ? current : [...current, conversation.id]);
          if (conversation.origin?.kind === 'lead') reportRunError(result.error);
          else if (conversation.id === activeConversationIdRef.current) setError(result.error);
        }
      }
      if (result.status === 'completed' && !result.cancelled && !result.error && !result.signInRequired && runGeneration.current.get(conversation.id) === generation) return result.conversation;
    } catch (caught) {
      setFailedConversationIds((current) => current.includes(conversation.id) ? current : [...current, conversation.id]);
      if (conversation.origin?.kind === 'lead') reportRunError(messageOf(caught));
      else if (conversation.id === activeConversationIdRef.current) setError(messageOf(caught));
    } finally {
      // Only if this run still owns the conversation. A run stopped from outside may return long after the one
      // that replaced it has started, and clearing here would take down state that is no longer this run's.
      if (runGeneration.current.get(conversation.id) === generation) {
        localRunsInFlight.current.delete(conversation.id);
        setRunningConversationIds((current) => current.filter((id) => id !== conversation.id));
        setPausedConversationIds((current) => current.filter((id) => id !== conversation.id));
        setStreamingTextByConversation((current) => { const next = { ...current }; delete next[conversation.id]; return next; });
        setPendingApprovals((current) => current.filter((approval) => approval.conversationId !== conversation.id));
        if (builderResult) {
          const completed = builderResult;
          window.setTimeout(() => { void leadCompletion.notify(completed, builderSucceeded); }, 0);
        }
      }
    }
  }

  // The app owns delivery, so queued turns keep moving when the Workspace view is closed or another chat is open.
  useEffect(() => {
    if (!bootstrap || busy || !composerQueueReady) return;
    for (const [conversationId, items] of Object.entries(queuedPromptsByConversation)) {
      const next = items[0];
      if (!next || next.status !== 'queued' || runningConversationIds.includes(conversationId)
        || localRunsInFlight.current.has(conversationId)
        || dispatchingQueuedConversations.current.has(conversationId)) continue;
      // Waits while another chat's run holds the project, rather than being refused.
      const projectId = conversations.find((item) => item.id === conversationId)?.projectId;
      if (projectId && otherRunInProject(projectId, conversationId, [...runningConversationIds, ...localRunsInFlight.current, ...dispatchingQueuedConversations.current])) continue;
      dispatchingQueuedConversations.current.add(conversationId);
      void (async () => {
        try {
          // The main process claims the head item under the store lock. A second window cannot deliver it too.
          const claim = await window.kaiDesktop.claimQueuedPrompt(conversationId, next.id).then(unwrap);
          setQueuedPromptsByConversation(claim.queue);
          if (!claim.claimed) return;
          const latest = await window.kaiDesktop.getConversation(conversationId).then(unwrap);
          if (!latest) throw new Error('The conversation no longer exists.');
          if (!latest.projectId) throw new Error('This conversation is not attached to a project.');
          if (!queuedPromptWasAccepted(latest, next.id)) {
            if (next.options.architect && architectSplitActive(next.options.architect)) {
              // A scope idea typed during an Architect run is queued by the composer. Start its follow-up with
              // the same pair and mode instead of silently routing it through the one-agent send path.
              if (hasArchitectConversation(next.options.architect, latest)) {
                await window.kaiDesktop.architectRespond({ conversationId, message: next.text, clientMessageId: next.id,
                  composer: { agent: next.options.agent ?? selectedAgent, execution: next.options.execution ?? executionMode,
                    route: next.options.route ?? selectedRoute, autonomy: next.options.autonomy ?? selectedAutonomy } }).then(unwrap);
              } else await window.kaiDesktop.runArchitect({
                projectId: latest.projectId,
                conversationId,
                prompt: next.text,
                clientMessageId: next.id,
                split: next.options.architect,
                agent: next.options.agent ?? selectedAgent,
                execution: next.options.execution ?? executionMode,
                route: next.options.route ?? selectedRoute,
                autonomy: next.options.autonomy ?? selectedAutonomy,
                ...(next.options.goal ? { goal: next.options.goal } : {}),
                ...(next.options.skills?.length ? { skills: next.options.skills } : {}),
                ...(next.options.selectedPaths?.length ? { selectedPaths: next.options.selectedPaths } : {}),
                ...(next.options.contextChips?.length ? { contextChips: next.options.contextChips } : {}),
              }).then(unwrap);
              const queue = await window.kaiDesktop.updateQueuedPrompt({ conversationId, id: next.id, action: 'accepted' }).then(unwrap);
              setQueuedPromptsByConversation(queue);
              return;
            }
            await runConversation(latest, next.text, { ...next.options, clientMessageId: next.id });
          }
          const updated = await window.kaiDesktop.getConversation(conversationId).then(unwrap);
          if (!updated || !queuedPromptWasAccepted(updated, next.id)) {
            throw new Error('KAI did not accept this message. Check the agent connection and retry.');
          }
          const queue = await window.kaiDesktop.updateQueuedPrompt({ conversationId, id: next.id, action: 'accepted' }).then(unwrap);
          setQueuedPromptsByConversation(queue);
        } catch (caught) {
          const queue = await window.kaiDesktop.updateQueuedPrompt({ conversationId, id: next.id, action: 'block', error: messageOf(caught) })
            .then(unwrap).catch(() => null);
          if (queue) setQueuedPromptsByConversation(queue);
          else setError(messageOf(caught));
        } finally {
          dispatchingQueuedConversations.current.delete(conversationId);
        }
      })();
    }
  }, [bootstrap, busy, composerQueueReady, conversations, queuedPromptsByConversation, runningConversationIds]);

  /** What Stop, Pause and Resume can act on for a conversation, read the same way the composer decides what to draw. */
  function controlStateFor(conversationId: string): RunControlState {
    return {
      running: runningConversationIds.includes(conversationId),
      paused: pausedConversationIds.includes(conversationId),
      autoWaiting: autoWaitingConversationIds.includes(conversationId),
      awaitingApproval: pendingApprovals.some((approval) => approval.conversationId === conversationId),
    };
  }

  async function cancelConversation(conversationId: string | null = activeConversationId): Promise<void> {
    // Not "is a turn running": Stop is also drawn for a run that is paused, waiting on a question, or parked by Auto
    // for the person, and in those states there is no turn in flight. Asking for one made Stop do nothing exactly
    // when the person most needed it.
    if (!conversationId || !canStopRun(controlStateFor(conversationId))) return;
    // Auto keeps a session alive across turns, keyed by conversation. Cancelling the run in flight on its own leaves
    // that session free to start the next turn, so Stop looked as though it had done nothing. Auto is asked first, so
    // it cannot start another turn behind the cancel — but its answer is not waited for. It only comes back once its
    // whole loop has unwound, and a Stop that waits on that never ends the run when the loop is waiting itself.
    // A conversation with no Auto session simply has nothing to stop, so a refusal here is not worth reporting.
    const stoppingAuto = window.kaiDesktop.stopAuto({ conversationId }).catch(() => undefined);
    const isLead = conversations.some((conversation) => conversation.id === conversationId && conversation.origin?.kind === 'lead');
    let cancelled: boolean | null;
    if (isLead) {
      try { cancelled = await window.kaiDesktop.cancelAgent(conversationId).then(unwrap); }
      catch (caught) { setLeadErrors((current) => ({ ...current, [conversationId]: messageOf(caught) })); return; }
    } else cancelled = await perform(() => window.kaiDesktop.cancelAgent(conversationId).then(unwrap), 'Stopping agent');
    // Auto is given a moment to finish unwinding, then left to finish on its own.
    await Promise.race([stoppingAuto, new Promise<void>((resolve) => { window.setTimeout(resolve, AUTO_STOP_WAIT_MS); })]);
    // A failed call already reported itself; the run may still be alive, so nothing is cleared.
    if (cancelled === null) return;
    // Whatever was parked on the person is over once the run has been told to stop. Without this a run that had
    // nothing in flight kept its "waiting for you" banner and its Stop button after Stop had worked.
    setAutoWaitingConversationIds((current) => current.filter((id) => id !== conversationId));
    setPausedConversationIds((current) => current.filter((id) => id !== conversationId));
    setPendingApprovals((current) => current.filter((approval) => approval.conversationId !== conversationId));
    setAgentNotice(cancelled ? 'Stopping the current agent run.' : 'Stopped.');
    // A run still in flight stays marked active until its result settles. A queued follow-up must not begin beside a
    // process that has only been asked to stop and is still cleaning up.
    //
    // A run that is blocked inside something that does not watch for Stop would otherwise sit there for good with
    // nothing on screen saying so. Say it, and say what ends it.
    window.setTimeout(() => {
      if (runningConversationIdsRef.current.includes(conversationId)) {
        setAgentNotice('Stop was sent, but the run is still going. "Stop everything" in Operations ends every run at once.');
      }
    }, STOP_STILL_RUNNING_MS);
  }

  /**
   * The way out of a run the renderer can no longer control.
   *
   * Every flag on this screen is cleared by the run's own `finally`, so a call that never returned leaves the
   * composer disabled for good with nothing on screen that ends it. This stops every run in the main process and
   * then drops the state those `finally` blocks would have cleared, so the app is usable again either way.
   */
  async function stopEverything(): Promise<void> {
    try {
      const result = await window.kaiDesktop.stopAllRuns().then(unwrap);
      // Retire each conversation first, so a run still waiting on a call that eventually returns cannot clear the
      // state of whatever the person starts next.
      for (const conversationId of runningConversationIdsRef.current) retireRunGeneration(conversationId);
      setRunningConversationIds([]);
      setPausedConversationIds([]);
      setAutoWaitingConversationIds([]);
      setFailedConversationIds([]);
      setPendingApprovals([]);
      setStreamingTextByConversation({});
      // Moved past the calls still in flight, so the tokens they hold no longer own the status sentence and the
      // `finally` they are waiting in cannot clear whatever the next action puts up.
      busyToken.current += 1;
      setBusy(null);
      // Only a run's own `finally` clears these, and they are what the queue dispatcher checks before starting
      // work: left set, they would stop that conversation from ever running again.
      localRunsInFlight.current.clear();
      dispatchingQueuedConversations.current.clear();
      // Every waiting instruction is held, not just the one caught mid-send. Clearing the flags above re-arms the
      // queue dispatcher, so leaving rows `queued` would start the next task the instant the person asked for
      // everything to stop. `blocked` rows are skipped by the dispatcher and keep their text for a retry.
      const heldCount = Object.values(queuedPromptsByConversation)
        .reduce((total, items) => total + items.filter((item) => item.status !== 'blocked').length, 0);
      const queue = await window.kaiDesktop.holdQueuedPrompts('Stopped. Retry when you are ready.').then(unwrap);
      setQueuedPromptsByConversation(queue);
      void refreshInterrupted();
      setAgentNotice(result.stoppedRuns === 0 && result.clearedRuns === 0
        ? 'Nothing was running.'
        : `Stopped ${result.stoppedRuns} run${result.stoppedRuns === 1 ? '' : 's'}`
          + `${result.clearedRuns > 0 ? `, cleared ${result.clearedRuns} left over from an earlier session` : ''}`
          + `${heldCount > 0 ? `, and held ${heldCount} waiting instruction${heldCount === 1 ? '' : 's'}` : ''}.`);
    } catch (caught) {
      setError(messageOf(caught));
    }
  }

  async function handoffConversation(agent: AgentId, prompt: string): Promise<void> {
    setSelectedAgent(agent);
    if (!activeConversation) {
      await createConversation(prompt, { agent });
      return;
    }
    await runConversation(activeConversation, prompt, { agent });
  }

  async function compareConversation(prompt: string, targetAgent: AgentId): Promise<CompareRun> {
    if (!bootstrap || !activeProject) throw new Error('Open a project before comparing agents.');
    return execute('Comparing agents in isolated worktrees', () => window.kaiDesktop.startCompare({
      projectId: activeProject.id,
      prompt,
      agent: selectedAgent,
      targetAgent,
      execution: executionMode,
      route: executionMode === 'api' ? selectedRoute : 'direct',
      autonomy: selectedAutonomy,
    }).then(unwrap));
  }

  async function pickCompareWinner(id: string, side: 'left' | 'right'): Promise<void> {
    await execute('Applying comparison changes', () => window.kaiDesktop.pickCompareWinner(id, side).then(unwrap));
    setAgentNotice(`Applied the ${side} agent's changes to the workspace.`);
  }

  async function discardCompare(id: string): Promise<void> {
    await execute('Discarding comparison', () => window.kaiDesktop.discardCompare(id).then(unwrap));
  }

  async function openCompareWorktree(id: string, side: 'left' | 'right'): Promise<void> {
    await execute('Opening comparison worktree', () => window.kaiDesktop.openCompareWorktree(id, side).then(unwrap));
  }

  async function reviewConversationCheckpoint(conversationId: string, turnId: string): Promise<CheckpointReview> {
    return execute('Reviewing turn changes', () => window.kaiDesktop.reviewCheckpoint(conversationId, turnId).then(unwrap));
  }

  async function refreshConversationRecord(id: string): Promise<void> {
    const conversation = await window.kaiDesktop.getConversation(id).then(unwrap);
    if (!conversation) return;
    setConversations((current) => [conversation, ...current.filter((item) => item.id !== id)]);
  }

  async function rejectConversationFile(conversationId: string, turnId: string, filePath: string): Promise<void> {
    await execute('Restoring file from checkpoint', () => window.kaiDesktop.rejectCheckpointFile(conversationId, turnId, filePath).then(unwrap));
    await refreshConversationRecord(conversationId);
  }

  async function restoreConversationCheckpoint(conversationId: string, turnId: string): Promise<void> {
    await execute('Restoring turn checkpoint', () => window.kaiDesktop.restoreCheckpoint(conversationId, turnId).then(unwrap));
    await refreshConversationRecord(conversationId);
  }

  async function listConfigBackups(): Promise<ConfigBackup[]> {
    return execute('Loading configuration backups', () => window.kaiDesktop.listBackups().then(unwrap));
  }

  async function createConfigBackup(name?: string): Promise<ConfigBackup> {
    return execute('Creating configuration backup', () => window.kaiDesktop.createBackup(name).then(unwrap));
  }

  async function restoreConfigBackup(id: string): Promise<void> {
    await execute('Restoring configuration backup', () => window.kaiDesktop.restoreBackup(id).then(unwrap));
    await loadApplication();
  }

  async function deleteConfigBackup(id: string): Promise<void> {
    await execute('Deleting configuration backup', () => window.kaiDesktop.deleteBackup(id).then(unwrap));
  }

  async function execute<T>(message: string, task: () => Promise<T>): Promise<T> {
    const result = await perform(task, message);
    if (result === null) throw new Error(error ?? 'The operation failed.');
    return result;
  }

  async function respondToApproval(approved: boolean, useFullAccess = false, answer?: string, requestId?: string): Promise<void> {
    const approval = requestId
      ? pendingApprovals.find((item) => item.requestId === requestId)
      : pendingApproval;
    if (!approval) return;
    if (useFullAccess) {
      setSelectedAutonomy('full');
      updateComposerSelection({ autonomy: 'full' });
      setAgentNotice('Full access is on for this conversation, including the run in progress.');
    }
    const response = () => window.kaiDesktop.respondToApproval({
        conversationId: approval.conversationId,
        requestId: approval.requestId,
        approved,
        ...(answer ? { answer } : {}),
        ...(useFullAccess ? { fullAccess: true } : {}),
      }).then(unwrap);
    if (conversations.some((conversation) => conversation.id === approval.conversationId && conversation.origin?.kind === 'lead')) {
      try { await response(); }
      catch (caught) { setLeadErrors((current) => ({ ...current, [approval.conversationId]: messageOf(caught) })); return; }
    } else {
      await perform(response, approval.options
        ? (answer ? `Answered: ${answer}` : 'Declined to answer')
        : approval.runQuestion
          ? (approved ? 'Continuing the run' : 'Finishing the run')
          : (approved ? 'Approving project change' : 'Denying project change'));
    }
    setPendingApprovals((current) => current.filter((item) => item.requestId !== approval.requestId));
  }

  async function refreshAgentCapabilities(): Promise<void> {
    const statuses = await perform(
      () => Promise.all([
        window.kaiDesktop.agentCapabilities().then(unwrap),
        window.kaiDesktop.directApiCapability().then(unwrap),
      ]),
      'Refreshing agent status',
    );
    if (!statuses) return;
    const [capabilities, apiCapability] = statuses;
    setAgentCapabilities(capabilities);
    setDirectApiCapability(apiCapability);
    if (executionMode === 'api') {
      setAgentNotice(apiCapability.available
        ? `${apiCapability.displayName} is ready.`
        : apiCapability.unavailableReason ?? 'Direct API status was refreshed.');
      return;
    }
    const selected = capabilities.find((agent) => agent.id === selectedAgent);
    setAgentNotice(selected?.available
      ? `${selected.displayName} is ready.`
      : selected?.unavailableReason ?? 'Agent status was refreshed.');
  }

  function markSignedOut(capability: AgentCapability): void {
    const reason = `${capability.displayName} is not signed in. Use Sign in to connect your account, then send your message again.`;
    setAgentCapabilities((current) => current.map((item) => (item.id === capability.id
      ? { ...item, available: false, state: 'signed_out', unavailableReason: reason }
      : item)));
    setAgentNotice(reason);
  }

  async function signInAgent(agent: AgentId): Promise<void> {
    const result = await perform(
      () => window.kaiDesktop.signInAgent(agent).then(unwrap),
      `Opening ${agent} sign-in`,
    );
    if (!result) return;
    setAgentNotice(result.message);
    if (result.started) await watchAgentSetup(agent, (state) => state === 'ready', 'is signed in and ready.', 180_000);
  }

  async function installAgent(agent: AgentId): Promise<void> {
    const result = await perform(
      () => window.kaiDesktop.installAgent(agent).then(unwrap),
      `Opening ${agent} installer`,
    );
    if (!result) return;
    setAgentNotice(result.message);
    if (!result.started) return;
    await watchAgentSetup(
      agent,
      (state) => state !== 'not_installed',
      'is installed.',
      600_000,
      (capability) => (capability.state === 'signed_out' ? ' Use Sign in to connect your account.' : ''),
    );
  }

  /** Re-checks one agent until an install or sign-in window finishes, so the user does not have to press Refresh. */
  async function watchAgentSetup(
    agent: AgentId,
    done: (state: AgentCapability['state']) => boolean,
    doneMessage: string,
    limitMs: number,
    followUp: (capability: AgentCapability) => string = () => '',
  ): Promise<void> {
    const attempt = ++signInAttempt.current;
    for (let elapsed = 0; elapsed < limitMs && attempt === signInAttempt.current; elapsed += 4_000) {
      await new Promise((resolve) => window.setTimeout(resolve, 4_000));
      const capabilities = await window.kaiDesktop.agentCapabilities().then(unwrap).catch(() => null);
      const current = capabilities?.find((item) => item.id === agent);
      if (!capabilities || !current || attempt !== signInAttempt.current) continue;
      if (done(current.state)) {
        setAgentCapabilities(capabilities);
        setAgentNotice(`${current.displayName} ${doneMessage}${followUp(current)}`);
        return;
      }
    }
  }

  async function deleteConversation(id: string): Promise<void> {
    const removed = await perform(() => window.kaiDesktop.deleteConversation(id).then(unwrap), 'Deleting conversation');
    if (removed === null) return;
    const queue = await window.kaiDesktop.removeQueuedConversation(id).then(unwrap);
    setQueuedPromptsByConversation(queue);
    setConversations((current) => {
      const next = current.filter((conversation) => conversation.id !== id);
      if (activeConversationId === id) setActiveConversationId(next[0]?.id ?? null);
      return next;
    });
  }

  async function renameConversation(id: string, title: string): Promise<void> {
    const listed = conversations.find((item) => item.id === id);
    const conversation = (listed && !('__summary' in listed) ? listed : null) ?? await perform(
      () => window.kaiDesktop.getConversation(id).then(unwrap),
      'Loading conversation',
    );
    if (!conversation) return;
    await saveConversationRecord({ ...conversation, title, updatedAt: new Date().toISOString() });
  }

  async function archiveConversation(id: string, archived: boolean): Promise<void> {
    const listed = conversations.find((item) => item.id === id);
    const conversation = (listed && !('__summary' in listed) ? listed : null) ?? await perform(
      () => window.kaiDesktop.getConversation(id).then(unwrap),
      'Loading conversation',
    );
    if (!conversation) return;
    await saveConversationRecord({ ...conversation, archived, updatedAt: new Date().toISOString() });
  }

  async function forkConversation(id: string, throughTurnId?: string): Promise<string | null> {
    // The main process owns the copy: new turn IDs, no provider session, no run events, and no compaction that
    // reaches past the branch point. Keeping that rule in one place keeps the original untouched.
    const result = await perform(
      () => window.kaiDesktop.forkConversation({ conversationId: id, ...(throughTurnId ? { throughTurnId } : {}) }).then(unwrap),
      'Branching conversation',
    );
    if (!result) return null;
    setConversations((current) => [result.conversation, ...current.filter((item) => item.id !== result.conversation.id)]);
    setActiveConversationId(result.conversation.id);
    setError(null);
    setProxyContinuationAgent(null);
    setView('workspace');
    setAgentNotice(`Branched into "${result.conversation.title}". Continue from here without changing the original chat.`);
    return result.conversation.id;
  }

  /** Branches the chat from its latest message and puts a queued message in the new chat's composer, ready to send. */
  async function branchWithQueued(queuedId: string, text: string): Promise<void> {
    if (!activeConversation) return;
    const source = activeConversation;
    const branchId = await forkConversation(source.id, source.turns.at(-1)?.id);
    if (!branchId) return;
    setComposerDrafts((current) => ({ ...current, [branchId]: text }));
    updateQueuedPrompt(source.id, queuedId, 'remove');
  }

  async function rewindConversation(id: string, turnId: string): Promise<void> {
    const choice = await optionDialog({
      title: 'Rewind to before this message?',
      detail: 'This message and everything after it are removed. You choose below whether project files are put back too.',
      confirmLabel: 'Rewind',
      destructive: true,
      checkboxLabel: 'Restore project files to before this message',
      checkboxChecked: true,
    });
    if (!choice.confirmed) return;
    const result = await perform(
      () => window.kaiDesktop.rewindConversation({ conversationId: id, turnId, restoreFiles: choice.checked }).then(unwrap),
      'Rewinding conversation',
    );
    if (!result) return;
    setConversations((current) => [result.conversation, ...current.filter((item) => item.id !== result.conversation.id)]);
    setAgentNotice(result.checkpoint
      ? `Rewound. ${result.checkpoint.restored.length} file(s) restored and ${result.checkpoint.deleted.length} removed.`
      : 'Rewound to before that message. Project files were left as they are.');
    setError(null);
    setView('workspace');
  }

  async function saveSettings(update: SettingsUpdate): Promise<boolean> {
    const previousDefault = bootstrap?.settings.defaultAgent;
    const settings = await perform(() => window.kaiDesktop.updateSettings(update).then(unwrap), 'Saving settings');
    if (settings) {
      const services = await window.kaiDesktop.serviceStatus().then(unwrap);
      setBootstrap((current) => (current ? { ...current, settings, services } : current));
      // Saving an unrelated settings card must not swap the agent you picked.
      if (!activeConversation && settings.defaultAgent !== previousDefault) setSelectedAgent(settings.defaultAgent);
      await refreshDirectApiStatus();
      return true;
    }
    return false;
  }

  async function saveProjectPreferences(preferences: ProjectPreferences): Promise<void> {
    const saved = await perform(
      () => window.kaiDesktop.updatePreferences(preferences).then(unwrap),
      'Saving project permissions',
    );
    if (saved) setProjectPreferences(saved);
  }

  /** Saves (or, with null, removes) the checks, hooks and review for the open project; true when it was stored. */
  async function saveProjectAutomation(automation: ProjectPreferences['automation'] | null): Promise<boolean> {
    if (!activeProject) return false;
    const base: ProjectPreferences = projectPreferences ?? { schemaVersion: 1, projectId: activeProject.id };
    const { automation: _previous, ...rest } = base;
    const next: ProjectPreferences = automation ? { ...rest, automation } : rest;
    const saved = await perform(() => window.kaiDesktop.updatePreferences(next).then(unwrap), 'Saving project automation');
    if (saved) setProjectPreferences(saved);
    return Boolean(saved);
  }

  /** Saves (or, with null, removes) the team just for the open project; true when it was stored. */
  async function saveProjectTeam(team: AgentTeam | null): Promise<boolean> {
    if (!activeProject) return false;
    const base: ProjectPreferences = projectPreferences ?? { schemaVersion: 1, projectId: activeProject.id };
    const { agentTeam: _previous, ...rest } = base;
    const next: ProjectPreferences = team ? { ...rest, agentTeam: team } : rest;
    const saved = await perform(() => window.kaiDesktop.updatePreferences(next).then(unwrap), 'Saving the project team');
    if (saved) setProjectPreferences(saved);
    return Boolean(saved);
  }

  async function saveConversationRecord(conversation: ConversationRecord): Promise<void> {
    // The conversation list carries a header-only `__summary` record for speed. Workspace can still update settings
    // from that record (for example when Guided Build is toggled), but saving its empty turns would erase history.
    // Fetch the full record first and merge only the header changes before crossing the strict IPC schema.
    const summary = conversation as ConversationRecord & { __summary?: boolean };
    let recordToSave = conversation;
    if (summary.__summary) {
      const full = await perform(
        () => window.kaiDesktop.getConversation(conversation.id).then(unwrap),
        'Loading conversation before saving',
      );
      if (!full) return;
      const { __summary: _summary, turns: _summaryTurns, events: _summaryEvents, ...headerChanges } = summary;
      recordToSave = { ...full, ...headerChanges };
    }
    const saved = await perform(
      () => window.kaiDesktop.saveConversation(recordToSave).then(unwrap),
      'Saving conversation',
    );
    if (!saved) return;
    setConversations((current) => [saved, ...current.filter((item) => item.id !== saved.id)]);
  }

  // Conversations whose Compact was pressed while a run was going: it happens the moment that run ends.
  const [compactWhenIdle, setCompactWhenIdle] = useState<string[]>([]);
  useEffect(() => {
    const ready = compactWhenIdle.filter((id) => !runningConversationIds.includes(id));
    if (ready.length === 0) return;
    setCompactWhenIdle((current) => current.filter((id) => !ready.includes(id)));
    for (const id of ready) void compactConversationNow(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [compactWhenIdle, runningConversationIds]);

  async function compactConversationNow(conversationId: string): Promise<void> {
    const compacted = await perform(
      () => window.kaiDesktop.compactConversation(conversationId, conversationId === activeConversation?.id && executionMode === 'api' && selectedApiConnection ? { apiConnection: selectedApiConnection } : undefined).then(unwrap),
      'Compacting conversation context',
    );
    if (!compacted) return;
    setConversations((current) => current.map((item) => item.id === compacted.id ? compacted : item));
    setAgentNotice(`Compacted ${compacted.compaction?.originalTurns ?? 0} conversation turns into a reusable context briefing.`);
  }

  async function compactActiveConversation(): Promise<void> {
    if (!activeConversation) {
      setError('Open a conversation before compacting context.');
      return;
    }
    // Rewriting the history under an agent that is using it would corrupt the run, so Compact waits for the run to end.
    if (runningConversationIds.includes(activeConversation.id)) {
      // The app compacts before this conversation's next request starts, which for an Auto or Architect run is the
      // next step, not the end of the whole run. If the run ends first, the effect above compacts instead.
      await window.kaiDesktop.compactConversation(activeConversation.id, { beforeNextRun: true }).then(unwrap).catch(() => null);
      setCompactWhenIdle((current) => current.includes(activeConversation.id) ? current : [...current, activeConversation.id]);
      setAgentNotice('KAI will compact this conversation before its next step starts.');
      return;
    }
    await compactConversationNow(activeConversation.id);
  }

  /** Summarises the open conversation and carries on from that summary in a new tab; the old tab is left as it was. */
  async function continueInNewTab(): Promise<void> {
    if (!bootstrap || !activeConversation) return;
    const source = activeConversation;
    const compacted = await perform(
      () => window.kaiDesktop.compactConversation(source.id, executionMode === 'api' && selectedApiConnection ? { apiConnection: selectedApiConnection } : undefined).then(unwrap),
      'Summarising this conversation',
    );
    if (!compacted?.compaction) return;
    setConversations((current) => current.map((item) => item.id === compacted.id ? compacted : item));
    const fresh = await perform(
      () => window.kaiDesktop.createConversation(source.projectId, '').then(unwrap),
      'Opening a new tab',
    );
    if (!fresh) return;
    const now = new Date().toISOString();
    const seeded: ConversationRecord = {
      ...fresh,
      title: `${source.title} (continued)`.slice(0, 120),
      ...(source.activeAgent ? { activeAgent: source.activeAgent } : {}),
      ...(source.execution ? { execution: source.execution } : {}),
      ...(source.route ? { route: source.route } : {}),
      ...(source.autonomy ? { autonomy: source.autonomy } : {}),
      turns: [
        { id: `turn_${crypto.randomUUID()}`, role: 'user', text: `I am continuing "${source.title}" in a new conversation. Here is a briefing of the earlier work:\n\n${compacted.compaction.summary}`, createdAt: now },
        { id: `turn_${crypto.randomUUID()}`, role: 'assistant', text: 'I have the briefing and will carry on from here.', createdAt: now },
      ],
    };
    const saved = await perform(() => window.kaiDesktop.saveConversation(seeded).then(unwrap), 'Saving the new tab');
    if (!saved) return;
    setConversations((current) => [saved, ...current.filter((item) => item.id !== saved.id)]);
    setOpenConversationIds((current) => current.includes(saved.id) ? current : [...current, saved.id]);
    setActiveConversationId(saved.id);
    setView('workspace');
    setAgentNotice('Opened a new tab that continues from a summary of the earlier conversation.');
  }

  /**
   * A quick question asked off to the side of the open conversation, without touching that conversation's own
   * turns or leaving the tab it is in. The first question opens a side conversation tagged to this one; every later
   * question in the same panel continues that same side conversation, so it reads as one short back-and-forth
   * rather than a fresh thread each time.
   */
  async function askSideQuestion(question: string): Promise<void> {
    if (!bootstrap || !activeConversation) return;
    const mainId = activeConversation.id;
    let side = conversations.find((item) => item.sideOf === mainId) ?? null;
    if (!side) {
      const fresh = await perform(
        () => window.kaiDesktop.createConversation(activeConversation.projectId, '').then(unwrap),
        'Opening a side question',
      );
      if (!fresh) return;
      const seeded: ConversationRecord = {
        ...fresh,
        title: 'Side question',
        sideOf: mainId,
        ...(activeConversation.activeAgent ? { activeAgent: activeConversation.activeAgent } : {}),
        ...(activeConversation.execution ? { execution: activeConversation.execution } : {}),
        ...(activeConversation.route ? { route: activeConversation.route } : {}),
        ...(activeConversation.autonomy ? { autonomy: activeConversation.autonomy } : {}),
      };
      const saved = await perform(() => window.kaiDesktop.saveConversation(seeded).then(unwrap));
      if (!saved) return;
      side = saved;
      setConversations((current) => [saved, ...current]);
    }
    await runConversation(side, question, {
      ...(side.activeAgent ? { agent: side.activeAgent } : {}),
      ...(side.execution ? { execution: side.execution } : {}),
      ...(side.route ? { route: side.route } : {}),
      ...(side.autonomy ? { autonomy: side.autonomy } : {}),
    });
  }

  async function askLead(question: string, target: RoleTarget, openFileContext?: { path: string; content: string }, internal?: { automated: boolean; role: 'lead' | 'reviewer'; maxCostUsd: number }): Promise<ConversationRecord | undefined> {
    if (!bootstrap || !activeProject || !question.trim()) return;
    const builderRunActive = hasLocalBuilderRun({
      conversations,
      runningConversationIds,
      inventory: leadModelInventory,
      targetForConversation: (id) => {
        const conversation = conversations.find((item) => item.id === id);
        if (conversation?.guidedBuild?.builderTarget) return conversation.guidedBuild.builderTarget;
        const selected = composerSelections[id];
        if (selected) return selected.execution === 'api'
          ? { execution: 'api', api: { provider: bootstrap.settings.directApi.provider, credentialId: bootstrap.settings.directApi.credentialId, baseUrl: bootstrap.settings.directApi.baseUrl, model: selected.model } }
          : { execution: 'cli', agent: selected.agent, model: selected.model };
        return conversation?.execution === 'api'
          ? { execution: 'api', api: { provider: bootstrap.settings.directApi.provider, credentialId: bootstrap.settings.directApi.credentialId, baseUrl: bootstrap.settings.directApi.baseUrl, model: bootstrap.settings.directApi.model } }
          : conversation?.activeAgent ? { execution: 'cli', agent: conversation.activeAgent } : null;
      },
    });
    if (builderRunActive && !(await confirmDialog({
      title: 'The Builder is still running',
      detail: 'A local Builder is still running in a conversation. Asking another local model may slow it down. Send the message anyway?',
      confirmLabel: 'Ask the Lead',
    }))) return;

    let lead = leadConversation?.projectId === activeProject.id ? leadConversation : null;
    if (lead) {
      try {
        lead = unwrap(await window.kaiDesktop.getConversation(lead.id)) ?? lead;
        lead = await hydrateLeadConversation(lead, (id) => window.kaiDesktop.getConversation(id).then(unwrap));
        const fullLead = lead;
        setConversations((current) => current.map((item) => item.id === fullLead.id ? fullLead : item));
      } catch (caught) {
        setLeadErrors((current) => ({ ...current, [lead!.id]: messageOf(caught) }));
        return;
      }
    }
    if (!lead) {
      const fresh = await perform(() => window.kaiDesktop.createConversation(activeProject.id, '', { kind: 'lead', projectId: activeProject.id }).then(unwrap), 'Opening the Lead chat');
      if (!fresh) return;
      const saved = await perform(() => window.kaiDesktop.saveConversation({ ...fresh, title: 'Lead', origin: { kind: 'lead', projectId: activeProject.id } }).then(unwrap));
      if (!saved) return;
      lead = saved;
      setConversations((current) => [saved, ...current.filter((item) => item.id !== saved.id)]);
      selectLeadChat(saved.id);
    }
    const guided = activeConversation?.guidedBuild;
    const leadChatId = lead.id;
    if (!internal) setLeadErrors((current) => { const next = { ...current }; delete next[leadChatId]; return next; });
    const isStudioHandoff = leadStudioHandoffProjectId === activeProject.id;
    const includeProjectOrientation = isStudioHandoff || !lead.turns.length;
    const recoveryFlow = question.startsWith(LEAD_RECOVERY_PREFIX) || !internal && isLeadRecoveryRequest(question);
    const ideaFlow = !internal && !recoveryFlow && isLeadIdeaRequest(question);
    const pathsToRead = isLeadUiRequest(question) ? [...LEAD_SPEC_FILES, ...LEAD_DESIGN_FILES] : [...LEAD_SPEC_FILES];
    const [handoffReads, builderEvidence] = await Promise.all([
      Promise.allSettled(pathsToRead.map((path) => window.kaiDesktop.readProjectFile(activeProject.id, path).then(unwrap))),
      loadLeadBuilderEvidence(conversations, lead.id, activeProject.id, (id) => window.kaiDesktop.getConversation(id).then(unwrap)),
    ]);
    const readFiles = [...new Map(handoffReads.flatMap((result) => result.status === 'fulfilled' ? [[result.value.path.toLowerCase(), result.value] as const] : [])).values()];
    const hasStudioBoard = readFiles.some((file) => file.path === '.kai/spec/board.json');
    const specFiles = authoritativeLeadFiles(readFiles)
      .map(({ path, content }) => ({ path, content }));
    const codeFiles: Array<{ path: string; content: string }> = [];
    const codeSearchNotes: string[] = [];
    if (hasStudioBoard) codeSearchNotes.push('The Studio board is the authoritative plan. Any separate plan.md is omitted to avoid conflicting plans.');
    if (openFileContext && !ideaFlow) codeFiles.push({ path: openFileContext.path, content: openFileContext.content });
    if (ideaFlow) {
      const tree = await window.kaiDesktop.projectFileTree(activeProject.id).then(unwrap).catch(() => null);
      const scanned: Array<{ path: string; size: number; content: string }> = openFileContext
        ? [{ path: openFileContext.path, size: new TextEncoder().encode(openFileContext.content).length, content: openFileContext.content }]
        : [];
      if (tree) {
        const candidates = tree.files
          .filter(({ path }) => /\.(?:ts|tsx|js|jsx|py|go|rs|cs|java|rb|php|vue|svelte)$/i.test(path)
            && !/(?:node_modules|vendor|dist|build|\.git|\.next)\//i.test(path)
            && !/(?:^|\/)(?:\.env|.*secret.*|.*credential.*|package-lock|pnpm-lock|yarn\.lock)/i.test(path))
          .filter((file) => !openFileContext || file.path.toLowerCase() !== openFileContext.path.toLowerCase());
        const scanCandidates = leadIdeaScanCandidates(question, candidates);
        let remainingBytes = LEAD_IDEA_CODE_SCAN_MAX_BYTES;
        for (const file of scanCandidates) {
          if (file.size > remainingBytes) continue;
          remainingBytes -= file.size;
          const result = await window.kaiDesktop.readProjectFile(activeProject.id, file.path).then(unwrap).catch(() => null);
          if (result && new TextEncoder().encode(result.content).length <= file.size + 1024) scanned.push({ path: file.path, size: file.size, content: result.content });
        }
      }
      const relevant = rankRelevantLeadIdeaCode(question, scanned);
      relevant.forEach(({ path, content }) => codeFiles.push({ path, content }));
      if (!relevant.length) codeSearchNotes.push('No relevant code files were found for this idea after a bounded search of project file contents.');
    }
    if (ideaFlow) {
      const protectedPaths = ['.kai/spec/ideas.md', '.kai/spec/decisions.md', '.kai/spec/brief.md', hasStudioBoard ? '.kai/spec/board.json' : '.kai/spec/plan.md'];
      const snapshot: Record<string, { hash: string; content: string; eol: 'lf' | 'crlf'; bom: boolean } | null> = {};
      for (const path of protectedPaths) {
        const file = readFiles.find((item) => item.path === path);
        snapshot[path] = file ? { hash: file.hash, content: file.content, eol: file.eol, bom: file.bom } : null;
      }
      leadIdeaSnapshots.current.set(activeProject.id, snapshot);
      try { window.localStorage.setItem(`kai.lead.idea-snapshot.${activeProject.id}`, JSON.stringify(snapshot)); } catch { /* In-memory safety snapshot remains available for this session. */ }
    }
    const requestText = buildLeadRequestText({
      question,
      specFiles,
      openFiles: codeFiles,
      builderEvidence: builderEvidence.sections,
      contextNotes: [...builderEvidence.notes, ...codeSearchNotes, ...leadProgressContext(builderEvidence.records, lead.id)],
      includeProjectOrientation,
      style: 'senior-dev',
      detail: 'brief',
      questions: 'decisions',
      leadCoachPrompt: ideaFlow
        ? (message, style, detail, questions) => leadIdeaCoachPrompt({
          idea: message,
          planTitle: guided?.planTitle || (hasStudioBoard ? 'Studio board plan' : 'Project plan'),
          steps: guided?.steps ?? [],
          style,
          detail,
          questions,
        })
        : (message, style, detail, questions) => leadDevelopmentPrompt(message, style, detail, questions, internal ? 'read-only' : lead?.leadAccess ?? 'read-only') + leadHandoffInstructions(leadHandoffMode(lead)),
    });
    const contextualLead = { ...lead, leadReplyRole: { role: internal?.role ?? 'lead' as const, target }, ...(!lead.turns.length ? { title: leadChatTitle(question) } : {}), leadContext: { included: requestText.included, omitted: [...requestText.omitted, ...(hasStudioBoard && readFiles.some((file) => file.path === '.kai/spec/plan.md') ? ['.kai/spec/plan.md — Studio board is authoritative'] : [])], unavailable: pathsToRead.filter((_, index) => handoffReads[index]?.status === 'rejected'), suppliedAt: new Date().toISOString() } };
    try {
      lead = unwrap(await window.kaiDesktop.saveConversation(contextualLead));
      setConversations((current) => [lead!, ...current.filter((item) => item.id !== lead!.id)]);
    } catch (caught) { setLeadErrors((current) => ({ ...current, [lead!.id]: messageOf(caught) })); return; }
    if (isStudioHandoff) setLeadStudioHandoffProjectId(null);
    let result = await runConversation(lead, requestText.prompt, {
      agent: target.execution === 'cli' ? target.agent ?? selectedAgent : selectedAgent,
      execution: target.execution,
      route: 'direct',
      autonomy: 'plan',
      ...(target.execution === 'api' && target.api ? { apiConnection: target.api } : {}),
      ...(target.execution === 'api' ? target.api?.model ? { model: target.api.model } : {} : target.model ? { model: target.model } : {}),
      displayText: requestText.displayText,
      ...(internal ? { maxCostUsd: internal.maxCostUsd } : {}),
    });
    // Only this newly completed request can auto-dispatch; loading history never starts work.
    const last = result?.turns.at(-1);
    if (result && last?.role === 'assistant' && (internal || recoveryFlow)) {
      const generated = result.turns.find((turn, index) => index >= lead!.turns.length && turn.role === 'user');
      const latest = unwrap(await window.kaiDesktop.getConversation(result.id)) ?? result;
      const label = recoveryFlow ? 'Plan ways forward from the blocker' : question.startsWith('Builder result reviewed.') ? 'Prepare the next step from recorded evidence' : internal?.role === 'reviewer' ? 'Independent review of the Builder result' : 'Review the Builder result';
      const tagged = unwrap(await window.kaiDesktop.saveConversation({ ...(recoveryFlow ? markLeadRecoveryReply(latest) : latest),
        ...(generated && (internal || question.startsWith(LEAD_RECOVERY_PREFIX)) ? { leadGeneratedTurns: [...(latest.leadGeneratedTurns ?? []), { id: generated.id, label }] } : {}),
        ...(internal?.role === 'reviewer' ? { leadReviewTurnIds: [...(latest.leadReviewTurnIds ?? []), last.id] } : {}),
      }));
      setConversations((items) => [tagged, ...items.filter((item) => item.id !== tagged.id)]);
      result = tagged;
    }
    if (!internal && !ideaFlow && result && last?.role === 'assistant' && hasLeadEdit(last.text)) {
      try { result = await leadEdits.prepare(result, last.id); }
      catch (caught) { setLeadErrors((current) => ({ ...current, [lead!.id]: messageOf(caught) })); }
    }
    if (!internal?.automated && !recoveryFlow && result && last?.role === 'assistant' && !hasLeadEdit(last.text) && leadHandoffMode(lead) === 'auto' && runnableLeadTask(result, last.id)) {
      try { await leadHandoff.dispatch(last.id, true, lead.id); }
      catch (caught) { setLeadErrors((current) => ({ ...current, [lead!.id]: messageOf(caught) })); }
    }
    return result;
  }

  async function reviewLeadIdea(proposal: LeadIdeaProposal, choice: 'approve' | 'park'): Promise<void> {
    if (!activeProject) return;
    const projectId = activeProject.id;
    let snapshot = leadIdeaSnapshots.current.get(projectId);
    if (!snapshot) {
      try {
        const raw = window.localStorage.getItem(`kai.lead.idea-snapshot.${projectId}`);
        if (raw) snapshot = JSON.parse(raw) as typeof snapshot;
      } catch { /* The proposal cannot be safely written without its baseline. */ }
    }
    if (!snapshot) {
      setError('This proposal has no saved file snapshot. Ask the Lead to prepare it again before approving.');
      return;
    }
    const planSource = snapshot['.kai/spec/board.json'] ? 'studio-board' : 'plan-file';
    const changes = leadIdeaFileChanges(proposal, choice, planSource);
    const paths = [...new Set([...changes.map((change) => change.path), ...(planSource === 'studio-board' ? ['.kai/spec/board.json'] : [])])];
    const reads = await Promise.allSettled(paths.map((path) => window.kaiDesktop.readProjectFile(projectId, path).then(unwrap)));
    const current: Record<string, { hash: string; content: string; eol: 'lf' | 'crlf'; bom: boolean } | null> = {};
    paths.forEach((path, index) => {
      const result = reads[index];
      current[path] = result?.status === 'fulfilled'
        ? { hash: result.value.hash, content: result.value.content, eol: result.value.eol, bom: result.value.bom }
        : null;
    });
    const changed = paths.filter((path) => (snapshot![path]?.hash ?? null) !== (current[path]?.hash ?? null));
    if (changed.length) {
      const diff = changed.map((path) => `File: ${path}\n${lineContentDiff(snapshot![path]?.content ?? '', current[path]?.content ?? '')}`).join('\n\n');
      const confirmed = await confirmDialog({
        title: 'Project files changed since this proposal',
        detail: `Review these edits before continuing. KAI will append the proposal to the current files and will not replace their contents.\n\n${diff}\n\nContinue with the proposal against these updated files?`,
        confirmLabel: 'Review changes and continue',
      });
      if (!confirmed) return;
      snapshot = { ...snapshot, ...Object.fromEntries(changed.map((path) => [path, current[path]])) };
      leadIdeaSnapshots.current.set(projectId, snapshot);
      try { window.localStorage.setItem(`kai.lead.idea-snapshot.${projectId}`, JSON.stringify(snapshot)); } catch { /* Keep the refreshed baseline for this session. */ }
    }

    try {
      if (planSource === 'studio-board' && choice === 'approve') {
        const boardFile = current['.kai/spec/board.json'];
        if (!boardFile) throw new Error('The Studio board is no longer available. Reload it and review the proposal again.');
        const board = JSON.parse(boardFile.content) as { revision?: unknown };
        if (typeof board.revision !== 'number' || !Number.isInteger(board.revision)) throw new Error('The Studio board revision is invalid. No files were changed.');
        const timestamp = new Date().toISOString();
        const ids = proposal.steps.map(() => `lead_idea_${crypto.randomUUID()}`);
        const cards = proposal.steps.map((step, index) => boardCardSchema.parse({
          id: ids[index],
          title: step.title,
          kind: step.filesToEdit.some((path) => /\.(?:tsx|jsx|vue|svelte|css|scss)$/i.test(path)) ? 'component' : 'chore',
          story: step.instructions,
          acceptance: [...step.doneChecks, `Check command passes: ${step.checkCommand}`],
          prompt: `${step.instructions}\nFiles to edit: ${step.filesToEdit.join(', ')}${step.filesToRead.length ? `\nFiles to read: ${step.filesToRead.join(', ')}` : ''}\nCheck command: ${step.checkCommand}`,
          dependsOn: index > 0 ? [ids[index - 1]] : [],
          createdAt: timestamp,
          updatedAt: timestamp,
        }));
        await window.kaiDesktop.appendStudioBoardCards({ projectId, expectedRevision: board.revision, cards }).then(unwrap);
      }
      for (const change of changes) {
        if (change.path === '.kai/spec/board.json') continue;
        const file = current[change.path];
        const content = appendMarkdownEntry(file?.content ?? '', change.addition);
        await window.kaiDesktop.writeProjectFile({
          projectId,
          path: change.path,
          content,
          expectedHash: file?.hash ?? null,
          eol: file?.eol ?? 'lf',
          bom: file?.bom ?? false,
        }).then(unwrap);
      }
      if (choice === 'approve' && activeConversation?.projectId === projectId && activeConversation.guidedBuild) {
        const previous = activeConversation.guidedBuild;
        const merged = mergePlanProgress(leadProposalGuidedSteps(proposal), previous.steps);
        await saveConversationRecord({ ...activeConversation, guidedBuild: { ...previous, planTitle: proposal.planTitle, steps: merged.steps, currentStep: merged.currentStep } });
      }
      leadIdeaSnapshots.current.delete(projectId);
      try { window.localStorage.removeItem(`kai.lead.idea-snapshot.${projectId}`); } catch { /* Session memory already cleared. */ }
      setAgentNotice(choice === 'park' ? 'Idea saved to .kai/spec/ideas.md.' : 'Approved idea saved; the plan is updated.');
    } catch (caught) {
      const leadId = conversations.find((item) => item.origin?.kind === 'lead' && item.origin.projectId === projectId)?.id;
      const message = messageOf(caught);
      if (leadId) setLeadErrors((existing) => ({ ...existing, [leadId]: message }));
      else setError(message);
    }
  }

  async function importBrain(): Promise<void> {
    const result = await perform(
      () => window.kaiDesktop.importBrain().then(unwrap),
      'Importing C1 brain data',
    );
    if (!result) return;
    setAgentNotice(`Imported ${result.imported} brain files; skipped ${result.skipped} existing files.`);
    const [services, logs] = await Promise.all([
      window.kaiDesktop.serviceStatus().then(unwrap),
      window.kaiDesktop.recentLogs(50).then(unwrap),
    ]);
    setBootstrap((current) => current ? { ...current, services } : current);
    setLogs(logs);
  }

  function setTheme(theme: ThemeMode): void {
    if (!bootstrap) return;
    const previous = bootstrap.settings.theme;
    if (theme === previous) return;
    setBootstrap((current) => current ? { ...current, settings: { ...current.settings, theme } } : current);
    void window.kaiDesktop
      .updateSettings({ theme })
      .then(unwrap)
      .then((settings) => setBootstrap((current) => current ? { ...current, settings } : current))
      .catch((caught) => {
        setBootstrap((current) => current ? { ...current, settings: { ...current.settings, theme: previous } } : current);
        setError(messageOf(caught));
      });
  }

  async function refreshDirectApiStatus(): Promise<void> {
    try {
      setDirectApiCapability(await window.kaiDesktop.directApiCapability().then(unwrap));
    } catch {
      // The next explicit refresh will surface an error if the main process is unavailable.
    }
  }

  async function controlService(
    kind: 'cognitive1' | 'universalProxy',
    action: 'start' | 'stop' | 'restart',
  ): Promise<void> {
    const request =
      action === 'start'
        ? window.kaiDesktop.startService(kind)
        : action === 'stop'
          ? window.kaiDesktop.stopService(kind)
          : window.kaiDesktop.restartService(kind);
    const services = await perform(
      () => request.then(unwrap),
      `${action === 'start' ? 'Starting' : action === 'stop' ? 'Stopping' : 'Restarting'} service`,
    );
    if (services) setBootstrap((current) => (current ? { ...current, services } : current));
  }

  async function copyServiceToken(kind: 'cognitive1' | 'universalProxy'): Promise<void> {
    await perform(() => window.kaiDesktop.copyServiceToken(kind).then(unwrap), 'Copying access token');
  }

  async function rotateServiceToken(kind: 'cognitive1' | 'universalProxy'): Promise<void> {
    const services = await perform(
      () => window.kaiDesktop.rotateServiceToken(kind).then(unwrap),
      'Rotating access token',
    );
    if (services) setBootstrap((current) => (current ? { ...current, services } : current));
  }

  async function saveCredential(id: string, value: string): Promise<boolean> {
    const status = await perform(() => window.kaiDesktop.setCredential(id, value).then(unwrap), 'Saving credential');
    if (status) {
      setCredentials(status);
      await refreshDirectApiStatus();
      return true;
    }
    return false;
  }

  async function pauseConversation(): Promise<void> {
    if (!activeConversationId || !canPauseRun(controlStateFor(activeConversationId))) return;
    // Both levels, the same treatment Stop already gives: Auto's own loop, or it would go on starting turns while the
    // one in flight sits paused. A call with nothing to do refuses without an error, so neither has to know which
    // kind of run this is.
    await window.kaiDesktop.pauseAuto({ conversationId: activeConversationId }).catch(() => undefined);
    // What the runtime answered, not what was hoped for: a run with no process to hold yet cannot be suspended, and
    // an API run only pauses between provider rounds. Claiming "paused" regardless is how the button came to promise
    // something the app did not do.
    const paused = await window.kaiDesktop.pauseAgent(activeConversationId).then(unwrap).catch(() => false);
    if (!paused) {
      setAgentNotice('This run cannot be paused from here — use Stop to end it.');
      return;
    }
    setPausedConversationIds((current) => current.includes(activeConversationId) ? current : [...current, activeConversationId]);
    setAgentNotice('The run is paused. It will continue from the same point.');
  }

  async function resumeConversation(): Promise<void> {
    // Resume is drawn for a run Auto parked as well as one the person paused, and a parked run has no turn in flight.
    if (!activeConversationId || !canResumeRun(controlStateFor(activeConversationId))) return;
    // Auto sessions keep the agent they started with. Resuming after changing the composer selection would otherwise
    // silently send the next turn back to the old CLI (and make a Claude limit look like a Codex failure). Require a
    // fresh turn for an intentional agent handoff instead.
    if (activeConversation?.activeAgent && activeConversation.activeAgent !== selectedAgent) {
      const previous = agentCapabilities.find((agent) => agent.id === activeConversation.activeAgent)?.displayName ?? activeConversation.activeAgent;
      const next = agentCapabilities.find((agent) => agent.id === selectedAgent)?.displayName ?? selectedAgent;
      setAgentNotice(`This Auto session belongs to ${previous}. Stop it, then send a new message to continue with ${next}.`);
      return;
    }
    await window.kaiDesktop.resumeAuto({ conversationId: activeConversationId }).catch(() => undefined);
    await window.kaiDesktop.resumeAgent(activeConversationId).catch(() => undefined);
    setPausedConversationIds((current) => current.filter((id) => id !== activeConversationId));
    setAutoWaitingConversationIds((current) => current.filter((id) => id !== activeConversationId));
    setAgentNotice(null);
  }

  async function clearCredential(id: string): Promise<boolean> {
    const status = await perform(() => window.kaiDesktop.clearCredential(id).then(unwrap), 'Removing credential');
    if (status) {
      setCredentials(status);
      await refreshDirectApiStatus();
      return true;
    }
    return false;
  }

  function beginResize(kind: 'sidebar' | 'context' | 'preview', event: ReactPointerEvent<HTMLDivElement>): void {
    const width = kind === 'sidebar' ? sidebarWidth : kind === 'context' ? contextWidth : previewWidth;
    resizeOrigin.current = { kind, x: event.clientX, width };
    event.currentTarget.setPointerCapture(event.pointerId);
    setResizing(kind);
  }

  function continueResize(event: ReactPointerEvent<HTMLDivElement>): void {
    const origin = resizeOrigin.current;
    if (!origin) return;
    const delta = event.clientX - origin.x;
    if (origin.kind === 'sidebar') setSidebarWidth(clamp(origin.width + delta, 190, 480));
    else if (origin.kind === 'context') setContextWidth(clamp(origin.width - delta, 300, 760));
    else setPreviewWidth(clamp(origin.width - delta, 340, 760));
  }

  function endResize(event: ReactPointerEvent<HTMLDivElement>): void {
    resizeOrigin.current = null;
    setResizing(null);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }

  function resizePaneWithKeyboard(kind: 'sidebar' | 'context' | 'preview', event: ReactKeyboardEvent<HTMLDivElement>): void {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const step = event.shiftKey ? 32 : 12;
    const current = kind === 'sidebar' ? sidebarWidth : kind === 'context' ? contextWidth : previewWidth;
    const minimum = kind === 'sidebar' ? 190 : kind === 'context' ? 300 : 340;
    const maximum = kind === 'sidebar' ? 480 : kind === 'context' ? 760 : 760;
    let next = current;
    if (event.key === 'Home') next = minimum;
    else if (event.key === 'End') next = maximum;
    else if (kind === 'sidebar') next += event.key === 'ArrowRight' ? step : -step;
    else next += event.key === 'ArrowLeft' ? step : -step;
    if (kind === 'sidebar') setSidebarWidth(clamp(next, minimum, maximum));
    else if (kind === 'context') setContextWidth(clamp(next, minimum, maximum));
    else setPreviewWidth(clamp(next, minimum, maximum));
  }

  function requestPreviewChange(prompt: string, image?: { name: string; dataUrl: string }): void {
    commandNonce.current += 1;
    setWorkspaceCommand({ kind: 'preview-change', nonce: commandNonce.current, prompt, ...(image ? { previewImage: image } : {}) });
    setView('workspace');
  }

  function renderCurrentView(): ReactNode {
    if (!bootstrap) return null;
    switch (view) {
      case 'projects':
        return (
          <ProjectsView
            projects={bootstrap.projects}
            activeProjectId={bootstrap.activeProjectId}
            onChoose={() => void chooseProject()}
            onOpen={(id, destination) => void openProject(id, destination)}
            onOpenInNewWindow={(id) => void openProjectInNewWindow(id)}
            onOpenConversation={(id) => void openConversation(id)}
            onOpenStudio={(id) => void openProjectInStudio(id)}
            onOpenCrew={(id) => void openProjectInCrew(id)}
            onOpenWorkflows={(id) => void openProjectInWorkflows(id)}
            onRemove={(id) => void removeProject(id)}
          />
        );
      case 'brain':
        return (
          <ServiceView
            service={serviceFor(bootstrap, 'cognitive1')}
            kind="brain"
            busy={Boolean(busy) && !activeRunning}
            onConfigure={() => setView('settings')}
            onStart={() => void controlService('cognitive1', 'start')}
            onStop={() => void controlService('cognitive1', 'stop')}
            onRestart={() => void controlService('cognitive1', 'restart')}
            onCopyToken={() => void copyServiceToken('cognitive1')}
            onRotateToken={() => void rotateServiceToken('cognitive1')}
          >
            <Cognitive1Panel service={serviceFor(bootstrap, 'cognitive1')} projects={bootstrap.projects} settings={bootstrap.settings} onSaveSettings={saveSettings} />
          </ServiceView>
        );
      case 'rules':
        return <RulesView />;
      case 'proxy':
        return (
          <div className="page-view">
            <ProxyPanel
              service={serviceFor(bootstrap, 'universalProxy')}
              settings={bootstrap.settings}
              busy={Boolean(busy)}
              logs={logs}
              credentialStatus={credentials}
              onSave={(update) => saveSettings(update)}
              onSaveCredential={(id, value) => saveCredential(id, value)}
              onClearCredential={(id) => clearCredential(id)}
              onReload={loadApplication}
              onStart={() => void controlService('universalProxy', 'start')}
              onStop={() => void controlService('universalProxy', 'stop')}
              onRestart={() => void controlService('universalProxy', 'restart')}
              onCopyToken={() => void copyServiceToken('universalProxy')}
              onRotateToken={() => void rotateServiceToken('universalProxy')}
            />
          </div>
        );
      case 'workflows':
        return (
          <WorkflowsView
            activeProject={activeProject}
            agentCapabilities={agentCapabilities}
            settings={bootstrap.settings}
            busy={Boolean(busy)}
            incomingPlan={incomingTeamPlan}
            onIncomingPlanUsed={() => setIncomingTeamPlan(null)}
          />
        );
      case 'build':
        return <BuildWithMeView project={activeProject ?? null} settings={bootstrap.settings} agentCapabilities={agentCapabilities}
          approvals={pendingApprovals} onRespond={(requestId, approved, answer) => { void respondToApproval(approved, false, answer, requestId); }} onTaskConversations={setBuildConversationIds} streams={{ text: streamingTextByConversation, thinking: thinkingByConversation }}
          onOpenConversation={(id) => void openConversation(id)} onReviewChanges={() => setView('git')} />;
      case 'crew':
        return <CrewView onBuildProject={(id) => void openProjectInBuild(id)} goalRequest={crewGoalRequest} focusConversation={crewConversationFocus} activeProject={activeProject} agentCapabilities={agentCapabilities} settings={bootstrap.settings} onOpenGit={() => setView('git')} onOpenPreview={() => setPreviewOpen(true)} onOpenConversation={(id) => void openConversation(id)} onRunCommand={(command) => { setTerminalCommand({ command, nonce: Date.now() }); setTerminalOpen(true); }} />;
      case 'history':
        return (
          <HistoryView
            conversations={visibleConversations}
            activeId={activeConversationId}
            projects={bootstrap.projects}
            onOpen={(id) => void openConversation(id)}
            onRename={(id, title) => void renameConversation(id, title)}
            onArchive={(id, archived) => void archiveConversation(id, archived)}
            onFork={(id) => void forkConversation(id)}
            onDelete={(id) => void deleteConversation(id)}
            runningIds={runningConversationIds}
            needsYouIds={[...new Set([...pendingApprovals.map((item) => item.conversationId).filter((id): id is string => Boolean(id)), ...failedConversationIds])]}
          />
        );
      case 'usage':
        return <UsageView settings={bootstrap.settings} activeConversationId={activeConversationId} busy={Boolean(busy)} onSave={(update) => saveSettings(update)} />;
      case 'commands':
        return <CommandsView onOpenTerminal={() => setTerminalOpen(true)} />;
      case 'import':
        return <ImportView activeProject={activeProject} onOpenStudio={() => setView('studio')} />;
      case 'review':
        return <ReviewView activeProject={activeProject} conversation={activeConversation} reviewMode={experienceProfile(bootstrap.settings.experienceLevel).reviewMode} onReviewCheckpoint={reviewConversationCheckpoint} onRejectCheckpointFile={rejectConversationFile} onRestoreCheckpoint={restoreConversationCheckpoint} />;
      case 'git':
        return <GitView activeProject={activeProject} onOpenTerminal={() => setTerminalOpen(true)} onSignInGitHub={() => { setTerminalCommand({ command: 'gh auth login', nonce: Date.now() }); setTerminalOpen(true); }} />;
      case 'tasks':
        return <TasksView activeProject={activeProject} cognitive1Ready={serviceFor(bootstrap, 'cognitive1').status === 'ready'} onStartTask={async (prompt) => { setView('workspace'); await createConversation(prompt); }} />;
      case 'graph':
        return <GraphView />;
      case 'studio':
        // Rendered by the persistent container beside the Code view, so it survives leaving it.
        return null;
      case 'code':
        return null;
      case 'operations':
        return <OperationsView initialTab={operationsTab} activeProject={activeProject} onResume={resumeInterruptedRun} onRecoveryChanged={() => void refreshInterrupted()} onStopEverything={() => void stopEverything()} />;
      case 'settings':
        return (
          <SettingsView
            activeProject={activeProject ? { id: activeProject.id, name: activeProject.name, path: activeProject.path } : null}
            projectTeam={projectPreferences?.agentTeam ?? null}
            onSaveProjectTeam={(team) => saveProjectTeam(team)}
            projectAutomation={projectPreferences?.automation ?? null}
            onSaveProjectAutomation={(automation) => saveProjectAutomation(automation)}
            settings={bootstrap.settings}
            credentialStatus={credentials}
            dataLocations={bootstrap.dataLocations}
            logs={logs}
            busy={Boolean(busy)}
            services={bootstrap.services}
            onSave={(update) => saveSettings(update)}
            onControlService={(kind, action) => void controlService(kind, action)}
            onImportBrain={() => void importBrain()}
            onSaveCredential={(id, value) => saveCredential(id, value)}
            onClearCredential={(id) => clearCredential(id)}
            onListProviderModels={(request) => window.kaiDesktop.listProviderModels(request).then(unwrap)}
            onProbeModel={(request) => window.kaiDesktop.probeModel(request).then(unwrap)}
            onListBackups={listConfigBackups}
            onCreateBackup={createConfigBackup}
            onRestoreBackup={restoreConfigBackup}
            onDeleteBackup={deleteConfigBackup}
            destination={settingsDestination}
          />
        );
      case 'workspace':
      default: {
        const sideConversation = activeConversationId ? conversations.find((item) => item.sideOf === activeConversationId) ?? null : null;
        return (
          <MarkdownProjectContext.Provider value={markdownProject}>
            <WorkspaceView
              surface={workspaceSurface}
              onSurfaceChange={(surface) => { setWorkspaceSurface(surface); try { localStorage.setItem('kai.workspace.surface', surface); } catch { /* Keep the view in memory. */ } }}
              codeContent={<WorkspaceCodePanel project={activeProject} conversation={activeConversation} path={workspaceFilePath} line={workspaceFileLine} visible={workspaceSurface === 'code'} dirty={workspaceFileDirty} follow={workspaceFollow} onFollow={setWorkspaceFollow} onSelect={(path) => { void openWorkspaceFile(path, undefined, true); }} onDirty={setWorkspaceFileDirty} onClose={() => { void closeWorkspaceFile().then((closed) => { if (closed) setWorkspaceSurface('conversation'); }); }} formatOnSave={bootstrap.settings.editor.formatOnSave} editorView={bootstrap.settings.editor} />}
              activeProject={activeProject}
              leadBuilderEnabled={leadBuilderEnabled}
              onLeadBuilderEnabledChange={setLeadBuilderEnabled}
              onOpenResultLead={(id) => { selectLeadChat(id); setSelectLeadNonce(Date.now()); }}
              activeConversation={activeConversation}
              settings={bootstrap.settings}
              projectPreferences={projectPreferences}
              busy={Boolean(busy)}
              composerDraft={composerDrafts[activeDraftKey] ?? ''}
              onComposerDraftChange={updateComposerDraft}
              selectedFiles={activeComposerContext.selectedFiles}
              setSelectedFiles={(update) => setComposerContextField('selectedFiles', update)}
              contextChips={activeComposerContext.contextChips}
              setContextChips={(update) => setComposerContextField('contextChips', update)}
              selectedSkills={activeComposerContext.selectedSkills}
              setSelectedSkills={(update) => setComposerContextField('selectedSkills', update)}
              onInterjectionDelivered={(conversationId, text) => setComposerDrafts((current) => current[conversationId]?.trim() === text
                ? { ...current, [conversationId]: '' } : current)}
              commandRequest={workspaceCommand}
              onCommandHandled={() => setWorkspaceCommand(null)}
              agentCapabilities={agentCapabilities}
              directApiCapability={directApiCapability}
              selectedAgent={selectedAgent}
              executionMode={executionMode}
              selectedRoute={selectedRoute}
              selectedAutonomy={selectedAutonomy}
              taskIntent={activeTaskIntent}
              windowId={windowId}
              taskRecipes={activeTaskRecipes}
              onSelectTaskIntent={(intent) => {
                updateComposerSelection({ intent });
                rememberTaskChoice(intent, activeTaskRecipes);
              }}
              onSelectTaskRecipe={(intent, recipeId) => {
                const recipes = { ...activeTaskRecipes, [intent]: recipeId };
                updateComposerSelection({ intent, recipes });
                rememberTaskChoice(intent, recipes);
              }}
              proxyReady={serviceFor(bootstrap, 'universalProxy').status === 'ready'}
              proxyContinuationAgent={proxyContinuationAgent}
              streamingText={streamingText}
              thinkingText={activeConversationId ? thinkingByConversation[activeConversationId] ?? '' : ''}
              running={activeRunning}
              paused={activePaused}
              autoWaiting={Boolean(activeConversationId && autoWaitingConversationIds.includes(activeConversationId))}
              awaitingApproval={Boolean(activeQuestion) || isApprovalForConversation(pendingApproval?.conversationId, activeConversation?.id)}
              pendingQuestion={activeQuestion?.options ? { ...activeQuestion, options: activeQuestion.options } : null}
              onAnswerQuestion={(requestId, answer) => void respondToApproval(Boolean(answer), false, answer ?? undefined, requestId)}
              notice={agentNotice}
              onSelectExecution={(mode) => {
                setExecutionMode(mode);
                updateComposerSelection({ execution: mode, model: modelFor(selectedAgent, mode, modelChoices[`${mode}:${selectedAgent}`]), reasoning: '' });
                rememberAgentChoice({ agent: selectedAgent, route: selectedRoute, execution: mode }, window.localStorage, windowId);
                setAgentNotice(null);
              }}
              onSelectAgent={(agent) => {
                setSelectedAgent(agent);
                const capability = agentCapabilities.find((item) => item.id === agent);
                const route = capability?.supportsRoutes.includes('proxy') ? selectedRoute : 'direct';
                if (route !== selectedRoute) setSelectedRoute(route);
                // The model and effort belong to the agent that was chosen with them; the new agent starts from its own.
                updateComposerSelection({ agent, route, model: modelFor(agent, executionMode, modelChoices[`${executionMode}:${agent}`]), reasoning: '' });
                rememberAgentChoice({ agent, route, execution: executionMode }, window.localStorage, windowId);
                setAgentNotice(null);
              }}
              onSelectRoute={(route) => {
                setSelectedRoute(route);
                updateComposerSelection({ route });
                rememberAgentChoice({ agent: selectedAgent, route, execution: executionMode }, window.localStorage, windowId);
                if (route === 'proxy') setProxyContinuationAgent(null);
                setAgentNotice(null);
              }}
              onContinueViaProxy={(agent) => {
                if (serviceFor(bootstrap, 'universalProxy').status !== 'ready') {
                  setError('Start Universal Proxy before continuing this agent through its proxy route.');
                  return;
                }
                setExecutionMode('cli');
                setSelectedAgent(agent);
                setSelectedRoute('proxy');
                updateComposerSelection({ execution: 'cli', agent, route: 'proxy' });
                rememberAgentChoice({ agent, route: 'proxy', execution: 'cli' }, window.localStorage, windowId);
                setProxyContinuationAgent(null);
                setAgentNotice(`${agentCapabilities.find((item) => item.id === agent)?.displayName ?? agent} now uses the proxy for the next message in this conversation.`);
              }}
              onSelectAutonomy={(autonomy) => {
                setSelectedAutonomy(autonomy);
                updateComposerSelection({ autonomy });
                setAgentNotice(null);
              }}
              onUpdatePreferences={saveProjectPreferences}
              onUpdateConversation={saveConversationRecord}
              onChooseProject={() => void chooseProject()}
              onPlanInStudio={planInStudio}
              onOpenBuild={() => setView('build')}
              onOpenCommit={() => setView('git')}
              onCreateConversation={(prompt, options) => void createConversation(prompt, options)}
              onBranchTurn={(turnId) => { if (activeConversation) void forkConversation(activeConversation.id, turnId); }}
              onBranchQueued={(id, text) => void branchWithQueued(id, text)}
              onNewTabQueued={(id, text) => void continueQueuedInNewTab(id, text)}
              onRewindTurn={(turnId) => { if (activeConversation) void rewindConversation(activeConversation.id, turnId); }}
              onSend={(prompt, options) => void sendPrompt(prompt, options)}
              queuedPrompts={activeConversationId ? queuedPromptsByConversation[activeConversationId] ?? [] : []}
              onQueuePrompt={queuePrompt}
              projectBusy={Boolean(activeProject && otherRunInProject(activeProject.id, activeConversationId))}
              onFollowUpInNewTab={(prompt) => void followUpInNewTab(prompt)}
              onUpdateQueuedPrompt={(id, update) => { if (activeConversationId) updateQueuedPrompt(activeConversationId, id, update); }}
              onHandoff={(agent, prompt) => void handoffConversation(agent, prompt)}
              onCompare={compareConversation}
              onPickCompare={pickCompareWinner}
              onDiscardCompare={discardCompare}
              onOpenCompareWorktree={openCompareWorktree}
              onReviewCheckpoint={reviewConversationCheckpoint}
              onRejectCheckpointFile={rejectConversationFile}
              onRestoreCheckpoint={restoreConversationCheckpoint}
              onCancel={() => void cancelConversation()}
              onPause={() => void pauseConversation()}
              onResume={() => void resumeConversation()}
              onStopEverything={() => void stopEverything()}
              onSignIn={(agent) => void signInAgent(agent)}
              onInstall={(agent) => void installAgent(agent)}
              onRefreshAgents={() => void refreshAgentCapabilities()}
              onOpenSettings={() => setView('settings')}
              onOpenUsage={() => setView('usage')}
              selectedModel={selectedWorkspaceModel}
              apiProviders={composerProviders}
              selectedApiProviderKey={selectedApiProviderKey}
              onSelectApiProvider={(key) => {
                // The model goes back to Default: one chosen for the last provider means nothing to this one.
                updateComposerSelection({ apiProvider: key, model: '' });
              }}
              selectedApiConnection={selectedApiConnection}
              onSelectModel={(model) => {
                if (executionMode === 'cli' && modelBelongsToOtherAgent(selectedAgent, model)) {
                  setError(`That model belongs to a different agent. Pick one of ${agentCapabilities.find((item) => item.id === selectedAgent)?.displayName ?? selectedAgent}'s models, or Default.`);
                  return;
                }
                setModelChoices((current) => ({ ...current, [`${executionMode}:${selectedAgent}`]: model }));
                updateComposerSelection({ model });
              }}
              selectedCodeWriter={selectedCodeWriter}
              writerAgents={leadModelInventory.cliAgents}
              onSelectCodeWriter={(codeWriter) => {
                try { window.localStorage.setItem(CODE_WRITER_KEY, codeWriter); } catch { /* the choice still applies to this conversation */ }
                updateComposerSelection({ codeWriter });
              }}
              selectedHelpers={selectedWorkspaceHelpers}
              onSelectHelpers={(helpers) => {
                try { window.localStorage.setItem(HELPERS_KEY, helpers); } catch { /* the choice still applies to this conversation */ }
                updateComposerSelection({ helpers });
              }}
              selectedStyle={selectedWorkspaceStyle}
              onSelectStyle={(style) => {
                try { window.localStorage.setItem(RESPONSE_STYLE_KEY, style); } catch { /* the choice still applies to this conversation */ }
                updateComposerSelection({ style });
              }}
              selectedReasoning={selectedWorkspaceReasoning}
              reasoningLevels={executionMode === 'api' ? ['none', 'low'] : CLI_EFFORT_LEVELS[selectedAgent]}
              onSelectReasoning={(reasoning) => updateComposerSelection({ reasoning })}
              interruptedRuns={interruptedRuns}
              onOpenRecovery={() => openOperations('recovery')}
              onOpenVerification={() => openOperations('verification')}
              onOpenRules={() => setView('rules')}
              onOpenWorkflows={() => setView('workflows')}
              onOpenStudioCard={(projectId, cardId) => {
                setStudioCardRequest({ projectId, cardId, nonce: Date.now() });
                setView('studio');
              }}
              onOpenCrew={() => { if (activeProject) void openProjectInCrew(activeProject.id); }}
              onCompactConversation={() => void compactActiveConversation()}
              onContinueInNewTab={() => void continueInNewTab()}
              sideConversation={sideConversation}
              sideConversationRunning={Boolean(sideConversation && runningConversationIds.includes(sideConversation.id))}
              onAskSideQuestion={(question) => void askSideQuestion(question)}
              onOpenFile={(href, line) => { if (activeProject) void openWorkspaceFile(projectFileLinkPath(href, activeProject.path), line); }}
            />
          </MarkdownProjectContext.Provider>
        );
      }
    }
  }

  if (!bootstrap) {
    return (
      <div className="boot-screen">
        <div className="boot-mark">K</div>
        <h1>KAI</h1>
        <p>{error ?? busy?.message ?? 'Preparing workspace'}</p>
        {error && (
          <UiButton type="button" className="primary-button" onClick={() => void loadApplication()}>
            <RefreshCw size={15} />
            <span>Retry</span>
          </UiButton>
        )}
      </div>
    );
  }

  const showThreads = view === 'workspace' && threadsOpen;
  const showContext = view === 'workspace' && contextOpen;

  return (
    <div className={`app-shell ${resizing ? 'is-resizing' : ''}`}>
      <TitleBar
        projects={bootstrap.projects}
        activeProject={activeProject}
        theme={bootstrap.settings.theme}
        leftOpen={threadsOpen}
        rightOpen={contextOpen}
        previewOpen={previewOpen}
        terminalOpen={terminalOpen}
        shortcuts={shortcuts}
        onChoose={() => void chooseProject()}
        onOpenProject={(id) => void openProject(id)}
        onRemoveProject={(id) => void removeProject(id)}
        onClearProjects={() => void clearProjects()}
        onNewWindow={() => void openNewWindow()}
        onSetTheme={setTheme}
        onOpenSearch={() => setCommandPaletteOpen(true)}
        onOpenShortcuts={() => setShortcutSheetOpen(true)}
        onToggleThreads={() => setThreadsOpen((open) => !open)}
        onToggleContext={() => setContextOpen((open) => !open)}
        onTogglePreview={() => setPreviewOpen((open) => !open)}
        onToggleTerminal={() => setTerminalOpen((open) => !open)}
        onOpenTour={() => setTourListOpen((open) => !open)}
        tourListOpen={tourListOpen}
      />
      {view === 'workspace' && (openConversations.length > 0 || activeProject) && (
        <nav className="conversation-tab-strip" aria-label="Open conversations">
          {/* The tabs sit in their own list: the New button beside them is not a tab, and an empty list has none. */}
          <div className="contents" {...(openConversations.length > 0 ? { role: 'tablist', 'aria-label': 'Open conversations' } : {})}>
          {openConversations.map((conversation) => {
            const running = runningConversationIds.includes(conversation.id);
            const approval = pendingApprovals.some((item) => item.conversationId === conversation.id);
            const failed = failedConversationIds.includes(conversation.id);
            const active = conversation.id === activeConversationId;
            const dot = approval ? 'bg-[var(--waiting)]' : failed ? 'bg-[var(--failed)]' : running ? 'animate-pulse bg-[var(--running)]' : 'bg-[var(--text-dim)]';
            return (
              <button
                key={conversation.id}
                type="button"
                role="tab"
                aria-selected={active}
                title={conversation.title}
                onClick={() => void openConversation(conversation.id)}
                className={`flex h-7 min-w-[8rem] max-w-[14rem] shrink-0 cursor-pointer items-center gap-2 whitespace-nowrap rounded-t-lg border border-b-0 px-2.5 text-[11px] focus:outline-none focus-visible:bg-[var(--bg-hover)] ${active ? 'border-[color:var(--border)] bg-[var(--bg-deep)] text-[var(--text)]' : 'border-transparent bg-transparent text-[var(--text-dim)] hover:text-[var(--text)]'}`}
              >
                <span className={`h-[7px] w-[7px] shrink-0 rounded-full ${dot}`} />
                <span className="min-w-0 flex-1 truncate text-left">{conversation.title}</span>
                <span className="ml-auto rounded px-1 text-sm leading-none text-[var(--text-dim)] hover:bg-[var(--bg-hover)] hover:text-[var(--text)]" aria-label={`Close ${conversation.title}`} onClick={(event) => { event.stopPropagation(); closeConversationTab(conversation.id, conversation.title); }}>×</span>
              </button>
            );
          })}
          </div>
          <UiButton type="button" className="conversation-tab-new" title="New conversation" aria-label="New conversation" onClick={() => void createEmptyConversation()}>+</UiButton>
        </nav>
      )}
      {closedTabNotice && (
        <div className="closed-tab-notice" role="status">
          <span>Closed “{closedTabNotice.title}”.</span>
          <UiButton type="button" className="secondary-button compact" onClick={() => void reopenClosedTab(closedTabNotice.id)}>Reopen</UiButton>
          <small>Ctrl+Shift+T</small>
        </div>
      )}
      <UrgentBanner />
      <UpdateBanner onOpen={() => setView('settings')} />
      {playwrightViewport?.status === 'needs-reset' && (
        <div className="playwright-viewport-warning" role="status">
          <AlertTriangle size={15} />
          <span>{playwrightViewport.message ?? 'The Playwright page is narrower than its browser window, which can leave blank space to the right.'}</span>
          <UiButton type="button" className="secondary-button compact" disabled={repairingPlaywrightViewport || runningConversationIds.length > 0} title={runningConversationIds.length > 0 ? 'Wait for active agent runs to finish before resetting the shared browser' : 'Restart the shared browser with a responsive desktop viewport'} onClick={() => void repairPlaywrightBrowser()}>
            {repairingPlaywrightViewport ? 'Resetting…' : 'Reset Playwright browser'}
          </UiButton>
        </div>
      )}
      {setupStatus && !setupStatus.complete && !setupOpen && (
        <UiButton type="button" className="setup-reminder" onClick={() => setSetupOpen(true)}>
          <ShieldCheck size={15} />
          <span>Finish KAI setup</span>
          <span className="setup-reminder-progress">
            {setupStatus.checks.filter((check) => check.status === 'ready').length}/{setupStatus.checks.length} ready
          </span>
        </UiButton>
      )}
      {commandPaletteOpen && <CommandPalette items={commandItems} onClose={() => setCommandPaletteOpen(false)} onSearch={searchEverything} />}
      {error && (
        <div className="error-banner" role="alert">
          <AlertTriangle size={16} />
          <span>{error}</span>
          <UiButton
            type="button"
            className="icon-button compact"
            onClick={() => setError(null)}
            aria-label="Dismiss error"
          >
            <X size={14} />
          </UiButton>
        </div>
      )}
      <div className="app-body">
        <NavigationRail
          view={view}
          version={`v${bootstrap.version}`}
          versionTitle={`KAI ${bootstrap.version} · build ${bootstrap.buildIdentifier.split('+').at(-1) ?? 'dev'}`}
          serviceStatus={serviceFor(bootstrap, 'universalProxy').status}
          shortcuts={shortcuts}
          onChange={setView}
        />
        {showThreads && (
          <>
            <div className="conversation-column" style={{ width: sidebarWidth }}>
              <ConversationSidebar
                conversations={visibleConversations}
                activeId={activeConversationId}
                projectId={activeProject?.id ?? null}
                filesRefreshKey={`${activeConversation?.id ?? ''}:${activeConversation?.updatedAt ?? ''}`}
                onOpenFile={(path) => {
                  void openWorkspaceFile(path);
                }}
                onOpen={(id) => void openConversation(id)}
                onDelete={(id) => void deleteConversation(id)}
                onCollapse={() => setThreadsOpen(false)}
                onNew={() => void createEmptyConversation()}
              />
            </div>
            <div
              className="resize-handle"
              role="separator"
              aria-label="Resize conversations"
              aria-orientation="vertical"
              aria-valuemin={190}
              aria-valuemax={480}
              aria-valuenow={Math.round(sidebarWidth)}
              tabIndex={0}
              onPointerDown={(event) => beginResize('sidebar', event)}
              onPointerMove={continueResize}
              onPointerUp={endResize}
              onPointerCancel={endResize}
              onDoubleClick={() => setSidebarWidth(248)}
              onKeyDown={(event) => resizePaneWithKeyboard('sidebar', event)}
            />
          </>
        )}
        <div className="main-column">
          <main className={`app-main view-${view}`}>
            {view !== 'code' && renderCurrentView()}
            {(studioKept || view === 'studio') && (
              <div className={`persistent-studio-view ${view === 'studio' ? 'active' : ''}`} aria-hidden={view !== 'studio'}>
                <StudioView
                  activeProject={activeProject}
                  projects={bootstrap.projects}
                  planRequest={studioPlanRequest}
                  firstRunRequest={studioFirstRunRequest}
                  cardRequest={studioCardRequest}
                  windowId={windowId}
                  onOpenSettings={() => setView('settings')}
                  onLaunchProject={openStudioProject}
                  onBuildProject={(id) => void openProjectInBuild(id)}
                  onStartGuidedBuild={startStudioInWorkspace}
                  onPlanForTeam={(plan) => { setIncomingTeamPlan(plan); setView('workflows'); }}
                  onOpenConversation={(conversationId) => void openLinkedRunConversation(conversationId)}
                  onLearnCard={async (card, studioProjectId) => {
                    // The plan's own project is opened first: the card's board, its artifacts and the files its
                    // runs touched all live in that folder, so nothing else could read them for the tutor.
                    if (!(await openStudioProject(studioProjectId, 'editor'))) return;
                    setCodeLearnRequest({ cardId: card.id, title: card.title, stale: card.stale, staleReason: card.staleReason, nonce: Date.now() });
                  }}
                />
              </div>
            )}
            <div className={`persistent-code-view ${view === 'code' ? 'active' : ''}`} aria-hidden={view !== 'code'}>
              <CodeView
                onBuildAndLearn={() => { window.sessionStorage.setItem('kai.buildTeach', '1'); setView('build'); }}
                activeProject={activeProject}
                editorState={bootstrap.editor}
                autoSave={bootstrap.settings.editor.autoSave}
                modelSettings={bootstrap.settings}
                autoSaveDelayMs={bootstrap.settings.editor.autoSaveDelayMs}
                formatOnSave={bootstrap.settings.editor.formatOnSave}
                editorView={bootstrap.settings.editor}
                onOpenSettings={() => setView('settings')}
                onCreateReviewFollowup={(prompt) => { updateComposerDraft(prompt); setView('workspace'); }}
                learnRequest={codeLearnRequest}
                openRequest={codeOpenRequest}
                guidedBuild={activeConversation?.guidedBuild ?? null}
                conversation={activeConversation?.projectId === activeProject?.id ? activeConversation : null}

                agentCapabilities={agentCapabilities}
                selectedAgent={selectedAgent}
                onUpdateGuidedBuild={(build) => { void updateGuidedBuildFromCode(build); }}
                onRunGuidedBuild={(prompt, build, mode, userMessage, override) => { void runCodeGuidedBuild(prompt, build, mode, userMessage, override); }}
              />
            </div>
          </main>
          <TerminalView
            activeProject={activeProject}
            open={terminalOpen}
            height={terminalHeight}
            commandRequest={terminalCommand}
            onAgentSession={() => setAgentTerminals((count) => count + 1)}
            onClose={() => setTerminalOpen(false)}
            onResizeStart={(event) => {
              event.preventDefault();
              const startY = event.clientY;
              const startHeight = terminalHeight;
              let latest = startHeight;
              const move = (moveEvent: globalThis.PointerEvent): void => {
                latest = clamp(startHeight + (startY - moveEvent.clientY), 140, Math.round(window.innerHeight * 0.75));
                setTerminalHeight(latest);
              };
              const up = (): void => {
                window.removeEventListener('pointermove', move);
                window.removeEventListener('pointerup', up);
                try {
                  window.localStorage.setItem('kai.terminalHeight', String(latest));
                } catch {
                  // A remembered height is a convenience only.
                }
              };
              window.addEventListener('pointermove', move);
              window.addEventListener('pointerup', up);
            }}
          />
        </div>
        {showContext && (
          <>
            <div
              className="resize-handle"
              role="separator"
              aria-label="Resize context panel"
              aria-orientation="vertical"
              aria-valuemin={300}
              aria-valuemax={760}
              aria-valuenow={Math.round(contextWidth)}
              tabIndex={0}
              onPointerDown={(event) => beginResize('context', event)}
              onPointerMove={continueResize}
              onPointerUp={endResize}
              onPointerCancel={endResize}
              onDoubleClick={() => setContextWidth(286)}
              onKeyDown={(event) => resizePaneWithKeyboard('context', event)}
            />
            <div className="context-column" style={{ width: contextWidth }}>
              <RightPane
                activeProject={activeProject}
                conversation={activeConversation}
                services={bootstrap.services}
                contextPreview={contextPreview}
                contextPreviewLoading={contextPreviewLoading}
                selectLeadNonce={selectLeadNonce}
                builderConversations={conversations.filter((item) => item.projectId === activeProject?.id && item.origin?.kind !== 'lead' && !isCrewConversation(item))}
                onOpenBuilder={(id) => { void openConversation(id); }}
                onReviewBuilder={reviewBuilderResult}
                leadConversation={leadConversation}
                leadConversations={leadConversations}
                leadBuilderEnabled={leadBuilderEnabled}
                onSelectLeadChat={selectLeadChat}
                onChangeLeadHandoffMode={leadHandoff.changeMode}
                onChangeLeadAccess={leadEdits.changeAccess}
                onDecideLeadEdit={leadEdits.decide}
                onSaveLeadReviewSettings={leadCompletion.saveSettings}
                onStartLeadBuilder={(turnId) => leadHandoff.dispatch(turnId)}
                onNewLeadChat={() => { void createLeadChat(); }}
                leadStreamingText={leadConversation ? streamingTextByConversation[leadConversation.id] ?? '' : ''}
                leadThinkingText={leadConversation ? thinkingByConversation[leadConversation.id] ?? '' : ''}
                leadRunning={Boolean(leadConversation && runningConversationIds.includes(leadConversation.id))}
                leadError={leadConversation ? leadErrors[leadConversation.id] ?? null : null}
                leadApprovals={pendingApprovals.filter((item) => item.conversationId === leadConversation?.id)}
                leadModelInventory={leadModelInventory}
                leadSavedCoach={leadSavedCoach}
                leadComposerTarget={leadComposerTarget}
                leadQueueSettings={{
                  agent: selectedAgent,
                  execution: executionMode,
                  route: selectedRoute,
                  autonomy: selectedAutonomy,
                  ...(selectedWorkspaceModel ? { model: selectedWorkspaceModel } : {}),
                  ...(executionMode === 'api' && selectedApiConnection ? { apiConnection: withComposerModel(selectedApiConnection, selectedWorkspaceModel) } : {}),
                }}
                onAskLead={(question, target, fileContext) => { void askLead(question, target, fileContext); }}
                onStopLead={() => { if (leadConversation) void cancelConversation(leadConversation.id); }}
                onClearLeadError={() => { if (leadConversation) setLeadErrors((current) => { const next = { ...current }; delete next[leadConversation.id]; return next; }); }}
                onRespondLeadApproval={(requestId, approved, answer) => { void respondToApproval(approved, false, answer, requestId); }}
                onSendToBuilder={(task) => { void sendLeadTaskToBuilder(task).catch((caught) => { if (leadConversation) setLeadErrors((current) => ({ ...current, [leadConversation.id]: messageOf(caught) })); }); }}
                onReviewLeadIdea={(proposal, choice) => { void reviewLeadIdea(proposal, choice); }}
              />
            </div>
          </>
        )}
        {previewOpen && (
          <>
            <div
              className="resize-handle"
              role="separator"
              aria-label="Resize live preview pane"
              aria-orientation="vertical"
              aria-valuemin={340}
              aria-valuemax={760}
              aria-valuenow={Math.round(previewWidth)}
              tabIndex={0}
              onPointerDown={(event) => beginResize('preview', event)}
              onPointerMove={continueResize}
              onPointerUp={endResize}
              onPointerCancel={endResize}
              onDoubleClick={() => setPreviewWidth(460)}
              onKeyDown={(event) => resizePaneWithKeyboard('preview', event)}
            />
            <div className="preview-column" style={{ width: previewWidth }}>
              <PreviewView
                activeProject={activeProject}
                onRequestChange={requestPreviewChange}
                onClose={() => setPreviewOpen(false)}
              />
            </div>
          </>
        )}
      </div>
      <StatusBar
        project={activeProject?.name ?? null}
        agent={executionMode === 'api' ? 'Direct API' : agentCapabilities.find((item) => item.id === selectedAgent)?.displayName ?? selectedAgent}
        model={selectedWorkspaceModel || (executionMode === 'api' ? directApiCapability?.model : '') || 'default model'}
        effort={selectedWorkspaceReasoning ? REASONING_LABEL[selectedWorkspaceReasoning] : null}
        runningCount={runningConversationIds.length}
        agentTerminals={agentTerminals}
        terminalOpen={terminalOpen}
        appearance={appearance}
        onAppearance={changeAppearance}
        onOpenPalette={() => setCommandPaletteOpen(true)}
        onToggleTerminal={() => setTerminalOpen((open) => !open)}
      />
      {busy && (
        <div className="busy-indicator" role="status">
          <span />
          {busy.message}
        </div>
      )}
      {pendingApproval && (
        <ApprovalDialog approval={pendingApproval} onRespond={(approved, useFullAccess, answer) => void respondToApproval(approved, useFullAccess, answer)} />
      )}
      <TourGuide
        view={view}
        progress={tourProgress}
        suspended={setupOpen}
        listOpen={tourListOpen}
        onProgress={changeTourProgress}
        onCloseList={() => setTourListOpen(false)}
        onNavigate={setView}
      />
      {setupOpen && setupStatus && (
        <SetupPanel
          status={setupStatus}
          busy={Boolean(busy)}
          onAction={(action) => void runSetupAction(action)}
          onComplete={() => void completeSetup()}
          onStartProject={() => {
            setSetupOpen(false);
            setStudioKept(true);
            setStudioFirstRunRequest({ nonce: Date.now() });
            setView('studio');
          }}
          onDismiss={() => setSetupOpen(false)}
          onAskGuide={(question, conversationContext) => window.kaiDesktop.answerSetupGuide({ question, conversationContext }).then(unwrap)}
        />
      )}
      {shortcutSheetOpen && (
        <ShortcutSheet
          shortcuts={shortcuts}
          busy={Boolean(busy)}
          onSave={(next) => saveSettings({ shortcuts: next })}
          onClose={() => setShortcutSheetOpen(false)}
        />
      )}
      <DialogHost />
      {/* Last, so the styled tooltip sits above everything it might be describing. */}
      <TooltipLayer />
    </div>
  );
}

function ApprovalDialog({
  approval,
  onRespond,
}: {
  approval: PendingApproval;
  onRespond: (approved: boolean, useFullAccess?: boolean, answer?: string) => void;
}): ReactNode {
  // A guard asking whether to carry on is not a tool asking for permission. Its answers are named actions, and the
  // full-access button that belongs on a permission prompt has no meaning here — next to a spend limit it would read
  // as consent to keep spending, permanently. So it is a different dialog with the two answers it actually has.
  const question = approval.runQuestion;
  const actions = approvalActions(approval);
  return (
    <Dialog size="3xl" titleId="approval-title">
      <section className="approval-dialog">
        <div className="approval-dialog-head">
          {question ? <AlertTriangle size={20} /> : <ShieldCheck size={20} />}
          <div>
            <span className="eyebrow">{question ? 'About this run' : 'Project approval'}</span>
            <h2 id="approval-title">{approval.title}</h2>
          </div>
          <span className={`risk-badge ${approval.risk}`}>{approval.risk} risk</span>
        </div>
        {approval.tool && <code className="approval-tool">{approval.tool}</code>}
        <pre className="approval-detail">{approval.detail}</pre>
        <div className="approval-dialog-actions">
          <UiButton type="button" className="secondary-button" onClick={() => onRespond(false)}>{actions.cancelLabel}</UiButton>
          {/* A tool being allowed is what the person expects to have focused. A question about the run is not, so
              neither answer is: Enter would take the permissive one, and these questions exist because the run is
              already past a limit. */}
          <UiButton type="button" className="primary-button" autoFocus={!question} onClick={() => onRespond(true)}>{actions.confirmLabel}</UiButton>
          {actions.offersFullAccess && (
            <UiButton type="button" className="primary-button" onClick={() => onRespond(true, true)}>Allow &amp; use full access</UiButton>
          )}
        </div>
      </section>
    </Dialog>
  );
}

function looksLikeAccountLimit(message: string): boolean {
  // Covers both metered-API wording ("quota exhausted", "billing") and subscription CLI wording, which speaks of
  // a rolling window ("5-hour limit", "weekly limit") and a reset time rather than money.
  return /(?:credit|quota|usage(?:\s|-)?limit|monthly(?:\s|-)?limit|spending(?:\s|-)?limit|billing|balance|exhausted|out of tokens|reached (?:your )?limit|limit (?:has been )?reached|\d+[\s-]?(?:hour|day|week)(?:ly)?[\s-]?limit|limit will reset|resets? at|try again (?:later|after)|rate.?limit)/i.test(message);
}

function serviceFor(bootstrap: BootstrapPayload, kind: 'cognitive1' | 'universalProxy') {
  return (
    bootstrap.services.find((service) => service.kind === kind) ?? {
      kind,
      status: 'not_configured' as const,
      detail: 'Service status is unavailable.',
      endpoint: null,
      version: null,
      updatedAt: new Date().toISOString(),
    }
  );
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : 'KAI encountered an unexpected error.';
}


function serviceNeedsPolling(status: string): boolean {
  return status === 'starting' || status === 'stopped';
}

/**
 * A theme token as the `#rrggbb` the window overlay needs.
 *
 * The overlay takes hex and nothing else, while a computed custom property comes back as whatever the stylesheet
 * wrote — `#0b1712` here, but `rgb(232, 243, 234)` in the themes that use the other notation. Verified as hex by the
 * IPC schema, so anything it cannot convert is dropped rather than sent to be rejected.
 */
function toHex(value: string): string | null {
  const text = value.trim();
  if (/^#[0-9a-f]{6}$/i.test(text)) return text;
  const parts = /^rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/i.exec(text);
  if (!parts) return null;
  return `#${[parts[1], parts[2], parts[3]]
    .map((part) => Math.min(255, Number(part)).toString(16).padStart(2, '0'))
    .join('')}`;
}
