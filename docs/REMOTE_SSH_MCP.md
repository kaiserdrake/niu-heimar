# Remote SSH Workspace MCP (Option B) — Design Note

## Goal
Run all AI CLIs (`claude`, `agy`, `opencode`, `codex`) centrally on **the Hub host** (single place for auth, quotas, routing, and config) while executing builds, compilers, Yocto, and file operations directly on remote SSH machines (e.g. **SSH Remote**) **without** SSHFS latency or local repo mirroring.

## Architecture
- **AI CLIs stay on the Hub host:** `herdr-core` spawns all provider CLIs locally on the Hub machine.
- **Pooled SSH Transport:** Reuse `WorkspaceService`'s existing `ControlMaster=auto` / `ControlPersist=10m` SSH sockets (`~/.local/state/niu-heimar-ide/ssh/cm-*`) so tool calls have minimal round-trip overhead.
- **Remote Workspace MCP Server (`niu-remote-ssh`):**
  - Lightweight stdio/HTTP MCP server hosted by `niu-heimar` Hub (or spawned per SSH session), scoped to the session's `sshAlias` and remote `worktree_path` / `project.path`.
  - Exposes remote tools:
    - `remote_read` — read file / line range on remote host
    - `remote_edit` / `remote_write` — atomic patch/write on remote host
    - `remote_grep` / `remote_find` — run `rg` / `find` natively on remote host
    - `remote_bash` — run builds, compilers, Yocto, and tests natively on remote host (subject to `checkCommandGuard`)
    - `remote_git_status` / `remote_git_diff` — inspect remote worktree state
- **Session Context Injection:**
  - When a session targets a `project.type === 'ssh'` project, `niu-heimar` attaches the `niu-remote-ssh` MCP config and injects a short session preamble instructing the agent to use `remote_*` tools for all file/build operations on that host rather than local Hub paths.

## Tradeoffs & Considerations
- **Pros:** Zero disk usage on the Hub host, zero sync drift (especially important for large Yocto trees), no AI CLIs or credentials required on SSH Remote, native compiler/Yocto performance on SSH Remote.
- **Watchouts:** Ensure `remote_read` / `remote_grep` truncate large outputs cleanly; support streaming or long timeouts for Yocto/C++ builds (`remote_bash`); enforce workspace path boundaries so remote tools stay scoped to the project/worktree.
