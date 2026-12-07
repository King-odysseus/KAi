/**
 * The text each user turn was sent with, kept so that the next run in the conversation sends it again exactly as it was.
 *
 * A turn is saved as the person wrote it, but it is sent with what the run added to it: the plan in progress, the
 * instructions for a step. The next run used to send the saved text instead, so the task message near the top of the
 * prompt was a different message from one step to the next, and the gateway read everything after it again. This
 * holds what was sent, in memory only, for the turns of conversations on the person's own model.
 */
const MAX_CONVERSATIONS = 100;
const MAX_TURNS_PER_CONVERSATION = 80;
const sent = new Map<string, Map<number, string>>();

/** Remembers the text turn `index` of this conversation was sent with. */
export function rememberSentTurn(conversationId: string, index: number, text: string): void {
  let turns = sent.get(conversationId);
  if (!turns) {
    turns = new Map();
    sent.set(conversationId, turns);
    if (sent.size > MAX_CONVERSATIONS) sent.delete(sent.keys().next().value as string);
  }
  turns.delete(index);
  turns.set(index, text);
  if (turns.size > MAX_TURNS_PER_CONVERSATION) turns.delete(turns.keys().next().value as number);
}

/** The text turn `index` was sent with, or undefined when it was not sent from this run of KAI. */
export function sentTurnText(conversationId: string, index: number): string | undefined {
  return sent.get(conversationId)?.get(index);
}

/** For tests. */
export function forgetSentTurns(): void {
  sent.clear();
}
