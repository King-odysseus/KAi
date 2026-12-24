import { useEffect, useState, type ReactNode } from 'react';
import type { AppSettings, ModelLevel } from '@kai/contracts';
import { FlaskConical, Gauge } from 'lucide-react';
import { unwrap } from '../types';
import { Select } from './ui/Select';
import { UiButton } from './UiButton';

type Tier = ModelLevel['tier'];
const TIER_LABEL: Record<Tier, string> = { strong: 'Strong', capable: 'Capable', weak: 'Weak' };

/** Why a model runs at its level, in one short phrase. */
export function levelReason(level: ModelLevel): string {
  const base = level.source === 'manual' ? 'your choice'
    : level.source === 'benchmark' ? 'nightly benchmark'
      : level.source === 'probe' ? `quick test${level.probe ? ` (${level.probe.passed} of ${level.probe.total})` : ''}`
        : 'its name only, not yet tested';
  const moved = level.adjusted === 'up' ? ', raised by its real runs' : level.adjusted === 'down' ? ', lowered by its real runs' : '';
  const style = level.editStyle ? `; edits best with ${level.editStyle === 'patch' ? 'patches' : 'find-and-replace'}` : '';
  return `${base}${moved}${style}`;
}

/**
 * The level KAI runs each model at. Strong models are trusted to stop on their own and get few nudges; weak ones are
 * watched closely. The level comes from evidence; a person who knows better can set it here.
 */
export function ModelLevelsCard({ overrides, onChange, saveSlot }: {
  overrides: AppSettings['modelTierOverrides'];
  onChange: (next: AppSettings['modelTierOverrides']) => void;
  saveSlot: ReactNode;
}): ReactNode {
  const [levels, setLevels] = useState<ModelLevel[]>([]);
  const [testing, setTesting] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    void window.kaiDesktop.modelLevels().then(unwrap).then((next) => { if (live) setLevels(next); }).catch((caught: unknown) => { if (live) setError(caught instanceof Error ? caught.message : String(caught)); });
    return () => { live = false; };
  }, []);

  async function test(level: ModelLevel): Promise<void> {
    setError(null);
    setTesting(level.key);
    try {
      setLevels(unwrap(await window.kaiDesktop.testModel({ provider: level.provider, model: level.model })));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setTesting(null);
    }
  }

  return (
    <section className="settings-section span-two" aria-label="Model levels">
      <div className="section-title"><Gauge size={17} /><span>Model levels</span></div>
      <p className="settings-note">How closely KAI watches each model. A strong model is trusted to finish on its own; a weak one is nudged and checked more. The level comes from the nightly benchmark or a quick four-check test, and real runs move it up or down. Choose a level yourself to override it.</p>
      {error && <p className="settings-feedback error" role="alert">{error}</p>}
      {levels.length === 0 ? <p className="settings-note">No models yet. Run something, or set up a provider above.</p> : (
        <table className="automation-table model-levels">
          <thead><tr><th>Model</th><th>Level</th><th>Based on</th><th><span className="visually-hidden">Actions</span></th></tr></thead>
          <tbody>{levels.map((level) => {
            const chosen = overrides[level.key];
            return <tr key={level.key}>
              <td title={level.provider}>{level.model}</td>
              <td>
                <Select aria-label={`Level for ${level.model}`} value={chosen ?? 'auto'} onChange={(event) => {
                  const next = { ...overrides };
                  if (event.target.value === 'auto') delete next[level.key];
                  else next[level.key] = event.target.value as Tier;
                  onChange(next);
                }}>
                  <option value="auto">Measured{chosen ? '' : `: ${TIER_LABEL[level.tier]}`}</option>
                  <option value="strong">Strong</option>
                  <option value="capable">Capable</option>
                  <option value="weak">Weak</option>
                </Select>
              </td>
              <td className="wrap settings-note">{levelReason(level)}</td>
              <td>
                <UiButton type="button" className="secondary-button compact" disabled={testing !== null} onClick={() => void test(level)}>
                  <FlaskConical size={14} /><span>{testing === level.key ? 'Testing…' : 'Test now'}</span>
                </UiButton>
              </td>
            </tr>;
          })}</tbody>
        </table>
      )}
      {saveSlot}
    </section>
  );
}
