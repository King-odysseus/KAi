/**
 * How a run on the person's own hardware went, in one line: what it re-read, what missed, what failed and how long it
 * waited. It is how a change meant to help a local model is told apart from one that only sounds like it should.
 * Fed from the events the run already emits.
 */
import type { PersistedEvent } from '@kai/contracts';

const EDIT_TOOLS = new Set(['replace_in_file', 'multi_edit']);
const CHECK_TOOLS = new Set(['run_command', 'diagnostics', 'mcp_kai_terminal_terminal_run', 'mcp_kai-terminal_terminal_run']);
/** A command that checks the work, as opposed to one that looks around. */
const CHECK_COMMAND = /\b(?:test|tests|vitest|jest|pytest|tsc|typecheck|lint|eslint|build|check|mocha|playwright)\b/i;
const MISSED_EDIT = /old_text (?:was not found|occurs)/i;
const WAITING = 'Waiting for your hardware:';
const FOLDED = 'Compacted this run';

export class RunMeasures {
  private steps = 0;
  private readonly files = new Set<string>();
  private readonly reads = new Set<string>();
  private reReads = 0;
  private missedEdits = 0;
  private checks = 0;
  private failedChecks = 0;
  private folds = 0;
  private waitingSince: number | undefined;
  private waitingMs = 0;
  private readonly firstWords: number[] = [];

  constructor(private readonly startedAt = Date.now()) {}

  record(event: PersistedEvent, now = Date.now()): void {
    if (event.type === 'agent.lifecycle') {
      if (event.detail?.startsWith(WAITING)) this.waitingSince ??= now;
      else this.stopWaiting(now);
      return;
    }
    if (event.type === 'notice') {
      if (event.message.startsWith(FOLDED)) this.folds += 1;
      return;
    }
    // Anything the model says or does means the wait is over.
    this.stopWaiting(now);
    // Every call ends in exactly one of these, including one that was refused before it started.
    if (event.type !== 'tool.call' || (event.status !== 'completed' && event.status !== 'failed')) return;
    this.steps += 1;
    const input = asRecord(event.input);
    if (event.name === 'read_file' && event.status === 'completed' && typeof input.path === 'string') {
      const range = `${input.path}:${input.start_line ?? input.startLine ?? ''}-${input.end_line ?? input.endLine ?? ''}`;
      if (this.reads.has(range)) this.reReads += 1;
      this.reads.add(range);
      this.files.add(input.path);
    }
    if (EDIT_TOOLS.has(event.name) && event.status === 'failed' && MISSED_EDIT.test(String(asRecord(event.output).error ?? ''))) {
      this.missedEdits += 1;
    }
    if (CHECK_TOOLS.has(event.name) && (event.name === 'diagnostics' || CHECK_COMMAND.test(String(input.command ?? '')))) {
      const output = asRecord(event.output);
      // A refused command never ran, so it checked nothing.
      if (output.blocked !== true) {
        this.checks += 1;
        if (event.status === 'failed' || (typeof output.exitCode === 'number' && output.exitCode !== 0)) this.failedChecks += 1;
      }
    }
  }

  /**
   * How long one request took to answer with anything. Hardware that reuses what it has already read starts again in
   * seconds; one that reads the whole history every time takes longer the longer the run gets.
   */
  firstWord(ms: number): void {
    this.firstWords.push(Math.max(0, ms));
  }

  /** The line to show, or undefined for a run that used no tools. */
  summary(now = Date.now()): string | undefined {
    if (this.steps === 0) return undefined;
    this.stopWaiting(now);
    const waited = this.waitingMs >= 1_000 ? ` (${duration(this.waitingMs)} waiting for the hardware)` : '';
    const parts = [`${count(this.steps, 'step')} in ${duration(now - this.startedAt)}${waited}`];
    if (this.files.size) parts.push(`${count(this.files.size, 'file')} read${this.reReads ? `, ${count(this.reReads, 're-read')}` : ''}`);
    if (this.missedEdits) parts.push(`${count(this.missedEdits, 'edit')} missed`);
    if (this.checks) parts.push(`${count(this.checks, 'check')} run${this.failedChecks ? `, ${this.failedChecks} failed` : ''}`);
    if (this.folds) parts.push(`history folded ${this.folds === 1 ? 'once' : `${this.folds} times`}`);
    // Left out when every reply started at once, which says nothing worth reading.
    if (this.firstWords.some((ms) => ms >= 1_000)) {
      const sorted = [...this.firstWords].sort((a, b) => a - b);
      parts.push(`replies started after ${duration(sorted[Math.floor(sorted.length / 2)]!)} (longest ${duration(sorted.at(-1)!)})`);
    }
    return `This run: ${parts.join(' · ')}`;
  }

  private stopWaiting(now: number): void {
    if (this.waitingSince === undefined) return;
    this.waitingMs += Math.max(0, now - this.waitingSince);
    this.waitingSince = undefined;
  }
}

function count(value: number, noun: string): string {
  return `${value} ${noun}${value === 1 ? '' : 's'}`;
}

function duration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1_000));
  return seconds < 60 ? `${seconds} s` : `${Math.round(seconds / 60)} min`;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? value as Record<string, unknown> : {};
}
