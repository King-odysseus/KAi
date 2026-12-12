/**
 * "See it before saying it is done." When a task changes the visible interface, the builder opens the change in the
 * shared browser, looks at it, and ends its report with a SEEN: or NOT SEEN: line. The Architect's review holds the
 * work to that line. Pure text only: no I/O and no models, so every piece of it can be tested on its own.
 */

import { isUiWork } from './ui-intent';

/** What the rule is written for: a desktop app has a native window the browser cannot show. */
export type ProjectKind = 'web' | 'desktop';

/** The words that say the project is a desktop app. A pure guess from the task's own words. */
const DESKTOP_HINT = /\b(?:electron|tauri|src-tauri)\b/i;

/** The kind of project the text describes: Electron or Tauri when it names them, web otherwise. */
export function projectKindOf(text: string): ProjectKind {
  return DESKTOP_HINT.test(text) ? 'desktop' : 'web';
}

/**
 * The rule the builder follows for UI work, kept to a few lines: start or reuse the project's own dev server, open
 * the page in the shared browser, look at where the change lives, and end the report with SEEN: or NOT SEEN:.
 */
export function seeItRule(projectKind: ProjectKind = 'web'): string {
  return [
    'This task is UI work, so see it before saying it is done.',
    'Start the project\'s dev server, or reuse one that is already running: project_servers lists the servers running from this project, stop_project_server stops one that is broken, and you never stop a program outside the project.',
    'Open the page in the shared browser: browser_navigate to the localhost URL, then browser_snapshot, and browser_take_screenshot when the change is about position, size or colour. Click through to where the change lives if it is behind a menu, and check it looks the way the task asked.',
    ...(projectKind === 'desktop' ? ['This is a desktop app (Electron or Tauri): open its web frontend from its dev server in the browser the same way. If the change can only be seen in the native window, say that plainly on the NOT SEEN: line instead of claiming you saw it.'] : []),
    'End your report with a line starting "SEEN:" saying what you saw in the browser (the URL and what is where), or "NOT SEEN:" with the reason.',
  ].join('\n');
}

/** The task's words and the brief's own words, for the UI and desktop checks below. */
export interface UiBriefLike {
  goal?: string;
  steps?: readonly string[];
  files?: readonly string[];
}

/** True when the task or the brief names the visible interface: work that must be seen before it is called done. */
export function isUiTask(task: string, brief?: UiBriefLike | null): boolean {
  if (isUiWork(task)) return true;
  if (!brief) return false;
  return isUiWork(brief.goal ?? '')
    || (brief.steps ?? []).some((step) => isUiWork(step))
    || (brief.files ?? []).some((file) => isUiWork(file));
}

/** The see-it rule for the work the task and brief describe, or an empty string when the work is not UI work. */
export function seeItFor(task: string, brief?: UiBriefLike | null): string {
  if (!isUiTask(task, brief)) return '';
  return seeItRule(projectKindOf(`${task}\n${brief?.goal ?? ''}\n${(brief?.steps ?? []).join('\n')}\n${(brief?.files ?? []).join('\n')}`));
}

/** The correction the Architect gives when a UI change was not seen: sent back once, with the reason asked for. */
export const SEEN_CORRECTION = 'Open the change in the browser and look at it, then report what you saw on a SEEN: line.';

/**
 * What the Architect is told about UI work: the report must carry a SEEN: line or an honest NOT SEEN: reason, and a
 * UI change with neither goes back once with SEEN_CORRECTION. An honest NOT SEEN with a real reason can be approved
 * on the code and the checks, so the rule never blocks a run forever.
 */
export const SEEN_REVIEW_RULE = 'This task changes the visible interface, so the builder\'s report must carry a "SEEN:" line saying what it saw in the browser (the URL and what is where), or a "NOT SEEN:" line with a real reason, such as no dev server being possible or the change living only in the native window. A UI change with neither goes back once, with this correction: "' + SEEN_CORRECTION + '". An honest "NOT SEEN:" with a real reason can be approved on the code and the checks; never send the work back twice for the same missing line.';

/** What the builder's report says about having looked: its SEEN: or NOT SEEN: line, parsed. */
export interface SeenReport {
  /** True for "SEEN:", false for "NOT SEEN:". */
  seen: boolean;
  /** What follows the marker: what was seen, or why it was not. */
  text: string;
}

const SEEN_LINE = /^[\t ]*(NOT[\s_]+SEEN:|SEEN:)[\t ]*(.*)$/i;

/**
 * The SEEN: or NOT SEEN: line of a builder's report, or null when the report has neither. The last such line wins,
 * because the rule asks for it at the end of the report.
 */
export function seenLine(output: string): SeenReport | null {
  let found: SeenReport | null = null;
  for (const line of output.split('\n')) {
    const match = SEEN_LINE.exec(line);
    if (!match) continue;
    found = { seen: !/^NOT/i.test(match[1]), text: (match[2] ?? '').trim() };
  }
  return found;
}