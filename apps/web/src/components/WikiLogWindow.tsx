import { useEffect, useRef, useState } from 'react';
import { errorMessage } from '../api';
import { fetchWikiLog } from '../lib/vaultApi';
import { getViewportSize } from '../lib/windowGeometry';
import type { ThemeTokens } from '../theme';
import type { DomainName } from '../types';
import { FloatingWindowFrame } from './FloatingWindowFrame';

export interface WikiLogTarget {
  domain: DomainName;
  projectId: string;
  projectName: string;
  sessionId?: string;
}

const bounds = { minW: 360, minH: 220, defaultW: 640, defaultH: 360 };

/** Read-only, terminal-style view of the wiki curator's steps for one project. */
export function WikiLogWindow({ target, onClose, t }: { target: WikiLogTarget; onClose: () => void; t: ThemeTokens }) {
  const { domain, projectId, projectName, sessionId } = target;
  const [lines, setLines] = useState<Array<{ at: number; text: string }>>([]);
  const [error, setError] = useState('');
  const [minimized, setMinimized] = useState(false);
  const [vp, setVp] = useState(getViewportSize);
  const scroller = useRef<HTMLDivElement>(null);
  const following = useRef(true);

  useEffect(() => {
    const resize = () => setVp(getViewportSize());
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    setLines([]);
    const load = async () => {
      try {
        const next = await fetchWikiLog(domain, projectId, sessionId, controller.signal);
        if (controller.signal.aborted) return;
        setLines(next);
        setError('');
      } catch (err) {
        if (controller.signal.aborted) return;
        setError(errorMessage(err));
      }
      timer = setTimeout(load, 1500);
    };
    void load();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [domain, projectId, sessionId]);

  useEffect(() => {
    const el = scroller.current;
    if (el && following.current) el.scrollTop = el.scrollHeight;
  }, [lines, minimized]);

  const title = `Wiki log: ${projectName}`;
  return (
    <FloatingWindowFrame
      windowKey="wiki-log"
      storageKey="niu:wikiLogWindow"
      bounds={bounds}
      vp={vp}
      cascade={0}
      minimized={minimized}
      t={t}
      ariaLabel={title}
      title={title}
      dockTitle={title}
      onMinimize={() => setMinimized(true)}
      onRestore={() => setMinimized(false)}
      onClose={onClose}
    >
      <div
        ref={scroller}
        role="log"
        onScroll={(e) => {
          const el = e.currentTarget;
          following.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
        }}
        className="flex-1 min-h-0 overflow-auto p-3 font-mono text-[11.5px] leading-relaxed select-text"
        style={{ backgroundColor: t.bgMain, color: t.textPrimary }}
      >
        {error && <div style={{ color: t.red }}>{error}</div>}
        {!error && lines.length === 0 && (
          <div style={{ color: t.textMuted }}>No steps recorded since the hub last started.</div>
        )}
        {lines.map((line, index) => (
          <div key={`${line.at}-${index}`} className="whitespace-pre-wrap break-words">
            <span style={{ color: t.textMuted }}>{new Date(line.at).toLocaleTimeString()} </span>
            <span style={{ color: line.text.startsWith('!') ? t.red : undefined }}>{line.text}</span>
          </div>
        ))}
      </div>
    </FloatingWindowFrame>
  );
}
