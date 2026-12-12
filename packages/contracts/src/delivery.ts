/**
 * What counts as a delivery task: the work is finished and the person wants it built, installed, packaged or launched
 * rather than changed. The Lead uses it to hand a delivery straight to a run; the Architect loop uses it to advance a
 * delivery step on the builder's own report instead of paying for a review of every command.
 */

export const DELIVERY_ACTION = /\b(?:commit|push|build|rebuild|package|install|reinstall|run|launch|start|deploy)\b/;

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
