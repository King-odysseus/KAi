import { ArrowDown, CornerUpLeft } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { isAwayFromBottom } from './chat-helpers';
import { UiButton } from './UiButton';

/**
 * The way back to the newest messages, floating over a chat once the reader has scrolled up. Drop it in as the last
 * child of the element that scrolls.
 */
export function ChatJumpButtons({ userSelector, onLatest }: { userSelector: string; onLatest?: () => void }): ReactNode {
  const anchor = useRef<HTMLDivElement>(null);
  const [away, setAway] = useState(false);
  const [hasOwn, setHasOwn] = useState(false);

  // Runs after every render too, since new messages change the height without any scroll event.
  useEffect(() => {
    const scroller = anchor.current?.parentElement;
    if (!scroller) return undefined;
    const check = (): void => {
      setAway(isAwayFromBottom(scroller));
      setHasOwn(scroller.querySelector(userSelector) !== null);
    };
    check();
    scroller.addEventListener('scroll', check, { passive: true });
    return () => scroller.removeEventListener('scroll', check);
  });

  const toOwn = (): void => {
    const own = anchor.current?.parentElement?.querySelectorAll(userSelector);
    own?.[own.length - 1]?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  };
  const toLatest = (): void => {
    const scroller = anchor.current?.parentElement;
    if (scroller) scroller.scrollTop = scroller.scrollHeight;
    onLatest?.();
  };

  return (
    <div ref={anchor} className="chat-jump">
      {away && (
        <div role="group" aria-label="Jump in the conversation">
          {hasOwn && <UiButton type="button" title="Go to your last message" onClick={toOwn}><CornerUpLeft size={13} aria-hidden="true" /><span>Your last message</span></UiButton>}
          <UiButton type="button" title="Go to the newest message" onClick={toLatest}><ArrowDown size={13} aria-hidden="true" /><span>Latest</span></UiButton>
        </div>
      )}
    </div>
  );
}
