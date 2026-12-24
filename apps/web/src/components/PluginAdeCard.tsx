import React, { Component, useContext, useState, type ReactNode } from 'react';
import type {
  AdeCardAccent,
  AdeCardAction,
  AdeCardIcon,
  AdeCardStatus,
} from '@9hub/plugin-sdk';
import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  ExternalLink,
  FileText,
  Image as ImageIcon,
  Layers,
  Pencil,
  Pin,
  PinOff,
  Puzzle,
  RefreshCw,
  Send,
  Sparkles,
  Terminal,
  X,
} from 'lucide-react';
import { MarkdownText } from './notes/Markdown';
import { SearchRevealContext } from '../lib/transcriptSearch';
import { traceImageUrl } from '../lib/traceImages';
import { PluginBoundary } from '../plugins/PluginBoundary';
import { PluginMarkdown } from '../plugins/frame/PluginMarkdown';
import { PluginSurface } from '../plugins/frame/PluginSurface';
import { validatePluginImageSrc, type PluginCardRecord } from '../plugins/pluginCards';
import type { ThemePalette } from '../theme';

export interface PluginAdeCardProps {
  record: PluginCardRecord;
  t: ThemePalette;
  /** Collapse by default when multiple cards share the sticky viewport tray. */
  forceCollapsedByDefault?: boolean;
  onPinChange?: (card: PluginCardRecord, placement: 'bottom' | 'sticky') => void;
  onDismiss?: (card: PluginCardRecord) => void;
  /** Invoked after user toggles collapse/expand so bottom-snapped cards can stay scrolled into view. */
  onToggleExpand?: (expanded: boolean) => void;
}

function resolveAccentHex(accent: AdeCardAccent | undefined, t: ThemePalette): string {
  switch (accent) {
    case 'blue':
      return t.blue;
    case 'green':
      return t.green;
    case 'yellow':
      return t.yellow;
    case 'red':
      return t.red;
    case 'purple':
      return t.purple;
    case 'cyan':
    default:
      return t.cyan;
  }
}

function renderCardIcon(icon: AdeCardIcon | undefined, color: string): ReactNode {
  const cls = 'w-3.5 h-3.5 shrink-0';
  const style = { color };
  switch (icon) {
    case 'sparkles':
      return <Sparkles className={cls} style={style} aria-hidden="true" />;
    case 'image':
      return <ImageIcon className={cls} style={style} aria-hidden="true" />;
    case 'pencil':
      return <Pencil className={cls} style={style} aria-hidden="true" />;
    case 'terminal':
      return <Terminal className={cls} style={style} aria-hidden="true" />;
    case 'file':
      return <FileText className={cls} style={style} aria-hidden="true" />;
    case 'check':
      return <CheckCircle2 className={cls} style={style} aria-hidden="true" />;
    case 'alert':
      return <AlertTriangle className={cls} style={style} aria-hidden="true" />;
    case 'layers':
      return <Layers className={cls} style={style} aria-hidden="true" />;
    case 'puzzle':
    default:
      return <Puzzle className={cls} style={style} aria-hidden="true" />;
  }
}

function renderActionIcon(icon: AdeCardAction['icon']): ReactNode {
  const cls = 'w-3 h-3 shrink-0';
  switch (icon) {
    case 'open':
      return <ExternalLink className={cls} aria-hidden="true" />;
    case 'focus':
      return <ArrowUpRight className={cls} aria-hidden="true" />;
    case 'send':
      return <Send className={cls} aria-hidden="true" />;
    case 'copy':
      return <Copy className={cls} aria-hidden="true" />;
    case 'download':
      return <Download className={cls} aria-hidden="true" />;
    case 'refresh':
      return <RefreshCw className={cls} aria-hidden="true" />;
    case 'close':
      return <X className={cls} aria-hidden="true" />;
    default:
      return null;
  }
}

function resolveStatusStyle(
  status: AdeCardStatus | undefined,
  t: ThemePalette,
): { bg: string; fg: string; label: string } {
  switch (status) {
    case 'working':
      return { bg: `${t.blue}22`, fg: t.blue, label: 'working' };
    case 'ready':
      return { bg: `${t.cyan}22`, fg: t.cyan, label: 'ready' };
    case 'done':
      return { bg: `${t.green}22`, fg: t.green, label: 'done' };
    case 'warning':
      return { bg: `${t.yellow}22`, fg: t.yellow, label: 'warning' };
    case 'error':
      return { bg: `${t.red}22`, fg: t.red, label: 'error' };
    case 'idle':
    default:
      return { bg: t.bgMain, fg: t.textSecondary, label: 'idle' };
  }
}

