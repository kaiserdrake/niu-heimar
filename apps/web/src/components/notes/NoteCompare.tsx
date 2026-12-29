import { revisionKey } from '../../lib/noteAutosave';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ChevronDown, ChevronUp, X } from 'lucide-react';
import { errorMessage } from '../../api';
import { changeStarts, diffRows, foldRows, type DiffPart, type DiffRow } from '../../lib/noteDiff';
import { openNoteEditor, subscribeNoteEvents } from '../../lib/noteWindows';
import { fetchNote, fetchRevision, fetchRevisions, type NoteRevisionMeta } from '../../lib/vaultApi';
import type { ThemeTokens } from '../../theme';

/** Below this width the two columns are too cramped, so the diff switches to unified rows. */
const SPLIT_MIN_WIDTH = 900;

const MARKS = { same: ' ', change: '~', del: '-', add: '+' } as const;

function Words({ parts, highlight }: { parts: DiffPart[]; highlight: string }) {
  return (
    <>
      {parts.map((p, i) =>
        p.changed ? (
          <span key={i} className="rounded-sm" style={{ backgroundColor: highlight }}>
            {p.text}
          </span>
        ) : (
          p.text
        )
      )}
    </>
  );
}

function LineNo({ n, t }: { n?: number; t: ThemeTokens }) {
  return (
    <span
      className="w-10 px-1.5 text-right select-none shrink-0 text-[10px]"
      style={{ color: t.textMuted, borderRight: `1px solid ${t.borderSubtle}` }}
    >
      {n ?? ''}
    </span>
  );
}

function Cell({ row, side, unified, t }: { row: DiffRow; side: 'left' | 'right'; unified?: boolean; t: ThemeTokens }) {
  const parts = side === 'left' ? row.left : row.right;
  const changed = row.type !== 'same' && parts !== undefined;
  const removed = side === 'left';
  const mark = !parts ? '' : unified && row.type === 'change' ? (removed ? '-' : '+') : MARKS[row.type];
  return (
    <div
      className="flex items-stretch min-w-0"
      style={{
        borderLeft: !unified && side === 'right' ? `1px solid ${t.border}` : undefined,
        backgroundColor: changed ? (removed ? t.diffDelBg : t.diffAddBg) : undefined,
        color: changed ? t.textPrimary : t.textSecondary,
      }}
    >
      {unified ? (
        <>
          <LineNo n={side === 'left' || row.type === 'same' ? row.oldNo : undefined} t={t} />
          <LineNo n={side === 'right' ? row.newNo : undefined} t={t} />
        </>
      ) : (
        <LineNo n={parts ? (removed ? row.oldNo : row.newNo) : undefined} t={t} />
      )}
      <span className="w-4 text-center select-none shrink-0" style={{ color: removed ? t.red : t.green }}>
        {mark}
      </span>
      <span className="pr-2.5 whitespace-pre-wrap break-words flex-1 min-w-0">
        {parts && <Words parts={parts} highlight={removed ? `${t.red}45` : `${t.green}45`} />}
      </span>
    </div>
  );
}

