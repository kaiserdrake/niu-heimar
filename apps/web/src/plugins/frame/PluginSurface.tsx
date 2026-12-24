// A plugin's own interface inside 9hub's card, window, sidebar panel or settings page.

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { Payload, SessionRef, SurfaceType } from '@9hub/plugin-sdk/v2';
import { isUnlocked, subscribeLock } from '../../lib/pinLock';
import type { ThemePalette } from '../../theme';
import { usePlugins } from '../PluginProvider';
import { MIN_FRAME_PX } from './focus';
import type { SurfaceHandle } from './manager';

export interface PluginSurfaceProps {
  t: ThemePalette;
  pluginId: string;
  surfaceId: string;
  type: SurfaceType;
  instance: string;
  data?: Payload;
  /** CSS pixels. A card frame reports its own afterwards. Windows and panels fill their space. */
  height?: number;
  /** Keeps the frame in this session while another one is current. */
  session?: SessionRef;
  visible?: boolean;
  onFocus?: () => void;
}

const REASONS = {
  reloaded: 'The plugin reloaded itself.',
  navigated: 'The plugin left its page.',
  unresponsive: 'The plugin stopped responding.',
  timeout: 'The plugin did not start.',
  keyboard: 'The plugin kept taking the keyboard.',
};
/** So that a card keeps its size when it is opened again. */
const heights = new Map<string, number>();

export function PluginSurface({
  t, pluginId, surfaceId, type, instance, data, height, session, visible = true, onFocus,
}: PluginSurfaceProps) {
  const { frames } = usePlugins();
  // Loads the frame again after the screen lock removed it.
  const unlocked = useSyncExternalStore(subscribeLock, isUnlocked);
  const source = frames.surfaceSource(pluginId, session);
  const fill = type === 'window' || type === 'panel';
  const key = [pluginId, surfaceId, instance].join('|');
  const container = useRef<HTMLDivElement>(null);
  const handle = useRef<SurfaceHandle | null>(null);
  const [size, setSize] = useState(() => heights.get(key) ?? height ?? (type === 'card' ? 120 : 420));
  const [stopped, setStopped] = useState<keyof typeof REASONS | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [keyboard, setKeyboard] = useState(false);
  const name = usePlugins().installed.find(row => row.plugin.id === pluginId)?.plugin.name ?? pluginId;
  const latest = useRef({ data, session, onFocus });
  latest.current = { data, session, onFocus };

  useEffect(() => {
    setStopped(null);
    if (!source || !container.current) return;
    handle.current = frames.mountSurface({
      pluginId, surfaceId, type, instance, container: container.current, data: latest.current.data,
      session: latest.current.session,
      onFocus: () => latest.current.onFocus?.(),
      onKeyboard: setKeyboard,
      onHeight: next => {
        heights.set(key, next);
        setSize(next);
      },
      onStopped: setStopped,
    });
    return () => {
      handle.current?.close();
      handle.current = null;
      setKeyboard(false);
    };
  }, [frames, source, unlocked, pluginId, surfaceId, type, instance, attempt]);

  useEffect(() => handle.current?.setData(data), [data]);
  // After the effect above that mounts the frame, so it also reaches a frame that was just loaded again.
  useEffect(() => handle.current?.setVisible(visible), [visible, source, unlocked, attempt]);

  if (!unlocked) return null;
  if (!source) return <p className="text-xs" style={{ color: t.textMuted }}>This plugin is not running here.</p>;
  return (
    <>
      {stopped && (
        <div role="alert" className="flex items-center justify-between gap-2 text-xs" style={{ color: t.red }}>
          <span>{REASONS[stopped]}</span>
          <button type="button" className="px-2 py-0.5 rounded font-mono shrink-0 hover:opacity-85"
            style={{ backgroundColor: t.bgMain, border: `1px solid ${t.red}44` }}
            onClick={() => setAttempt(n => n + 1)}>
            Restart
          </button>
        </div>
      )}
      {/* The border is always there, so that showing it does not move the frame under the pointer. */}
      <div className={'relative min-w-0 rounded border-2' + (fill ? ' flex-1 min-h-0 flex flex-col' : '')} hidden={!!stopped}
        style={{ borderColor: keyboard ? t.blue : 'transparent', color: t.textMuted }}>
        <div ref={container} className={'min-w-0 overflow-hidden' + (fill ? ' flex-1 min-h-0' : '')}
          style={fill ? undefined : type === 'card' ? { height: Math.max(MIN_FRAME_PX, size) }
            : { height: size, minHeight: MIN_FRAME_PX, resize: 'vertical' }} />
        {keyboard && (
          <span className="absolute top-0 right-0 max-w-full truncate px-1 rounded-bl text-[10px] pointer-events-none"
            style={{ backgroundColor: t.blue, color: t.bgMain }}>
            {name} has the keyboard
          </span>
        )}
      </div>
    </>
  );
}
