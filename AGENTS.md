# AGENTS.md — Self-Hosting Rules for `niu-heimar`

When developing `niu-heimar` inside itself, follow these rules so deployments stay automated and reproducible:

1. **Declarative Dependencies (`config/dependencies.json`)**:
   - Whenever you introduce a new external CLI tool, system package, runtime requirement, or MCP binary, **you MUST add or update its entry in `config/dependencies.json`** (including `checkCmd`, `install`, optional `update`, and `authHint`).
   - Whenever you add a new `config/*.example.json` file, register it under `configTemplates` in `config/dependencies.json` so `scripts/setup-deps.sh` scaffolds it automatically on fresh deployments.
   - Never hardcode one-off manual installation commands only in Markdown docs; `scripts/setup-deps.sh` and `/api/deps/*` are the canonical deployment path.

2. **Security & Privacy Guards**:
   - Never commit `.env`, API keys, tokens, or `config/workspaces.json` / `config/mcps.json` overrides.
   - Keep `WORK` domain isolation intact: personal MCPs (`github`, `notebooklm-mcp`) and `gh` CLI must remain blocked in `WORK`.

3. **Verification**:
   - Do not run the test harness (tests, `npm run typecheck`, build loops) after every change.
   - When `/git-stage` is requested, first suggest running it, and run it before staging if the user agrees: `npm run typecheck` (and `npm run doctor` if `config/dependencies.json` changed).
