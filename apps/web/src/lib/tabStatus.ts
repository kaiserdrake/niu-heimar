export type TabStatus = 'attention' | 'error' | 'working' | 'done' | 'idle';

const COLORS: Record<TabStatus, string> = {
  attention: '#facc15',
  error: '#ef4444',
  working: '#3b82f6',
  done: '#22c55e',
  idle: '#9ca3af',
};

const SIZE = 64;
const RADIUS = 12;

let base: HTMLImageElement | null = null;
let current: TabStatus = 'idle';

function paint(): void {
  if (!base?.complete || !base.naturalWidth) return;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = SIZE;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.drawImage(base, 0, 0, SIZE, SIZE);
  ctx.beginPath();
  ctx.arc(SIZE - RADIUS, SIZE - RADIUS, RADIUS, 0, Math.PI * 2);
  ctx.fillStyle = COLORS[current];
  ctx.fill();

  // Browsers pick among several icon links, so leave only ours.
  document.querySelectorAll('link[rel="icon"]:not([data-tab-status])').forEach((l) => l.remove());
  let link = document.querySelector<HTMLLinkElement>('link[data-tab-status]');
  if (!link) {
    link = document.createElement('link');
    link.rel = 'icon';
    link.type = 'image/png';
    link.dataset.tabStatus = '';
    document.head.appendChild(link);
  }
  link.href = canvas.toDataURL('image/png');
}

/** Draws a flat status dot on the corner of the tab icon. */
export function setTabStatus(status: TabStatus): void {
  current = status;
  if (!base) {
    base = new Image();
    base.onload = paint;
    base.src = '/apple-touch-icon.png';
  }
  paint();
}
