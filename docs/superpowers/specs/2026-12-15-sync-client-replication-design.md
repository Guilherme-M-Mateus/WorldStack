# Plan 5c.2 — Replication and asset access

This extends [desktop sessions](2026-12-15-sync-client-sessions-design.md). The desktop host supplies a keychain adapter, a window-specific slot, a platform and a world directory. Each window signs in independently.

## Client lifecycle

- Use `putOnline(session, store)` on a writable local folder. A world ID conflict triggers a new ID and a retry, up to three attempts. A successful creation records a pending binding before any documents are uploaded. An interrupted transfer resumes through `WorldSync.attach(session, store)` with the original account, origin and world ID. A lost response to the initial create request can leave an empty world on the server.
- Use `download(session, id, dir, platform)` for a new cache. The initial index comes from the server with its original Yjs history. A partial cache stays on disk for recovery. Use `makeLocalCopy` for an independent download into a fresh folder. It disconnects before assigning a new ID. After access loss the user can instead restore a local snapshot into a separate folder.
- `WorldSync.attach` returns immediately after local checks. Await `syncNow()` to request a pass. Inspect `state`, `error`, `pending` (active documents awaiting sync), `missingAssets` and `canWrite(name)` in the UI. Keep the editor read-only where access is denied. Direct Yjs references remain mutable, so the server always enforces permissions. Closing the store or session stops its attachments. Call `stop()` to detach explicitly.
- Each session multiplexes providers over one WebSocket. A provider holds a replica populated from SQLite. Successful local writes feed the replica, including writes retried after storage errors. Incoming updates feed the open document or its SQLite log. The public index and open entities stay live. The client visits closed and role-specific documents sequentially on each background pass, every 30 seconds when idle. This bounds memory but makes large worlds slower. Local changes prompt an earlier pass. Failed passes back off to 30 seconds.
- The server's sync manifest returns the current role and accessible ancillary document names. The public and GM indexes determine which entity documents to replicate. The server independently checks each provider. Removed members retain their local data in read-only mode. A rejected update stops the whole affected world and records a rejection marker so a restart cannot repeat it. Show the reported reason as plain text and offer recovery from a separate copy.

## Asset policy

Assets use authenticated `/api/worlds/:id/assets` routes. SQLite migration 3 stores one immutable blob per world and SHA-256, with cascading deletion. PUT uses an octet-stream body and an alphanumeric extension of up to eight characters. Each file is limited to 16 MiB. Keep the JSON API's 64 KiB limit separate. The receiver verifies the hash in both directions. The desktop skips hashes it already has and retries missing files on later passes.

Owners and GMs can list, upload and download the entire world library. Players and viewers can fetch an image by hash with an entity ID. The server checks the current public index and the referenced entity's typed image fields, including dated values. GM-only fields and arbitrary text grant no access. A player editing an owned character cannot introduce a new image hash. Future rich-text images and individual reveals need explicit reference rules once those schemas exist. Changing access cannot erase files already downloaded.

## Verification

The integration suite uses temporary stores, real HTTP and WebSocket connections, multiple windows, interrupted transfers, missing and corrupt files, membership changes and server rejection. Packaging must allow binary PUT up to the application limit and WebSocket upgrades. Native keychain storage, status banners and editor controls belong to the desktop plan.
