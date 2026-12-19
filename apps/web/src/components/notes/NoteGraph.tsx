import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import type { ThemeTokens } from '../../theme';
import type { DomainName } from '../../types';
import { buildNoteGraph, graphTags, type GraphNode, type NoteGraphModel, type resolveNoteGraph } from '../../lib/noteGraph';
import { graphPointer, type GraphPoint, type LayoutNode } from '../../lib/noteGraphLayout';
import { createNoteGraphLayout } from '../../lib/noteGraphLayoutClient';
import type { GraphSettings } from '../../lib/noteGraphSettings';
import type { NoteSummary } from '../../lib/vaultApi';
import type { useGraphEntries } from '../../lib/useGraphEntries';
import { NoteGraphControls } from './NoteGraphControls';
import { noteStatusStyle, type NoteTreeData } from './NotesTree';

const EMPTY_GRAPH: NoteGraphModel = { nodes: new Map(), edges: [], lines: [] };
const LARGE_GRAPH_NODES = 5000;
type Camera = GraphPoint & { scale: number };
type Press = { start: GraphPoint; last: GraphPoint; node?: LayoutNode; moved: boolean };
const distance = (a: GraphPoint, b: GraphPoint) => Math.hypot(a.x - b.x, a.y - b.y);
const midpoint = (a: GraphPoint, b: GraphPoint) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

