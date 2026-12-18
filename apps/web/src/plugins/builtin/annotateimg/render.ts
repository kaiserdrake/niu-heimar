import { numberedMarks, type Mark, type Point } from './shapes';

export function context(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context is unavailable.');
  return ctx;
}

function isBrightHex(hex: string): boolean {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return false;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  // Relative luminance heuristic
  return (0.299 * r + 0.587 * g + 0.114 * b) > 175;
}

function haloFor(color: string): string {
  return isBrightHex(color) ? 'rgba(0, 0, 0, 0.78)' : 'rgba(255, 255, 255, 0.92)';
}

function textOnColor(color: string): string {
  return isBrightHex(color) ? '#18181b' : '#ffffff';
}

function drawBadge(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  label: string,
  color: string,
  radius: number,
  selected: boolean,
) {
  ctx.save();
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.lineWidth = Math.max(1.5, radius * 0.16);
  ctx.strokeStyle = haloFor(color);
  ctx.stroke();

  if (selected) {
    ctx.beginPath();
    ctx.arc(x, y, radius + Math.max(3, radius * 0.25), 0, Math.PI * 2);
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#38bdf8';
    ctx.setLineDash([4, 3]);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  ctx.fillStyle = textOnColor(color);
  ctx.font = `700 ${Math.round(radius * 1.15)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, x, y + 0.5);
  ctx.restore();
}

function strokeWithHalo(
  ctx: CanvasRenderingContext2D,
  drawPath: () => void,
  color: string,
  lineWidth: number,
) {
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // Contrasting outer halo
  ctx.beginPath();
  drawPath();
  ctx.strokeStyle = haloFor(color);
  ctx.lineWidth = lineWidth + Math.max(1, lineWidth * 0.4);
  ctx.stroke();

  // Primary colored stroke
  ctx.beginPath();
  drawPath();
  ctx.strokeStyle = color;
  ctx.lineWidth = lineWidth;
  ctx.stroke();
  ctx.restore();
}

function drawArrowHead(
  ctx: CanvasRenderingContext2D,
  tail: Point,
  tip: Point,
  color: string,
  lineWidth: number,
) {
  const angle = Math.atan2(tip.y - tail.y, tip.x - tail.x);
  const headLen = Math.max(8, lineWidth * 4.2);
  const spread = Math.PI / 6.5;
  const p1 = { x: tip.x - headLen * Math.cos(angle - spread), y: tip.y - headLen * Math.sin(angle - spread) };
  const p2 = { x: tip.x - headLen * Math.cos(angle + spread), y: tip.y - headLen * Math.sin(angle + spread) };

  strokeWithHalo(ctx, () => {
    ctx.moveTo(p1.x, p1.y);
    ctx.lineTo(tip.x, tip.y);
    ctx.lineTo(p2.x, p2.y);
  }, color, lineWidth);
}

export function paint(
  canvas: HTMLCanvasElement,
  source: HTMLCanvasElement,
  marks: readonly Mark[],
  selectedId?: number | null,
) {
  const ctx = context(canvas);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);

  const unit = Math.max(0.75, Math.min(1.5, Math.min(canvas.width, canvas.height) / 1080));
  const badgeRadius = Math.max(10, Math.round(12 * unit));

  for (const m of numberedMarks(marks)) {
    const selected = selectedId != null && m.id === selectedId;
    const lineWidth = Math.max(0.75, m.strokeWidth * unit);
    const color = m.color;
    const num = String(m.number);

    if (m.kind === 'pin') {
      drawBadge(ctx, m.x, m.y, num, color, badgeRadius, selected);
    } else if (m.kind === 'box') {
      strokeWithHalo(ctx, () => {
        ctx.rect(m.x, m.y, m.width, m.height);
      }, color, lineWidth);
      if (selected) {
        ctx.save();
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = Math.max(1.5, unit * 1.5);
        ctx.setLineDash([5, 4]);
        ctx.strokeRect(m.x - 4, m.y - 4, m.width + 8, m.height + 8);
        ctx.restore();
      }
      drawBadge(ctx, m.x, m.y, num, color, badgeRadius * 0.9, selected);
    } else if (m.kind === 'ellipse') {
      const cx = m.x + m.width / 2;
      const cy = m.y + m.height / 2;
      const rx = Math.max(2, m.width / 2);
      const ry = Math.max(2, m.height / 2);
      strokeWithHalo(ctx, () => {
        ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
      }, color, lineWidth);
      if (selected) {
        ctx.save();
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = Math.max(1.5, unit * 1.5);
        ctx.setLineDash([5, 4]);
        ctx.strokeRect(m.x - 4, m.y - 4, m.width + 8, m.height + 8);
        ctx.restore();
      }
      drawBadge(ctx, m.x, m.y, num, color, badgeRadius * 0.9, selected);
    } else if (m.kind === 'arrow') {
      strokeWithHalo(ctx, () => {
        ctx.moveTo(m.tail.x, m.tail.y);
        ctx.lineTo(m.x, m.y);
      }, color, lineWidth);
      drawArrowHead(ctx, m.tail, { x: m.x, y: m.y }, color, lineWidth);
      drawBadge(ctx, m.tail.x, m.tail.y, num, color, badgeRadius * 0.9, selected);
    } else if (m.kind === 'freehand') {
      if (m.points.length > 0) {
        strokeWithHalo(ctx, () => {
          ctx.moveTo(m.points[0].x, m.points[0].y);
          for (let i = 1; i < m.points.length; i++) {
            ctx.lineTo(m.points[i].x, m.points[i].y);
          }
        }, color, lineWidth);
        drawBadge(ctx, m.points[0].x, m.points[0].y, num, color, badgeRadius * 0.88, selected);
      }
    }
  }
}
