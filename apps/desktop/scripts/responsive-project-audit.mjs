// Like responsive-audit, but with a project open, so the populated Workspace, Code editor and Crew board are measured
// at narrow widths — the layouts that compete for room when the window is small. Read-only throwaway profile.
//   node apps/desktop/scripts/responsive-project-audit.mjs [width,width,...]
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { _electron as electron } from '@playwright/test';
import { findClippedText, findWrappedControls } from './layout-checks.mjs';

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outputDirectory = path.join(appRoot, 'test-results', 'responsive-project');
const userDataDirectory = await mkdtemp(path.join(tmpdir(), 'kai-resp-proj-'));
const projectPath = path.join(userDataDirectory, 'project');
const electronExecutable = createRequire(import.meta.url)('electron');
const { ELECTRON_RUN_AS_NODE: _r, NODE_OPTIONS: _n, ...launchEnvironment } = process.env;
const widths = (process.argv[2] ?? '960,1120,1280').split(',').map(Number).filter((w) => w > 0);
const HEIGHT = 760;

await rm(outputDirectory, { recursive: true, force: true });
await mkdir(outputDirectory, { recursive: true });
await mkdir(projectPath, { recursive: true });
await writeFile(path.join(projectPath, 'README.md'), '# Responsive audit project\n', 'utf8');
await writeFile(path.join(projectPath, 'app.tsx'), 'export const App = () => null;\n', 'utf8');
for (const args of [['init'], ['add', '-A'], ['-c', 'user.email=a@b.c', '-c', 'user.name=a', 'commit', '-m', 'init']]) {
  try { execFileSync('git', args, { cwd: projectPath, stdio: 'ignore' }); } catch { /* best effort */ }
}
const now = new Date().toISOString();
const project = { schemaVersion: 1, id: 'resp-audit', name: 'Responsive Audit', path: projectPath, createdAt: now, lastOpenedAt: now };
await writeFile(path.join(userDataDirectory, 'settings.json'), `${JSON.stringify({ schemaVersion: 1, defaultAgent: 'codex', defaultRoute: 'direct', defaultAutonomy: 'ask', theme: 'dark', activeProjectId: project.id, projectOrder: [project.id], windowBounds: null }, null, 2)}\n`, 'utf8');
await writeFile(path.join(userDataDirectory, 'projects.json'), `${JSON.stringify({ schemaVersion: 1, projects: [project] }, null, 2)}\n`, 'utf8');

async function resizeWindow(application, width, height) {
  return application.evaluate(({ BrowserWindow }, size) => {
    const window = BrowserWindow.getAllWindows()[0];
    if (window.isMaximized()) window.unmaximize();
    window.setSize(size.width, size.height);
    return window.getContentSize();
  }, { width, height });
}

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
      if (box.right > width + 2 && box.left < width) {
        let scrolled = false;
        for (let parent = element.parentElement; parent; parent = parent.parentElement) {
          const overflowX = getComputedStyle(parent).overflowX;
          if ((overflowX === 'auto' || overflowX === 'scroll') && parent.scrollWidth > parent.clientWidth) { scrolled = true; break; }
        }
        if (!scrolled) found.push({ kind: 'past-right-edge', element: describe(element), right: Math.round(box.right), window: width });
      }
    }
    return found.slice(0, 40);
  });
}

const PAGES = ['Work: Workspace', 'Work: Build with me', 'Advanced: Crew', 'Learn: Learn & Code', 'Project: Git'];
const report = [];
let application;
try {
  application = await electron.launch({ args: [appRoot], cwd: appRoot, executablePath: electronExecutable, env: { ...launchEnvironment, ELECTRON_DISABLE_SECURITY_WARNINGS: 'true', KAI_DESKTOP_USER_DATA: userDataDirectory, KAI_DESKTOP_NOTIFICATIONS: 'off' }, timeout: 30_000 });
  const page = await application.firstWindow();
  await page.emulateMedia({ colorScheme: 'dark' });
  const setup = page.locator('.setup-panel');
  await setup.waitFor({ state: 'visible', timeout: 8_000 }).catch(() => undefined);
  if (await setup.isVisible().catch(() => false)) { await setup.evaluate((panel) => panel.querySelector('button[aria-label="Set up later"]')?.click()); await setup.waitFor({ state: 'hidden', timeout: 5_000 }).catch(() => undefined); }
  await page.locator('.tour-card').getByRole('button', { name: 'Turn tour off' }).click({ timeout: 4_000 }).catch(() => undefined);
  await page.locator('.nav-rail').waitFor({ timeout: 20_000 });
  // Open the Code editor so the three-column editor layout is built at least once.
  for (const width of widths) {
    const content = await resizeWindow(application, width, HEIGHT);
    await page.waitForTimeout(350);
    for (const label of PAGES) {
      const target = label.includes(': ') ? `: ${label.split(': ')[1]}` : label;
      await page.locator(`.nav-rail button.nav-button[aria-label$="${target}"]`).click().catch(() => undefined);
      await page.waitForTimeout(600);
      const clipped = await findClippedText(page).catch(() => []);
      const wrapped = await findWrappedControls(page).catch(() => []);
      const offscreen = await findOffscreen(page);
      const slug = `${width}-${label.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}`;
      if (clipped.length + wrapped.length + offscreen.length > 0) await page.screenshot({ path: path.join(outputDirectory, `${slug}.png`) }).catch(() => undefined);
      report.push({ width, content, page: label, clipped: clipped.slice(0, 15), wrapped: wrapped.slice(0, 15), offscreen: offscreen.slice(0, 20) });
      console.log(`${width}px ${label}: ${clipped.length} clipped, ${wrapped.length} wrapped, ${offscreen.length} off-screen`);
    }
  }
} finally {
  await writeFile(path.join(outputDirectory, 'report.json'), JSON.stringify(report, null, 2));
  await application?.close().catch(() => undefined);
  await rm(userDataDirectory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => undefined);
}
