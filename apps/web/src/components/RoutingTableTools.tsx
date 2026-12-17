import { useState } from 'react';
import { Copy, Download, Upload } from 'lucide-react';
import {
  applyImport,
  exportRoutingMarkdown,
  formatRouteTarget,
  parseRoutingMarkdown,
  type ImportCell,
  type ModelCatalog,
} from '../lib/routingTable';
import { copyToNewPreset, switchPreset } from '../lib/routingPresets';
import type { ThemeTokens } from '../theme';
import type { RoutingConfig } from '../types';
import { copyTextToClipboard } from '../lib/clipboard';
import { Modal } from './Modal';

export interface RoutingTableToolsProps {
  routing: RoutingConfig;
  catalog: ModelCatalog;
  onApply: (next: RoutingConfig) => void;
  t: ThemeTokens;
}

export function RoutingTableTools({ routing, catalog, onApply, t }: RoutingTableToolsProps) {
  const [dialog, setDialog] = useState<'export' | 'import' | null>(null);
  const [includeModels, setIncludeModels] = useState(true);
  const [copied, setCopied] = useState(false);
  const [input, setInput] = useState('');
  const [presetName, setPresetName] = useState('');
  /** Preset id to import into, `new`, or empty for the active preset / current routing. */
  const [targetId, setTargetId] = useState('');

  const exported = dialog === 'export' ? exportRoutingMarkdown(routing, catalog, includeModels) : '';
  const rows = dialog === 'import' ? parseRoutingMarkdown(input, routing, catalog) : [];
  const cells = rows.filter((r) => r.section).flatMap((r) => [r.primary, r.fallback]);
  const available = cells.filter((c) => c?.target && !c.problem).length;
  const disabled = cells.filter((c) => c?.target && c.problem).length;
  const skipped = cells.filter((c) => c?.problem && !c.target).length;
  const unknown = rows.filter((r) => !r.section).length;

  const taken = new Set((routing.presets ?? []).map((p) => p.name.toLowerCase()));
  if (!routing.presets?.length) taken.add('default');
  let suggested = 'Imported';
  for (let i = 2; taken.has(suggested.toLowerCase()); i++) suggested = `Imported ${i}`;
  const newName = presetName.trim() || suggested;
  const presets = routing.presets ?? [];
  const activeId = presets.find((p) => p.id === routing.activePresetId)?.id ?? '';
  const target = targetId || activeId;
  const targetName = presets.find((p) => p.id === target)?.name;

  const close = () => {
    setDialog(null);
    setCopied(false);
    setInput('');
    setPresetName('');
    setTargetId('');
  };
  const apply = () => {
    // Importing into another preset also switches to it, within the draft.
    const base =
      target === 'new'
        ? copyToNewPreset(routing, newName)
        : target && target !== activeId
          ? switchPreset(routing, target)
          : routing;
    onApply(applyImport(base, rows));
    close();
  };
  const download = () => {
    const url = URL.createObjectURL(new Blob([exported], { type: 'text/markdown' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'agent-routing.md';
    link.click();
    URL.revokeObjectURL(url);
  };

  const buttonClass =
    'px-2.5 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 niu-hover-surface disabled:opacity-45';
  const buttonStyle = { color: t.textSecondary, border: `1px solid ${t.border}` };
  const fieldStyle = { backgroundColor: t.bgMain, color: t.textPrimary, border: `1px solid ${t.border}` };

  const renderCell = (cell?: ImportCell) => {
    if (!cell) return <span style={{ color: t.textMuted }}>keep current</span>;
    return (
      <div style={{ color: cell.problem ? t.red : t.green }}>
        <div className="font-mono break-all">
          {cell.target ? formatRouteTarget(cell.target) : cell.text}
        </div>
        <div className="text-[10px]">{cell.problem ?? 'Available'}</div>
      </div>
    );
  };

  return (
    <div className="flex items-center gap-2">
      <button type="button" title="Export Markdown with real model IDs" onClick={() => setDialog('export')} className={buttonClass} style={buttonStyle}>
        <Download className="w-3.5 h-3.5" /> Export table
      </button>
      <button type="button" title="Import Markdown with real model IDs" onClick={() => setDialog('import')} className={buttonClass} style={buttonStyle}>
        <Upload className="w-3.5 h-3.5" /> Import table
      </button>

      {dialog && (
        <Modal onClose={close} ariaLabel={dialog === 'export' ? 'Export routing table' : 'Import routing table'}>
          <div
            className="w-full max-w-3xl max-h-[85vh] rounded-xl p-4 flex flex-col gap-3 shadow-2xl"
            style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}`, color: t.textPrimary }}
          >
            <h2 className="text-sm font-semibold">
              {dialog === 'export' ? 'Export routing table' : 'Import routing table'}
            </h2>

            {dialog === 'export' ? (
              <>
                <textarea
                  readOnly
                  aria-label="Routing table as Markdown"
                  value={exported}
                  className="w-full h-80 rounded-lg p-2.5 text-[11px] font-mono outline-none resize-none"
                  style={fieldStyle}
                />
                <label className="inline-flex items-center gap-1.5 text-xs" style={{ color: t.textSecondary }}>
                  <input
                    type="checkbox"
                    checked={includeModels}
                    onChange={(e) => {
                      setIncludeModels(e.target.checked);
                      setCopied(false);
                    }}
                  />
                  Include the list of enabled models
                </label>
                <div className="flex justify-end gap-2">
                  <button type="button" onClick={close} className={buttonClass} style={buttonStyle}>
                    Close
                  </button>
                  <button type="button" onClick={download} className={buttonClass} style={buttonStyle}>
                    <Download className="w-3.5 h-3.5" /> Download .md
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      copyTextToClipboard(exported);
                      setCopied(true);
                    }}
                    className={buttonClass}
                    style={buttonStyle}
                  >
                    <Copy className="w-3.5 h-3.5" /> {copied ? 'Copied' : 'Copy'}
                  </button>
                </div>
              </>
            ) : (
              <>
                <p className="text-xs" style={{ color: t.textSecondary }}>
                  Use real <code>provider/model</code> IDs or <code>provider/model@effort</code> for an explicit effort.
                </p>
                <p className="text-xs" style={{ color: t.textSecondary }}>
                  Apply updates the draft. Press <strong>Save Changes</strong> on the routing page to save the import.
                </p>
                <textarea
                  autoFocus
                  aria-label="Paste the filled Markdown table"
                  placeholder="Paste the filled Markdown table here"
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  className="w-full h-32 shrink-0 rounded-lg p-2.5 text-[11px] font-mono outline-none resize-none"
                  style={fieldStyle}
                />
                <input
                  type="file"
                  accept=".md,.markdown,.txt,text/markdown,text/plain"
                  aria-label="Load a Markdown file"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) void file.text().then(setInput);
                  }}
                  className="text-xs"
                  style={{ color: t.textSecondary }}
                />

                {input.trim() && rows.length === 0 && (
                  <div role="alert" className="text-xs" style={{ color: t.red }}>
                    No table with Key and Primary or Fallback columns found.
                  </div>
                )}

                {rows.length > 0 && (
                  <>
                    <div className="min-h-0 overflow-auto rounded-lg" style={{ border: `1px solid ${t.borderSubtle}` }}>
                      <table className="w-full text-left text-[11px]">
                        <thead style={{ color: t.textMuted }}>
                          <tr>
                            <th className="px-2.5 py-1.5">Key</th>
                            <th className="px-2.5 py-1.5">Primary</th>
                            <th className="px-2.5 py-1.5">Fallback</th>
                          </tr>
                        </thead>
                        <tbody>
                          {rows.map((row) => (
                            <tr key={row.key} style={{ borderTop: `1px solid ${t.borderSubtle}` }}>
                              <td className="px-2.5 py-1.5 font-mono" style={{ color: row.section ? t.cyan : t.red }}>
                                {row.key}
                                {!row.section && <div className="text-[10px]">Unknown key, ignored</div>}
                              </td>
                              <td className="px-2.5 py-1.5">{renderCell(row.primary)}</td>
                              <td className="px-2.5 py-1.5">{renderCell(row.fallback)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <div role="status" className="text-xs" style={{ color: disabled || skipped || unknown ? t.red : t.textSecondary }}>
                      {available} available
                      {disabled > 0 && ` · ${disabled} disabled (will be applied)`}
                      {skipped > 0 && ` · ${skipped} skipped (kept as is)`}
                      {unknown > 0 && ` · ${unknown} unknown key${unknown === 1 ? '' : 's'}`}
                    </div>
                  </>
                )}

                <div className="flex items-center justify-end gap-2 flex-wrap">
                  <button type="button" onClick={close} className={buttonClass} style={buttonStyle}>
                    Cancel
                  </button>
                  <label className="inline-flex items-center gap-1.5 text-xs" style={{ color: t.textSecondary }}>
                    Import into
                    <select
                      value={target}
                      onChange={(e) => setTargetId(e.target.value)}
                      className="px-2.5 py-1.5 rounded-lg text-xs outline-none max-w-[14rem]"
                      style={fieldStyle}
                    >
                      {!activeId && <option value="">Current routing</option>}
                      {presets.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                          {p.id === activeId ? ' (active)' : ''}
                        </option>
                      ))}
                      <option value="new">New preset…</option>
                    </select>
                  </label>
                  {target === 'new' && (
                    <input
                      aria-label="New preset name"
                      value={presetName}
                      onChange={(e) => setPresetName(e.target.value)}
                      placeholder={suggested}
                      maxLength={40}
                      className="w-36 px-2.5 py-1.5 rounded-lg text-xs outline-none"
                      style={fieldStyle}
                    />
                  )}
                  <button
                    type="button"
                    disabled={available + disabled === 0 || (target === 'new' && taken.has(newName.toLowerCase()))}
                    onClick={apply}
                    className={buttonClass}
                    style={{ color: t.blue, border: `1px solid ${t.blue}55` }}
                  >
                    {target && target !== 'new' && target !== activeId ? `Apply and switch to "${targetName}"` : 'Apply'}
                  </button>
                </div>
              </>
            )}
          </div>
        </Modal>
      )}
    </div>
  );
}
