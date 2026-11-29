import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { EvalOverview, EvalRunInput } from '@kai/contracts';
import { Play, Square } from 'lucide-react';
import { unwrap } from '../types';
import { providerChoiceKey, workspaceProviders } from '../conversation-api-provider';
import { benchmarkScores, resultLabel } from './benchmark-score';
import { buildLeadModelInventory } from './lead-model-selection';
import { Select } from './ui/Select';
import { UiButton } from './UiButton';
import { UiTextInput } from './UiTextInput';

type Runner = Pick<EvalRunInput, 'agent' | 'execution' | 'apiConnection'> & { key: string; label: string; model: string };

const duration = (ms: number): string => (ms < 60_000 ? `${Math.max(1, Math.round(ms / 1_000))} sec` : `${Math.round(ms / 60_000)} min`);

/** Everything that can be asked to do the benchmark: each ready API provider and each ready command-line agent. */
async function runners(): Promise<Runner[]> {
  const [settings, credentials, agents] = await Promise.all([
    window.kaiDesktop.getSettings().then(unwrap),
    window.kaiDesktop.credentialStatus().then(unwrap),
    window.kaiDesktop.agentCapabilities().then(unwrap),
  ]);
  const inventory = buildLeadModelInventory({ settings, credentialIds: credentials.ids, agents });
  const api = workspaceProviders(inventory.apiProviders, settings.directApi, null)
    .filter((item) => item.available)
    .map((item): Runner => ({
      key: providerChoiceKey(item),
      label: `${item.label} (${item.tier})`,
      model: item.defaultModel,
      agent: 'claude',
      execution: 'api',
      apiConnection: { provider: item.provider, credentialId: item.credentialId, ...(item.baseUrl ? { baseUrl: item.baseUrl } : {}) },
    }));
  const cli = inventory.cliAgents
    .filter((item) => item.available)
    .map((item): Runner => ({ key: `cli:${item.agent}`, label: `${item.label} (command line)`, model: '', agent: item.agent, execution: 'cli' }));
  return [...api, ...cli];
}

/**
 * The starter benchmark: ten small tasks, run one after another on a chosen model, each in a disposable copy. It is
 * how KAI knows what a model can be trusted with.
 */
