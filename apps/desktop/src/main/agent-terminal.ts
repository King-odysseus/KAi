import { randomBytes } from 'node:crypto';
import type { TerminalSession, TerminalShell } from '@kai/contracts';
import { findGitBash } from './terminal';
import { isDevServerCommand, isInside, listProjectServers, secondServerRefusal, serversServing, startFolder, stopProjectServer, type ProjectServer, type StopOutcome } from './project-servers';

/**
 * What an agent can do with KAI's own terminal. Sessions are the same kind the terminal dock shows, so a command an
 * agent runs is visible to the person, who can also type into it — and none of it opens a window of its own.
 *
 * The agent names a shell; KAI says which are installed. Git Bash is the default where it exists because that is what
 * the rest of KAI's shell tooling assumes, but PowerShell and cmd are one argument away.
 */

export type AgentShell = 'gitbash' | 'powershell' | 'cmd';

const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_TIMEOUT_MS = 300_000;
const MAX_OUTPUT_CHARS = 30_000;
const DEFAULT_WATCH_TIMEOUT_MS = 60_000;
// A watch exists so a dev server or a build does not have to be polled turn by turn, so it is allowed to wait far
// longer than an ordinary command: ten minutes, long enough for most installs and slow builds.
const MAX_WATCH_TIMEOUT_MS = 600_000;

/** The slice of the terminal manager this needs, so the logic is testable without a real PTY. */
export interface AgentTerminalPort {
  start(projectId: string, cwd: string, shell: TerminalShell, cols: number, rows: number, ownerWindowId: number | null, options: { agent: boolean }): TerminalSession;
  write(id: string, data: string): boolean;
  stop(id: string): boolean;
  get(id: string): TerminalSession | null;
  list(): TerminalSession[];
  buffer(id: string): string | null;
  onOutput(listener: (id: string, data: string) => void): () => void;
  onExit(listener: (id: string) => void): () => void;
}

export interface AgentTerminalContext {
  /** The project a session belongs to and starts in when the agent names no folder. */
  activeProject(): Promise<{ id: string; path: string } | null>;
  /** Every project KAI knows, by folder: the only places whose dev servers an agent may list or stop. */
  projectFolders?(): Promise<string[]>;
  /** Lists and stops a project's dev servers; injectable for tests. */
  servers?: {
    list(root: string): Promise<ProjectServer[]>;
    stop(root: string, target: { pid?: number; port?: number }): Promise<StopOutcome>;
  };
}

export interface RunResult {
  sessionId: string;
  shell: AgentShell;
  exitCode: number | null;
  timedOut: boolean;
  output: string;
  /** The folder the command started in, when the call did not name a session. */
  startedIn?: string;
}

export interface WatchResult {
  matched: boolean;
  output: string;
}

export function availableShells(platform: NodeJS.Platform = process.platform, gitBash: string | null = findGitBash()): AgentShell[] {
  if (platform === 'win32') return [...(gitBash ? ['gitbash' as const] : []), 'powershell', 'cmd'];
  // Elsewhere the one shell is the login shell, which the terminal manager calls `default` and this calls `cmd`.
  return ['cmd'];
}

/** The shell KAI picks for an agent that does not name one. */
export function defaultShell(available: readonly AgentShell[]): AgentShell {
  return available[0] ?? 'cmd';
}

/** `default` in the terminal manager is the platform shell, which is cmd on Windows and the login shell elsewhere. */
function managerShell(shell: AgentShell): TerminalShell {
  return shell === 'cmd' ? 'default' : shell;
}

/** Typed into a new agent session so its prompt is one short line.  */
export function promptSetup(shell: AgentShell): string | null {
  if (shell === 'gitbash') return "PS1='$ '";
  if (shell === 'powershell') return "function prompt { '> ' }";
  if (shell === 'cmd' && process.platform === 'win32') return 'prompt $G';
  return null;
}

/** The line that, typed after a command, prints a marker carrying that command's exit status. */
export function sentinelLine(shell: AgentShell, nonce: string, platform: NodeJS.Platform = process.platform): string {
  if (shell === 'powershell') return `Write-Host "__KAI_DONE_${nonce}_$(if ($?) {0} else {1})__"`;
  if (shell === 'cmd' && platform === 'win32') return `echo __KAI_DONE_${nonce}_%errorlevel%__`;
  return `printf '\\n__KAI_DONE_${nonce}_%s__\\n' "$?"`;
}

