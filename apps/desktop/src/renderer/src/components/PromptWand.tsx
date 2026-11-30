import { Loader2, Wand2 } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { settleWithin } from '../async-deadline';
import { unwrap } from '../types';
import { IconButton } from './ui/IconButton';

const WAIT_MS = 60_000;

export interface PromptWandState {
  /** The draft is being rewritten: the box and the send button wait for it. */
  enhancing: boolean;
  error: string;
  /** What is in the box now, which decides whether there is anything to rewrite. */
  value: string;
  enhance(): void;
}

/**
 * The wand beside a build's message box. It rewrites the draft more clearly and leaves it in the box: nothing is
 * sent until the person sends it. A reply that arrives after the draft or the project has changed is dropped.
 */
export function usePromptWand(value: string, apply: (next: string) => void, scope: string): PromptWandState {
  const [enhancing, setEnhancing] = useState(false);
  const [error, setError] = useState('');
  const now = useRef({ value, scope });
  now.current = { value, scope };
  useEffect(() => { setEnhancing(false); setError(''); }, [scope]);

  const enhance = (): void => {
    const asked = { value, scope };
    if (!value.trim() || enhancing) return;
    setEnhancing(true);
    setError('');
    const current = (): boolean => now.current.scope === asked.scope && now.current.value === asked.value;
    void settleWithin(() => window.kaiDesktop.refinePrompt({ text: asked.value.trim(), intent: 'build' }).then(unwrap), WAIT_MS)
      .then((outcome) => {
        if (!current()) return;
        if (outcome.settled) apply(outcome.value.prompt);
        else setError('The wand did not answer in time. Your text is unchanged.');
      })
      .catch((caught: unknown) => { if (current()) setError(caught instanceof Error ? caught.message : String(caught)); })
      .finally(() => { if (now.current.scope === asked.scope) setEnhancing(false); });
  };

  return { enhancing, error, value, enhance };
}

export function PromptWandButton({ wand, disabled = false }: { wand: PromptWandState; disabled?: boolean }): ReactNode {
  return <IconButton aria-label="Enhance prompt" title="Rewrite this more clearly. You check it before you send it." disabled={disabled || wand.enhancing || !wand.value.trim()} onClick={wand.enhance} icon={wand.enhancing ? <Loader2 className="spin" size={14} /> : <Wand2 size={14} />} />;
}
