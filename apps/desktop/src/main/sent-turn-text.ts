import * as fs from 'node:fs';
import * as path from 'node:path';

/**
 * The text each user turn was sent with, kept so that the next run in the conversation sends it again exactly as it was.
 *
 * A turn is saved as the person wrote it, but it is sent with what the run added to it: the plan in progress, the
 * instructions for a step. The next run used to send the saved text instead, so the task message near the top of the
 * prompt was a different message from one step to the next, and the gateway read everything after it again. This
 * holds what was sent for the turns of conversations on the person's own model, and, once a folder is configured, keeps
 * it on disk so a restart of KAI does not lose it.
 */
const MAX_CONVERSATIONS = 100;
const MAX_TURNS_PER_CONVERSATION = 80;
const sent = new Map<string, Map<number, string>>();
let folder: string | undefined;

/** Where the sent texts are kept between runs of KAI. Without it they are kept in memory only. */
export function configureSentTurns(directory: string | undefined): void {
  folder = directory;
}

function fileFor(conversationId: string): string | undefined {
  return folder ? path.join(folder, `${conversationId.replace(/[^\w.-]/g, '_')}.json`) : undefined;
}

function load(conversationId: string): Map<number, string> | undefined {
  const file = fileFor(conversationId);
  if (!file) return undefined;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Array<[number, string]>;
    return new Map(parsed.filter((entry) => Array.isArray(entry) && typeof entry[0] === 'number' && typeof entry[1] === 'string'));
  } catch {
    return undefined;
  }
}

function save(conversationId: string, turns: Map<number, string>): void {
  const file = fileFor(conversationId);
  if (!file || !folder) return;
  try {
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(file, JSON.stringify([...turns]), 'utf8');
  } catch { /* Losing the copy on disk only costs a re-read after a restart. */ }
}

function turnsOf(conversationId: string): Map<number, string> | undefined {
  let turns = sent.get(conversationId);
  if (!turns) {
    turns = load(conversationId);
    if (turns) {
      sent.set(conversationId, turns);
      if (sent.size > MAX_CONVERSATIONS) sent.delete(sent.keys().next().value as string);
    }
  }
  return turns;
}

/** Remembers the text turn `index` of this conversation was sent with. */
export function rememberSentTurn(conversationId: string, index: number, text: string): void {
  let turns = turnsOf(conversationId);
  if (!turns) {
    turns = new Map();
    sent.set(conversationId, turns);
    if (sent.size > MAX_CONVERSATIONS) sent.delete(sent.keys().next().value as string);
  }
  // The latest send is what the model's server holds, so it replaces an earlier send of the same turn.
  turns.delete(index);
  turns.set(index, text);
  if (turns.size > MAX_TURNS_PER_CONVERSATION) turns.delete(turns.keys().next().value as number);
  save(conversationId, turns);
}

/** The text turn `index` was sent with, or undefined when it was never sent from this KAI. */
export function sentTurnText(conversationId: string, index: number, saved?: string): string | undefined {
  const text = turnsOf(conversationId)?.get(index);
  // Turns can be removed and written again at the same place; a remembered text that does not contain the turn now
  // saved there belongs to a turn that is gone.
  return text !== undefined && (saved === undefined || text.includes(saved)) ? text : undefined;
}

/** For tests: forgets what is held in memory (not what is on disk). */
export function forgetSentTurns(): void {
  sent.clear();
}
