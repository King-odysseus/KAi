import { useEffect, useState } from 'react';
import type { PersistedEvent } from '@kai/contracts';

const VERBS: Record<string, string> = {
  read_file: 'Reading', outline_file: 'Looking over', search_files: 'Searching', list_files: 'Listing', run_command: 'Running',
  write_file: 'Writing', create_file: 'Creating', replace_in_file: 'Editing', multi_edit: 'Editing', diagnostics: 'Checking types',
};

/** What a tool call is doing, in a few words. */
export function activityLine(event: PersistedEvent): string | null {
  if (event.type === 'agent.lifecycle') return event.detail?.startsWith('Waiting for your hardware:') ? event.detail : null;
  if (event.type === 'tool.call' && event.status === 'updated') {
    const progress = event.output && typeof event.output === 'object' ? (event.output as Record<string, unknown>).progress : undefined;
    return typeof progress === 'string' && progress.trim() ? `Helper: ${progress.trim().slice(0, 120)}` : null;
  }
  if (event.type !== 'tool.call' || event.status !== 'started') return null;
  const input = event.input && typeof event.input === 'object' ? event.input as Record<string, unknown> : {};
  const what = [input.path, input.file_path, input.query, input.pattern, input.command].find((value) => typeof value === 'string' && value.trim());
  const verb = VERBS[event.name] ?? event.name.replace(/_/g, ' ');
  return what ? `${verb} ${String(what).replace(/\s+/g, ' ').slice(0, 90)}` : verb;
}

export const elapsed = (ms: number): string => {
  const seconds = Math.max(0, Math.round(ms / 1_000));
  return seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
};

/** The latest thing a run did, how many steps it has taken, and how long it has been watched. Null id: nothing runs. */
export function useRunActivity(conversationId: string | null, since?: string): { line: string; steps: number; time: string } {
  const [line, setLine] = useState('');
  const [steps, setSteps] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const [watched, setWatched] = useState(() => Date.now());

  useEffect(() => {
    setLine('');
    setSteps(0);
    setWatched(Date.now());
    if (!conversationId) return undefined;
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    const off = window.kaiDesktop.onAgentEvent?.(({ conversationId: id, event }) => {
      if (id !== conversationId) return;
      const next = activityLine(event);
      if (next) setLine(next);
      if (event.type === 'tool.call' && event.status === 'started') setSteps((count) => count + 1);
    });
    return () => { window.clearInterval(timer); off?.(); };
  }, [conversationId]);

  const start = since ? Date.parse(since) : watched;
  return { line, steps, time: conversationId ? elapsed(now - start) : '' };
}
