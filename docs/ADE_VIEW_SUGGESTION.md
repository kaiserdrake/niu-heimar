# Design Plan: Non-Blocking ADE View Suggestion on Space/Session Switch

> **Status:** Implemented. This is the original plan and differs from the code: the shortcut is `Ctrl+Space`, then `>` in the command palette (not `Alt+A` or `Alt+>`), the pill is centred at 75% from the top with a yellow 1px border and lasts 10 s, and there is no per-session view memory. The code is authoritative.
> **Scope:** `apps/web/src` (React web client for `niu-heimar`).

> **Lead review note:** today `activeView` is one global value; `selectSession` does not change it, so the view simply carries over between Spaces/sessions. The per-session memory in §11 step 3 (`viewBySessionRef`) is therefore **new behaviour**, not existing behaviour. Recommended first cut: skip it and suggest ADE whenever `activeView !== 'chat'` after a user-initiated switch (cooldown keyed by session).

---

## 1. Recommendation

When a user explicitly switches Space (project) or session and the remembered view for that Space/session is **not** ADE (`activeView !== 'chat'`), show a **dedicated, non-blocking floating Suggestion Pill** (`AdeSuggestionPill`) anchored at the **bottom-right of `<main>`** (directly above the bottom view tabs, below `<ToastStack>`), offering a one-click button and a universal **`Alt+>`** (`e.code === 'KeyA'`) shortcut to switch to ADE.

- **Zero focus theft & zero layout shift:** Rendered as an `absolute`-positioned overlay inside `<main>` (`pointer-events-none` wrapper, `pointer-events-auto` pill). It never steals focus from xterm/diff/git and never changes `<main>`'s dimensions (avoiding `ResizeObserver` PTY `SIGWINCH` churn in `XtermPane`).
- **Ignore-friendly:** Keeping the current view requires zero action; the pill fades out automatically after **6 seconds** (pausing on hover/focus).
- **Consistent muscle memory:** `Alt+>` is promoted as a global "Switch to ADE" shortcut (works in `tui`, `tmux`, `diff`, `git`, `preview`, and while xterm has focus), so pressing it still works even after the pill disappears.

---

## 2. UI Form & Placement

### Visual Anatomy
A single-row floating pill styled with existing `ThemeTokens` (`t.bgChrome`, `t.blue`, `t.textPrimary`, `t.textMuted`), matching `StatusToast` (`apps/web/src/components/Toast.tsx:10-21`) and `ToastStack` (`apps/web/src/components/Toast.tsx:30-75`):

```text
┌───────────────────────────────────────────────────────────┐
│  </>  Viewing TUI · Switch to ADE?   [ ADE  Alt+A ]   ×   │
└───────────────────────────────────────────────────────────┘
```

- **Icon:** `Code2` (`w-3.5 h-3.5`, `color: t.blue`) — matches the `ADE` tab icon in `VIEW_TABS` (`apps/web/src/App.tsx:97`).
- **Surface:** `backgroundColor: t.bgChrome`, `border: 1px solid ${t.blue}66`, `rounded-full` (desktop) / `rounded-xl` (narrow mobile), `shadow-xl`, subtle `backdrop-blur-sm`.
- **Primary action button:** Compact pill button (`backgroundColor: ${t.blue}22`, `color: t.blue`, `border: 1px solid ${t.blue}55`) with label + `<kbd>` chip (`Alt+>`, or `⌥A` on macOS).
- **Dismiss button:** Ghost `X` icon button (`w-3.5 h-3.5`, `color: t.textMuted`, `niu-hover-surface`).
- **Optional mute link:** Only shown after 2+ manual `×` dismissals in the same browser session — a quiet `Don't ask` text button that sets `localStorage['niu:adeSuggestMuted'] = '1'`.

