import type { LearningReadiness, LearningTutorRequest } from '@kai/contracts';

export interface ExplainChangeDiff {
  path: string;
  diff: string;
}

export type ExplainChangeSource = 'guided-build' | 'auto';

export const EXPLAIN_CHANGE_DIFF_LIMIT = 10_000;
const MAX_DIFFS = 8;

export function shouldOfferExplainChange(input: {
  source: ExplainChangeSource;
  checkPassed: boolean;
  diffs: readonly ExplainChangeDiff[];
  readiness: LearningReadiness | null | undefined;
}): boolean {
  const readiness = input.readiness;
  return input.checkPassed
    && input.diffs.some(({ diff }) => diff.trim().length > 0)
    && Boolean(readiness?.ready && readiness.enabled && (readiness.host === 'this-computer' || readiness.host === 'own-hardware'));
}

export function buildExplainChangeRequest(input: {
  projectId: string;
  diffs: readonly ExplainChangeDiff[];
  question?: string;
  requestId?: string;
}): { request: LearningTutorRequest; cut: boolean } {
  const selected = input.diffs.filter(({ diff }) => diff.trim()).slice(0, MAX_DIFFS);
  const chunks: string[] = [];
  let remaining = EXPLAIN_CHANGE_DIFF_LIMIT;
  let cut = selected.length < input.diffs.filter(({ diff }) => diff.trim()).length;
  for (const item of selected) {
    if (remaining <= 0) { cut = true; break; }
    const header = `\n--- ${item.path} ---\n`;
    const available = Math.max(0, remaining - header.length);
    const body = item.diff.slice(0, available);
    if (body.length < item.diff.length) cut = true;
    chunks.push(`${header}${body}`);
    remaining -= header.length + body.length;
  }
  const code = chunks.join('').trim();
  const note = cut ? 'The diff was shortened to fit a local tutor request. Explain only what is visible and say that some changes may be missing.' : 'Explain only what is visible in these diffs.';
  return {
    cut,
    request: {
      ...(input.requestId ? { requestId: input.requestId } : {}),
      projectId: input.projectId,
      action: 'explain-change',
      assistance: 'guided',
      // Only the diff is read. The scope needs a file to name, and the first changed one is it.
      scope: 'active-file',
      ...(selected[0] ? { filePath: selected[0].path } : {}),
      code,
      question: input.question?.trim() || 'Explain this change',
      conversationContext: `This is a short post-check lesson about a completed code change. Ground the explanation in the supplied unified diff, name the files and describe the purpose and important mechanics. Do not invent unseen behavior. ${note}`,
    },
  };
}
