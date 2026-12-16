import assert from 'node:assert/strict';
import { test } from 'node:test';
import { curatorMarkdown, includesWikiEvent, mergeWikiApproval, parseCuratorUpdate, parseWikiPage, wikiPageGeneration, wikiSectionEdits } from '../src/vault/wikiPage.js';
import { buildWikiDrafts, parseWikiChoice, wikiBodyHash, wikiCatalogue, wikiPromptPages } from '../src/vault/wikiPlan.js';
import { wikiNewSpecLimit, wikiSpecMatches, type WikiSpec } from '../src/vault/wikiSpecs.js';

const event = { noteId: 'proposal', version: 2, title: 'Select a design', decidedAt: '2026-12-16T01:00:00Z' };
const manual = '\nKeep these spaces.  \n\n## Decisions\nThis heading belongs to my notes.\n';
const current = '# Project\n\n## Overview\n\nMy current description.\n\n## Decisions\n\n- [[older|Older decision]]\n\n## Manual notes\n' + manual;
const base = { projectName: 'Project', event, allowedIds: new Set(['proposal', 'older']) };

test('repeating an approval replaces its history line and preserves omitted sections and manual notes', () => {
  const run = (page: string, History: string) => mergeWikiApproval({
    ...base, current: page, update: { History },
  });
  const first = run(current, 'First summary.');
  assert.ok(includesWikiEvent(first, event));
  assert.equal(run(first, 'First summary.'), first);
  const updated = run(first, 'Revised summary.');
  const sections = parseWikiPage(updated);
  assert.equal(sections['Manual notes'], manual);
  assert.equal(sections.Overview?.trim(), 'My current description.');
  assert.equal(sections.Decisions?.trim(), '- [[older|Older decision]]');
  assert.match(sections.History!, /Approved \[\[proposal\|Select a design\]\] v2: Revised summary\./);
  assert.doesNotMatch(sections.History!, /First summary/);
  assert.equal(sections.History!.match(/wiki-event:/g)?.length, 1);
});

test('drops unlisted links to plain text and refuses a lost linked decision', () => {
  assert.throws(() => mergeWikiApproval({
    ...base, current, update: { Decisions: 'New text.', History: 'Approved.' },
  }), /dropped a linked decision/);
  const merged = mergeWikiApproval({
    ...base, current, update: { Overview: '[[private\\|Private plan]] and [outside](../WORK/secret.md).',
      Decisions: '[[older#background|Older decision]]', History: 'Approved.' },
  });
  assert.equal(parseWikiPage(merged).Overview?.trim(), 'Private plan and outside.');
  assert.equal(parseWikiPage(merged).Decisions?.trim(), '[[older|Older decision]]');
});

test('shows user edits and rejects model additions outside the four sections and history sentence', () => {
  const previous = current.replace('My current description.', 'An older description.');
  assert.deepEqual(wikiSectionEdits(current, previous), {
    Overview: { before: 'An older description.', after: 'My current description.' },
  });
  assert.throws(() => parseCuratorUpdate(JSON.stringify({ 'Manual notes': 'Write here', History: 'Approved.' })), /Unexpected/);
  assert.throws(() => parseCuratorUpdate(JSON.stringify({ History: 'First.\nSecond.' })), /one-line/);
  assert.equal(parseCuratorUpdate(JSON.stringify({ Overview: '## History\nExample', History: 'Approved.' })).Overview,
    '#### History\nExample');
  assert.equal(parseCuratorUpdate(JSON.stringify({ History: 'TOKEN=hidden' })).History, 'TOKEN=[REDACTED]');
});

test('normalizes technical prose and balanced examples without creating sections', () => {
  const text = curatorMarkdown([
    'Array<string> List<T> <placeholder> <DOMAIN> x < y', '<b>Keep</b><!-- hidden --><script>secret()</script>',
    '# Title', '---', '===', '[ref]: example', '```ts', '## History', 'Array<string>', '```', '~~~', '## Manual notes', '~~~',
  ].join('\r\n'), 1000);
  assert.equal(text, [
    'Array&lt;string> List&lt;T> &lt;placeholder> &lt;DOMAIN> x &lt; y', 'Keep',
    '#### Title', '\\---', '\\===', '\\[ref]: example', '```ts', '#### History', 'Array<string>', '```', '~~~', '#### Manual notes', '~~~',
  ].join('\n'));
  assert.deepEqual(Object.keys(parseWikiPage('## Overview\n' + text + '\n## Decisions\nOK')), ['Overview', 'Decisions']);
});