export function BenchmarkCard(): ReactNode {
  const [choices, setChoices] = useState<Runner[]>([]);
  const [chosen, setChosen] = useState('');
  const [model, setModel] = useState('');
  const [projectId, setProjectId] = useState<string | null>(null);
  const [hardProjectId, setHardProjectId] = useState<string | null>(null);
  const [setChoice, setSetChoice] = useState<'starter' | 'hard'>('starter');
  const [overview, setOverview] = useState<EvalOverview>({ cases: [], results: [] });
  const [progress, setProgress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const stopping = useRef(false);

  const pick = (list: Runner[], key: string): void => {
    setChosen(key);
    setModel(list.find((item) => item.key === key)?.model ?? '');
  };

  const load = useCallback(async () => {
    const setup = unwrap(await window.kaiDesktop.setupBenchmark());
    const id = setup.projectId;
    setProjectId(id);
    setHardProjectId(setup.hardProjectId ?? null);
    setOverview(unwrap(await window.kaiDesktop.listEvals(setup.hardProjectId && setChoice === 'hard' ? setup.hardProjectId : id)));
    return id;
  }, [setChoice]);

  async function chooseSet(choice: 'starter' | 'hard'): Promise<void> {
    setSetChoice(choice);
    const id = choice === 'hard' ? hardProjectId : projectId;
    if (!id) return;
    try { setOverview(unwrap(await window.kaiDesktop.listEvals(id))); }
    catch (caught) { setError(caught instanceof Error ? caught.message : String(caught)); }
  }

  async function open(): Promise<void> {
    setError(null);
    try {
      const list = await runners();
      setChoices(list);
      pick(list, list[0]?.key ?? '');
      await load();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    }
  }

  async function runAll(): Promise<void> {
    const runner = choices.find((item) => item.key === chosen);
    if (!runner) return;
    stopping.current = false;
    setError(null);
    try {
      const id = (setChoice === 'hard' ? hardProjectId : projectId) ?? await load();
      const cases = unwrap(await window.kaiDesktop.listEvals(id)).cases;
      for (const [index, testCase] of cases.entries()) {
        if (stopping.current) break;
        setProgress(`Task ${index + 1} of ${cases.length}: ${testCase.name}`);
        unwrap(await window.kaiDesktop.runEval({
          projectId: id,
          caseId: testCase.id,
          agent: runner.agent,
          execution: runner.execution,
          route: 'direct',
          ...(model.trim() ? { model: model.trim() } : {}),
          ...(runner.apiConnection ? { apiConnection: { ...runner.apiConnection, ...(model.trim() ? { model: model.trim() } : {}) } } : {}),
        }));
        setOverview(unwrap(await window.kaiDesktop.listEvals(id)));
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setProgress(null);
    }
  }

  useEffect(() => () => { stopping.current = true; }, []);

  const scores = benchmarkScores(overview.cases, overview.results, setChoice === 'hard');
  const runner = choices.find((item) => item.key === chosen);
  return (
    <div className="automation-card">
      <div className="settings-subsection-title"><span>Model benchmark</span></div>
      <p className="settings-note">
        Ten small development tasks, one after another, each in a disposable copy. A task passes when its own check does. Nothing waits for you, and a task stops after 20 minutes. Keep this page open while it runs. A paid provider charges for these runs. Needs Node and Git.
      </p>
      {error && <p className="settings-feedback error" role="alert">{error}</p>}
      {!projectId ? <UiButton type="button" className="secondary-button compact" onClick={() => void open()}>Set up the benchmark</UiButton> : <>
        <div className="automation-row-actions">
          <Select aria-label="Benchmark set" value={setChoice} disabled={progress !== null} onChange={(event) => void chooseSet(event.target.value as 'starter' | 'hard')}>
            <option value="starter">Starter set (first check)</option>
            {hardProjectId && <option value="hard">Harder set</option>}
          </Select>
          <span className="settings-note">Scores shown for the {setChoice === 'hard' ? 'harder set' : 'starter set (first check)'}</span>
        </div>
        <div className="automation-row-actions">
          <Select aria-label="Run the benchmark on" value={chosen} disabled={progress !== null} onChange={(event) => pick(choices, event.target.value)}>
            {choices.map((item) => <option key={item.key} value={item.key}>{item.label}</option>)}
          </Select>
          <UiTextInput aria-label="Benchmark model" value={model} disabled={progress !== null} placeholder="Default model" onChange={(event) => setModel(event.target.value)} />
          {progress === null
            ? <UiButton type="button" className="primary-button compact" disabled={!runner} onClick={() => void runAll()}><Play size={14} /><span>Run all {overview.cases.length}</span></UiButton>
            : <UiButton type="button" className="secondary-button compact" onClick={() => { stopping.current = true; setProgress('Stopping after this task…'); }}><Square size={14} /><span>Stop after this task</span></UiButton>}
        </div>
        {progress && <p className="settings-note" role="status">{progress}</p>}
        {choices.length === 0 && <p className="settings-note">No model is ready. Set up a provider or a command-line agent in Settings first.</p>}
        {scores.length > 0 && <table className="automation-table">
          <thead><tr><th>Set</th><th>Model</th><th>Passed</th><th>Time</th><th>Cost</th><th>Unattended</th></tr></thead>
          <tbody>{scores.map((score) => <tr key={score.label}>
            <td>{setChoice === 'hard' ? 'Harder' : 'Starter (first check)'}</td>
            <td>{score.label}</td>
            <td>{score.passed} of {score.total}{score.tried < score.total ? ` (${score.tried} tried)` : ''}</td>
            <td>{duration(score.durationMs)}</td>
            <td>{score.costUsd === undefined ? '-' : `$${score.costUsd.toFixed(2)}`}</td>
            <td className={score.meetsGate ? 'pass' : ''}>{score.meetsGate ? 'Ready' : 'Not yet'}</td>
          </tr>)}</tbody>
        </table>}
        {overview.results.length > 0 && <details className="settings-subsection">
          <summary>Each result</summary>
          <table className="automation-table">
            <tbody>{overview.results.slice(0, 40).map((result) => <tr key={result.id} title={result.error ?? result.outputTail}>
              <td>{overview.cases.find((item) => item.id === result.caseId)?.name ?? 'Removed task'}</td>
              <td>{resultLabel(result)}</td>
              <td className={result.passed ? 'pass' : 'fail'}>{result.passed ? 'Passed' : result.agentCompleted ? 'Failed' : 'Did not finish'}</td>
              <td>{duration(result.durationMs)}</td>
            </tr>)}</tbody>
          </table>
        </details>}
      </>}
    </div>
  );
}
