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
