export interface RunActivityDiffLine {
  kind: 'add' | 'del' | 'ctx' | 'hunk';
  oldLine?: number;
  newLine?: number;
  text: string;
}

export interface RunActivityDiff {
  filePath: string;
  additions: number;
  removals: number;
  lines: RunActivityDiffLine[];
  truncated?: boolean;
}

export interface ParsedDiffLine extends RunActivityDiffLine {
  hunkHeader?: string;
}

export interface ParsedDiffFile extends RunActivityDiff {
  lines: ParsedDiffLine[];
  status: 'added' | 'modified' | 'deleted' | 'renamed' | 'binary';
  oldPath?: string;
  isBinary?: boolean;
}

export function parseUnifiedDiffFiles(rawDiff: string): RunActivityDiff[] {
  return parseFiles(rawDiff, false)
    .filter(file => file.lines.length > 0)
    .map(({ status, ...file }) => file);
}

export function parseWorkingTreeDiffFiles(diffText: string): ParsedDiffFile[] {
  return parseFiles(diffText, true);
}

const quotedPath = /"(?:\\.|[^"\\])*"/;
const gitPaths = new RegExp(`^diff --git (?:${quotedPath.source}|a/.+?) (${quotedPath.source}|b/.+)$`);
const escapes: Record<string, string> = { a: '\x07', b: '\b', t: '\t', n: '\n', v: '\v', f: '\f', r: '\r' };

function decodePath(path: string): string {
  if (!path.startsWith('"') || !path.endsWith('"')) return path;
  return path.slice(1, -1).replace(/(?:\\[0-7]{3})+|\\./g, (escape) => {
    if (/^\\[0-7]/.test(escape)) {
      const bytes = escape.match(/\\[0-7]{3}/g) ?? [];
      return new TextDecoder().decode(Uint8Array.from(bytes, (byte) => parseInt(byte.slice(1), 8)));
    }
    return escapes[escape[1]] ?? escape[1];
  });
}

function headerPath(path: string): string {
  // Git appends a tab to unquoted headers containing spaces. Unified diffs can add a timestamp there.
  const value = path.startsWith('"') ? (quotedPath.exec(path)?.[0] ?? path) : path.split('\t', 1)[0];
  return decodePath(value).replace(/^[ab]\//, '');
}

function parseFiles(rawDiff: string, workingTree: boolean): ParsedDiffFile[] {
  if (!rawDiff?.trim()) return [];
  const files: ParsedDiffFile[] = [];
  let current: ParsedDiffFile | undefined;
  let oldLine = 1;
  let newLine = 1;
  let oldRemaining = 0;
  let newRemaining = 0;
  let hunkHeader: string | undefined;

  function ensureCurrent(filePath = 'changes.diff'): ParsedDiffFile {
    if (!current) {
      current = { filePath, additions: 0, removals: 0, lines: [], status: 'modified' };
      files.push(current);
    }
    return current;
  }

  const input = rawDiff.replace(/\r\n/g, '\n').split('\n');
  for (const [index, line] of input.entries()) {
    if (line.startsWith('diff --git ')) {
      const path = gitPaths.exec(line)?.[1];
      current = undefined;
      ensureCurrent(path ? headerPath(path) : 'file');
      oldLine = newLine = 1;
      oldRemaining = newRemaining = 0;
      hunkHeader = undefined;
      continue;
    }
    if (current?.isBinary) continue;
    const inHunk = oldRemaining > 0 || newRemaining > 0;
    if (!inHunk) {
      if (line.startsWith('--- ') && input[index + 1]?.startsWith('+++ ')) {
        // A new plain unified diff can follow a completed file without a diff --git header.
        if (hunkHeader) current = undefined;
        hunkHeader = undefined;
        const path = line.slice(4);
        if (path === '/dev/null') ensureCurrent().status = 'added';
        else {
          const file = ensureCurrent(headerPath(path));
          if (input[index + 1] === '+++ /dev/null') file.filePath = headerPath(path);
        }
        continue;
      }
      if (line.startsWith('+++ ')) {
        const path = line.slice(4);
        const file = ensureCurrent();
        if (path === '/dev/null') file.status = 'deleted';
        else file.filePath = headerPath(path);
        continue;
      }
      if (line.startsWith('new file mode ') || line.startsWith('deleted file mode ')) {
        ensureCurrent().status = line.startsWith('new') ? 'added' : 'deleted';
        continue;
      }
      if (line.startsWith('rename from ') || line.startsWith('rename to ')) {
        const file = ensureCurrent();
        file.status = 'renamed';
        if (line.startsWith('rename from ')) file.oldPath = decodePath(line.slice(12));
        else file.filePath = decodePath(line.slice(10));
        continue;
      }
      if (/^Binary files .* differ$/.test(line) || line === 'GIT binary patch') {
        const file = ensureCurrent();
        file.status = 'binary';
        file.isBinary = true;
        continue;
      }
    }
    const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (match) {
      oldLine = Number(match[1]);
      oldRemaining = Number(match[2] ?? 1);
      newLine = Number(match[3]);
      newRemaining = Number(match[4] ?? 1);
      hunkHeader = line;
      ensureCurrent().lines.push({ kind: 'hunk', text: line, ...(workingTree && { hunkHeader }) });
      continue;
    }

    // Chat also accepts snippets without hunk headers.
    if (workingTree && !inHunk) continue;
    const meta = workingTree && hunkHeader ? { hunkHeader } : {};
    if (line.startsWith('+') && (inHunk || !line.startsWith('+++'))) {
      const file = ensureCurrent();
      file.additions++;
      newRemaining--;
      file.lines.push({ kind: 'add', newLine: newLine++, text: line.slice(1), ...meta });
    } else if (line.startsWith('-') && (inHunk || !line.startsWith('---'))) {
      const file = ensureCurrent();
      file.removals++;
      oldRemaining--;
      file.lines.push({ kind: 'del', oldLine: oldLine++, text: line.slice(1), ...meta });
    } else if (current && (line.startsWith(' ') || (!workingTree && !line))) {
      oldRemaining--;
      newRemaining--;
      current.lines.push({ kind: 'ctx', oldLine: oldLine++, newLine: newLine++, text: line.slice(1), ...meta });
    }
  }
  return files;
}
