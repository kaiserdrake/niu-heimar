import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import { hubFetch, readFileAsBase64 } from '../api';
import {
  annotationMessage, onBoxBorder, createMark, moveMark, numberedMarks, resizeMark, scaledSize,
  type Mark, type Point, type Size,
} from '../lib/annotation';
import type { ThemeTokens } from '../theme';
import type { ChatAttachment } from '../types';
import { ConfirmDialog } from './ConfirmDialog';
import { Modal } from './Modal';

export interface AnnotationTarget {
  herdrId: string;
  label: string;
  provider: string;
  live: boolean;
}

export interface AnnotateDialogProps {
  t: ThemeTokens;
  /** Pass the current active session on every render, including null on deselection. */
  sessionId: string | null;
  /** Agents belonging to the active session. */
  targets: AnnotationTarget[];
  defaultTarget: string;
  initialImage?: File;
  /** Resolve only on success. Reject to keep the draft open for retry. */
  onSend: (herdrId: string, message: string, attachments: ChatAttachment[]) => Promise<void>;
  onClose: () => void;
}

const MB = 1024 * 1024;
const ink = '#dc0047';
const errorText = (err: unknown) => err instanceof Error ? err.message : String(err);

function context(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas unavailable.');
  return ctx;
}

async function decode(file: File) {
  if (file.size > 25 * MB) throw new Error('Choose an image up to 25 MB.');
  if (!file.type.startsWith('image/')) throw new Error('Choose an image file.');
  const image = new Image();
  image.src = URL.createObjectURL(file);
  try {
    await image.decode();
    const canvas = document.createElement('canvas');
    Object.assign(canvas, scaledSize(image.naturalWidth, image.naturalHeight));
    const ctx = context(canvas);
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas;
  } finally {
    URL.revokeObjectURL(image.src);
  }
}

function badge(m: Mark, size: Size) {
  const r = Math.min(16, Math.max(4, size.width / 16), size.width / 2, size.height / 2);
  return {
    r,
    x: Math.max(r, Math.min(size.width - r, m.x)),
    y: Math.max(r, Math.min(size.height - r, m.y)),
  };
}

