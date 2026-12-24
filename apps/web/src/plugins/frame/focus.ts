// Which frame may have the keyboard. A script can take it without any click, and no style or
// attribute prevents that, so 9hub watches and gives it back unless the user meant to go there.
//
// This reacts after the fact: keys typed between the move and the next check reach the frame. That
// is a few milliseconds from the page (window blur), and up to `WATCH_MS` from another frame.
//
// A browser that runs a sandboxed frame in its own process tells the page nothing about the pointer
// over it. So 9hub lays a cover over each frame: a mouse reaching the cover removes it and counts as
// pointing at that frame, and a tap on it gives the frame the keyboard.

/** A frame smaller than this on screen may not have the keyboard, and no card is shorter. */
export const MIN_FRAME_PX = 24;
const WATCH_MS = 100;
/** A frame in its own process can get the focus before the page learns of the click. */
const ACTIVATION_LAG_MS = 150;
const TAB_MS = 200;
const TYPING_MS = 1000;
/** This many refusals in `STRIKE_MS` remove the frame. */
const STRIKES = 3;
const STRIKE_MS = 60_000;

export interface FocusFrame {
  /** Whatever the owner needs to remove the frame. */
  key: unknown;
  element: HTMLIFrameElement;
  pluginId: string;
  name: string;
  /** A background frame: it never has the keyboard. */
  hidden: boolean;
  onFocus?: () => void;
  onKeyboard?: (has: boolean) => void;
}

export interface FocusEnv {
  window: Window;
  document: Document;
  userActive(): boolean;
  frames(): FocusFrame[];
  remove(key: unknown, tellSurface: boolean): void;
  notify(message: string, kind: 'info' | 'error'): void;
}

interface State {
  cover?: HTMLElement;
  /** The user has given this frame the keyboard before, so 9hub may give it back. */
  had?: boolean;
  /** 9hub's own code called `focus()` on it, or the user tapped the cover over it. */
  given?: boolean;
  tapped?: boolean;
  waitUntil?: number;
}