test('rejects unusable text with fixed reasons and protects hub markers even in code', () => {
  assert.throws(() => curatorMarkdown(null, 10), /Expected section text/);
  assert.throws(() => curatorMarkdown('private', 3), /size limit/);
  assert.throws(() => curatorMarkdown('~~~\nprivate', 100), { message: 'Unterminated code fence in curator text' });
  assert.throws(() => curatorMarkdown('<script>private</script>', 100), /HTML removal/);
  for (const marker of ['wiki-event', 'WIKI-INDEX-EVENT', 'wiki-migration', 'wiki-migrated-line']) {
    assert.throws(() => curatorMarkdown('```\n<!-- ' + marker + ': private -->\n```', 100),
      { message: 'Forbidden wiki marker in curator text' });
  }
});

test('accepts fenced JSON and keeps malformed response text out of errors', () => {
  const raw = '```JSON\r\n{"History":"Reviewed."}\r\n  ```';
  assert.equal(parseCuratorUpdate(raw).History, 'Reviewed.');
  assert.throws(() => parseCuratorUpdate('private source ' + raw), {
    name: 'CuratorError', message: 'Output is not valid JSON',
  });
});

test('recreating a wiki uses a fresh template and starts the ledger with the current event', () => {
  const previous = mergeWikiApproval({ ...base, current, update: { History: 'Prior outcome.' } });
  const newEvent = { ...event, version: 3 };
  const recreated = mergeWikiApproval({
    ...base, current: '', event: newEvent, update: { Overview: 'Fresh overview.', History: 'New outcome.' },
  });
  assert.ok(includesWikiEvent(previous, event));
  assert.ok(!includesWikiEvent(recreated, event));
  assert.ok(includesWikiEvent(recreated, newEvent));
  const sections = parseWikiPage(recreated);
  assert.deepEqual(Object.keys(sections), ['Overview', 'Current state', 'Decisions', 'Open questions', 'History', 'Manual notes']);
  assert.equal(sections['Manual notes'], '');
  assert.doesNotMatch(recreated, /Prior outcome|Older decision|Keep these spaces/);
});

test('recognizes legacy and replacement storage IDs within their domain', () => {
  assert.equal(wikiPageGeneration('wiki-p1', 'p1', 'WORK'), 1);
  assert.equal(wikiPageGeneration('wiki-p1/WORK', 'p1', 'WORK'), 1);
  assert.equal(wikiPageGeneration('wiki-p1/WORK-2', 'p1', 'WORK'), 2);
  assert.equal(wikiPageGeneration('wiki-p1/WORK-2', 'p1', 'PERSONAL'), 0);
  assert.equal(wikiPageGeneration('wiki-p1/WORK-copy', 'p1', 'WORK'), 0);
});

const blank = { note: null, previous: '', lastEditAt: 0 };
const workInput = {
  mode: 'work', bases: { architecture: blank, runbook: blank, index: blank }, projectName: 'Project',
  allowedIds: new Set<string>(), evidence: ['The hub\n  saves the result before writing pages.'],
} as const;
const log = { outcome: 'Saved the plan.', details: ['Recorded its hash.'] };

test('matches original evidence independently of normalized section text', () => {
  const source = 'Use Array<string> for the result.';
  const run = (evidence: string[]) => buildWikiDrafts(JSON.stringify({
    log: { outcome: '## Updated' }, pages: {
      architecture: { sections: { 'Data flow': source }, evidence },
      runbook: { sections: { Troubleshooting: source }, evidence },
      'specs/result-format': { title: 'Result format', sections: { Requirements: source }, evidence },
    },
  }), { ...workInput, evidence: [source], specs: { inventory: [], newLimit: 1 } });
  const draft = run([source]);
  assert.equal(draft.outcome, 'Updated');
  assert.equal(Object.keys(draft.pages).length, 3);
  for (const page of Object.values(draft.pages)) assert.match(page!.markdown, /Array&lt;string>/);
  assert.equal(run([source.replace('<', '&lt;')]).dropped.length, 3);
});

