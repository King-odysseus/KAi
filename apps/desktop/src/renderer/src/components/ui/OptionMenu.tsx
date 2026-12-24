import { Check, ChevronDown, Search, Star } from 'lucide-react';
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { UiButton } from '../UiButton';

/** The range a picker list may take before its descriptions wrap instead of setting the width. */
const MIN_MENU_WIDTH = 184;
/** A list with stars and levels needs room for both beside a model's full name. */
const MIN_STARRED_MENU_WIDTH = 264;
const MAX_MENU_WIDTH = 352;

export interface OptionMenuOption<T extends string> {
  value: T;
  label: string;
  /** A shorter name for the closed button, when the full label is only needed in the list. */
  triggerLabel?: string;
  /** A line under the label that says what the choice does. */
  description?: string;
  /** A heading above the first option that names this group; later options with the same group sit under it. */
  group?: string;
  disabled?: boolean;
  /** Quiet text at the right of the row, such as a model's level. */
  meta?: string;
}

/** A list this long gets a filter box at the top, so a model can be found by typing. */
const SEARCH_FROM = 9;

/**
 * A compact picker that opens a list above its trigger: the composer's access, model, route and agent choices.
 *
 * The chosen option is marked with a check mark and a quiet fill. It never carries an accent bar down its left edge:
 * a bar reads as "this row is a card", and every row here is the same kind of thing.
 */
