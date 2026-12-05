import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { redactText } from '@kai/runtime';

export interface AgentExperience {
  schemaVersion: 1;
  id: string;
  createdAt: string;
  projectId: string;
  conversationId: string;
  request: string;
  response: string;
  agent: string;
  execution: 'cli' | 'api';
  /** Where the selected model ran. Older records without this field are reported as unknown. */
  modelHost?: 'local' | 'cloud' | 'unknown';
  model?: string;
  outcome: 'verified' | 'unverified' | 'failed' | 'cancelled';
  verification: Array<{ command?: string; passed: boolean | null; detail?: string }>;
  changes: Array<{ path: string; additions: number; removals: number; patch?: string }>;
  reviewedForTraining: boolean;
  /** How many recalled memories the run started with. Absent on older records and where KAI did not do the recall. */
  memoriesGiven?: number;
  /** This run has already been promoted to Brain memory or dismissed as a suggestion. */
  memorySuggestionReviewed?: boolean;
}

const CAP = 500;
const TEXT_CAP = 20_000;
const DIFF_CAP = 80_000;

/** Explicitly local, bounded, secret-redacted experience records. No hidden reasoning is collected. */
export class AgentExperienceStore {
  constructor(private readonly file: string) {}

  async list(): Promise<AgentExperience[]> {
    try {
      const rows = JSON.parse(await fs.readFile(this.file, 'utf8')) as unknown;
      return Array.isArray(rows) ? rows.filter(isExperience) : [];
    } catch { return []; }
  }

  async add(record: AgentExperience, retentionDays: number): Promise<void> {
    const cutoff = Date.now() - retentionDays * 86_400_000;
    const next = [...(await this.list()).filter((item) => Date.parse(item.createdAt) >= cutoff), record].slice(-CAP);
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    const temporary = `${this.file}.tmp`;
    await fs.writeFile(temporary, JSON.stringify(next), 'utf8');
    await fs.rename(temporary, this.file);
  }

  async clear(): Promise<void> { await fs.rm(this.file, { force: true }); }

  async markMemorySuggestionsReviewed(ids: readonly string[]): Promise<void> {
    const wanted = new Set(ids);
    if (!wanted.size) return;
    const next = (await this.list()).map((item) => wanted.has(item.id) ? { ...item, memorySuggestionReviewed: true } : item);
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    const temporary = `${this.file}.tmp`;
    await fs.writeFile(temporary, JSON.stringify(next), 'utf8');
    await fs.rename(temporary, this.file);
  }

  async exportReviewed(): Promise<string> {
    return (await this.list()).map((item) => JSON.stringify(item)).join('\n');
  }

