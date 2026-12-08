import { spawn, type ChildProcess } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  SCOPED_SERVER_RULE,
  isDevServerCommand,
  listListeners,
  listProjectServers,
  mentionsServerBlocker,
  scopeServerRules,
  scopedServerRule,
  secondServerRefusal,
  serverOffer,
  serversOf,
  serversServing,
  startFolder,
  stopProjectServer,
  type Listener,
} from '../apps/desktop/src/main/project-servers';

vi.setConfig({ testTimeout: 120_000 });

const ROOT = 'C:\\Users\\me\\AppData\\Roaming\\KAI\\studio\\projects\\studio_2270436a';
const win = process.platform === 'win32';

/** The two servers from 2026-12-08, as Windows listed them, and one program that is not the project's. */
const listeners: Listener[] = [
  { pid: 50356, ports: [3000], name: 'node.exe', command: `"C:\\Program Files\\nodejs\\node.exe" ${ROOT}\\app\\node_modules\\next\\dist\\server\\lib\\start-server.js`, cwd: null, startedAt: '2026-12-07T15:14:29' },
  { pid: 47060, ports: [3001], name: 'node.exe', command: `"C:\\Program Files\\nodejs\\node.exe" ${ROOT}\\app\\node_modules\\next\\dist\\server\\lib\\start-server.js`, cwd: null, startedAt: '2026-12-08T13:00:33' },
  { pid: 8000, ports: [8000], name: 'python.exe', command: 'python manage.py runserver', cwd: `${ROOT}\\backend`, startedAt: '2026-12-08T13:05:00' },
  { pid: 9890, ports: [9890], name: 'python.exe', command: 'C:\\tools\\mcp-for-blender.exe --port 9890', cwd: 'C:\\Users\\me', startedAt: '2026-12-08T11:11:18' },
];

describe('which programs are a project\'s dev servers', () => {
  it.runIf(win)('finds servers by the folder in their command line or their working folder, and nothing else', () => {
    const servers = serversOf(listeners, ROOT);
    expect(servers.map((server) => server.pid)).toEqual([50356, 47060, 8000]);
    expect(servers[0]!.folder).toBe(`${ROOT}\\app`.toLowerCase());
    expect(servers[2]!.folder).toBe(`${ROOT}\\backend`.toLowerCase());
  });

  it.runIf(win)('sees that `cd app && npm run dev` would be a second server in app/, and the backend is not', () => {
    const servers = serversOf(listeners, ROOT);
    const folder = startFolder('cd app && npm run dev', ROOT);
    expect(folder).toBe(`${ROOT}\\app`);
    expect(serversServing(servers, folder).map((server) => server.pid)).toEqual([50356, 47060]);
    expect(serversServing(servers, startFolder('cd frontend && npm run dev', ROOT))).toEqual([]);
    expect(serversServing(servers, startFolder('npm --prefix app run dev', ROOT)).length).toBe(2);
    const refusal = secondServerRefusal(serversServing(servers, folder), ROOT);
    expect(refusal).toMatch(/already running .*PID 50356 .*port 3000/);
    expect(refusal).toContain('http://localhost:3000');
    expect(refusal).toContain('stop_project_server (pid 50356)');
  });

  it('knows a dev server command from an ordinary one', () => {
    for (const command of ['npm run dev', 'cd app && npm run dev', 'pnpm dev', 'yarn start', 'npx vite', 'next dev -p 3001', 'python manage.py runserver', 'uvicorn main:app --reload', 'npm --prefix frontend run dev']) {
      expect(isDevServerCommand(command), command).toBe(true);
    }
    for (const command of ['npm test', 'npm run build', 'npm install', 'git status', 'python manage.py migrate', 'npm run typecheck']) {
      expect(isDevServerCommand(command), command).toBe(false);
    }
  });
});