// Preview and export use the same renderer. Only the preview has selection handles.
function paint(canvas: HTMLCanvasElement, source: HTMLCanvasElement, marks: Mark[], selected?: number) {
  const ctx = context(canvas);
  ctx.drawImage(source, 0, 0);
  for (const m of numberedMarks(marks)) {
    const { x, y, r } = badge(m, source);
    const unit = r / 16;
    ctx.fillStyle = ink;
    if (m.kind === 'box') {
      ctx.lineWidth = 7 * unit;
      ctx.strokeStyle = 'white';
      ctx.strokeRect(m.x, m.y, m.width, m.height);
      ctx.lineWidth = 3 * unit;
      ctx.strokeStyle = ink;
      ctx.strokeRect(m.x, m.y, m.width, m.height);
      if (m.id === selected) {
        ctx.fillRect(m.x + m.width - 10 * unit, m.y + m.height - 10 * unit, 20 * unit, 20 * unit);
        ctx.strokeStyle = 'white';
        ctx.strokeRect(m.x + m.width - 10 * unit, m.y + m.height - 10 * unit, 20 * unit, 20 * unit);
      }
    }
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.lineWidth = 2 * unit;
    ctx.strokeStyle = 'white';
    ctx.stroke();
    if (m.id === selected) {
      ctx.beginPath();
      ctx.arc(x, y, r + 3 * unit, 0, Math.PI * 2);
      ctx.strokeStyle = ink;
      ctx.stroke();
    }
    ctx.fillStyle = 'white';
    ctx.font = `bold ${r * 1.125}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(m.number), x, y, r * 1.6);
  }
}

async function encode(source: HTMLCanvasElement, marks: Mark[]) {
  const canvas = document.createElement('canvas');
  canvas.width = source.width;
  canvas.height = source.height;
  paint(canvas, source, marks);
  const blob = (type: string) => new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(result => result ? resolve(result) : reject(new Error('Image encoding failed.')), type, 0.92));
  const png = await blob('image/png');
  const data = png.size > 5 * MB ? await blob('image/jpeg') : png;
  return new File([data], data.type === 'image/png' ? 'annotation.png' : 'annotation.jpg', { type: data.type });
}

type Drag = {
  pointerId: number;
  start: Point;
  original?: Mark;
  resize: boolean;
  id: number;
};

function position(e: PointerEvent<HTMLCanvasElement>) {
  const canvas = e.currentTarget;
  const rect = canvas.getBoundingClientRect();
  return {
    x: (e.clientX - rect.left) * canvas.width / rect.width,
    y: (e.clientY - rect.top) * canvas.height / rect.height,
    scale: canvas.width / rect.width,
  };
}

// The dialog sits inside the app's main (chat) area with a margin around it. Viewport units would be wrong here: View Scale
// zooms them too, which pushes the dialog past the window edges.
function mainArea() {
  const rect = document.querySelector('[data-app-main]')?.getBoundingClientRect();
  if (!rect) return undefined;
  const zoom = Number(getComputedStyle(document.documentElement).zoom) || 1;
  const width = rect.width / zoom;
  const height = rect.height / zoom;
  const gap = Math.min(32, width * 0.04, height * 0.04);
  return { left: rect.left / zoom + gap, top: rect.top / zoom + gap, width: width - 2 * gap, height: height - 2 * gap };
}

export function AnnotateDialog(props: AnnotateDialogProps) {
  const { t, sessionId, targets, defaultTarget, onClose } = props;
  const [owner] = useState(sessionId);
  const [target, setTarget] = useState(defaultTarget);
  const [file, setFile] = useState(props.initialImage);
  const [source, setSource] = useState<HTMLCanvasElement>();
  const [marks, setMarks] = useState<Mark[]>([]);
  const [selected, setSelected] = useState<number>();
  const [page, setPage] = useState('');
  const [overall, setOverall] = useState('');
  const [sending, setSending] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState('');
  const preview = useRef<HTMLCanvasElement>(null);
  const comments = useRef(new Map<number, HTMLTextAreaElement>());
  const nextId = useRef(1);
  const inFlight = useRef(false);
  const drag = useRef<Drag | null>(null);
  const latest = useRef<AnnotateDialogProps | null>(props);
  const changed = !owner || owner !== sessionId;
  const live = changed ? [] : targets.filter(a => a.live);
  const agent = live.find(a => a.herdrId === target);
  const allowed = agent && agent.provider !== 'ollama';
  const ready = source && !file && allowed && !sending && (marks.length > 0 || overall.trim() !== '');

  useLayoutEffect(() => {
    latest.current = props;
    return () => { latest.current = null; };
  }, [props]);

  const [area, setArea] = useState(mainArea);
  useLayoutEffect(() => {
    const main = document.querySelector('[data-app-main]');
    if (!main) return;
    const observer = new ResizeObserver(() => setArea(mainArea()));
    observer.observe(main);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    // Modal handles Escape and Tab at window capture. Give IME first refusal.
    const guard = (event: globalThis.KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) event.stopImmediatePropagation();
    };
    window.addEventListener('keydown', guard, true);
    return () => window.removeEventListener('keydown', guard, true);
  }, []);

  useEffect(() => {
    if (!file) return;
    let cancelled = false;
    setError('');
    decode(file).then(image => {
      if (!cancelled) {
        setSource(image);
        setFile(undefined);
      }
    }).catch(err => {
      if (!cancelled) {
        setError(errorText(err));
        setFile(undefined);
      }
    });
    return () => { cancelled = true; };
  }, [file]);

  useLayoutEffect(() => {
    if (source && preview.current) {
      paint(preview.current, source, marks, selected);
    }
  }, [source, marks, selected, confirm, file]);

  useEffect(() => {
    if (!confirm && !sending) preview.current?.focus({ preventScroll: true });
  }, [source, confirm, sending]);

  function close() {
    drag.current = null;
    if (sending || marks.length || overall.trim() || page.trim()) setConfirm(true);
    else onClose();
  }

  async function send() {
    if (!ready || !source || !owner || drag.current || inFlight.current) return;
    inFlight.current = true;
    setSending(true);
    setError('');
    function checkTarget() {
      const current = latest.current;
      if (!current || current.sessionId !== owner) throw new Error('Active session changed.');
      if (!current.targets.some(a => a.live && a.herdrId === target && a.provider === agent?.provider)) {
        throw new Error('Target is no longer available.');
      }
      return current;
    }
    try {
      const message = annotationMessage(source, marks, page, overall);
      const image = await encode(source, marks);
      const dataBase64 = await readFileAsBase64(image);
      checkTarget();
      // The hub resolves the owning project's domain from sessionId.
      const { attachments } = await hubFetch<{ attachments: ChatAttachment[] }>('/api/attachments', {
        method: 'POST',
        body: JSON.stringify({
          sessionId: owner, files: [{ name: image.name, mimeType: image.type, dataBase64 }],
        }),
      });
      if (!attachments?.[0]?.id) throw new Error('Image upload failed.');
      await checkTarget().onSend(target, message, attachments);
      latest.current?.onClose();
    } catch (err) {
      inFlight.current = false;
      setConfirm(false);
      setError(errorText(err));
      setSending(false);
    }
  }

  function remove(id: number) {
    const remaining = marks.filter(m => m.id !== id);
    setMarks(remaining);
    setSelected(remaining.at(-1)?.id);
    preview.current?.focus({ preventScroll: true });
  }

  function edit(id: number) {
    setSelected(id);
    comments.current.get(id)?.focus();
  }

  function update(mark: Mark) {
    setMarks(prev => prev.some(m => m.id === mark.id)
      ? prev.map(m => m.id === mark.id ? mark : m)
      : [...prev, mark]);
  }

  function begin(e: PointerEvent<HTMLCanvasElement>) {
    if (!source || file || sending || drag.current || e.button !== 0) return;
    e.currentTarget.focus({ preventScroll: true });
    e.currentTarget.setPointerCapture(e.pointerId);
    const start = position(e);
    const near = (x: number, y: number, radius: number) =>
      Math.hypot(start.x - x, start.y - y) <= Math.max(radius, 7 * start.scale);
    const handle = (m: Mark) => m.kind === 'box' && m.id === selected &&
      near(m.x + m.width, m.y + m.height, badge(m, source).r * 0.75);
    const topFirst = [...marks].reverse();
    const original = marks.find(handle) ?? topFirst.find(m => {
      const b = badge(m, source);
      return near(b.x, b.y, b.r);
    }) ?? topFirst.find(m => onBoxBorder(m, start, 5 * start.scale));
    const id = original?.id ?? nextId.current++;
    drag.current = { pointerId: e.pointerId, start, original, id, resize: !!original && handle(original) };
    setSelected(id);
    if (!original) update(createMark(id, start, null, source));
  }

  function track(e: PointerEvent<HTMLCanvasElement>) {
    const d = drag.current;
    if (!source || !d || d.pointerId !== e.pointerId) return;
    const end = position(e);
    const dx = end.x - d.start.x;
    const dy = end.y - d.start.y;
    if (d.original) {
      update((d.resize ? resizeMark : moveMark)(d.original, dx, dy, source));
    } else {
      update(createMark(d.id, d.start, Math.hypot(dx, dy) >= 4 * end.scale ? end : null, source));
    }
    if (e.type === 'pointerup') {
      drag.current = null;
      if (!d.original) edit(d.id);
    }
  }

  function keys(e: KeyboardEvent) {
    if (e.isComposing || e.keyCode === 229 || sending || drag.current) return;
    if (e.key === 'Enter' && e.ctrlKey) {
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) void send();
      return;
    }
    if (!source || file || e.ctrlKey || e.metaKey ||
        (e.target instanceof Element && e.target.closest('input, textarea, select, button, [contenteditable]'))) return;
    const mark = marks.find(m => m.id === selected);
    const step = e.shiftKey ? 1 : 10;
    const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
    const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
    if (e.key.toLowerCase() === 'n' && !e.altKey && !e.repeat) {
      const id = nextId.current++;
      update(createMark(id, { x: source.width / 2, y: source.height / 2 }, null, source));
      setSelected(id);
      requestAnimationFrame(() => comments.current.get(id)?.focus());
    } else if (mark && (dx || dy)) {
      update((e.altKey ? resizeMark : moveMark)(mark, dx, dy, source));
    } else if (mark && e.key === 'Enter') edit(mark.id);
    else if (mark && e.key === 'Delete') remove(mark.id);
    else return;
    e.preventDefault();
    e.stopPropagation();
  }

  // Blank space focuses the modal shell. A disabled submit button can also leave focus on body.
  useLayoutEffect(() => {
    if (confirm) return;
    const paste = (e: ClipboardEvent) => {
      const files = e.clipboardData?.files;
      if (!files?.length) return;
      e.preventDefault();
      e.stopPropagation();
      accept(files);
    };
    window.addEventListener('keydown', keys, true);
    window.addEventListener('paste', paste, true);
    return () => {
      window.removeEventListener('keydown', keys, true);
      window.removeEventListener('paste', paste, true);
    };
  });

  if (confirm) return (
    <ConfirmDialog title={sending ? 'Close while sending?' : 'Discard annotations?'} t={t} onClose={() => setConfirm(false)}
      actions={[
        { label: sending ? 'Keep waiting' : 'Keep editing', onClick: () => setConfirm(false) },
        { label: sending ? 'Close anyway' : 'Discard', color: t.red, onClick: onClose },
      ]}>
      <p style={{ color: t.textSecondary }}>{sending
        ? 'Closing discards your marks. An upload may stop, but an already submitted message may still arrive. Check the conversation before resending.'
        : 'The screenshot, page URL and comments will be lost.'}</p>
    </ConfirmDialog>
  );

  const field = { backgroundColor: t.bgElevated, border: `1px solid ${t.border}`, color: t.textPrimary };
  function accept(files: FileList) {
    if (sending || drag.current || !files.length) return;
    if (marks.length) {
      setError('Remove all marks before replacing the image.');
      return;
    }
    setFile(Array.from(files).find(f => f.type.startsWith('image/')) ?? files[0]);
  }

  return (
    <Modal ariaLabel="Annotate screenshot" onClose={close}>
      <div className="flex flex-col overflow-hidden rounded-2xl p-4 gap-3 text-[length:var(--niu-font-size)] font-mono shadow-2xl"
        style={{ ...(area ? { position: 'fixed', ...area } : { width: '100%', height: '100%' }), backgroundColor: t.bgMain, color: t.textPrimary, border: `1px solid ${t.border}` }}
        onDragOver={e => { e.preventDefault(); e.stopPropagation(); }}
        onDrop={e => { e.preventDefault(); e.stopPropagation(); accept(e.dataTransfer.files); }}>
        <header className="flex items-center justify-between gap-2">
          <strong>Annotate screenshot</strong>
          <button type="button" onClick={close} className="rounded-lg px-3 py-1.5" style={field}>
            Close
          </button>
        </header>
        <div className="grid flex-1 min-h-0 gap-3 grid-rows-2 md:grid-rows-1 md:grid-cols-[1fr_20rem]">
          <div className="relative min-w-0 min-h-0 rounded-xl" style={{ backgroundColor: t.bgChrome }}>
            <div className="absolute inset-2 flex overflow-auto">
            {file ? <span className="m-auto" role="status">Loading screenshot…</span> : source ? (
              <canvas ref={preview} width={source.width} height={source.height} tabIndex={0}
                aria-label="Screenshot. N adds a pin. Arrows move, Shift for one pixel, Alt to resize. Enter edits, Delete removes."
                className="m-auto max-w-full max-h-full touch-none cursor-crosshair focus-visible:outline"
                style={{ outlineColor: t.blue }}
                onPointerDown={begin} onPointerMove={track} onPointerUp={track}
                onLostPointerCapture={() => { drag.current = null; }} />
            ) : (
              <div className="m-auto space-y-3 text-center">
                <strong>Paste a screenshot (Ctrl+V) or drop an image here</strong>
                <p style={{ color: t.textSecondary }}>Win+Shift+S to capture · 25 MB maximum</p>
                <input type="file" accept="image/*" aria-label="Choose screenshot" className="max-w-full"
                  onChange={e => { if (e.target.files) accept(e.target.files); e.target.value = ''; }} />
              </div>
            )}
            </div>
          </div>
          <fieldset disabled={sending} className="min-h-0 min-w-0 overflow-y-auto space-y-3 p-1">
            <p style={{ color: t.textSecondary }}>
              Click for a pin or drag for a box. Drag a number or box border to move it. Pull the selected box’s lower right corner to resize.
            </p>
            {numberedMarks(marks).map(m => (
              <div key={m.id} className="space-y-1">
                <div className="flex items-center justify-between">
                  <button type="button" style={{ color: selected === m.id ? t.blue : t.textPrimary }}
                    onClick={() => { setSelected(m.id); preview.current?.focus({ preventScroll: true }); }}>
                    {m.number}. {m.kind === 'box' ? 'Box' : 'Pin'} · {m.x}, {m.y}
                  </button>
                  <button type="button" aria-label={`Remove mark ${m.number}`} style={{ color: t.red }}
                    onClick={() => remove(m.id)}>Remove</button>
                </div>
                <textarea aria-label={`Comment for mark ${m.number}`} rows={2} placeholder="Comment"
                  className="w-full rounded-lg p-2" style={field} value={m.comment}
                  ref={node => { if (node) comments.current.set(m.id, node); else comments.current.delete(m.id); }}
                  onFocus={() => setSelected(m.id)}
                  onChange={e => update({ ...m, comment: e.target.value })} />
              </div>
            ))}
            <label className="block">Page URL (optional)
              <input type="url" className="mt-1 w-full rounded-lg p-2" style={field}
                value={page} onChange={e => setPage(e.target.value)} />
            </label>
            <label className="block">Overall comment
              <textarea rows={3} className="mt-1 w-full rounded-lg p-2" style={field}
                placeholder="Required if there are no marks" value={overall} onChange={e => setOverall(e.target.value)} />
            </label>
          </fieldset>
        </div>
        {source && <p style={{ color: t.textSecondary }}>
          N adds a pin · Arrows move 10 px · Shift moves 1 px · Alt resizes · Enter edits · Delete removes
        </p>}
        {agent?.provider === 'opencode' && <p style={{ color: t.yellow }}>OpenCode image support depends on the model.</p>}
        {(changed || !allowed || error) && <p role="alert" className="max-h-16 overflow-auto break-words" style={{ color: t.red }}>
          {changed ? 'Active session changed. Reopen Annotate in the current session.'
            : agent?.provider === 'ollama' ? 'Ollama cannot read screenshots.'
            : !agent ? 'Select a live agent.' : error}
        </p>}
        <footer className="flex items-center gap-2">
          <label htmlFor="annotation-target">Target</label>
          <select id="annotation-target" className="min-w-0 flex-1 rounded-lg p-2" style={field}
            disabled={sending} value={agent ? target : ''} onChange={e => setTarget(e.target.value)}>
            {!agent && <option disabled value="">Choose a live agent</option>}
            {live.map(a => <option key={a.herdrId} value={a.herdrId} disabled={a.provider === 'ollama'}>
              {a.label} ({a.provider})
            </option>)}
          </select>
          <button type="button" disabled={!ready} onClick={() => void send()}
            className="rounded-lg px-3 py-2 font-semibold disabled:opacity-50"
            style={{ backgroundColor: t.blue, color: t.bgMain }}>
            {sending ? 'Sending…' : 'Send (Ctrl+Enter)'}
          </button>
        </footer>
      </div>
    </Modal>
  );
}
