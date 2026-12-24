import { useRef, type KeyboardEvent, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import { ActionsMenu } from './ActionsMenu';

export interface TabItem<Id extends string> {
  id: Id;
  label: ReactNode;
  /** A count or marker after the label. */
  badge?: ReactNode;
}

/**
 * The one tab strip, an underlined tablist with the arrow-key behaviour a tablist is expected to have. It owns no
 * content: pages keep their own panels and state, which is why it is not Flowbite's Tabs, whose component renders
 * the panels itself. The look matches the Flowbite theme: the active tab takes the accent underline.
 */
/** More tabs than this move into a More menu instead of wrapping onto a second row (R5). */
export const VISIBLE_TABS = 6;

/** Which tabs stay on the strip: the first few, with the selected one swapped in when it would be hidden. */
export function visibleTabIds<Id extends string>(ids: readonly Id[], value: Id, limit = VISIBLE_TABS): { shown: Id[]; more: Id[] } {
  if (ids.length <= limit + 1) return { shown: [...ids], more: [] };
  const shown = ids.slice(0, limit);
  if (!shown.includes(value) && ids.includes(value)) shown[limit - 1] = value;
  return { shown, more: ids.filter((id) => !shown.includes(id)) };
}

export function TabBar<Id extends string>({ tabs, value, onChange, label, className = '' }: {
  tabs: readonly TabItem<Id>[];
  value: Id;
  onChange: (id: Id) => void;
  label: string;
  className?: string;
}): ReactNode {
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const move = (index: number, direction: 1 | -1): void => {
    const next = (index + direction + tabs.length) % tabs.length;
    const target = tabs[next];
    if (!target) return;
    onChange(target.id);
    refs.current[next]?.focus();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number): void => {
    if (event.key === 'ArrowRight') { event.preventDefault(); move(index, 1); }
    else if (event.key === 'ArrowLeft') { event.preventDefault(); move(index, -1); }
  };
  const { shown, more } = visibleTabIds(tabs.map((tab) => tab.id), value);
  return (
    <div role="tablist" aria-label={label} className={`flex flex-nowrap items-center gap-1 overflow-x-auto border-b border-[color:var(--border-soft)] px-5 ${className}`.trim()}>
      {tabs.map((tab, index) => {
        if (!shown.includes(tab.id)) return null;
        const active = tab.id === value;
        return (
          <button
            key={tab.id}
            ref={(element) => { refs.current[index] = element; }}
            type="button"
            role="tab"
            aria-selected={active}
            tabIndex={active ? 0 : -1}
            onClick={() => onChange(tab.id)}
            onKeyDown={(event) => onKeyDown(event, index)}
            className={`inline-flex h-[var(--control-h)] items-center gap-1.5 whitespace-nowrap rounded-md border-0 px-3 text-[length:var(--text-sm)] focus:outline-none focus-visible:bg-[var(--bg-hover)] ${active ? 'bg-[var(--mint-soft)] text-[var(--text)]' : 'bg-transparent text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text)]'}`}
          >
            {tab.label}
            {tab.badge !== undefined && <span className="text-[11px] text-[var(--text-dim)]">{tab.badge}</span>}
          </button>
        );
      })}
      {more.length > 0 && <ActionsMenu
        ariaLabel={`More ${label}`}
        items={tabs.filter((tab) => more.includes(tab.id)).map((tab) => ({ key: tab.id, label: tab.label, onSelect: () => onChange(tab.id) }))}
        trigger={({ onClick, expanded }) => (
          <button type="button" aria-haspopup="menu" aria-expanded={expanded} onClick={onClick} className="inline-flex h-[var(--control-h)] items-center gap-1.5 whitespace-nowrap rounded-md border-0 bg-transparent px-3 text-[length:var(--text-sm)] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text)]">
            More<ChevronDown size={14} />
          </button>
        )}
      />}
    </div>
  );
}
