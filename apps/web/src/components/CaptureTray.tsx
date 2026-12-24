// Captures that no pane on screen can offer: the terminal is gone, or the copy was blocked.
import { useEffect } from 'react';
import { copyTextToClipboard } from '../lib/clipboard';
import {
  CAPTURE_STOPPED,
  captureKey,
  deliverCapture,
  discardCapture,
  dropUncopied,
  endCapture,
  refreshCaptures,
  useCaptureState,
} from '../lib/captureStore';

type Notify = (message: string, kind?: 'info' | 'success' | 'error') => void;

export function CaptureTray({ onNotify }: { onNotify: Notify }) {
  const { captures, busy, watched, uncopied } = useCaptureState();

  useEffect(() => {
    const refresh = () => void refreshCaptures();
    refresh();
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, []);

  const stopped = Object.values(captures).filter(c => c.state === 'ended' && !watched[captureKey(c)]);
  if (stopped.length === 0 && uncopied.length === 0) return null;

  const fail = (err: unknown) => onNotify(err instanceof Error ? err.message : String(err), 'error');
  const row = 'flex items-center gap-3 px-3 py-2 rounded-lg text-[11px] font-mono shadow-lg';
  const style = {
    backgroundColor: 'var(--niu-bg-elevated)',
    color: 'var(--niu-text-primary)',
    border: '1px solid rgba(224, 108, 117, 0.5)',
  };
  const button = 'font-semibold cursor-pointer hover:underline disabled:opacity-50';

  return (
    <div role="status" className="fixed bottom-4 left-4 z-50 flex flex-col gap-2">
      {stopped.map(capture => (
        <div key={captureKey(capture)} className={row} style={style}>
          <span>
            Capture of {capture.id} stopped{capture.reason ? ` (${CAPTURE_STOPPED[capture.reason]})` : ''}
          </span>
          <button
            type="button"
            className={button}
            disabled={Boolean(busy[captureKey(capture)])}
            onClick={() => {
              endCapture(capture).then(result => result && deliverCapture(result, onNotify), fail);
            }}
          >
            Copy
          </button>
          <button type="button" className={button} onClick={() => { discardCapture(capture).catch(fail); }}>
            Discard
          </button>
        </div>
      ))}
      {uncopied.map(item => (
        <div key={item.key} className={row} style={style}>
          <span>Captured {item.lines} line{item.lines === 1 ? '' : 's'}, not copied yet</span>
          <button
            type="button"
            className={button}
            onClick={async () => {
              if (!(await copyTextToClipboard(item.text))) return onNotify('The browser blocked the copy', 'error');
              dropUncopied(item.key);
              onNotify('Capture copied to clipboard', 'success');
            }}
          >
            Copy
          </button>
          <button type="button" className={button} onClick={() => dropUncopied(item.key)}>
            Discard
          </button>
        </div>
      ))}
    </div>
  );
}
