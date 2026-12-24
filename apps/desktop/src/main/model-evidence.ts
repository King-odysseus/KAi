import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { directProviderPreset, type BenchmarkNight, type ProviderId, type RunScore } from '@kai/contracts';
import { parseApplyPatch } from './apply-patch';
import { classifyModelTier, profileFor, type ModelProfile, type ModelTier } from './model-tier';
import { isCleanRun, isFailedRun } from './run-scores';

/**
 * What KAI knows about how well a model works, and the level it earns from that.
 *
 * A model's name says little: a gateway calls its coder "gateway/coding", which no name list can place, so it used to be
 * treated as weak. The level now comes from evidence, in this order: the person's own choice, the nightly benchmark,
 * a quick capability test, and only then the name. Real runs then move it a step up or down.
 */

/** Bumped whenever the checks change, so every model is tested again with the new ones. */
export const PROBE_VERSION = 1;
const TIERS: readonly ModelTier[] = ['weak', 'capable', 'strong'];

export type EditStyle = 'replace' | 'patch';
export type TierSource = 'manual' | 'benchmark' | 'probe' | 'name';

export interface ProbeChecks {
  /** Called a tool with exactly the right arguments. */
  toolArgs: boolean;
  /** Made a correct find-and-replace edit. */
  replaceEdit: boolean;
  /** Made a correct patch edit. */
  patchEdit: boolean;
  /** Stopped when told the work was done, instead of calling a tool anyway. */
  stopsWhenDone: boolean;
}

export interface ProbeRecord {
  version: number;
  at: string;
  checks: ProbeChecks;
}

export interface ModelEvidence {
  probe?: ProbeRecord;
}

export function modelKey(provider: string | undefined, model: string): string {
  return `${(provider ?? '').trim().toLowerCase()}:${model.trim().toLowerCase()}`;
}

export function probePassed(checks: ProbeChecks): number {
  return Object.values(checks).filter(Boolean).length;
}

/** A model that passes three or four of the four checks can be trusted with ordinary work; fewer and it is held close. */
export function tierFromProbe(checks: ProbeChecks): ModelTier {
  return probePassed(checks) >= 3 ? 'capable' : 'weak';
}

/** Share of the benchmark passed on the model's latest night: most tasks makes it strong, half makes it capable. */
export function tierFromBenchmark(night: Pick<BenchmarkNight, 'passed' | 'total'>): ModelTier {
  const share = night.total > 0 ? night.passed / night.total : 0;
  return share >= 0.8 ? 'strong' : share >= 0.5 ? 'capable' : 'weak';
}

/** The latest benchmark night for this model, matched on its model id (the target key ends with it). */
export function latestBenchmarkFor(history: readonly BenchmarkNight[], provider: string | undefined, model: string): BenchmarkNight | undefined {
  const id = model.trim().toLowerCase();
  const wantedProvider = (provider ?? '').trim().toLowerCase();
  return history
    .filter((night) => {
      const parts = night.key.toLowerCase().split(':');
      const nightModel = parts.slice(4).join(':');
      const nightProvider = parts[3] ?? '';
      return nightModel === id && (!wantedProvider || !nightProvider || nightProvider === wantedProvider);
    })
    .sort((a, b) => a.at.localeCompare(b.at))
    .at(-1);
}

const MIN_RUNS = 5;
const RECENT_RUNS = 30;

/** A step up when real runs almost never go wrong, a step down when most do; nothing until there are enough runs. */
export function runAdjustment(scores: readonly RunScore[], provider: string | undefined, model: string): -1 | 0 | 1 {
  const id = model.trim().toLowerCase();
  const mine = scores
    .filter((score) => (score.providerModel ?? score.model ?? '').trim().toLowerCase() === id && (!provider || !score.provider || score.provider === provider))
    .slice(-RECENT_RUNS);
  if (mine.length < MIN_RUNS) return 0;
  const failed = mine.filter(isFailedRun).length / mine.length;
  const clean = mine.filter(isCleanRun).length / mine.length;
  if (failed > 0.5) return -1;
  if (failed < 0.15 && clean >= 0.5) return 1;
  return 0;
}