describe('stopping a dev server', () => {
  it('refuses anything that is not a server running from the project folder', async () => {
    const outside = await stopProjectServer(ROOT, { pid: 9890 }, listeners);
    expect(outside.ok).toBe(false);
    expect(outside.message).toMatch(/is not a dev server running from this project's folder, and KAI stops nothing else/);
    expect(outside.stopped).toEqual([]);
    expect((await stopProjectServer(ROOT, {}, listeners)).message).toMatch(/pass its pid or its port/);
  });

  it.runIf(win)('offers one button that names the ports, and says so only for a blocker about servers', async () => {
    const offer = await serverOffer(ROOT, listeners);
    expect(offer?.label).toBe("Stop this project's dev servers (port 3000, 3001, 8000), clear the build cache, and continue");
    expect(await serverOffer('C:\\elsewhere', listeners)).toBeNull();
    expect(mentionsServerBlocker('Resolution blocked: the fix requires stopping stale server PID 50356')).toBe(true);
    expect(mentionsServerBlocker('the old server on port 3000 is broken')).toBe(true);
    expect(mentionsServerBlocker('The test for the parser fails on an empty file')).toBe(false);
  });
});

describe('a blanket ban on stopping processes', () => {
  // As the Architect wrote it into briefs and step notes for the Money Matters project.
  const written = [
    "do not kill or stop any node process you did not start, and never stop a server the person started",
    "do not kill, restart or stop any node process you did not start, and never stop a server the person started",
    'killing or stopping node process PID 50356 or any process this session did not start',
  ];

  it('is rewritten to the scoped rule wherever it appears', () => {
    for (const text of written) {
      const scoped = scopedServerRule(text);
      expect(scoped, text).toContain(SCOPED_SERVER_RULE);
      expect(scoped, text).not.toMatch(/did not start|person started/);
    }
    const brief = scopeServerRules({ goal: 'Run the app', avoid: ['do not edit tests', written[0]!], doneChecks: ['curl /login returns 200'], steps: undefined });
    expect(brief.avoid).toEqual(['do not edit tests', SCOPED_SERVER_RULE]);
    expect(brief.doneChecks).toEqual(['curl /login returns 200']);
  });

  it('leaves other rules alone', () => {
    for (const text of ['do not run git add, git commit or git push', 'do not stop the build halfway', 'do not resize or close the person\'s own preview tab']) {
      expect(scopedServerRule(text)).toBe(text);
    }
  });
});

describe.runIf(win)('on this machine', () => {
  const children: ChildProcess[] = [];
  const folders: string[] = [];
  afterEach(() => {
    for (const child of children.splice(0)) child.kill();
    for (const folder of folders.splice(0)) fs.rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  it('finds a server started from a project folder, refuses to stop anything else, and stops it', async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kai-servers-')));
    folders.push(root);
    fs.mkdirSync(path.join(root, 'app'));
    const script = path.join(root, 'app', 'serve.js');
    fs.writeFileSync(script, "require('http').createServer((q, s) => s.end('ok')).listen(0, '127.0.0.1', () => console.log('ready'));\n");
    const child = spawn(process.execPath, [script], { cwd: path.join(root, 'app'), stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } });
    children.push(child);
    await new Promise<void>((resolve) => child.stdout!.once('data', () => resolve()));

    const servers = await listProjectServers(root);
    expect(servers.map((server) => server.pid)).toEqual([child.pid]);
    expect(servers[0]!.ports.length).toBe(1);
    expect(serversServing(servers, startFolder('cd app && npm run dev', root)).length).toBe(1);

    const someoneElse = (await listListeners()).find((listener) => listener.pid !== child.pid);
    if (someoneElse) expect((await stopProjectServer(root, { pid: someoneElse.pid })).ok).toBe(false);

    const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
    const outcome = await stopProjectServer(root, { port: servers[0]!.ports[0]! });
    expect(outcome.ok).toBe(true);
    await exited;
    expect(await listProjectServers(root)).toEqual([]);
  });
});
