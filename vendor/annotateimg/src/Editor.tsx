import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import type { PluginHost, PluginImage } from '@9hub/plugin-sdk';
import { active, annotationMessage, blocked, deliver, selectable, type Owner } from './message';
import { decode, encode, inputBlob } from './image';
import { paint } from './render';
import { preferences, presets } from './presets';
import {
  badge, moveTail, onShaft, onBoxBorder, createMark, moveMark, numberedMarks, resizeMark,
  exportGeometry, tailHandle, type DrawTool, type Mark, type Point, type Size,
} from './shapes';

const errorText = (err: unknown) => err instanceof Error ? err.message : String(err);

type Drag = {
  pointerId: number;
  start: Point;
  original?: Mark;
  apply: typeof moveMark;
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
  const rect = document.querySelector('[data-app-main]')?.getBoundingClientRect()
    ?? { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
  const zoom = Number(getComputedStyle(document.documentElement).zoom) || 1;
  const width = rect.width / zoom;
  const height = rect.height / zoom;
  const gap = Math.min(32, width * 0.04, height * 0.04);
  return { left: rect.left / zoom + gap, top: rect.top / zoom + gap, width: width - 2 * gap, height: height - 2 * gap };
}

interface EditorProps {
  host: PluginHost;
  owner: Owner;
  image?: PluginImage;
}

export default function Editor({ host, owner, image }: EditorProps) {
  const changed = !active(host, owner);
  const t = host.theme.tokens;
  const live = changed ? [] : host.agents().filter(a => a.live && a.role !== 'orchestrator-parked');
  const skills = changed ? [] : host.skills();
  const [defaults] = useState(() => changed
    ? { colour: '#dc0047', preset: '', keep: false, remember: false } : preferences(host));
  const [keep, setKeep] = useState(defaults.keep);
  const [choice, setChoice] = useState(defaults.preset);
  const skill = choice.startsWith('skill:') ? choice.slice(6) : undefined;
  const [target, setTarget] = useState(() => live.find(selectable)?.herdrId ?? '');
  const [file, setFile] = useState<PluginImage | undefined>(image);
  const original = useRef<string>();
  const dialog = useRef<HTMLDivElement>(null);
  const mounted = useRef(true);
  const onClose = () => host.closeDialog();
  const [source, setSource] = useState<HTMLCanvasElement>();
  const [tool, setTool] = useState<DrawTool>('box');
  const [marks, setMarks] = useState<Mark[]>([]);
  const [selected, setSelected] = useState<number>();
  const [page, setPage] = useState('');
  const [instruction, setInstruction] = useState(defaults.preset);
  const [sending, setSending] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState('');
  const preview = useRef<HTMLCanvasElement>(null);
  const comments = useRef(new Map<number, HTMLTextAreaElement>());
  const nextId = useRef(1);
  const inFlight = useRef(false);
  const drag = useRef<Drag | null>(null);
  const agent = live.find(a => a.herdrId === target);
  const allowed = agent && selectable(agent);
  const ready = source && !file && allowed && !sending && (marks.length || instruction.trim() || skill);

  useLayoutEffect(() => {
    mounted.current = true;
    const previous = document.activeElement;
    dialog.current?.querySelector("button")?.focus();
    return () => {
      mounted.current = false;
      if (previous instanceof HTMLElement) previous.focus({ preventScroll: true });
    };
  }, []);

  const [area, setArea] = useState(mainArea);
  useLayoutEffect(() => {
    const measure = () => setArea(mainArea());
    const observer = new ResizeObserver(measure);
    observer.observe(document.querySelector('[data-app-main]') ?? document.documentElement);
    window.addEventListener('resize', measure);
    measure();
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [host.theme.viewScale]);

  useEffect(() => {
    if (!file || changed) return;
    let cancelled = false;
    setError('');
    inputBlob(file).then(decode).then(image => {
      if (!cancelled) {
        original.current = file.attachmentId;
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
  }, [file, changed]);

  useLayoutEffect(() => {
    if (source && preview.current) {
      paint(preview.current, source, marks, defaults.colour, selected);
    }
  }, [source, marks, selected, confirm, file, changed]);

  useEffect(() => {
    if (!confirm && !sending) preview.current?.focus({ preventScroll: true });
  }, [source, confirm, sending]);

  function close() {
    drag.current = null;
    if (sending || marks.length || skill || instruction.trim() || page.trim()) setConfirm(true);
    else onClose();
  }

  async function send() {
    if (!ready || !source || !owner || drag.current || inFlight.current) return;
    inFlight.current = true;
    setSending(true);
    setError('');
    try {
      const output = exportGeometry(source, marks);
      const message = annotationMessage(output.size, output.marks, page, instruction, skill);
      const encoded = await encode(source, output.marks, output.size, defaults.colour);
      const cleaned = await deliver(host, owner, agent, encoded, message, skill, original.current, () => mounted.current);
      if (cleaned) original.current = undefined;
      if (!mounted.current) return;
      if (cleaned) host.notify('Sent to ' + (agent.name || target), 'success');
      if (!keep) onClose();
    } catch (err) {
      setError(errorText(err));
    } finally {
      inFlight.current = false;
      setConfirm(false);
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
    if (changed || !source || file || sending || drag.current || e.button !== 0) return;
    e.currentTarget.focus({ preventScroll: true });
    e.currentTarget.setPointerCapture(e.pointerId);
    const start = position(e);
    const near = (x: number, y: number, radius: number) =>
      Math.hypot(start.x - x, start.y - y) <= Math.max(radius, 7 * start.scale);
    const active = marks.find(m => m.id === selected);
    function handleAction(m: Mark, size: Size) {
      const b = badge(m, size);
      if (m.kind === 'box' && near(m.x + m.width, m.y + m.height, b.r * 0.75)) return resizeMark;
      if (m.kind !== 'arrow') return;
      const h = tailHandle(b, m, size);
      const radius = Math.min(b.r * 0.75, Math.max(b.r / 2, 7 * start.scale));
      if (Math.hypot(start.x - h.x, start.y - h.y) <= radius) return moveTail;
      if (Math.hypot(start.x - m.x, start.y - m.y) <= b.r * 0.75) return resizeMark;
    }
    const action = active && handleAction(active, source);
    const handle = action && active;
    const topFirst = [...marks].reverse();
    const original = handle ?? topFirst.find(m => {
      const b = badge(m, source);
      return near(b.x, b.y, b.r);
    }) ?? topFirst.find(m => m.kind === 'arrow'
      ? onShaft(m, badge(m, source), start, 7 * start.scale)
      : onBoxBorder(m, start, 5 * start.scale));
    const id = original?.id ?? nextId.current++;
    drag.current = { pointerId: e.pointerId, start, original, id, apply: action ?? moveMark };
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
      update(d.apply(d.original, dx, dy, source));
    } else {
      update(createMark(d.id, d.start, Math.hypot(dx, dy) >= 4 * end.scale ? end : null, source, tool));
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
    if (e.key.toLowerCase() === 't' && !e.altKey && !e.repeat) {
      setTool(tool === 'box' ? 'arrow' : 'box');
    } else if (e.key.toLowerCase() === 'n' && !e.altKey && !e.repeat) {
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
    const dialogKeys = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === 'Tab' && dialog.current) {
        const controls = dialog.current.querySelectorAll<HTMLElement>(
          'button:enabled, input:enabled, select:enabled, textarea:enabled, canvas[tabindex]');
        const first = controls[0];
        const last = controls[controls.length - 1];
        if (first && (!dialog.current.contains(document.activeElement) ||
            document.activeElement === (event.shiftKey ? first : last))) {
          event.preventDefault();
          (event.shiftKey ? last : first).focus();
        }
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        if (changed) onClose();
        else if (confirm) setConfirm(false);
        else close();
      }
    };
    window.addEventListener('keydown', dialogKeys, true);
    if (confirm || changed) return () => window.removeEventListener('keydown', dialogKeys, true);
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
      window.removeEventListener('keydown', dialogKeys, true);
      window.removeEventListener('keydown', keys, true);
      window.removeEventListener('paste', paste, true);
    };
  });

  const shell = {
    position: 'fixed' as const, ...area, zIndex: 1000, backgroundColor: t.bgMain,
    color: t.textPrimary, border: `1px solid ${t.border}`, fontSize: host.theme.fontSize,
  };
  if (changed) return (
    <div ref={dialog} role="alertdialog" aria-label="Session changed" style={shell}>
      <p>Active session changed. Reopen Annotate in the current session.</p>
      <button autoFocus onClick={onClose}>Close</button>
    </div>
  );
  if (confirm) return (
    <div ref={dialog} role="alertdialog" aria-label="Confirm close" style={{ ...shell, display:'grid', placeItems:'center' }}>
      <div>
        <strong>{sending ? 'Close while sending?' : 'Discard annotations?'}</strong>
        <p>{sending ? 'An already submitted message may still arrive.' : 'Your screenshot and comments will be lost.'}</p>
        <button autoFocus onClick={() => setConfirm(false)}>{sending ? 'Keep waiting' : 'Keep editing'}</button>
        <button style={{ color:t.red, marginLeft:20 }} onClick={onClose}>{sending ? 'Close anyway' : 'Discard'}</button>
      </div>
    </div>
  );

  const field = { backgroundColor: t.bgElevated, border: `1px solid ${t.border}`, color: t.textPrimary };
  function accept(files: FileList) {
    if (changed || sending || drag.current || !files.length) return;
    if (marks.length) {
      setError('Remove all marks before replacing the image.');
      return;
    }
    const file = Array.from(files).find(f => f.type.startsWith('image/')) ?? files[0];
    setFile({ file, name: file.name });
  }

  return (
    <div ref={dialog} role="dialog" aria-label="Annotate screenshot" className="annotateimg" style={shell}
        onDragOver={e => { e.preventDefault(); e.stopPropagation(); }}
        onDrop={e => { e.preventDefault(); e.stopPropagation(); accept(e.dataTransfer.files); }}>
        <style>{styles}</style>
        <header>
          <strong>Annotate screenshot</strong>
          <button type="button" onClick={close} style={field}>
            Close
          </button>
        </header>
        <div style={{
          display: 'grid', flex: 1, minHeight: 180, gap: 12,
          ...(area.width < 720 ? { gridTemplateRows: '1fr 1fr' } : { gridTemplateColumns: '1fr 21em' }),
        }}>
          <div className="stage" style={{ backgroundColor: t.bgChrome }}>
            <div>
            {file ? <span role="status">Loading screenshot…</span> : source ? (
              <canvas ref={preview} width={source.width} height={source.height} tabIndex={0}
                aria-label="Screenshot. T switches Box and Arrow. N adds a pin. Arrows move, Shift for one pixel, Alt to resize or move the tip. Enter edits, Delete removes."

                style={{ outlineColor: t.blue }}
                onPointerDown={begin} onPointerMove={track} onPointerUp={track}
                onLostPointerCapture={() => { drag.current = null; }} />
            ) : (
              <div>
                <strong>Paste a screenshot (Ctrl+V) or drop an image here</strong>
                <p style={{ color: t.textSecondary }}>Win+Shift+S to capture · 25 MB maximum</p>
                <input type="file" accept="image/*" aria-label="Choose screenshot"
                  onChange={e => { if (e.target.files) accept(e.target.files); e.target.value = ''; }} />
              </div>
            )}
            </div>
          </div>
          <fieldset disabled={sending}>
            <div role="group" aria-label="Drag tool">
              {(['box', 'arrow'] as const).map(choice => (
                <button key={choice} type="button" aria-pressed={tool === choice}

                  style={tool === choice ? { backgroundColor: t.blue, color: t.bgMain } : field}
                  onClick={() => { setTool(choice); preview.current?.focus({ preventScroll: true }); }}>
                  {choice === 'box' ? 'Box' : 'Arrow'}
                </button>
              ))}
            </div>
            <p style={{ color: t.textSecondary }}>
              Click for a pin. Drag to draw a box or point from label to tip. Drag a number, shaft or border to move.
              Pull the square to adjust the tail or box, the ring to adjust the tip.
            </p>
            {numberedMarks(marks).map(m => (
              <div key={m.id}>
                <div>
                  <button type="button" style={{ color: selected === m.id ? t.blue : t.textPrimary }}
                    onClick={() => { setSelected(m.id); preview.current?.focus({ preventScroll: true }); }}>
                    {m.number}. {m.kind === 'box' ? 'Box' : m.kind === 'arrow' ? 'Arrow' : 'Pin'} · {m.x}, {m.y}
                  </button>
                  <button type="button" aria-label={`Remove mark ${m.number}`} style={{ color: t.red }}
                    onClick={() => remove(m.id)}>Remove</button>
                </div>
                <textarea aria-label={`Comment for mark ${m.number}`} rows={2} placeholder="Comment"
                  style={field} value={m.comment}
                  ref={node => { if (node) comments.current.set(m.id, node); else comments.current.delete(m.id); }}
                  onFocus={() => setSelected(m.id)}
                  onChange={e => update({ ...m, comment: e.target.value })} />
              </div>
            ))}
            <label>Page URL (optional)
              <input type="url" style={field}
                value={page} onChange={e => setPage(e.target.value)} />
            </label>
            <label>Instruction
              <select aria-label="Instruction preset or skill" style={field} value={choice}
                onChange={e => {
                  const value = e.target.value;
                  setChoice(value);
                  if (presets.includes(value)) setInstruction(value);
                }}>
                <option value="">Custom instruction</option>
                <optgroup label="Presets">
                  {presets.map(p => <option key={p}>{p}</option>)}
                </optgroup>
                <optgroup label="Your skills">
                  {skills.map(s => <option key={s.id} value={'skill:' + s.slug}>{s.name} (/{s.slug})</option>)}
                </optgroup>
              </select>
            </label>
            <textarea aria-label="Instruction" rows={3} style={field}
              placeholder={skill ? 'Optional context for this skill' : 'Required without marks or a skill'}
              value={instruction} onChange={e => {
                setInstruction(e.target.value);
                if (!skill) setChoice('');
              }} />
            <label><input type="checkbox" checked={keep} onChange={e => {
              setKeep(e.target.checked);
              if (defaults.remember) host.storage.set('keep', e.target.checked);
            }}/> Keep open after sending</label>
          </fieldset>
        </div>
        {source && <p style={{ color: t.textSecondary }}>
          T switches tools · N adds a pin · Arrows move 10 px · Shift moves 1 px · Alt resizes or moves tip · Enter edits · Delete removes
        </p>}
        {agent?.provider === 'opencode' && <p style={{ color: t.yellow }}>OpenCode image support depends on the model.</p>}
        {(!allowed || error) && <p role="alert" style={{ color: t.red }}>
          {agent?.provider === 'ollama' ? 'Ollama cannot read screenshots.'
            : agent && blocked(agent) ? 'Agent is waiting for your answer.'
            : !agent ? 'Select a live agent.' : error}
        </p>}
        <footer>
          <label htmlFor="annotation-target">Target</label>
          <select id="annotation-target" style={field}
            disabled={sending} value={agent ? target : ''} onChange={e => setTarget(e.target.value)}>
            {!agent && <option disabled value="">Choose a live agent</option>}
            {live.map(a => <option key={a.herdrId} value={a.herdrId} disabled={!selectable(a)}>
              {a.name ? a.name + ' · ' : ''}{a.herdrId} ({a.provider})
              {blocked(a) ? ' · waiting for your answer' : a.status === 'busy' ? ' · busy' : ''}
            </option>)}
          </select>
          <button type="button" disabled={!ready} onClick={() => void send()}

            style={{ backgroundColor: t.blue, color: t.bgMain }}>
            {sending ? 'Sending…' : 'Send (Ctrl+Enter)'}
          </button>
        </footer>
      </div>

  );
}

const styles = `
.annotateimg,.annotateimg * {box-sizing:border-box}
.annotateimg {display:flex;flex-direction:column;overflow:auto;padding:16px;gap:12px;border-radius:16px;
  font-family:system-ui,sans-serif;line-height:1.45;box-shadow:0 16px 60px #0005}
.annotateimg :is(header,footer,fieldset div>div,[role=group]) {display:flex;align-items:center;gap:8px}
.annotateimg :is(header,fieldset div>div) {justify-content:space-between}
.annotateimg p {margin:0}
.annotateimg :is(button,input,select,textarea) {font:inherit;max-width:100%;border-radius:7px}
.annotateimg button {background:transparent;border:0;padding:6px 10px;cursor:pointer}
.annotateimg button:disabled {opacity:.5;cursor:default}
.annotateimg button:hover:enabled {filter:brightness(1.2)}
.annotateimg :is(select,textarea,input[type=url]) {padding:8px;width:100%;display:block;margin-top:4px}
.annotateimg footer select {min-width:0;flex:1;margin:0}
.annotateimg fieldset {min-width:0;min-height:0;overflow:auto;border:0;margin:0;padding:4px}
.annotateimg fieldset>* {display:block;margin-bottom:12px}
.annotateimg .stage {position:relative;min-width:0;min-height:0;border-radius:12px}
.annotateimg .stage>div {position:absolute;inset:8px;display:flex;overflow:auto;text-align:center}
.annotateimg .stage>div>* {margin:auto;max-width:100%;max-height:100%}
.annotateimg canvas {touch-action:none;cursor:crosshair;flex:none}
.annotateimg [role=alert] {overflow:auto;max-height:4em;overflow-wrap:anywhere}
`;