export function OptionMenu<T extends string>({ ariaLabel, className = '', disabled = false, icon, labelPrefix, onChange, options: allOptions, title, value, tone, searchable = false, starred, onToggleStar }: {
  ariaLabel: string;
  className?: string;
  disabled?: boolean;
  icon?: ReactNode;
  /** Shown before the chosen label, as in "Access: Plan only". */
  labelPrefix?: string;
  onChange: (value: T) => void;
  options: readonly OptionMenuOption<T>[];
  title?: string;
  value: T;
  /** Outlines the trigger in a meaning colour, for a choice that cannot be used right now. */
  tone?: 'unavailable';
  /** Offer a filter box once the list is long. */
  searchable?: boolean;
  /** Values shown with a filled star; with onToggleStar every row gets a star button. */
  starred?: ReadonlySet<string>;
  onToggleStar?: (value: T) => void;
}): ReactNode {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);
  const showSearch = searchable && allOptions.length >= SEARCH_FROM;
  const words = open && showSearch ? query.trim().toLowerCase().split(/\s+/).filter(Boolean) : [];
  const options = words.length === 0
    ? allOptions
    : allOptions.filter((option) => { const text = `${option.label} ${option.value} ${option.group ?? ''} ${option.description ?? ''}`.toLowerCase(); return words.every((word) => text.includes(word)); });
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const [menuPosition, setMenuPosition] = useState<{ left: number; top: number; width: number; maxHeight: number } | null>(null);
  const selectedIndex = Math.max(0, options.findIndex((option) => option.value === value));
  const firstEnabledIndex = options.findIndex((option) => !option.disabled);
  const selectedOption = allOptions.find((option) => option.value === value) ?? allOptions[0];

  useEffect(() => {
    if (!open) return;
    const closeOnOutsidePointer = (event: PointerEvent): void => {
      const target = event.target as Node;
      if (!rootRef.current?.contains(target) && !menuRef.current?.contains(target)) setOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      setOpen(false);
      triggerRef.current?.focus();
    };
    const positionMenu = (): void => {
      const trigger = triggerRef.current?.getBoundingClientRect();
      const menu = menuRef.current;
      if (!trigger || !menu) return;
      const margin = 8;
      // The list sits under the trigger it belongs to, so it must never grow wider than a comfortable reading column
      // and never run off the window. Measuring the rendered list is what made it jump to the window's left edge: the
      // inline max-width below was the whole viewport, so a long option description set the width instead of wrapping.
      const viewportWidth = window.innerWidth - margin * 2;
      const minimum = onToggleStar ? MIN_STARRED_MENU_WIDTH : MIN_MENU_WIDTH;
      const width = Math.min(Math.max(minimum, trigger.width, Math.min(menu.scrollWidth, MAX_MENU_WIDTH)), MAX_MENU_WIDTH, Math.max(minimum, viewportWidth));
      const left = Math.min(Math.max(margin, trigger.right - width), window.innerWidth - width - margin);
      const height = Math.min(menu.scrollHeight, window.innerHeight - margin * 2);
      const roomAbove = trigger.top - margin - 6;
      const roomBelow = window.innerHeight - trigger.bottom - margin - 6;
      const openAbove = roomAbove >= Math.min(height, 180) || roomAbove >= roomBelow;
      const room = Math.max(96, openAbove ? roomAbove : roomBelow);
      const maxHeight = Math.min(height, room);
      const top = openAbove ? Math.max(margin, trigger.top - 6 - maxHeight) : Math.min(window.innerHeight - maxHeight - margin, trigger.bottom + 6);
      setMenuPosition({ left, top, width, maxHeight });
    };
    let focusFrame = 0;
    // The list wraps to its width once it has one, so measure again on the frame after the first placement.
    let measureFrame = 0;
    const focusTimer = window.setTimeout(() => {
      positionMenu();
      measureFrame = window.requestAnimationFrame(positionMenu);
      const selected = options[selectedIndex]?.disabled ? -1 : selectedIndex;
      focusFrame = window.requestAnimationFrame(() => (showSearch ? searchRef.current : optionRefs.current[selected >= 0 ? selected : firstEnabledIndex])?.focus());
    }, 0);
    // Scrolling the menu's own option list must not reposition it — recomputing maxHeight from the trigger's live
    // position made the popup shrink as the list scrolled. Only an outside (page) scroll closes it, which is the
    // expected behaviour for an anchored dropdown.
    const onScroll = (event: Event): void => {
      if (menuRef.current?.contains(event.target as Node)) return;
      setOpen(false);
    };
    window.addEventListener('resize', positionMenu);
    window.addEventListener('scroll', onScroll, true);
    document.addEventListener('pointerdown', closeOnOutsidePointer);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      window.clearTimeout(focusTimer);
      if (measureFrame) window.cancelAnimationFrame(measureFrame);
      if (focusFrame) window.cancelAnimationFrame(focusFrame);
      window.removeEventListener('resize', positionMenu);
      window.removeEventListener('scroll', onScroll, true);
      document.removeEventListener('pointerdown', closeOnOutsidePointer);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [open, showSearch, options.length]);

  useEffect(() => { if (!open) setQuery(''); }, [open]);

  /** Only real models get a star: not the default choice and not "Other model…". */
  const starrable = (option: OptionMenuOption<T>): boolean => Boolean(onToggleStar) && option.value !== '' && !option.value.startsWith('__');

  const choose = (option: OptionMenuOption<T>): void => {
    if (option.disabled) return;
    onChange(option.value);
    setOpen(false);
    triggerRef.current?.focus();
  };

  const moveFocus = (currentIndex: number, direction: 1 | -1): void => {
    for (let offset = 1; offset <= options.length; offset += 1) {
      const nextIndex = (currentIndex + direction * offset + options.length) % options.length;
      if (!options[nextIndex]?.disabled) {
        optionRefs.current[nextIndex]?.focus();
        return;
      }
    }
  };

  const focusEdge = (fromStart: boolean): void => {
    const indexes = options.map((_, index) => index);
    if (!fromStart) indexes.reverse();
    for (const index of indexes) {
      if (options[index]?.disabled) continue;
      optionRefs.current[index]?.focus();
      return;
    }
  };

  const onOptionKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, index: number): void => {
    if (event.key === 'ArrowDown') { event.preventDefault(); moveFocus(index, 1); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); moveFocus(index, -1); }
    else if (event.key === 'Home') { event.preventDefault(); focusEdge(true); }
    else if (event.key === 'End') { event.preventDefault(); focusEdge(false); }
    else if (showSearch && event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) searchRef.current?.focus();
  };

  return (
    <div ref={rootRef} className={`kai-option-menu relative inline-flex ${disabled ? 'opacity-60' : ''} ${className}`.trim()}>
      <UiButton
        ref={triggerRef}
        type="button"
        variant="secondary"
        className={`!min-h-6 !gap-1 !rounded-full !px-2 !text-[11px] ${tone === 'unavailable' ? '!border-[color:var(--waiting)] !text-[var(--waiting)]' : ''}`}
        // The name carries the chosen value too, so a voice user can say what they see on the button (label in name).
        aria-label={`${ariaLabel}: ${labelPrefix ? `${labelPrefix}: ` : ''}${selectedOption?.triggerLabel ?? selectedOption?.label ?? value}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen((current) => !current)}
        title={title}
      >
        {icon}
        <span className="max-w-[9rem] truncate">{labelPrefix ? `${labelPrefix}: ` : ''}{selectedOption?.triggerLabel ?? selectedOption?.label ?? value}</span>
        <ChevronDown size={11} className={`shrink-0 transition-transform ${open ? 'rotate-180 text-[var(--accent)]' : ''}`} aria-hidden="true" />
      </UiButton>
      {open && createPortal((
        <div
          ref={menuRef}
          role="listbox"
          aria-label={ariaLabel}
          className="kai-option-menu-popup fixed z-[10000] flex min-w-[11.5rem] max-w-[22rem] flex-col gap-px overflow-y-auto rounded-xl border border-[color:var(--border)] bg-[var(--bg-raised)] p-1 shadow-[0_14px_34px_rgba(0,0,0,0.4)]"
          style={{ left: menuPosition?.left ?? 8, top: menuPosition?.top ?? 8, width: menuPosition?.width, maxHeight: menuPosition?.maxHeight ?? 'min(18rem, calc(100vh - 16px))', visibility: menuPosition ? 'visible' : 'hidden' }}
        >
          {showSearch && (
            <label className="kai-option-menu-search sticky top-0 z-[1] mb-0.5 flex items-center gap-1.5 rounded-lg bg-[var(--bg-raised)] px-2 py-1 text-[var(--text-dim)]">
              <Search size={12} aria-hidden="true" />
              <input
                ref={searchRef}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'ArrowDown') { event.preventDefault(); focusEdge(true); }
                  else if (event.key === 'Enter') { event.preventDefault(); const first = options.find((option) => !option.disabled); if (first) choose(first); }
                }}
                placeholder="Type to filter"
                aria-label={`Filter ${ariaLabel.toLowerCase()} list`}
                className="min-w-0 flex-1 border-0 bg-transparent p-0 text-xs text-[var(--text)] outline-none placeholder:text-[var(--text-dim)] focus:ring-0"
              />
            </label>
          )}
          {showSearch && options.length === 0 && <div role="presentation" className="px-2.5 py-1.5 text-xs text-[var(--text-dim)]">Nothing matches</div>}
          {options.map((option, index) => {
            const selected = option.value === value;
            const startsGroup = Boolean(option.group) && option.group !== options[index - 1]?.group;
            return (
              <div key={`${option.group ?? ''}:${option.value}`} className="contents">
                {startsGroup && <div role="presentation" className="px-2.5 pb-0.5 pt-1.5 text-[11px] font-semibold uppercase tracking-[0.07em] text-[var(--text-dim)]">{option.group}</div>}
                <div className="relative flex min-w-0 items-center">
                  <button
                    ref={(element) => { optionRefs.current[index] = element; }}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    disabled={option.disabled}
                    onClick={() => choose(option)}
                    onKeyDown={(event) => onOptionKeyDown(event, index)}
                    className={`flex w-full min-w-0 cursor-pointer items-center justify-between gap-3 rounded-lg border-0 px-2.5 py-1.5 text-left text-xs focus:outline-none focus-visible:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:opacity-50 ${starrable(option) ? 'pr-9' : ''} ${selected ? 'bg-[var(--selection)] text-[var(--text)]' : 'bg-transparent text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text)]'}`}
                  >
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate">{option.label}</span>
                      {option.description && <small className="whitespace-normal text-[11px] leading-snug text-[var(--text-dim)]">{option.description}</small>}
                    </span>
                    <span className="flex shrink-0 items-center gap-1.5">
                      {option.meta && <small className="text-[11px] text-[var(--text-dim)]">{option.meta}</small>}
                      {selected && <Check size={13} className="text-[var(--accent)]" aria-hidden="true" />}
                    </span>
                  </button>
                  {starrable(option) && (
                    <button
                      type="button"
                      className={`kai-option-star absolute right-1 flex h-6 w-6 items-center justify-center rounded border-0 bg-transparent hover:bg-[var(--bg-hover)] ${starred?.has(option.value) ? 'text-[var(--waiting)]' : 'text-[var(--text-dim)]'}`}
                      aria-label={starred?.has(option.value) ? `Remove ${option.label} from favorites` : `Add ${option.label} to favorites`}
                      aria-pressed={starred?.has(option.value) ?? false}
                      onClick={(event) => { event.stopPropagation(); onToggleStar?.(option.value); }}
                    >
                      <Star size={12} fill={starred?.has(option.value) ? 'currentColor' : 'none'} aria-hidden="true" />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      ), document.body)}
    </div>
  );
}
