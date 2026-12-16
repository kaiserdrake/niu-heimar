import {
  forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY,
  type SimulationLinkDatum, type SimulationNodeDatum,
} from 'd3-force';
import type { DomainName } from '../types';
import type { NoteGraphModel } from './noteGraph';

export interface LayoutNode extends SimulationNodeDatum {
  id: string;
  cluster: DomainName;
  radius: number;
  x: number;
  y: number;
}

type LayoutLink = SimulationLinkDatum<LayoutNode>;

export interface GraphPoint { x: number; y: number }

/** DOM bounds include page zoom. Canvas drawing coordinates are logical CSS pixels, independent of DPR. */
export function graphPointer(
  client: GraphPoint,
  bounds: Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>,
  size: { width: number; height: number },
): GraphPoint {
  return {
    x: (client.x - bounds.left) * size.width / (bounds.width || 1),
    y: (client.y - bounds.top) * size.height / (bounds.height || 1),
  };
}

export const WORKER_LAYOUT_MIN_NODES = 2000;

export function seedNoteGraphLayout(graph: NoteGraphModel, previous: ReadonlyMap<string, LayoutNode>) {
  const counts = new Map<DomainName, number>();
  for (const { cluster } of graph.nodes.values()) counts.set(cluster, (counts.get(cluster) ?? 0) + 1);
  const widths = [...counts].sort(([a], [b]) => a.localeCompare(b))
    .map(([domain, count]) => [domain, Math.max(180, Math.sqrt(count) * 43)] as const);
  let left = -widths.reduce((total, [, width]) => total + width, 0) / 2;
  const centres = new Map(widths.map(([domain, width]) => {
    const centre = left + width / 2;
    left += width;
    return [domain, centre];
  }));

  const nodes = new Map<string, LayoutNode>();
  for (const node of graph.nodes.values()) {
    const existing = previous.get(node.id);
    if (existing) {
      existing.radius = node.radius;
      existing.cluster = node.cluster;
      nodes.set(node.id, existing);
      continue;
    }
    let neighbour: LayoutNode | undefined;
    for (const id of node.neighbours) {
      neighbour = previous.get(id) ?? nodes.get(id);
      if (neighbour) break;
    }
    const angle = nodes.size * Math.PI * (3 - Math.sqrt(5));
    const offset = neighbour ? 24 : 15 * Math.sqrt(nodes.size + 1);
    nodes.set(node.id, {
      id: node.id, cluster: node.cluster, radius: node.radius,
      x: (neighbour?.x ?? centres.get(node.cluster) ?? 0) + Math.cos(angle) * offset,
      y: (neighbour?.y ?? 0) + Math.sin(angle) * offset,
    });
  }
  return { nodes, centres };
}

export function createNoteGraphSimulation(onTick?: () => void, onEnd?: () => void) {
  const simulation = forceSimulation<LayoutNode>([])
    .force('charge', forceManyBody<LayoutNode>().strength(-65))
    .force('y', forceY<LayoutNode>().strength(0.05))
    .stop();
  if (onTick) simulation.on('tick', onTick);
  if (onEnd) simulation.on('end', onEnd);

  const running = () => simulation.alpha() >= simulation.alphaMin();
  return {
    get alpha() { return simulation.alpha(); },
    get running() { return running(); },
    update(nodes: LayoutNode[], lines: NoteGraphModel['lines'], centres: ReadonlyMap<DomainName, number>, alpha: number) {
      const ticks = nodes.length >= WORKER_LAYOUT_MIN_NODES ? 150 : 300;
      simulation.stop().force('link', null).nodes(nodes)
        .force('link', forceLink<LayoutNode, LayoutLink>(lines.map(edge => ({ ...edge })))
          .id(node => node.id).distance(55).strength(0.55))
        .force('x', forceX<LayoutNode>(node => centres.get(node.cluster) ?? 0).strength(0.11))
        .force('collision', forceCollide<LayoutNode>(node => node.radius + 4))
        .alphaDecay(1 - Math.pow(simulation.alphaMin(), 1 / ticks))
        .alphaTarget(nodes.some(node => node.fx != null) ? 0.18 : 0)
        .alpha(alpha);
    },
    pause() { simulation.stop(); },
    cool() { simulation.alphaTarget(0); },
    resume() { if (running()) simulation.restart(); },
    tick() { simulation.tick(); },
    settle() {
      let ticks = 0;
      simulation.alphaTarget(0);
      while (running()) {
        simulation.tick();
        ticks++;
      }
      return ticks;
    },
    drag(node: LayoutNode, x: number, y: number, animate: boolean) {
      node.x = node.fx = x;
      node.y = node.fy = y;
      if (animate) simulation.alpha(Math.max(simulation.alpha(), 0.18)).alphaTarget(0.18);
    },
    release(node: LayoutNode) {
      node.fx = node.fy = null;
      simulation.alphaTarget(0);
    },
  };
}

export type LayoutWorkerRequest =
  | { type: 'update'; nodes: LayoutNode[]; lines: NoteGraphModel['lines']; centres: Map<DomainName, number>; alpha: number }
  | { type: 'resume'; revision: number; reducedMotion: boolean; pending: boolean }
  | { type: 'pause' }
  | { type: 'drag'; index: number; x: number; y: number }
  | { type: 'release'; index: number };

export interface LayoutWorkerFrame {
  revision: number;
  alpha: number;
  settled: boolean;
  positions: Float64Array;
}
