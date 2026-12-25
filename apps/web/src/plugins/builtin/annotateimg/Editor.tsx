import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  PluginHost,
  PluginImage,
  PluginWindowControls,
} from '@9hub/plugin-sdk';
import {
  ClipboardCopy,
  Download,
  ImagePlus,
  Paperclip,
  Send,
} from 'lucide-react';
import {
  createMarkFromDrag,
  hitTest,
  moveMark,
  nextMarkId,
  removeMark,
  updateMarkComment,
  updateMarkStyle,
  type DrawTool,
  type Mark,
  type Point,
  type Size,
} from './shapes';
import {
  canRedo,
  canUndo,
  createHistory,
  pushHistory,
  redoHistory,
  undoHistory,
  type HistoryState,
} from './history';
import { paint } from './render';
import { decode, encode, encodeThumbnailBlob, inputBlob } from './image';
import {
  annotationMessage,
  deliver,
  marksSummaryMarkdown,
  selectable,
  type Owner,
} from './message';
import { preferences } from './presets';
import Toolbar from './Toolbar';
import Inspector from './Inspector';

export const DRAFT_CARD_ID = 'active-draft';

export interface EditorProps {
  host: PluginHost;
  owner: Owner;
  image?: PluginImage;
  controls: PluginWindowControls;
}

interface DragState {
  mode: 'create' | 'move';
  start: Point;
  current: Point;
  markId?: number;
  originMark?: Mark;
  freehandPoints?: Point[];
}

