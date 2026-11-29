import { useState, type FormEvent, type ReactNode } from 'react';
import type { ProjectQuestion } from '@kai/contracts';
import { UiButton } from './UiButton';
import { UiTextInput } from './UiTextInput';

export type QuestionAnswer = { choiceId: string | null; text: string | null };

export function QuestionCard({ question, busy, onAnswer }: {
  question: ProjectQuestion;
  busy: boolean;
  onAnswer: (answer: QuestionAnswer) => void;
}): ReactNode {
  const [text, setText] = useState('');
  if (question.answer) {
    const answer = question.answer.choiceId
      ? question.choices.find((choice) => choice.id === question.answer?.choiceId)?.label ?? question.answer.choiceId
      : question.answer.text ?? '';
    return <article className="bwm-card" aria-label="Answered question">
      <h2>{question.question}</h2>
      {question.detail && <p>{question.detail}</p>}
      <p>Holding up {question.holds.kind}: {question.holds.title}</p>
      <p>Answer: {answer}</p>
      <small>Answered by {question.answer.by === 'person' ? 'you' : 'the lead'}</small>
    </article>;
  }
  const sendText = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const answer = text.trim();
    if (!busy && answer) onAnswer({ choiceId: null, text: answer });
  };
  return <article className="bwm-card" aria-label="Question">
    <h2>{question.question}</h2>
    {question.detail && <p>{question.detail}</p>}
    <p>Waiting for your answer to continue {question.holds.kind}: {question.holds.title}</p>
    <div className="bwm-actions">
      {question.choices.map((choice) => <div key={choice.id}>
        <UiButton type="button" className="secondary-button" disabled={busy} onClick={() => onAnswer({ choiceId: choice.id, text: null })}>{choice.label}</UiButton>
        {choice.description && <small>{choice.description}</small>}
      </div>)}
    </div>
    <form className="bwm-actions" onSubmit={sendText}>
      <label htmlFor={`question-answer-${question.id}`}>Or say it your way</label>
      <UiTextInput id={`question-answer-${question.id}`} value={text} onChange={(event) => setText(event.target.value)} disabled={busy} />
      <UiButton type="submit" className="primary-button" disabled={busy || !text.trim()}>Send</UiButton>
    </form>
  </article>;
}

export function QuestionList({ questions, busy, onAnswer }: {
  questions: ProjectQuestion[];
  busy: boolean;
  onAnswer: (questionId: string, answer: QuestionAnswer) => void;
}): ReactNode {
  const waiting = questions.filter((question) => !question.answer).sort((a, b) => a.askedAt.localeCompare(b.askedAt));
  const answered = questions.filter((question) => question.answer).sort((a, b) => a.askedAt.localeCompare(b.askedAt));
  if (!waiting.length && !answered.length) return <p className="bwm-empty">Nothing is waiting for an answer.</p>;
  return <section className="bwm-column" aria-label="Questions">
    {waiting.length ? waiting.map((question) => <QuestionCard key={question.id} question={question} busy={busy} onAnswer={(answer) => onAnswer(question.id, answer)} />) : <p className="bwm-empty">Nothing is waiting for an answer.</p>}
    {answered.length > 0 && <details><summary>Answered questions ({answered.length})</summary><div className="bwm-column">{answered.map((question) => <QuestionCard key={question.id} question={question} busy={busy} onAnswer={(answer) => onAnswer(question.id, answer)} />)}</div></details>}
  </section>;
}
