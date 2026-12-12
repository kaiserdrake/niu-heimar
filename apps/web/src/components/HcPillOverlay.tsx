import { useEffect, useRef, useState } from 'react';

export interface HcFlightEvent {
  id: string;
  label: string;
  direction: 'to-lead' | 'to-agent';
  agentHerdrId: string;
}

interface ActiveFlight extends HcFlightEvent {
  startX: number;
  startY: number;
  endX: number;
  endY: number;
  ctrlX: number;
  ctrlY: number;
  startedAt: number;
  durationMs: number;
}

function getZoomScale(): number {
  const z = Number(getComputedStyle(document.documentElement).zoom);
  return Number.isFinite(z) && z > 0 ? z : 1;
}

function rectCenter(el: Element | null, zoom: number): { x: number; y: number } | null {
  if (!el) return null;
  const r = el.getBoundingClientRect();
  if (r.width === 0 && r.height === 0) return null;
  return {
    x: (r.left + r.width / 2) / zoom,
    y: (r.top + r.height / 2) / zoom,
  };
}

function resolveAnchorPoints(
  direction: 'to-lead' | 'to-agent',
  agentHerdrId: string
): { start: { x: number; y: number }; end: { x: number; y: number } } | null {
  const zoom = getZoomScale();
  const vw = window.innerWidth / zoom;
  const vh = window.innerHeight / zoom;

  const leadEl =
    document.querySelector('[data-hc-lead="true"]') ||
    document.querySelector('main');
  const leadPromptEl = document.querySelector('[data-hc-lead="true"] [data-hc-prompt="true"]');
  const leadXtermEl = document.querySelector('[data-hc-lead="true"] .xterm');
  const sidebarAgentEl =
    document.querySelector(`[data-hc-sidebar-agent="${CSS.escape(agentHerdrId)}"]`) ||
    document.querySelector(`[data-herdr-tile="${CSS.escape(agentHerdrId)}"]`) ||
    document.querySelector('aside');

  let leadAnchor: { x: number; y: number };
  if (leadPromptEl) {
    const r = leadPromptEl.getBoundingClientRect();
    if (r.width > 0 || r.height > 0) {
      leadAnchor = {
        x: (r.left + Math.min(110, r.width * 0.28)) / zoom,
        y: Math.max(24, (r.top - 18) / zoom),
      };
    } else {
      const leadPt = rectCenter(leadEl, zoom) || { x: vw * 0.42, y: vh * 0.85 };
      leadAnchor = { x: leadPt.x, y: leadPt.y };
    }
  } else if (leadXtermEl) {
    const r = leadXtermEl.getBoundingClientRect();
    if (r.width > 0 || r.height > 0) {
      leadAnchor = {
        x: (r.left + Math.min(140, r.width * 0.3)) / zoom,
        y: (r.bottom - 48) / zoom,
      };
    } else {
      const leadPt = rectCenter(leadEl, zoom) || { x: vw * 0.42, y: vh * 0.85 };
      leadAnchor = { x: leadPt.x, y: leadPt.y };
    }
  } else {
    const leadPt = rectCenter(leadEl, zoom) || { x: vw * 0.42, y: vh * 0.85 };
    leadAnchor = { x: leadPt.x, y: leadPt.y };
  }

  const agentPt = rectCenter(sidebarAgentEl, zoom) || { x: vw - 160, y: vh * 0.35 };
  const agentAnchor = {
    x: agentPt.x,
    y: agentPt.y,
  };

  return direction === 'to-lead'
    ? { start: agentAnchor, end: leadAnchor }
    : { start: leadAnchor, end: agentAnchor };
}

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

