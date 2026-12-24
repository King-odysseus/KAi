import { useEffect, useState, type ReactNode } from 'react';
import type { BenchmarkNightlySettings, BenchmarkOverview, BenchmarkTarget } from '@kai/contracts';
import { Play } from 'lucide-react';
import { unwrap } from '../types';
import { targetFor, type Runner } from './benchmark-runners';
import { nightRows, regressionLine, type NightRow } from './benchmark-nights-view';
import { Switch } from './ui/Switch';
import { UiButton } from './UiButton';
import { UiTextInput } from './UiTextInput';

const EMPTY: BenchmarkOverview = { nights: [], regressions: [], running: false };

const sameTarget = (a: BenchmarkTarget, b: BenchmarkTarget): boolean =>
  a.agent === b.agent && a.execution === b.execution && (a.apiConnection?.provider ?? '') === (b.apiConnection?.provider ?? '')
  && (a.apiConnection?.credentialId ?? '') === (b.apiConnection?.credentialId ?? '') && (a.model ?? '') === (b.model ?? '');

/** Passes per night as small bars, so a drop shows at a glance. */
function Trend({ row }: { row: NightRow }): ReactNode {
  const height = 16;
  return (
    <svg className="benchmark-trend" width={row.trend.length * 5} height={height} role="img" aria-label={`Passed per night: ${row.trend.map((night) => `${night.passed} of ${night.total}`).join(', ')}`}>
      {row.trend.map((night, index) => {
        const bar = night.total > 0 ? Math.max(2, Math.round((night.passed / night.total) * height)) : 2;
        return <rect key={night.at} x={index * 5} y={height - bar} width={4} height={bar} rx={1} fill="currentColor" opacity={index === row.trend.length - 1 ? 1 : 0.45}><title>{`${night.night}: ${night.passed} of ${night.total}`}</title></rect>;
      })}
    </svg>
  );
}

/**
 * The nightly benchmark: the same tasks, every night, for the models the person ticks, so a change to KAI can be
 * judged by its scores instead of a guess. Off until switched on. It waits behind any run of the person's own.
 */
export function NightlyBenchmark({ choices }: { choices: readonly Runner[] }): ReactNode {
  const [config, setConfig] = useState<BenchmarkNightlySettings | null>(null);
  const [overview, setOverview] = useState<BenchmarkOverview>(EMPTY);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const [settings, latest] = await Promise.all([window.kaiDesktop.getSettings().then(unwrap), window.kaiDesktop.benchmarkOverview().then(unwrap)]);
        if (!live) return;
        setConfig(settings.benchmarkNightly);
        setOverview(latest);
        setRunning(latest.running);
      } catch (caught) {
        if (live) setError(caught instanceof Error ? caught.message : String(caught));
      }
    })();
    return () => { live = false; };
  }, []);

  async function save(next: BenchmarkNightlySettings): Promise<void> {
    setError(null);
    setConfig(next);
    try {
      unwrap(await window.kaiDesktop.updateSettings({ benchmarkNightly: next }));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    }
  }

  async function runNow(): Promise<void> {
    setError(null);
    setRunning(true);
    try {
      setOverview(unwrap(await window.kaiDesktop.runBenchmarkNight()));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setRunning(false);
    }
  }

  if (!config) return error ? <p className="settings-feedback error" role="alert">{error}</p> : null;
  const ticked = (runner: Runner) => config.targets.some((target) => sameTarget(target, targetFor(runner)));
  const toggle = (runner: Runner, on: boolean) => void save({
    ...config,
    targets: on ? [...config.targets, targetFor(runner)] : config.targets.filter((target) => !sameTarget(target, targetFor(runner))),
  });
  const rows = nightRows(overview);

  return (
    <div className="benchmark-nightly">
      <div className="settings-subsection-title"><span>Every night</span></div>
      <p className="settings-note">Runs both task sets for each ticked model while KAI is open, one task at a time, and keeps the scores for 90 days. It waits for any run of yours to finish first. A paid provider charges for these runs.</p>
      {error && <p className="settings-feedback error" role="alert">{error}</p>}
      <div className="automation-row-actions">
        <label className="toggle-inline">
          <Switch checked={config.enabled} aria-label="Run the benchmark every night" onChange={(event) => void save({ ...config, enabled: event.target.checked })} />
          <span>Run every night at</span>
        </label>
        <UiTextInput type="time" className="benchmark-time" aria-label="Nightly benchmark time" value={config.at} onChange={(event) => { if (/^\d{2}:\d{2}$/.test(event.target.value)) void save({ ...config, at: event.target.value }); }} />
        <UiButton type="button" className="secondary-button compact" disabled={running || config.targets.length === 0} onClick={() => void runNow()}>
          <Play size={14} /><span>{running ? 'Running…' : 'Run tonight\u2019s now'}</span>
        </UiButton>
      </div>
      {choices.length > 0 && <fieldset className="benchmark-targets">
        <legend className="settings-note">Test these models</legend>
        {choices.map((runner) => <label key={runner.key} className="toggle-inline">
          <input type="checkbox" checked={ticked(runner)} onChange={(event) => toggle(runner, event.target.checked)} />
          <span>{runner.label}{runner.model ? ` · ${runner.model}` : ''}</span>
        </label>)}
      </fieldset>}
      {config.enabled && config.targets.length === 0 && <p className="settings-note">Tick at least one model for the nightly run to do anything.</p>}
      {rows.length > 0 && <table className="automation-table">
        <thead><tr><th>Model</th><th>Last night</th><th>Trend</th><th><span className="visually-hidden">Actions</span></th></tr></thead>
        <tbody>{rows.map((row) => <tr key={row.key}>
          <td>{row.label}</td>
          <td>{row.latest.passed} of {row.latest.total}</td>
          <td className={row.regression ? 'fail' : ''}><Trend row={row} /></td>
          <td className={row.regression ? 'fail wrap' : 'settings-note wrap'}>{row.regression ? regressionLine(row.regression) : `KAI ${row.latest.kaiVersion}, ${row.latest.night}`}</td>
        </tr>)}</tbody>
      </table>}
    </div>
  );
}
