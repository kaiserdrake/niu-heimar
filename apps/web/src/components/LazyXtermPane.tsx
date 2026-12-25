/**
 * The terminal, with xterm and its addons loaded when the first one is shown. Callers reach it
 * through `actionsRef`, which fills once it has mounted.
 */
import { useEffect, useState, type ComponentProps } from 'react';
import type { XtermPane as Terminal } from '../XtermPane';

let loaded: typeof Terminal | undefined;
const load = () => import('../XtermPane').then((m) => (loaded = m.XtermPane));

export function XtermPane(props: ComponentProps<typeof Terminal>) {
  // Once loaded, a terminal mounts at once, as it did when it was part of the app.
  const [Impl, setImpl] = useState(() => loaded);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (Impl) return;
    let live = true;
    load().then(
      (component) => { if (live) setImpl(() => component); },
      () => { if (live) setFailed(true); }
    );
    return () => { live = false; };
  }, [Impl]);

  if (Impl) return <Impl {...props} />;
  return (
    <div className="h-full w-full text-[12px]" style={{ color: props.foreground ?? props.theme?.foreground }}>
      {failed ? 'The terminal could not be loaded. Reload the page.' : null}
    </div>
  );
}
