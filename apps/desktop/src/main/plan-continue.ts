import { openPlanItems, type AgentRunRequest, type ConversationRecord, type Plan } from '@kai/contracts';
import type { AutomationOutcome } from './automation';
import { isPublishStep } from './publishing-state';

/**
 * A command-line agent ends its turn when it decides to, often with most of its own plan unfinished. In a normal chat
 * KAI sends it back to carry on. API runs are not handled here: they are nudged inside the run itself.
 */

/** Turns in a row that neither closed a step nor changed anything before KAI stops asking. */
const STALLS = 2;
/** After this many continuations the person is asked, rather than the allowance being spent unwatched. */
export const CHECK_IN_AFTER = 12;
/** Calls that only look. Anything else that succeeded counts as the turn having got somewhere. */
const LOOKS_ONLY = /read|list|get|find|search|inspect|screenshot|snapshot|status|plan|brain|recall|session|outline|view|wait|watch|run_command|terminal_(?:run|start|read|list)/i;

export interface PlanContinuePorts {
  conversation(): Promise<ConversationRecord | null>;
  plan(): Promise<Plan | null>;
  run(request: AgentRunRequest): Promise<AutomationOutcome>;
  cancelled(): boolean;
  note(text: string): Promise<void>;
}

export const continuePrompt = (open: readonly string[]): string => [
  'Carry on: your recorded plan is not finished.',
  ...open.slice(0, 20).map((text) => `- ${text}`),
  'Continue from where you left off now. Do not repeat finished work, and do not stop to report while steps remain. If one step covers many items, such as many screens, record each item as its own step with update_plan first. If you cannot continue or need the person, say why and ask.',
].join('\n');

const openSteps = (plan: Plan | null): string[] => openPlanItems(plan).map((item) => item.text).filter((text) => !isPublishStep(text));

const mayContinue = (outcome: AutomationOutcome, conversation: ConversationRecord | null): boolean =>
  outcome.result.status === 'completed' && !outcome.result.cancelled && !outcome.result.error && !outcome.result.signInRequired
  && !([...(conversation?.turns ?? [])].reverse().find((turn) => turn.role === 'assistant')?.awaitingAnswer);

export function continuesPlan(request: AgentRunRequest, conversation: ConversationRecord): boolean {
  return request.execution === 'cli' && request.autonomy !== 'plan' && !request.splitRole
    && !conversation.guidedBuild?.enabled
    && !['autopilot', 'build', 'crew', 'lead'].includes(conversation.origin?.kind ?? '');
}

export async function continuePlan(ports: PlanContinuePorts, request: AgentRunRequest, first: AutomationOutcome, since: string): Promise<AutomationOutcome> {
  let outcome = first;
  let plan = await ports.plan();
  // Only a plan this run wrote or updated: an old one must not come back to life after an unrelated question.
  if (!plan || plan.updatedAt < since) return outcome;
  let open = openSteps(plan);
  let stalls = 0;
  for (let round = 0; open.length > 0 && !ports.cancelled() && mayContinue(outcome, await ports.conversation()); round += 1) {
    if (stalls >= STALLS) {
      await ports.note(`Stopped: the last ${STALLS} turns finished no plan step and changed nothing. Still open: ${open.slice(0, 5).join('; ')}.`);
      break;
    }
    if (round >= CHECK_IN_AFTER) {
      await ports.note(`KAI sent the work back ${CHECK_IN_AFTER} times and ${open.length} step${open.length === 1 ? ' is' : 's are'} still open. Send "continue" to carry on.`);
      break;
    }
    const startedAt = new Date().toISOString();
    const { clientMessageId: _id, contextChips: _chips, displayText: _text, ...rest } = request;
    outcome = await ports.run({ ...rest, prompt: continuePrompt(open), displaySource: 'kai' });
    plan = await ports.plan();
    const conversation = await ports.conversation();
    const changed = [...(conversation?.turns ?? [])].reverse().find((turn) => turn.role === 'user')?.fileChanges?.length
      || (conversation?.events ?? []).some((event) => event.timestamp >= startedAt && event.type === 'tool.call' && event.status === 'completed' && !LOOKS_ONLY.test(event.name));
    const left = openSteps(plan);
    stalls = left.length < open.length || changed ? 0 : stalls + 1;
    open = left;
  }
  return outcome;
}