export function HcPillOverlay({
  flights,
  onComplete,
}: {
  flights: HcFlightEvent[];
  onComplete: (id: string) => void;
}) {
  const [active, setActive] = useState<ActiveFlight[]>([]);
  const [, setTick] = useState(0);
  const seenRef = useRef<Set<string>>(new Set());
  const activeRef = useRef<ActiveFlight[]>([]);
  activeRef.current = active;

  // Register newly queued flights
  useEffect(() => {
    const additions: ActiveFlight[] = [];
    for (const f of flights) {
      if (seenRef.current.has(f.id)) continue;
      seenRef.current.add(f.id);
      const pts = resolveAnchorPoints(f.direction, f.agentHerdrId);
      if (!pts) {
        onComplete(f.id);
        continue;
      }
      const midX = (pts.start.x + pts.end.x) / 2;
      const arcLift = Math.max(42, Math.min(110, Math.abs(pts.end.x - pts.start.x) * 0.18));
      const midY = Math.min(pts.start.y, pts.end.y) - arcLift;
      additions.push({
        ...f,
        startX: pts.start.x,
        startY: pts.start.y,
        endX: pts.end.x,
        endY: pts.end.y,
        ctrlX: midX,
        ctrlY: Math.max(36, midY),
        startedAt: performance.now(),
        durationMs: 950,
      });
    }
    if (additions.length > 0) {
      setActive((prev) => [...prev, ...additions]);
    }
  }, [flights, onComplete]);

  // Animate active flights smoothly at 60fps
  useEffect(() => {
    if (active.length === 0) return;
    let rafId = 0;

    const frame = (now: number) => {
      const doneIds: string[] = [];
      for (const fl of activeRef.current) {
        if (now - fl.startedAt >= fl.durationMs + 180) {
          doneIds.push(fl.id);
        }
      }
      if (doneIds.length > 0) {
        const doneSet = new Set(doneIds);
        setActive((prev) => prev.filter((fl) => !doneSet.has(fl.id)));
        for (const id of doneIds) {
          seenRef.current.delete(id);
          onComplete(id);
        }
      } else {
        setTick((n) => (n + 1) % 100000);
      }
      if (activeRef.current.length > doneIds.length) {
        rafId = requestAnimationFrame(frame);
      }
    };

    rafId = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(rafId);
  }, [active.length, onComplete]);

  if (active.length === 0) return null;

  const now = performance.now();

  return (
    <div className="fixed inset-0 pointer-events-none z-[95] overflow-hidden" aria-hidden="true">
      {active.map((fl) => {
        const rawT = Math.max(0, Math.min(1, (now - fl.startedAt) / fl.durationMs));
        const t = easeInOutCubic(rawT);
        const omt = 1 - t;
        // Quadratic Bezier position
        const x = omt * omt * fl.startX + 2 * omt * t * fl.ctrlX + t * t * fl.endX;
        const y = omt * omt * fl.startY + 2 * omt * t * fl.ctrlY + t * t * fl.endY;

        // Fade in quickly, hold bright, fade out gently on arrival
        const postMs = Math.max(0, now - fl.startedAt - fl.durationMs);
        const opacity =
          rawT < 0.12
            ? rawT / 0.12
            : postMs > 0
              ? Math.max(0, 1 - postMs / 180)
              : 1;
        const scale =
          rawT < 0.15
            ? 0.86 + (rawT / 0.15) * 0.14
            : postMs > 0
              ? 1 + (postMs / 180) * 0.06
              : 1;

        const isInbound = fl.direction === 'to-lead';
        // Inbound (<hc from="...">) matches the herdr-core amber glow pill; outbound (<hc to="...">) uses a crisp cyan glow
        const style = isInbound
          ? {
              backgroundColor: 'rgba(42, 29, 14, 0.94)',
              border: '1px solid rgba(229, 152, 58, 0.88)',
              color: '#f3a952',
              boxShadow: '0 0 22px rgba(229, 152, 58, 0.5), 0 0 8px rgba(229, 152, 58, 0.3)',
            }
          : {
              backgroundColor: 'rgba(13, 35, 48, 0.94)',
              border: '1px solid rgba(56, 189, 248, 0.85)',
              color: '#7dd3fc',
              boxShadow: '0 0 22px rgba(56, 189, 248, 0.45), 0 0 8px rgba(56, 189, 248, 0.28)',
            };

        return (
          <div
            key={fl.id}
            className="fixed top-0 left-0 rounded-full px-3.5 py-1 text-[12px] font-mono font-medium whitespace-nowrap select-none"
            style={{
              ...style,
              opacity,
              transform: `translate3d(${x}px, ${y}px, 0) translate(-50%, -50%) scale(${scale})`,
              willChange: 'transform, opacity',
            }}
          >
            {fl.label}
          </div>
        );
      })}
    </div>
  );
}
