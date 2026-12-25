import type { ReactNode } from 'react';

/** One allowance level: how much of the window is left. 'none' draws only the background circle. */
export type UsageRingLevel = 'ok' | 'warning' | 'exceeded' | 'none';

const LEVEL_COLORS: Record<Exclude<UsageRingLevel, 'none'>, string> = {
  ok: 'var(--mint-strong)',
  warning: 'var(--amber)',
  exceeded: 'var(--red)',
};

/** A small ring gauge for plan or API usage. share is 0 to 1; the arc length shows it, the colour the level. */
export function UsageRing({ share, level, size = 16, stroke = 2.5, children }: {
  share?: number;
  level: UsageRingLevel;
  size?: number;
  stroke?: number;
  children?: ReactNode;
}): ReactNode {
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  const drawn = share === undefined ? 0 : Math.min(Math.max(share, 0), 1) * circumference;
  return (
    <span className="usage-ring" style={{ position: 'relative', display: 'inline-flex', width: size, height: size, flex: '0 0 auto' }} aria-hidden="true">
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} style={{ display: 'block' }}>
        <circle cx={size / 2} cy={size / 2} r={radius} fill="none" stroke="var(--border-soft)" strokeWidth={stroke} />
        {level !== 'none' && (
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            stroke={LEVEL_COLORS[level]}
            strokeWidth={stroke}
            strokeLinecap="round"
            strokeDasharray={`${drawn} ${circumference}`}
            transform={`rotate(-90 ${size / 2} ${size / 2})`}
          />
        )}
      </svg>
      {children}
    </span>
  );
}