  async learningReport(): Promise<string> {
    const rows = await this.list();
    const outcomes = countBy(rows, (row) => row.outcome);
    const hosts = countBy(rows, (row) => row.modelHost ?? 'unknown');
    const models = countBy(rows, (row) => row.model || `${row.agent} (default model)`);
    const verifiedRate = rows.length ? Math.round(((outcomes.verified ?? 0) / rows.length) * 100) : 0;
    const failedRate = rows.length ? Math.round(((outcomes.failed ?? 0) / rows.length) * 100) : 0;
    const withChecks = rows.filter((row) => row.verification.length > 0);
    const checkPassRate = withChecks.length
      ? Math.round((withChecks.filter((row) => row.verification.every((check) => check.passed === true)).length / withChecks.length) * 100)
      : null;
    const lines = [
      '# KAI model learning report',
      '',
      `Generated: ${new Date().toISOString()}`,
      `Runs captured: ${rows.length}`,
      '',
      '## Model host',
      '',
      `- Local: ${hosts.local ?? 0}`,
      `- Cloud: ${hosts.cloud ?? 0}`,
      `- Unknown (older or routed runs): ${hosts.unknown ?? 0}`,
      '',
      '## Outcomes',
      '',
      `- Verified: ${outcomes.verified ?? 0} (${verifiedRate}%)`,
      `- Unverified: ${outcomes.unverified ?? 0}`,
      `- Failed: ${outcomes.failed ?? 0} (${failedRate}%)`,
      `- Cancelled: ${outcomes.cancelled ?? 0}`,
      `- Runs with checks: ${withChecks.length}${checkPassRate === null ? '' : `; all-check pass rate ${checkPassRate}%`}`,
      '',
      '## Runs by model',
      '',
    ];
    for (const [model, count] of Object.entries(models).sort((left, right) => right[1] - left[1])) {
      const matching = rows.filter((row) => (row.model || `${row.agent} (default model)`) === model);
      const success = matching.filter((row) => row.outcome === 'verified').length;
      const failed = matching.filter((row) => row.outcome === 'failed').length;
      lines.push(`- ${model}: ${count} runs; ${success} verified; ${failed} failed`);
    }
    const measured = rows.filter((row) => row.memoriesGiven !== undefined);
    if (measured.length) {
      lines.push('', '## With and without recalled memories', '');
      for (const [label, matching] of [['With memories', measured.filter((row) => row.memoriesGiven! > 0)], ['Without', measured.filter((row) => row.memoriesGiven === 0)]] as const) {
        const local = matching.filter((row) => row.modelHost === 'local').length;
        lines.push(`- ${label}: ${matching.length} runs (${local} local); ${matching.filter((row) => row.outcome === 'verified').length} verified; ${matching.filter((row) => row.outcome === 'failed').length} failed`);
      }
    }
    if (!rows.length) lines.push('No run records yet. Enable capture in Settings → Data and diagnostics.');
    lines.push('', '## How to use this report', '',
      'Compare models only when they have enough runs and similar tasks. “Verified” means recorded checks passed; it does not prove the result is correct. Unknown host means KAI could not reliably tell whether the model ran locally or in the cloud.',
      '', 'This report contains aggregate counts only. Prompt text, responses, file paths and diffs are not included.');
    return lines.join('\n');
  }

  async trainingExamples(): Promise<string> {
    return (await this.list())
      .filter((row) => row.outcome === 'verified' && row.request.trim() && row.response.trim())
      .map((row) => JSON.stringify({ messages: [
        { role: 'user', content: row.request },
        { role: 'assistant', content: row.response },
      ] }))
      .join('\n');
  }
}

function countBy<T>(rows: readonly AgentExperience[], key: (row: AgentExperience) => string): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const row of rows) counts[key(row)] = (counts[key(row)] ?? 0) + 1;
  return counts;
}

function isExperience(value: unknown): value is AgentExperience {
  if (!value || typeof value !== 'object') return false;
  const row = value as Partial<AgentExperience>;
  return row.schemaVersion === 1 && typeof row.id === 'string' && typeof row.createdAt === 'string'
    && typeof row.request === 'string' && typeof row.response === 'string' && Array.isArray(row.changes);
}

export function makeAgentExperience(input: Omit<AgentExperience, 'request' | 'response' | 'changes'> & {
  request: string; response: string; changes: Array<{ path: string; additions: number; removals: number; patch?: string }>;
}, includeContent: boolean): AgentExperience {
  return {
    ...input,
    request: includeContent ? redactText(input.request).slice(0, TEXT_CAP) : '',
    response: includeContent ? redactText(input.response).slice(0, TEXT_CAP) : '',
    changes: input.changes.slice(0, 100).map((change) => ({
      path: redactText(change.path).slice(0, 500),
      additions: change.additions,
      removals: change.removals,
      ...(includeContent && change.patch ? { patch: redactText(change.patch).slice(0, DIFF_CAP) } : {}),
    })),
    verification: input.verification.slice(0, 100).map((item) => ({
      ...item,
      ...(item.command ? { command: redactText(item.command).slice(0, 1000) } : {}),
      ...(item.detail ? { detail: redactText(item.detail).slice(0, 2_000) } : {}),
    })),
  };
}
