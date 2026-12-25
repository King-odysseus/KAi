import { readModelTeam } from '../model-team';
import { ArrowUp, Compass, Hammer, LifeBuoy, Loader2, Square, Wrench, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  directProviderPreset,
  isLocalProvider,
  roleTargetKey,
  type AgentCapability,
  type ArchitectReadiness,
  type ArchitectRole,
  type ArchitectSplit,
  type ArchitectStatus,
  type RoleTarget,
} from '@kai/contracts';
import { unwrap } from '../types';
import { promptDialog } from './AppDialog';
import {
  CUSTOM_ROLE_MODEL,
  adoptSplit,
  modelOf,
  readLastSplit,
  readStoredSplit,
  roleModelOptions,
  splitFor,
  pairingWarning,
  splitProblem,
  tabKeyFor,
  targetFromValue,
  targetOptions,
  targetValue,
  withModel,
  withRole,
  writeStoredSplit,
  NEW_TAB,
} from './architect-settings';
import { UiButton } from './UiButton';
import { OptionMenu } from './ui/OptionMenu';
import { Switch } from './ui/Switch';

/**
 * The Architect / Implementer split, as the composer shows it.
 *
 * `useArchitectSplit` owns the state and the remembering; `ArchitectToggle` is the switch on the toolbar and
 * `ArchitectRow` the three pickers that appear under it once it is on. They are split so the switch can sit with the
 * toolbar's other controls while the longer row sits below it.
 */

export interface ArchitectSplitState {
  split: ArchitectSplit;
  setEnabled(enabled: boolean): void;
  setParticipation(mode: 'automatic' | 'handsOn'): void;
  setRole(role: ArchitectRole, target: RoleTarget | null): void;
  /** Why a run cannot start yet, or null. */
  problem: string | null;
  /** A heads-up about a weak pairing, or null. Never stops a run. */
  warning: string | null;
  readiness: ReadonlyMap<string, ArchitectReadiness>;
  credentialIds: readonly string[];
  liveModels: ReadonlyMap<string, readonly string[]>;
  capabilities: readonly AgentCapability[];
}

const ROLES: ReadonlyArray<{ role: ArchitectRole; label: string; short: string; hint: string }> = [
  { role: 'architect', label: 'Architect', short: 'Plans and reviews', hint: 'Plans the work, reviews it, and sends it back until it is right. Never writes the code.' },
  { role: 'implementer', label: 'Implementer', short: 'Builds', hint: 'Builds what the Architect planned.' },
  { role: 'worker', label: 'Worker', short: 'Routine edits (optional)', hint: 'A second builder, often a model on this computer, for the mechanical steps the Architect hands it and the mechanical fixes after a review. The Implementer keeps the hard parts. Left empty, the Implementer does everything.' },
  { role: 'fallback', label: 'Fallback', short: 'If the Architect is down', hint: 'Takes the Architect\'s place if the Architect is not available. Left empty, the Implementer does.' },
];

function modelCacheKey(target: RoleTarget): string {
  const api = target.api!;
  return `${api.provider}:${api.credentialId ?? directProviderPreset(api.provider).credentialId}`;
}

