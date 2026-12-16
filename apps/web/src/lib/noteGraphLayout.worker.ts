import { createNoteGraphSimulation, type LayoutNode, type LayoutWorkerFrame, type LayoutWorkerRequest } from './noteGraphLayout';

const worker = self as unknown as {
  onmessage: ((event: MessageEvent<LayoutWorkerRequest>) => void) | null;
  postMessage: (message: LayoutWorkerFrame, transfer: Transferable[]) => void;
};
const simulation = createNoteGraphSimulation();
let nodes: LayoutNode[] = [];
let revision = 0;
let reducedMotion = false;
let timer: ReturnType<typeof setTimeout> | undefined;
let lastFrame = 0;

function pause() {
  clearTimeout(timer);
  timer = undefined;
}

function step() {
  timer = undefined;
  const deadline = performance.now() + 12;
  while (simulation.running && performance.now() < deadline) simulation.tick();
  const settled = !simulation.running;
  const now = performance.now();
  if (settled || (!reducedMotion && now - lastFrame >= 80)) {
    const positions = new Float64Array(nodes.length * 4);
    nodes.forEach(({ x, y, vx = 0, vy = 0 }, index) => positions.set([x, y, vx, vy], index * 4));
    worker.postMessage({ revision, alpha: simulation.alpha, settled, positions }, [positions.buffer]);
    lastFrame = now;
  }
  if (!settled) timer = setTimeout(step, 0);
}

worker.onmessage = ({ data }) => {
  switch (data.type) {
    case 'update':
      pause();
      nodes = data.nodes;
      simulation.update(nodes, data.lines, data.centres, data.alpha);
      break;
    case 'resume':
      pause();
      revision = data.revision;
      reducedMotion = data.reducedMotion;
      if (reducedMotion) simulation.cool();
      if (simulation.running || data.pending) timer = setTimeout(step, 0);
      break;
    case 'pause':
      pause();
      break;
    case 'drag':
      simulation.drag(nodes[data.index], data.x, data.y, !reducedMotion);
      if (timer === undefined && !reducedMotion) timer = setTimeout(step, 0);
      break;
    case 'release':
      simulation.release(nodes[data.index]);
      break;
  }
};
