import { useImageActions } from '../plugins/PluginProvider';
import {
  FileText,
  X,
} from 'lucide-react';
import type { ThemeTokens } from '../theme';
import type { ChatAttachment } from '../types';
import { formatAttachmentSize } from '../lib/format';

export function AttachmentList({
  attachments,
  t,
  onRemove,
  imageTarget,
  imageFile,
  compact = false,
}: {
  attachments?: ChatAttachment[];
  t: ThemeTokens;
  imageTarget?: string;
  imageFile?: (id: string) => File | undefined;
  onRemove?: (id: string) => void;
  compact?: boolean;
}) {
  const actions = useImageActions();
  if (!attachments || attachments.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {attachments.map((att) => (
        <div
          key={att.id}
          className="group relative flex items-center gap-2 rounded-lg overflow-hidden"
          style={{
            backgroundColor: t.bgElevated,
            border: `1px solid ${t.border}`,
            padding: att.isImage ? '4px' : '5px 8px',
          }}
        >
          {att.isImage ? (
            <a
              href={att.url}
              target="_blank"
              rel="noreferrer"
              className="flex items-center gap-2 hover:opacity-90"
              title={`${att.name} (${formatAttachmentSize(att.size)})`}
            >
              <img
                src={att.url}
                alt={att.name}
                className={compact ? 'h-12 w-12 object-cover rounded' : 'max-h-36 max-w-56 object-contain rounded'}
                style={{ backgroundColor: t.bgMain }}
              />
              {compact && (
                <div className="pr-1 max-w-[140px]">
                  <div className="truncate text-[11px]" style={{ color: t.textPrimary }}>{att.name}</div>
                  <div className="text-[10px]" style={{ color: t.textMuted }}>{formatAttachmentSize(att.size)}</div>
                </div>
              )}
            </a>
          ) : (
            <a
              href={att.url}
              target="_blank"
              rel="noreferrer"
              className="flex items-center gap-1.5 hover:opacity-90"
              title={`${att.name} (${formatAttachmentSize(att.size)})`}
            >
              <FileText className="w-3.5 h-3.5 shrink-0" style={{ color: t.cyan }} />
              <span className="truncate max-w-[180px] text-[11px]" style={{ color: t.textPrimary }}>
                {att.name}
              </span>
              <span className="text-[10px] shrink-0" style={{ color: t.textMuted }}>
                {formatAttachmentSize(att.size)}
              </span>
            </a>
          )}
          {att.isImage && imageTarget && imageFile && actions.map(action => (
            <button type="button" className="text-[11px] hover:underline" style={{ color: t.cyan }}
              key={action.id} title={`${action.pluginName} plugin`} onClick={() => {
                const file = imageFile(att.id);
                if (file) action.run({ file, name: att.name, attachmentId: att.id }, imageTarget, onRemove, att);
              }}>
              {action.label}
            </button>
          ))}
          {onRemove && (
            <button
              type="button"
              onClick={() => onRemove(att.id)}
              className="p-0.5 rounded hover:opacity-80"
              style={{ color: t.textMuted }}
              title="Remove attachment"
            >
              <X className="w-3 h-3" />
            </button>
          )}
        </div>
      ))}
    </div>
  );
}
