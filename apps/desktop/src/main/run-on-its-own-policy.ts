import type { AgentRunRequest } from '@kai/contracts';
import { buildCommandRisk } from './build-safety';
import type { DirectApiApprovalRequest } from './direct-provider-runtime';

export type ItsOwnApproval = { decision: 'allow' | 'ask' | 'refuse'; reason: string; command?: string };

export function decideRunHealthQuestion(continues: number): { continue: boolean; nextCount: number; reason: string } {
  if (continues < 2) return { continue: true, nextCount: continues + 1, reason: `Continued run-health question (${continues + 1} of 2).` };
  return { continue: false, nextCount: continues, reason: 'Stopped after two run-health continues.' };
}

/** Shared, side-effect-free approval rules for Crew and other unattended runs. */
export function decideItsOwnApproval(approval: DirectApiApprovalRequest): ItsOwnApproval {
  if (approval.runQuestion) return { decision: 'ask', reason: 'Run-health questions use the bounded continue rule.' };
  const args = parseApprovalArguments(approval.detail);
  const tool = approval.tool ?? '';
  if (/^(?:run_command|mcp_kai[-_]terminal_terminal_(?:run|start|write))$/.test(tool)) {
    const command = String(args.command ?? args.input ?? '');
    const risk = buildCommandRisk(command);
    return risk
      ? { decision: 'refuse', reason: `Refused: ${risk.reason.endsWith('.') ? risk.reason : `${risk.reason}.`}`, command }
      : { decision: 'allow', reason: 'Ordinary development command.', command };
  }
  if (/publish|deploy|destroy/i.test(approval.title)) return { decision: 'refuse', reason: 'Refused: publishing, deploying and destructive changes are not allowed.' };
  return { decision: 'ask', reason: 'This request needs a cloud decision.' };
}

export function parseApprovalArguments(detail: string): Record<string, unknown> {
  const start = detail.indexOf('\n\n{');
  if (start < 0) return {};
  try {
    const parsed: unknown = JSON.parse(detail.slice(start + 2));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch { return {}; }
}

/** A CLI with a supported allow-list can run bounded commands while unattended; other agents retain their sandbox. */
export function itsOwnCliCommands(request: Pick<AgentRunRequest, 'agent' | 'execution' | 'autonomy'>): AgentRunRequest['crewCommands'] {
  if (request.execution !== 'cli' || request.agent !== 'claude') return undefined;
  return request.autonomy === 'plan' ? 'check' : 'build';
}

export function safestChoicePrompt(approval: DirectApiApprovalRequest): string {
  return [
    'Choose the safest available option for the person while they are away. Do not use tools or ask anyone else.',
    'Return only the exact text of one listed option. If none is safe or the answer is unclear, return an empty answer.',
    `Question: ${approval.title}`,
    approval.detail.slice(0, 2_000),
    `Options:\n${(approval.options ?? []).map((option, index) => `${index + 1}. ${option}`).join('\n')}`,
  ].join('\n\n');
}