/** Line diff with word marks. Both columns share one grid, so they cannot drift apart. */
export function DiffPanel({
  oldText,
  newText,
  t,
  header,
  actions,
}: {
  oldText: string;
  newText: string;
  t: ThemeTokens;
  header: ReactNode;
  actions?: ReactNode;
}) {
  const [collapse, setCollapse] = useState(true);
  const [mode, setMode] = useState<'split' | 'unified'>('split');
  const [narrow, setNarrow] = useState(false);
  const [expanded, setExpanded] = useState<Set<number>>(new Set());
  const [current, setCurrent] = useState(-1);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const rows = useMemo(() => diffRows(oldText, newText), [oldText, newText]);
  const starts = useMemo(() => changeStarts(rows), [rows]);
  const blocks = useMemo(
    () => (collapse ? foldRows(rows) : [{ kind: 'rows' as const, start: 0, rows }]),
    [rows, collapse]
  );
  const unified = narrow || mode === 'unified';

  useEffect(() => {
    setExpanded(new Set());
    setCurrent(-1);
  }, [oldText, newText]);

  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => setNarrow(entry.contentRect.width < SPLIT_MIN_WIDTH));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const jump = (step: 1 | -1) => {
    if (starts.length === 0) return;
    const next = current < 0 ? (step > 0 ? 0 : starts.length - 1) : (current + step + starts.length) % starts.length;
    setCurrent(next);
    const box = scrollRef.current;
    const row = box?.querySelector<HTMLElement>(`[data-row="${starts[next]}"]`);
    if (box && row) box.scrollTop = row.offsetTop - box.clientHeight / 3;
  };

  const renderRows = (list: DiffRow[], start: number) => {
    if (!unified) {
      return list.map((row, i) => (
        <div key={start + i} data-row={start + i} className="grid grid-cols-2">
          <Cell row={row} side="left" t={t} />
          <Cell row={row} side="right" t={t} />
        </div>
      ));
    }
    // Unified: a run of changes reads as all removed lines, then all added lines.
    const out: ReactNode[] = [];
    for (let i = 0; i < list.length; ) {
      if (list[i].type === 'same') {
        out.push(
          <div key={start + i} data-row={start + i}>
            <Cell row={list[i]} side="right" unified t={t} />
          </div>
        );
        i++;
        continue;
      }
      let j = i;
      while (j < list.length && list[j].type !== 'same') j++;
      const run = list.slice(i, j);
      out.push(
        <div key={start + i} data-row={start + i}>
          {run.map((row, k) => row.left && <Cell key={`l${k}`} row={row} side="left" unified t={t} />)}
          {run.map((row, k) => row.right && <Cell key={`r${k}`} row={row} side="right" unified t={t} />)}
        </div>
      );
      i = j;
    }
    return out;
  };

  const button = 'px-1.5 py-0.5 rounded niu-hover-surface';

  return (
    <div ref={rootRef} className="flex flex-col h-full min-h-0 w-full font-mono text-[11.5px]">
      <div
        className="flex flex-wrap items-center gap-2 px-3 py-1.5 shrink-0"
        style={{ borderBottom: `1px solid ${t.borderSubtle}`, color: t.textSecondary }}
      >
        {header}
      </div>
      <div
        className="flex flex-wrap items-center gap-2 px-3 py-1 shrink-0"
        style={{ borderBottom: `1px solid ${t.border}`, color: t.textSecondary }}
      >
        <span>
          {starts.length === 0 ? 'No differences' : `${starts.length} change${starts.length > 1 ? 's' : ''}`}
        </span>
        <button type="button" className={button} onClick={() => jump(-1)} aria-label="Previous change" title="Previous change">
          <ChevronUp className="w-3.5 h-3.5" />
        </button>
        <button type="button" className={button} onClick={() => jump(1)} aria-label="Next change" title="Next change">
          <ChevronDown className="w-3.5 h-3.5" />
        </button>
        <label className="flex items-center gap-1 cursor-pointer">
          <input type="checkbox" checked={collapse} onChange={(e) => setCollapse(e.target.checked)} />
          Collapse unchanged
        </label>
        {!narrow &&
          (['split', 'unified'] as const).map((m) => (
            <button
              key={m}
              type="button"
              className={button}
              aria-pressed={mode === m}
              style={{ color: mode === m ? t.blue : t.textMuted }}
              onClick={() => setMode(m)}
            >
              {m === 'split' ? 'Split' : 'Unified'}
            </button>
          ))}
        <span className="flex-1" />
        {actions}
      </div>
      <div ref={scrollRef} className="relative flex-1 min-h-0 overflow-auto leading-5" style={{ backgroundColor: t.bgMain }}>
        {blocks.map((block) =>
          block.kind === 'fold' && !expanded.has(block.start) ? (
            <button
              key={`f${block.start}`}
              type="button"
              className="w-full py-0.5 text-center niu-hover-surface"
              style={{ color: t.blue, backgroundColor: `${t.blue}14` }}
              onClick={() => setExpanded((s) => new Set(s).add(block.start))}
            >
              ⋯ {block.rows.length} unchanged lines (click to expand) ⋯
            </button>
          ) : (
            <div key={block.start}>{renderRows(block.rows, block.start)}</div>
          )
        )}
      </div>
    </div>
  );
}

const describe = (r: NoteRevisionMeta, latest: string) =>
  `v${revisionKey(r)} · ${new Date(r.createdAt).toLocaleString(undefined, {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  })} · ${r.author}${revisionKey(r) === latest ? ' (latest)' : ''}`;

/** The version this browser last read, as recorded by the notes tree. */
function lastReadVersion(noteId: string): number | undefined {
  try {
    const seen = JSON.parse(localStorage.getItem('niu:notes:seen') || 'null') as {
      versions?: Record<string, number>;
    } | null;
    return seen?.versions?.[noteId];
  } catch {
    return undefined;
  }
}

