import { BellRing, ChevronDown, ScrollText } from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import { buildDecisions, type CrewRun } from '@kai/contracts';
import { UiButton } from './UiButton';

/**
 * Two short lists for the person, kept out of the way: what reviewers noticed that did not stop a task (so a worry about
 * an upgrade does not send work round in circles, and is not lost either), and the decisions made on this crew.
 */
export function CrewNotes({ run, busy, onClear }: { run: CrewRun; busy: boolean; onClear: () => void }): ReactNode {
  const decisions = useMemo(() => buildDecisions(run), [run]);
  const notesStateKey = `kai.crew-notes.${run.id}.open`;
  const [notesOpen, setNotesOpen] = useState(() => {
    try { return window.localStorage.getItem(notesStateKey) === 'true'; } catch { return false; }
  });
  const roleLabel = (id: string): string => run.config.roles.find((role) => role.id === id)?.label ?? id;
  const taskTitle = (id: string): string => run.tasks.find((task) => task.id === id)?.title ?? id;
  const toggleNotes = (): void => {
    setNotesOpen((open) => {
      const next = !open;
      try { window.localStorage.setItem(notesStateKey, String(next)); } catch { /* keep this toggle usable when storage is unavailable */ }
      return next;
    });
  };
  if (run.notes.length === 0 && decisions.length === 0) return null;
  return (
    <section className="ops-panel crew-notes" aria-label="Notes and decisions">
      {run.notes.length > 0 && (
        <div className="crew-notes-disclosure">
          <button type="button" className="crew-notes-toggle" aria-expanded={notesOpen} onClick={toggleNotes}>
            <BellRing size={14} aria-hidden="true" /><span>Notes for you ({run.notes.length})</span>
            <small>{notesOpen ? 'Hide notes' : 'Show notes'}</small><ChevronDown size={14} aria-hidden="true" />
          </button>
          {notesOpen && <div className="crew-notes-content">
          <p className="tasks-tab-help">Things the reviewers noticed. None of them stopped a task; they are here for you to decide on.</p>
          <ul className="crew-list">
            {run.notes.map((note) => <li key={note.id}><strong>{roleLabel(note.role)}</strong> on “{taskTitle(note.taskId)}”: {note.text}</li>)}
          </ul>
          <UiButton type="button" className="secondary-button" disabled={busy} onClick={onClear}>Clear notes</UiButton>
          </div>}
        </div>
      )}
      {decisions.length > 0 && (
        <details>
          <summary><ScrollText size={14} /> Decisions so far ({decisions.length})</summary>
          <ul className="crew-list">
            {decisions.slice(-40).map((item, index) => <li key={`${item.at}-${index}`}><small>{new Date(item.at).toLocaleString()}</small> {item.kind === 'learned' ? 'Learned: ' : ''}{item.text}</li>)}
          </ul>
        </details>
      )}
    </section>
  );
}
