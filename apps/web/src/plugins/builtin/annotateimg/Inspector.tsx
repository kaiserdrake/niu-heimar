import React from 'react';
import type { SkillRecord, ThemeTokens } from '@9hub/plugin-sdk';
import { X } from 'lucide-react';
import { markKindLabel, numberedMarks, type Mark } from './shapes';
import { presets } from './presets';

export interface InspectorProps {
  tokens: ThemeTokens;
  marks: readonly Mark[];
  selectedId: number | null;
  onSelectMark(id: number): void;
  onDeleteMark(id: number): void;
  onChangeComment(id: number, comment: string): void;
  commentRefs: React.MutableRefObject<Map<number, HTMLTextAreaElement>>;
  instruction: string;
  onInstructionChange(value: string): void;
  skills: readonly SkillRecord[];
  skillSlug: string;
  onSkillSlugChange(slug: string): void;
}

export default function Inspector({
  tokens: t,
  marks,
  selectedId,
  onSelectMark,
  onDeleteMark,
  onChangeComment,
  commentRefs,
  instruction,
  onInstructionChange,
  skills,
  skillSlug,
  onSkillSlugChange,
}: InspectorProps) {
  const borderSubtle = t.borderSubtle ?? t.border;
  const numbered = numberedMarks(marks);

  const inputStyle: React.CSSProperties = {
    width: '100%',
    backgroundColor: t.bgMain,
    color: t.textPrimary,
    border: `1px solid ${borderSubtle}`,
    borderRadius: 6,
    padding: '5px 8px',
    fontSize: 12,
    outline: 'none',
  };

  return (
    <aside
      className="flex flex-col shrink-0 overflow-hidden"
      style={{
        width: 264,
        backgroundColor: t.bgChrome,
        borderLeft: `1px solid ${borderSubtle}`,
        color: t.textPrimary,
      }}
    >
      {/* Marks list */}
      <div
        className="px-3 py-2 flex items-center justify-between shrink-0"
        style={{ borderBottom: `1px solid ${borderSubtle}` }}
      >
        <span className="text-xs font-semibold">
          Annotations ({marks.length})
        </span>
        <span className="text-[11px] font-mono" style={{ color: t.textMuted }}>
          Enter to edit
        </span>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto p-2.5 space-y-2">
        {numbered.length === 0 ? (
          <div
            className="text-xs rounded-lg p-3 text-center"
            style={{
              backgroundColor: t.bgMain,
              color: t.textMuted,
              border: `1px dashed ${borderSubtle}`,
            }}
          >
            Click or drag on the canvas to place numbered marks.
          </div>
        ) : (
          numbered.map(m => {
            const selected = m.id === selectedId;
            return (
              <div
                key={m.id}
                onClick={() => onSelectMark(m.id)}
                className="rounded-lg p-2 space-y-1.5 transition-colors"
                style={{
                  backgroundColor: selected ? t.bgElevated : t.bgMain,
                  border: `1px solid ${selected ? t.blue : borderSubtle}`,
                  cursor: 'pointer',
                }}
              >
                <div className="flex items-center justify-between gap-1.5">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span
                      style={{
                        width: 10,
                        height: 10,
                        borderRadius: '9999px',
                        backgroundColor: m.color,
                        border: `1px solid ${t.border}`,
                        flexShrink: 0,
                      }}
                    />
                    <span className="text-xs font-mono font-semibold truncate">
                      #{m.number} {markKindLabel(m.kind)}
                    </span>
                    <span className="text-[10px] font-mono" style={{ color: t.textMuted }}>
                      {m.strokeWidth}px
                    </span>
                  </div>
                  <button
                    type="button"
                    title={`Delete mark #${m.number}`}
                    aria-label={`Delete mark #${m.number}`}
                    onClick={e => {
                      e.stopPropagation();
                      onDeleteMark(m.id);
                    }}
                    style={{
                      background: 'transparent',
                      border: 'none',
                      color: t.textMuted,
                      cursor: 'pointer',
                      padding: 2,
                      display: 'inline-flex',
                    }}
                  >
                    <X size={13} />
                  </button>
                </div>
                <textarea
                  ref={el => {
                    if (el) commentRefs.current.set(m.id, el);
                    else commentRefs.current.delete(m.id);
                  }}
                  rows={2}
                  value={m.comment}
                  placeholder={`Note for #${m.number}…`}
                  onFocus={() => onSelectMark(m.id)}
                  onChange={e => onChangeComment(m.id, e.target.value)}
                  style={{
                    ...inputStyle,
                    resize: 'vertical',
                    fontSize: 11.5,
                    backgroundColor: t.bgChrome,
                  }}
                />
              </div>
            );
          })
        )}
      </div>

      {/* Prompt metadata */}
      <div
        className="p-2.5 space-y-2 shrink-0"
        style={{
          borderTop: `1px solid ${borderSubtle}`,
          backgroundColor: t.bgElevated,
        }}
      >
        <div>
          <label className="block text-[11px] mb-1" style={{ color: t.textSecondary }}>
            Instructions / Notes
          </label>
          <textarea
            rows={3}
            value={instruction}
            onChange={e => onInstructionChange(e.target.value)}
            placeholder="General instructions or additional context…"
            style={{ ...inputStyle, resize: 'vertical' }}
          />
        </div>

        <div className="flex gap-1.5">
          <div className="flex-1 min-w-0">
            <label className="block text-[11px] mb-1" style={{ color: t.textSecondary }}>
              Preset
            </label>
            <select
              value={presets.includes(instruction) ? instruction : ''}
              onChange={e => {
                if (e.target.value) onInstructionChange(e.target.value);
              }}
              style={inputStyle}
            >
              <option value="">Custom…</option>
              {presets.map(p => (
                <option key={p} value={p}>{p}</option>
              ))}
            </select>
          </div>
          {skills.length > 0 && (
            <div className="flex-1 min-w-0">
              <label className="block text-[11px] mb-1" style={{ color: t.textSecondary }}>
                Skill
              </label>
              <select
                value={skillSlug}
                onChange={e => onSkillSlugChange(e.target.value)}
                style={inputStyle}
              >
                <option value="">None</option>
                {skills.map(s => (
                  <option key={s.slug} value={s.slug}>{s.name}</option>
                ))}
              </select>
            </div>
          )}
        </div>

      </div>
    </aside>
  );
}