function resolveActionStyle(
  variant: AdeCardAction['variant'],
  t: ThemePalette,
): React.CSSProperties {
  switch (variant) {
    case 'primary':
      return {
        backgroundColor: `${t.blue}22`,
        color: t.blue,
        border: `1px solid ${t.blue}55`,
      };
    case 'danger':
      return {
        backgroundColor: `${t.red}1a`,
        color: t.red,
        border: `1px solid ${t.red}44`,
      };
    case 'default':
    default:
      return {
        backgroundColor: t.bgMain,
        color: t.cyan,
        border: `1px solid ${t.borderSubtle}`,
      };
  }
}

function resolveSafeImageUrl(src: string, sessionId: string): string | null {
  if (!validatePluginImageSrc(src, sessionId)) return null;
  const trimmed = src.trim();
  if (trimmed.startsWith('upload:')) {
    return traceImageUrl(sessionId, trimmed);
  }
  return trimmed;
}

function CardRingSpinner({ size = 10, color }: { size?: number; color: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      className="animate-spin shrink-0"
      aria-hidden="true"
    >
      <circle cx="8" cy="8" r="5.6" stroke={color} strokeOpacity="0.22" strokeWidth={2} />
      <path d="M13.6 8A5.6 5.6 0 1 1 8 2.4" stroke={color} strokeWidth={2} strokeLinecap="round" />
    </svg>
  );
}

