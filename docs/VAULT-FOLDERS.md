# Vault folders

```
<DOMAIN>/
  Notes/                      notes with no project, or written by you
  Proposals/                  inbox for new proposals
  Wiki/Projects/<project>/
    notes/                    agent-written project notes
    proposals/                project proposals
    specs/ decisions/ modules/ gotchas/ and the root pages (wiki, managed by the hub)
  Archive/                    mirrors the folders above
```

## What the hub files

A proposal with a known project goes to `Wiki/Projects/<project>/proposals/`.

Another note goes to `Wiki/Projects/<project>/notes/` when all of these are true:

- It names a project that is configured in the same domain.
- An agent wrote it: its `author` is not `kaiserdrake` (you), `wiki-curator` or `automation`.
  A file without an `author` gets `agent`, so such a note also needs a `session_id` or a session
  that created it.
- It is in `Notes/` (or `Archive/Notes/`) and has never been anywhere else.

The hub files a note when it is written or changed. A restart moves no existing notes.

If the name is taken, the file gets a number, as in `name (1).md`. Note ids do not change, so
`[[links]]` keep working.

## Relative links

When a note is filed, or moved in the Notes view, its relative Markdown links (`[x](./other.md)`,
`![x](Assets/x.png)`) are rewritten to keep naming the same files. Filed agent notes that link the
moved note this way are updated too. Proposals are never rewritten. Links into a moved note from
your own notes, proposals and wiki pages stay as written; the Notes view still finds a note by name.
Moving a note into or out of `Archive/` does not rewrite links.

## Archive

The app never archives notes or proposals. A note is archived only when its file is under
`Archive/`, moved there by hand or with git. Archiving a session leaves them in place. The desktop Notes view lists these in an **Archived** group, shown only when it is not
empty. They are read-only until you choose **Restore**. Deleting a session keeps its proposals.

## Notes folders

`notes/` pages are ordinary notes: you can edit, move, delete and search them, and the wiki curator
never changes them. A note you move back to `Notes/` stays there. The `notes` folder itself cannot be
renamed, because the hub files into it by name.

## Filing existing notes

Back up the vault, then on the hub machine preview the moves:

```bash
curl -sS http://127.0.0.1:8765/api/vault/migrations/project-notes > moves.json   # changes nothing
```

`moves` lists what will move and where. `blocked` lists notes that cannot move, with the reason.
Delete from `moves` every entry you do not want, then send the file back:

```bash
curl -sS -X POST -H 'Content-Type: application/json' -d @moves.json \
  http://127.0.0.1:8765/api/vault/migrations/project-notes
```

Only the entries you send are moved. If any of them no longer matches, nothing moves: preview again.
It is safe to run again. With `?sessionId=<id>` both calls cover only that session's domain.

To put a note under a different project, move it in the Notes view to that project's `notes` folder
(**Move to folder...** offers it even before it exists). The migration then leaves it there. A note's
`project_id` cannot be changed by editing the file.
