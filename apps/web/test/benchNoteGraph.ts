/**
 * Run with: node --import tsx apps/web/test/benchNoteGraph.ts
 * Measured on Node v26.8.1, Linux x64. Builder time includes link resolution.
 * Layout time includes seeding, force setup and ticks to d3's alpha minimum.
 *
 * Notes / links      Builder      Ticks      Layout
 *   500 /  1,500      5.1 ms       300       608.0 ms
 * 2,000 /  8,000     15.9 ms       151     1,705.9 ms
 * 5,000 / 20,000     40.4 ms       151     4,868.0 ms
 *
 * With the original 300-tick schedule, the same shapes took 609.1 ms,
 * 3,350.2 ms and 9,833.8 ms for layout. These are Node timings without
 * animation-frame delays, worker message overhead or browser rendering.
 */
import { buildNoteGraph } from '../src/lib/noteGraph';
import { createNoteGraphSimulation, seedNoteGraphLayout } from '../src/lib/noteGraphLayout';
import { graphSizes, syntheticNoteGraph } from './syntheticNoteGraph';

console.log(`Node ${process.version}, ${process.platform} ${process.arch}`);
for (const [notes, links] of graphSizes) {
  const fixture = syntheticNoteGraph(notes, links);
  let start = performance.now();
  const model = buildNoteGraph(fixture.tree, fixture.entries, fixture.view);
  const buildMs = performance.now() - start;
  if (model.nodes.size !== notes || model.edges.length !== links) throw new Error('Unexpected graph size');

  start = performance.now();
  const layout = createNoteGraphSimulation();
  const { nodes, centres } = seedNoteGraphLayout(model, new Map());
  layout.update([...nodes.values()], model.lines, centres, 1);
  const ticks = layout.settle();
  const layoutMs = performance.now() - start;
  console.log(`${notes} notes / ${links} links: builder ${buildMs.toFixed(1)} ms, ${ticks} ticks, layout ${layoutMs.toFixed(1)} ms`);
}
