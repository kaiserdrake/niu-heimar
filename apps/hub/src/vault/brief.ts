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
    'Frontmatter (YAML, first lines):',
    `id, title, aliases, is_proposal, domain: "${input.domain}", project_id: "${input.projectId}",`,
    `session_id: "${input.sessionId}", author: "<role>", status, version, tags, updated_at`,
    'Use a unique stable id, one-line title, aliases including the title, and a list of tags without spaces.',
    'Use flat properties. Omit unknown values. The path determines folder, archive and domain.',
    'On existing files edit only body, title, tags, aliases and custom properties. Preserve hub fields and comments.',
    'A new proposal has status "review". Only the user approves.',
    'When delegating, pass this block verbatim to the subagent.',
    VAULT_BRIEF_CLOSE,
  ].join('\n');
}
