/** A project name files its memory and heads its lists, so it is a name and not the first 80 letters of the goal. */
export function studioProjectName(state: { goal: string; idea: string }): string {
  const text = (state.goal.trim() || state.idea.trim()).split('\n')[0]!.trim();
  const named = text.replace(/^(?:(?:please\s+)?(?:build|create|make|design|develop)\s+(?:me\s+)?)?(?:(?:a|an|the)\s+)?/i, '').split(/[,.:;(]|\s[-–—]\s/)[0]!.trim() || text;
  const short = named.length <= 40 ? named : named.slice(0, 41).replace(/\s+\S*$/, '').slice(0, 40);
  return short ? short[0]!.toUpperCase() + short.slice(1) : 'Studio project';
}
