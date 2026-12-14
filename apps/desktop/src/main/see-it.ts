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

/** Words that say a task delivers a built app the person runs: a build, package, install or launch. */
const DELIVERY_HINT = /\b(?:build|rebuild|package|bundle|install|reinstall|launch|run)\b/i;

/** The task's and brief's words joined, for the delivery and desktop checks. */
function allWords(task: string, brief?: UiBriefLike | null): string {
  return `${task}\n${brief?.goal ?? ''}\n${(brief?.steps ?? []).join('\n')}\n${(brief?.files ?? []).join('\n')}`;
}

/** True when the task delivers a desktop app (Electron or Tauri) that should be launched to prove it runs. */
export function isDesktopDeliveryTask(task: string, brief?: UiBriefLike | null): boolean {
  const text = allWords(task, brief);
  return DELIVERY_HINT.test(text) && projectKindOf(text) === 'desktop';
}

/**
 * The rule a delivery builder follows for a desktop app: after the build or install, launch the app and confirm it
 * opens with a visible window, then end the report with LAUNCHED: or NOT LAUNCHED:. On disk is not the same as
 * running, so a desktop delivery is not done until the app has been seen to open.
 */
export function deliveryLaunchRule(): string {
  return [
    'This delivery produces a desktop app (Electron or Tauri), so launch it and confirm it opens before you say it is done. On disk is not the same as running.',
    'Start the installed or built app (run the installed executable, or the project\'s own start or launch command), wait a few seconds, then confirm the process is running with a visible main window (on Windows: Get-Process the app and check it has a MainWindowTitle).',
    'End your report with a line starting "LAUNCHED:" saying the app opened (its process and that a window appeared), or "NOT LAUNCHED:" with the reason if it could not be started or shown.',
  ].join('\n');
}

/** The delivery-launch rule for a desktop delivery, or an empty string for any other work. */
export function deliveryLaunchFor(task: string, brief?: UiBriefLike | null): string {
  return isDesktopDeliveryTask(task, brief) ? deliveryLaunchRule() : '';
}

/** The correction the Architect gives when a desktop delivery was not launched: sent back once. */
export const LAUNCH_CORRECTION = 'Launch the installed app, confirm it opens with a visible window, then report what you saw on a LAUNCHED: line.';

/**
 * What the Architect is told about a desktop delivery: the report must carry a LAUNCHED: line or an honest NOT
 * LAUNCHED: reason, and one with neither goes back once. An honest NOT LAUNCHED with a real reason (a windowless
 * service, a headless environment) can be approved on the other evidence, so the rule never blocks a run forever.
 */
export const LAUNCH_REVIEW_RULE = 'This delivery produces a desktop app, so the builder\'s report must carry a "LAUNCHED:" line saying the app opened with a visible window, or a "NOT LAUNCHED:" line with a real reason (for example a windowless service or a headless environment). A desktop delivery with neither goes back once, with this correction: "' + LAUNCH_CORRECTION + '". An honest "NOT LAUNCHED:" with a real reason can be approved on the other evidence; never send the work back twice for the same missing line.';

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

/** What the builder's report says about launching a desktop delivery: its LAUNCHED: or NOT LAUNCHED: line, parsed. */
export interface LaunchedReport {
  /** True for "LAUNCHED:", false for "NOT LAUNCHED:". */
  launched: boolean;
  /** What follows the marker: what opened, or why it did not. */
  text: string;
}

const LAUNCHED_LINE = /^[\t ]*(NOT[\s_]+LAUNCHED:|LAUNCHED:)[\t ]*(.*)$/i;

/**
 * The LAUNCHED: or NOT LAUNCHED: line of a builder's report, or null when the report has neither. The last such line
 * wins, because the rule asks for it at the end of the report.
 */
export function launchedLine(output: string): LaunchedReport | null {
  let found: LaunchedReport | null = null;
  for (const line of output.split('\n')) {
    const match = LAUNCHED_LINE.exec(line);
    if (!match) continue;
    found = { launched: !/^NOT/i.test(match[1]!), text: (match[2] ?? '').trim() };
  }
  return found;
}