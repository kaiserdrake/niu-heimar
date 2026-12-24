import { useState } from 'react';
import type { SourceInput } from '../../plugins/installedApi';
import { sourceInput } from './installedModel';
import { Button, type Theme } from './ui';

export function AddPlugin({ t, disabled, onAdd, onClose }: Theme & {
  disabled: boolean;
  /** Resolves to false when the hub refused, so that the input is kept. */
  onAdd(source: SourceInput): Promise<boolean>;
  onClose(): void;
}) {
  const [kind, setKind] = useState<'url' | 'folder'>('url');
  const [value, setValue] = useState('');
  const [link, setLink] = useState(false);
  const [problem, setProblem] = useState('');

  return <form className="rounded-xl border p-4 space-y-3" style={{ borderColor: t.border, background: t.bgChrome }}
    onSubmit={async event => {
      event.preventDefault();
      const source = sourceInput(kind, value, link);
      if ('error' in source) return setProblem(source.error);
      setProblem('');
      if (await onAdd(source)) onClose();
    }}>
    <h3 className="font-semibold">Add plugin</h3>
    <div className="flex flex-wrap gap-4 text-xs">
      {([['url', 'HTTPS release link (.tgz)'], ['folder', 'Folder on the hub machine']] as const).map(([id, label]) =>
        <label key={id} className="flex items-center gap-1.5">
          <input type="radio" name="plugin-source" checked={kind === id}
            onChange={() => { setKind(id); setValue(''); setProblem(''); }} />
          {label}
        </label>)}
    </div>
    <input type="text" value={value} onChange={event => setValue(event.target.value)} autoFocus
      autoCapitalize="none" autoCorrect="off" spellCheck={false}
      aria-label={kind === 'url' ? 'Release link' : 'Folder path'}
      placeholder={kind === 'url' ? 'https://example.org/plugin-1.0.0.tgz' : '~/projects/my-plugin/dist'}
      className="w-full rounded-lg px-3 py-2 text-xs font-mono"
      style={{ background: t.bgMain, color: t.textPrimary, border: `1px solid ${t.border}` }} />
    {kind === 'folder' && <label className="flex items-start gap-2 text-xs">
      <input type="checkbox" className="mt-0.5" checked={link} onChange={event => setLink(event.target.checked)} />
      <span>
        Link for development
        <span className="block" style={{ color: t.textSecondary }}>
          Serve the folder itself, so a reload picks up new builds. A linked plugin is not pinned. Otherwise 9hub
          keeps a copy.
        </span>
      </span>
    </label>}
    {problem && <p role="alert" className="text-xs" style={{ color: t.red }}>{problem}</p>}
    <p className="text-xs" style={{ color: t.textSecondary }}>
      The plugin is added switched off. You review what it asks for before it runs.
    </p>
    <div className="flex gap-2">
      <Button t={t} type="submit" color={t.blue} disabled={disabled}>Add and review</Button>
      <Button t={t} onClick={onClose}>Cancel</Button>
    </div>
  </form>;
}
