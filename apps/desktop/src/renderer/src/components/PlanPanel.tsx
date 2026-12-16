import type { ReactNode } from 'react';
import { Circle, CircleDot, CheckCircle2 } from 'lucide-react';

export interface PlanPanelItem { text: string; state: 'pending' | 'active' | 'done'; }

export function PlanPanel({ items }: { items: PlanPanelItem[] }): ReactNode {
  if (items.length === 0) return null;
  const done = items.filter((item) => item.state === 'done').length;
  return (
    <section className="plan-panel" aria-label="Task plan">
      <header className="plan-panel-head">
        <span className="plan-panel-title">Plan</span>
        <span className="plan-panel-count">{done}/{items.length} done</span>
      </header>
      <ol className="plan-panel-list">
        {items.map((item, index) => (
          <li key={index} className={`plan-panel-item is-${item.state}`}>
            {item.state === 'done' ? <CheckCircle2 size={14} className="plan-icon-done" />
              : item.state === 'active' ? <CircleDot size={14} className="plan-icon-active" />
              : <Circle size={14} className="plan-icon-pending" />}
            <span className="plan-panel-text">{item.text}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}
