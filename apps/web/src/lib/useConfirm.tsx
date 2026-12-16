import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ConfirmDialog } from '../components/ConfirmDialog';
import type { ThemeTokens } from '../theme';

export interface ConfirmRequest {
  title: string;
  /** Exact paths affected, one per line. */
  paths?: string[];
  /** Labelled values shown above the paths, e.g. the domain. */
  facts?: Array<{ label: string; value: string }>;
  detail?: string;
  confirmLabel?: string;
  /** Destructive confirms are drawn red. */
  danger?: boolean;
}

export type AskConfirm = (request: ConfirmRequest) => Promise<boolean>;

/** Promise-based ConfirmDialog: `await ask(...)`, and render `dialog` somewhere in the tree. */
export function useConfirm(t: ThemeTokens): { ask: AskConfirm; dialog: React.ReactNode } {
  const [req, setReq] = useState<(ConfirmRequest & { resolve: (ok: boolean) => void }) | null>(null);
  const live = useRef<typeof req>(null);
  live.current = req;
  const ask = useCallback<AskConfirm>((request) => new Promise<boolean>((resolve) => {
    live.current?.resolve(false);
    setReq({ ...request, resolve });
  }), []);
  // A dialog that disappears with its owner answers "no".
  useEffect(() => () => live.current?.resolve(false), []);
  const settle = (ok: boolean) => {
    req?.resolve(ok);
    setReq(null);
  };
  const dialog = req && (
    <ConfirmDialog
      title={req.title}
      t={t}
      onClose={() => settle(false)}
      actions={[
        { label: 'Cancel', onClick: () => settle(false) },
        { label: req.confirmLabel ?? 'Confirm', onClick: () => settle(true), color: req.danger === false ? undefined : t.red },
      ]}
    >
      {!!req.facts?.length && (
        <dl className="space-y-0.5">
          {req.facts.map((f) => (
            <div key={f.label} className="flex gap-2">
              <dt className="shrink-0" style={{ color: t.textMuted }}>{f.label}</dt>
              <dd className="min-w-0 break-all font-semibold" style={{ color: t.textPrimary }}>{f.value}</dd>
            </div>
          ))}
        </dl>
      )}
      {!!req.paths?.length && (
        <ul className="max-h-40 overflow-y-auto space-y-0.5" style={{ color: t.textSecondary }}>
          {req.paths.map((p) => <li key={p} className="break-all">{p}</li>)}
        </ul>
      )}
      {req.detail && <div style={{ color: t.textMuted }}>{req.detail}</div>}
    </ConfirmDialog>
  );
  return { ask, dialog };
}
