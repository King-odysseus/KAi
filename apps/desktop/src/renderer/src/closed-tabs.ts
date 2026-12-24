/**
 * Conversation tabs that were closed, newest last, so Ctrl+Shift+T can bring them back (U6). Kept for seven days. The
 * conversation and its draft are saved already; this is only which ones were closed and when.
 */

export const CLOSED_TABS_KEY = 'kai.closedConversationTabs';
export const CLOSED_TAB_DAYS = 7;
const MAX_CLOSED = 20;

export interface ClosedTab {
  id: string;
  closedAt: number;
}

interface Storage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function readClosedTabs(storage: Pick<Storage, 'getItem'> | null | undefined, now = Date.now()): ClosedTab[] {
  try {
    const parsed: unknown = JSON.parse(storage?.getItem(CLOSED_TABS_KEY) ?? '[]');
    if (!Array.isArray(parsed)) return [];
    const oldest = now - CLOSED_TAB_DAYS * 24 * 60 * 60 * 1000;
    return parsed
      .filter((entry): entry is ClosedTab => Boolean(entry) && typeof entry.id === 'string' && typeof entry.closedAt === 'number')
      .filter((entry) => entry.closedAt >= oldest)
      .slice(-MAX_CLOSED);
  } catch {
    return [];
  }
}

function write(storage: Pick<Storage, 'setItem'> | null | undefined, tabs: readonly ClosedTab[]): void {
  try {
    storage?.setItem(CLOSED_TABS_KEY, JSON.stringify(tabs.slice(-MAX_CLOSED)));
  } catch {
    // A convenience: a full or blocked store must not break closing a tab.
  }
}

/** Notes a tab as closed. Closing it again moves it to the end rather than listing it twice. */
export function rememberClosedTab(storage: Storage | null | undefined, id: string, now = Date.now()): void {
  write(storage, [...readClosedTabs(storage, now).filter((entry) => entry.id !== id), { id, closedAt: now }]);
}

/**
 * The most recently closed tab that still names a conversation and is not open now, removed from the list; null when
 * there is none. Ones that no longer exist are dropped on the way.
 */
export function takeClosedTab(storage: Storage | null | undefined, liveIds: ReadonlySet<string>, openIds: ReadonlySet<string>, now = Date.now()): string | null {
  const tabs = readClosedTabs(storage, now).filter((entry) => liveIds.has(entry.id));
  for (let index = tabs.length - 1; index >= 0; index -= 1) {
    const entry = tabs[index]!;
    if (openIds.has(entry.id)) continue;
    tabs.splice(index, 1);
    write(storage, tabs);
    return entry.id;
  }
  write(storage, tabs);
  return null;
}
