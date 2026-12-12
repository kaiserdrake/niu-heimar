import type { TuiLayoutId } from '../types';

export interface TuiLayoutOption {
  id: TuiLayoutId;
  label: string;
  capacity: number;
  shortcutHint: string;
}

export const TUI_LAYOUT_OPTIONS: TuiLayoutOption[] = [
  { id: 'single', label: 'Single (1×1)', capacity: 1, shortcutHint: '1 pane' },
  { id: 'split-h', label: 'Split Horizontal (2 columns)', capacity: 2, shortcutHint: '2 panes' },
  { id: 'split-v', label: 'Split Vertical (2 rows)', capacity: 2, shortcutHint: '2 panes' },
  { id: 'lead-stack', label: 'Lead + 2 Stack (3 panes)', capacity: 3, shortcutHint: '3 panes' },
  { id: 'grid-2x2', label: '2×2 Grid (4 panes)', capacity: 4, shortcutHint: '4 panes' },
];

export const LAYOUT_CAPACITY: Record<TuiLayoutId, number> = {
  single: 1,
  'split-h': 2,
  'split-v': 2,
  'lead-stack': 3,
  'grid-2x2': 4,
};

export function TuiLayoutIcon({ layout, className = 'w-4 h-3.5' }: { layout: TuiLayoutId; className?: string }) {
  return (
    <svg className={className} viewBox="0 0 16 14" fill="none" aria-hidden="true">
      <rect
        x="1"
        y="1"
        width="14"
        height="12"
        rx="1.75"
        fill={layout === 'single' ? 'currentColor' : 'none'}
        fillOpacity={layout === 'single' ? 0.12 : 0}
        stroke="currentColor"
        strokeWidth="1.25"
      />
      {layout === 'split-h' && (
        <line x1="8" y1="1.5" x2="8" y2="12.5" stroke="currentColor" strokeWidth="1.25" />
      )}
      {layout === 'split-v' && (
        <line x1="1.5" y1="7" x2="14.5" y2="7" stroke="currentColor" strokeWidth="1.25" />
      )}
      {layout === 'lead-stack' && (
        <>
          <line x1="9" y1="1.5" x2="9" y2="12.5" stroke="currentColor" strokeWidth="1.25" />
          <line x1="9" y1="7" x2="14.5" y2="7" stroke="currentColor" strokeWidth="1.25" />
        </>
      )}
      {layout === 'grid-2x2' && (
        <>
          <line x1="8" y1="1.5" x2="8" y2="12.5" stroke="currentColor" strokeWidth="1.25" />
          <line x1="1.5" y1="7" x2="14.5" y2="7" stroke="currentColor" strokeWidth="1.25" />
        </>
      )}
    </svg>
  );
}
