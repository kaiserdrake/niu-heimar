# Vault sync through a private GitHub repository

The vault on Midgard is the live copy. The hub syncs it both ways with a private repository, which also
keeps history. Notes can be edited in the vault directly or in a clone elsewhere.

`PERSONAL`, `WORK` and `EXTRAS` all sync. WORK notes are stored **readable** on your personal GitHub
account, and history keeps deleted text.

Sync is off until you set it up. It needs Linux, git 2.43 or newer and the OpenSSH client (`npm run doctor`).

## Setup

### 1. Create the repository

On GitHub, create a new **private** repository, for example `vault`. Leave it empty.

### 2. Check that this machine can reach it

The hub signs in the way the skills sync does, with your own SSH keys, SSH agent, `~/.ssh/config`,
`known_hosts` and git credential helper. There is no key to create for it. On Midgard, as the user
that runs the hub:

```bash
git ls-remote git@github.com:<account>/<repo>.git
```

It must succeed without asking for anything. A key with a passphrase needs an agent that the hub can see.

### 3. Back up the vault, then enable

```bash
tar -czf ~/vault-backup-$(date +%F).tar.gz -C ~/WORKSPACE .vault
```

In **Settings → Git Integration → Vault Sync**, set the repository URL to
`git@github.com:<account>/<repo>.git`, turn on **Enable vault sync** and choose **Save & Sync**. It takes effect at once, and the same card shows the result. Saving
needs a paired browser; with `NIU_PAIRING_MODE=off`, edit the file instead.

Saving a different repository or branch starts a new history there, without earlier versions of your
notes. Files that differ from what is already there get a conflict copy. Editing the file instead keeps
the history, deleted text included, and pushes it to the new place.

The settings are kept in `config/vault-sync.json`. You can edit that file instead and restart the hub;
`gitDir` can only be set there.

The address must be SSH (`user@host:path` or `ssh://host/path`) or HTTPS without a password or token,
on another machine. Local paths and loopback hosts are refused, and a refused value is not shown in
Settings. Do not point it at this machine under another name: a repository here runs its own hooks as
your user. `gitDir` must be outside the vault.

## Clone and edit with vim

On another computer, with your own GitHub account or key:

```bash
git clone git@github.com:<account>/<repo>.git vault
cd vault
vim PERSONAL/Notes/example.md
git add -A
git commit -m 'edit example'
git pull --rebase
git push
```

The hub pulls the change in within about a minute. Swap files are not synced by the hub; add them to
your clone's `.git/info/exclude` so you do not commit them (`*.sw?`, `*~`).

## When it syncs

- Changes on Midgard are pushed once the vault has been quiet for `settleMinutes` (3), or after 30
  minutes of constant writing.
- The remote is checked every `remoteCheckSeconds` (60).
- **Sync now** does both at once.

## How changes are combined

| Case | Result |
| --- | --- |
| Different parts of a note edited | Normal merge |
| Same text edited on both sides | Midgard's text stays; the other is saved as `name.conflict-<date>-<sha>.md` |
| Edit on one side, delete on the other | The edited file is kept and flagged |
| `status`, `version`, `updated_at` changed in a clone | The hub's values win, so a push cannot approve a proposal |
| A new file claiming `status: approved` | Arrives as `review` |
| A file on one side, a folder of the same name on the other | Midgard's stays; the other is renamed to `name.conflict-<date>-<sha>` |

A conflict flag clears when you delete every conflict copy of the note, in the vault or in a clone. A
kept edit-versus-delete flag clears when you change the note's text or remove the file. Both also clear
while offline or with sync turned off. A flag left over from LiveSync clears when no conflict copy of
that note is left. Long names are shortened to fit the conflict suffix.

A pull is applied completely or not at all. Files it replaces are first moved into the domain's
`.trash/`. If a program was still writing to one, its text comes back within ten minutes as
`name.conflict-late-<hash>.md`.

Renames are treated as a delete and an add. Editing a note that the other side renamed keeps the
edited file under its old name and flags it.

## Held deletes

If a pull would delete more than 5 notes, or more than 20% of a domain's notes, nothing is pulled or
pushed. **Settings → Git Integration** lists the notes. This also happens when you move or rename that many
in a clone. Moves made on Midgard, such as [filing project notes](VAULT-FOLDERS.md), are not held.

- **Confirm deletes** moves them to the vault trash.
- To keep them, restore them in your clone (`git revert <commit>`) and push.

While browser pairing is on (`NIU_PAIRING_MODE` `all` or `remote`), confirming needs a paired browser.

**Limits of this check.** With `NIU_PAIRING_MODE=off`, the hub cannot tell you from a program on this
machine, so anything that can reach the hub can confirm. In every mode, a program running as your own
user can create a pairing code, or change the vault and the sync state directly. The hold protects
against surprising pulls and careless automation, not against a hostile process on this machine.

## What is not mirrored

- Anything outside `PERSONAL`, `WORK` and `EXTRAS` stays in the repository only.
- Dot files and folders (including `.trash/`), swap and temporary files.
- Symlinks, submodules, hard-linked files and files over 25 MiB.

An oversized or linked file is left alone on whichever side holds it, and changes from the other side
are not applied over it. If such a file in the vault later becomes syncable (for example it shrinks),
Midgard's version is pushed over the repository's; the other version stays in history.

## History and recovery

Every version is in the repository: `git log --follow -- PERSONAL/Notes/example.md`. To bring one back,
restore it in your clone, commit and push.

The hub never force pushes, and it pushes its own history back if the remote is rewritten. To purge
something from history: stop the hub, delete its `vault.git` (see below), rewrite the repository, then
remove the text from the vault before starting the hub again.

## Turn it off or start again

Turn off **Enable vault sync** in Settings and save. Keep
`vault.git` until open conflict flags are cleared: the hub needs it to tell when they are.

The hub keeps its own bare repository in `~/.local/state/niu-heimar/vault.git`. Deleting it is safe
while the hub is stopped, but the next sync has no common history: every file that differs from the
remote gets a conflict copy, files deleted on one side come back, and old conflict flags no longer clear
on their own.
