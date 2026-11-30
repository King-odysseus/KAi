/** Terminal colour and cursor codes, which older conversations saved inside the check output KAI passed on. */
const TERMINAL_CODES = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;

/**
 * A message KAI sent to the agent by itself (the next step of an Auto run), as the one line the transcript shows and
 * the full words behind it. Shown as a message of its own it read as something the person had typed.
 */
export function kaiNote(text: string): { summary: string; detail: string } {
  const detail = text.replace(TERMINAL_CODES, '').trim();
  const check = /^The task is not finished: the check `([^`]+)` did not pass/.exec(detail)?.[1];
  const plan = /^Your plan still has (\d+) items? outstanding/.exec(detail)?.[1];
  // Plain words: the heading is not Markdown, so marks around the command would show.
  const summary = check ? `KAI sent the agent back: ${check} did not pass`
    : plan ? `KAI asked the agent to carry on: ${plan} plan ${plan === '1' ? 'item' : 'items'} left`
      : 'KAI gave the agent its next step';
  return { summary, detail };
}
