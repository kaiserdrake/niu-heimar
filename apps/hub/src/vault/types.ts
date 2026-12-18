import type { DomainName } from '../types.js';

export type RevisionSource = 'autosave' | 'disk' | 'ui' | 'couch' | 'migration' | 'status' | 'automation';

export interface AutomationNoteInput {
  domain: DomainName;
  targetMode: 'by_slug' | 'by_id';
  noteId?: string;
  folder?: string;
  slug?: string;
  title?: string;
  writeMode: 'create_only' | 'upsert' | 'append' | 'replace_section';
  sectionHeading?: string;
  body: string;
  tags?: string[];
  isProposal?: boolean;
  projectId?: string;
}
