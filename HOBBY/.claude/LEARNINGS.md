# HOBBY learnings

<!-- Short dated bullets: conventions, pitfalls, deploy quirks. No secrets. -->
- 2026-12-01: On this machine `ls` is aliased with colours, so `$(ls -d ...)` captures ANSI escapes; a path built
  from it created (and got committed) a junk directory. Use `find`/globs or `command ls` in substitutions, and check
  `git status` for odd paths before `git add <dir>`. Also: the shell's `node`/`npm` functions are broken (nvm); call
  `~/.nvm/versions/node/<ver>/bin/node` directly.
- 2026-12-01: Stacked PR after its base was squash-merged: merging `origin/main` into the stacked branch conflicts
  everywhere and git's auto-merge can silently duplicate blocks (seen in `init.js`). If the squash tree equals the
  base branch tip, resolve with "ours" and verify `git diff <pre-merge-commit> HEAD` is empty before pushing.
