import { useState, type ReactNode } from 'react';
import { UiButton } from './UiButton';

export const PAGE_SIZE = 10;

export function ListPager({ page, total, onChange }: { page: number; total: number; onChange: (page: number) => void }): ReactNode {
  const count = Math.max(1, Math.ceil(total / PAGE_SIZE));
  if (total <= PAGE_SIZE) return null;
  return <div className="list-pagination" aria-label="List pages"><span>Showing {(page - 1) * PAGE_SIZE + 1}–{Math.min(page * PAGE_SIZE, total)} of {total}</span><div><UiButton type="button" className="secondary-button" disabled={page <= 1} onClick={() => onChange(page - 1)}>Previous</UiButton><span>Page {page} of {count}</span><UiButton type="button" className="secondary-button" disabled={page >= count} onClick={() => onChange(page + 1)}>Next</UiButton></div></div>;
}

/** One page of a list that can shrink under the reader: the page is held inside what is left, never left empty. */
export function usePaged<T>(items: T[]): { items: T[]; page: number; total: number; setPage: (page: number) => void } {
  const [wanted, setPage] = useState(1);
  const page = Math.min(wanted, Math.max(1, Math.ceil(items.length / PAGE_SIZE)));
  return { items: items.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE), page, total: items.length, setPage };
}
