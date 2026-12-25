import { useState, type ReactNode } from 'react';
import { noticeHead } from './chat-helpers';
import { UiButton } from './UiButton';

/** A run notice: one sentence, with the rest a click away, so a long one never takes over the thread. */
export function NoticeLine({ text }: { text: string }): ReactNode {
  const [open, setOpen] = useState(false);
  const { head, rest } = noticeHead(text);
  return (
    <>
      <span className="notice-line">{open ? text : rest ? `${head}…` : head}</span>
      {rest && <UiButton type="button" className="notice-more" aria-expanded={open} onClick={() => setOpen((current) => !current)}>{open ? 'less' : 'more'}</UiButton>}
    </>
  );
}
