import { describe, expect, it } from 'vitest';
import type { ArchitectBrief } from '@kai/contracts';
import { implementPrompt, reviewPrompt, stepPrompt } from '../apps/desktop/src/main/architect-loop';
import { workerPrompt } from '../apps/desktop/src/main/build-helper';
import { deliveryLaunchFor, isDesktopDeliveryTask, isUiTask, launchedLine, LAUNCH_CORRECTION, projectKindOf, seeItFor, seeItRule, seenLine, SEEN_CORRECTION } from '../apps/desktop/src/main/see-it';

const UI_TASK = 'In the composer, move the plus-sign popup so it appears at the top right';
const CODE_TASK = 'Add a parser for the config file';

const CODE_BRIEF: ArchitectBrief = { goal: 'Add the parser', files: ['src/parser.ts'], avoid: [], doneChecks: ['parser.test.ts passes'] };
const UI_BRIEF: ArchitectBrief = { goal: 'Move the popup to the top right of the composer', files: ['src/components/Composer.tsx'], avoid: [], doneChecks: ['the popup opens at the top right'] };
const STEPPED: ArchitectBrief = { ...UI_BRIEF, steps: ['In src/components/Composer.tsx, move the popup state to the top right.', 'In the tests, check the popup position.'] };

describe('the see-it rule', () => {
  it('names the dev server, the browser tools and the SEEN: line', () => {
    const rule = seeItRule();
    expect(rule).toContain('project_servers');
    expect(rule).toContain('stop_project_server');
    expect(rule).toContain('browser_navigate');
    expect(rule).toContain('browser_snapshot');
    expect(rule).toContain('browser_take_screenshot');
    expect(rule).toContain('"SEEN:"');
    expect(rule).toContain('"NOT SEEN:"');
    expect(rule.split('\n').length).toBeLessThanOrEqual(8);
  });

  it('says nothing about a native window for a web project', () => {
    expect(seeItRule('web')).not.toContain('native window');
    expect(seeItRule('web')).not.toContain('Electron');
  });

  it('tells a desktop project how to see its web frontend, and when to say NOT SEEN', () => {
    const rule = seeItRule('desktop');
    expect(rule).toContain('Electron or Tauri');
    expect(rule).toContain('web frontend');
    expect(rule).toContain('native window');
  });

  it('reads the project kind from the task\'s own words', () => {
    expect(projectKindOf('fix the Electron tray icon')).toBe('desktop');
    expect(projectKindOf('the src-tauri window flickers')).toBe('desktop');
    expect(projectKindOf(UI_TASK)).toBe('web');
    expect(projectKindOf('')).toBe('web');
  });
});

describe('isUiTask', () => {
  it('is true when the task names the visible interface', () => {
    expect(isUiTask(UI_TASK)).toBe(true);
    expect(isUiTask(CODE_TASK)).toBe(false);
  });

  it('is true when only the brief does: goal, a step or a file', () => {
    expect(isUiTask(CODE_TASK, { goal: 'Move the popup' })).toBe(true);
    expect(isUiTask(CODE_TASK, { steps: ['change the button colour'] })).toBe(true);
    expect(isUiTask(CODE_TASK, { files: ['src/App.tsx'] })).toBe(true);
    expect(isUiTask(CODE_TASK, CODE_BRIEF)).toBe(false);
  });
});

describe('seenLine', () => {
  it('reads a SEEN: line', () => {
    expect(seenLine('Done.\nSEEN: http://localhost:5173 shows the popup at the top right')).toEqual({ seen: true, text: 'http://localhost:5173 shows the popup at the top right' });
  });

  it('reads a NOT SEEN: line with its reason', () => {
    expect(seenLine('Built it.\nNOT SEEN: the project has no dev server')).toEqual({ seen: false, text: 'the project has no dev server' });
  });

  it('finds the line wherever it sits, and takes the last one', () => {
    expect(seenLine('SEEN: first\nmore text\nSEEN: second')).toEqual({ seen: true, text: 'second' });
    expect(seenLine('  NOT SEEN: indented works  ')).toEqual({ seen: false, text: 'indented works' });
  });

  it('is null when the report has neither line', () => {
    expect(seenLine('Built it. All checks pass.')).toBeNull();
    expect(seenLine('')).toBeNull();
  });

  it('reads a line with nothing after the marker', () => {
    expect(seenLine('SEEN:')).toEqual({ seen: true, text: '' });
  });
});

describe('launchedLine', () => {
  it('reads a LAUNCHED: line and a NOT LAUNCHED: line', () => {
    expect(launchedLine('Done.\nLAUNCHED: OpenPencilMod.exe is running with a window')).toEqual({ launched: true, text: 'OpenPencilMod.exe is running with a window' });
    expect(launchedLine('Installed.\nNOT LAUNCHED: headless box, no display')).toEqual({ launched: false, text: 'headless box, no display' });
  });

  it('takes the last line and is null when there is none', () => {
    expect(launchedLine('LAUNCHED: a\nLAUNCHED: b')).toEqual({ launched: true, text: 'b' });
    expect(launchedLine('all checks pass')).toBeNull();
  });
});

