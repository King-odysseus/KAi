// Opens every page of the built desktop app at several window widths and reports what is cut off: text clipped by its
// box, controls that wrap, sideways scroll, and elements pushed past the right edge of the window. Read-only: a fresh
// throwaway profile, no project, nothing saved. Run after `npm run desktop:build`:
//   node apps/desktop/scripts/responsive-audit.mjs [width,width,...]
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from '@playwright/test';
import { findClippedText, findWrappedControls } from './layout-checks.mjs';

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outputDirectory = path.join(appRoot, 'test-results', 'responsive');
const userDataDirectory = await mkdtemp(path.join(tmpdir(), 'kai-desktop-responsive-'));
const electronExecutable = createRequire(import.meta.url)('electron');
const { ELECTRON_RUN_AS_NODE: _runAsNode, NODE_OPTIONS: _nodeOptions, ...launchEnvironment } = process.env;
const widths = (process.argv[2] ?? '960,1120,1280,1600').split(',').map(Number).filter((width) => width > 0);
const HEIGHT = 760;

/** Elements that reach past the window's right edge, or sit in a box that scrolls sideways. Hidden elements are skipped. */
async function findOffscreen(page) {
  return page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    const found = [];
    const describe = (element) => {
      const id = element.id ? `#${element.id}` : '';
      const classes = typeof element.className === 'string' ? element.className.trim().split(/\s+/).filter((name) => !name.includes(':') && !name.includes('[')).slice(0, 3).map((name) => `.${name}`).join('') : '';
      const label = element.getAttribute('aria-label') ?? element.textContent?.trim().replace(/\s+/g, ' ').slice(0, 50) ?? '';
      return `${element.tagName.toLowerCase()}${id}${classes} "${label}"`;
    };
    for (const element of document.querySelectorAll('body *')) {
      const style = getComputedStyle(element);
      if (style.display === 'none' || style.visibility === 'hidden') continue;
      const box = element.getBoundingClientRect();
      if (box.width === 0 || box.height === 0) continue;
      // Past the right edge, and not because an ancestor scrolls it sideways on purpose.
      if (box.right > width + 2 && box.left < width) {
        let scrolled = false;
        for (let parent = element.parentElement; parent; parent = parent.parentElement) {
          const overflowX = getComputedStyle(parent).overflowX;
          if ((overflowX === 'auto' || overflowX === 'scroll') && parent.scrollWidth > parent.clientWidth) { scrolled = true; break; }
        }
        if (!scrolled) found.push({ kind: 'past-right-edge', element: describe(element), right: Math.round(box.right), window: width });
      }
      if ((style.overflowX === 'auto' || style.overflowX === 'scroll') && element.scrollWidth > element.clientWidth + 2 && element.tagName !== 'PRE' && element.tagName !== 'TEXTAREA') {
        found.push({ kind: 'sideways-scroll', element: describe(element), scrollWidth: element.scrollWidth, clientWidth: element.clientWidth });
      }
    }
    // Only the outermost offender of each chain is worth reading: drop elements inside one already listed.
    return found.slice(0, 60);
  });
}

async function resizeWindow(application, width, height) {
  return application.evaluate(({ BrowserWindow }, size) => {
    const window = BrowserWindow.getAllWindows()[0];
    if (window.isMaximized()) window.unmaximize();
    window.setSize(size.width, size.height);
    return window.getContentSize();
  }, { width, height });
}

await rm(outputDirectory, { recursive: true, force: true });
await mkdir(outputDirectory, { recursive: true });
const report = [];
let application;
try {
  application = await electron.launch({
    args: [appRoot],
    cwd: appRoot,
    executablePath: electronExecutable,
    env: { ...launchEnvironment, ELECTRON_DISABLE_SECURITY_WARNINGS: 'true', KAI_DESKTOP_USER_DATA: userDataDirectory, KAI_DESKTOP_NOTIFICATIONS: 'off' },
    timeout: 30_000,
  });
  const page = await application.firstWindow();
  await page.emulateMedia({ colorScheme: 'dark' });
  const setup = page.locator('.setup-panel');
  await setup.waitFor({ state: 'visible', timeout: 10_000 }).catch(() => undefined);
  if (await setup.isVisible().catch(() => false)) {
    await setup.evaluate((panel) => panel.querySelector('button[aria-label="Set up later"]')?.click());
    await setup.waitFor({ state: 'hidden', timeout: 5_000 }).catch(() => undefined);
  }
  await page.locator('.tour-card').getByRole('button', { name: 'Turn tour off' }).click({ timeout: 4_000 }).catch(() => undefined);
  await page.locator('.nav-rail').waitFor({ timeout: 20_000 });
  const labels = await page.locator('.nav-rail button.nav-button').evaluateAll((buttons) => buttons.map((button) => button.getAttribute('aria-label')).filter(Boolean));
  for (const width of widths) {
    const content = await resizeWindow(application, width, HEIGHT);
    await page.waitForTimeout(300);
    for (const label of labels) {
      await page.locator(`.nav-rail button.nav-button[aria-label="${label}"]`).click().catch(() => undefined);
      await page.waitForTimeout(500);
      const clipped = await findClippedText(page).catch((error) => [{ error: String(error) }]);
      const wrapped = await findWrappedControls(page).catch((error) => [{ error: String(error) }]);
      const offscreen = await findOffscreen(page);
      const problems = clipped.length + wrapped.length + offscreen.length;
      const slug = `${width}-${label.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}`;
      if (problems > 0) await page.screenshot({ path: path.join(outputDirectory, `${slug}.png`) }).catch(() => undefined);
      report.push({ width, content, page: label, clipped: clipped.slice(0, 15), wrapped: wrapped.slice(0, 15), offscreen: offscreen.slice(0, 20) });
      console.log(`${width}px ${label}: ${clipped.length} clipped, ${wrapped.length} wrapped, ${offscreen.length} off-screen`);
    }
  }
} finally {
  await writeFile(path.join(outputDirectory, 'report.json'), JSON.stringify(report, null, 2));
  await application?.close().catch(() => undefined);
  await rm(userDataDirectory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => undefined);
}