export function sentinelPattern(nonce: string): RegExp {
  return new RegExp(`__KAI_DONE_${nonce}_(\\d+)__`);
}

// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[()][A-Za-z0-9]|\u001b[=>]/g;

export function stripAnsi(text: string): string {
  return text.replace(ANSI, '').replace(/\r(?!\n)/g, '\n').replace(/\r\n/g, '\n');
}

/** What a shell echoes of the marker line while it is being typed, which can arrive in pieces. */
const TYPED_MARKER_STARTS = ["printf '\\n", 'Write-Host "', 'echo '];

/**
 * Drops the prompt, and as much of the typed marker line as had arrived, from the end of the text before the real
 * marker. Done by what it says, not by where a line ends: cmd prints the next prompt on the same line as the
 * command's last output, and PowerShell redraws its prompt in pieces when the machine is busy. Only a prompt
 * followed by the start of the marker line is removed, so output that happens to begin with `>` stays.
 */
function withoutTypedTail(text: string): string {
  let current = text.replace(/\s+$/, '');
  // More than one pass: a prompt drawn and then redrawn leaves a stale fragment on a line of its own, and the redraw's
  // carriage return reads as a line break, so what is left to remove can be several short lines deep.
  for (;;) {
    const match = /(?:\$ |> ?)([^\n]*)$/.exec(current);
    if (!match) return current;
    const typed = match[1] ?? '';
    if (!TYPED_MARKER_STARTS.some((start) => start.startsWith(typed) || typed.startsWith(start))) return current;
    current = current.slice(0, match.index).replace(/\s+$/, '');
  }
}

/**
 * What the command printed, without the shell's echo of what was typed. The marker line is typed along with the
 * command, so the shell echoes it (behind a prompt) before the real marker arrives; everything from that echo on goes,
 * and so does the echo of the command's own first line.
 */
export function cleanOutput(text: string, nonce: string, command: string): string {
  const marker = text.indexOf(`__KAI_DONE_${nonce}`);
  // What stands in front of the echoed marker is the prompt and the start of the typed marker line. Dropped by what
  // it says, not by where the line ends: cmd prints the next prompt on the same line as the command's last output.
  const kept = marker >= 0 ? withoutTypedTail(text.slice(0, marker)) : text;
  const lines = kept.split('\n');
  const first = command.split(/\r?\n/)[0]!.trim().slice(0, 30);
  // A fresh session prints a banner and prompt before the command is echoed; none of that is the command's output.
  const echoed = first ? lines.findIndex((line) => line.includes(first)) : -1;
  if (echoed >= 0) lines.splice(0, echoed + 1);
  return lines.join('\n').trim();
}

