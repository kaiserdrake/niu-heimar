// The windows of one installed plugin, in the same store and frame as built-in plugin windows.

import {
  HubError, LIMITS, type SessionRef, type WindowInput, type WindowPatch, type WindowState,
} from '@9hub/plugin-sdk/v2';
import {
  closePluginWindow, focusPluginWindow, getPluginWindows, minimizePluginWindow, openPluginWindow,
  updateInstalledPluginWindow,
} from '../pluginWindows';

export interface WindowEnv {
  pluginId: string;
  pluginName: string;
  onState(session: SessionRef, state: WindowState): void;
  /** False keeps the window open when the user closes it. */
  beforeClose(session: SessionRef, id: string): Promise<boolean>;
}

export interface WindowOps {
  open(session: SessionRef, input: WindowInput): void;
  update(session: SessionRef, id: string, patch: WindowPatch): void;
  focus(session: SessionRef, id: string): void;
  minimize(session: SessionRef, id: string): void;
  close(session: SessionRef, id: string): void;
}

const unknown = () => new HubError('not_found', 'Unknown window');

export function createWindowOps(env: WindowEnv): WindowOps {
  const owner = (session: SessionRef) => ({ pluginId: env.pluginId, sessionId: session.id });

  return {
    open(session, input) {
      const { id, surfaceId, data, ...options } = input;
      const open = getPluginWindows({ sessionId: session.id }).filter(record => record.pluginId === env.pluginId);
      if (open.length >= LIMITS.windowsPerSession && !open.some(record => record.windowId === id))
        throw new HubError('too_large', 'At most ' + LIMITS.windowsPerSession + ' windows can be open');
      openPluginWindow(
        { ...owner(session), domain: session.domain },
        {
          ...options,
          id,
          // The window layer draws the surface frame itself.
          render: () => null,
          onStateChange: state => env.onState(session, { id, ...state }),
          onBeforeClose: () => env.beforeClose(session, id),
        },
        { pluginName: env.pluginName, surfaceId, data },
      );
    },
    update(session, id, patch) {
      if (!updateInstalledPluginWindow(owner(session), id, patch)) throw unknown();
    },
    focus(session, id) {
      if (!focusPluginWindow(owner(session), id)) throw unknown();
    },
    minimize(session, id) {
      if (!minimizePluginWindow(owner(session), id)) throw unknown();
    },
    close(session, id) {
      if (!closePluginWindow(owner(session), id)) throw unknown();
    },
  };
}