export function useArchitectSplit(input: {
  conversationId: string | null | undefined;
  recorded: ArchitectSplit | undefined;
  windowId: number | undefined;
  capabilities: readonly AgentCapability[];
  onChange?: (split: ArchitectSplit) => void;
}): ArchitectSplitState {
  const { conversationId, recorded, windowId, capabilities } = input;
  const tab = tabKeyFor(conversationId);
  const [split, setSplit] = useState<ArchitectSplit>(() =>
    splitFor({ stored: readStoredSplit(tab, windowId), recorded, last: readLastSplit(windowId) }));
  const previousTab = useRef(tab);
  const [credentialIds, setCredentialIds] = useState<readonly string[]>([]);
  const [readiness, setReadiness] = useState<ReadonlyMap<string, ArchitectReadiness>>(new Map());
  const [liveModels, setLiveModels] = useState<ReadonlyMap<string, readonly string[]>>(new Map());
  const onChange = useRef(input.onChange);
  onChange.current = input.onChange;

  // A different tab shows that tab's own choice. A new tab that just became a conversation keeps what it had.
  useEffect(() => {
    if (previousTab.current === tab) return;
    if (previousTab.current === NEW_TAB) adoptSplit(NEW_TAB, tab, windowId);
    previousTab.current = tab;
    setSplit(splitFor({ stored: readStoredSplit(tab, windowId), recorded, last: readLastSplit(windowId) }));
  }, [tab, recorded, windowId]);

  // A reopened conversation whose record arrives after the tab is shown.
  useEffect(() => {
    if (readStoredSplit(tab, windowId)) return;
    if (recorded) setSplit(recorded);
  }, [recorded, tab, windowId]);

  useEffect(() => { onChange.current?.(split); }, [split]);

  const update = useCallback((next: ArchitectSplit) => {
    setSplit(next);
    writeStoredSplit(tab, next, windowId);
  }, [tab, windowId]);

  // Switching the split on starts a role with nothing chosen from the person's saved Model team; a role already chosen is left alone.
  const setEnabled = useCallback((enabled: boolean) => {
    const team = enabled ? readModelTeam() : null;
    update({
      ...split,
      enabled,
      ...(team && !split.architect && team.coach ? { architect: team.coach } : {}),
      ...(team && !split.implementer && team.builder ? { implementer: team.builder } : {}),
    });
  }, [split, update]);
  const setParticipation = useCallback((participation: 'automatic' | 'handsOn') => update({ ...split, participation }), [split, update]);
  const setRole = useCallback((role: ArchitectRole, target: RoleTarget | null) => update(withRole(split, role, target)), [split, update]);

  // Which APIs have a key saved. Read when the composer appears and again whenever the window regains focus, so a key
  // added in Settings shows up without a restart.
  useEffect(() => {
    let alive = true;
    const load = (): void => {
      void window.kaiDesktop.credentialStatus().then(unwrap).then((status) => { if (alive) setCredentialIds(status.ids); }).catch(() => undefined);
    };
    load();
    window.addEventListener('focus', load);
    return () => { alive = false; window.removeEventListener('focus', load); };
  }, []);

  // The models each chosen API reports, asked for once per connection. A failure leaves the shipped list in place.
  const wanted = useMemo(() => [split.architect, split.implementer, split.worker, split.fallback].filter((target): target is RoleTarget => target?.execution === 'api' && Boolean(target.api)), [split]);
  useEffect(() => {
    for (const target of wanted) {
      const key = modelCacheKey(target);
      if (liveModels.has(key)) continue;
      const api = target.api!;
      const preset = directProviderPreset(api.provider);
      void window.kaiDesktop.listProviderModels({
        provider: api.provider,
        baseUrl: api.baseUrl ?? preset.defaultBaseUrl,
        credentialId: api.credentialId ?? preset.credentialId,
      }).then(unwrap).then((catalog) => {
        // A local server that cannot be asked right now (a gateway wanting a key, or switched off) still answers with the
        // models KAI remembered from earlier, so keep those. Any other provider's unreachable answer is just the shipped list.
        setLiveModels((current) => new Map(current).set(key, catalog.source === 'live' || isLocalProvider(api.provider) ? catalog.models : []));
      }).catch(() => setLiveModels((current) => new Map(current).set(key, [])));
    }
  }, [wanted, liveModels]);

  // Whether each chosen role can run right now, so one that cannot is marked before the person sends.
  useEffect(() => {
    if (!split.enabled) return;
    let alive = true;
    const targets = [split.architect, split.implementer, split.worker, split.fallback].filter((target): target is RoleTarget => target != null);
    void Promise.all(targets.map(async (target) => {
      const result = await window.kaiDesktop.architectReady(target).then(unwrap).catch((): ArchitectReadiness => ({ ready: true, label: '' }));
      return [roleTargetKey(target), result] as const;
    })).then((entries) => { if (alive) setReadiness(new Map(entries)); });
    return () => { alive = false; };
  }, [split, credentialIds]);

  return { split, setEnabled, setParticipation, setRole, problem: splitProblem(split), warning: pairingWarning(split), readiness, credentialIds, liveModels, capabilities };
}

export function ArchitectParticipation({ mode, onChange, disabled }: { mode: 'automatic' | 'handsOn'; onChange: (mode: 'automatic' | 'handsOn') => void; disabled?: boolean }): ReactNode {
  return (
    <label className="flex w-full cursor-pointer items-center gap-2.5 text-xs text-[var(--text)]">
      <Switch
        checked={mode === 'handsOn'}
        disabled={disabled}
        aria-label="Ask me before each implementation block"
        onChange={(event) => onChange(event.target.checked ? 'handsOn' : 'automatic')}
      />
      <span className="flex min-w-0 flex-col">
        <span>Ask me before each block</span>
        <small className="text-[11px] leading-snug text-[var(--text-dim)]">On: approve each block before the Implementer starts it. Off: the Architect hands approved blocks over automatically.</small>
      </span>
    </label>
  );
}

