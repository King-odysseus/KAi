import type { AgentRunRequest } from '@kai/contracts';
import { buildCommandRisk, itsOwnGitPermission } from './build-safety';
import type { DirectApiApprovalRequest } from './direct-provider-runtime';
import { MESSAGE_CONVERSATION_TOOL } from './history-tools';

export type ItsOwnApproval = { decision: 'allow' | 'ask' | 'refuse'; reason: string; command?: string };

/** What a run on its own may do with git, from the project's repository state: a commit in a repository, a push with a remote. */
export type ItsOwnPublishing = { commit?: boolean; push?: boolean };

export function decideRunHealthQuestion(continues: number): { continue: boolean; nextCount: number; reason: string } {
  if (continues < 2) return { continue: true, nextCount: continues + 1, reason: `Continued run-health question (${continues + 1} of 2).` };
  return { continue: false, nextCount: continues, reason: 'Stopped after two run-health continues.' };
}

/** Shared, side-effect-free approval rules for Crew and other unattended runs. */
export function decideItsOwnApproval(approval: DirectApiApprovalRequest, publishing: ItsOwnPublishing = {}): ItsOwnApproval {
  if (approval.runQuestion) return { decision: 'ask', reason: 'Run-health questions use the bounded continue rule.' };
  // The person's own rule asked to be asked, and a run on its own has no one to ask: the ask is refused, never answered.
  if (approval.rule) return { decision: 'refuse', reason: 'Refused: your project rule asks you before this, and the run is on its own.' };
  // A note lands in another conversation as a message from the person's side: only the person may approve one.
  if (approval.tool === MESSAGE_CONVERSATION_TOOL) return { decision: 'refuse', reason: 'Refused: a note to another conversation needs you, and the run is on its own.' };
  const args = parseApprovalArguments(approval.detail);
  const tool = approval.tool ?? '';
  if (/^(?:run_command|mcp_kai[-_](?:terminal_terminal_(?:run|start|write)|window_app_open))$/.test(tool)) {
    const command = String(args.command ?? args.input ?? '');
    const risk = buildCommandRisk(command);
    if (risk) {
      // A run on its own in a project it may publish to commits and pushes with the plain forms: the person turned
      // this on, so the commit the plan asks for is the run's to do, not a refusal that loops the round.
      const own = itsOwnGitPermission(command);
      if (own === 'commit' && publishing.commit) return { decision: 'allow', reason: 'The run on its own may commit in a project with a repository.', command };
      if (own === 'push' && publishing.push) return { decision: 'allow', reason: 'The run on its own may push in a project with a remote.', command };
      return { decision: 'refuse', reason: `Refused: ${risk.reason.endsWith('.') ? risk.reason : `${risk.reason}.`}`, command };
    }
    return { decision: 'allow', reason: 'Ordinary development command.', command };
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