export function createFocusGuard(env: FocusEnv) {
  const states = new WeakMap<Element, State>();
  /** The frame each cover lies over. */
  const covered = new WeakMap<EventTarget, HTMLIFrameElement>();
  const strikes = new Map<string, number[]>();
  /** The frame the user is in. */
  let inside: FocusFrame | null = null;
  /** Where the user was on the page. */
  let lastFocus: HTMLElement | null = null;
  /** The frame or other element the pointer was last seen on. */
  let hovered: EventTarget | null = null;
  let tab: { at: number; event: { defaultPrevented?: boolean } } | undefined;
  let typedAt = -Infinity;
  let sink: HTMLElement | undefined;
  let watcher: ReturnType<typeof setInterval> | undefined;

  const state = (element: Element) => {
    let value = states.get(element);
    if (!value) states.set(element, value = {});
    return value;
  };
  const remembered = (target: HTMLElement | null) =>
    !!target?.tagName && target.tagName !== 'IFRAME' && target !== env.document.body && target !== sink;

  // What the user does on the page

  const focusin = (event: Event) => {
    const target = event.target as HTMLElement | null;
    if (!remembered(target)) return;
    lastFocus = target;
    // At once: a frame that takes the keyboard straight back must not pass for one never left.
    set(null);
    // A `focus()` by 9hub that did not take effect must not count later.
    for (const frame of env.frames()) state(frame.element).given = false;
    // Tab moved within the page, so it did not enter a frame.
    tab = undefined;
  };
  // The page got the focus back from a frame, maybe without any element taking it.
  const windowfocus = (event: Event) => {
    if (event.target === env.window && env.document.activeElement !== inside?.element) set(null);
  };
  /** The cover is up while the frame has neither the keyboard nor the pointer. */
  function showCover(element: EventTarget | null) {
    const cover = element && states.get(element as Element)?.cover;
    if (cover) cover.style.display = element === hovered || element === inside?.element ? 'none' : 'flex';
  }
  const pointerover = (event: PointerEvent) => {
    const frame = event.target && covered.get(event.target);
    // A finger on a cover may only be scrolling the page; the tap is what counts.
    if (frame && event.pointerType === 'touch') return;
    const next = frame || event.target;
    if (next === hovered) return;
    const left = hovered;
    hovered = next;
    showCover(left);
    showCover(next);
  };
  const keydown = (event: KeyboardEvent) => {
    // 9hub dispatches forwarded shortcuts itself; those are not the user typing here.
    if (event.isTrusted === false) return;
    if (event.key === 'Tab') tab = { at: Date.now(), event };
    else if (!event.ctrlKey && !event.metaKey && !event.altKey
      && (event.key.length === 1 || ['Backspace', 'Delete', 'Enter', 'Unidentified', 'Process'].includes(event.key)))
      typedAt = Date.now();
  };
  const input = (event: Event) => { if (event.isTrusted !== false) typedAt = Date.now(); };

  // Checks

  /** At least a small part of the frame can be seen: not collapsed, scrolled away or hidden. */
  function onScreen(element: HTMLElement) {
    if (element.checkVisibility && !element.checkVisibility({ opacityProperty: true, visibilityProperty: true }))
      return false;
    let { left, top, right, bottom } = element.getBoundingClientRect();
    const clip = (box: { left: number; top: number; right: number; bottom: number }) => {
      left = Math.max(left, box.left);
      top = Math.max(top, box.top);
      right = Math.min(right, box.right);
      bottom = Math.min(bottom, box.bottom);
    };
    clip({ left: 0, top: 0, right: env.window.innerWidth, bottom: env.window.innerHeight });
    for (let parent = element.parentElement; parent; parent = parent.parentElement) {
      const style = env.window.getComputedStyle(parent);
      if (style.overflowX !== 'visible' || style.overflowY !== 'visible') clip(parent.getBoundingClientRect());
      // Outer boxes do not clip a fixed one, e.g. a floating window.
      if (style.position === 'fixed') break;
    }
    return right - left >= MIN_FRAME_PX && bottom - top >= MIN_FRAME_PX;
  }

  const hovering = (element: Element) => hovered === element;
  const typing = () => Date.now() - typedAt < TYPING_MS;

  /** The user meant to be in this frame. */
  function intended(element: Element) {
    const { had, given, tapped } = state(element);
    if (tapped || had && given) return true;
    if (tab && Date.now() - tab.at < TAB_MS && !tab.event.defaultPrevented) return true;
    // A resting pointer is no reason to leave a text the user is writing.
    return !typing() && hovering(element) && env.userActive();
  }

  function set(next: FocusFrame | null) {
    if (inside?.element === next?.element) return;
    const left = inside;
    left?.onKeyboard?.(false);
    inside = next;
    showCover(left?.element ?? null);
    showCover(next?.element ?? null);
    next?.onFocus?.();
    next?.onKeyboard?.(true);
  }

  /** Puts the keyboard back where the user had it. */
  function restore(from: HTMLElement, previous: FocusFrame | null) {
    const back = previous && previous.element !== from && previous.element.isConnected && onScreen(previous.element)
      ? previous.element : null;
    if (back) {
      state(back).given = true;
      back.focus();
    } else {
      set(null);
      if (lastFocus?.isConnected) lastFocus.focus();
    }
    if (env.document.activeElement !== from) return;
    if (!sink?.isConnected) {
      sink = env.document.createElement('div');
      sink.tabIndex = -1;
      sink.setAttribute('data-plugin-focus-sink', '');
      sink.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;opacity:0;pointer-events:none';
      env.document.body.appendChild(sink);
    }
    sink.focus();
  }

  function refuse(frame: FocusFrame, message: string, kind: 'info' | 'error') {
    const previous = inside;
    state(frame.element).given = false;
    restore(frame.element, previous);
    if (kind === 'info') return env.notify(message, kind);
    const recent = (strikes.get(frame.pluginId) ?? []).filter(at => Date.now() - at < STRIKE_MS);
    recent.push(Date.now());
    strikes.set(frame.pluginId, recent);
    if (recent.length < STRIKES) return env.notify(message, kind);
    strikes.delete(frame.pluginId);
    env.remove(frame.key, true);
    env.notify(frame.name + ' kept taking the keyboard and was closed.', 'error');
  }

  function check() {
    const focused = env.document.activeElement;
    const frame = env.frames().find(candidate => candidate.element === focused);
    if (!frame) return set(null);
    const { element } = frame;
    if (frame.hidden) {
      // It has no reason to, and would read whatever is typed next, so it is stopped.
      env.remove(frame.key, false);
      restore(element, inside);
      env.notify(frame.name + ' tried to take the keyboard and was stopped.', 'error');
      return;
    }
    const own = state(element);
    if (!onScreen(element)) {
      const had = inside?.element === element;
      if (had) set(null);
      return refuse(frame, frame.name + (had ? ' lost the keyboard because it is out of sight.'
        : ' tried to take the keyboard out of sight and was stopped.'), had ? 'info' : 'error');
    }
    if (inside?.element === element) {
      own.given = false;
      return;
    }
    if (!intended(element)) {
      if (own.waitUntil === undefined && !typing() && hovering(element)) {
        own.waitUntil = Date.now() + ACTIVATION_LAG_MS;
        setTimeout(check, ACTIVATION_LAG_MS + 10);
      }
      if (own.waitUntil !== undefined && Date.now() < own.waitUntil) return;
      own.waitUntil = undefined;
      return refuse(frame, frame.name + ' tried to take the keyboard and was stopped. Click in it to use it.', 'error');
    }
    Object.assign(own, { had: true, given: false, tapped: false, waitUntil: undefined });
    tab = undefined;
    set(frame);
  }

  function activate(element: HTMLIFrameElement) {
    state(element).tapped = true;
    element.focus();
    check();
  }

  return {
    check,

    /** True while the user is in this frame. */
    has(element: Element) {
      check();
      return inside?.element === element && env.document.activeElement === element;
    },

    /**
     * Call before the frame can run. Tells 9hub's own `focus()` calls from the frame's, and covers
     * a visible frame; `container` must hold nothing but the frame.
     */
    watch(element: HTMLIFrameElement, name: string, container?: HTMLElement) {
      const own = state(element);
      if (container) {
        const cover = own.cover = env.document.createElement('div');
        cover.setAttribute('data-plugin-cover', '');
        cover.style.cssText = 'position:absolute;inset:0;display:flex;align-items:flex-end;justify-content:flex-end;'
          + 'font-size:10px;cursor:default';
        // Only a touch screen needs telling: a mouse never sees the cover.
        if (env.window.matchMedia?.('(any-pointer: coarse)').matches) {
          cover.title = 'Tap to use ' + name;
          cover.textContent = 'Tap to use ' + name;
        }
        cover.addEventListener('click', () => activate(element));
        covered.set(cover, element);
        container.style.position = 'relative';
        container.appendChild(cover);
      }
      const native = element.focus;
      // A frame cannot reach this function: it runs in another origin.
      element.focus = options => {
        own.given = true;
        native.call(element, options);
      };
      const current = env.document.activeElement as HTMLElement | null;
      if (!lastFocus && remembered(current)) lastFocus = current;
    },

    forget(element: Element) {
      if (inside?.element === element) set(null);
      states.get(element)?.cover?.remove();
    },

    listen(on: boolean) {
      const method = on ? 'addEventListener' : 'removeEventListener';
      env.window[method]('focusin', focusin, true);
      env.window[method]('focus', windowfocus, true);
      env.window[method]('pointerover', pointerover as EventListener, true);
      env.window[method]('keydown', keydown as EventListener, true);
      env.window[method]('input', input, true);
      clearInterval(watcher);
      if (on) watcher = setInterval(check, WATCH_MS);
    },

    dispose() {
      sink?.remove();
      lastFocus = null;
      hovered = null;
      tab = undefined;
    },
  };
}