/** The switch, as a row that says what it does. It lives in the run options panel, under its own heading. */
export function ArchitectToggle({ state, disabled }: { state: ArchitectSplitState; disabled?: boolean }): ReactNode {
  return (
    <label className="flex w-full cursor-pointer items-center gap-2.5 text-xs text-[var(--text)]" title="Let one agent plan and review while another builds">
      <Switch checked={state.split.enabled} disabled={disabled} aria-label="Plan and review with an Architect, build with an Implementer" onChange={(event) => state.setEnabled(event.target.checked)} />
      <span className="flex min-w-0 flex-col">
        <span>Use an Architect and an Implementer</span>
        <small className="text-[11px] leading-snug text-[var(--text-dim)]">One agent plans and reviews, another builds. Applies to normal sends and to Auto. A second account for the same provider? Save its key in Settings, under Credentials, as provider.&lt;name&gt;-&lt;label&gt; (for example provider.anthropic-work) and it appears in these lists.</small>
      </span>
    </label>
  );
}

/**
 * The small chip on the toolbar while the split is on: "A&I" for Architect and Implementer. The controls live in the
 * run options panel, so this is what says the split is active when that panel is closed. It names who is who on
 * hover, turns amber when something needs attention, and opens the panel when clicked.
 */
export function ArchitectChip({ state, onOpen }: { state: ArchitectSplitState; onOpen: () => void }): ReactNode {
  if (!state.split.enabled) return null;
  const names = Object.fromEntries(state.capabilities.map((capability) => [capability.id, capability.displayName]));
  const notReady = [state.split.architect, state.split.implementer, state.split.worker, state.split.fallback].flatMap((target) => {
    const result = target ? state.readiness.get(roleTargetKey(target)) : undefined;
    return result && !result.ready ? [`${result.label || 'A role'} is not ready${result.reason ? `: ${result.reason}` : ''}`] : [];
  });
  const trouble = state.problem ?? notReady[0] ?? null;
  const title = [splitSummary(state.split, names), trouble ? `Needs attention: ${trouble}` : null, 'Click to change'].filter(Boolean).join('. ');
  return (
    <UiButton
      type="button"
      variant="secondary"
      className={`!min-h-6 !gap-1 !rounded-full !px-2 !text-[11px] ${trouble ? '!border-[color:var(--waiting)] !text-[var(--waiting)]' : ''}`}
      aria-label="Architect and Implementer are on. Open run options to change them"
      title={title}
      onClick={onOpen}
    >
      <Compass size={13} aria-hidden="true" />
      <span>A&amp;I</span>
    </UiButton>
  );
}

/** The pickers: who plans and reviews, who builds, the optional Worker for routine edits, and who stands in for the Architect. */
export function ArchitectRow({ state, disabled }: { state: ArchitectSplitState; disabled?: boolean }): ReactNode {
  if (!state.split.enabled) return null;
  const current = [state.split.architect, state.split.implementer, state.split.worker ?? null, state.split.fallback];
  return (
    <div className="flex w-full flex-col gap-2.5">
      {ROLES.map(({ role, label, short, hint }) => {
        const target = state.split[role] ?? null;
        const ready = target ? state.readiness.get(roleTargetKey(target)) : undefined;
        const live = target?.execution === 'api' && target.api ? state.liveModels.get(modelCacheKey(target)) : undefined;
        const targets = targetOptions(role, { capabilities: state.capabilities, credentialIds: state.credentialIds, current });
        const options = role === 'fallback'
          ? [{ value: '', label: 'Same as Implementer' }, ...targets]
          : role === 'worker'
            ? [{ value: '', label: 'None' }, ...targets]
            : [{ value: '', label: 'Choose…' }, ...targets];
        const icon = role === 'architect' ? <Compass size={13} /> : role === 'implementer' ? <Hammer size={13} /> : role === 'worker' ? <Wrench size={13} /> : <LifeBuoy size={13} />;
        return (
          <div key={role} className="flex flex-wrap items-center gap-1.5" role="group" aria-label={label}>
            <span className="flex w-[8.5rem] shrink-0 flex-col" title={hint}>
              <span className="text-xs font-medium text-[var(--text)]">{label}</span>
              <small className="text-[11px] leading-snug text-[var(--text-dim)]">{short}</small>
            </span>
            <OptionMenu
              ariaLabel={label}
              disabled={disabled}
              icon={icon}
              tone={ready && !ready.ready ? 'unavailable' : undefined}
              onChange={(value) => state.setRole(role, targetFromValue(value, target))}
              options={options}
              title={ready && !ready.ready ? `${hint} Not ready: ${ready.reason ?? 'unavailable'}` : hint}
              value={targetValue(target)}
            />
            {target && (
              <OptionMenu
                ariaLabel={`${label} model`}
                disabled={disabled}
                onChange={(value) => {
                  if (value !== CUSTOM_ROLE_MODEL) { state.setRole(role, withModel(target, value)); return; }
                  void promptDialog({ title: `Model for the ${label}`, label: 'Model name', initialValue: modelOf(target), placeholder: 'provider/model-name', confirmLabel: 'Use model' })
                    .then((typed) => { if (typed) state.setRole(role, withModel(target, typed.trim())); });
                }}
                options={roleModelOptions(role, target, live)}
                title={`Which model the ${label.toLowerCase()} uses`}
                value={modelOf(target)}
              />
            )}
          </div>
        );
      })}
      {state.problem && <span className="text-xs text-[var(--waiting)]" role="note">{state.problem}</span>}
      {!state.problem && state.warning && <span className="text-xs text-[var(--text-muted)]" role="note">{state.warning}</span>}
    </div>
  );
}