/** Side-by-side compare of two saved revisions of a note. */
export function NoteCompare({ noteId, previous, sessionId, t, onClose }: { noteId: string; previous?: boolean; sessionId?: string; t: ThemeTokens; onClose: () => void }) {
  const [revisions, setRevisions] = useState<NoteRevisionMeta[] | null>(null);
  const [title, setTitle] = useState('');
  const [archived, setArchived] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<{ left?: string; right?: string }>({});
  const [texts, setTexts] = useState<Record<string, string>>({});
  // Taken on mount: reading the note afterwards must not move the default.
  const [read] = useState(() => lastReadVersion(noteId));

  const load = useCallback(async () => {
    try {
      const [list, note] = await Promise.all([fetchRevisions(noteId, sessionId), fetchNote(noteId, sessionId)]);
      setRevisions(list);
      setTexts({});
      setTitle(note.title);
      setArchived(note.archived);
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [noteId, sessionId]);

  useEffect(() => {
    setRevisions(null);
    setPicked({});
    setTexts({});
    void load();
    return subscribeNoteEvents((e) => {
      if (e.type === 'resync' || e.id === noteId) void load();
    });
  }, [noteId, load]);

  const latest = revisions?.[0] && revisionKey(revisions[0]);
  const right = picked.right ?? latest;
  const sinceRead = previous || read === undefined ? undefined : revisions?.find((r) => r.version <= read);
  const older = sinceRead && revisionKey(sinceRead) !== latest ? sinceRead : revisions?.[1];
  const left = picked.left ?? (older && revisionKey(older));

  useEffect(() => {
    let active = true;
    for (const version of [left, right]) {
      if (version === undefined || texts[version] !== undefined) continue;
      fetchRevision(noteId, version, sessionId).then(
        (r) => active && setTexts((all) => ({ ...all, [version]: r.markdown })),
        (err: unknown) => active && setError(errorMessage(err))
      );
    }
    return () => {
      active = false;
    };
  }, [noteId, left, right, texts, sessionId]);

  const closeButton = (
    <button type="button" className="p-1 rounded niu-hover-surface" onClick={onClose} aria-label="Close compare" title="Close compare">
      <X className="w-3.5 h-3.5" />
    </button>
  );

  const message = (body: ReactNode) => (
    <div className="flex flex-col h-full w-full font-mono text-[12px]" style={{ color: t.textSecondary }}>
      <div className="flex justify-end px-3 py-1.5">{closeButton}</div>
      <div className="px-4 py-2">{body}</div>
    </div>
  );

  if (error) {
    return message(
      <div role="alert" style={{ color: t.red }}>
        {error}{' '}
        <button type="button" className="underline" onClick={() => void load()}>
          Retry
        </button>
      </div>
    );
  }
  if (!revisions) return message('Loading history…');
  if (left === undefined || right === undefined || latest === undefined) {
    return message(
      latest === undefined ? 'No earlier revision.' : `No earlier revision. History starts at v${latest}.`
    );
  }

  const picker = (label: string, value: string, key: 'left' | 'right') => (
    <select
      aria-label={label}
      value={value}
      onChange={(e) => setPicked((p) => ({ ...p, [key]: e.target.value }))}
      className="rounded px-1.5 py-0.5 min-w-0"
      style={{ backgroundColor: t.bgElevated, color: t.textPrimary, border: `1px solid ${t.border}` }}
    >
      {revisions.map((r) => (
        <option key={revisionKey(r)} value={revisionKey(r)}>
          {describe(r, latest)}
        </option>
      ))}
    </select>
  );

  const header = (
    <>
      <span className="truncate" style={{ color: t.textPrimary }}>
        Compare {title}
      </span>
      {picker('Older version', left, 'left')}
      <span>⇄</span>
      {picker('Newer version', right, 'right')}
      <span className="flex-1" />
      {closeButton}
    </>
  );

  if (texts[left] === undefined || texts[right] === undefined) return message('Loading revisions…');

  return (
    <DiffPanel
      oldText={texts[left]}
      newText={texts[right]}
      t={t}
      header={header}
      actions={
        left !== latest &&
        !archived && (
          <button
            type="button"
            className="px-2 py-0.5 rounded niu-hover-surface"
            style={{ border: `1px solid ${t.border}`, color: t.textPrimary }}
            title="Open this text in the editor as an unsaved draft"
            onClick={() => openNoteEditor(noteId, texts[left])}
          >
            Restore v{left}…
          </button>
        )
      }
    />
  );
}
