import type { ConversationRecord, LeadCycle, RoleTarget } from '@kai/contracts';
import { leadOpenQuestion, leadTaskFromReply } from './lead-model-selection';
import { parseLeadIdeaProposal } from './lead-idea-proposal';
import { taskGoal } from './lead-completion';
import { taskWithSeeItRule } from './see-it-rule';

export type LeadHandoffMode = 'discuss' | 'ask' | 'auto';
export const leadHandoffMode = (record: ConversationRecord | null): LeadHandoffMode => record?.leadHandoffMode ?? 'ask';

const DELIVERY_ACTION = /\b(?:commit|push|build|rebuild|package|install|reinstall|run|launch|start|deploy)\b/;
const DELIVERY_DISCUSSION = /\b(?:explain|how\s+to|how\s+do|how\s+can|what\s+is|what\s+does|why|tutorial|guide|meaning|difference|tell\s+me|show\s+me)\b/;
const DELIVERY_CHANGE = /\b(?:fix|edit|change|add|implement|refactor|create|write|update|modify|remove|delete|rename|rewrite|replace|move|insert|wire|hook|scaffold|configure|patch|integrate|migrate|enable|disable|adjust|tweak|make)\b/;
const DELIVERY_SOURCE = /\b(?:page|pages|screen|screens|component|components|feature|features|form|forms|button|buttons|view|views|module|modules|endpoint|endpoints|api|apis|function|functions|class|classes|style|styles|layout|layouts|route|routes|database|schema|migration|migrations|validation|tests?)\b/;

/**
 * True only for a direct delivery instruction such as "commit and push".
 * Questions, explanations and anything that asks for a source change stay discussion.
 */
export function directDeliveryInstruction(userText: string): boolean {
  const text = userText.trim().toLowerCase();
  if (!text || text.includes('?')) return false;
  if (DELIVERY_DISCUSSION.test(text) || DELIVERY_CHANGE.test(text) || DELIVERY_SOURCE.test(text)) return false;
  return DELIVERY_ACTION.test(text);
}