/** Kept for callers that want only a one-line summary of the split, for a tooltip or status line. */
export function splitSummary(split: ArchitectSplit, names: Readonly<Record<string, string>> = {}): string {
  const name = (target: RoleTarget | null): string => {
    if (!target) return 'not chosen';
    if (target.execution === 'cli') return `${names[target.agent ?? ''] ?? target.agent}${target.model ? ` · ${target.model}` : ''}`;
    const preset = directProviderPreset(target.api!.provider);
    return `${preset.displayName}${target.api!.model ? ` · ${target.api!.model}` : ''}`;
  };
  return `Architect ${name(split.architect)} · Implementer ${name(split.implementer)}${split.worker ? ` · Worker ${name(split.worker)}` : ''}`;
}

/** Phases where the split run is still going or is parked on the person. */
export const ARCHITECT_ACTIVE: ReadonlySet<ArchitectStatus['phase']> = new Set([
  'preparing', 'planning', 'implementing', 'reviewing', 'correcting', 'replanning', 'waiting-for-you',
]);

/** The live status of the split run in one conversation, or null when it has never run there. */
export function useArchitectStatus(conversationId: string | null | undefined): ArchitectStatus | null {
  const [status, setStatus] = useState<ArchitectStatus | null>(null);
  useEffect(() => {
    setStatus(null);
    if (!conversationId) return undefined;
    let cancelled = false;
    void window.kaiDesktop.architectStatus({ conversationId }).then((result) => {
      if (!cancelled) setStatus(unwrap(result));
    }).catch(() => undefined);
    const off = window.kaiDesktop.onArchitectChanged((next) => {
      if (next.conversationId === conversationId) setStatus(next);
    });
    return () => { cancelled = true; off(); };
  }, [conversationId]);
  return status;
}

const PHASE_WORDS: Record<ArchitectStatus['phase'], string> = {
  preparing: 'checking that both agents are ready',
  planning: 'planning',
  implementing: 'building from the brief',
  reviewing: 'reviewing the work',
  correcting: 'fixing what was sent back',
  replanning: 'stepping in with a new plan',
  'waiting-for-you': 'waiting for you',
  finished: 'finished',
  stopped: 'stopped',
  failed: 'could not finish',
};

/**
 * One line that says who is working and what they are doing. Shown for a live run, and for a settled one until it is
 * dismissed, so a failure is never missed for having arrived while the person looked elsewhere. While the run is
 * parked on the person it says nothing more than "waiting for your decision": the question, its facts and the
 * buttons now live in the card in the chat stream (ArchitectDecisionCard), so the composer is not crowded.
 */
