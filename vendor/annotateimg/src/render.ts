import { badge, numberedMarks, tailHandle, type Mark, type Point } from './shapes';

export function context(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas unavailable.');
  return ctx;
}

function paintArrow(ctx: CanvasRenderingContext2D, tip: Point, tail: Point, unit: number, ink: string) {
  ctx.save();
  ctx.translate(tip.x, tip.y);
  ctx.rotate(Math.atan2(tail.y - tip.y, tail.x - tip.x));
  ctx.scale(unit, unit);
  const length = Math.hypot(tail.x - tip.x, tail.y - tip.y) / unit;
  // Both silhouettes end at the origin. Stroking the head would overshoot the tip.
  for (const [color, head, wing, shaft] of [['white', 19, 11, 4], [ink, 17, 8, 2]] as const) {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(head, wing);
    ctx.lineTo(head, shaft);
    ctx.lineTo(length, shaft);
    ctx.lineTo(length, -shaft);
    ctx.lineTo(head, -shaft);
    ctx.lineTo(head, -wing);
    ctx.fill();
  }
  ctx.restore();
}

// Preview and export use the same renderer. Only the preview has selection handles.
export function paint(canvas: HTMLCanvasElement, source: HTMLCanvasElement, marks: Mark[], ink: string, selected?: number) {
  const ctx = context(canvas);
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  for (const m of numberedMarks(marks)) {
    const b = badge(m, canvas);
    const { x, y, r } = b;
    const unit = r / 16;
    ctx.fillStyle = ink;
    if (m.kind === 'arrow') paintArrow(ctx, m, b, unit, ink);
    if (m.kind === 'box') {
      ctx.lineWidth = 7 * unit;
      ctx.strokeStyle = 'white';
      ctx.strokeRect(m.x, m.y, m.width, m.height);
      ctx.lineWidth = 3 * unit;
      ctx.strokeStyle = ink;
      ctx.strokeRect(m.x, m.y, m.width, m.height);
      if (m.id === selected) {
        ctx.fillRect(m.x + m.width - 10 * unit, m.y + m.height - 10 * unit, 20 * unit, 20 * unit);
        ctx.strokeStyle = 'white';
        ctx.strokeRect(m.x + m.width - 10 * unit, m.y + m.height - 10 * unit, 20 * unit, 20 * unit);
      }
    }
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.lineWidth = 2 * unit;
    ctx.strokeStyle = 'white';
    ctx.stroke();
    if (m.id === selected) {
      ctx.beginPath();
      ctx.arc(x, y, r + 3 * unit, 0, Math.PI * 2);
      ctx.strokeStyle = ink;
      ctx.stroke();
      if (m.kind === 'arrow') {
        const h = tailHandle(b, m, canvas);
        ctx.beginPath();
        const angle = Math.atan2(y - m.y, x - m.x);
        ctx.arc(m.x, m.y, 9 * unit, angle + 0.85, angle + Math.PI * 2 - 0.85);
        ctx.rect(h.x - 6 * unit, h.y - 6 * unit, 12 * unit, 12 * unit);
        ctx.strokeStyle = 'white';
        ctx.lineWidth = 4 * unit;
        ctx.stroke();
        ctx.strokeStyle = ink;
        ctx.lineWidth = 2 * unit;
        ctx.stroke();
      }
    }
    ctx.fillStyle = 'white';
    ctx.font = `bold ${r * 1.125}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(m.number), x, y, r * 1.6);
  }
}
