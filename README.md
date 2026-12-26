# niu-heimar

Self-hosted Multi-LLM Agentic IDE built on **`herdr-core` (`hc`)**, Fastify, SQLite, and React (One Dark Pro).

## Core Capabilities

- **Herdr TUI Multi-Agent Spawning (`hc`)**: Real interactive PTYs for Claude Code Pro, Antigravity CLI, OpenCode, and Ollama with OSC 7501 status detection (`working` / `blocked` / `done`), `hc run --bg`, `hc send`, and `hc ls`.
- **Worktree by Default**: Sessions start in isolated git worktree branches (`wt/<session>-<slug>`), toggleable in Settings.
- **3 Workspace Domains**: `WORK` (corporate GitLab, strict privacy, personal MCPs locked), `PERSONAL` (GitHub), and `EXTRAS` across the local Hub host and `SSH Remote` (Hub-Auth SSH ControlMaster).
- **Default Agent Routing (`config/routing.json`)**:
  - `ui-design` -> Gemini (`gemini-2.5-pro`)
  - `system-design` -> Claude (`opus`)
  - `implementer` -> Claude (`sonnet` for low/medium, `opus` for high)
  - `reviewer` & `tester` -> OpenCode (`default`)
  - `explorer` -> Ollama (`qwen2.5-coder:32b`)
  - `research` (projectless) -> Gemini (`gemini-4-hydrogen`), auto-deleted after 7 days unless archived
- **Notes and Proposals Vault**: Markdown notes with `[[wikilinks]]`, backlinks, revision diffs, and proposal approval gates. See [vault folders](docs/VAULT-FOLDERS.md).
- **Installable Skills**: `/slug` triggers in chat, 4-step Creation Wizard, Hub guard & static review verification, and usage statistics.
- **Plugins**: Add a sandboxed plugin on the Plugins page from an HTTPS `.tgz` link or a folder on the hub machine, review what it asks for, then enable it, without rebuilding 9hub. AnnotateImg is built in. See `docs/PLUGIN_SPEC.md` for what is implemented and tested.
- **Command Palette (`Ctrl+Space`)**: Switch views (`/view chat`, `/view terminal`, `/view diff`, `/view git`, `/view tmux`, `/view proposals`, `/skills`, `/research`) or annotate a screenshot (`/annotate`) while leaving `/` free for skills and terminal paths.
- **Screenshot annotation**: In an active session outside Research, press `Alt+A` and paste, drop, or choose an image. Click for a pin or drag for a box, add comments, choose a live agent, and press `Ctrl+Enter`. You can also choose **Annotate** on an image in a lead or worker prompt. Sending removes that image and keeps your draft.

## Quick Start & Onboarding on the Hub Host

Run the backend system doctor & onboarding script (automatically scaffolds missing `.env` / `config/*.json` files, tightens `.env` permissions, creates state/vault directories, installs missing required dependencies, and guides you through any remaining settings):

    npm run onboard

For ongoing diagnostics and safe auto-remediation:

    npm run healthcheck          # Diagnose, auto-fix safe issues, and show steps needing your input
    npm run healthcheck -- --check  # Read-only diagnostics (no changes)

Start the Hub & Web UI:

    npm run dev

Open `http://127.0.0.1:5173`.
