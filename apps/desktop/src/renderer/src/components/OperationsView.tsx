import { useEffect, useState, type ReactNode } from 'react';
import type { ProjectRecord, RecoveryResume } from '@kai/contracts';
import { CoordinationPanel } from './CoordinationPanel';
import { DiagnosticsPanel } from './DiagnosticsPanel';
import { RecoveryPanel } from './RecoveryPanel';
import { VerificationPanel } from './VerificationPanel';
import { UiButton } from './UiButton';
import { PageHeader } from './ui/PageHeader';

export type OperationsTab = 'recovery' | 'coordination' | 'verification' | 'diagnostics';

const TABS: Array<{ id: OperationsTab; label: string }> = [
  { id: 'recovery', label: 'Recovery' },
  { id: 'coordination', label: 'Active work' },
  { id: 'verification', label: 'Checks' },
  { id: 'diagnostics', label: 'Diagnostics' },
];

export function OperationsView({ initialTab, activeProject, onResume, onRecoveryChanged, onStopEverything }: {
  initialTab?: OperationsTab;
  activeProject: ProjectRecord | null;
  onResume: (resume: RecoveryResume) => Promise<void>;
  onRecoveryChanged: () => void;
  /** Ends every run and clears what a run that never returned left behind. Never disabled, by design. */
  onStopEverything: () => void;
}): ReactNode {
  const [tab, setTab] = useState<OperationsTab>(initialTab ?? 'recovery');
  useEffect(() => {
    if (initialTab) setTab(initialTab);
  }, [initialTab]);
  return (
    <div className="page-view ops-view">
      <PageHeader title="Operations" detail="Recovery, coordination and health for the work KAI is running" actions={<>{/* In the header rather than on a tab, so the way out of a stuck run is reachable from every section. It is
            deliberately never disabled: whatever is wrong, this is the control that should still work. */}
        <div className="page-actions">
          <UiButton type="button" className="secondary-button" onClick={onStopEverything} title="End every run and clear what an interrupted run left behind">Stop everything</UiButton>
        </div></>} />
      <div className="ops-tabs" role="tablist" aria-label="Operations sections">
        {TABS.map((item) => (
          <UiButton
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            className={`ops-tab ${tab === item.id ? 'active' : ''}`}
            onClick={() => {
              setTab(item.id);
            }}
          >{item.label}</UiButton>
        ))}
      </div>
      <div className="ops-board">
        {tab === 'recovery' && <section className="ops-section current"><RecoveryPanel onResume={onResume} onChanged={onRecoveryChanged} /></section>}
        {tab === 'coordination' && <section className="ops-section current"><CoordinationPanel /></section>}
        {tab === 'verification' && <section className="ops-section current"><VerificationPanel activeProject={activeProject} /></section>}
        {tab === 'diagnostics' && <section className="ops-section current"><DiagnosticsPanel activeProject={activeProject} /></section>}
      </div>
    </div>
  );
}