### Placement
- **Desktop (`>= md`):** Inside `<main className="relative ...">` (`apps/web/src/App.tsx:3371`) at `absolute bottom-3 right-4 z-40`.
  - Sits directly above `<nav aria-label="Workspace views">` in `<UsageLimitBar>` (`apps/web/src/App.tsx:4208-4229`), creating clear spatial association with the `ADE` tab.
  - Sits cleanly **below** `<ToastStack>`, which occupies `absolute bottom-14 right-8` when `activeView !== 'chat'` (`apps/web/src/App.tsx:3781-3790`), preventing overlap with transient status/error toasts.
  - Keeps the bottom-left terminal prompt / tmux status area clear.
- **Why not a top inline banner?** An in-flow banner shrinks `<main>` height on mount and restores it 6 seconds later, firing `ResizeObserver` (`apps/web/src/XtermPane.tsx:555-556`) and sending two WebSocket `resize` frames (`SIGWINCH`) to every mounted PTY.

---

## 3. Copy

Keep copy short, neutral, and scannable (no exclamation marks, no scolding):

| Context | Prompt text | Action button | Dismiss `aria-label` |
| --- | --- | --- | --- |
| Desktop (`tui`, `diff`, `git`, `preview`, `tmux`) | `Viewing {ViewLabel} · Switch to ADE?` | `ADE` + `<kbd>Alt+A</kbd>` (or `<kbd>⌥A</kbd>` on macOS) | `Dismiss ADE suggestion` |
| Mobile / Touch (`< md` or coarse pointer) | `Viewing {ViewLabel}` | `Switch to ADE` (no `<kbd>`) | `Dismiss ADE suggestion` |

`{ViewLabel}` comes directly from `VIEW_TABS` (`apps/web/src/App.tsx:96-103`): `TUI`, `Diff`, `Git`, `Preview`, `tmux`.

---

## 4. Hotkey Design: `Alt+>` (`e.code === 'KeyA'`)

### Conflict Audit

