# Midgard LiveSync

One Obsidian vault contains PERSONAL, WORK and EXTRAS. Empty directories may be absent on other devices. The phone and server share the same encryption key across all domains. Keep hub session and MCP restrictions in force. Protect phone backups and install only trusted plugins.

## Provisioning

Use scripts/setup-deps.sh or the hub dependency panel for Docker, the pinned LiveSync CLI 1.0.56 image and the systemd user manager. The scaffolded config/livesync.json selects the vault, private CLI data directory and loopback hub port. Check those paths before starting. The wrapper installs config/livesync.ignore as .livesync/ignore in the vault. Keep hidden file sync off.

Close Obsidian and pause writers. Stop the hub, preserve the vault, SQLite state and both CouchDB databases, then compare the migration preview with the stopped snapshot. Keep the backups on Midgard. The hub has no CouchDB client. Never set COUCHDB_* for it; LiveSync is the only sync path.

Create ordinary CouchDB users niu-midgard and niu-iphone with distinct random passwords and no roles. Set obsidian-vault members to those names and the _admin role. Verify that both accounts get 403 on other private databases. A rebuild replaces database security, so reapply and verify membership immediately afterward.

Keep ~/.config/niu-livesync and its data directory private (0700). Store data/settings.json and phone.json at 0600. Set couchDB_URI to the HTTPS origin, couchDB_DBNAME to obsidian-vault, couchDB_USER and couchDB_PASSWORD per device, and a shared high-entropy passphrase. Use encrypt, usePathObfuscation and isConfigured true, E2EEAlgorithm "v2", pathNormalizationVersion 1, idDerivationVersion 0, encryptInternalMetadata false, acceptUnencryptedContent false, syncInternalFiles false and usePluginSync false. Set liveSync true only for the daemon initially. Keep credentials outside the repository and out of command arguments.

For initial conversion only, use an isolated copy of the verified vault and separate temporary administrator settings for rebuild --force. Never run rebuild as a recovery or restart step. Mount the private CLI state as /data and the selected vault as /vault with --settings /data/settings.json --vault /vault. Use fetch --force with fresh ordinary-user state and an empty temporary vault. Compare every path, full file hash and parsed body hash with the migrated files and manifest. Check CouchDB conflicts separately because fetch can skip conflicted notes. Seed the daemon data directory with the verified niu-midgard state.

## Run and monitor

From the repository root, install the unit using the current Node executable. Repeat after moving Node.

```sh
mkdir -p ~/.config/systemd/user
sed "s|/usr/bin/env node|$(command -v node)|" config/niu-livesync.service > ~/.config/systemd/user/niu-livesync.service
systemctl --user daemon-reload
systemctl --user enable --now niu-livesync.service
systemctl --user status niu-livesync.service
```

The wrapper posts to /api/vault/livesync every 25 seconds. The Notes tree shows daemon readiness for each domain. A heartbeat expires after 90 seconds. It indicates process readiness only. Check remote changes independently for replication errors and conflicts. Preserve both revisions with cat-rev before resolving conflicts. Wait for file writes to settle before comparing attachments.

## Connect Obsidian-Vault on the iPhone

1. Turn on airplane mode and turn off Wi-Fi. With Obsidian closed, copy the whole Obsidian-Vault folder outside Obsidian. Verify the notes, attachments and hidden .obsidian folder. Use a connected computer if Files hides that folder. Keep Niu-Vault closed.
2. Still offline, open Obsidian-Vault, disable Self-hosted LiveSync and force-quit Obsidian. Move all contents, including hidden plugin state, to separate private storage. Keep the empty Obsidian-Vault folder. Stop if you cannot verify the backup and empty folder.
3. Reconnect. Open Obsidian-Vault and install and enable Self-hosted LiveSync under Settings → Community plugins → Browse. The tested version is 1.0.56. Keep the vault active. Display setup-qr.png privately on Midgard and scan with the iPhone Camera. Tap the Obsidian link. Alternatively choose Connect with Setup URI and paste setup-uri.txt privately. Enter the 16-character setup-passphrase.txt value. The encryption key is already inside the encrypted URI.
4. Choose Proceed with Setup URI. Check the database is obsidian-vault, the account is niu-iphone, encryption is V2 and Path Obfuscation is on. Leave hidden file sync, plugin sync and continuous sync off. Stop on any mismatch.
5. Choose Fetch from Remote / Fetch everything from the remote, then Restart and Fetch Data. For settings differences choose Overwrite Local only. Cancel any request to merge, initialize, rebuild or overwrite the server. Keep Obsidian foregrounded until the fetch finishes.
6. Under Settings → Files and links set Default location for new notes to In the folder specified below → PERSONAL/Notes. Set Default location for new attachments to In subfolder under current folder → Assets. Turn off Automatically update internal links.
7. Check PERSONAL and WORK and open PERSONAL/Proposals/obsidian-compatible-notes-schema.md read-only. EXTRAS is empty and may be absent. Enable continuous LiveSync only after the fetch finishes.
8. Coordinate with t92 using a disposable PERSONAL note. Verify the first edit reaches Midgard. If it stalls, tap Replicate now once and report whether it was needed. Verify a Midgard edit returns automatically. Attach a disposable photo and check it lands in Assets beside the note on both devices. Delete the test note after receipt and confirm it stays gone after restart. Report results without secrets.

