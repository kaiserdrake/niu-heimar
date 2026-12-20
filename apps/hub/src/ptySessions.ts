import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { isDeepStrictEqual as equal } from 'node:util';
import { HcRpc, HcRpcError, type HcShellOptions } from './hcRpc.js';
import type { HcTerminalInfo, HerdrCoreBridge } from './herdr.js';
import { close, validateDocument, type PtyDocument, type PtyNode, type PtySession, type PtySessionTab } from './ptyLayout.js';

export type PtyBridge = Pick<HerdrCoreBridge, 'getTerminal' | 'killTerminal'>;
type Rpc = Pick<HcRpc, 'checkDocuments' | 'docGet' | 'docSet' | 'terminalList' | 'terminalRun' | 'terminalLabel'>;
export const newId = (prefix: string) => prefix + '-' + randomUUID().slice(0, 8);
export const isPty = (t: HcTerminalInfo) => Object.hasOwn(t.labels ?? {}, 'niu.pty');
function belongs(t: HcTerminalInfo) {
  return !!t.labels?.['niu.pty'] && !Object.hasOwn(t.labels, 'session');
}

// A PTY label cannot override agent ownership. Check finished ancestors too,
// and fail closed on a missing parent or a cycle.
function outsideAgentTree(t: HcTerminalInfo, byId: Map<string, HcTerminalInfo>, isAgent: (id: string) => boolean) {
  const visited = new Set<string>();
  let node = t;
  while (true) {
    if (!node.labels || Object.hasOwn(node.labels, 'session') || isAgent(node.address) || visited.has(node.address)) return false;
    if (node.parent == null) return true;
    visited.add(node.address);
    const parent = byId.get(node.parent);
    if (!parent) return false;
    node = parent;
  }
}

export function fail(statusCode: number, message: string): never {
  throw Object.assign(new Error(message), { statusCode, code: statusCode === 409 ? 'pty_conflict' : 'pty_error' });
}
export const missing = () => fail(404, 'PTY not found');
const conflict = () => fail(409, 'PTY layout changed. Refresh and try again.');
export function panes(node: PtyNode): Extract<PtyNode, { terminal: string }>[] {
  return 'terminal' in node ? [node] : node.children.flatMap(panes);
}
export function slug(name: string) {
  return name.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 23) || 'shell';
}
export function addTab(session: PtySession, address: string, name = 'Shell') {
  const tab: PtySessionTab = { id: newId('tab'), name, preset: session.preset, root: { terminal: address } };
  session.tabs.push(tab);
  return tab;
}

function placements(doc: PtyDocument) {
  const result = new Map<string, { session: PtySession; tab: PtySessionTab }>();
  for (const session of doc.sessions) for (const tab of session.tabs) {
    for (const leaf of panes(tab.root)) result.set(leaf.terminal, { session, tab });
  }
  return result;
}

// Only a complete hc snapshot is authoritative. A failed list must never look like an empty core.
export function reconcile(doc: PtyDocument, terms: HcTerminalInfo[]) {
  const live = new Map(terms.filter(t => t.state === 'live' && belongs(t)).map(t => [t.address, t]));
  for (const session of doc.sessions) {
    session.tabs = session.tabs.filter(tab => {
      for (const { terminal } of panes(tab.root)) {
        const t = live.get(terminal);
        if (t && t.labels['niu.pty'] === session.id) {
          live.delete(terminal);
          continue;
        }
        const root = close(tab.root, terminal);
        if (!root) return false;
        tab.root = root;
      }
      return true;
    });
  }
  for (const t of live.values()) {
    const id = t.labels['niu.pty'];
    let session = doc.sessions.find(s => s.id === id);
    if (!session) {
      const name = t.name?.replace(/\.\d+$/, '') || id;
      session = { id, name, slug: slug(name), cwd: t.cwd || homedir(), preset: 'split-h', tabs: [] };
      doc.sessions.push(session);
    }
    addTab(session, t.address, t.name || 'Shell');
  }
  doc.sessions = doc.sessions.filter(s => s.tabs.length);
  return doc;
}