| Layer | Existing bindings | `Alt+>` status |
| --- | --- | --- |
| **Niu-Heimar global** (`App.tsx:830-890`, `lib/pinLock.ts:200`) | `Ctrl+Space` (Palette), `Ctrl+¥`/`Ctrl+\` (Quake), `Ctrl+Shift+F` (Focus), `Ctrl/Cmd+Shift+L` (Lock), `>` (ADE prompt focus), `Esc` (Modals/Quake) | **Free** |
| **Niu-Heimar TUI** (`views/TuiView.tsx:189-231`, `XtermPane.tsx:455-463`) | `Alt+1..4`, `Alt+Z`, `Alt+L`, `Alt+[`, `Alt+]`, `Alt+W` | **Free** — fits the existing `Alt+*` workspace family |
| **Xterm clipboard** (`XtermPane.tsx:464-491`) | `Ctrl+Shift+C`, `Ctrl+C` (selection), `Ctrl+Shift+V` | **Free** |
| **Browsers (Chrome / Firefox / Edge / Safari)** | `Ctrl+1..9` / `Alt+1..9` (tabs), `Ctrl+Shift+A` (Chrome Search Tabs), `Alt+F`/`E`/`D` (menus/address bar) | **Free** |
| **Shell / Readline / tmux / Vim** | Readline uses `Alt+b/f/d/u/l/c/t/r/.`; tmux uses `Ctrl+b` + `Alt+1..5`/Arrows; Vim has no default `Alt+a` | **Free** |
| **macOS & International layouts** | `Option+A` emits `e.key === 'å'` on macOS, not `'a'` | **Handled** by matching physical `e.code === 'KeyA'` (same pattern as `e.code === 'KeyF'` at `App.tsx:856` and `e.code === 'Space'` at `App.tsx:863`) |

### Working While `XtermPane` Has Focus
1. **Capture-phase global handler (`apps/web/src/App.tsx:829-894`):**
   `window.addEventListener('keydown', onKey, true)` fires in the capture phase *before* xterm's internal `<textarea>` receives the event. When `e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.code === 'KeyA'`:
   - Allow it when `target` is inside `.xterm` (even though `isEditableEventTarget` at `App.tsx:179` returns `true` for `.xterm`).
   - Skip it only when typing inside a **non-xterm** text input (`INPUT`, `TEXTAREA`, `SELECT`, `isContentEditable`, `[role="textbox"]`) so macOS users can still type `å` in commit messages, URL bars, or modals.
   - Skip when `quakeModalBlockedRef.current` is `true` (`App.tsx:812-823`).
   - Call `e.preventDefault(); e.stopPropagation();` and on `!e.repeat`: close Quake if open (`setQuakeOpen(false)`), dismiss any active suggestion pill, mark suggestion as accepted (resets backoff), and call `void switchView('chat')`.
2. **Xterm defense-in-depth (`apps/web/src/XtermPane.tsx:438-493`):**
   Unconditionally return `false` for `ev.altKey && !ev.ctrlKey && !ev.metaKey && !ev.shiftKey && ev.code === 'KeyA'` inside `term.attachCustomKeyEventHandler` (right beside the `Ctrl+¥` guard at `XtermPane.tsx:443-445`, **not** gated behind `passthroughAltRef.current`). This guarantees `tmux` (`App.tsx:3727`, which does not pass `passthroughAltShortcuts`), `TuiView`, and `QuakeTerminalDrawer` can never leak `ESC a` (`\x1ba`) into the PTY.

---

## 5. When to Show & When NOT to Show

### Trigger B: returning to Workspace from the toolbar
Example: Usage Monitor → **Workspace** toolbar button, while the Workspace view is TUI, Diff, Git, Preview or tmux.

- Show when the Workspace button is clicked, `activeNav !== 'workspace'` before the click (Usage Monitor, Notifications, Providers, Routing, Skills, Research, Proposals), and `activeView !== 'chat'`.
- Conditions 1–2 below do not apply (no session switch is needed, and none need be active). Conditions 3–5 apply.
- **Not** subject to the cooldown or ignore backoff in §7: it shows on every such return. "Don't ask" mute still applies. Ignoring or dismissing it here does not count towards the backoff.
- Do not show when the Workspace button is clicked while already in Workspace, or for actions that pick their own view (they go through `switchView` / `setActiveView`).

### Trigger A: Show Conditions (all must hold)
1. **Explicit user Space or session switch** via `selectSession(sid, { source: 'user' })`:
   - Spaces sidebar project click (`apps/web/src/App.tsx:3009-3018`) when selecting an existing session.
   - Sessions sidebar item click / Enter / Space (`apps/web/src/App.tsx:3223`, `3227`).
   - Archived session item click (`apps/web/src/App.tsx:3329`).
   - Restoring an archived session (`apps/web/src/App.tsx:1608`).
2. Switching to a **different** session (`sid !== prevSessionId`).
3. `activeNav === 'workspace'` and `bootState === 'ready'`.
4. The remembered/resolved view for the target Space/session is **not** `'chat'` (`resolvedView !== 'chat'`).
5. No modal or Quake drawer is open (`!quakeModalBlockedRef.current && !quakeOpen`).
6. Not suppressed by cooldown, consecutive-ignore backoff, or user mute preference.

### Explicit Non-Show Conditions (must suppress)
- **Already in ADE** (`resolvedView === 'chat'`).
- **Not in Workspace** (`activeNav !== 'workspace'`).
- **Same session clicked again** (`sid === activeSessionId`; Trigger A only).
- **App bootstrap / reload** (`loadBootstrap()` at `App.tsx:754`).
- **Automatic fallback switches** (`session:deleted` WS handler at `App.tsx:1129`, archiving active session at `App.tsx:1600`, deleting active session at `App.tsx:1654`).
- **Actions that explicitly target a view:**
  - New session creation (`handleCreateSession`, `App.tsx:1572` — already forces `'chat'`).
  - `ATTENTION NEEDED` click (`App.tsx:3104-3114` — already forces `'chat'`).
  - Git VCS badge click on a session row (`App.tsx:3258-3260` — user explicitly requested `'git'`).
  - Direct view tab click (`App.tsx:4215`) or Command Palette `/view ...` (`App.tsx:2405-2464`).

---

## 6. Dismissal & Timeout

- **Auto-dismiss:** **6,000 ms** (`window.setTimeout`). Longer than `ToastStack`'s 3,500 ms (`App.tsx:577`) so the user can orient to the restored view before deciding.
- **Hover / Focus pause:** `onMouseEnter` and `onFocus` pause the timer; `onMouseLeave` and `onBlur` resume with a **2,500 ms** grace period.
- **Explicit dismiss:** Clicking `×` clears the pill immediately and keeps the current view.
- **Passive ignore:** User continues working in xterm/diff/git; pill never intercepts typing or clicks outside itself and fades out after 6 s.
- **Implicit dismiss** (clears immediately without incrementing the ignore counter):
  - Switching to ADE (via `Alt+>`, tab click, or palette).
  - Switching to any other view tab manually (`switchView`).
  - Navigating away from `workspace` (`activeNav !== 'workspace'`).
  - Opening any modal or Quake drawer.
  - Switching to another Space/session (replaces any prior suggestion cleanly).
- **Do NOT bind `Esc` to dismiss:** In `tui` and `tmux` (`XtermPane.tsx:447`), `Esc` is essential for Vim, TUI prompts, and hiding the Quake terminal.

---

## 7. Re-appearance & Anti-Nagging Policy

To stay helpful without nagging terminal-first workflows:

1. **Per-`(sessionId, view)` cooldown (10 minutes, in-memory `Map<string, number>`):**
   Bouncing back and forth between two sessions left in `tui` and `diff` will suggest at most once per `(sessionId, view)` every 10 minutes.
2. **Consecutive-ignore backoff (`sessionStorage['niu:adeSuggestState']`):**
   - Each manual `×` or 6 s timeout expiry increments `consecutiveIgnores`.
   - Accepting (button click or `Alt+>`) resets `consecutiveIgnores` to `0` and clears global backoff.
   - After **3 consecutive ignores**, suppress all ADE suggestions for **30 minutes**.
3. **Optional permanent mute (`localStorage['niu:adeSuggestMuted'] = '1'`):**
   - After 2+ manual `×` dismissals in a session, expose a subtle `Don't ask` action in the pill.
   - Can be re-enabled from Settings → Look & Feel (small toggle alongside existing UI preferences).

