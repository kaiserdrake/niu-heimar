import { useState } from 'react';
import { X } from 'lucide-react';
import type { ThemeTokens } from '../../theme';
import type { DomainName } from '../../types';
import { RIGHT_SIDEBAR_WIDTH } from '../../lib/layout';
import { NotesTree, useNoteTree } from './NotesTree';

/** Right-hand Notes tree for pages that do not have the workspace side panel. */
export function NotesSidebar({
  domain,
  sessionId,
  onClose,
  onOpenNote,
  onInsertReference,
  notify,
  t,
}: {
  domain: DomainName;
  sessionId?: string;
  onClose: () => void;
  onOpenNote: (noteId: string) => void;
  onInsertReference: (text: string) => void;
  notify: (message: string) => void;
  t: ThemeTokens;
}) {
  const noteTree = useNoteTree(domain, sessionId, 'sidebar');
  const [selectedNoteId, setSelectedNoteId] = useState('');
  return (
    <aside className="shrink-0 overflow-hidden" style={{ width: RIGHT_SIDEBAR_WIDTH }}>
      <div
        className="h-full flex flex-col overflow-hidden"
        style={{ backgroundColor: t.bgChrome, borderLeft: `1px solid ${t.border}` }}
      >
        <div
          className="h-11 px-2.5 flex items-center justify-between gap-1.5 shrink-0"
          style={{ borderBottom: `1px solid ${t.border}` }}
        >
          <div
            className="flex items-center rounded-lg p-0.5 text-[10.5px] overflow-x-auto"
            style={{ backgroundColor: t.bgMain, border: `1px solid ${t.borderSubtle}` }}
          >
            <span
              className="px-2 py-0.5 rounded-md font-medium shrink-0 flex items-center gap-1"
              style={{ backgroundColor: t.bgElevated, color: t.textPrimary }}
            >
              Notes
              {noteTree.unseenIds.size > 0 && (
                <span
                  className="w-1.5 h-1.5 rounded-full"
                  style={{ backgroundColor: t.blue }}
                  aria-label="Unseen notes"
                />
              )}
            </span>
          </div>
          <button
            type="button"
            aria-label="Close Notes"
            onClick={onClose}
            className="p-1 rounded hover:opacity-80 shrink-0"
            style={{ color: t.textSecondary }}
            title="Hide panel"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
        <NotesTree
          data={noteTree}
          surface="sidebar"
          domain={domain}
          sessionId={sessionId}
          selectedId={selectedNoteId}
          onSelect={setSelectedNoteId}
          onRead={onOpenNote}
          onOpenInNotes={onOpenNote}
          onInsertReference={onInsertReference}
          notify={notify}
          t={t}
        />
      </div>
    </aside>
  );
}