export interface Change {
  sessionId?: string;
  tabId?: string;
  address?: string;
  shell?: Pick<HcShellOptions, 'cwd' | 'size'>;
}
export const pending = '$new';
export type Edit = (sessions: PtySession[]) => Change;
const key = 'niu.pty';
function documentOf(value: unknown): PtyDocument {
  if (value === null) return { v: 1, sessions: [] };
  if (!validateDocument(value)) return fail(502, 'Invalid hc PTY document');
  // v1 used to carry a domain. Ignore it without rewriting any hc labels.
  const doc = structuredClone(value);
  for (const session of doc.sessions) Reflect.deleteProperty(session, 'domain');
  return doc;
}

// Merge by identity, so a concurrent change in an unrelated tab can survive a
// retry. Never replay a terminal.run, terminal.label or kill after a CAS failure.
function mergeItems<T extends { id: string }>(base: T[], draft: T[], latest: T[],
    merge?: (before: T, after: T, current: T) => T) {
  const items = new Map(latest.map(x => [x.id, x]));
  for (const before of base) {
    const after = draft.find(x => x.id === before.id);
    const current = items.get(before.id);
    if (equal(before, after) || equal(after, current)) continue;
    if (equal(before, current)) {
      if (after) items.set(before.id, after);
      else items.delete(before.id);
    } else if (after && current && merge) items.set(before.id, merge(before, after, current));
    else conflict();
  }
  for (const after of draft) {
    if (base.some(x => x.id === after.id)) continue;
    if (items.has(after.id) && !equal(items.get(after.id), after)) conflict();
    items.set(after.id, after);
  }
  const ids = (xs: T[]) => xs.map(x => x.id);
  if (equal(ids(base), ids(draft))) return [...items.values()];
  const order = ids(draft);
  const sorted = draft.flatMap(x => items.has(x.id) ? [items.get(x.id)!] : []);
  return [...items.values()].map(x => order.includes(x.id) ? sorted.shift()! : x);
}

function rebase(base: PtyDocument, draft: PtyDocument, latest: PtyDocument): PtyDocument {
  const sessions = mergeItems(base.sessions, draft.sessions, latest.sessions, (before, after, current) => {
    if (!equal({ ...before, tabs: [] }, { ...after, tabs: [] })) conflict();
    return { ...current, tabs: mergeItems(before.tabs, after.tabs, current.tabs) };
  });
  return { v: 1, sessions };
}

export class PtySessions {
  private tail = Promise.resolve();
  private history = new Map<number, PtyDocument>();

  constructor(private bridge: PtyBridge, private changed: () => void,
              private blocked: () => boolean, private isAgent: (address: string) => boolean,
              private rpc: Rpc = new HcRpc()) {}

  private async snapshot() {
    const terms = await this.rpc.terminalList();
    const byId = new Map(terms.map(t => [t.address, t]));
    return terms.filter(t => outsideAgentTree(t, byId, this.isAgent));
  }

  async adoptable() {
    return (await this.snapshot())
      .filter(t => t.state === 'live' && !isPty(t) && /^t[a-z0-9]+$/.test(t.address))
      .map(({ address, name, cwd }) => ({ address, name, cwd }));
  }

  async checkTarget(address: string) {
    if (!/^t[a-z0-9]+$/.test(address)) return missing();
    const t = (await this.snapshot()).find(term => term.address === address);
    if (!t || !belongs(t) || t.state !== 'live') return missing();
  }

  // Share one trailing refresh while preserving mutation order.
  private queued?: ReturnType<PtySessions['apply']>;

  request(version?: number, edit?: Edit) {
    const read = !edit && version === undefined;
    if (read && this.queued) return this.queued;
    const job = this.tail.then(() => {
      if (this.queued === job) this.queued = undefined;
      return this.apply(version, edit);
    });
    this.queued = read ? job : undefined;
    this.tail = job.then(() => {}, () => {});
    return job;
  }

