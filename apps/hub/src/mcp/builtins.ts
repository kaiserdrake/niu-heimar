import fs from 'node:fs';
import path from 'node:path';
import type { DomainName, McpConnection } from '../types.js';

export type BuiltinId = 'herdr-core' | 'remote-ssh' | 'vault-mcp' | 'github' | 'gitlab-work';
type Context = { domain: DomainName; vaultUrl?: string };
type ResolvedServer = { transport: 'http'; url: string } | { transport: 'stdio'; command: string; args: string[] };

export interface BuiltinMcp {
  id: BuiltinId;
  kind: 'mcp' | 'tool';
  domains: DomainName[];
  description: string;
  resolve(ctx: Context): ResolvedServer | null;
  unavailableReason(): string | null;
}

function installed(binary: string) {
  return (process.env.PATH ?? '').split(path.delimiter).some(dir => {
    try {
      const file = path.join(dir, binary);
      fs.accessSync(file, fs.constants.X_OK);
      return fs.statSync(file).isFile();
    } catch { return false; }
  });
}

const all: DomainName[] = ['WORK', 'PERSONAL', 'EXTRAS'];
export const vaultBuiltin: BuiltinMcp = {
  id: 'vault-mcp', kind: 'mcp', domains: all, description: 'Session vault notes and proposals',
  resolve: ({ vaultUrl }) => vaultUrl ? { transport: 'http', url: vaultUrl } : null,
  unavailableReason: () => null,
};

export const builtins: BuiltinMcp[] = [
  vaultBuiltin,
  {
    id: 'herdr-core', kind: 'mcp', domains: all, description: 'Manage agents via hc',
    resolve: () => null, unavailableReason: () => 'hc mcp-bridge is not available',
  },
  {
    id: 'remote-ssh', kind: 'mcp', domains: all, description: 'Hub SSH proxy',
    resolve: () => installed('niu-ssh-mcp') ? { transport: 'stdio', command: 'niu-ssh-mcp', args: ['--control-master'] } : null,
    unavailableReason: () => installed('niu-ssh-mcp') ? null : 'niu-ssh-mcp is missing',
  },
  {
    id: 'github', kind: 'tool', domains: ['PERSONAL', 'EXTRAS'], description: 'GitHub via gh',
    resolve: () => null, unavailableReason: () => installed('gh') ? null : 'gh is missing',
  },
  {
    id: 'gitlab-work', kind: 'tool', domains: ['WORK'], description: 'Corporate GitLab via glab',
    resolve: () => null, unavailableReason: () => installed('glab') ? null : 'glab is missing',
  },
];

/** Skill files written before the rename still name the old vault server. */
export function canonicalMcpId(id: string) {
  return id === 'obsidian-vault-mcp' ? vaultBuiltin.id : id;
}

export function resolveMcpName(id: string, connections: McpConnection[] = []) {
  return builtins.find(b => b.id === canonicalMcpId(id)) ?? connections.find(c => c.id === id)
    ?? connections.find(c => c.name === id) ?? null;
}
