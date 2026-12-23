import { useEffect, useState } from 'react';
import { Folder } from 'lucide-react';
import { errorMessage, hubFetch } from '../api';
import type { ThemeTokens } from '../theme';
import type { DomainName } from '../types';

interface Listing {
  path: string;
  folders: string[];
  truncated: boolean;
  selectable: boolean;
  domain: DomainName | null;
  reason: string;
  warning?: string;
}

export function DirectoryBrowser({ machineId, initialPath, onSelect, onBack, t }: {
  machineId: string;
  initialPath: string;
  onSelect: (path: string) => void;
  onBack: () => void;
  t: ThemeTokens;
}) {
  const [path, setPath] = useState(initialPath);
  const [showHidden, setShowHidden] = useState(false);
  const [listing, setListing] = useState<Listing>();
  const [retry, setRetry] = useState(0);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError('');
    hubFetch<Listing>('/api/session-directories/list', {
      method: 'POST', body: JSON.stringify({ machineId, path, showHidden }), signal: controller.signal,
    }).then(result => {
      if (!controller.signal.aborted) setListing(result);
    }).catch(err => {
      if (!controller.signal.aborted) setError(errorMessage(err));
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [machineId, path, showHidden, retry]);

  const parts = listing?.path.split('/').filter(Boolean) || [];
  return (
    <section className="w-full max-w-2xl h-[90dvh] sm:max-h-[36rem] flex flex-col rounded-xl p-4 gap-3 font-mono text-xs"
      style={{ background: t.bgChrome, color: t.textPrimary }}>
      <div className="flex justify-between gap-2">
        <h2 id="niu-new-session-modal-title">Browse folders</h2>
        <label><input type="checkbox" checked={showHidden} disabled={loading}
          onChange={e => setShowHidden(e.target.checked)} /> Show hidden</label>
      </div>
      <nav aria-label="Directory" className="flex flex-wrap max-h-24 overflow-auto" style={{ color: t.cyan }}>
        {['/', ...parts].map((name, i) => (
          <button type="button" key={i} disabled={loading} className="p-1 break-all hover:underline"
            onClick={() => setPath('/' + parts.slice(0, i).join('/'))}>{name}{i > 0 && '/'}</button>
        ))}
        <button type="button" disabled={loading} className="ml-auto p-1" onClick={() => setPath('~')}>Home</button>
      </nav>
      <div className="flex-1 overflow-auto rounded-lg p-1" style={{ background: t.bgMain }} key={listing?.path}>
        {loading ? <p role="status">Loading folders…</p> : listing?.folders.map(name => (
          <button type="button" key={name} className="flex w-full items-center gap-2 p-2 rounded niu-hover-surface text-left break-all whitespace-pre-wrap"
            onClick={() => setPath((listing.path === '/' ? '' : listing.path) + '/' + name)}>
            <Folder size={14} className="shrink-0" />{name}
          </button>
        ))}
        {!loading && listing?.folders.length === 0 && <p>No visible folders</p>}
        {listing?.truncated && <p>Showing 500 folders. Enter other paths manually.</p>}
      </div>
      {error && <p role="alert" style={{ color: t.red }}>{error} <button type="button" className="underline" onClick={() => setRetry(n => n + 1)}>Retry</button></p>}
      {!loading && listing && <p>{listing.domain} {listing.reason} {listing.warning}</p>}
      <div className="flex justify-between">
        <button type="button" onClick={onBack}>Back</button>
        <button type="button" className="rounded px-3 py-2 disabled:opacity-40" style={{ background: t.blue, color: 'white' }}
          disabled={loading || !!error || !listing?.selectable} onClick={() => listing && onSelect(listing.path)}>Select this folder</button>
      </div>
    </section>
  );
}
