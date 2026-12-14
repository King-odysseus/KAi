import type { FollowUpSuggestion } from '@kai/contracts';

/**
 * A follow-up is work an agent noticed while doing its task but that does not belong in it: a bug elsewhere, a
 * refactor it should not start now, a next step someone else should pick up. Rather than lose the thought, the agent
 * ends its reply with one `FOLLOW_UP: <title> :: <prompt>` line per suggestion, and the runtime turns each into a
 * separate run the person can start later. The agent never spawns the work itself; it only proposes it.
 */
export const FOLLOW_UP_MAX = 3;

export type { FollowUpSuggestion };

const TITLE_MAX = 120;
const PROMPT_MAX = 1000;

/** Added to the end of an agent's prompt so it can suggest out-of-scope work as its own run. */
export function followUpInstruction(): string {
  return [
    '',
    '---',
    'While doing this task you may notice worthwhile work that is OUT OF SCOPE for it: a bug elsewhere, a follow-up, a refactor you should not start now. Do not do that work here, but you may suggest it as a separate run.',
    `At the very end of your reply, add at most ${FOLLOW_UP_MAX} lines, each EXACTLY in this shape:`,
    'FOLLOW_UP: <short title> :: <what the new run should do>',
    'Write NOTHING if there is no such work, and never use it for steps of the current task.',
  ].join('\n');
}

/** Reads every `FOLLOW_UP:` line of a run's output, tolerant of leading markdown, and keeps at most FOLLOW_UP_MAX. */
export function parseFollowUps(output: string): FollowUpSuggestion[] {
  const matches = [...output.matchAll(/^[ \t>*_`-]*FOLLOW_UP:[ \t]*([^\r\n]*)$/gim)];
  const kept: FollowUpSuggestion[] = [];
  const seen = new Set<string>();
  for (const match of matches) {
    const value = (match[1] ?? '').trim().replace(/[*_`]/g, '').trim();
    if (!value) continue;
    const separator = value.indexOf('::');
    const title = (separator === -1 ? value : value.slice(0, separator)).trim().slice(0, TITLE_MAX);
    if (!title) continue;
    const prompt = (separator === -1 ? title : value.slice(separator + 2).trim()).slice(0, PROMPT_MAX);
    const key = title.toLowerCase().replace(/\s+/g, ' ');
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push({ title, prompt });
    if (kept.length >= FOLLOW_UP_MAX) break;
  }
  return kept;
}