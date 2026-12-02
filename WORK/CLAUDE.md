# WORK domain

Projects for work. Their remotes are on the **corporate GitLab**. Everything in
this file is committed to a personal GitHub repo, so **company-specific details belong in
`.claude/COMPANY.local.md`** (gitignored) and nowhere else.

## Rules
- Use `glab` for merge requests, issues and pipelines. Never use `gh` here.
- Never push work code, logs or data to personal GitHub, gists or public pastebins.
- Never add personal accounts, tokens or MCP servers to work projects.
- Follow each project's own CONTRIBUTING / MR template and branch naming.
- CI is `.gitlab-ci.yml`. Review its `rules:`, protected variables and runners carefully.

## Data privacy (source code must not be used for training)
- Work source code is proprietary. Use Claude Code here only on an account whose data is **not** used for model
  training: a commercial plan (Team/Enterprise/API) or a consumer account with "Help improve Claude" switched **off**.
  This is an account-level setting that no repo file can enforce. The user checks it; if it is unclear, remind
  them once per session.
- Never submit session content outside the normal API path: no `/feedback` or `/bug` transcripts, and no code,
  hostnames or customer names in WebSearch/WebFetch queries or URLs, third-party web tools or pastebins.
- Keep sensitive files (keys, signing material, credentials, customer data) in `.claude/protected-paths` so they are
  never read. Prefer `niu-local` tools (local Ollama) for broad exploration of sensitive modules.
- The domain settings `env` block disables telemetry, error reporting and the feedback commands for WORK.

## Reviewers
The two mandatory reviewers apply (see the workspace CLAUDE.md). Also check licence and
compliance where the company requires it (details in COMPANY.local.md).

@.claude/COMPANY.local.md
@.claude/LEARNINGS.md
