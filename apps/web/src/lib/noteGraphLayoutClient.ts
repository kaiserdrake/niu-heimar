import type { NoteGraphModel } from './noteGraph';
import type { DomainName } from '../types';
import {
  createNoteGraphSimulation, seedNoteGraphLayout, WORKER_LAYOUT_MIN_NODES,
  type LayoutNode, type LayoutWorkerFrame, type LayoutWorkerRequest,
} from './noteGraphLayout';

export function createNoteGraphLayout(onTick: () => void, onEnd: () => void) {
  let nodes = new Map<string, LayoutNode>();
  let centres = new Map<DomainName, number>();
  let ordered: LayoutNode[] = [];
  let lines: NoteGraphModel['lines'] = [];
  let signature = '';
  let alpha = 0;
  let settled = true;
  let active = false;
  let reducedMotion = false;
  let worker: Worker | undefined;
  let workerFailed = false;
  let engine: 'main' | 'worker' | undefined;
  let revision = 0;
  let indices = new Map<string, number>();
  const main = createNoteGraphSimulation(onTick, () => {
    settled = true;
    alpha = main.alpha;
    onEnd();
  });

  function send(message: LayoutWorkerRequest) {
    worker?.postMessage(message);
  }

  function startWorker() {
    try {
      const next = new Worker(new URL('./noteGraphLayout.worker.ts', import.meta.url), { type: 'module' });
      next.onmessage = ({ data }: MessageEvent<LayoutWorkerFrame>) => {
        if (worker !== next || !active || data.revision !== revision) return;
        ordered.forEach((node, index) => {
          if (node.fx != null) return;
          const offset = index * 4;
          node.x = data.positions[offset];
          node.y = data.positions[offset + 1];
          node.vx = data.positions[offset + 2];
          node.vy = data.positions[offset + 3];
        });
        alpha = data.alpha;
        settled = data.settled;
        if (settled) onEnd();
        else onTick();
      };
      next.onerror = () => {
        if (worker !== next) return;
        next.terminate();
        worker = undefined;
        workerFailed = true;
        if (engine !== 'worker') return;
        engine = undefined;
        if (active) resume(reducedMotion);
      };
      worker = next;
    } catch {
      workerFailed = true;
    }
  }

  function resume(reduce: boolean) {
    active = true;
    reducedMotion = reduce;
    if (!nodes.size) return;
    const wantsWorker = reduce || nodes.size >= WORKER_LAYOUT_MIN_NODES;
    if (wantsWorker && !worker && !workerFailed) startWorker();
    if (wantsWorker && worker) {
      if (engine !== 'worker') {
        main.pause();
        if (engine === 'main') alpha = main.alpha;
        indices = new Map(ordered.map((node, index) => [node.id, index]));
        // The worker uses opaque indices and the already-authorized graph geometry.
        send({
          type: 'update', centres, alpha,
          nodes: ordered.map((node, index) => ({ ...node, id: String(index) })),
          lines: lines.map(({ source, target }) => ({
            source: String(indices.get(source)), target: String(indices.get(target)),
          })),
        });
        engine = 'worker';
      }
      send({ type: 'resume', revision: ++revision, reducedMotion, pending: !settled });
      return;
    }
    if (engine !== 'main') {
      send({ type: 'pause' });
      revision++;
      main.update(ordered, lines, centres, alpha);
      engine = 'main';
    }
    if (reduce && !settled) {
      main.pause();
      main.settle();
      settled = true;
      alpha = main.alpha;
      onEnd();
    } else if (!reduce) main.resume();
  }

  return {
    get nodes() { return nodes; },
    get centres() { return centres; },
    get waiting() { return reducedMotion && !settled; },
    update(graph: NoteGraphModel) {
      const nextSignature = JSON.stringify([
        [...graph.nodes.values()].map(({ id, cluster, radius }) => [id, cluster, radius]).sort(),
        graph.lines.map(({ source, target }) => source < target ? [source, target] : [target, source]).sort(),
      ]);
      if (signature === nextSignature) return;
      signature = nextSignature;
      alpha = nodes.size ? 0.35 : 1;
      ({ nodes, centres } = seedNoteGraphLayout(graph, nodes));
      ordered = [...nodes.values()];
      lines = graph.lines;
      settled = !nodes.size;
      engine = undefined;
      revision++;
    },
    pause() {
      active = false;
      main.pause();
      if (engine === 'main') alpha = main.alpha;
      send({ type: 'pause' });
      revision++;
    },
    dispose() {
      main.pause();
      worker?.terminate();
      worker = undefined;
      if (engine === 'worker') engine = undefined;
    },
    resume,
    drag(node: LayoutNode, x: number, y: number) {
      if (!active || nodes.get(node.id) !== node || (reducedMotion && !settled)) return;
      if (!reducedMotion) {
        settled = false;
        alpha = Math.max(alpha, 0.18);
      }
      if (engine === 'worker') {
        node.x = node.fx = x;
        node.y = node.fy = y;
        send({ type: 'drag', index: indices.get(node.id)!, x, y });
      } else if (engine === 'main') {
        main.drag(node, x, y, !reducedMotion);
        if (!reducedMotion) main.resume();
      }
    },
    release(node: LayoutNode) {
      if (nodes.get(node.id) !== node || node.fx == null) return;
      if (engine === 'worker') {
        node.fx = node.fy = null;
        send({ type: 'release', index: indices.get(node.id)! });
      } else main.release(node);
    },
  };
}
