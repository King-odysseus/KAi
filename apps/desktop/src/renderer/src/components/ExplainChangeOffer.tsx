import { useRef, useState, type ReactNode } from 'react';
import { LoaderCircle, Send, X } from 'lucide-react';
import type { LearningReadiness, LearningTutorResponse } from '@kai/contracts';
import { HelperWaitNotice } from './HelperWaitNotice';
import { UiButton } from './UiButton';
import { UiTextInput } from './UiTextInput';
import { buildExplainChangeRequest, shouldOfferExplainChange, type ExplainChangeDiff, type ExplainChangeSource } from './explain-change';

export interface ExplainChangeOfferProps {
  source: ExplainChangeSource;
  checkPassed: boolean;
  diffs: ExplainChangeDiff[];
  projectId: string;
  readiness: LearningReadiness | null;
  filePath?: string;
}

export function ExplainChangeOffer({ source, checkPassed, diffs, projectId, readiness, filePath }: ExplainChangeOfferProps): ReactNode {
  const [opened, setOpened] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [question, setQuestion] = useState('');
  const [response, setResponse] = useState<LearningTutorResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const requestId = useRef(`explain-change-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  const lastRequest = useRef<ReturnType<typeof buildExplainChangeRequest>['request'] | null>(null);
  /** Goes up with every ask and every stop, so a reply to a stopped ask is ignored. */
  const turn = useRef(0);

  if (dismissed || !shouldOfferExplainChange({ source, checkPassed, diffs, readiness })) return null;

  const ask = async (nextQuestion?: string): Promise<void> => {
    const built = buildExplainChangeRequest({ projectId, diffs, question: nextQuestion, requestId: requestId.current });
    const request = response
      ? { ...built.request, conversationContext: `${built.request.conversationContext}\n\nEarlier tutor explanation:\n${`${response.recap}\n${response.steps.map((step) => `${step.title}: ${step.explanation}`).join('\n')}`.slice(0, 8_000)}` }
      : built.request;
    const mine = ++turn.current;
    setBusy(true);
    setError(null);
    try {
      const result = await window.kaiDesktop.evaluateLearning(request);
      if (mine !== turn.current) return;
      if (!result.ok) throw new Error(result.error.message);
      // What "Keep this lesson" saves is always the question that got the answer on screen.
      lastRequest.current = request;
      setResponse(result.data.response);
    } catch (caught) {
      if (mine === turn.current) setError(caught instanceof Error ? caught.message : 'The tutor could not explain this change.');
    } finally {
      if (mine === turn.current) setBusy(false);
    }
  };

  const stop = (): void => {
    turn.current += 1;
    void window.kaiDesktop.cancelLearning(requestId.current);
    setBusy(false);
  };

  const keep = async (): Promise<void> => {
    if (!response || !lastRequest.current) return;
    setBusy(true);
    setError(null);
    try {
      const result = await window.kaiDesktop.recordLearningLesson({ projectId, ...(filePath ? { filePath } : {}), request: lastRequest.current, response });
      if (!result.ok) throw new Error(result.error.message);
      setDismissed(true);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'This lesson could not be kept.');
    } finally {
      setBusy(false);
    }
  };

  return <section className="learning-explain-change">
    {!opened ? <UiButton type="button" className="link-button" onClick={() => { setOpened(true); void ask(); }}>Explain this change</UiButton> : <>
      <div className="learning-explain-change-heading"><strong>Explain this change</strong><UiButton type="button" className="icon-button" aria-label="Dismiss explanation" onClick={() => { if (busy) stop(); setDismissed(true); }}><X size={14} /></UiButton></div>
      {!response && !busy && error && <UiButton type="button" className="secondary-button" onClick={() => void ask()}>Try again</UiButton>}
      {busy && <p role="status"><LoaderCircle className="spin" size={14} /> Asking the Learning Tutor… <UiButton type="button" className="secondary-button" onClick={stop}>Stop</UiButton></p>}
      {busy && <HelperWaitNotice />}
      {error && <p className="learning-error" role="alert">{error}</p>}
      {response && <article className="learning-explain-change-answer"><h4>{response.title}</h4><p>{response.recap}</p><p>{response.purpose}</p>{response.steps.map((step, index) => <p key={`${step.title}-${index}`}><strong>{step.title}.</strong> {step.explanation}</p>)}
        <UiButton type="button" className="primary-button" disabled={busy} onClick={() => void keep()}>Keep this lesson</UiButton>
      </article>}
      {response && <form onSubmit={(event) => { event.preventDefault(); const value = question.trim(); if (value && !busy) { setQuestion(''); void ask(value); } }}>
        <UiTextInput maxLength={4_000} value={question} onChange={(event) => setQuestion(event.target.value)} placeholder="Ask a follow-up question" aria-label="Ask a follow-up question" />
        <UiButton type="submit" className="secondary-button" disabled={busy || !question.trim()}><Send size={14} /> Ask</UiButton>
      </form>}
    </>}
  </section>;
}
