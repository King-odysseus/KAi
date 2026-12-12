/**
 * Whether a task is about the visible interface. UI work gets the shared browser tools: the model can open the app
 * it changed and look at what it did, the way the person watching will. The words stay on things a person can see,
 * so code work with nothing on screen (a parser, a query, a retry) does not bring in a browser it cannot use.
 */

/** A file the work shows up in: a component, a style sheet, or a page. */
export const UI_FILE = /\b[\w./-]+\.(?:tsx|jsx|vue|svelte|astro|css|scss|sass|less|html)\b/i;

/** Words a task uses for the things a person sees on screen. */
export const UI_WORDS = /\b(?:pop-?ups?|popovers?|tooltips?|dropdowns?|menus?|modals?|dialogs?|drawers?|sidebars?|navbars?|toolbars?|footers?|buttons?|icons?|composers?|panels?|cards?|pages?|screens?|layouts?|align(?:s|ed|ing|ment)?|spacings?|paddings?|margins?|colou?rs?|themes?|fonts?|styling|css|responsive|mobile\s+views?|dark\s+mode|light\s+mode|hover(?:s|ing)?|animations?|front\s?-?ends?|ux|ui|web\s?pages?|websites?|localhost|browsers?|playwright|e2e|screenshots?|top\s+(?:right|left)|bottom\s+(?:right|left))\b/i;

/** True when the task names a UI file or talks about the visible interface. */
export function isUiWork(text: string): boolean {
  return UI_FILE.test(text) || UI_WORDS.test(text);
}

/** The part of the text that says it is UI work, or undefined when nothing does. */
export function uiWorkMatch(text: string): string | undefined {
  return UI_FILE.exec(text)?.[0] ?? UI_WORDS.exec(text)?.[0];
}