function shape(ctx: CanvasRenderingContext2D, node: LayoutNode, kind: GraphNode['kind']) {
  ctx.beginPath();
  if (kind === 'note' || kind === 'tag' || kind === 'missing') {
    ctx.arc(node.x, node.y, node.radius, 0, 2 * Math.PI);
    return;
  }
  if (kind === 'spec' || kind === 'adr') {
    const half = node.radius / Math.SQRT2;
    ctx.rect(node.x - half, node.y - half, 2 * half, 2 * half);
    return;
  }
  const sides = kind === 'proposal' ? 4 : 6;
  for (let i = 0; i < sides; i++) {
    const angle = 2 * Math.PI * i / sides - Math.PI / 2;
    const x = node.x + node.radius * Math.cos(angle);
    const y = node.y + node.radius * Math.sin(angle);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
}

export function NoteGraph({
  active, domain, data, result, resolved, settings, onSettings, selectedId, depth, openNote, onDepth, onNavigate, onCreateNote, t,
}: {
  active: boolean;
  domain: DomainName;
  data: NoteTreeData;
  result: ReturnType<typeof useGraphEntries>;
  resolved: ReturnType<typeof resolveNoteGraph> | undefined;
  settings: GraphSettings;
  onSettings: (settings: GraphSettings) => void;
  depth?: number;
  openNote?: NoteSummary;
  onDepth?: (depth: number) => void;
  selectedId: string;
  onNavigate: (id: string) => void;
  onCreateNote: (title: string) => void;
  t: ThemeTokens;
}) {
  const { showOrphans, wikiPages, showMissing, showArchived, showTags, tags, arrows, find } = settings;
  const [showFullGraph, setShowFullGraph] = useState(false);
  const [fallbackDepth, setFallbackDepth] = useState(1);
  useEffect(() => {
    if (!active) setShowFullGraph(false);
  }, [active]);
  const { scope, type } = data.view;
  const statusesKey = data.view.statuses.join(',');
  const domainsKey = data.view.domains.join(',');
  const filters = useMemo(() => ({ showOrphans, wikiPages, showMissing, showArchived, showTags, tags }),
    [showOrphans, wikiPages, showMissing, showArchived, showTags, tags]);
  const fullGraph = useMemo(() => active && depth === undefined && data.tree && resolved
    ? buildNoteGraph(data.tree, result?.entries ?? new Map(), data.view, filters, undefined, resolved)
    : EMPTY_GRAPH,
  [active, depth, data.tree, result, resolved, scope, type, statusesKey, domainsKey, filters]);
  const oversized = fullGraph.nodes.size > LARGE_GRAPH_NODES;
  const useLocalFallback = oversized && !showFullGraph;
  const graphDepth = useLocalFallback ? fallbackDepth : depth;
  let localId = graphDepth === undefined ? undefined : selectedId;
  if (useLocalFallback && !resolved?.get(selectedId)?.entry) {
    for (const node of fullGraph.nodes.values()) {
      if ('note' in node) {
        localId = node.note.id;
        break;
      }
    }
  }
  const graph = useMemo(() => active && graphDepth !== undefined && localId !== undefined && data.tree && resolved
    ? buildNoteGraph(data.tree, result?.entries ?? new Map(), data.view,
      filters, { noteId: localId, depth: graphDepth, openNote, nodeLimit: useLocalFallback ? LARGE_GRAPH_NODES : undefined }, resolved)
    : fullGraph,
  [active, data.tree, result, resolved, scope, type, statusesKey, domainsKey, filters, graphDepth, localId, openNote, fullGraph,
    useLocalFallback]);

  const tagOptions = useMemo(() => resolved ? [...graphTags(resolved).values()]
    .sort((a, b) => a.label.localeCompare(b.label) || a.group.localeCompare(b.group)) : [], [resolved]);
  const query = find.trim().toLowerCase();
  const matches = useMemo(() => new Set(query ? [...graph.nodes.values()]
    .filter(node => 'note' in node && node.label.toLowerCase().includes(query)).map(node => node.id) : []), [graph, query]);
  const findResults = useMemo(() => [...matches].flatMap(id => {
    const node = graph.nodes.get(id);
    return node && 'note' in node ? [node.note] : [];
  }), [matches, graph]);

  const canvas = useRef<HTMLCanvasElement>(null);
  const camera = useRef<Camera>({ x: 0, y: 0, scale: 1 });
  const autoFit = useRef(true);
  const pointers = useRef(new Map<number, GraphPoint>());
  const press = useRef<Press>();
  const [hovered, setHovered] = useState<{ id: string; point: GraphPoint }>();
  const hover = hovered ? graph.nodes.get(hovered.id) : undefined;
  const frame = useRef<number>();
  const draw = useRef(() => {});
  const endLayout = useRef(() => {});
  const redraw = useCallback(() => {
    if (frame.current !== undefined) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = undefined;
      draw.current();
    });
  }, []);
  const [layout] = useState(() => createNoteGraphLayout(redraw, () => endLayout.current()));
  const [motion] = useState(() => window.matchMedia('(prefers-reduced-motion: reduce)'));
  const [reducedMotion, setReducedMotion] = useState(motion.matches);

  useEffect(() => {
    const change = () => setReducedMotion(motion.matches);
    motion.addEventListener('change', change);
    return () => motion.removeEventListener('change', change);
  }, [motion]);

  const fit = useCallback(() => {
    const el = canvas.current;
    if (!el || !layout.nodes.size || !el.clientWidth || !el.clientHeight) return;
    let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
    for (const node of layout.nodes.values()) {
      left = Math.min(left, node.x - node.radius);
      right = Math.max(right, node.x + node.radius);
      top = Math.min(top, node.y - node.radius);
      bottom = Math.max(bottom, node.y + node.radius);
    }
    const root = localId === undefined ? undefined : layout.nodes.get(`note:${localId}`);
    if (root) {
      const halfWidth = Math.max(root.x - left, right - root.x);
      const halfHeight = Math.max(root.y - top, bottom - root.y);
      left = root.x - halfWidth;
      right = root.x + halfWidth;
      top = root.y - halfHeight;
      bottom = root.y + halfHeight;
    }
    camera.current = {
      x: -(left + right) / 2, y: -(top + bottom) / 2,
      scale: Math.max(0.04, Math.min(1.7, el.clientWidth / (right - left + 120), el.clientHeight / (bottom - top + 120))),
    };
    redraw();
  }, [layout, redraw, localId]);

  useLayoutEffect(() => {
    endLayout.current = () => {
      if (!active) return;
      if (autoFit.current) fit();
      redraw();
    };
  }, [active, fit, redraw]);

  useLayoutEffect(() => {
    autoFit.current = true;
  }, [localId, useLocalFallback]);

  useLayoutEffect(() => {
    draw.current = () => {
      const el = canvas.current;
      if (!active || document.hidden || layout.waiting || !el || !el.clientWidth || !el.clientHeight) return;
      const width = el.clientWidth;
      const height = el.clientHeight;
      const bounds = el.getBoundingClientRect();
      const w = Math.max(1, Math.round(bounds.width * window.devicePixelRatio));
      const h = Math.max(1, Math.round(bounds.height * window.devicePixelRatio));
      if (el.width !== w) el.width = w;
      if (el.height !== h) el.height = h;
      const ctx = el.getContext('2d');
      if (!ctx) return;
      ctx.setTransform(w / width, 0, 0, h / height, 0, 0);
      ctx.clearRect(0, 0, width, height);

      const { x, y, scale } = camera.current;
      ctx.translate(width / 2, height / 2);
      ctx.scale(scale, scale);
      ctx.translate(x, y);
      const left = -x - width / (2 * scale);
      const right = left + width / scale;
      const top = -y - height / (2 * scale);
      const bottom = top + height / scale;
      for (const highlighted of hover ? [false, true] : [false]) {
        ctx.strokeStyle = highlighted ? t.blue : t.border;
        ctx.globalAlpha = hover && !highlighted ? 0.35 : 1;
        ctx.lineWidth = (highlighted ? 1.6 : 1) / scale;
        ctx.beginPath();
        for (const line of graph.lines) {
          if (highlighted !== (line.source === hover?.id || line.target === hover?.id)) continue;
          const a = layout.nodes.get(line.source);
          const b = layout.nodes.get(line.target);
          if (!a || !b) continue;
          if (Math.max(a.x, b.x) < left || Math.min(a.x, b.x) > right ||
              Math.max(a.y, b.y) < top || Math.min(a.y, b.y) > bottom) continue;
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
        }
        ctx.stroke();
        if (!arrows) continue;
        ctx.beginPath();
        for (const edge of graph.edges) {
          if (highlighted !== (edge.source === hover?.id || edge.target === hover?.id)) continue;
          const a = layout.nodes.get(edge.source);
          const b = layout.nodes.get(edge.target);
          if (!a || !b) continue;
          const size = 5 / scale;
          const margin = b.radius + size + 3 / scale;
          if (b.x + margin < left || b.x - margin > right || b.y + margin < top || b.y - margin > bottom) continue;
          const length = distance(a, b);
          if (length < a.radius + b.radius + size) continue;
          const dx = (b.x - a.x) / length;
          const dy = (b.y - a.y) / length;
          const tipX = b.x - dx * (b.radius + 2 / scale);
          const tipY = b.y - dy * (b.radius + 2 / scale);
          ctx.moveTo(tipX - size * (dx + dy / 2), tipY - size * (dy - dx / 2));
          ctx.lineTo(tipX, tipY);
          ctx.lineTo(tipX - size * (dx - dy / 2), tipY - size * (dy + dx / 2));
        }
        ctx.stroke();
      }

      ctx.textAlign = 'center';
      ctx.font = `${12 / scale}px sans-serif`;
      const clusterTop = new Map<DomainName, number>();
      const hoverLabels: Array<{ x: number; y: number; label: string; desc?: string; found: boolean }> = [];
      for (const node of layout.nodes.values()) {
        const detail = graph.nodes.get(node.id);
        if (!detail) continue;
        clusterTop.set(node.cluster, Math.min(clusterTop.get(node.cluster) ?? Infinity, node.y - node.radius));
        const isHovered = node.id === hover?.id;
        const isAdjacent = Boolean(hover && hover.neighbours.has(node.id));
        const found = matches.has(node.id);
        const note = 'note' in detail ? detail.note : undefined;
        const isSelected = Boolean(note && note.id === (localId ?? selectedId));
        const highlighted = isSelected || isHovered || found;
        const margin = node.radius + (highlighted ? 4 : 1) / scale;
        const visible = node.x + margin >= left && node.x - margin <= right &&
          node.y + margin >= top && node.y - margin <= bottom;
        if (!visible) continue;
        ctx.globalAlpha = note?.archived ? 0.58 : 1;
        if (!found && hover && !isHovered && !isAdjacent) ctx.globalAlpha *= 0.23;
        if (visible) {
          const { kind } = detail;
          const outline = kind === 'adr' || kind === 'architecture' || kind === 'runbook' || kind === 'log';
          const status = kind === 'proposal' ? noteStatusStyle(detail.note.status, t) : undefined;
          const color = status?.color ?? (outline || kind === 'project' || kind === 'spec' ? t.purple
            : kind === 'tag' ? t.cyan : kind === 'missing' ? t.textMuted : t.blue);
          shape(ctx, node, kind);
          ctx.fillStyle = color;
          ctx.strokeStyle = color;
          ctx.lineWidth = 1.5 / scale;
          if (kind === 'missing') ctx.setLineDash([3 / scale, 2 / scale]);
          if (outline || status?.outline || kind === 'missing' || note?.archived) ctx.stroke();
          else ctx.fill();
          if (kind === 'missing') ctx.setLineDash([]);
          if (highlighted) {
            ctx.beginPath();
            ctx.arc(node.x, node.y, node.radius + 3 / scale, 0, 2 * Math.PI);
            ctx.strokeStyle = isSelected || isHovered ? t.textPrimary : t.yellow;
            ctx.stroke();
          }
          if (isAdjacent) {
            const rawDesc = note?.summary?.trim();
            const desc = rawDesc ? (rawDesc.length > 56 ? `${rawDesc.slice(0, 55)}…` : rawDesc) : undefined;
            hoverLabels.push({ x: node.x, y: node.y + node.radius + 13 / scale, label: detail.label, desc, found });
          }
        }
      }
      if (hoverLabels.length) {
        const titleSize = 11 / scale;
        const descSize = 9.5 / scale;
        const padX = 5 / scale;
        const padY = 3 / scale;
        const maxWidth = 200 / scale;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        for (const item of hoverLabels) {
          ctx.font = `500 ${titleSize}px sans-serif`;
          const titleW = Math.min(ctx.measureText(item.label).width, maxWidth);
          let descW = 0;
          if (item.desc) {
            ctx.font = `${descSize}px sans-serif`;
            descW = Math.min(ctx.measureText(item.desc).width, maxWidth);
          }
          const boxW = Math.max(titleW, descW) + padX * 2;
          const boxH = (item.desc ? titleSize + descSize + 2 / scale : titleSize) + padY * 2;
          ctx.globalAlpha = 0.88;
          ctx.fillStyle = t.bgChrome;
          ctx.fillRect(item.x - boxW / 2, item.y - padY, boxW, boxH);
          ctx.globalAlpha = 1;
          ctx.font = `500 ${titleSize}px sans-serif`;
          ctx.fillStyle = item.found ? t.yellow : t.textPrimary;
          ctx.fillText(item.label, item.x, item.y, maxWidth);
          if (item.desc) {
            ctx.font = `${descSize}px sans-serif`;
            ctx.fillStyle = t.textMuted;
            ctx.fillText(item.desc, item.x, item.y + titleSize + 2 / scale, maxWidth);
          }
        }
        ctx.textBaseline = 'alphabetic';
      }
      if (clusterTop.size > 1) {
        ctx.globalAlpha = 0.7;
        ctx.fillStyle = t.textMuted;
        ctx.font = `${11 / scale}px sans-serif`;
        for (const [domain, top] of clusterTop) {
          ctx.fillText(domain, layout.centres.get(domain) ?? 0, top - 14 / scale);
        }
      }
      ctx.globalAlpha = 1;
    };
    if (active) redraw();
  }, [active, graph, hover, layout, redraw, selectedId, localId, matches, arrows, t]);

  useLayoutEffect(() => () => layout.dispose(), [layout]);

  useLayoutEffect(() => {
    if (!active) return;
    layout.update(graph);
    const syncVisibility = () => {
      if (document.hidden) {
        layout.pause();
        if (press.current?.node) layout.release(press.current.node);
        press.current = undefined;
        pointers.current.clear();
      }
      else {
        layout.resume(reducedMotion);
        if (!layout.waiting && autoFit.current) fit();
        redraw();
      }
    };
    syncVisibility();
    document.addEventListener('visibilitychange', syncVisibility);
    return () => {
      document.removeEventListener('visibilitychange', syncVisibility);
      layout.pause();
    };
  }, [active, graph, layout, reducedMotion, fit, redraw]);

  useEffect(() => {
    if (!active || !canvas.current) return;
    const resize = () => { if (autoFit.current) fit(); redraw(); };
    const observer = new ResizeObserver(resize);
    observer.observe(canvas.current);
    window.addEventListener('resize', resize);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', resize);
      if (frame.current !== undefined) cancelAnimationFrame(frame.current);
      frame.current = undefined;
      if (press.current?.node) layout.release(press.current.node);
      press.current = undefined;
      pointers.current.clear();
    };
  }, [active, fit, layout, redraw]);

  const point = (el: HTMLCanvasElement, clientX: number, clientY: number) =>
    graphPointer({ x: clientX, y: clientY }, el.getBoundingClientRect(), { width: el.clientWidth, height: el.clientHeight });
  const world = (el: HTMLCanvasElement, p: GraphPoint) => ({
    x: (p.x - el.clientWidth / 2) / camera.current.scale - camera.current.x,
    y: (p.y - el.clientHeight / 2) / camera.current.scale - camera.current.y,
  });
  const hit = (el: HTMLCanvasElement, p: GraphPoint) => {
    if (layout.waiting) return;
    const at = world(el, p);
    let closest: LayoutNode | undefined;
    let best = Infinity;
    for (const node of layout.nodes.values()) {
      const d = distance(at, node);
      if (d < best && d <= Math.max(node.radius, 6 / camera.current.scale)) {
        closest = node;
        best = d;
      }
    }
    return closest;
  };
  const zoom = (el: HTMLCanvasElement, from: GraphPoint, to: GraphPoint, factor: number) => {
    const anchor = world(el, from);
    const scale = Math.max(0.04, Math.min(5, camera.current.scale * factor));
    camera.current = {
      x: (to.x - el.clientWidth / 2) / scale - anchor.x,
      y: (to.y - el.clientHeight / 2) / scale - anchor.y,
      scale,
    };
    autoFit.current = false;
    redraw();
  };

  useEffect(() => {
    const el = canvas.current;
    if (!active || !el) return;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const p = point(el, e.clientX, e.clientY);
      const delta = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * el.clientHeight : e.deltaY;
      zoom(el, p, p, Math.exp(-delta * 0.002));
      setHovered(undefined);
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, [active, redraw]);

  const down = (e: PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0 || pointers.current.size >= 2) return;
    const el = e.currentTarget;
    const at = point(el, e.clientX, e.clientY);
    el.setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, at);
    if (pointers.current.size === 1) press.current = { start: at, last: at, node: hit(el, at), moved: false };
    else {
      if (press.current?.node) layout.release(press.current.node);
      press.current = undefined;
      setHovered(undefined);
    }
  };
  const move = (e: PointerEvent<HTMLCanvasElement>) => {
    const el = e.currentTarget;
    const at = point(el, e.clientX, e.clientY);
    const tracked = pointers.current.has(e.pointerId);
    if (tracked && pointers.current.size === 2) {
      const [a, b] = pointers.current.values();
      pointers.current.set(e.pointerId, at);
      const [nextA, nextB] = pointers.current.values();
      zoom(el, midpoint(a, b), midpoint(nextA, nextB), distance(nextA, nextB) / Math.max(1, distance(a, b)));
      return;
    }
    if (tracked) {
      pointers.current.set(e.pointerId, at);
      const drag = press.current;
      if (!drag || (!drag.moved && distance(at, drag.start) < 4)) return;
      drag.moved = true;
      autoFit.current = false;
      const scale = camera.current.scale;
      const dx = (at.x - drag.last.x) / scale;
      const dy = (at.y - drag.last.y) / scale;
      if (drag.node) layout.drag(drag.node, drag.node.x + dx, drag.node.y + dy);
      else {
        camera.current.x += dx;
        camera.current.y += dy;
      }
      drag.last = at;
      setHovered(undefined);
      redraw();
      return;
    }
    if (e.pointerType === 'touch') return;
    const found = hit(el, at);
    setHovered(found ? { id: found.id, point: at } : undefined);
  };
  const end = (e: PointerEvent<HTMLCanvasElement>, click: boolean) => {
    if (!pointers.current.delete(e.pointerId)) return;
    const drag = press.current;
    press.current = undefined;
    if (!drag?.node) return;
    layout.release(drag.node);
    const at = point(e.currentTarget, e.clientX, e.clientY);
    if (click && !drag.moved && distance(at, drag.start) < 4) {
      const node = graph.nodes.get(drag.node.id);
      if (!node) return;
      setHovered(undefined);
      if ('note' in node) onNavigate(node.note.id);
      else if (node.kind === 'tag') {
        onSettings({ ...settings, tags: tags.includes(node.id) ? tags.filter(tag => tag !== node.id) : [...tags, node.id] });
      } else if (node.domain === domain) onCreateNote(node.label);
    }
  };

  const failed = [...new Set([...data.failed, ...(result?.failed ?? [])])];
  const loading = !result || !data.tree;
  return (
    <div
      hidden={!active}
      className="relative flex-1 min-h-0 overflow-hidden"
      style={{
        // Same dotted canvas as the Agents graph in the right sidebar.
        backgroundColor: t.bgMain,
        backgroundImage: `radial-gradient(circle, ${t.canvasDot} 1px, transparent 1px)`,
        backgroundSize: '18px 18px',
      }}
      onKeyDown={event => {
        if (event.key !== 'Escape') return;
        setHovered(undefined);
        if (find) onSettings({ ...settings, find: '' });
      }}
    >
      <canvas
        ref={canvas}
        className="absolute inset-0 w-full h-full touch-none"
        style={{ cursor: hover && (hover.kind !== 'missing' || hover.domain === domain) ? 'pointer' : 'grab' }}
        role="img"
        aria-label={`Note graph with ${graph.nodes.size} nodes and ${graph.edges.length} links`}
        tabIndex={0}
        onPointerDown={down}
        onPointerMove={move}
        onPointerLeave={() => setHovered(undefined)}
        onPointerUp={e => end(e, true)}
        onPointerCancel={e => end(e, false)}
        onLostPointerCapture={e => end(e, false)}
        onDoubleClick={e => {
          if (!hit(e.currentTarget, point(e.currentTarget, e.clientX, e.clientY))) fit();
        }}
      />
      <NoteGraphControls
        settings={settings}
        onChange={onSettings}
        tags={tagOptions}
        matches={findResults}
        depth={graphDepth}
        onDepth={useLocalFallback ? setFallbackDepth : onDepth}
        onNavigate={onNavigate}
        onFit={fit}
        t={t}
      />
      {oversized && (
        <div className="absolute bottom-2 left-2 flex flex-wrap items-center gap-2 rounded border px-2 py-1 text-xs"
          style={{ color: t.textSecondary, borderColor: t.border, backgroundColor: t.bgChrome }}>
          {useLocalFallback && <span>Local graph · {fullGraph.nodes.size.toLocaleString()} nodes in this view</span>}
          <button type="button" className="rounded px-2 py-1"
            style={{ color: t.textPrimary, backgroundColor: t.bgElevated }}
            onClick={() => setShowFullGraph(!showFullGraph)}>
            {useLocalFallback ? 'Draw full graph' : 'Show local graph'}
          </button>
        </div>
      )}
      {failed.length > 0 && (
        <p role="status" className="absolute top-2 left-2 rounded px-2 py-1 text-xs"
          style={{ color: t.yellow, backgroundColor: t.bgChrome }}>Could not load {failed.join(', ')}</p>
      )}
      {graph.nodes.size === 0 && (
        <div className="pointer-events-none absolute inset-0 grid place-items-center text-sm" style={{ color: t.textMuted }}>
          {loading ? 'Loading graph…' : !result?.entries.size ? 'Graph unavailable' : showOrphans
            ? 'No notes match the current view' : 'No linked notes match the current view. Add links with [[note title]].'}
        </div>
      )}
      {hover && hovered && (
        <div className="pointer-events-none absolute max-w-64 rounded border p-2 text-xs shadow"
          style={{
            left: Math.max(0, Math.min(hovered.point.x + 12, (canvas.current?.clientWidth ?? 0) - 260)),
            top: Math.max(0, Math.min(hovered.point.y + 12, (canvas.current?.clientHeight ?? 0) - 90)),
            color: t.textSecondary, borderColor: t.border, backgroundColor: t.bgChrome,
          }}>
          <div className="break-words font-semibold" style={{ color: t.textPrimary }}>{hover.label}</div>
          {'note' in hover ? (
            <>
              <div>{hover.note.domain === 'UNASSIGNED' ? 'Unsorted' : hover.note.domain} · {hover.note.status.replace('_', ' ')} · {
                [...hover.neighbours].filter(id => graph.nodes.get(id)?.kind !== 'tag').length
              } links</div>
              <div className="break-all" style={{ color: t.textMuted }}>{hover.note.relPath}</div>
            </>
          ) : hover.kind === 'tag' ? (
            <div>{hover.group === 'WORK' ? 'WORK' : 'Personal / Extras'} · {hover.neighbours.size} notes</div>
          ) : (
            <div>{hover.domain} · Missing note</div>
          )}
        </div>
      )}
    </div>
  );
}
