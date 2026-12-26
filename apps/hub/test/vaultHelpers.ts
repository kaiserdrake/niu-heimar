import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { HubDatabase } from '../src/db.js';
import { VaultService, type SessionInfo, type VaultEvent, type VaultServiceOptions, type WikiProject } from '../src/vault/service.js';

export const SESSIONS: Record<string, SessionInfo> = {
  s1: { id: 's1', domain: 'PERSONAL', projectId: 'p1' },
  s2: { id: 's2', domain: 'PERSONAL', projectId: 'p2' },
  w1: { id: 'w1', domain: 'WORK', projectId: 'pw' },
};

export const PROJECTS: Record<string, WikiProject> = {
  p1: { id: 'p1', domain: 'PERSONAL', name: 'Project One', machineId: 'midgard' },
  p2: { id: 'p2', domain: 'PERSONAL', name: 'Project Two', machineId: 'midgard' },
  pw: { id: 'pw', domain: 'WORK', name: 'Work Project', machineId: 'midgard' },
};

/** A throwaway vault + state dir. Nothing here touches the real ones. */
export function setup(options: {
  files?: Record<string, string>; init?: boolean; settleMs?: number; quietMs?: number; realTime?: boolean;
  project?: VaultServiceOptions['project'];
} = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'niu-vault-'));
  const vaultDir = path.join(tmp, 'vault');
  const stateDir = path.join(tmp, 'state');
  process.env.NIU_VAULT_DIR = vaultDir;
  process.env.NIU_STATE_DIR = stateDir;
  fs.mkdirSync(vaultDir, { recursive: true });
  const clock = { now: Date.parse('2026-12-14T00:00:00Z') };
  const events: VaultEvent[] = [];
  const logs: string[] = [];
  const put = (rel: string, content: string) => {
    fs.mkdirSync(path.dirname(path.join(vaultDir, rel)), { recursive: true });
    fs.writeFileSync(path.join(vaultDir, rel), content);
  };
  for (const [rel, content] of Object.entries(options.files ?? {})) put(rel, content);
  const db = new HubDatabase(stateDir);
  const vault = new VaultService(db, {
    vaultDir,
    project: options.project,
    sessionInfo: (id) => SESSIONS[id],
    // Most fixtures exercise the state after both windows have elapsed.
    settleMs: options.settleMs ?? 0,
    quietMs: options.quietMs ?? 0,
    now: options.realTime ? Date.now : () => clock.now,
    log: (m) => logs.push(m),
  });
  vault.subscribe((e) => events.push(e));
  if (options.init !== false) vault.init();
  return {
    tmp,
    vaultDir,
    db,
    vault,
    clock,
    events,
    logs,
    put,
    read: (rel: string) => fs.readFileSync(path.join(vaultDir, rel), 'utf8'),
    has: (rel: string) => fs.existsSync(path.join(vaultDir, rel)),
    rows: () => db.listVaultNotes(),
    cleanup: () => {
      vault.stop();
      db.db.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    },
  };
}

export function doc(meta: Record<string, unknown>, body: string): string {
  const head = Object.entries(meta).map(([k, v]) => `${k}: ${JSON.stringify(v)}`);
  return ['---', ...head, '---', '', body, ''].join('\n');
}

/** Moves a note into Archive/ on disk, as a person or git would. */
export function archiveOnDisk({ vault, vaultDir }: { vault: VaultService; vaultDir: string }, id: string) {
  const from = vault.detail(id).relPath;
  const to = from.replace('/', '/Archive/');
  fs.mkdirSync(path.dirname(path.join(vaultDir, to)), { recursive: true });
  fs.renameSync(path.join(vaultDir, from), path.join(vaultDir, to));
  vault.ingestChanged([from, to]);
  return vault.detail(id);
}
