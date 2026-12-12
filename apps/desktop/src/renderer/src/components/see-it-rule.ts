/**
 * The see-it rule for Learn & Code. The shared rule lives in the main process, but the renderer's TypeScript project
 * cannot import across that project boundary, so the pure text is copied here. Keep the wording identical to
 * apps/desktop/src/main/see-it.ts and apps/desktop/src/main/ui-intent.ts.
 */

/** A file the work shows up in: a component, a style sheet, or a page. */
const UI_FILE = /\b[\w./-]+\.(?:tsx|jsx|vue|svelte|astro|css|scss|sass|less|html)\b/i;

/** Words a task uses for the things a person sees on screen. */
const UI_WORDS = /\b(?:pop-?ups?|popovers?|tooltips?|dropdowns?|menus?|modals?|dialogs?|drawers?|sidebars?|navbars?|toolbars?|footers?|buttons?|icons?|composers?|panels?|cards?|pages?|screens?|layouts?|align(?:s|ed|ing|ment)?|spacings?|paddings?|margins?|colou?rs?|themes?|fonts?|styling|css|responsive|mobile\s+views?|dark\s+mode|light\s+mode|hover(?:s|ing)?|animations?|front\s?-?ends?|ux|ui|web\s?pages?|websites?|localhost|browsers?|playwright|e2e|screenshots?|top\s+(?:right|left)|bottom\s+(?:right|left))\b/i;

/** True when the task names a UI file or talks about the visible interface. */
function isUiWork(text: string): boolean {
  return UI_FILE.test(text) || UI_WORDS.test(text);
}

/** What the rule is written for: a desktop app has a native window the browser cannot show. */
type ProjectKind = 'web' | 'desktop';

/** The words that say the project is a desktop app. A pure guess from the task's own words. */
const DESKTOP_HINT = /\b(?:electron|tauri|src-tauri)\b/i;

/** The kind of project the text describes: Electron or Tauri when it names them, web otherwise. */
function projectKindOf(text: string): ProjectKind {
  return DESKTOP_HINT.test(text) ? 'desktop' : 'web';
}

/**
 * The rule the builder follows for UI work, kept to a few lines: start or reuse the project's own dev server, open
 * the page in the shared browser, look at where the change lives, and end the report with SEEN: or NOT SEEN:.
 */
function seeItRule(projectKind: ProjectKind = 'web'): string {
  return [
    'This task is UI work, so see it before saying it is done.',
    'Start the project\'s dev server, or reuse one that is already running: project_servers lists the servers running from this project, stop_project_server stops one that is broken, and you never stop a program outside the project.',
    'Open the page in the shared browser: browser_navigate to the localhost URL, then browser_snapshot, and browser_take_screenshot when the change is about position, size or colour. Click through to where the change lives if it is behind a menu, and check it looks the way the task asked.',
    ...(projectKind === 'desktop' ? ['This is a desktop app (Electron or Tauri): open its web frontend from its dev server in the browser the same way. If the change can only be seen in the native window, say that plainly on the NOT SEEN: line instead of claiming you saw it.'] : []),
    'End your report with a line starting "SEEN:" saying what you saw in the browser (the URL and what is where), or "NOT SEEN:" with the reason.',
  ].join('\n');
}

/** The builder rule for this text, or an empty string when it is not UI work. */
export function seeItRuleFor(text: string): string {
  return isUiWork(text) ? seeItRule(projectKindOf(text)) : '';
}

/** The correction the Architect gives when a UI change was not seen: sent back once, with the reason asked for. */
const SEEN_CORRECTION = 'Open the change in the browser and look at it, then report what you saw on a SEEN: line.';

/**
 * What the Architect is told about UI work: the report must carry a SEEN: line or an honest NOT SEEN: reason, and a
 * UI change with neither goes back once with SEEN_CORRECTION. An honest NOT SEEN with a real reason can be approved
 * on the code and the checks, so the rule never blocks a run forever.
 */
export const SEEN_REVIEW_RULE = 'This task changes the visible interface, so the builder\'s report must carry a "SEEN:" line saying what it saw in the browser (the URL and what is where), or a "NOT SEEN:" line with a real reason, such as no dev server being possible or the change living only in the native window. A UI change with neither goes back once, with this correction: "' + SEEN_CORRECTION + '". An honest "NOT SEEN:" with a real reason can be approved on the code and the checks; never send the work back twice for the same missing line.';

/** The first line of the builder rule, used to find it in a saved task. */
const SEE_IT_START = 'This task is UI work, so see it before saying it is done.';

/** The task as sent to Builder: the same task, plus the builder rule when it is UI work. */
export function taskWithSeeItRule(task: string): string {
  const plain = taskWithoutSeeItRule(task);
  const rule = seeItRuleFor(plain);
  return rule ? `${plain}\n\n${rule}` : task;
}

/** A saved task without an appended rule, so UI checks read the task's own words. */
export function taskWithoutSeeItRule(task: string): string {
  const at = task.lastIndexOf(`\n\n${SEE_IT_START}`);
  return at < 0 ? task : task.slice(0, at);
}

/** True when a saved task's own words describe UI work. */
export function isUiTaskText(task: string): boolean {
  return isUiWork(taskWithoutSeeItRule(task));
}
