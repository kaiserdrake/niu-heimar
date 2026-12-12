import React, { useState } from 'react';
import {
  Crosshair,
  Globe,
  X,
} from 'lucide-react';
import type { ThemeTokens } from '../theme';

// ============================================================================
// Center View: Live Browser Preview + UI Element Annotation
// ============================================================================

export function LiveBrowserPreviewPane({
  onSendAnnotationsToAgent,
  t,
}: {
  onSendAnnotationsToAgent: (url: string, pins: Array<{ id: number; selector: string; note: string }>) => void;
  t: ThemeTokens;
}) {
  const [url, setUrl] = useState('http://127.0.0.1:5173');
  const [viewport, setViewport] = useState<'desktop' | 'mobile'>('desktop');
  const [annotateMode, setAnnotateMode] = useState(true);
  const [pins, setPins] = useState<Array<{ id: number; xPct: number; yPct: number; selector: string; note: string }>>([]);
  const [draftNote, setDraftNote] = useState('');

  const handleCanvasClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!annotateMode) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const xPct = Math.round(((e.clientX - rect.left) / rect.width) * 100);
    const yPct = Math.round(((e.clientY - rect.top) / rect.height) * 100);
    const nextId = pins.length + 1;
    setPins((prev) => [
      ...prev,
      {
        id: nextId,
        xPct,
        yPct,
        selector: `viewport(${xPct}%, ${yPct}%)`,
        note: draftNote.trim() || `Inspect element at (${xPct}%, ${yPct}%)`,
      },
    ]);
    setDraftNote('');
  };

  return (
    <div className="flex-1 flex flex-col overflow-hidden" style={{ backgroundColor: t.bgMain }}>
      <div
        className="px-3 py-2 flex items-center justify-between gap-2 flex-wrap shrink-0 font-mono text-xs"
        style={{ backgroundColor: t.bgChrome, borderBottom: `1px solid ${t.border}` }}
      >
        <div className="flex items-center gap-2 flex-1 min-w-[200px]">
          <Globe className="w-3.5 h-3.5 shrink-0" style={{ color: t.cyan }} />
          <input
            type="text"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            className="flex-1 rounded px-2 py-1 text-xs outline-none"
            style={{ backgroundColor: t.bgMain, border: `1px solid ${t.border}`, color: t.textPrimary }}
          />
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setViewport((v) => (v === 'desktop' ? 'mobile' : 'desktop'))}
            className="px-2 py-1 rounded text-[11px]"
            style={{ backgroundColor: t.bgElevated, color: t.textSecondary }}
          >
            {viewport === 'desktop' ? 'Desktop' : 'Mobile'}
          </button>
          <button
            type="button"
            onClick={() => setAnnotateMode((a) => !a)}
            className="px-2 py-1 rounded text-[11px] flex items-center gap-1 font-semibold"
            style={{
              backgroundColor: annotateMode ? `${t.purple}28` : t.bgElevated,
              color: annotateMode ? t.purple : t.textSecondary,
              border: `1px solid ${annotateMode ? t.purple : t.border}`,
            }}
          >
            <Crosshair className="w-3 h-3" /> Annotate ({pins.length})
          </button>
          <button
            type="button"
            disabled={pins.length === 0}
            onClick={() => onSendAnnotationsToAgent(url, pins)}
            className="px-2.5 py-1 rounded text-[11px] font-semibold disabled:opacity-40"
            style={{ backgroundColor: t.blue, color: '#ffffff' }}
          >
            Send Pins to Agent
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-auto p-4 flex flex-col items-center gap-3">
        <div
          className="relative rounded-xl overflow-hidden transition-all"
          style={{
            width: viewport === 'desktop' ? '100%' : 390,
            maxWidth: 960,
            height: 400,
            backgroundColor: t.bgPty,
            border: `1px solid ${t.border}`,
          }}
        >
          <iframe src={url} title="Live Preview" className="w-full h-full border-0" />
          {annotateMode && (
            <div onClick={handleCanvasClick} className="absolute inset-0 cursor-crosshair bg-transparent" />
          )}
          {pins.map((p) => (
            <div
              key={p.id}
              style={{ left: `${p.xPct}%`, top: `${p.yPct}%`, backgroundColor: t.purple, color: '#ffffff' }}
              className="absolute -translate-x-1/2 -translate-y-1/2 w-5 h-5 rounded-full text-[10px] font-bold flex items-center justify-center shadow-lg pointer-events-none"
            >
              {p.id}
            </div>
          ))}
        </div>

        <div className="w-full max-w-[960px] space-y-1.5 font-mono text-xs">
          <input
            type="text"
            value={draftNote}
            onChange={(e) => setDraftNote(e.target.value)}
            placeholder="Note for the next pin you drop on the preview canvas..."
            className="w-full rounded-lg px-3 py-1.5 outline-none text-xs"
            style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}`, color: t.textPrimary }}
          />
          {pins.map((p) => (
            <div
              key={p.id}
              className="px-3 py-1.5 rounded-lg flex items-center justify-between gap-2"
              style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.borderSubtle}` }}
            >
              <div className="truncate">
                <span className="font-bold mr-1.5" style={{ color: t.purple }}>#{p.id}</span>
                <span className="mr-2" style={{ color: t.cyan }}>{p.selector}</span>
                <span style={{ color: t.textSecondary }}>{p.note}</span>
              </div>
              <button type="button" onClick={() => setPins((prev) => prev.filter((x) => x.id !== p.id))} style={{ color: t.textMuted }}>
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