function changeFolderLine(shell: AgentShell, folder: string): string {
  if (shell === 'powershell') return `Set-Location -LiteralPath '${folder.replace(/'/g, "''")}'`;
  if (shell === 'cmd') return `cd /d "${folder}"`;
  return `cd '${folder.replace(/'/g, `'\\''`)}'`;
}

function tail(text: string, limit: number): string {
  return text.length > limit ? `[earlier output cut]\n${text.slice(-limit)}` : text;
}

export class AgentTerminal {
  /** One reusable session per shell and folder, so `cd` and environment carry from one command to the next. */
  private readonly reusable = new Map<string, string>();
  /**
   * Sessions whose last command has not finished (a dev server, or anything that outlived its wait), by session id,
   * with that command. Text sent to one goes to the running program, not to a shell: a `curl` typed into a session
   * that held a dev server waited behind it forever. Such a session is never handed out again on its own.
   */
  private readonly busy = new Map<string, string>();

  constructor(
    private readonly terminal: AgentTerminalPort,
    private readonly context: AgentTerminalContext,
    private readonly shells: () => AgentShell[] = () => availableShells(),
  ) {
    this.terminal.onExit((id) => {
      for (const [key, sessionId] of this.reusable) if (sessionId === id) this.reusable.delete(key);
    });
  }

  shellsAvailable(): AgentShell[] {
    return this.shells();
  }

  async start(input: { shell?: AgentShell; cwd?: string }): Promise<TerminalSession & { shell: TerminalShell }> {
    const shell = this.pickShell(input.shell);
    const project = await this.context.activeProject();
    const cwd = input.cwd?.trim() || project?.path;
    if (!cwd) throw new Error('No project is open, so there is no folder to start in. Pass `cwd`, or open a project in KAI.');
    const session = this.terminal.start(project?.id ?? 'agent', cwd, managerShell(shell), 120, 30, null, { agent: true });
    // A plain one-line prompt, so what comes back is the command's output and not the person's prompt theme.
    const setup = promptSetup(shell);
    if (setup) this.terminal.write(session.id, `${setup}\r`);
    return session;
  }

  async run(input: { command: string; shell?: AgentShell; cwd?: string; sessionId?: string; timeoutMs?: number }): Promise<RunResult> {
    const command = input.command.trim();
    if (!command) throw new Error('`command` is empty.');
    const timeoutMs = Math.min(Math.max(input.timeoutMs ?? DEFAULT_TIMEOUT_MS, 1_000), MAX_TIMEOUT_MS);
    if (isDevServerCommand(command)) await this.refuseSecondServer(command, input);
    if (input.sessionId && this.busy.has(input.sessionId) && this.terminal.get(input.sessionId)) {
      throw new Error(`Session ${input.sessionId} is still running \`${this.busy.get(input.sessionId)!.slice(0, 120)}\`, so a command sent there would wait behind it. Run this without session_id (KAI opens a free session), or stop that session first with terminal_stop.`);
    }
    const session = await this.sessionFor(input);
    const shell = this.shellOf(session);
    // A reused session still sits wherever the last task `cd`'d to. Without an explicit session, every call starts in
    // the project (or the given folder); pass `session_id` to keep a folder from one call to the next.
    const folder = input.sessionId ? undefined : input.cwd?.trim() || (await this.context.activeProject())?.path;
    const nonce = randomBytes(3).toString('hex');
    const pattern = sentinelPattern(nonce);
    let seen = '';
    return new Promise<RunResult>((resolve) => {
      let finished = false;
      const finish = (exitCode: number | null, timedOut: boolean): void => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        stopOutput();
        stopExit();
        const text = cleanOutput(stripAnsi(seen), nonce, command);
        if (timedOut) this.markBusy(session.id, command, pattern, seen);
        resolve({ sessionId: session.id, shell, exitCode, timedOut, output: tail(text, MAX_OUTPUT_CHARS), ...(folder ? { startedIn: folder } : {}) });
      };
      const stopOutput = this.terminal.onOutput((id, data) => {
        if (id !== session.id) return;
        seen += data;
        const match = pattern.exec(stripAnsi(seen));
        if (match) finish(Number(match[1]), false);
      });
      const stopExit = this.terminal.onExit((id) => { if (id === session.id) finish(null, false); });
      const timer = setTimeout(() => finish(null, true), timeoutMs);
      // One write, command first and the marker line after it, so the marker reports that command's status.
      const enter = folder ? `${changeFolderLine(shell, folder)}\r` : '';
      this.terminal.write(session.id, `${enter}${command}\r${sentinelLine(shell, nonce)}\r`);
    });
  }

  /** The KAI project a folder is in (the open one when no folder is given), or null when it is in none. */
  async projectRootFor(folder?: string): Promise<string | null> {
    const active = (await this.context.activeProject())?.path ?? null;
    if (!folder?.trim()) return active;
    const known = [...(await this.context.projectFolders?.().catch(() => []) ?? []), ...(active ? [active] : [])];
    return known.filter((root) => isInside(folder, root)).sort((a, b) => b.length - a.length)[0] ?? null;
  }

  /** The dev servers running from inside the project a folder belongs to. */
  async projectServers(folder?: string): Promise<{ root: string; servers: ProjectServer[] }> {
    const root = await this.projectRootFor(folder);
    if (!root) throw new Error(folder ? `${folder} is not inside a project KAI knows.` : 'No project is open. Pass `folder`.');
    return { root, servers: await (this.context.servers?.list ?? listProjectServers)(root) };
  }

  /** Stops one of a project's own dev servers; anything else is refused. */
  async stopProjectServer(target: { pid?: number; port?: number; folder?: string }): Promise<StopOutcome> {
    const root = await this.projectRootFor(target.folder);
    if (!root) return { ok: false, message: target.folder ? `${target.folder} is not inside a project KAI knows, so nothing was stopped.` : 'No project is open, so nothing was stopped.', stopped: [] };
    return (this.context.servers?.stop ?? stopProjectServer)(root, { ...(target.pid !== undefined ? { pid: target.pid } : {}), ...(target.port !== undefined ? { port: target.port } : {}) });
  }

  /** One dev server per folder: a second one in the same folder shares the first's build cache and breaks both. */
  private async refuseSecondServer(command: string, input: { cwd?: string; sessionId?: string }): Promise<void> {
    const base = input.cwd?.trim() || (input.sessionId ? this.terminal.get(input.sessionId)?.cwd : undefined) || (await this.context.activeProject())?.path;
    if (!base) return;
    const root = await this.projectRootFor(base);
    if (!root) return;
    const running = serversServing(await (this.context.servers?.list ?? listProjectServers)(root).catch(() => []), startFolder(command, base));
    if (running.length > 0) throw new Error(secondServerRefusal(running, root));
  }

  /**
   * Waits for a pattern to show up in a session's output — a dev server reporting it is ready, a build finishing —
   * instead of making the agent read the session over and over on a guess. Checks what has already printed first,
   * since the thing being waited for may have happened before this was called; only then does it wait on new
   * output. Resolves either way: `matched: true` the moment the pattern appears, or `matched: false` once the
   * timeout passes or the session exits without it, so the agent always gets an answer rather than hanging.
   */
  async watch(input: { sessionId: string; pattern: string; timeoutMs?: number }): Promise<WatchResult> {
    if (!this.terminal.get(input.sessionId)) {
      throw new Error(`There is no terminal session ${input.sessionId}. It may have exited; list the sessions or start a new one.`);
    }
    let pattern: RegExp;
    try {
      pattern = new RegExp(input.pattern, 'i');
    } catch (error) {
      throw new Error(`"${input.pattern}" is not a valid pattern: ${error instanceof Error ? error.message : String(error)}`);
    }
    const timeoutMs = Math.min(Math.max(input.timeoutMs ?? DEFAULT_WATCH_TIMEOUT_MS, 1_000), MAX_WATCH_TIMEOUT_MS);
    let seen = stripAnsi(this.terminal.buffer(input.sessionId) ?? '');
    if (pattern.test(seen)) return { matched: true, output: tail(seen, MAX_OUTPUT_CHARS) };
    return new Promise<WatchResult>((resolve) => {
      let finished = false;
      const finish = (matched: boolean): void => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        stopOutput();
        stopExit();
        resolve({ matched, output: tail(stripAnsi(seen), MAX_OUTPUT_CHARS) });
      };
      const stopOutput = this.terminal.onOutput((id, data) => {
        if (id !== input.sessionId) return;
        seen += data;
        if (pattern.test(stripAnsi(seen))) finish(true);
      });
      const stopExit = this.terminal.onExit((id) => { if (id === input.sessionId) finish(false); });
      const timer = setTimeout(() => finish(false), timeoutMs);
    });
  }

  read(sessionId: string, maxChars = 8_000): string {
    const buffer = this.terminal.buffer(sessionId);
    if (buffer === null) throw new Error(`There is no terminal session ${sessionId}. It may have exited; list the sessions or start a new one.`);
    return tail(stripAnsi(buffer), Math.min(Math.max(maxChars, 200), MAX_OUTPUT_CHARS));
  }

  /**
   * A session whose command outlived its wait: it leaves the reusable set, and is free again only when that command's
   * end marker finally prints (a long build that finishes later) or the session exits.
   */
  private markBusy(sessionId: string, command: string, pattern: RegExp, seenSoFar: string): void {
    if (!this.terminal.get(sessionId)) return;
    this.busy.set(sessionId, command);
    for (const [key, id] of this.reusable) if (id === sessionId) this.reusable.delete(key);
    let seen = seenSoFar;
    const release = (): void => { this.busy.delete(sessionId); stopOutput(); stopExit(); };
    const stopOutput = this.terminal.onOutput((id, data) => {
      if (id !== sessionId) return;
      seen = (seen + data).slice(-20_000);
      if (pattern.test(stripAnsi(seen))) release();
    });
    const stopExit = this.terminal.onExit((id) => { if (id === sessionId) release(); });
  }

  /** Raw keystrokes, for a prompt a command stopped on. End a line with `\r` to press Enter. */
  write(sessionId: string, input: string): void {
    if (!this.terminal.write(sessionId, input)) throw new Error(`There is no terminal session ${sessionId}.`);
  }

  stop(sessionId: string): void {
    if (!this.terminal.stop(sessionId)) throw new Error(`There is no terminal session ${sessionId}.`);
  }

  list(): Array<TerminalSession & { byAgent: boolean }> {
    return this.terminal.list().map((session) => ({ ...session, byAgent: session.agent === true }));
  }

  private pickShell(requested: AgentShell | undefined): AgentShell {
    const available = this.shells();
    const shell = requested ?? defaultShell(available);
    if (!available.includes(shell)) {
      throw new Error(`${shell} is not available here. Installed shells: ${available.join(', ') || 'none'}.`);
    }
    return shell;
  }

  private shellOf(session: TerminalSession): AgentShell {
    return session.shell === 'default' ? 'cmd' : session.shell;
  }

  private async sessionFor(input: { shell?: AgentShell; cwd?: string; sessionId?: string }): Promise<TerminalSession> {
    if (input.sessionId) {
      const existing = this.terminal.get(input.sessionId);
      if (!existing) throw new Error(`There is no terminal session ${input.sessionId}. It may have exited; start a new one.`);
      return existing;
    }
    const shell = this.pickShell(input.shell);
    const project = await this.context.activeProject();
    const cwd = input.cwd?.trim() || project?.path || '';
    const key = `${shell}|${cwd}`;
    const kept = this.reusable.get(key);
    const live = kept && !this.busy.has(kept) ? this.terminal.get(kept) : null;
    if (live) return live;
    const started = await this.start({ shell, ...(cwd ? { cwd } : {}) });
    this.reusable.set(key, started.id);
    return started;
  }
}