export function ArchitectStatusLine({ status }: { status: ArchitectStatus | null }): ReactNode {
  const [dismissed, setDismissed] = useState<string | null>(null);
  if (!status) return null;
  const active = ARCHITECT_ACTIVE.has(status.phase);
  if (!active && dismissed === status.updatedAt) return null;
  // Both models are always named, the one working now in bold, so neither is mistaken for the composer's model.
  const sides = ([['architect', 'Architect', status.architectLabel], ['implementer', 'Implementer', status.implementerLabel]] as const).filter(([, , label]) => label);
  const waiting = status.phase === 'waiting-for-you';
  const bad = status.phase === 'failed';
  // What each side last said, so the back-and-forth is visible: the Architect's guidance, then what the Implementer answered.
  const lastBy = (role: 'architect' | 'implementer'): string | null => [...status.log].reverse().find((entry) => entry.role === role)?.text ?? null;
  const guidance = lastBy('architect');
  const answer = lastBy('implementer');
  // The decision itself is the card in the conversation. The composer only points at it, with nothing to click here.
  if (waiting) {
    return (
      <div className="flex items-center gap-1.5 pt-1.5 text-xs text-[var(--waiting)]" role="status" aria-live="polite">
        <ArrowUp size={12} aria-hidden="true" />
        <span>Waiting for your decision. See the card above.</span>
      </div>
    );
  }
  return (
    <div>
    <div className={`flex flex-wrap items-center gap-2 pt-1.5 text-xs ${bad ? 'text-[var(--failed)]' : 'text-[var(--text-muted)]'}`} role="status" aria-live="polite">
      {active && <Loader2 size={12} className="spin" aria-hidden="true" />}
      {sides.map(([role, name, label], index) => {
        const text = `${index ? '· ' : ''}${name}: ${label}`;
        return status.role === role ? <strong key={role}>{text}</strong> : <span key={role}>{text}</span>;
      })}
      <span>{status.message || PHASE_WORDS[status.phase]}{status.round > 0 && active ? ` · round ${status.round}` : ''}</span>
      {status.fallbackUsed && <span title="The Architect was not available, so its stand-in worked instead">· stand-in working</span>}
      {status.architectCostUsd + status.implementerCostUsd > 0 && (
        <span title={`Architect $${status.architectCostUsd.toFixed(4)} · Implementer $${status.implementerCostUsd.toFixed(4)}`}>
          · ${(status.architectCostUsd + status.implementerCostUsd).toFixed(2)}
        </span>
      )}
      {active && status.role === 'implementer' && (
        <UiButton type="button" className="secondary-button" title="End the Implementer's turn and have the Architect step in, keeping the work done so far" onClick={() => void window.kaiDesktop.handoffArchitect({ conversationId: status.conversationId })}>Hand to Architect</UiButton>
      )}
      {active && (
        <UiButton type="button" className="secondary-button" aria-label="Stop the Architect and Implementer" onClick={() => void window.kaiDesktop.stopArchitect({ conversationId: status.conversationId })}><Square size={11} /> Stop</UiButton>
      )}
      {!active && <UiButton type="button" className="secondary-button" aria-label="Dismiss" onClick={() => setDismissed(status.updatedAt)}><X size={11} /></UiButton>}
    </div>
    {/* The Architect's own account of the settled run: what the work amounted to, in the run's words, beside the
        machine line above. Shown once the run has settled, so a completion is never only a round count. */}
    {active && (status.messages?.length ?? 0) > 0 && (
      <div className="grid gap-1 pt-1 text-xs text-[var(--text-muted)]" aria-live="polite">
        {status.messages!.slice(-3).map((message, index) => (
          <span key={`${message.at}-${index}`} className="whitespace-pre-wrap"><strong>Architect:</strong> {message.text}</span>
        ))}
      </div>
    )}
    {/* What each side said and the full log sit behind one closed line, so a running split run adds one row to the composer, not a block. */}
    {(status.log.length > 0 || (status.messages?.length ?? 0) > 0) && (
      <details className="pt-1 text-xs text-[var(--text-muted)]">
        <summary className="cursor-pointer">Log ({status.log.length}){guidance || answer ? ' · what each side said' : ''}</summary>
        {(guidance || answer) && (
          <div className="grid gap-0.5 pt-1">
            {guidance && <span><strong>Architect:</strong> {guidance}</span>}
            {answer && <span><strong>Implementer:</strong> {answer}</span>}
          </div>
        )}
        {(status.messages?.length ?? 0) > 0 && (
          <div className="grid gap-0.5 pt-1">
            {status.messages!.map((message, index) => (
              <span key={`${message.at}-${index}`}><strong>Architect, to you:</strong> {message.text}</span>
            ))}
          </div>
        )}
        <ol className="m-0 grid max-h-48 list-none gap-0.5 overflow-auto p-0 pt-1">
          {status.log.map((entry, index) => (
            <li key={`${entry.at}-${index}`}><strong>{entry.role === 'architect' ? 'Architect' : entry.role === 'implementer' ? 'Implementer' : 'KAI'}:</strong> {entry.text}</li>
          ))}
        </ol>
      </details>
    )}
    </div>
  );
}
