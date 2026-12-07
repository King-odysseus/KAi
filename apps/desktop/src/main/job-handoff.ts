/**
 * The handoff of a long job on the person's own gateway.
 *
 * Such a model writes more slowly the longer the prompt is (26 tokens a second at 20-40k tokens, 16 at 120-140k), so a
 * job that has grown past a set size is finished off in a note and carried on as a fresh job that starts from it. The
 * fresh job has the same system message and the same tool list; only what follows them is new, so the gateway reads a
 * short prompt once instead of a long one on every step.
 */

/** Steps a job must make after a handoff before it can be handed off again. */
export const MIN_ROUNDS_BETWEEN_HANDOFFS = 3;

/** What the model is asked, once the step it was in has finished. It answers in words and calls no tool. */
export const HANDOFF_REQUEST = [
  'Stop here. Do not call any tool. Write a handoff note for the next worker, who continues this job from your note alone and cannot see anything above it.',
  'Use exactly these headings, short and concrete:',
  'Goal: what the task asks for, in your own words, with any rule or limit that applies.',
  'Done: what is finished and checked, and how it was checked.',
  'Left: what remains, in order.',
  'Files changed: each path, and what changed in it.',
  'Open problems: anything failing, refused or unclear, with the exact error.',
  'Next step: the one next action to take, exactly (the file to open or the command to run).',
].join('\n');

/** Whether a job's last request was big enough, and the job far enough on, to hand it off now. */
export function handoffDue(options: { limit: number; promptTokens: number; round: number; lastHandoffRound: number | undefined }): boolean {
  if (options.limit <= 0 || options.promptTokens < options.limit) return false;
  return options.lastHandoffRound === undefined || options.round - options.lastHandoffRound >= MIN_ROUNDS_BETWEEN_HANDOFFS;
}

/** The first message of the fresh job: the note, and the start of the task as it was first given. */
export function handoffMessage(task: string, note: string): string {
  const given = task.trim().length > 6_000 ? `${task.trim().slice(0, 6_000)}\n[cut here]` : task.trim();
  return [
    'This job was handed off to you because the one before it had grown long. Its note follows; the work so far is in the project files, so read what you need from there rather than starting again.',
    '',
    '[Handoff note]',
    note.trim(),
    '',
    '[The task as it was first given]',
    given,
    '',
    'Continue from the "Next step" above. Do not repeat what is done. Run the remaining commands and edits yourself with your tools, and give the final answer only when the task is done.',
  ].join('\n');
}

/** The text a streamed chat reply says, without any tool calls. */
export async function readStreamedText(response: Response): Promise<string> {
  const body = response.body;
  if (!body) return '';
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let pending = '';
  let text = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    pending += decoder.decode(value, { stream: true });
    let end = pending.indexOf('\n');
    while (end >= 0) {
      const line = pending.slice(0, end).trim();
      pending = pending.slice(end + 1);
      end = pending.indexOf('\n');
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (!data || data === '[DONE]') continue;
      try {
        const delta = (JSON.parse(data) as { choices?: Array<{ delta?: { content?: unknown } }> }).choices?.[0]?.delta?.content;
        if (typeof delta === 'string') text += delta;
      } catch { /* a partial or non-JSON line carries no text */ }
    }
  }
  return text;
}