test('validates quote spelling and whitespace per page and keeps unrelated updates', () => {
  const run = (evidence?: string[]) => buildWikiDrafts(JSON.stringify({
    log, pages: {
      architecture: { sections: { 'Data flow': 'The hub writes a plan.' }, evidence },
      runbook: { sections: { Troubleshooting: 'Resume the saved plan.' }, evidence: ['The hub saves the result before writing pages.'] },
      index: { sections: { 'Tech stack': 'TypeScript' } },
    },
  }), workInput);
  for (const quotes of [undefined, [], ['The hub saves the result after writing pages.']]) {
    const draft = run(quotes);
    assert.deepEqual(draft.dropped, ['architecture']);
    assert.match(draft.pages.runbook!.markdown, /Resume the saved plan/);
    assert.match(draft.pages.index!.markdown, /## Tech stack\n\nTypeScript/);
    assert.equal(draft.outcome, log.outcome);
  }
  assert.ok(run(['The hub saves the result before writing pages.']).pages.architecture);
});

test('rejects unselected pages, approval runbook changes, forbidden sections and oversized pages', () => {
  const approval = { ...workInput, mode: 'approval', bases: { index: blank } } as const;
  assert.throws(() => buildWikiDrafts(JSON.stringify({
    adr: { Decision: 'Use the new configuration.' }, pages: { runbook: { sections: { Deployment: 'Use it now.' } } },
  }), approval), /Unexpected/);
  for (const heading of ['Pages', 'Manual notes', 'Decisions']) {
    assert.throws(() => buildWikiDrafts(JSON.stringify({
      log, pages: { index: { sections: { [heading]: 'Only the hub may do this.' } } },
    }), workInput), /Unexpected/);
  }
  assert.throws(() => buildWikiDrafts(JSON.stringify({
    log, pages: { index: { sections: { Overview: 'a'.repeat(6000), 'Current status': 'b'.repeat(7000) } } },
  }), workInput), /size limit/);
  assert.throws(() => parseWikiChoice('{"pages":["runbook"]}', ['index']), /Invalid wiki page choice/);
  assert.throws(() => parseWikiChoice('{"pages":["index","index"]}', ['index']), /Invalid wiki page choice/);
});

test('preserves manual notes and existing page links when merging a technical page', () => {
  const links = '[[wiki-p1/decisions/001-some-decision|ADR]] and [[proposal|Proposal]]';
  const markdown = '# Project architecture\n\n## Components\n\n' + links + '\n\n## Manual notes\n' + manual;
  const input = {
    ...workInput,
    bases: { architecture: { ...blank, note: {
      id: 'wiki-p1/architecture', version: 2, textHash: wikiBodyHash(markdown), title: 'Project architecture', markdown,
    } } },
  };
  const run = (Components: string) => buildWikiDrafts(JSON.stringify({ log, pages: {
    architecture: { sections: { Components }, evidence: ['The hub saves the result before writing pages.'] },
  } }), input);
  assert.throws(() => run('The hub writes plans.'), /dropped an existing page link/);
  const merged = run(links + '. TOKEN=secret [[other-domain|External]]').pages.architecture!.markdown;
  assert.ok(merged.endsWith(manual));
  assert.match(merged, /TOKEN=\[REDACTED\] External/);
  assert.doesNotMatch(merged, /other-domain|TOKEN=secret/);
});

test('keeps the page and catalogue payloads within budget', () => {
  const markdown = '# Project\n\n## Overview\n\n' + '"'.repeat(70_000);
  const page = { ...blank, note: { id: 'wiki-p1', title: 'Project', version: 1, textHash: wikiBodyHash(markdown), markdown } };
  const pages = wikiPromptPages({ index: page, architecture: page, runbook: page });
  assert.ok(JSON.stringify(pages).length <= 40_000);
  assert.ok(pages.index?.excerpt);
  const catalogue = wikiCatalogue(Array.from({ length: 150 }, (_, index) => ({
    id: String(index), page: `decisions/${String(index + 1).padStart(3, '0')}-record` as const, title: 't'.repeat(300),
    markdown: 'Private prior ADR text.',
  })), ['architecture', 'runbook', 'index']);
  const serialized = JSON.stringify(catalogue);
  assert.ok(serialized.length <= 8000);
  assert.match(serialized, /decisions\/150-record/);
  assert.doesNotMatch(serialized, /Private prior ADR text/);
});

const quote = 'The hub saves the result before writing pages.';
const specChange = (title: string, evidence = [quote]) => ({ title, sections: { Requirements: quote }, evidence });
const draftSpecs = (pages: Record<string, unknown>, inventory: WikiSpec[] = [], action = 'update') =>
  buildWikiDrafts(JSON.stringify({ log, pages }), { ...workInput, specs: { inventory, newLimit: wikiNewSpecLimit(action) } });

test('checks spec slugs, source quotes and event limits independently of other pages', () => {
  const candidates = {
    'specs/storage-format': specChange('Storage format'),
    'specs/inbox-rules': specChange('Inbox rules'),
    'specs/calendar-sync': specChange('Calendar sync'),
    'specs/notifications': specChange('Notifications'),
    'specs/attachment-viewer': specChange('Attachment viewer'),
    'specs/publishing': specChange('Publishing'),
  };
  assert.equal(Object.keys(draftSpecs(candidates, [], 'archive').pages).length, 1);
  assert.equal(Object.keys(draftSpecs(candidates).pages).length, 5);
  const badSlugs = ['a', '-feature', 'Feature', 'double--dash', '../escape', 'a'.repeat(51)];
  const result = draftSpecs({
    ...Object.fromEntries(badSlugs.map(slug => ['specs/' + slug, specChange('Invalid name')])),
    'specs/note-export': specChange('Note export', ['The hub saves a result after writing pages.']),
    'specs/note-search': specChange('Note search', []),
    'specs/adr': specChange('Decision ledger'),
    index: { sections: { Overview: 'Other work.' } },
  });
  assert.equal(result.specIssues.length, badSlugs.length);
  assert.deepEqual(result.dropped, ['specs/note-export', 'specs/note-search']);
  assert.deepEqual(Object.keys(result.pages), ['specs/adr', 'index']);
  assert.throws(() => draftSpecs({ 'specs/notes': { ...specChange('Notes'), sections: { 'Manual notes': 'No.' } } }), /Unexpected/);
});

test('all 30 spec catalogue entries fit, and a full project can update an existing spec', () => {
  const inventory: WikiSpec[] = Array.from({ length: 30 }, (_, index) => ({
    id: 'note-' + index,
    page: `specs/${'capability-'.repeat(4)}${index}` as const,
    title: `Project capability ${index} ${'"'.repeat(90)}`,
    markdown: '## Summary\n\nShort description. ' + 'x'.repeat(2000),
    ...(index === 29 ? { readOnly: true } : {}),
  }));
  const catalogue = wikiCatalogue(inventory, ['index', 'architecture', 'runbook']);
  const serialized = JSON.stringify(catalogue);
  assert.ok(serialized.length <= 8000);
  assert.match(serialized, /Short description/);
  for (const spec of inventory) assert.ok(serialized.includes(spec.page));
  const spec = inventory[0];
  const update = buildWikiDrafts(JSON.stringify({ log, pages: {
    [spec.page]: { sections: { Requirements: quote }, evidence: [quote] },
    'specs/another-feature': specChange('Another feature'),
    [inventory[29].page]: specChange('Manual spec'),
  } }), { ...workInput, bases: { [spec.page]: {
    ...blank, note: { ...spec, version: 1, textHash: wikiBodyHash(spec.markdown) },
  } }, specs: { inventory, newLimit: 5 } });
  assert.deepEqual(Object.keys(update.pages), [spec.page]);
  assert.deepEqual(update.specIssues.map(issue => issue.reason), ['project spec limit reached', 'the spec is user-authored']);
});

test('spec comparisons catch reordered words, aliases, typos and contained names', () => {
  const spec: WikiSpec = { id: 'one', page: 'specs/notes-graph', title: 'Project · Notes graph',
    aliases: ['Link explorer'], markdown: '' };
  for (const [slug, title] of [
    ['specs/graph-notes', 'Graph Notes feature'], ['specs/notes-grahp', 'Notes grahp'],
    ['specs/links', 'Project Link explorer spec'],
  ] as const) {
    assert.deepEqual(wikiSpecMatches('Project', slug, title, [spec]).duplicates, [spec]);
  }
  assert.deepEqual(wikiSpecMatches('Project', 'specs/notes-graph-export', 'Notes graph export', [spec]).contained, [spec]);
  const page = 'specs/notes-graph-export';
  const raw = JSON.stringify({ log, pages: { [page]: { ...specChange('Notes graph export'), confirmSeparate: true } } });
  const opts = { ...workInput, specs: { inventory: [spec], newLimit: 1 } };
  assert.equal(buildWikiDrafts(raw, opts).specIssues[0].confirm, true);
  const draft = buildWikiDrafts(raw, { ...opts, specs: { ...opts.specs,
    confirmations: new Map([[page, new Set([spec.id])]]) } }).pages[page];
  assert.deepEqual(draft?.confirmedSpecMatches, [spec.id]);
});