describe('seeItFor', () => {
  it('is the rule for UI work and nothing for other work', () => {
    expect(seeItFor(UI_TASK)).toContain('browser_navigate');
    expect(seeItFor(CODE_TASK)).toBe('');
    expect(seeItFor(CODE_TASK, UI_BRIEF)).toContain('browser_navigate');
    expect(seeItFor(CODE_TASK, CODE_BRIEF)).toBe('');
  });

  it('writes the desktop rule when the words say the project is a desktop app', () => {
    expect(seeItFor('fix the Electron popup position')).toContain('native window');
    expect(seeItFor(UI_TASK)).not.toContain('native window');
  });
});

describe('the delivery-launch rule', () => {
  const DESKTOP_BRIEF: ArchitectBrief = { goal: 'Rebuild and install the Tauri app', files: ['src-tauri/tauri.conf.json'], avoid: [], doneChecks: ['the installer runs'] };

  it('fires for a desktop delivery and not for other work', () => {
    expect(isDesktopDeliveryTask('rebuild and install app', DESKTOP_BRIEF)).toBe(true);
    expect(isDesktopDeliveryTask('rebuild and install app')).toBe(false);
    expect(isDesktopDeliveryTask(CODE_TASK, CODE_BRIEF)).toBe(false);
    expect(isDesktopDeliveryTask('fix the Electron popup position')).toBe(false);
  });

  it('writes a LAUNCHED rule for a desktop delivery and nothing otherwise', () => {
    expect(deliveryLaunchFor('rebuild and install app', DESKTOP_BRIEF)).toContain('"LAUNCHED:"');
    expect(deliveryLaunchFor('rebuild and install app', DESKTOP_BRIEF)).toContain('visible main window');
    expect(deliveryLaunchFor(CODE_TASK, CODE_BRIEF)).toBe('');
  });
});

describe('the builder prompts', () => {
  it('carries the rule in a UI brief\'s implementer prompt and leaves a non-UI one alone', () => {
    const told = implementPrompt(UI_BRIEF, UI_TASK, 'Codex');
    expect(told).toContain('browser_navigate');
    expect(told).toContain('"SEEN:"');
    const plain = implementPrompt(CODE_BRIEF, CODE_TASK, 'Codex');
    expect(plain).not.toContain('browser_navigate');
    expect(plain).not.toContain('SEEN:');
  });

  it('carries the rule in a UI brief\'s step prompt and leaves a non-UI one alone', () => {
    const told = stepPrompt(STEPPED, UI_TASK, 'glm', 0);
    expect(told).toContain('browser_navigate');
    expect(told).toContain('"SEEN:"');
    const plain = stepPrompt(CODE_BRIEF, CODE_TASK, 'glm', 0);
    expect(plain).not.toContain('browser_navigate');
    expect(plain).not.toContain('SEEN:');
  });

  it('says the Architect must judge a UI turn on what it saw', () => {
    const review = reviewPrompt(UI_BRIEF, UI_TASK, '--- src/components/Composer.tsx', 'Built it.', 'Claude');
    expect(review).toContain('SEEN:');
    expect(review).toContain(SEEN_CORRECTION);
    expect(review).toContain('native window');
    const plain = reviewPrompt(CODE_BRIEF, CODE_TASK, '--- src/parser.ts', 'Built it.', 'Claude');
    expect(plain).not.toContain('SEEN:');
  });

  it('carries the launch rule for a desktop delivery, in both builder prompts and the review', () => {
    const task = 'rebuild and install app';
    const brief: ArchitectBrief = { goal: 'Rebuild and install the Tauri app', files: ['src-tauri/tauri.conf.json'], avoid: [], doneChecks: ['the installer runs'] };
    const stepped: ArchitectBrief = { ...brief, steps: ['Run the build and install, then launch the app and confirm the window.'] };
    expect(implementPrompt(brief, task, 'Codex')).toContain('"LAUNCHED:"');
    expect(stepPrompt(stepped, task, 'glm', 0)).toContain('"LAUNCHED:"');
    const review = reviewPrompt(brief, task, '--- (delivery)', 'Built and installed.', 'Claude');
    expect(review).toContain('LAUNCHED:');
    expect(review).toContain(LAUNCH_CORRECTION);
    expect(implementPrompt(CODE_BRIEF, CODE_TASK, 'Codex')).not.toContain('LAUNCHED:');
  });
});

describe('Build with me task prompts', () => {
  it('gives a UI task the rule, kept at the end of the prompt', () => {
    const task = { title: 'Move the popup', instructions: 'Move the plus-sign popup to the top right of the composer.', allowedFiles: ['src/composer.ts'] };
    const told = workerPrompt(task);
    expect(told).toContain('Move the plus-sign popup to the top right of the composer.');
    expect(told).toContain('browser_navigate');
    expect(told).toContain('"SEEN:"');
    expect(told.endsWith(seeItRule('web'))).toBe(true);
  });

  it('keeps the rule even when the limit is too small for the whole task', () => {
    const task = { title: 'Move the popup', instructions: 'Move the plus-sign popup to the top right of the composer.', allowedFiles: ['src/composer.ts'] };
    expect(workerPrompt(task, [], '', 200).endsWith(seeItRule('web'))).toBe(true);
  });

  it('leaves a non-UI task exactly as it was', () => {
    const task = { title: 'Tidy', instructions: 'Tidy up.', allowedFiles: ['a.ts'] };
    expect(workerPrompt(task)).toBe('Tidy up.');
  });

  it('writes the desktop rule when the task names the desktop app', () => {
    const task = { title: 'Fix the tray popup', instructions: 'In the Electron app, fix the tray popup position.', allowedFiles: ['src/tray.ts'] };
    expect(workerPrompt(task)).toContain('native window');
  });
});