const TASK_CHANGE = /\b(?:add|edit|change|modify|alter|update|create|write|remove|delete|rename|refactor|implement|fix|rewrite|replace|move|insert|wire|hook|scaffold|configure|patch|integrate|migrate|enable|disable|adjust|tweak|make|rework|tighten|increase|decrease|reduce)\b/;
const TASK_PATH = /\b[\w.-]+(?:\/[\w.-]+)*\.(?:tsx?|jsx?|mjs|cjs|css|scss|sass|less|html|json|md|mdx|ya?ml|toml|py|rb|go|rs|java|kt|swift|php|sql|sh|ps1|vue|svelte)\b/i;
// "Build the app" delivers; "build the login page" is source work.
const TASK_BUILD_SOURCE = /\b(?:build|rebuild|design|scaffold|generate|style|render)\b[^.\n]*\b(?:page|pages|screen|screens|component|components|feature|features|form|forms|button|buttons|view|views|module|modules|endpoint|endpoints|api|apis|route|routes|layout|layouts|style|styles|test|tests)\b/;
const TASK_NO_CHANGE = [
  /\b(?:do\s+not|don't|never)\s+(?:edit|change|modify|touch|alter|write|create|add|remove|delete|rename|refactor|update|implement|fix|replace|move)[^.\n]*/gi,
  /\bwithout\s+(?:editing|changing|modifying|touching|altering|writing|creating|adding|removing|deleting|renaming|refactoring|updating|implementing|fixing|replacing|moving)[^.\n]*/gi,
  /\bno\s+(?:source\s+|code\s+)?changes?\b[^.\n]*/gi,
];

/** True when the task only delivers: it runs a delivery action and changes no source. */
export function deliveryOnlyTask(taskText: string): boolean {
  let text = taskText.toLowerCase();
  if (!text.trim()) return false;
  for (const clause of TASK_NO_CHANGE) text = text.replace(clause, ' ');
  if (!DELIVERY_ACTION.test(text)) return false;
  return !TASK_PATH.test(text) && !TASK_CHANGE.test(text) && !TASK_BUILD_SOURCE.test(text);
}

/** The task KAI may start without a second approval: a direct delivery instruction whose only task delivers. */
export function deliveryHandoffTask(record: ConversationRecord, turnId: string): string | null {
  if (leadHandoffMode(record) !== 'ask') return null;
  if (record.leadRecoveryTurnIds?.includes(turnId) || record.leadGeneratedTurns?.some((turn) => turn.id === turnId)) return null;
  const task = runnableLeadTask(record, turnId);
  if (!task || !deliveryOnlyTask(task)) return null;
  const index = record.turns.findIndex((turn) => turn.id === turnId);
  for (let at = index - 1; at >= 0; at--) {
    const turn = record.turns[at];
    if (turn?.role === 'user') return directDeliveryInstruction(turn.text) ? task : null;
  }
  return null;
}

export function leadHandoffInstructions(mode: LeadHandoffMode): string {
  return `\nHandoff setting: ${mode === 'auto' ? 'Auto handoff: KAI may start Builder after a new completed, agreed task.' : mode === 'ask' ? 'Ask first: the user must approve the exact task before KAI starts Builder.' : 'Discuss only: tasks can be manually copied to the Builder draft.'} This never grants you editing or command permissions. Only produce a Builder task for a change the user requested or agreed to; suggestions, unanswered questions and conflicting decisions must stay discussion. A direct instruction from the user is agreement: write the task in that reply, and ask a question only when a missing decision would change the task. If you ask anything in a reply, end it with BUILDER TASK: None and write the task only after the answer. Idea proposals require their separate approval in every mode. Builder uses its own model and access settings.`;
}

/** Automatic delivery requires a complete, unambiguous task, never a partial stream or idea approval. */
export function runnableLeadTask(record: ConversationRecord, turnId: string): string | null {
  const turn = record.turns.find((item) => item.id === turnId);
  if (!turn || turn.role !== 'assistant' || turn.awaitingAnswer || /^LEAD EDIT:/m.test(turn.text) || /LEAD_IDEA_PROPOSAL/.test(turn.text) || parseLeadIdeaProposal(turn.text)) return null;
  // A question still open means the task is not agreed, whatever else the reply says.
  if (leadOpenQuestion(turn.text)) return null;
  if ((turn.text.match(/^\s*BUILDER TASK:\s*$/gm) ?? []).length !== 1 || !/^\s*END BUILDER TASK\s*$/m.test(turn.text)) return null;
  const task = leadTaskFromReply(turn.text);
  if (!task || /END BUILDER TASK/.test(task)) return null;
  let fence: string | null = null;
  for (const line of task.split('\n')) {
    const delimiter = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (!delimiter) continue;
    if (!fence) fence = delimiter;
    else if (delimiter[0] === fence[0] && delimiter.length >= fence.length) fence = null;
  }
  return fence ? null : task;
}

/**
 * Whether a Lead task may go into this conversation: an empty one, or one this Lead was already using. Anything else
 * would carry its history and its unfinished plan into the new task.
 */
export function builderForLead(builder: Pick<ConversationRecord, 'turns' | 'leadHandoffs'>, leadId: string): boolean {
  return builder.turns.length === 0 || builder.leadHandoffs?.at(-1)?.leadConversationId === leadId;
}

/** The turn a Builder task is shown under: the reply that wrote it, else the last turn there was when it was sent. */
export function handoffAnchor(turns: ReadonlyArray<{ id: string; createdAt: string }>, handoff: { sourceTurnId?: string; createdAt: string }): string | undefined {
  if (handoff.sourceTurnId && turns.some((turn) => turn.id === handoff.sourceTurnId)) return handoff.sourceTurnId;
  return ([...turns].reverse().find((turn) => turn.createdAt <= handoff.createdAt) ?? turns.at(-1))?.id;
}

export interface LeadDeliveryPort {
  builderTarget?: RoleTarget;
  loadLead(): Promise<ConversationRecord>;
  assertCurrent(): void;
  getBuilder(): Promise<ConversationRecord>;
  save(record: ConversationRecord): Promise<ConversationRecord>;
  start(builder: ConversationRecord, task: string): Promise<void>;
  id(): string;
  now(): string;
}

/** Called from a completed Lead request or an explicit approval, never from mounting saved history. */
export async function dispatchLeadTask(turnId: string, automatic: boolean, port: LeadDeliveryPort, cycle?: LeadCycle): Promise<void> {
  const lead = await port.loadLead();
  port.assertCurrent();
  if (lead.origin?.kind !== 'lead' || !lead.projectId) throw new Error('Open the originating Lead chat before sending this task.');
  const mode = leadHandoffMode(lead);
  // A direct delivery instruction already carries approval in Ask mode; a source change still waits.
  const delivery = deliveryHandoffTask(lead, turnId);
  if (mode === 'discuss' || (automatic && mode !== 'auto' && !delivery)) throw new Error('Automatic handoff is off. The task remains in the Lead chat.');
  if (lead.leadDispatchedTurnIds?.includes(turnId)) throw new Error('This task was already sent. Open its linked Builder to review or retry it.');
  if (automatic && lead.turns.at(-1)?.id !== turnId) throw new Error('Only the newly completed Lead reply can be handed off automatically.');
  if (automatic && lead.leadRecoveryTurnIds?.includes(turnId)) throw new Error('Review and approve this recovery task before starting Builder. The blocked task remains open.');
  const task = delivery ?? runnableLeadTask(lead, turnId);
  if (!task) throw new Error('Ask the Lead for one complete Builder task before starting work. Idea proposals still need approval.');
  const sentTask = taskWithSeeItRule(task);
  const builder = await port.getBuilder();
  port.assertCurrent();
  if (builder.projectId !== lead.projectId || builder.origin?.kind === 'lead' || builder.guidedBuild?.enabled || builder.sideOf || builder.origin?.kind === 'crew') throw new Error('Choose a development Builder conversation in this project.');
  if (automatic && builder.leadHandoffs?.some((item) => item.completion?.state === 'passed' && item.leadConversationId === lead.id && taskGoal(item.task) === taskGoal(task))) throw new Error('This task already passed review. Reconcile the existing plan before repeating completed work.');
  // Recheck permission and session after waiting, before recording or starting work.
  const current = await port.loadLead();
  port.assertCurrent();
  const unchanged = delivery ? deliveryHandoffTask(current, turnId) === task : runnableLeadTask(current, turnId) === task;
  if (current.id !== lead.id || current.projectId !== lead.projectId || leadHandoffMode(current) !== mode || current.leadDispatchedTurnIds?.includes(turnId) || automatic && current.leadRecoveryTurnIds?.includes(turnId) || !unchanged) throw new Error('The Lead chat or task changed. Review it again before starting Builder.');
  const linked = await port.save({ ...builder, leadHandoffs: [...(builder.leadHandoffs ?? []), { id: port.id(), leadConversationId: lead.id, sourceTurnId: turnId, delivery: 'run', task: sentTask, createdAt: port.now(), userTurnCount: builder.turns.length, ...(cycle ? { cycle } : {}), ...(port.builderTarget ? { builderTarget: port.builderTarget } : {}) }] });
  port.assertCurrent();
  const latest = await port.loadLead();
  port.assertCurrent();
  const stillUnchanged = delivery ? deliveryHandoffTask(latest, turnId) === task : runnableLeadTask(latest, turnId) === task;
  if (latest.id !== current.id || latest.leadDispatchedTurnIds?.includes(turnId) || leadHandoffMode(latest) !== mode || latest.turns.at(-1)?.id !== current.turns.at(-1)?.id || !stillUnchanged) throw new Error('The Lead chat changed before Builder started. Review the task again.');
  await port.save({ ...latest, leadDispatchedTurnIds: [...(latest.leadDispatchedTurnIds ?? []), turnId] });
  port.assertCurrent();
  // Say it as it starts, so the line is in the chat even while Builder is still working.
  if (delivery) {
    try {
      const noted = await port.loadLead();
      await port.save({ ...noted, turns: [...noted.turns, { id: port.id(), role: 'assistant', text: 'Starting Builder in Ask mode because you asked for delivery and this task only delivers.', createdAt: port.now() }] });
    } catch {
      // A missing note must not stop the approved task.
    }
  }
  await port.start(linked, sentTask);
}
