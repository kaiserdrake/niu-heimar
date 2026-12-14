import { useEffect, useRef, useState } from 'react';
import { Code2, X } from 'lucide-react';
import type { ThemeTokens } from '../theme';

const SHOW_MS = 10_000;
const RESUME_MS = 4000;
const HOTKEY = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌥>' : 'Alt+>';

export interface AdeSuggestionPillProps {
  viewLabel: string;
  showMuteAction: boolean;
  onAccept: () => void;
  onDismiss: () => void;
  onExpire: () => void;
  onMute: () => void;
  t: ThemeTokens;
}

/** True while an on-screen keyboard covers a good part of the viewport. */
function keyboardOpen(): boolean {
  const vv = window.visualViewport;
  return !!vv && vv.height * vv.scale < window.innerHeight * 0.75;
}

/** Non-blocking "switch to ADE?" overlay. Mount with a new `key` per suggestion to restart its timer. */
export function AdeSuggestionPill({
  viewLabel,
  showMuteAction,
  onAccept,
  onDismiss,
  onExpire,
  onMute,
  t,
}: AdeSuggestionPillProps) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [hidden, setHidden] = useState(keyboardOpen);
  const pausedOnceRef = useRef(false);
  const onExpireRef = useRef(onExpire);
  onExpireRef.current = onExpire;
  const paused = hovered || focused;

  useEffect(() => {
    if (paused) {
      pausedOnceRef.current = true;
      return;
    }
    const id = window.setTimeout(() => onExpireRef.current(), pausedOnceRef.current ? RESUME_MS : SHOW_MS);
    return () => window.clearTimeout(id);
  }, [paused]);

  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const update = () => setHidden(keyboardOpen());
    vv.addEventListener('resize', update);
    return () => vv.removeEventListener('resize', update);
  }, []);

  if (hidden) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      aria-atomic="true"
      className="fixed inset-x-0 top-[75%] -translate-y-1/2 z-40 flex justify-center px-4 pointer-events-none"
    >
      <div
        data-ade-suggestion
        className="pointer-events-auto max-w-full flex flex-wrap items-center justify-center gap-2.5 pl-4 pr-2 py-2.5 rounded-xl shadow-xl backdrop-blur-sm font-mono text-[13px]"
        style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.yellow}`, color: t.textPrimary }}
        // Clicking the pill must not pull focus out of the terminal or editor.
        onMouseDown={(e) => e.preventDefault()}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        onFocus={() => setFocused(true)}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocused(false);
        }}
      >
        <Code2 className="w-4 h-4 shrink-0" style={{ color: t.yellow }} />
        <span className="min-w-0">
          Viewing {viewLabel}
          <span className="hidden md:inline"> · Switch to ADE?</span>
        </span>
        <button
          type="button"
          onClick={onAccept}
          aria-label={`Switch to ADE view (${HOTKEY})`}
          aria-keyshortcuts="Alt+>"
          className="shrink-0 h-8 px-3.5 rounded-full flex items-center gap-1.5 font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2"
          style={{ backgroundColor: t.yellow, color: t.bgChrome }}
        >
          <span className="md:hidden">Switch to ADE</span>
          <span className="hidden md:inline">ADE</span>
          <kbd className="hidden md:inline-flex text-[11px] opacity-80">{HOTKEY}</kbd>
        </button>
        {showMuteAction && (
          <button
            type="button"
            onClick={onMute}
            className="shrink-0 px-1 text-xs underline underline-offset-2 focus-visible:outline focus-visible:outline-2"
            style={{ color: t.textMuted }}
          >
            Don't ask
          </button>
        )}
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss ADE suggestion"
          className="shrink-0 w-8 h-8 rounded-full flex items-center justify-center niu-hover-surface focus-visible:outline focus-visible:outline-2"
          style={{ color: t.textMuted }}
        >
          <X className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
}
