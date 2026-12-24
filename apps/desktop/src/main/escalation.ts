import type { ModelProfile } from './model-tier';

/** Whether a stalled run of this profile should be escalated rather than just ended. */
export function shouldEscalateOnStall(profile: Pick<ModelProfile, 'escalateWhenStuck'>): boolean {
  return profile.escalateWhenStuck;
}

/**
 * The message shown when a smaller model stalls and a stronger one should take over. It must name a concrete next
 * action and never blame the model. `modelName` is the display name of the model that stalled.
 */
export function escalationNotice(modelName: string): string {
  const who = modelName.trim() || 'This model';
  return `${who} kept describing the next steps instead of carrying them out, so the task is unfinished. A stronger model is a better fit for this step: pick one from the model menu and send "continue", or hand the task to the Architect to plan and delegate it. Send "continue" to retry with the same model.`;
}

/** The model a run stalled on, and whether it ran on the person's own gateway (where a handoff costs nothing). */
export interface StallRecord {
  model: string;
  displayName: string;
  ownGateway: boolean;
}

export interface EscalationSettings {
  escalationModel: string | null;
  escalationAllowPaid: boolean;
}

/**
 * The model to hand a stalled run to (Y9), or null to leave it ended. Only a model the person named in Settings, never
 * the one that stalled, and only on the own gateway unless they allowed a paid one.
 */
export function escalationTarget(settings: EscalationSettings, stall: StallRecord): string | null {
  const model = settings.escalationModel?.trim();
  if (!model || model.toLowerCase() === stall.model.trim().toLowerCase()) return null;
  if (!stall.ownGateway && !settings.escalationAllowPaid) return null;
  return model;
}

const HANDOFF_TAIL_CHARS = 6_000;

/** What the stronger model is asked: the original task, what the first one last said, and to carry on from there. */
export function handoffPrompt(task: string, lastOutput: string, fromModel: string): string {
  const said = lastOutput.trim().slice(-HANDOFF_TAIL_CHARS);
  return [
    `${fromModel} started this task and stopped making progress: it kept describing the next steps instead of carrying them out. You are taking over.`,
    'The plan for this conversation shows what is done and what is left, and the files already hold its changes. Check them, then carry the work on yourself with your tools. Do not start again from scratch.',
    said ? `What ${fromModel} said last:\n${said}` : '',
    `The task:\n${task}`,
  ].filter(Boolean).join('\n\n').slice(0, 100_000);
}

/** The one line shown when a run is handed over (U11), with how to go back. */
export function handoffNotice(toModel: string, fromModel: string): string {
  return `Handed to ${toModel}: ${fromModel} stalled twice. To go back, choose ${fromModel} in the model menu before your next message.`;
}
