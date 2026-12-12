import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanLaunchEnv, launchDesktopApp } from '../apps/desktop/src/main/launch-app';

const exePath = path.join(os.tmpdir(), 'kai-launch-test', 'Demo.exe');

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe('desktop app launch', () => {
  it('removes the Electron and Node flags from the launch environment and keeps the rest', () => {
    const env = { PATH: 'C:\\Windows', ELECTRON_RUN_AS_NODE: '1', NODE_OPTIONS: '--require bad.cjs', KAI_TEST: 'kept' };
    const clean = cleanLaunchEnv(env);

    expect(clean).toEqual({ PATH: 'C:\\Windows', KAI_TEST: 'kept' });
    expect(clean).not.toBe(env);
  });

  it('rejects a missing executable before spawning anything', async () => {
    const spawnFn = vi.fn(() => ({ pid: 10, unref: vi.fn() }));

    await expect(launchDesktopApp(exePath, { exists: async () => false, spawnFn }))
      .rejects.toThrow(/does not exist or is not a file/);
    expect(spawnFn).not.toHaveBeenCalled();
  });

  it('reports a running app with a visible window', async () => {
    vi.stubEnv('ELECTRON_RUN_AS_NODE', '1');
    vi.stubEnv('NODE_OPTIONS', '--require bad.cjs');
    const unref = vi.fn();
    const spawnFn = vi.fn((_exePath: string, _args: readonly string[], _options: unknown) => ({ pid: 101, unref }));
    const probe = vi.fn(async () => ({ running: true, visible: true, pid: 101, path: exePath }));

    const result = await launchDesktopApp(exePath, {
      args: ['--demo'],
      exists: async () => true,
      spawnFn,
      probe,
      now: () => 0,
      timeoutMs: 1_000,
    });

    expect(result).toMatchObject({ launched: true, visible: true, pid: 101 });
    expect(result.detail).toMatch(/visible window/i);
    expect(probe).toHaveBeenCalledWith(path.basename(exePath));
    expect(unref).toHaveBeenCalledOnce();
    expect(spawnFn).toHaveBeenCalledWith(exePath, ['--demo'], expect.objectContaining({
      detached: true,
      cwd: path.dirname(exePath),
      windowsHide: false,
      stdio: 'ignore',
    }));
    const options = spawnFn.mock.calls[0]?.[2] as { env: NodeJS.ProcessEnv };
    expect(options.env).not.toHaveProperty('ELECTRON_RUN_AS_NODE');
    expect(options.env).not.toHaveProperty('NODE_OPTIONS');
  });

  it('reports a running process whose window never appears before the timeout', async () => {
    vi.useFakeTimers();
    let clock = 0;
    const probe = vi.fn(async () => ({ running: true, visible: false, pid: 202, path: exePath }));
    const pending = launchDesktopApp(exePath, {
      exists: async () => true,
      spawnFn: () => ({ pid: 202, unref: vi.fn() }),
      probe,
      now: () => clock,
      timeoutMs: 800,
    });

    await vi.advanceTimersByTimeAsync(0);
    clock = 800;
    await vi.advanceTimersByTimeAsync(400);
    const result = await pending;

    expect(result).toMatchObject({ launched: true, visible: false, pid: 202 });
    expect(result.detail).toMatch(/tray app|still starting/i);
    expect(probe.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('reports a process that never appears', async () => {
    vi.useFakeTimers();
    let clock = 0;
    const probe = vi.fn(async () => ({ running: false, visible: false }));
    const pending = launchDesktopApp(exePath, {
      exists: async () => true,
      spawnFn: () => ({ pid: 303, unref: vi.fn() }),
      probe,
      now: () => clock,
      timeoutMs: 800,
    });

    await vi.advanceTimersByTimeAsync(0);
    clock = 800;
    await vi.advanceTimersByTimeAsync(400);
    const result = await pending;

    expect(result).toMatchObject({ launched: false, visible: false });
    expect(result.detail).toMatch(/did not appear|failed to start/i);
    expect(probe.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  // windowsAppProbe runs PowerShell, so these tests inject a probe and never invoke it.
});
