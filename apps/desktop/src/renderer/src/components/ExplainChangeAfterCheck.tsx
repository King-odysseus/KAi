import { useEffect, useState, type ReactNode } from 'react';
import type { LearningReadiness } from '@kai/contracts';
import { ExplainChangeOffer } from './ExplainChangeOffer';
import type { ExplainChangeDiff, ExplainChangeSource } from './explain-change';
import { collectDiffs } from './guided-build-evidence';

/**
 * Gathers what the "Explain this change" offer needs once a check has passed: which tutor would answer, and the real
 * diff. Both are read locally; nothing is sent to a model until the person asks. Give it a `key` per finished change.
 */
export function ExplainChangeAfterCheck({ projectId, source, where = '' }: {
  projectId: string;
  source: ExplainChangeSource;
  where?: string;
}): ReactNode {
  const [loaded, setLoaded] = useState<{ readiness: LearningReadiness; diffs: ExplainChangeDiff[] } | null>(null);
  useEffect(() => {
    let current = true;
    void (async () => {
      const readiness = await window.kaiDesktop.learningReadiness();
      if (!readiness.ok) return;
      const diffs = await collectDiffs(projectId, where, []);
      if (current) setLoaded({ readiness: readiness.data, diffs });
    })().catch(() => undefined);
    return () => { current = false; };
  }, [projectId, where]);
  return loaded
    ? <ExplainChangeOffer source={source} checkPassed diffs={loaded.diffs} projectId={projectId} readiness={loaded.readiness} />
    : null;
}
