import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';

/**
 * A small panel that opens beside the control that was pressed, instead of a dialog in the middle of the window.
 *
 * It sits above the anchor when there is room (the composer lives at the bottom of the window) and below otherwise,
 * stays inside the window, and closes on Escape or a press outside it. It never dims the page.
 */
export function AnchoredPopover({ anchorRef, open, onClose, width = 340, label, children }: {
  anchorRef: RefObject<HTMLElement | null>;
  open: boolean;
  onClose: () => void;
  width?: number;
  label: string;
  children: ReactNode;
}): ReactNode {
  const popoverRef = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ left: number; top: number; maxHeight: number } | null>(null);

  useLayoutEffect(() => {
    if (!open) { setPosition(null); return undefined; }
    const place = (): void => {
      const anchor = anchorRef.current?.getBoundingClientRect();
      if (!anchor) return;
      const margin = 8;
      const panelWidth = Math.min(width, window.innerWidth - margin * 2);
      const left = Math.min(Math.max(margin, anchor.left), window.innerWidth - panelWidth - margin);
      const naturalHeight = popoverRef.current?.scrollHeight ?? 320;
      const roomAbove = anchor.top - margin - 6;
      const roomBelow = window.innerHeight - anchor.bottom - margin - 6;
      const above = roomAbove >= Math.min(naturalHeight, 260) || roomAbove >= roomBelow;
      const maxHeight = Math.max(140, Math.min(naturalHeight, above ? roomAbove : roomBelow, 460));
      const top = above ? Math.max(margin, anchor.top - 6 - maxHeight) : anchor.bottom + 6;
      setPosition({ left, top, maxHeight });
    };
    place();
    const frame = window.requestAnimationFrame(place);
    // Scrolling the popover's own list (the project-file results) must not re-place it: re-measuring from the anchor
    // as the inner list scrolled made the panel shrink. Only a scroll outside it re-anchors the panel to the page.
    const onScroll = (event: Event): void => {
      if (popoverRef.current?.contains(event.target as Node)) return;
      place();
    };
    window.addEventListener('resize', place);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [open, anchorRef, width]);

  useEffect(() => {
    if (!open) return undefined;
    const closeOnOutside = (event: PointerEvent): void => {
      const target = event.target as Node;
      if (popoverRef.current?.contains(target) || anchorRef.current?.contains(target)) return;
      onClose();
    };
    const closeOnEscape = (event: KeyboardEvent): void => { if (event.key === 'Escape') onClose(); };
    document.addEventListener('pointerdown', closeOnOutside);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('pointerdown', closeOnOutside);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [open, onClose, anchorRef]);

  if (!open) return null;
  return createPortal((
    <div
      ref={popoverRef}
      role="dialog"
      aria-label={label}
      className="kai-anchored-popover"
      style={{ left: position?.left ?? 8, top: position?.top ?? 8, width: Math.min(width, window.innerWidth - 16), maxHeight: position?.maxHeight, visibility: position ? 'visible' : 'hidden' }}
    >
      {children}
    </div>
  ), document.body);
}
