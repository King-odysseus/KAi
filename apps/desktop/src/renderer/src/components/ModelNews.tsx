import { Plus, Search } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import type { AppSettings, ModelFind } from '@kai/contracts';
import { unwrap } from '../types';
import { UiButton } from './UiButton';

/** Searches the web for model names KAI does not have. Nothing is added until the person picks it. */
export function ModelNews({ added, onAdd }: { added: AppSettings['addedAgentModels']; onAdd: (next: AppSettings['addedAgentModels']) => void }): ReactNode {
  const [finds, setFinds] = useState<ModelFind[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const check = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      setFinds(await window.kaiDesktop.findNewModels().then(unwrap));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col items-start gap-1.5 text-xs">
      <UiButton type="button" className="secondary-button" disabled={busy} onClick={() => void check()}><Search size={13} aria-hidden="true" /><span>{busy ? 'Searching...' : 'Check for new models'}</span></UiButton>
      <small className="text-[var(--text-muted)]">DeepSeek reads web search results. Check the linked page before adding a name.</small>
      {error && <p className="studio-notice error" role="alert">{error}</p>}
      {finds?.length === 0 && <p role="status">No model names found that KAI does not already have.</p>}
      {finds?.map((find) => {
        const has = added[find.agent]?.includes(find.model) ?? false;
        return (
          <div key={find.model} className="flex flex-wrap items-center gap-2">
            <strong>{find.model}</strong>
            <span>{find.agent}</span>
            <a href={find.url} target="_blank" rel="noreferrer">{find.title || find.url}</a>
            <UiButton type="button" className="secondary-button" disabled={has} onClick={() => onAdd({ ...added, [find.agent]: [...(added[find.agent] ?? []), find.model] })}><Plus size={12} aria-hidden="true" /><span>{has ? 'Added' : 'Add'}</span></UiButton>
          </div>
        );
      })}
    </div>
  );
}
