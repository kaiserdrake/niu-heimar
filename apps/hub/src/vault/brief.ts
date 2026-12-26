import path from 'node:path';
import type { DomainName } from '../types.js';

export const VAULT_BRIEF_OPEN = '<niu-vault>';
export const VAULT_BRIEF_CLOSE = '</niu-vault>';

export function buildVaultBrief(input: {
  vaultDir: string;
  domain: DomainName;
  sessionId: string;
  projectId: string;
}): string {
  return [
    VAULT_BRIEF_OPEN,
    `Vault: ${path.join(input.vaultDir, input.domain)}/   (write notes ONLY here)`,
    'Proposals -> Proposals/<slug>.md ; other notes -> Notes/<slug>.md',
    'The hub files project proposals under Wiki/Projects/<project>/proposals/. Link to the proposal by note id. For a file-based revision, start with the current filed text, preserve its id and version, and write the revision to its original Proposals/<slug>.md path.',
    'Your other notes that name a project are filed under Wiki/Projects/<project>/notes/; still create them in Notes/. Link by note id. Edit a filed note where it now is; a full rewrite at its original Notes/<slug>.md path with the same id and version also updates it.',
    'Frontmatter (YAML, first lines):',
    `id, title, aliases, is_proposal, domain: "${input.domain}", project_id: "${input.projectId}",`,
    `session_id: "${input.sessionId}", author: "<role>", status, version, tags, updated_at`,
    'Use a unique stable id, one-line title, aliases including the title, and a list of tags without spaces.',
    'Use flat properties. Omit unknown values. The path determines folder, archive and domain.',
    'On existing files edit only body, title, tags, aliases and custom properties. Preserve hub fields and comments.',
    'A new proposal has status "review". Only the user approves.',
    'Add [[note-id|Title]] links to relevant notes and proposals in this domain.',
    `Read the project index under Wiki/Projects/<project>/index.md when it exists. Link to it by note id (wiki-${input.projectId}). The hub manages Wiki root pages and Wiki/Projects; only the notes/ folders there hold ordinary notes.`,
    'Wiki/<folder> user folders exist. File reference or learning notes there only when the user asks for that folder.',
    'When delegating, pass this block verbatim to the subagent.',
    VAULT_BRIEF_CLOSE,
  ].join('\n');
}