Keep the setup files private. Clear the phone clipboard after import. The encrypted URI remains usable with its passphrase. The temporary directory may disappear on reboot.

## Rollback

For rollback, disconnect the phone, stop niu-livesync.service and the hub, preserve new edits separately, restore the matching vault and SQLite snapshot with no stale WAL files, and restore the previous hub configuration and build. The legacy niu-vault database was deleted on 16 December 2026 (phase 7). To roll back past that point, restore it from the backup's niu-vault.json along with the vault and SQLite snapshot, and restore the previous hub build, since the current hub drops the couch_* columns on start. Keep all backups until separately authorized cleanup.

## Midgard and iPhone verification, 16 December 2026

The user confirmed the production phone fetch and vault visibility. The phone checks passed after manual intervention. Separate on-phone confirmation of the WORK folder and opening the approved schema proposal was not recorded. Two clean CLI fetches using the daemon and phone accounts matched all 13 original notes (8 PERSONAL, 5 WORK) by full-file SHA-256 and original body hash, including the approved schema proposal. EXTRAS was empty.

| Check | Observed result |
| --- | --- |
| First phone upload | Sync Mode was already LiveSync. The 12-byte test note at the vault root did not arrive during observation. One manual Replicate now delivered it, as in the spike. The cause remains unknown. |
| Phone move | Moving the note into PERSONAL/Notes removed the root file and preserved its ID. The hub wrote the PERSONAL header after 60 quiet seconds. |
| Midgard edit | The phone displayed both markers automatically. |
| Phone photo | The embedded image arrived automatically under PERSONAL/Notes/Assets. The 2,563,458-byte JPEG fully decoded at 4032 × 3024. |
| Phone delete | The deletion replicated automatically but conflicted with a hub header update. Both revision-7 branches shared a revision-6 parent. The retained branch changed version and timestamp only. The deletion required manual resolution on the server and daemon. |
| Daemon restart | The disposable note stayed absent. Its hub row was soft-deleted, zero deletions were paused, the photo hash was unchanged, all 13 original files matched, and all three domain heartbeats returned. No note conflicts remained. The separate pre-existing versioninfo conflict was left untouched. |
| iPhone restart | The user confirmed SyncCheck-814628 stayed absent and the Assets photo was still present. |

The first note was created at the vault root despite the intended PERSONAL/Notes destination. Confirm the new-note default and selected folder when creating notes. The root placement alone does not establish why the first upload stalled.

The authenticated change feed streamed through OpenResty for 73 seconds with five-second heartbeats. The iOS origin passed CORS preflight. These observations cannot rule out intermittent phone connectivity issues. If uploads stall, check that Suspend file watching and Suspend database reflecting are off. Check Batch database updates in LiveSync mode and Maximum file size. Sync on Save is an event-mode setting hidden during continuous LiveSync in the tested build.

At 14:09:08 JST the hub wrote version 3 after its quiet period. The phone deleted from the same parent before incorporating that header. The shared parent proves concurrent revisions, though the exact phone deletion time is unknown. The daemon left the stale file in place. Both branches were saved privately before resolving to the phone deletion. The stale file was moved into evidence and the hub soft-deleted its row at 14:12:23 JST. The stopped daemon database was backed up before resolving its stale local branch offline.

The delete test required intervention. A future change should defer nonessential version and timestamp writes when a phone edit is the only change, preserve urgent status corrections, and cancel stale queued repairs on pending deletions or conflicts. Recheck the disk hash and any available remote deletion signal immediately before repair. A disk check alone cannot detect an offline phone deletion. Test with a delayed offline deletion from the same parent revision. No such change was deployed in this test.

### Cleanup after confirmation

- t92 confirmed shredding setup-qr.png, setup-uri.txt and setup-passphrase.txt from the private temporary setup directory on Midgard. Overwriting does not guarantee erasure on tmpfs, flash or copy-on-write storage.
- Clear phone and desktop clipboards and any clipboard history or saved copies of the setup material.
- Keep the offline phone backup, all ~/niu-backup-* snapshots and conflict evidence. Keep the test photo until separately authorized. 
### Phase 7 purge, 16 December 2026

- Deleted the CouchDB database niu-vault (8 documents) after verifying both backups, 13 live notes plus the test photo in obsidian-vault, no note conflicts, an active niu-livesync daemon and three running domains. obsidian-vault and other databases were untouched.
- Removed the hub's CouchDB bridge (couchdb.ts, /api/vault/sync, the sync field of /api/vault/notes, couchVault in /api/health and the COUCHDB_* variables). The hub drops vault_notes.couch_rev and couch_sha once on its next start. Old revisions keep the source label couch.
- Delete the ~/niu-backup-* snapshots only after two weeks without sync errors. They contain WORK notes and must stay on Midgard.
