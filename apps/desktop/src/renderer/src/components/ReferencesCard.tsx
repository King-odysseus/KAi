import { FolderGit2, FolderOpen, Plus, Trash2 } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { referenceEntrySchema, type ReferenceEntry } from '@kai/contracts';
import { IconButton } from './ui/IconButton';
import { UiButton } from './UiButton';
import { UiTextInput } from './UiTextInput';

/**
 * Settings > References (O6): folders and repositories a model may read but not change. Each is offered after @ in
 * the composer. A project can add its own in .kai/references.json; those are listed in the composer, not here.
 */
export function ReferencesCard({ value, disabled, onChange }: { value: readonly ReferenceEntry[]; disabled?: boolean; onChange: (next: ReferenceEntry[]) => void }): ReactNode {
  const [name, setName] = useState('');
  const [location, setLocation] = useState('');
  const [description, setDescription] = useState('');
  const [problem, setProblem] = useState<string | null>(null);

  const add = (): void => {
    const trimmed = location.trim();
    const isGit = /^(?:https:\/\/|ssh:\/\/|git@)/.test(trimmed);
    const parsed = referenceEntrySchema.safeParse({ name: name.trim(), ...(isGit ? { gitUrl: trimmed } : { path: trimmed }), description });
    if (!parsed.success) { setProblem(parsed.error.issues[0]?.message ?? 'This reference is not valid.'); return; }
    if (value.some((entry) => entry.name.toLowerCase() === parsed.data.name.toLowerCase())) { setProblem(`There is already a reference called ${parsed.data.name}.`); return; }
    onChange([...value, parsed.data]);
    setName(''); setLocation(''); setDescription(''); setProblem(null);
  };

  return (
    <div className="references-card">
      {value.length === 0 && <p className="settings-note">No references yet.</p>}
      {value.length > 0 && (
        <ul className="references-list" aria-label="References">
          {value.map((entry) => (
            <li key={entry.name}>
              {entry.gitUrl ? <FolderGit2 size={14} aria-hidden="true" /> : <FolderOpen size={14} aria-hidden="true" />}
              <span className="references-name">@{entry.name}</span>
              <span className="references-location" title={entry.gitUrl ?? entry.path}>{entry.gitUrl ?? entry.path}</span>
              {entry.description && <small>{entry.description}</small>}
              <IconButton aria-label={`Remove reference ${entry.name}`} icon={<Trash2 size={13} />} disabled={disabled} onClick={() => onChange(value.filter((item) => item.name !== entry.name))} />
            </li>
          ))}
        </ul>
      )}
      <div className="references-add">
        <label className="field"><span>Name</span><UiTextInput value={name} placeholder="docs" onChange={(event) => setName(event.target.value)} /></label>
        <label className="field"><span>Folder or git address</span><UiTextInput value={location} placeholder="C:\\code\\shared-docs or https://github.com/org/repo" onChange={(event) => setLocation(event.target.value)} /></label>
        <label className="field"><span>What it is</span><UiTextInput value={description} placeholder="The design system the app must follow" onChange={(event) => setDescription(event.target.value)} /></label>
        <UiButton type="button" className="secondary-button" disabled={disabled || !name.trim() || !location.trim()} onClick={add}><Plus size={13} /><span>Add reference</span></UiButton>
      </div>
      {problem && <p className="settings-note references-problem" role="alert">{problem}</p>}
    </div>
  );
}