  private async apply(version?: number, edit?: Edit) {
    await this.rpc.checkDocuments();
    let saved = await this.rpc.docGet(key);
    let terms = await this.snapshot();
    const base = documentOf(saved.value);
    const current = reconcile(structuredClone(base), terms);
    const seen = version === undefined ? current : version === saved.version ? base : this.history.get(version);
    if (!seen) return conflict();
    let draft = structuredClone(seen);
    const result = edit?.(draft.sessions) ?? {};
    if (edit) {
      draft.sessions = draft.sessions.filter(s => s.tabs.length);
      if (!validateDocument(draft)) fail(400, 'Invalid PTY layout');
      if (!equal(seen, current)) draft = rebase(seen, draft, structuredClone(current));
      if (!validateDocument(draft)) return conflict();
      await this.effects(current, draft, terms, result);
    }

    let output = draft;
    for (let attempt = 0; !equal(saved.value ?? { v: 1, sessions: [] }, output); attempt++) {
      if (!validateDocument(output)) fail(502, 'Invalid reconciled PTY layout');
      try {
        const write = await this.rpc.docSet(key, output, saved.version);
        saved = { value: output, version: write.version };
        this.changed();
        break;
      } catch (error) {
        if (!(error instanceof HcRpcError && error.kind === 'conflict')) throw error;
        if (attempt >= 4) conflict();
        saved = await this.rpc.docGet(key);
        terms = await this.snapshot();
        const latest = documentOf(saved.value);
        output = reconcile(edit ? rebase(base, structuredClone(draft), latest) : latest, terms);
      }
    }
    this.history.set(saved.version, output);
    if (this.history.size > 24) this.history.delete(this.history.keys().next().value!);
    const sessions = output.sessions;
    const visible = placements(output);
    const terminals = [];
    const listed = terms.filter(t => visible.has(t.address));
    // A fresh run may lack foreground details. Explicit null means no foreground process.
    for (let i = 0; i < listed.length; i += 6) {
      terminals.push(...await Promise.all(listed.slice(i, i + 6).map(async t => {
        const detail = t.foreground === undefined || (t.foreground && !t.foreground.argv)
          ? await this.bridge.getTerminal(t.address, { timeout: 2000, inspectPrompt: false }) : t;
        const { address, name, title, cwd, state, status, pid, foreground } =
          detail && belongs(detail) && detail.address === t.address ? detail : t;
        const recovering = state === 'live' && pid === null && !!(detail as { reason?: string } | null)?.reason;
        return { address, name, title, cwd, state: recovering ? 'recovering' : state, status, pid,
          foreground: foreground && { name: foreground.name, pid: foreground.pid, argv: foreground.argv } };
      })));
    }
    const { sessionId, tabId, address } = result;
    return { version: saved.version, sessions, terminals, sessionId, tabId, address };
  }

  private async effects(current: PtyDocument, draft: PtyDocument,
                        terms: HcTerminalInfo[], result: Change) {
    const old = placements(current), next = placements(draft);
    const checkLock = () => { if (this.blocked()) fail(423, 'PTY creation is blocked'); };
    for (const [address, { session }] of old) {
      if (next.has(address)) continue;
      const t = await this.bridge.getTerminal(address, { timeout: 5000, inspectPrompt: false });
      if (!t || t.address !== address || !belongs(t) || t.labels[key] !== session.id ||
          this.isAgent(address) || t.parent !== terms.find(term => term.address === address)?.parent) return missing();
      if (t.state !== 'finished' && !await this.bridge.killTerminal(address)) fail(502, 'Could not end terminal');
    }
    for (const [address, { session, tab }] of next) {
      const where = session.name + ' / ' + tab.name;
      const labels = { [key]: session.id, where };
      if (address === pending && result.shell) {
        checkLock();
        let n = 1;
        while (terms.some(t => t.name === session.slug + '.' + n)) n++;
        const t = await this.rpc.terminalRun({ ...result.shell, name: session.slug + '.' + n, labels });
        panes(tab.root).find(p => p.terminal === pending)!.terminal = t.address;
        result.address = t.address;
        terms.push(t);
        continue;
      }
      const prior = old.get(address);
      if (prior && prior.session.id === session.id && prior.session.name === session.name && prior.tab.name === tab.name) continue;
      const index = terms.findIndex(term => term.address === address);
      const original = terms[index];
      if (!original || original.state !== 'live') return missing();
      const t = await this.bridge.getTerminal(address, { timeout: 5000, inspectPrompt: false });
      if (!t || t.address !== address || t.state !== 'live' || t.parent !== original.parent ||
          !t.labels || Object.hasOwn(t.labels, 'session') || this.isAgent(address)) return missing();
      if (prior ? !belongs(t) || t.labels[key] !== prior.session.id : isPty(t) || isPty(original)) return missing();
      if (!prior) checkLock();
      const labelled = await this.rpc.terminalLabel(address, labels);
      terms[index] = labelled;
    }
  }
}
