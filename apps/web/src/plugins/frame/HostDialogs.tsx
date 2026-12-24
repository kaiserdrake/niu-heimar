import { useEffect, useState } from 'react';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { formatAttachmentSize } from '../../lib/format';
import type { ThemeTokens } from '../../theme';
import { usePendingQuestion, type PendingQuestion } from './confirm';

export function HostDialogs({ t }: { t: ThemeTokens }) {
  const question = usePendingQuestion();
  if (!question) return null;
  // A new question gets a new dialog, so that the focus is on Cancel again.
  if (question.kind === 'send') return <SendDialog key={question.id} t={t} question={question} />;
  return <LinkDialog key={question.id} t={t} question={question} />;
}

/** So that a dialog appearing under a click cannot accept anything. */
const ARM_MS = 600;

function useArmed() {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setReady(true), ARM_MS);
    return () => window.clearTimeout(timer);
  }, []);
  return ready;
}

function LinkDialog({ t, question }: { t: ThemeTokens; question: Extract<PendingQuestion, { kind: 'link' }> }) {
  const ready = useArmed();
  return (
    <ConfirmDialog
      t={t}
      title={`Open a link from ${question.pluginName}?`}
      onClose={question.cancel}
      actions={[
        { label: 'Cancel', onClick: question.cancel },
        { label: 'Open link', onClick: () => { if (ready) question.accept(); }, color: ready ? t.blue : t.textMuted },
      ]}
    >
      <div style={{ color: t.textMuted }}>Plugin id: <code>{question.pluginId}</code></div>
      <div className="break-all max-h-40 overflow-y-auto" style={{ color: t.textSecondary }}>{question.url}</div>
    </ConfirmDialog>
  );
}

function SendDialog({ t, question }: { t: ThemeTokens; question: Extract<PendingQuestion, { kind: 'send' }> }) {
  const ready = useArmed();
  const { message, attachments, skillName } = question;
  const lines = message.split('\n').length;

  return (
    <ConfirmDialog
      t={t}
      title={`Send this from ${question.pluginName} to ${question.agentName}?`}
      onClose={question.cancel}
      actions={[
        { label: 'Cancel', onClick: question.cancel },
        { label: 'Send', onClick: () => { if (ready) question.accept(); }, color: ready ? t.blue : t.textMuted },
      ]}
    >
      <div style={{ color: t.textMuted }}>
        To {question.agentName} ({question.agentRole}). Agents can run commands on your machine.
      </div>
      <div style={{ color: t.textMuted }}>Plugin id: <code>{question.pluginId}</code></div>
      {skillName && <div style={{ color: t.textSecondary }}>Skill: {skillName}</div>}
      {attachments.length > 0 && (
        <ul className="max-h-24 overflow-y-auto" style={{ color: t.textSecondary }}>
          {attachments.map(file => (
            <li key={file.id} className="break-all">
              {file.name} ({formatAttachmentSize(file.size)}){' '}
              <a href={file.url} target="_blank" rel="noreferrer" className="underline" style={{ color: t.blue }}>
                View
              </a>
              {file.madeByPlugin && <span style={{ color: t.yellow }}> · created by this plugin</span>}
            </li>
          ))}
        </ul>
      )}
      <pre className="whitespace-pre-wrap break-all max-h-60 overflow-y-auto rounded-lg p-2"
        style={{ color: t.textPrimary, backgroundColor: t.bgElevated }}>
        {message}
      </pre>
      <div style={{ color: t.textMuted }}>
        {lines} {lines === 1 ? 'line' : 'lines'}, {message.length} characters. Scroll to read all of it.
      </div>
    </ConfirmDialog>
  );
}