---

## 8. Mobile & Narrow Viewport Behaviour

- **Layout:** On `< md` (`< 768px`), anchor at `absolute bottom-3 left-1/2 -translate-x-1/2 max-w-[calc(100%-1.5rem)]` so it never clips off narrow viewports.
- **Hotkey badge hidden on touch:** Hide `<kbd>Alt+A</kbd>` via `hidden md:inline-flex` (matching `<UsageLimitBar>`'s `hidden md:inline` tab labels at `App.tsx:4225`), replacing the button text with `Switch to ADE`.
- **Touch targets:** Use `min-h-[36px]` on mobile for both the action button and `×` button (`h-7` compact on desktop).
- **Soft keyboard guard:** If `window.visualViewport` reports keyboard intrusion (`visualViewport.height < window.innerHeight * 0.75`), suppress/hide the pill so it does not float over the mobile input/terminal area.

---

## 9. Accessibility (a11y)

- **Live region, zero focus theft:** Wrap the pill in a container with `role="status"`, `aria-live="polite"`, and `aria-atomic="true"`. Never call `.focus()` on mount.
- **Semantic controls:** Native `<button type="button">` for both `Open ADE` (with `aria-label="Switch to ADE view (Alt+A)"` and `aria-keyshortcuts="Alt+A"`) and dismiss (`aria-label="Dismiss ADE suggestion"`).
- **Tab discoverability:** Also add `aria-keyshortcuts="Alt+A"` and update the `title` tooltip on the `ADE` tab in `VIEW_TABS` (`App.tsx:97`, `App.tsx:4212-4217`) to `ADE — Agentic Development Environment (Alt+A)`.
- **Focus visibility & contrast:** Distinct `:focus-visible` ring (`focus-visible:outline-2 focus-visible:outline-offset-1`) and theme-token colors (`t.bgChrome`, `t.textPrimary`, `t.blue`) that maintain contrast across all themes in `ONE_DARK_PRO_THEMES`.
- **Reduced motion:** Use `motion-reduce:transition-none` so entrance/exit animations respect `prefers-reduced-motion: reduce`.

---

## 10. Rejected Alternatives

| Alternative | Why rejected |
| --- | --- |
| **Extend `ToastStack` (`Toast.tsx`) with an `action` button** | Shares the 3.5 s notification queue (`App.tsx:577`) and 5-toast cap, mixes transient status/error alerts with contextual navigation hints, and stacks awkwardly when multiple toasts fire during a session switch. |
| **In-flow top banner inside `<main>`** | Alters `<main>` height on show and dismiss, triggering `ResizeObserver` (`XtermPane.tsx:555`) and two PTY `SIGWINCH` resizes per switch. |
| **Modal / confirmation dialog** | Blocks input and violates the core non-blocking requirement. |
| **Subtle pulsing dot on the `ADE` bottom tab only** | Easy to miss in peripheral vision and cannot communicate the `Alt+>` shortcut or why a non-ADE view was shown. |
| **Hotkeys `Ctrl+Shift+A`, `Ctrl+1`, or `Alt+1`** | `Ctrl+Shift+A` opens Chrome's "Search Tabs"; `Ctrl+1` switches browser tabs; `Alt+1` is already bound to pane 1 in `TuiView` (`TuiView.tsx:190`). |
| **`Alt+Shift+A`** | Three-key chord is slower than `Alt+>` and inconsistent with `TuiView`'s two-key `Alt+*` bindings; `e.code === 'KeyA'` + non-xterm input guard already handles macOS `Option+A`. |

---

## 11. Implementation Plan (with `file:line` References)

1. **Create `apps/web/src/components/AdeSuggestionPill.tsx` (new component):**
   - Props: `suggestion: { sessionId: string; view: ViewId } | null`, `showMuteAction: boolean`, `onAccept: () => void`, `onDismiss: () => void`, `onMute: () => void`, `onPauseTimer: (paused: boolean) => void`, `t: ThemeTokens`.
   - Renders the floating pill with `role="status"`, `aria-live="polite"`, `Code2` icon, view label, `ADE` + `<kbd>` action button (macOS `⌥A` vs `Alt+>` detection, hidden `< md`), `×` button, and optional `Don't ask` button.

2. **Add `Alt+>` xterm guard in `apps/web/src/XtermPane.tsx`:**
   - Inside `term.attachCustomKeyEventHandler` (`XtermPane.tsx:438-493`), immediately after the `Ctrl+¥` block (`XtermPane.tsx:443-445`), add:
     ```ts
     // Always let Alt+A bubble to window for Switch-to-ADE shortcut (never emit ESC a)
     if (ev.altKey && !ev.ctrlKey && !ev.metaKey && !ev.shiftKey && ev.code === 'KeyA') {
       return false;
     }
     ```

3. **Wire per-session remembered view & suggestion state in `apps/web/src/App.tsx`:**
   - **Remembered view lookup & persistence:**
     - Maintain `viewBySessionRef` (persisted in `localStorage` under `niu:viewBySession:v1`, keyed by `sessionId` with project fallback) updated whenever `switchView` (`App.tsx:2309-2324`) or `setActiveView` changes the view for the active session.
   - **Suggestion state + cooldown/backoff refs** (near toast state at `App.tsx:568-580`):
     - `adeSuggestion` state (`{ sessionId: string; view: ViewId } | null`), timer ref, `adeSuggestCooldownRef` (`Map<string, number>`), `sessionStorage` backoff state (`niu:adeSuggestState`), and `localStorage` mute flag (`niu:adeSuggestMuted`).
     - Helper `maybeSuggestAde(sessionId: string, view: ViewId)` implementing the Section 5 & Section 7 checks.
     - Helper `acceptAdeSuggestion()` that clears the pill, resets backoff, closes Quake if open, and calls `void switchView('chat')`.
   - **Tag `selectSession` call sites (`App.tsx:670-683`):**
     - Add optional second param `opts?: { source?: 'user' | 'system'; targetView?: ViewId }`.
     - Pass `{ source: 'user' }` at:
       - Spaces sidebar project click (`App.tsx:3014`)
       - Sessions sidebar click & keydown (`App.tsx:3223`, `3227`)
       - Archived sessions click (`App.tsx:3329`)
       - Restore archived session (`App.tsx:1608`)
     - Leave `{ source: 'system' }` (default) at bootstrap (`App.tsx:754`), WS delete fallback (`App.tsx:1129`), archive/delete fallbacks (`App.tsx:1600`, `1654`), new session (`App.tsx:1572`), ATTENTION NEEDED (`App.tsx:3104`), and Git badge (`App.tsx:3258`).
     - Inside `selectSession`, resolve `nextView` from remembered views (unless `targetView` is forced), apply `setActiveView(nextView)`, and if `opts?.source === 'user' && nextView !== 'chat'`, call `maybeSuggestAde(sid, nextView)`.
   - **Toolbar return (Trigger B):** in the nav button `onClick` (the `setActiveNav(item.id)` call for the item list containing Workspace, about `App.tsx:2525` before the current uncommitted edits), before changing nav: if `item.id === 'workspace' && activeNav !== 'workspace' && activeView !== 'chat'`, call `maybeSuggestAde(activeSessionId, activeView, { source: 'nav' })`. The `'nav'` source skips cooldown and backoff, and `suggestion.sessionId` may be empty.
   - **Global `Alt+>` capture handler (`App.tsx:829-894`):**
     - Add a branch before `Escape` (`App.tsx:879`) matching `e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.code === 'KeyA'`.
     - Guard: `!quakeModalBlockedRef.current`, `activeNav === 'workspace'`, and `!(isEditableEventTarget(e.target) && !(e.target instanceof HTMLElement && e.target.closest('.xterm')))`.
     - Call `e.preventDefault(); e.stopPropagation();` and on `!e.repeat`, invoke `acceptAdeSuggestion()`.
   - **Implicit clear effect:**
     - Clear `adeSuggestion` whenever `activeView === 'chat'`, `activeNav !== 'workspace'`, `quakeOpen`, or `quakeModalBlockedRef.current` becomes `true`.
   - **Mount `<AdeSuggestionPill>` inside `<main>` (`App.tsx:3780-3791`):**
     - Render right beside `<ToastStack>` inside `<main>` so it shares `<main>`'s positioning context and sits cleanly at `bottom-3 right-4` (below `ToastStack` at `bottom-14 right-8`).
   - **Discoverability updates:**
     - Update `VIEW_TABS[0].title` (`App.tsx:97`) to `'ADE — Agentic Development Environment (Alt+A)'` and add `aria-keyshortcuts={id === 'chat' ? 'Alt+A' : undefined}` to the tab button (`App.tsx:4212-4226`).
     - Update `/view ade` description in `allPaletteCommands` (`App.tsx:2395-2403`) to mention `(Alt+A)`.

4. **Verification (once implemented):**
   - Run `npm run typecheck`.
   - Manually verify `Alt+>` switches to ADE while focus is inside: (a) `TuiView` xterm pane, (b) `tmux` xterm pane, (c) `DiffView`, (d) `GitVcsPluginPane`, (e) `LiveBrowserPreviewPane` — and does **not** emit `\x1ba` into the PTY or hijack typing inside a `<textarea>`/`<input>`.
   - Verify no PTY `resize` storm occurs when the pill appears/dismisses, and verify cooldown/backoff + mobile viewport layout.