/**
 * Tells an agent that KAI's own terminal is there and that the choice of shell is its own. Left unsaid, a CLI agent
 * falls back on whatever shell it ships with, or opens a window outside KAI that nobody can see or type into.
 */
export function terminalBriefing(executionMode: 'cli' | 'api', available: readonly AgentShell[]): string {
  const shells = available.join(', ');
  const toolList = '`terminal_run`, `terminal_start`, `terminal_read`, `terminal_watch`, `terminal_write`, `terminal_list`, `terminal_stop`';
  const toolNames = executionMode === 'cli'
    ? `the \`kai-terminal\` MCP server (${toolList})`
    : `the \`kai-terminal\` tools (${toolList})`;
  return [
    '# KAI terminal',
    `KAI has its own terminal, offered through ${toolNames}. Commands run there happen in a session the person can watch in KAI's terminal dock and type into, and the session is reused so \`cd\` and exported variables carry over.`,
    `You may use it whenever it suits the work, and you may use any shell installed here (${shells}) — pick whichever fits the command rather than defaulting to one. Your own shell tool is fine too. Never open a separate terminal window, and never start a terminal application on the person's desktop.`,
    'A command that does not exit, such as a dev server, comes back with `timed_out: true` and keeps running; read it later with `terminal_read`, and stop it with `terminal_stop` when the work is done.',
    'To know when a long-running session becomes ready, or a build in it finishes, use `terminal_watch` with a pattern to wait for instead of calling `terminal_read` over and over — it returns the moment the pattern appears, or once it times out.',
    'A build or install can take minutes: pass `timeout_ms` to `terminal_run` (up to 300000), or start it and `terminal_watch` with a pattern (up to 600000). A run that times out keeps going, so read it later instead of starting it a second time.',
    'On Windows, PowerShell may refuse npm, bun or pnpm `.ps1` shims ("running scripts is disabled"); run the `.cmd` shim (`bun.cmd`, `npm.cmd`) or use Git Bash.',
  ].join('\n');
}
