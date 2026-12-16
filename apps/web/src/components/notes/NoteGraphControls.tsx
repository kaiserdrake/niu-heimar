import { useRef, type KeyboardEvent } from 'react';
import type { ThemeTokens } from '../../theme';
import { graphToggles, wikiPageOptions, type GraphSettings } from '../../lib/noteGraphSettings';
import type { TreeNote } from '../../lib/vaultApi';

export function NoteGraphControls({
  settings, onChange, tags, matches, depth, onDepth, onNavigate, onFit, t,
}: {
  settings: GraphSettings;
  onChange: (settings: GraphSettings) => void;
  tags: ReadonlyArray<{ id: string; label: string; group: 'WORK' | 'OTHER' }>;
  matches: TreeNote[];
  depth?: number;
  onDepth?: (depth: number) => void;
  onNavigate: (id: string) => void;
  onFit: () => void;
  t: ThemeTokens;
}) {
  const find = useRef<HTMLInputElement>(null);
  const results = useRef<HTMLUListElement>(null);
  const popover = useRef<HTMLDetailsElement>(null);
  const surface = { color: t.textSecondary, backgroundColor: t.bgChrome, borderColor: t.border };

  const moveResultFocus = (event: KeyboardEvent, from: number) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const buttons = results.current?.querySelectorAll('button');
    if (!buttons?.length) return;
    const next = from + (event.key === 'ArrowDown' ? 1 : -1);
    event.preventDefault();
    if (next < 0) find.current?.focus();
    else buttons[Math.min(next, buttons.length - 1)].focus();
  };

  return (
    <div
      className="absolute top-2 right-2 z-10 flex max-w-[calc(100%-1rem)] flex-wrap justify-end items-center gap-2 rounded border px-2 py-1 text-xs"
      style={surface}
      onKeyDown={event => {
        if (event.key === 'Escape' && popover.current?.open) {
          popover.current.open = false;
          popover.current.querySelector('summary')?.focus();
        }
      }}
    >
      {depth !== undefined && (
        <label className="flex items-center gap-1">
          Depth
          <select value={depth} onChange={event => onDepth?.(Number(event.target.value))} style={surface}>
            {[1, 2, 3].map(value => <option key={value}>{value}</option>)}
          </select>
        </label>
      )}
      <div className="relative min-w-0 group/find">
        <input
          ref={find}
          type="search"
          aria-label="Find notes in graph"
          placeholder="Find"
          value={settings.find}
          onChange={event => onChange({ ...settings, find: event.target.value })}
          onKeyDown={event => {
            if (event.key === 'Enter' && matches[0]) onNavigate(matches[0].id);
            else moveResultFocus(event, -1);
          }}
          className="w-28 rounded border px-1.5 py-0.5"
          style={{ ...surface, color: t.textPrimary, backgroundColor: t.bgPty }}
        />
        {settings.find.trim() && (
          <ul
            ref={results}
            aria-label="Find results"
            className="absolute top-full right-0 mt-1 hidden w-56 max-w-[min(14rem,70vw)] max-h-36 overflow-auto rounded border p-1 shadow group-focus-within/find:block"
            style={surface}
          >
            {matches.length ? matches.map((note, index) => (
              <li key={note.id}>
                <button
                  type="button"
                  className="block w-full truncate rounded px-1.5 py-1 text-left niu-hover-surface"
                  title={note.relPath}
                  onClick={() => onNavigate(note.id)}
                  onKeyDown={event => moveResultFocus(event, index)}
                >
                  {note.title} <span style={{ color: t.textMuted }}>· {note.domain === 'UNASSIGNED' ? 'Unsorted' : note.domain}</span>
                </button>
              </li>
            )) : <li className="px-1.5 py-1" role="status">No matching notes</li>}
          </ul>
        )}
      </div>
      <details ref={popover} className="relative">
        <summary className="cursor-pointer select-none rounded px-1">Settings</summary>
        <div className="absolute right-0 top-full mt-1 w-48 max-h-52 overflow-auto rounded border p-2 shadow" style={surface}>
          <label className="flex items-center justify-between gap-2 py-0.5">
            Wiki pages
            <select value={settings.wikiPages} style={surface} onChange={event => {
              const option = wikiPageOptions.find(([value]) => value === event.target.value);
              if (option) onChange({ ...settings, wikiPages: option[0] });
            }}>
              {wikiPageOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          {graphToggles.map(([key, label]) => (
            <label className="flex items-center gap-2 py-0.5" key={key}>
              <input type="checkbox" checked={settings[key]}
                onChange={event => onChange({ ...settings, [key]: event.target.checked })} />
              {label}
            </label>
          ))}
          <fieldset className="mt-2 border-t pt-1" style={{ borderColor: t.border }}>
            <legend>Filter by tag</legend>
            {settings.tags.length > 0 && (
              <button type="button" className="mb-1 underline" onClick={() => onChange({ ...settings, tags: [] })}>
                Clear tags ({settings.tags.length})
              </button>
            )}
            {tags.length ? tags.map(({ id, label, group }) => (
              <label className="flex items-center gap-2 py-0.5" key={id}>
                <input type="checkbox" checked={settings.tags.includes(id)}
                  onChange={event => onChange({
                    ...settings,
                    tags: event.target.checked ? [...settings.tags, id] : settings.tags.filter(tag => tag !== id),
                  })} />
                <span className="break-all">{label}{group === 'WORK' ? ' · WORK' : ''}</span>
              </label>
            )) : <div style={{ color: t.textMuted }}>No tags</div>}
          </fieldset>
        </div>
      </details>
      <button type="button" className="rounded px-1 hover:opacity-75" onClick={onFit}>Fit</button>
    </div>
  );
}