export default function Editor({ host, owner, image, controls }: EditorProps) {
  const prefs = useMemo(() => preferences(host), [host]);
  const t = host.theme.tokens;
  const borderSubtle = t.borderSubtle ?? t.border;

  const [source, setSource] = useState<HTMLCanvasElement | null>(null);
  const [imageName, setImageName] = useState(image?.name || 'screenshot.png');
  const [originalAttachmentId, setOriginalAttachmentId] = useState<string | undefined>(image?.attachmentId);
  const [history, setHistory] = useState<HistoryState<Mark[]>>(() => createHistory<Mark[]>([]));
  const marks = history.present;

  const [tool, setTool] = useState<DrawTool>('box');
  const [color, setColor] = useState(prefs.colour);
  const [strokeWidth, setStrokeWidth] = useState(prefs.strokeWidth);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [zoom, setZoom] = useState(1);

  const [instruction, setInstruction] = useState(prefs.preset);
  const [skillSlug, setSkillSlug] = useState('');
  const [keepOpen, setKeepOpen] = useState(prefs.keep);
  const [busy, setBusy] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [sentCount, setSentCount] = useState(0);

  const agents = host.agents().filter(selectable);
  const [targetId, setTargetId] = useState(() => agents[0]?.herdrId ?? '');
  const skills = host.skills();

  const containerRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const commentRefs = useRef<Map<number, HTMLTextAreaElement>>(new Map());
  const dragRef = useRef<DragState | null>(null);
  const [previewMark, setPreviewMark] = useState<Mark | null>(null);
  const mountedRef = useRef(true);
  const thumbUrlRef = useRef<string | null>(null);
  const thumbSeqRef = useRef(0);
  const cardPublishedRef = useRef(false);
  const cardDismissedRef = useRef(false);
  const sendRef = useRef<() => Promise<void>>(async () => {});

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (thumbUrlRef.current) {
        URL.revokeObjectURL(thumbUrlRef.current);
        thumbUrlRef.current = null;
      }
      try {
        host.removeCard(DRAFT_CARD_ID);
      } catch {
        // Ignore if session already closed
      }
    };
  }, [host]);

  // Keep targetId synced if agent list changes
  useEffect(() => {
    if (!targetId || !agents.some(a => a.herdrId === targetId)) {
      setTargetId(agents[0]?.herdrId ?? '');
    }
  }, [agents, targetId]);

  const computeFitZoom = useCallback((imgSize: Size) => {
    const stage = stageRef.current;
    if (!stage) return 1;
    const availW = Math.max(120, stage.clientWidth - 32);
    const availH = Math.max(120, stage.clientHeight - 32);
    const ratio = Math.min(availW / imgSize.width, availH / imgSize.height, 1);
    return Math.max(0.1, Math.min(4, Math.round(ratio * 100) / 100));
  }, []);

  const loadBlob = useCallback(async (blob: Blob, name: string, attachmentId?: string) => {
    try {
      const decoded = await decode(blob);
      if (!mountedRef.current) return;
      setSource(decoded);
      setImageName(name || 'screenshot.png');
      setOriginalAttachmentId(attachmentId);
      setHistory(createHistory([]));
      setSelectedId(null);
      setZoom(computeFitZoom({ width: decoded.width, height: decoded.height }));
    } catch (err) {
      host.notify(err instanceof Error ? err.message : 'Could not load image.', 'error');
    }
  }, [computeFitZoom, host]);

  // Load initial image if provided
  useEffect(() => {
    if (!image) return;
    let cancelled = false;
    inputBlob(image)
      .then(blob => {
        if (!cancelled) return loadBlob(blob, image.name, image.attachmentId);
      })
      .catch(err => {
        if (!cancelled) host.notify(err instanceof Error ? err.message : 'Could not load image.', 'error');
      });
    return () => { cancelled = true; };
  }, [image, loadBlob, host]);

  // Update floating window header badge/subtitle
  useEffect(() => {
    const badge = marks.length > 0 ? `${marks.length} mark${marks.length === 1 ? '' : 's'}` : undefined;
    const subtitle = source ? `${imageName} · ${source.width}×${source.height}` : undefined;
    controls.setHeader({
      title: 'AnnotateImg',
      icon: 'pencil',
      subtitle,
      badge,
      badgeTone: marks.length > 0 ? 'blue' : 'muted',
    });
  }, [controls, imageName, marks.length, source]);

  // Paint canvas whenever source, marks, previewMark, or selectedId changes
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !source) return;
    if (canvas.width !== source.width) canvas.width = source.width;
    if (canvas.height !== source.height) canvas.height = source.height;
    const activeMarks = previewMark
      ? [...marks.filter(m => m.id !== previewMark.id), previewMark]
      : marks;
    paint(canvas, source, activeMarks, selectedId);
  }, [source, marks, previewMark, selectedId]);

  const commitMarks = useCallback((next: Mark[]) => {
    setHistory(h => pushHistory(h, next));
  }, []);

  const reconcileSelection = useCallback((nextMarks: Mark[]) => {
    if (selectedId == null) return;
    const mark = nextMarks.find(m => m.id === selectedId);
    if (!mark) {
      setSelectedId(null);
    } else {
      setColor(mark.color);
      setStrokeWidth(mark.strokeWidth);
    }
  }, [selectedId]);

  const handleUndo = useCallback(() => {
    const next = undoHistory(history);
    if (next === history) return;
    setHistory(next);
    reconcileSelection(next.present);
  }, [history, reconcileSelection]);

  const handleRedo = useCallback(() => {
    const next = redoHistory(history);
    if (next === history) return;
    setHistory(next);
    reconcileSelection(next.present);
  }, [history, reconcileSelection]);

  const handleDeleteSelected = useCallback(() => {
    if (selectedId == null) return;
    commitMarks(removeMark(marks, selectedId));
    setSelectedId(null);
  }, [commitMarks, marks, selectedId]);

  const handleClearAll = useCallback(() => {
    if (marks.length === 0) return;
    commitMarks([]);
    setSelectedId(null);
  }, [commitMarks, marks.length]);

  const handleColorChange = useCallback((nextColor: string) => {
    setColor(nextColor);
    host.storage.set('colour', nextColor);
    if (selectedId != null) {
      commitMarks(updateMarkStyle(marks, selectedId, { color: nextColor }));
    }
  }, [commitMarks, host.storage, marks, selectedId]);

  const handleStrokeWidthChange = useCallback((nextWidth: number) => {
    setStrokeWidth(nextWidth);
    host.storage.set('strokeWidth', nextWidth);
    if (selectedId != null) {
      commitMarks(updateMarkStyle(marks, selectedId, { strokeWidth: nextWidth }));
    }
  }, [commitMarks, host.storage, marks, selectedId]);

  const handleSelectMark = useCallback((id: number) => {
    setSelectedId(id);
    const mark = marks.find(m => m.id === id);
    if (mark) {
      setColor(mark.color);
      setStrokeWidth(mark.strokeWidth);
    }
  }, [marks]);

  const handleDeleteMark = useCallback((id: number) => {
    commitMarks(removeMark(marks, id));
    if (selectedId === id) setSelectedId(null);
  }, [commitMarks, marks, selectedId]);

  const handleCommentChange = useCallback((id: number, comment: string) => {
    setHistory(h => pushHistory(h, updateMarkComment(h.present, id, comment)));
  }, []);

  const handleKeepOpenChange = useCallback((next: boolean) => {
    setKeepOpen(next);
    if (prefs.remember) host.storage.set('keep', next);
  }, [host.storage, prefs.remember]);

  // Export actions
  const handleCopyPng = useCallback(async () => {
    if (!source) return;
    try {
      const file = await encode(source, marks, { width: source.width, height: source.height }, { forcePng: true });
      if (navigator.clipboard && 'write' in navigator.clipboard && typeof ClipboardItem !== 'undefined') {
        await navigator.clipboard.write([new ClipboardItem({ [file.type]: file })]);
        host.notify('Annotated PNG copied to clipboard.', 'success');
      } else {
        host.notify('Clipboard image copy is not supported in this browser.', 'warning');
      }
    } catch (err) {
      host.notify(err instanceof Error ? err.message : 'Failed to copy PNG.', 'error');
    }
  }, [host, marks, source]);

  const handleDownloadPng = useCallback(async () => {
    if (!source) return;
    try {
      const file = await encode(source, marks, { width: source.width, height: source.height }, { forcePng: true });
      const ext = file.type === 'image/jpeg' ? '.jpg' : '.png';
      const url = URL.createObjectURL(file);
      const a = document.createElement('a');
      a.href = url;
      a.download = imageName.replace(/\.[^.]+$/, '') + `-annotated${ext}`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      host.notify(`Downloaded annotated ${ext === '.jpg' ? 'JPEG' : 'PNG'}.`, 'success');
    } catch (err) {
      host.notify(err instanceof Error ? err.message : 'Failed to download PNG.', 'error');
    }
  }, [host, imageName, marks, source]);

  const handleExportImageAndNotes = useCallback(async () => {
    if (!source) return;
    try {
      const file = await encode(source, marks, { width: source.width, height: source.height }, { forcePng: true });
      const url = URL.createObjectURL(file);
      const a = document.createElement('a');
      a.href = url;
      a.download = imageName.replace(/\.[^.]+$/, '') + '-annotated.png';
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      const notes = marks.length || instruction.trim()
        ? annotationMessage({ width: source.width, height: source.height }, marks, '', instruction, undefined)
        : 'No annotations or instructions.';
      try {
        if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable');
        await navigator.clipboard.writeText(notes);
        host.notify('Exported image file & copied notes to clipboard.', 'success');
      } catch {
        const textarea = document.createElement('textarea');
        textarea.value = notes;
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        textarea.select();
        const copied = document.execCommand('copy');
        textarea.remove();
        host.notify(copied ? 'Exported image file & copied notes to clipboard.' : 'Exported image file; clipboard copy failed.', copied ? 'success' : 'warning');
      }
    } catch (err) {
      host.notify(err instanceof Error ? err.message : 'Failed to export annotated image.', 'error');
    }
  }, [host, imageName, instruction, marks, source]);

  const handleAttachToPrompt = useCallback(async () => {
    if (!source || !host.attachToPrompt) return;
    setBusy(true);
    try {
      const file = await encode(source, marks, { width: source.width, height: source.height });
      const attachment = await host.uploadAttachment(file);
      let text: string | undefined;
      if (marks.length > 0 || instruction.trim() || skillSlug) {
        text = annotationMessage(
          { width: source.width, height: source.height },
          marks,
          '',
          instruction,
          skillSlug || undefined,
        );
      }
      host.attachToPrompt({
        text,
        attachments: [attachment],
        targetHerdrId: targetId || undefined,
        focusPrompt: true,
      });
      host.notify('Attached annotated screenshot to prompt.', 'success');
      controls.minimize();
    } catch (err) {
      host.notify(err instanceof Error ? err.message : 'Could not attach to prompt.', 'error');
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }, [controls, host, instruction, marks, skillSlug, source, targetId]);

  const handleSend = useCallback(async () => {
    if (!source || busy) return;
    const target = agents.find(a => a.herdrId === targetId) ?? agents[0];
    if (!target) {
      host.notify('No live agent available to receive this annotation.', 'warning');
      return;
    }
    setBusy(true);
    try {
      const message = annotationMessage(
        { width: source.width, height: source.height },
        marks,
        '',
        instruction,
        skillSlug || undefined,
      );
      const file = await encode(source, marks, { width: source.width, height: source.height });
      const { attachment } = await deliver(
        host,
        owner,
        target,
        file,
        message,
        skillSlug || undefined,
        originalAttachmentId,
        () => mountedRef.current,
      );

      // Publish inline 'done' history card in ADE
      const sentId = `sent-${Date.now()}`;
      host.publishCard({
        id: sentId,
        title: 'AnnotateImg',
        icon: 'pencil',
        accent: 'green',
        badge: `${marks.length} mark${marks.length === 1 ? '' : 's'}`,
        subtitle: `${imageName} · ${source.width}×${source.height}`,
        status: 'done',
        statusLabel: 'sent',
        placement: 'inline',
        pinnable: false,
        defaultExpanded: false,
        bodyMarkdown: marksSummaryMarkdown(marks, instruction),
        images: attachment.url ? [{ src: attachment.url, alt: imageName }] : undefined,
        targetHerdrId: target.herdrId,
        dismissOnReply: true,
      });

      setSentCount(c => c + 1);
      host.notify(`Sent annotation to ${target.name}.`, 'success');

      if (!keepOpen) {
        host.removeCard(DRAFT_CARD_ID);
        cardPublishedRef.current = false;
        controls.close();
      } else if (cardPublishedRef.current && !cardDismissedRef.current) {
        host.updateCard(DRAFT_CARD_ID, {
          status: 'ready',
          statusLabel: 'sent · open',
        });
      }
    } catch (err) {
      host.notify(err instanceof Error ? err.message : 'Failed to send annotation.', 'error');
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }, [
    agents,
    busy,
    controls,
    host,
    imageName,
    instruction,
    keepOpen,
    marks,
    originalAttachmentId,
    owner,
    skillSlug,
    source,
    targetId,
  ]);

  useEffect(() => {
    sendRef.current = handleSend;
  }, [handleSend]);

  // Publish & throttled-update live ADE 'bottom' status card
  useEffect(() => {
    if (cardDismissedRef.current) return;

    const canSend = Boolean(source && (marks.length > 0 || instruction.trim() || skillSlug) && agents.length > 0);
    const badge = marks.length > 0 ? `${marks.length} mark${marks.length === 1 ? '' : 's'}` : 'draft';
    const subtitle = source ? `${imageName} · ${source.width}×${source.height}` : 'No image loaded';
    const status = (!source ? 'idle' : sentCount > 0 ? 'ready' : 'working') as 'idle' | 'ready' | 'working';
    const statusLabel = !source ? 'waiting' : sentCount > 0 ? 'sent · open' : 'editing';

    const cardFields = {
      title: 'AnnotateImg',
      icon: 'pencil' as const,
      accent: 'blue' as const,
      badge,
      subtitle,
      status,
      statusLabel,
      bodyMarkdown: marksSummaryMarkdown(marks, instruction),
      images: thumbUrlRef.current ? [{ src: thumbUrlRef.current, alt: imageName }] : undefined,
      actions: [
        {
          id: 'focus',
          label: 'Focus',
          icon: 'focus' as const,
          variant: 'default' as const,
          onClick: () => {
            controls.restore();
            controls.focus();
          },
        },
        ...(canSend
          ? [{
              id: 'send',
              label: 'Send',
              icon: 'send' as const,
              variant: 'primary' as const,
              disabled: busy,
              onClick: () => sendRef.current(),
            }]
          : []),
      ],
    };

    try {
      if (!cardPublishedRef.current) {
        host.publishCard({
          id: DRAFT_CARD_ID,
          ...cardFields,
          placement: 'bottom',
          pinnable: true,
          collapsible: true,
          defaultExpanded: false,
          onDismiss: () => {
            cardDismissedRef.current = true;
            cardPublishedRef.current = false;
          },
        });
        cardPublishedRef.current = true;
      } else {
        host.updateCard(DRAFT_CARD_ID, cardFields);
      }
    } catch {
      // Ignore if host session is no longer active
    }

    if (!source) return;
    const seq = ++thumbSeqRef.current;
    const timer = window.setTimeout(() => {
      encodeThumbnailBlob(source, marks, 480)
        .then(blob => {
          if (!mountedRef.current || cardDismissedRef.current || seq !== thumbSeqRef.current) return;
          const nextUrl = URL.createObjectURL(blob);
          if (thumbUrlRef.current) URL.revokeObjectURL(thumbUrlRef.current);
          thumbUrlRef.current = nextUrl;
          if (cardPublishedRef.current) {
            try {
              host.updateCard(DRAFT_CARD_ID, {
                images: [{ src: nextUrl, alt: imageName }],
              });
            } catch {
              // Ignore if host session is no longer active
            }
          }
        })
        .catch(() => {
          // Ignore thumbnail errors
        });
    }, 500);

    return () => window.clearTimeout(timer);
  }, [agents.length, busy, controls, host, imageName, instruction, marks, sentCount, skillSlug, source]);

  // Paste image (Ctrl+V) & keyboard shortcuts
  useEffect(() => {
    const isEditorVisible = () => {
      const el = containerRef.current;
      return Boolean(el && el.offsetParent !== null);
    };

    const isFocusInsideEditor = (target: EventTarget | null) => {
      const el = containerRef.current;
      if (!el) return false;
      const active = document.activeElement;
      if (active && el.contains(active)) return true;
      if (target instanceof Node && el.contains(target)) return true;
      return false;
    };

    const isEditableTarget = (node: EventTarget | null) => {
      if (!(node instanceof HTMLElement)) return false;
      return (
        node.tagName === 'INPUT' ||
        node.tagName === 'TEXTAREA' ||
        node.tagName === 'SELECT' ||
        node.isContentEditable
      );
    };

    const onPaste = (e: ClipboardEvent) => {
      if (!isEditorVisible()) return;
      if (!isFocusInsideEditor(e.target)) {
        if (isEditableTarget(e.target) || isEditableTarget(document.activeElement)) return;
        const active = document.activeElement;
        if (active && active !== document.body && active !== document.documentElement) return;
      }
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const item of Array.from(items)) {
        if (item.type.startsWith('image/')) {
          const blob = item.getAsFile();
          if (blob) {
            e.preventDefault();
            void loadBlob(blob, blob.name || 'pasted-screenshot.png');
            return;
          }
        }
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (!isEditorVisible() || !isFocusInsideEditor(e.target)) return;
      const inInput = isEditableTarget(e.target);

      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        void sendRef.current();
        return;
      }
      if (inInput) return;

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        handleRedo();
        return;
      }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (selectedId != null) {
          e.preventDefault();
          handleDeleteSelected();
        }
        return;
      }
      if (e.key === 'Enter' && selectedId != null) {
        const el = commentRefs.current.get(selectedId);
        if (el) {
          e.preventDefault();
          setInspectorOpen(true);
          el.focus();
        }
        return;
      }
      if (!e.ctrlKey && !e.metaKey && !e.altKey) {
        const k = e.key.toLowerCase();
        if (k === 'v') setTool('select');
        else if (k === 'p') setTool('pin');
        else if (k === 'b') setTool('box');
        else if (k === 'a') setTool('arrow');
        else if (k === 'o') setTool('ellipse');
        else if (k === 'f') setTool('freehand');
      }
    };

    window.addEventListener('paste', onPaste);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('paste', onPaste);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [handleDeleteSelected, handleRedo, handleUndo, loadBlob, selectedId]);

  // Pointer coordinates in image space
  const pointerToImage = (e: React.PointerEvent<HTMLCanvasElement>): Point => {
    const canvas = canvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / Math.max(1, rect.width);
    const scaleY = canvas.height / Math.max(1, rect.height);
    return {
      x: (e.clientX - rect.left) * scaleX,
      y: (e.clientY - rect.top) * scaleY,
    };
  };

  const onCanvasPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!source || e.button !== 0) return;
    containerRef.current?.focus({ preventScroll: true });
    e.currentTarget.setPointerCapture(e.pointerId);
    const pt = pointerToImage(e);

    if (tool === 'select') {
      const hit = hitTest(marks, pt);
      if (hit) {
        handleSelectMark(hit.id);
        dragRef.current = {
          mode: 'move',
          start: pt,
          current: pt,
          markId: hit.id,
          originMark: hit,
        };
      } else {
        setSelectedId(null);
      }
      return;
    }

    if (tool === 'pin') {
      const id = nextMarkId(marks);
      const pin = createMarkFromDrag(id, 'pin', pt, pt, { width: source.width, height: source.height }, { color, strokeWidth });
      commitMarks([...marks, pin]);
      setSelectedId(id);
      return;
    }

    const id = nextMarkId(marks);
    dragRef.current = {
      mode: 'create',
      start: pt,
      current: pt,
      markId: id,
      freehandPoints: tool === 'freehand' ? [pt] : undefined,
    };
  };

  const onCanvasPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    if (!drag || !source) return;
    const pt = pointerToImage(e);
    drag.current = pt;
    const size = { width: source.width, height: source.height };

    if (drag.mode === 'move' && drag.originMark) {
      const moved = moveMark(drag.originMark, pt.x - drag.start.x, pt.y - drag.start.y, size);
      setPreviewMark(moved);
      return;
    }

    if (drag.mode === 'create' && tool !== 'select' && drag.markId != null) {
      if (tool === 'freehand') {
        drag.freehandPoints = [...(drag.freehandPoints ?? []), pt];
      }
      const next = createMarkFromDrag(
        drag.markId,
        tool,
        drag.start,
        pt,
        size,
        { color, strokeWidth },
        drag.freehandPoints,
      );
      setPreviewMark(next);
    }
  };

  const onCanvasPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    if (!drag || !source) return;
    dragRef.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    const pt = pointerToImage(e);
    const size = { width: source.width, height: source.height };

    if (drag.mode === 'move' && drag.originMark) {
      const dx = pt.x - drag.start.x;
      const dy = pt.y - drag.start.y;
      setPreviewMark(null);
      if (Math.hypot(dx, dy) >= 1) {
        const moved = moveMark(drag.originMark, dx, dy, size);
        commitMarks(marks.map(m => (m.id === moved.id ? moved : m)));
      }
      return;
    }

    if (drag.mode === 'create' && tool !== 'select' && drag.markId != null) {
      setPreviewMark(null);
      const created = createMarkFromDrag(
        drag.markId,
        tool,
        drag.start,
        pt,
        size,
        { color, strokeWidth },
        drag.freehandPoints,
      );
      commitMarks([...marks, created]);
      setSelectedId(created.id);
    }
  };

  const handleFilePick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) void loadBlob(file, file.name);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    const file = e.dataTransfer.files?.[0];
    if (file && file.type.startsWith('image/')) {
      void loadBlob(file, file.name);
    }
  };

  const canSend = Boolean(source && (marks.length > 0 || instruction.trim() || skillSlug) && agents.length > 0 && !busy);

  const footerBtnStyle = (variant: 'default' | 'primary' = 'default', disabled = false): React.CSSProperties => ({
    display: 'inline-flex',
    alignItems: 'center',
    gap: 5,
    padding: '4px 10px',
    borderRadius: 6,
    fontSize: 12,
    fontWeight: variant === 'primary' ? 600 : 500,
    backgroundColor: variant === 'primary' ? t.blue : t.bgMain,
    color: variant === 'primary' ? '#ffffff' : t.textPrimary,
    border: `1px solid ${variant === 'primary' ? t.blue : borderSubtle}`,
    opacity: disabled ? 0.45 : 1,
    cursor: disabled ? 'not-allowed' : 'pointer',
  });

  const renderFooterIconBtn = (
    label: string,
    icon: React.ReactNode,
    onClick: () => void,
    disabled: boolean,
  ) => (
    <span className="relative inline-flex group">
      <button
        type="button"
        disabled={disabled}
        onClick={onClick}
        aria-label={label}
        className="w-7 h-7 rounded-md inline-flex items-center justify-center transition-colors niu-hover-surface disabled:opacity-40 disabled:cursor-not-allowed"
        style={{
          backgroundColor: t.bgMain,
          color: t.textSecondary,
          border: `1px solid ${borderSubtle}`,
        }}
      >
        {icon}
      </button>
      <span
        role="tooltip"
        className="pointer-events-none opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity duration-100 absolute bottom-full right-0 mb-1.5 px-2 py-1 rounded-md text-[11px] font-medium whitespace-nowrap shadow-lg z-50"
        style={{
          backgroundColor: t.bgElevated,
          color: t.textPrimary,
          border: `1px solid ${t.border}`,
        }}
      >
        {label}
      </span>
    </span>
  );

  return (
    <div
      ref={containerRef}
      tabIndex={-1}
      className="flex flex-col h-full w-full overflow-hidden outline-none"
      style={{
        backgroundColor: t.bgChrome,
        color: t.textPrimary,
        fontFamily: host.theme.fontFamily,
      }}
      onDragOver={e => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={handleDrop}
    >
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={handleFilePick}
      />

      <Toolbar
        tokens={t}
        tool={tool}
        onToolChange={setTool}
        color={color}
        onColorChange={handleColorChange}
        strokeWidth={strokeWidth}
        onStrokeWidthChange={handleStrokeWidthChange}
        canUndo={canUndo(history)}
        canRedo={canRedo(history)}
        onUndo={handleUndo}
        onRedo={handleRedo}
        hasSelection={selectedId != null}
        onDeleteSelected={handleDeleteSelected}
        hasMarks={marks.length > 0}
        onClearAll={handleClearAll}
        onReplaceImage={() => fileInputRef.current?.click()}
        hasImage={Boolean(source)}
        zoom={zoom}
        onZoomIn={() => setZoom(z => Math.min(4, Math.round((z + 0.25) * 100) / 100))}
        onZoomOut={() => setZoom(z => Math.max(0.1, Math.round((z - 0.25) * 100) / 100))}
        onZoomFit={() => source && setZoom(computeFitZoom({ width: source.width, height: source.height }))}
        inspectorOpen={inspectorOpen}
        onToggleInspector={() => setInspectorOpen(o => !o)}
      />

      {/* Main body: Canvas stage + collapsible Inspector */}
      <div className="flex flex-1 min-h-0 overflow-hidden">
        <div
          ref={stageRef}
          className="flex-1 min-w-0 min-h-0 overflow-auto flex items-center justify-center p-4 relative"
          style={{
            backgroundColor: t.bgPty ?? t.bgMain,
            outline: dragOver ? `2px dashed ${t.blue}` : undefined,
            outlineOffset: -6,
          }}
        >
          {source ? (
            <canvas
              ref={canvasRef}
              onPointerDown={onCanvasPointerDown}
              onPointerMove={onCanvasPointerMove}
              onPointerUp={onCanvasPointerUp}
              onDoubleClick={() => {
                if (selectedId != null) {
                  setInspectorOpen(true);
                  commentRefs.current.get(selectedId)?.focus();
                }
              }}
              style={{
                width: Math.round(source.width * zoom),
                height: Math.round(source.height * zoom),
                cursor: tool === 'select' ? 'default' : 'crosshair',
                boxShadow: '0 8px 30px rgba(0, 0, 0, 0.35)',
                borderRadius: 4,
                touchAction: 'none',
                display: 'block',
              }}
            />
          ) : (
            <div
              className="flex flex-col items-center justify-center gap-3 p-8 rounded-xl text-center max-w-sm"
              style={{
                backgroundColor: t.bgChrome,
                border: `1px dashed ${t.border}`,
              }}
            >
              <ImagePlus size={32} style={{ color: t.blue }} />
              <div className="text-sm font-semibold">Paste, drop, or open a screenshot</div>
              <div className="text-xs" style={{ color: t.textSecondary }}>
                Press <kbd className="font-mono px-1 py-0.5 rounded" style={{ backgroundColor: t.bgMain }}>Ctrl+V</kbd> to paste from clipboard, drag an image here, or browse files.
              </div>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                style={footerBtnStyle('primary')}
              >
                <ImagePlus size={14} />
                Choose image
              </button>
            </div>
          )}
        </div>

        {inspectorOpen && (
          <Inspector
            tokens={t}
            marks={marks}
            selectedId={selectedId}
            onSelectMark={handleSelectMark}
            onDeleteMark={handleDeleteMark}
            onChangeComment={handleCommentChange}
            commentRefs={commentRefs}
            instruction={instruction}
            onInstructionChange={setInstruction}
            skills={skills}
            skillSlug={skillSlug}
            onSkillSlugChange={setSkillSlug}
          />
        )}
      </div>

      {/* Footer export bar */}
      <div
        className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 shrink-0"
        style={{
          backgroundColor: t.bgChrome,
          borderTop: `1px solid ${borderSubtle}`,
        }}
      >
        <div className="flex items-center gap-2 min-w-0">
          <label className="text-xs shrink-0" style={{ color: t.textSecondary }}>
            Target:
          </label>
          <select
            value={targetId}
            onChange={e => setTargetId(e.target.value)}
            className="rounded-md px-2 py-1 text-xs font-mono"
            style={{
              backgroundColor: t.bgMain,
              color: t.textPrimary,
              border: `1px solid ${borderSubtle}`,
              maxWidth: 200,
            }}
          >
            {agents.length === 0 ? (
              <option value="">No live agents</option>
            ) : (
              agents.map(a => (
                <option key={a.herdrId} value={a.herdrId}>
                  {a.name} · {a.provider}
                </option>
              ))
            )}
          </select>

          <label className="flex items-center gap-1.5 text-xs cursor-pointer select-none ml-1">
            <input
              type="checkbox"
              checked={keepOpen}
              onChange={e => handleKeepOpenChange(e.target.checked)}
            />
            <span style={{ color: t.textSecondary }}>Keep open</span>
          </label>
        </div>

        <div className="flex items-center gap-1.5">
          {renderFooterIconBtn(
            'Copy annotated PNG to clipboard',
            <ClipboardCopy size={14} />,
            () => void handleCopyPng(),
            !source || busy,
          )}
          {renderFooterIconBtn(
            'Export image file & copy notes to clipboard',
            <Download size={14} />,
            () => void handleExportImageAndNotes(),
            !source || busy,
          )}
          {host.attachToPrompt && renderFooterIconBtn(
            'Attach to ADE prompt bar',
            <Paperclip size={14} />,
            () => void handleAttachToPrompt(),
            !source || busy,
          )}
          <button
            type="button"
            disabled={!canSend}
            onClick={() => void handleSend()}
            title="Send to agent (Ctrl+Enter)"
            style={footerBtnStyle('primary', !canSend)}
          >
            <Send size={13} />
            {busy ? 'Sending…' : 'Send'}
          </button>
        </div>
      </div>
    </div>
  );
}
