import { memo, useState, type ReactNode } from 'react';
import { Check, ChevronDown, Loader2, Minus, X } from 'lucide-react';
import type { PersistedEvent } from '@kai/contracts';
import { toolCallStatus } from './ToolCallCard';

type ToolCallEvent = Extract<PersistedEvent, { type: 'tool.call' }>;

const SHELL_TOOLS = /(?:^|_)(?:run_command|bash|shell_command|terminal_run|terminal_start|terminal_write|run)$/i;
/** How much of a command's output is kept on screen: its tail, the way a terminal reads. */
const OUTPUT_LINES = 14;

/** The tool's plain name: `mcp_kai-terminal_terminal_run` reads as `terminal run`. */
export function toolPlainName(name: string): string {
  return name.replace(/^mcp_{1,2}[^_]+(?:-[^_]+)*_{1,2}/, '').replace(/_/g, ' ');
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

/** What the call was given, as one line or a short block: the command for a shell, otherwise its main argument. */
export function stepInput(event: ToolCallEvent): string {
  const input = record(event.input);
  if (!input) return typeof event.input === 'string' ? event.input : '';
  for (const key of ['command', 'cmd', 'path', 'file_path', 'pattern', 'query', 'url', 'question', 'text', 'keys']) {
    const value = input[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  const entries = Object.entries(input).filter(([, value]) => value !== undefined && value !== null && value !== '');
  if (!entries.length) return '';
  return entries.map(([key, value]) => `${key}: ${typeof value === 'string' ? value : JSON.stringify(value)}`).join('\n');
}

/** What the call gave back, as text, whatever shape the tool answered in. */
export function stepOutput(output: unknown): string {
  if (output === undefined || output === null) return '';
  if (typeof output === 'string') return output;
  if (Array.isArray(output)) return output.map((item) => stepOutput(item)).filter(Boolean).join('\n');
  const value = record(output);
  if (!value) return String(output);
  if (typeof value.text === 'string') return value.text;
  if (value.content !== undefined) return stepOutput(value.content);
  const parts = [value.output, value.stdout, value.stderr, value.result, value.error, value.message]
    .filter((part): part is string => typeof part === 'string' && part.trim().length > 0);
  if (parts.length) return parts.join('\n');
  return JSON.stringify(output, null, 2);
}

function tailLines(text: string, count: number): { text: string; hidden: number } {
  const lines = text.replace(/\s+$/, '').split(/\r?\n/);
  if (lines.length <= count) return { text: lines.join('\n'), hidden: 0 };
  return { text: lines.slice(-count).join('\n'), hidden: lines.length - count };
}

function statusIcon(mark: ReturnType<typeof toolCallStatus>['mark']): ReactNode {
  if (mark === 'check') return <Check size={12} className="text-[var(--accent-text,var(--mint))]" />;
  if (mark === 'x') return <X size={12} className="text-[var(--red)]" />;
  if (mark === 'dash') return <Minus size={12} className="text-[var(--text-dim)]" />;
  return <Loader2 size={12} className="spin text-[var(--amber)]" />;
}

/**
 * One tool call as its own block, the way a Claude session shows it: the tool and what it was pointed at on one line,
 * then what went in and what came out. A shell command shows both straight away; any other tool keeps its result
 * behind the line until it is opened, so a run of file reads does not push the reply off the screen.
 */
export const ToolStepBlock = memo(function ToolStepBlock({ event, runActive }: { event: ToolCallEvent; runActive: boolean }): ReactNode {
  const shell = SHELL_TOOLS.test(event.name);
  const [open, setOpen] = useState<boolean | null>(null);
  const status = toolCallStatus(event.status, runActive);
  const input = stepInput(event);
  const output = stepOutput(event.output);
  const shown = open ?? shell;
  const tail = tailLines(output, OUTPUT_LINES);
  const failed = event.status === 'failed';
  const summary = input.replace(/\s+/g, ' ').trim();
  return (
    <section className={`my-1.5 overflow-hidden rounded-md border ${failed ? 'border-[var(--red)]' : 'border-[var(--border-soft)]'} bg-[var(--bg-panel)]`} aria-label={`${toolPlainName(event.name)}: ${status.word}`}>
      <button
        type="button"
        className="flex w-full min-w-0 cursor-pointer items-center gap-2 border-0 bg-transparent px-2.5 py-1.5 text-left text-xs text-[var(--text-muted)] hover:bg-[var(--bg-hover)]"
        aria-expanded={shown}
        onClick={() => setOpen(!shown)}
      >
        <ChevronDown size={12} className={`shrink-0 text-[var(--text-dim)] transition-transform ${shown ? '' : '-rotate-90'}`} />
        <strong className="shrink-0 font-semibold text-[var(--text)]">{toolPlainName(event.name)}</strong>
        {!shown && summary && <span className="min-w-0 truncate font-mono text-[11px] text-[var(--text-dim)]" title={input}>{summary}</span>}
        <span className="ml-auto flex shrink-0 items-center gap-1 text-[11px] text-[var(--text-dim)]">{statusIcon(status.mark)}{status.word}</span>
      </button>
      {shown && (
        <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 border-t border-[var(--border-soft)] px-2.5 py-2 font-mono text-[11px] leading-relaxed">
          {input && <>
            <span className="select-none text-[11px] font-semibold text-[var(--text-dim)]">IN</span>
            <pre className="m-0 max-h-40 overflow-auto whitespace-pre-wrap break-words text-[var(--text)]">{input}</pre>
          </>}
          <span className="select-none text-[11px] font-semibold text-[var(--text-dim)]">OUT</span>
          <pre className={`m-0 max-h-64 overflow-auto whitespace-pre-wrap break-words ${failed ? 'text-[var(--red)]' : 'text-[var(--text-muted)]'}`}>
            {tail.hidden > 0 && <span className="text-[var(--text-dim)]">{`… ${tail.hidden} earlier line${tail.hidden === 1 ? '' : 's'}\n`}</span>}
            {tail.text || (status.mark === 'spin' ? 'Running…' : 'No output')}
          </pre>
        </div>
      )}
    </section>
  );
});
