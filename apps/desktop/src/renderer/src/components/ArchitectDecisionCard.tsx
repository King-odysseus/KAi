import { CircleHelp } from 'lucide-react';
import { type ReactNode } from 'react';
import type { ArchitectStatus } from '@kai/contracts';
import { UiButton } from './UiButton';
import { decisionCopy } from './architect-decision';

/**
 * The card the Workspace chat stream shows when an Architect / Implementer run is parked and needs a decision. It
 * lives in the conversation, after the last message, so the question is read where the work is instead of squeezed
 * into one crowded composer line. The buttons call the same IPC the composer line always called.
 */
export function ArchitectDecisionCard({ status }: { status: ArchitectStatus | null }): ReactNode {
  if (!status || status.phase !== 'waiting-for-you') return null;
  const copy = decisionCopy(status);
  const conversationId = status.conversationId;
  const answer = (carryOn: boolean, takeOffer?: boolean): void => {
    void window.kaiDesktop.answerArchitect({ conversationId, carryOn, ...(takeOffer ? { takeOffer: true } : {}) });
  };
  // What each side last said, the same two lines the composer log showed, so the back-and-forth stays readable.
  const lastBy = (role: 'architect' | 'implementer'): string | null => [...status.log].reverse().find((entry) => entry.role === role)?.text ?? null;
  const guidance = lastBy('architect');
  const answerText = lastBy('implementer');
  return (
    <section
      className="my-3 flex flex-col gap-2.5 rounded-[var(--radius-card)] border border-[color:var(--waiting)] bg-[var(--bg-panel)] p-3.5 text-xs text-[var(--text)]"
      role="group"
      aria-label="KAI needs your decision"
    >
      <header className="flex items-center gap-2 text-sm font-semibold text-[var(--waiting)]">
        <CircleHelp size={16} aria-hidden="true" />
        <span>KAI needs your decision</span>
      </header>
      {copy.whatHappened && <p className="m-0 leading-snug">{copy.whatHappened}</p>}
      {copy.why.map((line) => <p key={line} className="m-0 leading-snug text-[var(--text-muted)]">{line}</p>)}
      {copy.suggestion && <p className="m-0 font-medium text-[var(--waiting)]">{copy.suggestion}</p>}
      <div className="mt-1 flex flex-wrap items-start gap-2.5">
        <span className="flex min-w-0 flex-col gap-1">
          <UiButton
            type="button"
            className={`whitespace-normal ${copy.primary === 'continue' ? 'primary-button' : 'secondary-button'}`}
            onClick={() => answer(true)}
          >
            Continue
          </UiButton>
          <small className="text-[11px] leading-snug text-[var(--text-dim)]">{status.ask?.kind === 'unreadable' ? 'Have the same work reviewed again.' : 'Let KAI try another round.'}</small>
        </span>
        <span className="flex min-w-0 flex-col gap-1">
          <UiButton
            type="button"
            className={`whitespace-normal ${copy.primary === 'finish' ? 'primary-button' : 'secondary-button'}`}
            onClick={() => answer(false)}
          >
            Finish here
          </UiButton>
          <small className="text-[11px] leading-snug text-[var(--text-dim)]">Stop now and keep what is done so far. It will not be marked as approved.</small>
        </span>
        {status.offer && (
          <span className="flex min-w-0 flex-col gap-1">
            <UiButton type="button" className="secondary-button whitespace-normal" onClick={() => answer(true, true)}>
              {status.offer.label}
            </UiButton>
            <small className="text-[11px] leading-snug text-[var(--text-dim)]">Clears what is blocking the builder.</small>
          </span>
        )}
      </div>
      {(status.log.length > 0 || guidance || answerText) && (
        <details className="text-xs text-[var(--text-muted)]">
          <summary className="cursor-pointer whitespace-normal">What each side said</summary>
          {(guidance || answerText) && (
            <div className="grid gap-0.5 pt-1">
              {guidance && <span><strong>Architect:</strong> {guidance}</span>}
              {answerText && <span><strong>Implementer:</strong> {answerText}</span>}
            </div>
          )}
          <ol className="m-0 grid max-h-48 list-none gap-0.5 overflow-auto p-0 pt-1">
            {status.log.map((entry, index) => (
              <li key={`${entry.at}-${index}`}><strong>{entry.role === 'architect' ? 'Architect' : entry.role === 'implementer' ? 'Implementer' : 'KAI'}:</strong> {entry.text}</li>
            ))}
          </ol>
        </details>
      )}
    </section>
  );
}