class InlineCardBodyBoundary extends Component<
  { pluginName: string; t: ThemePalette; children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    if (this.state.failed) {
      const { t, pluginName } = this.props;
      return (
        <div
          role="alert"
          className="px-2.5 py-2 rounded-lg flex items-center justify-between gap-2 text-[length:calc(var(--niu-font-size)*0.9)]"
          style={{
            backgroundColor: `${t.red}14`,
            border: `1px solid ${t.red}44`,
            color: t.textPrimary,
          }}
        >
          <span className="truncate">
            <span className="font-semibold">{pluginName}</span> card body failed to render.
          </span>
          <button
            type="button"
            onClick={() => this.setState({ failed: false })}
            className="px-2 py-0.5 rounded font-mono shrink-0 hover:opacity-85"
            style={{
              backgroundColor: t.bgMain,
              color: t.red,
              border: `1px solid ${t.red}44`,
            }}
          >
            Retry
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

function CustomCardBody({ renderBody }: { renderBody: () => ReactNode }) {
  return <>{renderBody()}</>;
}

export function PluginAdeCard({
  record,
  t,
  forceCollapsedByDefault = false,
  onPinChange,
  onDismiss,
  onToggleExpand,
}: PluginAdeCardProps) {
  const { card, placement } = record;
  const [userExpanded, setUserExpanded] = useState<boolean>(
    () => (forceCollapsedByDefault ? false : Boolean(card.defaultExpanded)),
  );
  const [busyActionId, setBusyActionId] = useState<string | null>(null);
  const reveal = useContext(SearchRevealContext);

  const safeImages = (card.images ?? [])
    .map((img) => {
      const resolvedUrl = resolveSafeImageUrl(img.src, record.sessionId);
      return resolvedUrl ? { ...img, resolvedUrl } : null;
    })
    .filter((img): img is NonNullable<typeof img> => img !== null);

  const hasMarkdown = Boolean(card.bodyMarkdown && card.bodyMarkdown.trim().length > 0);
  const hasMeta = Boolean(card.meta && card.meta.length > 0);
  const hasCustomBody = typeof card.renderBody === 'function';
  const installed = record.installed;
  const surface = installed?.input.surface;
  const hasBody = safeImages.length > 0 || hasMarkdown || hasMeta || hasCustomBody || Boolean(surface);
  const collapsible = card.collapsible !== false;

  const searchRevealed = Boolean(
    hasBody &&
      reveal &&
      reveal(
        card.bodyMarkdown ?? '',
        ...(card.meta?.map((m) => `${m.label} ${m.value}`) ?? []),
        ...safeImages.map((img) => `${img.caption ?? ''} ${img.alt ?? ''}`),
      ),
  );
  const expanded = hasBody && (!collapsible || userExpanded || searchRevealed);

  const accentHex = resolveAccentHex(card.accent, t);
  const status = card.status;
  const statusInfo = status || card.statusLabel ? resolveStatusStyle(status, t) : null;
  const borderColor =
    status === 'working'
      ? `${accentHex}66`
      : status === 'error'
        ? `${t.red}66`
        : status === 'warning'
          ? `${t.yellow}55`
          : t.borderSubtle;

  const canPin = placement !== 'inline' && card.pinnable !== false && Boolean(onPinChange);
  const canDismiss = card.dismissible !== false && Boolean(onDismiss || card.onDismiss);

  const handleToggle = () => {
    if (!hasBody || !collapsible) return;
    const next = !userExpanded;
    setUserExpanded(next);
    onToggleExpand?.(next);
  };

  const handleHeaderClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!hasBody || !collapsible) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('button, a, input, textarea, select')) return;
    handleToggle();
  };

  const handleActionClick = async (action: AdeCardAction) => {
    if (action.disabled || busyActionId === action.id) return;
    try {
      const result = action.onClick();
      if (result && typeof (result as Promise<void>).then === 'function') {
        setBusyActionId(action.id);
        await result;
      }
    } catch {
      // Action errors are isolated so they never break the ADE stream.
    } finally {
      setBusyActionId((prev) => (prev === action.id ? null : prev));
    }
  };

  const handleDismiss = () => {
    installed?.onDismiss();
    if (onDismiss) {
      onDismiss(record);
    } else {
      card.onDismiss?.();
    }
  };

  return (
    <div
      data-plugin-card={record.key}
      data-plugin-id={record.pluginId}
      data-plugin-placement={placement}
      className="rounded-lg overflow-hidden transition-colors"
      style={{
        backgroundColor: t.bgChrome,
        border: `1px solid ${borderColor}`,
      }}
    >
      {/* Header matching HerdrChat subagent trace card */}
      <div
        onClick={handleHeaderClick}
        className={`px-3 md:px-3.5 py-2 flex max-md:flex-wrap items-center justify-between gap-2 text-[length:var(--niu-font-size)] ${hasBody && collapsible ? 'cursor-pointer select-none' : ''}`}
        style={{
          backgroundColor: t.bgElevated,
          borderBottom: expanded ? `1px solid ${t.borderSubtle}` : undefined,
        }}
      >
        {/* Left cluster: icon + plugin title + mono badge + subtitle */}
        <div className="flex items-center gap-2 min-w-0">
          {renderCardIcon(card.icon, accentHex)}
          {/* Drawn by 9hub, so that an installed plugin cannot pass for it. */}
          {installed && (
            <span
              className="text-[length:calc(var(--niu-font-size)*0.9)] font-mono px-1.5 rounded shrink-0"
              style={{ border: `1px solid ${t.borderSubtle}`, color: t.textMuted }}
              title="From an installed plugin"
            >
              {installed.pluginName}
            </span>
          )}
          <span className="font-semibold truncate" style={{ color: t.textPrimary }}>
            {card.title}
          </span>
          {card.badge && (
            <span
              className="text-[length:calc(var(--niu-font-size)*0.9)] font-mono px-1.5 py-0.5 rounded shrink-0"
              style={{
                backgroundColor: t.bgMain,
                color: card.accent ? accentHex : t.cyan,
              }}
            >
              {card.badge}
            </span>
          )}
          {card.subtitle && (
            <span
              className="text-[length:calc(var(--niu-font-size)*0.9)] font-mono truncate"
              style={{ color: t.textSecondary }}
              title={card.subtitle}
            >
              {card.subtitle}
            </span>
          )}
        </div>

        {/* Right cluster: status pill + actions + pin/unpin + collapse chevron + dismiss */}
        <div className="flex items-center gap-1.5 shrink-0">
          {statusInfo && (
            <span
              className="inline-flex items-center gap-1 text-[length:calc(var(--niu-font-size)*0.9)] font-mono px-1.5 py-0.5 rounded"
              style={{
                backgroundColor: statusInfo.bg,
                color: statusInfo.fg,
              }}
            >
              {status === 'working' && <CardRingSpinner size={10} color={t.blue} />}
              <span>{card.statusLabel || statusInfo.label}</span>
            </span>
          )}

          {card.actions?.map((action) => (
            <button
              key={action.id}
              type="button"
              disabled={action.disabled || busyActionId === action.id}
              onClick={() => void handleActionClick(action)}
              className="px-1.5 py-0.5 rounded font-mono text-[length:calc(var(--niu-font-size)*0.9)] inline-flex items-center gap-1 hover:opacity-85 disabled:opacity-40 transition-opacity"
              style={resolveActionStyle(action.variant, t)}
            >
              {renderActionIcon(action.icon)}
              <span>{action.label}</span>
            </button>
          ))}

          {canPin && onPinChange && (
            <button
              type="button"
              onClick={() => onPinChange(record, placement === 'sticky' ? 'bottom' : 'sticky')}
              className="p-1 rounded hover:opacity-85 transition-opacity"
              style={{ color: placement === 'sticky' ? accentHex : t.textMuted }}
              title={
                placement === 'sticky'
                  ? 'Unpin from viewport (snap to stream bottom)'
                  : 'Pin card to viewport bottom'
              }
              aria-label={placement === 'sticky' ? 'Unpin card' : 'Pin card'}
              aria-pressed={placement === 'sticky'}
            >
              {placement === 'sticky' ? (
                <PinOff className="w-3.5 h-3.5" />
              ) : (
                <Pin className="w-3.5 h-3.5" />
              )}
            </button>
          )}

          {hasBody && collapsible && (
            <button
              type="button"
              onClick={handleToggle}
              className="p-1 rounded hover:opacity-85 transition-opacity"
              style={{ color: t.textMuted }}
              title={expanded ? 'Collapse card' : 'Expand card'}
              aria-label={expanded ? 'Collapse card' : 'Expand card'}
              aria-expanded={expanded}
            >
              {expanded ? (
                <ChevronUp className="w-3.5 h-3.5" />
              ) : (
                <ChevronDown className="w-3.5 h-3.5" />
              )}
            </button>
          )}

          {canDismiss && (
            <button
              type="button"
              onClick={handleDismiss}
              className="p-1 rounded hover:opacity-85 transition-opacity"
              style={{ color: t.textMuted }}
              title="Dismiss card"
              aria-label="Dismiss card"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Collapsible body */}
      {expanded && (
        <div className="px-3.5 py-2.5 space-y-2 text-[length:var(--niu-font-size)]">
          {safeImages.length > 0 && (
            <div className="flex flex-wrap items-start gap-2.5">
              {safeImages.map((img, idx) => (
                <figure key={`${img.resolvedUrl}-${idx}`} className="space-y-1 max-w-56">
                  <a
                    href={img.resolvedUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="block rounded-lg overflow-hidden hover:opacity-90 transition-opacity"
                    style={{
                      border: `1px solid ${t.borderSubtle}`,
                      backgroundColor: t.bgMain,
                    }}
                    title={img.caption || img.alt || 'Open image'}
                  >
                    <img
                      src={img.resolvedUrl}
                      alt={img.alt || card.title}
                      width={img.width}
                      height={img.height}
                      className="max-h-36 max-w-56 object-contain block"
                    />
                  </a>
                  {img.caption && (
                    <figcaption
                      className="text-[11px] font-mono truncate"
                      style={{ color: t.textMuted }}
                      title={img.caption}
                    >
                      {img.caption}
                    </figcaption>
                  )}
                </figure>
              ))}
            </div>
          )}

          {hasMarkdown && card.bodyMarkdown && (
            <div className="min-w-0 leading-relaxed" style={{ color: t.textPrimary }}>
              {installed
                ? <PluginMarkdown text={card.bodyMarkdown} t={t} pluginName={installed.pluginName} pluginId={record.pluginId} />
                : <MarkdownText text={card.bodyMarkdown} t={t} />}
            </div>
          )}

          {hasMeta && card.meta && (
            <div className="flex flex-wrap items-center gap-1.5">
              {card.meta.map((item, idx) => (
                <span
                  key={`${item.label}-${idx}`}
                  className="inline-flex items-center gap-1 font-mono text-[11px] px-1.5 py-0.5 rounded"
                  style={{
                    backgroundColor: t.bgMain,
                    border: `1px solid ${t.borderSubtle}`,
                  }}
                >
                  <span style={{ color: t.textMuted }}>{item.label}:</span>
                  <span style={{ color: t.textSecondary }}>{item.value}</span>
                </span>
              ))}
            </div>
          )}

          {surface && (
            <PluginSurface
              key={surface.id}
              t={t}
              pluginId={record.pluginId}
              surfaceId={surface.id}
              type="card"
              instance={card.id}
              data={surface.data}
              height={surface.height}
            />
          )}

          {hasCustomBody && card.renderBody && (
            <PluginBoundary
              name={card.title || record.pluginId}
              disable={handleDismiss}
            >
              <InlineCardBodyBoundary pluginName={card.title || record.pluginId} t={t}>
                <CustomCardBody renderBody={card.renderBody} />
              </InlineCardBodyBoundary>
            </PluginBoundary>
          )}
        </div>
      )}
    </div>
  );
}
