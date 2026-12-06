import type { ConversationRecord } from '@kai/contracts';

export interface TaskSummary {
  files: Array<{ path: string; added: number; removed: number }>;
  digest: string[];
  finalText: string;
}

export function summariseTask(record: ConversationRecord): TaskSummary {
  const files = new Map<string, { path: string; added: number; removed: number }>();
  const digestLines: string[] = [];
  const assistantTurns = record.turns.filter((turn) => turn.role === 'assistant');

  for (const turn of record.turns) {
    for (const change of turn.fileChanges ?? []) {
      files.delete(change.path);
      files.set(change.path, { path: change.path, added: change.added, removed: change.removed });
    }
  }

  for (const turn of assistantTurns) {
    if (!turn.toolDigest) continue;
    digestLines.push(...turn.toolDigest.split(/\r?\n/).map((line) => line.trim()).filter(Boolean));
  }

  return {
    files: [...files.values()],
    digest: digestLines.slice(-12),
    finalText: assistantTurns.at(-1)?.text.slice(0, 400) ?? '',
  };
}

export function BuildTaskSummary({ record }: { record: ConversationRecord }) {
  const summary = summariseTask(record);
  if (summary.files.length === 0 && summary.digest.length === 0) return null;

  return (
    <details className="bwm-summary">
      <summary>What it did</summary>
      {summary.files.length > 0 && (
        <ul className="bwm-summary-files">
          {summary.files.map((file) => (
            <li key={file.path}>
              {file.path} <span>+{file.added}/-{file.removed}</span>
            </li>
          ))}
        </ul>
      )}
      {summary.digest.length > 0 && (
        <ul className="bwm-summary-digest">
          {summary.digest.map((line, index) => <li key={`${index}-${line}`}>{line}</li>)}
        </ul>
      )}
      {summary.finalText && <p>{summary.finalText}</p>}
    </details>
  );
}
