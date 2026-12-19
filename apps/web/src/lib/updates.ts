import type { DepStatusItem } from '../types';

export interface UpdatesStatus {
  dependencies: DepStatusItem[];
  selfUpdateAvailable?: boolean | null;
  checkoutDirty?: boolean;
}

export function updateActions(status: UpdatesStatus | null) {
  const deps = status?.dependencies ?? [];
  return {
    installMissing: deps.some(d => d.required && !d.installed && d.canInstall),
    updates: deps.filter(d => d.installed && d.updateAvailable === true),
    selfUpdate: status !== null && status.selfUpdateAvailable !== false,
  };
}

interface State {
  status: UpdatesStatus | null;
  busy: string | null;
  log: string;
  error: string | null;
  loadError: string | null;
  progress: string;
  /** A status request is in flight; version checks can take a few seconds. */
  checking: boolean;
}

type Request = <T>(url: string, init?: RequestInit) => Promise<T>;
const message = (err: unknown) => err instanceof Error ? err.message : String(err);

export function createUpdatesStore(request: Request) {
  let state: State = { status: null, busy: null, log: '', error: null, loadError: null, progress: '', checking: false };
  const listeners = new Set<() => void>();
  function patch(changes: Partial<State>) {
    state = { ...state, ...changes };
    listeners.forEach(listener => listener());
  }

  let revision = 0;
  async function refresh() {
    if (state.busy) return;
    const current = ++revision;
    patch({ checking: true });
    try {
      const status = await request<UpdatesStatus>('/api/deps/status');
      if (current === revision) patch({ status, loadError: null });
    } catch (err) {
      if (current === revision) patch({ loadError: message(err) });
    } finally {
      // A newer request or an operation owns the flag after superseding this one.
      if (current === revision) patch({ checking: false });
    }
  }

  async function run(
    action: 'missing' | 'updates' | 'self' | DepStatusItem,
    notify: (msg: string) => void,
    runInTerminal?: (command: string) => void,
  ) {
    if (state.busy || !state.status) return;
    const actions = updateActions(state.status);
    if (action === 'missing' && !actions.installMissing || action === 'self' && !actions.selfUpdate) return;
    const { dependencies } = state.status;
    const selected = action === 'missing' ? dependencies.filter(d => d.required && !d.installed && d.canInstall)
      : action === 'updates' ? actions.updates : action === 'self' ? [] : [action];
    const interactive = selected.filter(d => d.requiresSudo);
    // The unscoped missing endpoint would also attempt the interactive installs.
    const targets: ('self' | 'missing' | DepStatusItem)[] =
      action === 'self' || (action === 'missing' && !interactive.length)
        ? [action] : selected.filter(d => !d.requiresSudo);
    if (!targets.length && !interactive.length) return;
    ++revision;
    patch({ busy: typeof action === 'string' ? action : action.id, error: null, log: '', checking: false });
    const failures: string[] = [];
    for (const [index, target] of targets.entries()) {
      const label = target === 'self' ? 'Self-update' : target === 'missing' ? 'Install missing dependencies'
        : `${target.installed ? 'Update' : 'Install'} ${target.id}`;
      const progress = `[${index + 1}/${targets.length}] ${label}`;
      patch({ progress, log: state.log + progress + '\n' });
      const body = target === 'self' ? {} : target === 'missing' ? { upgrade: false, includeOptional: false }
        : { id: target.id, upgrade: target.installed };
      try {
        const result = await request<{ ok: boolean; output: string }>(
          target === 'self' ? '/api/deps/self-update' : '/api/deps/install',
          { method: 'POST', body: JSON.stringify(body) }
        );
        patch({ log: state.log + result.output + (result.ok ? '\n' : '\nFAILED\n') });
        if (!result.ok) failures.push(label);
      } catch (err) {
        failures.push(label);
        patch({ log: state.log + 'Error: ' + message(err) + '\n' });
      }
    }
    if (interactive.length) {
      try {
        if (!runInTerminal || interactive.some(d => !d.terminalCmd)) {
          throw new Error('Dependency terminal command unavailable');
        }
        runInTerminal(interactive.map(d => d.terminalCmd).join(' && '));
      } catch (err) {
        failures.push(message(err));
      }
    }
    const error = failures.length ? 'Failed: ' + failures.join(', ') : null;
    patch({ busy: null, progress: '', error });
    if (targets.length) void refresh();
    if (interactive.length) {
      if (error) notify(error);
      return;
    }
    notify(error ?? (action === 'updates' ? `Updated ${targets.length} dependencies` : 'Operation complete'));
  }

  return {
    getSnapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    refresh, run,
  };
}
