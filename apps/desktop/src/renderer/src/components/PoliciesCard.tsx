import { Plus, Trash2 } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { policyEntrySchema, type PolicyEntry } from '@kai/contracts';
import { IconButton } from './ui/IconButton';
import { Select } from './ui/Select';
import { UiButton } from './UiButton';
import { UiTextInput } from './UiTextInput';

const KIND_LABELS: Record<PolicyEntry['kind'], string> = {
  provider: 'Provider',
  mcp: 'MCP server',
  tool: 'Tool',
  skill: 'Skill',
};

/**
 * Settings > Policies (O8): the person's own deny-only list, things KAI must never use. A policy only ever forbids;
 * it never asks, and it overrides every access mode. Names for tools, MCP servers and skills may end in * to match
 * a prefix.
 */
export function PoliciesCard({ value, disabled, onChange }: { value: readonly PolicyEntry[]; disabled?: boolean; onChange: (next: PolicyEntry[]) => void }): ReactNode {
  const [kind, setKind] = useState<PolicyEntry['kind']>('tool');
  const [name, setName] = useState('');
  const [note, setNote] = useState('');
  const [problem, setProblem] = useState<string | null>(null);

  const add = (): void => {
    const parsed = policyEntrySchema.safeParse({ kind, name: name.trim(), ...(note.trim() ? { note: note.trim() } : {}) });
    if (!parsed.success) { setProblem(parsed.error.issues[0]?.message ?? 'This policy is not valid.'); return; }
    if (value.length >= 100) { setProblem('There can be at most 100 policies.'); return; }
    if (value.some((entry) => entry.kind === parsed.data.kind && entry.name.toLowerCase() === parsed.data.name.toLowerCase())) {
      setProblem(`There is already a ${KIND_LABELS[parsed.data.kind].toLowerCase()} policy called ${parsed.data.name}.`);
      return;
    }
    onChange([...value, parsed.data]);
    setName(''); setNote(''); setProblem(null);
  };

  return (
    <div className="policies-card">
      <p className="settings-note">Command-line Claude follows these policies. The other command-line agents refuse to start while a tool or MCP policy is set, because they cannot switch tools off.</p>
      {value.length === 0 && <p className="settings-note">No policies yet.</p>}
      {value.length > 0 && (
        <ul className="policies-list" aria-label="Policies">
          {value.map((entry, index) => (
            <li key={`${entry.kind}:${entry.name.toLowerCase()}:${index}`}>
              <span className="policies-kind">{KIND_LABELS[entry.kind]}</span>
              <span className="policies-name">{entry.name}</span>
              {entry.note && <small>{entry.note}</small>}
              <IconButton aria-label={`Remove policy ${entry.name}`} icon={<Trash2 size={13} />} disabled={disabled} onClick={() => onChange(value.filter((item, itemIndex) => itemIndex !== index))} />
            </li>
          ))}
        </ul>
      )}
      <div className="policies-add">
        <label className="field">
          <span>Type</span>
          <Select value={kind} aria-label="Policy type" disabled={disabled} onChange={(event) => setKind(event.target.value as PolicyEntry['kind'])}>
            <option value="provider">Provider</option>
            <option value="mcp">MCP server</option>
            <option value="tool">Tool</option>
            <option value="skill">Skill</option>
          </Select>
        </label>
        <label className="field"><span>Name</span><UiTextInput value={name} placeholder="web_* or openai" onChange={(event) => setName(event.target.value)} /></label>
        <label className="field"><span>Why (optional)</span><UiTextInput value={note} placeholder="We never send code to this provider" onChange={(event) => setNote(event.target.value)} /></label>
        <UiButton type="button" className="secondary-button" disabled={disabled || !name.trim()} onClick={add}><Plus size={13} /><span>Add policy</span></UiButton>
      </div>
      {problem && <p className="settings-note policies-problem" role="alert">{problem}</p>}
    </div>
  );
}