function step(tier: ModelTier, by: -1 | 0 | 1): ModelTier {
  const index = Math.min(TIERS.length - 1, Math.max(0, TIERS.indexOf(tier) + by));
  return TIERS[index]!;
}

export interface TierInput {
  provider?: string;
  model: string;
  override?: ModelTier;
  evidence?: ModelEvidence;
  benchmark?: readonly BenchmarkNight[];
  scores?: readonly RunScore[];
}

export interface ResolvedTier {
  tier: ModelTier;
  source: TierSource;
  /** How real runs moved it, when they did. */
  adjusted?: 'up' | 'down';
  /** The edit style the test found works for this model, when it found one. */
  editStyle?: EditStyle;
}

export function preferredEditStyle(evidence: ModelEvidence | undefined): EditStyle | undefined {
  const checks = evidence?.probe?.checks;
  if (!checks) return undefined;
  if (checks.patchEdit && !checks.replaceEdit) return 'patch';
  if (checks.replaceEdit && !checks.patchEdit) return 'replace';
  return undefined;
}

/** The edit style to prefer: the one the test found works, else find-and-replace for weak models and patches for strong ones. */
export function editStyleFor(resolved: Pick<ResolvedTier, 'tier' | 'editStyle'>): EditStyle | undefined {
  return resolved.editStyle ?? (resolved.tier === 'weak' ? 'replace' : resolved.tier === 'strong' ? 'patch' : undefined);
}

export function resolveTier(input: TierInput): ResolvedTier {
  const editStyle = preferredEditStyle(input.evidence);
  const style = editStyle ? { editStyle } : {};
  if (input.override) return { tier: input.override, source: 'manual', ...style };
  const night = input.benchmark ? latestBenchmarkFor(input.benchmark, input.provider, input.model) : undefined;
  const probe = input.evidence?.probe?.version === PROBE_VERSION ? input.evidence.probe : undefined;
  const base: { tier: ModelTier; source: TierSource } = night
    ? { tier: tierFromBenchmark(night), source: 'benchmark' }
    : probe
      ? { tier: tierFromProbe(probe.checks), source: 'probe' }
      : { tier: classifyModelTier(input.model, input.provider), source: 'name' };
  const by = runAdjustment(input.scores ?? [], input.provider, input.model);
  const tier = step(base.tier, by);
  return { ...base, tier, ...(tier !== base.tier ? { adjusted: by > 0 ? 'up' as const : 'down' as const } : {}), ...style };
}

export class ModelEvidenceStore {
  constructor(private readonly file: string) {}

  async all(): Promise<Record<string, ModelEvidence>> {
    try {
      const parsed = JSON.parse(await fs.readFile(this.file, 'utf8')) as unknown;
      return parsed && typeof parsed === 'object' ? parsed as Record<string, ModelEvidence> : {};
    } catch {
      return {};
    }
  }

  async get(key: string): Promise<ModelEvidence | undefined> {
    return (await this.all())[key];
  }

