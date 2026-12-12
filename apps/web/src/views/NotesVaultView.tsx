import { useState, useEffect, useMemo } from 'react';
import {
  BookOpen,
  Check,
  Link2,
  Search,
} from 'lucide-react';
import { hubFetch } from '../api';
import type { ThemeTokens } from '../theme';
import type { DomainName, ProposalStatus, VaultNoteRecord } from '../types';
import { extractWikilinks, parseJsonArray } from '../lib/format';

// ============================================================================
// Obsidian-Style Notes & Proposals Vault (Wired to /api/vault/notes)
// ============================================================================

export function NotesVaultView({
  notes,
  activeDomain,
  activeProjectId,
  onReloadNotes,
  onProposalAction,
  t,
}: {
  notes: VaultNoteRecord[];
  activeDomain: DomainName;
  activeProjectId?: string;
  onReloadNotes: () => Promise<void>;
  onProposalAction: (id: string, status: ProposalStatus) => Promise<void>;
  t: ThemeTokens;
}) {
  const [selectedId, setSelectedId] = useState<string>(notes[0]?.id || '');
  const [search, setSearch] = useState('');
  const [activeFolder, setActiveFolder] = useState('All');
  const [editorMode, setEditorMode] = useState<'preview' | 'edit'>('preview');
  const [draftMd, setDraftMd] = useState('');

  const folders = ['All', 'Proposals', 'Architecture', 'Learnings'];
  const filteredNotes = notes.filter((n) => {
    if (activeFolder !== 'All' && n.folder !== activeFolder) return false;
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return n.title.toLowerCase().includes(q) || n.markdown.toLowerCase().includes(q);
  });

  const activeNote = notes.find((n) => n.id === selectedId) || filteredNotes[0] || notes[0];

  useEffect(() => {
    if (activeNote) {
      setSelectedId(activeNote.id);
      setDraftMd(activeNote.markdown);
    }
  }, [activeNote?.id]);

  const outgoingLinks = useMemo(() => extractWikilinks(activeNote?.markdown || ''), [activeNote]);
  const backlinks = useMemo(
    () =>
      activeNote
        ? notes.filter((n) => n.id !== activeNote.id && extractWikilinks(n.markdown).includes(activeNote.id))
        : [],
    [notes, activeNote]
  );

  const [noteError, setNoteError] = useState<string | null>(null);

  const handleCreateNote = async (asProposal: boolean) => {
    setNoteError(null);
    const id = `${asProposal ? 'proposal' : 'note'}-${Date.now().toString().slice(-4)}`;
    try {
      await hubFetch('/api/vault/notes', {
        method: 'POST',
        body: JSON.stringify({
          id,
          folder: asProposal ? 'Proposals' : 'Learnings',
          title: asProposal ? 'New Design Proposal' : 'New Vault Note',
          isProposal: asProposal,
          domain: activeDomain,
          projectId: activeProjectId,
          tags: asProposal ? ['proposal', activeDomain.toLowerCase()] : ['note'],
          markdown: `# ${asProposal ? 'New Design Proposal' : 'New Vault Note'}\n\nWrite markdown and connect notes with [[wikilinks]].`,
        }),
      });
      await onReloadNotes();
      setSelectedId(id);
      setEditorMode('edit');
    } catch (err: unknown) {
      setNoteError(`Failed to create note: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleSaveEdit = async () => {
    if (!activeNote) return;
    setNoteError(null);
    try {
      await hubFetch('/api/vault/notes', {
        method: 'POST',
        body: JSON.stringify({
          id: activeNote.id,
          folder: activeNote.folder,
          title: activeNote.title,
          isProposal: Boolean(activeNote.is_proposal),
          domain: activeNote.domain,
          projectId: activeNote.project_id || undefined,
          status: activeNote.status,
          tags: parseJsonArray<string>(activeNote.tags_json),
          markdown: draftMd,
        }),
      });
      await onReloadNotes();
      setEditorMode('preview');
    } catch (err: unknown) {
      setNoteError(`Failed to save note: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const isWorkNote = activeNote?.domain === 'WORK';

  const renderLineWithWikilinks = (text: string) => {
    const parts = text.split(/(\[\[[^\]]+\]\])/g);
    return parts.map((part, idx) => {
      const m = /^\[\[([^\]]+)\]\]$/.exec(part);
      if (!m) return <span key={idx}>{part}</span>;
      const targetId = m[1].trim();
      const exists = notes.some((n) => n.id === targetId);
      return (
        <button
          key={idx}
          type="button"
          onClick={() => exists && setSelectedId(targetId)}
          className="px-1 rounded font-mono underline mx-0.5"
          style={{ backgroundColor: `${t.purple}20`, color: exists ? t.purple : t.textMuted }}
        >
          [[{targetId}]]
        </button>
      );
    });
  };

  return (
    <div className="flex-1 flex min-w-0 overflow-hidden" style={{ backgroundColor: t.bgMain }}>
      <aside
        className="w-64 shrink-0 flex flex-col overflow-hidden"
        style={{ backgroundColor: t.bgChrome, borderRight: `1px solid ${t.border}` }}
      >
        <div className="h-11 px-3 flex items-center justify-between shrink-0" style={{ borderBottom: `1px solid ${t.border}` }}>
          <div className="flex items-center gap-1.5">
            <BookOpen className="w-4 h-4" style={{ color: t.purple }} />
            <span className="text-xs font-semibold" style={{ color: t.textPrimary }}>Notes & Proposals</span>
          </div>
          <div className="flex gap-1">
            <button
              type="button"
              onClick={() => handleCreateNote(true)}
              className="px-1.5 py-0.5 rounded text-[10px] font-mono"
              style={{ backgroundColor: `${t.purple}24`, color: t.purple }}
              title="New Proposal"
            >
              +Prop
            </button>
            <button
              type="button"
              onClick={() => handleCreateNote(false)}
              className="px-1.5 py-0.5 rounded text-[10px] font-mono"
              style={{ backgroundColor: `${t.blue}24`, color: t.blue }}
              title="New Note"
            >
              +Note
            </button>
          </div>
        </div>

        <div className="p-2 space-y-2" style={{ borderBottom: `1px solid ${t.borderSubtle}` }}>
          <div
            className="flex items-center gap-1.5 px-2 py-1 rounded-lg text-xs"
            style={{ backgroundColor: t.bgMain, border: `1px solid ${t.border}` }}
          >
            <Search className="w-3.5 h-3.5" style={{ color: t.textMuted }} />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search notes..."
              className="flex-1 bg-transparent outline-none text-xs"
              style={{ color: t.textPrimary }}
            />
          </div>
          <div className="flex items-center gap-1 flex-wrap text-[10.5px] font-mono">
            {folders.map((f) => (
              <button
                key={f}
                type="button"
                onClick={() => setActiveFolder(f)}
                className="px-2 py-0.5 rounded"
                style={{
                  backgroundColor: activeFolder === f ? t.bgElevated : 'transparent',
                  color: activeFolder === f ? t.cyan : t.textSecondary,
                }}
              >
                {f}
              </button>
            ))}
          </div>
        </div>

        {noteError && (
          <div
            role="alert"
            className="mx-2 mt-2 rounded-lg px-2.5 py-1.5 font-mono text-[11px] flex items-center justify-between gap-2"
            style={{ backgroundColor: `${t.red}18`, border: `1px solid ${t.red}55`, color: t.red }}
          >
            <span className="break-words">{noteError}</span>
            <button type="button" onClick={() => setNoteError(null)} className="underline shrink-0">
              ×
            </button>
          </div>
        )}

        <div className="flex-1 overflow-y-auto p-2 space-y-1">
          {filteredNotes.length === 0 ? (
            <div className="p-3 text-xs font-mono text-center" style={{ color: t.textMuted }}>
              No notes yet. Click +Prop or +Note.
            </div>
          ) : (
            filteredNotes.map((n) => {
              const sel = n.id === activeNote?.id;
              const statusCol =
                n.status === 'approved' ? t.green : n.status === 'review' ? t.yellow : n.status === 'rejected' ? t.red : t.cyan;
              return (
                <button
                  key={n.id}
                  type="button"
                  onClick={() => {
                    setSelectedId(n.id);
                    setEditorMode('preview');
                  }}
                  className="w-full p-2 rounded-lg text-left space-y-1"
                  style={{
                    backgroundColor: sel ? t.bgElevated : 'transparent',
                    border: `1px solid ${sel ? t.border : 'transparent'}`,
                  }}
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="text-xs font-medium truncate" style={{ color: t.textPrimary }}>{n.title}</span>
                    {Boolean(n.is_proposal) && (
                      <span
                        className="text-[9px] font-mono uppercase px-1.5 rounded shrink-0"
                        style={{ backgroundColor: `${statusCol}24`, color: statusCol }}
                      >
                        {n.status}
                      </span>
                    )}
                  </div>
                  <div className="flex justify-between text-[10px] font-mono" style={{ color: t.textMuted }}>
                    <span>{n.folder} · {n.domain}</span>
                    <span>v{n.version}</span>
                  </div>
                </button>
              );
            })
          )}
        </div>
      </aside>

      {activeNote ? (
        <>
          <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
            <div
              className="px-4 py-2 flex items-center justify-between gap-2 flex-wrap shrink-0"
              style={{ backgroundColor: t.bgChrome, borderBottom: `1px solid ${t.border}` }}
            >
              <div className="flex items-center gap-2 font-mono text-xs">
                <span style={{ color: t.textMuted }}>Vault/{activeNote.folder}/</span>
                <span className="font-semibold" style={{ color: t.textPrimary }}>{activeNote.id}.md</span>
                <span
                  className="text-[10px] px-1.5 py-0.5 rounded"
                  style={{
                    backgroundColor: isWorkNote ? `${t.yellow}20` : `${t.cyan}20`,
                    color: isWorkNote ? t.yellow : t.cyan,
                  }}
                >
                  {activeNote.domain}
                </span>
              </div>

              <div className="flex items-center gap-2 flex-wrap">
                {editorMode === 'edit' ? (
                  <button
                    type="button"
                    onClick={handleSaveEdit}
                    className="px-2.5 py-1 rounded text-xs font-semibold"
                    style={{ backgroundColor: t.blue, color: '#fff' }}
                  >
                    Save Revision
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => setEditorMode('edit')}
                    className="px-2.5 py-1 rounded text-xs"
                    style={{ backgroundColor: t.bgElevated, color: t.textPrimary }}
                  >
                    Edit Markdown
                  </button>
                )}

                {Boolean(activeNote.is_proposal) && (
                  <>
                    <button
                      type="button"
                      disabled={activeNote.status === 'approved'}
                      onClick={() => onProposalAction(activeNote.id, 'approved')}
                      className="px-2.5 py-1 rounded text-xs font-semibold flex items-center gap-1 disabled:opacity-40"
                      style={{ backgroundColor: t.green, color: '#1e2227' }}
                    >
                      <Check className="w-3.5 h-3.5" /> Approve &amp; Send
                    </button>
                    <button
                      type="button"
                      disabled={activeNote.status === 'rejected'}
                      onClick={() => onProposalAction(activeNote.id, 'rejected')}
                      className="px-2 py-1 rounded text-xs disabled:opacity-40"
                      style={{ backgroundColor: `${t.red}20`, color: t.red }}
                    >
                      Reject
                    </button>
                  </>
                )}
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-5" style={{ backgroundColor: t.bgPty }}>
              {editorMode === 'edit' ? (
                <textarea
                  value={draftMd}
                  onChange={(e) => setDraftMd(e.target.value)}
                  className="w-full h-full min-h-[360px] bg-transparent outline-none font-mono text-xs leading-relaxed resize-none"
                  style={{ color: t.textPrimary }}
                />
              ) : (
                <div className="max-w-3xl space-y-2.5 text-sm leading-relaxed">
                  {activeNote.markdown.split('\n').map((line, i) => {
                    if (line.startsWith('# ')) {
                      return (
                        <h1 key={i} className="text-lg font-bold pb-1.5" style={{ color: t.textPrimary, borderBottom: `1px solid ${t.border}` }}>
                          {line.slice(2)}
                        </h1>
                      );
                    }
                    if (line.startsWith('## ')) {
                      return (
                        <h2 key={i} className="text-sm font-semibold pt-2" style={{ color: t.blue }}>
                          {line.slice(3)}
                        </h2>
                      );
                    }
                    if (!line.trim()) return <div key={i} className="h-1" />;
                    return (
                      <p key={i} className="text-xs" style={{ color: t.textSecondary }}>
                        {renderLineWithWikilinks(line)}
                      </p>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          <aside
            className="w-72 shrink-0 flex flex-col overflow-y-auto p-3.5 space-y-4 font-mono text-xs"
            style={{ backgroundColor: t.bgChrome, borderLeft: `1px solid ${t.border}` }}
          >
            <div className="space-y-2">
              <div className="flex items-center gap-1.5 uppercase text-[10px] font-semibold" style={{ color: t.textMuted }}>
                <Link2 className="w-3.5 h-3.5" /> Graph Links
              </div>
              <div className="p-2.5 rounded-lg space-y-1.5" style={{ backgroundColor: t.bgMain, border: `1px solid ${t.borderSubtle}` }}>
                <div className="text-[10px]" style={{ color: t.textMuted }}>Backlinks ({backlinks.length})</div>
                {backlinks.map((b) => (
                  <button
                    key={b.id}
                    type="button"
                    onClick={() => setSelectedId(b.id)}
                    className="block text-left text-[11px] hover:underline truncate w-full"
                    style={{ color: t.purple }}
                  >
                    ← [[{b.id}]]
                  </button>
                ))}
                <div className="text-[10px] pt-1" style={{ color: t.textMuted }}>Outgoing ({outgoingLinks.length})</div>
                {outgoingLinks.map((oid) => (
                  <button
                    key={oid}
                    type="button"
                    onClick={() => notes.some((n) => n.id === oid) && setSelectedId(oid)}
                    className="block text-left text-[11px] hover:underline truncate w-full"
                    style={{ color: t.cyan }}
                  >
                    → [[{oid}]]
                  </button>
                ))}
              </div>
            </div>
          </aside>
        </>
      ) : (
        <div className="flex-1 flex items-center justify-center font-mono text-xs" style={{ color: t.textMuted }}>
          Create your first proposal or note using +Prop / +Note.
        </div>
      )}
    </div>
  );
}
