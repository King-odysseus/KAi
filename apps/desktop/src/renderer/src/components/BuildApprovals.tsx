import { useState, type ReactNode } from 'react';
import { CircleHelp, ShieldAlert } from 'lucide-react';
import { UiButton } from './UiButton';
import { UiTextInput } from './UiTextInput';

export interface BuildApprovalRequest {
  requestId: string;
  conversationId: string;
  title: string;
  detail: string;
  risk: string;
  tool?: string;
  /** Set when the run asks about itself, so these answers replace allow and deny. */
  runQuestion?: { continueLabel: string; finishLabel: string } | null;
  /** Set when the model asked a question. */
  options?: string[];
  allowFreeText?: boolean;
}

type Respond = (requestId: string, approved: boolean, answer?: string) => void;

/** What the running task is waiting on, answered here instead of in a pop-up over the screen. */
export function BuildApprovals({ requests, onRespond }: { requests: BuildApprovalRequest[]; onRespond: Respond }): ReactNode {
  if (requests.length === 0) return null;
  return <section className="bwm-card bwm-approvals bwm-attention" aria-label="Waiting for you">
    {requests.map((request) => (request.options
      ? <Question key={request.requestId} request={request} onRespond={onRespond} />
      : <article className="bwm-approval" key={request.requestId}>
        <h3><ShieldAlert size={15} /> {request.title}</h3>
        <pre className="bwm-approval-detail">{request.detail}</pre>
        {!request.runQuestion && <small>{[request.tool, `${request.risk} risk`].filter(Boolean).join(' · ')}</small>}
        <div className="bwm-actions">
          <UiButton type="button" className="primary-button" onClick={() => onRespond(request.requestId, true)}>{request.runQuestion?.continueLabel ?? 'Allow once'}</UiButton>
          <UiButton type="button" className="secondary-button" onClick={() => onRespond(request.requestId, false)}>{request.runQuestion?.finishLabel ?? 'Deny'}</UiButton>
        </div>
      </article>))}
  </section>;
}

function Question({ request, onRespond }: { request: BuildApprovalRequest; onRespond: Respond }): ReactNode {
  const [typed, setTyped] = useState('');
  return <article className="bwm-approval">
    <h3><CircleHelp size={15} /> {request.title}</h3>
    <p>{request.detail}</p>
    <div className="bwm-actions">
      {request.options!.map((option) => <UiButton key={option} type="button" className="secondary-button" onClick={() => onRespond(request.requestId, true, option)}>{option}</UiButton>)}
    </div>
    <div className="bwm-actions">
      {request.allowFreeText && <>
        <UiTextInput aria-label="Your answer" value={typed} onChange={(event) => setTyped(event.target.value)} />
        <UiButton type="button" className="primary-button" disabled={!typed.trim()} onClick={() => onRespond(request.requestId, true, typed.trim())}>Answer</UiButton>
      </>}
      <UiButton type="button" className="link-button" onClick={() => onRespond(request.requestId, false)}>Do not answer</UiButton>
    </div>
  </article>;
}