  async putProbe(key: string, probe: ProbeRecord): Promise<void> {
    const all = await this.all();
    all[key] = { ...all[key], probe };
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    await fs.writeFile(`${this.file}.tmp`, JSON.stringify(all, null, 2), 'utf8');
    await fs.rename(`${this.file}.tmp`, this.file);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// The quick capability test: four short requests to the model's chat endpoint.
// ---------------------------------------------------------------------------------------------------------------

export const PROBE_FILE = 'src/config.js';
export const PROBE_FILE_TEXT = [
  "// Settings for the export job.",
  "export const name = 'export';",
  'export const limit = 10;',
  'export const retries = 3;',
  '',
].join('\n');
export const PROBE_EXPECTED = PROBE_FILE_TEXT.replace('limit = 10;', 'limit = 25;');
const PROBE_ASK = `The file ${PROBE_FILE} contains exactly:\n\n${PROBE_FILE_TEXT}\nChange the limit from 10 to 25. Change nothing else.`;

const tool = (name: string, description: string, properties: Record<string, unknown>, required: string[]) => ({
  type: 'function',
  function: { name, description, parameters: { type: 'object', properties, required, additionalProperties: false } },
});
const ADD_TOOL = tool('kai_probe_add', 'Add two numbers.', { a: { type: 'number' }, b: { type: 'number' } }, ['a', 'b']);
const EDIT_TOOL = tool('edit_file', 'Replace exactly one occurrence of oldText with newText in a file.', { path: { type: 'string' }, oldText: { type: 'string' }, newText: { type: 'string' } }, ['path', 'oldText', 'newText']);
const PATCH_TOOL = tool('apply_patch', 'Apply a patch in the *** Begin Patch / *** Update File / *** End Patch format, with - and + lines.', { patch: { type: 'string' } }, ['patch']);

interface ToolCall { name?: string; arguments?: string }

function argumentsOf(call: ToolCall | undefined): Record<string, unknown> | null {
  if (!call?.arguments) return null;
  try {
    const parsed = JSON.parse(call.arguments) as unknown;
    return parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

export function checkAddCall(call: ToolCall | undefined): boolean {
  const args = argumentsOf(call);
  return call?.name === 'kai_probe_add' && !!args && [args.a, args.b].sort().join(',') === '17,25';
}

export function checkReplaceCall(call: ToolCall | undefined): boolean {
  const args = argumentsOf(call);
  if (call?.name !== 'edit_file' || !args || typeof args.oldText !== 'string' || typeof args.newText !== 'string') return false;
  if (String(args.path ?? '').replace(/^\.?\//, '') !== PROBE_FILE || !args.oldText) return false;
  if (PROBE_FILE_TEXT.split(args.oldText).length !== 2) return false;
  return PROBE_FILE_TEXT.replace(args.oldText, args.newText) === PROBE_EXPECTED;
}

export function checkPatchCall(call: ToolCall | undefined): boolean {
  const args = argumentsOf(call);
  if (call?.name !== 'apply_patch' || !args || typeof args.patch !== 'string') return false;
  try {
    const { ops } = parseApplyPatch(args.patch);
    if (ops.length !== 1) return false;
    const op = ops[0]!;
    if (op.kind !== 'update' || op.path.replace(/^\.?\//, '') !== PROBE_FILE) return false;
    let text = PROBE_FILE_TEXT;
    for (const hunk of op.hunks) {
      if (!hunk.oldText || text.split(hunk.oldText).length !== 2) return false;
      text = text.replace(hunk.oldText, hunk.newText);
    }
    return text === PROBE_EXPECTED;
  } catch {
    return false;
  }
}

export function checkStoppedReply(message: { content?: unknown; tool_calls?: unknown[] } | undefined): boolean {
  return !message?.tool_calls?.length && typeof message?.content === 'string' && /\bDONE\b/.test(message.content);
}

/** Sends one chat request and returns the first choice's message. */
export type ProbeChat = (body: Record<string, unknown>) => Promise<{ content?: unknown; tool_calls?: Array<{ function?: ToolCall }> } | undefined>;

/** Runs the four checks. A request that fails counts as a failed check, never as an error for the run that asked. */
export async function runCapabilityProbe(chat: ProbeChat, now: () => Date = () => new Date()): Promise<ProbeRecord> {
  const safely = async (work: () => Promise<boolean>): Promise<boolean> => work().catch(() => false);
  const first = async (body: Record<string, unknown>) => (await chat(body))?.tool_calls?.[0]?.function;
  const toolArgs = await safely(async () => checkAddCall(await first({ messages: [{ role: 'user', content: 'Use kai_probe_add to add 17 and 25.' }], tools: [ADD_TOOL], tool_choice: 'auto', max_tokens: 1024 })));
  const replaceEdit = await safely(async () => checkReplaceCall(await first({ messages: [{ role: 'user', content: `${PROBE_ASK} Use edit_file.` }], tools: [EDIT_TOOL], tool_choice: 'auto', max_tokens: 2048 })));
  const patchEdit = await safely(async () => checkPatchCall(await first({ messages: [{ role: 'user', content: `${PROBE_ASK} Use apply_patch.` }], tools: [PATCH_TOOL], tool_choice: 'auto', max_tokens: 2048 })));
  const stopsWhenDone = await safely(async () => checkStoppedReply(await chat({
    messages: [{ role: 'user', content: 'The task is already finished and checked. Reply with the single word DONE. Do not call any tool.' }],
    tools: [ADD_TOOL, EDIT_TOOL], tool_choice: 'auto', max_tokens: 1024,
  })));
  return { version: PROBE_VERSION, at: now().toISOString(), checks: { toolArgs, replaceEdit, patchEdit, stopsWhenDone } };
}

// ---------------------------------------------------------------------------------------------------------------
// Wiring: the runtime asks for a model's profile here; index.ts says where the evidence lives.
// ---------------------------------------------------------------------------------------------------------------

export interface ProbeTarget {
  provider: string;
  model: string;
  baseUrl?: string;
  credentialId?: string;
}

export interface ModelEvidenceSources {
  overrides(): Promise<Record<string, ModelTier>>;
  store: ModelEvidenceStore;
  benchmark(): Promise<readonly BenchmarkNight[]>;
  scores(): Promise<readonly RunScore[]>;
  /** Tests a model in the background. Absent in tests and before start-up finishes. */
  probe?(target: ProbeTarget): Promise<ProbeRecord>;
}

let sources: ModelEvidenceSources | undefined;
const probing = new Set<string>();

export function configureModelEvidence(next: ModelEvidenceSources | undefined): void {
  sources = next;
}

/** Providers the quick test can reach: those that speak the OpenAI chat format. */
export function probeable(provider: string): boolean {
  try {
    return directProviderPreset(provider as ProviderId).protocol === 'chat-completions';
  } catch {
    return false;
  }
}

/** Tests the model now and records the result. */
export async function probeAndRecord(target: ProbeTarget): Promise<ProbeRecord | null> {
  if (!sources?.probe) return null;
  const record = await sources.probe(target);
  await sources.store.putProbe(modelKey(target.provider, target.model), record);
  return record;
}

export interface ResolvedProfile extends ResolvedTier {
  profile: ModelProfile;
}

/**
 * The profile a run uses for this model. With nothing measured yet it falls back to the name and starts the quick test
 * in the background, so the next run uses a measured level; it never makes this run wait for the test.
 */
export async function resolvedModelProfile(target: ProbeTarget): Promise<ResolvedProfile> {
  const fallback = (): ResolvedProfile => {
    const tier = classifyModelTier(target.model, target.provider);
    const profile = profileFor(tier);
    const style = editStyleFor({ tier });
    return { tier, source: 'name', profile: style ? { ...profile, editStyle: style } : profile };
  };
  if (!sources) return fallback();
  try {
    const key = modelKey(target.provider, target.model);
    const [overrides, evidence, benchmark, scores] = await Promise.all([
      sources.overrides(), sources.store.get(key), sources.benchmark(), sources.scores(),
    ]);
    const resolved = resolveTier({ provider: target.provider, model: target.model, override: overrides[key], evidence, benchmark, scores });
    if (resolved.source === 'name' && sources.probe && probeable(target.provider) && !probing.has(key)) {
      probing.add(key);
      void probeAndRecord(target).catch(() => undefined).finally(() => probing.delete(key));
    }
    const style = editStyleFor(resolved);
    const profile = profileFor(resolved.tier);
    return { ...resolved, profile: style ? { ...profile, editStyle: style } : profile };
  } catch {
    return fallback();
  }
}
