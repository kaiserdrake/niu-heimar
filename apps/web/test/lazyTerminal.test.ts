import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { isSearchHotkey } from '../src/lib/searchHotkey';

/** Modules the app loads at start: static value imports only, followed from `main.tsx`. */
function startupImports() {
  const src = resolve(dirname(fileURLToPath(import.meta.url)), '../src');
  const files = new Set<string>();
  const packages = new Set<string>();
  const visit = (file: string) => {
    if (files.has(file)) return;
    files.add(file);
    const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest);
    for (const node of source.statements) {
      if (!ts.isImportDeclaration(node) && !ts.isExportDeclaration(node)) continue;
      const from = node.moduleSpecifier && (node.moduleSpecifier as ts.StringLiteral).text;
      if (!from) continue;
      if (ts.isImportDeclaration(node)) {
        const clause = node.importClause;
        const named = clause?.namedBindings;
        if (clause?.isTypeOnly || (!clause?.name && named && ts.isNamedImports(named)
          && named.elements.length && named.elements.every((e) => e.isTypeOnly))) continue;
      } else if (node.isTypeOnly) continue;
      if (!from.startsWith('.')) { packages.add(from); continue; }
      const base = resolve(dirname(file), from);
      const found = [`${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`].find(existsSync);
      if (found) visit(found);
    }
  };
  visit(resolve(src, 'main.tsx'));
  return { files: [...files].map((f) => f.slice(src.length + 1)), packages: [...packages] };
}

test('xterm and the terminal pane stay out of the startup bundle', () => {
  const { files, packages } = startupImports();
  assert.ok(files.includes('components/LazyXtermPane.tsx'), 'the walk reaches the terminal users');
  assert.ok(!files.includes('XtermPane.tsx'));
  assert.deepEqual(packages.filter((name) => name.startsWith('@xterm/')), []);
});

test('only plain Alt+/ opens terminal search', () => {
  const press = (keys: Partial<KeyboardEvent>) =>
    isSearchHotkey({ altKey: true, ctrlKey: false, metaKey: false, shiftKey: false, code: 'Slash', ...keys } as KeyboardEvent);
  assert.equal(press({}), true);
  assert.equal(press({ altKey: false }), false);
  assert.equal(press({ shiftKey: true }), false);
  assert.equal(press({ ctrlKey: true }), false);
  assert.equal(press({ code: 'KeyF' }), false);
});
