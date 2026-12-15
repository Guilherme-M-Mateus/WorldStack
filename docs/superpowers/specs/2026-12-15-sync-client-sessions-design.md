# Plan 5c.1 — Desktop sync sessions

Approved direction, 2026-12-15. This refines foundation §4. The first deliverable is the session layer of `packages/sync-client`. Document replication, world transfers and asset routes follow separately.

## Ownership and persistence

Each desktop window signs in independently to each server. All worlds in that window on the same server share one session and, in the document sync phase, one multiplexed WebSocket. Two windows on the same account use different tokens and sockets. This costs a server session per window and keeps windows independent of a central broker.

The desktop host supplies a keychain adapter and assigns each sign-in a distinct opaque slot scoped to the server origin. Only one live window may own a slot. Restore a slot only when resuming its window. Opening another window requires another sign-in. Persist the user ID, access token, access expiry and refresh token together in one atomic keychain record. Never store credentials in world folders or logs. Tests use an in-memory adapter until the Tauri shell exists.

Login and registration validate the response before saving. Registration can also return `joined: { worldId, role }`. Keep requests on the configured origin and refuse redirects. Bind a resumed session to its original account so another account cannot upload pending changes.

## Getting an access token

HTTP requests and future provider callbacks share a single pending refresh promise per session. Use an unexpired access token when possible. A 401 can trigger one refresh and one retry. If another request already replaced the failed token, retry with the replacement. A 403 reports denied access without rotating credentials.

1. When offline, leave the keychain untouched and keep edits local. Before rotating an expired token on reconnect, check reachability with `GET /api/server`. A failed check leaves the session available for a later attempt.
2. Atomically replace the keychain record with a sign-in-required marker retaining the account ID. If this fails, send nothing. Keep the previous refresh token only in the pending operation.
3. Send `POST /api/auth/refresh` once with a bounded timeout. Validate the returned account and token pair. Persist the replacement record before releasing any waiting callers.
4. A timeout, lost response, invalid response, failed replacement write or restart with the marker requires fresh sign-in. Never replay the old refresh token. The server may already have consumed it, and reuse after 30 seconds can revoke all sessions. A crash between marking and sending can also require sign-in.

The session reports offline, signed in or sign-in required to its caller. Local saving continues in all three states. A rejected document or revoked world membership belongs to the later replication layer.

## Closing and logout

Closing a window stops its network work and preserves its slot for resume. An interrupted rotation follows the marker rule. Prevent late responses from overwriting a subsequent sign-in. Expose the existing `POST /api/auth/logout` as **Sign out everywhere**. Only report global success after server confirmation. Other windows learn of revocation through disconnected sockets or failed authentication. This slice introduces no server protocol changes.

## Acceptance checks

- Exercise login, registration with an invite, refresh and global logout against the existing server.
- Run two windows on one account. Verify distinct slots, independent refreshes and continued access after one closes.
- Race HTTP and provider token requests, including a late 401. Verify one rotation and bounded retry. Verify a 403 causes none.
- Simulate offline expiry and recovery. Verify no token is consumed until reachable.
- Interrupt rotation before dispatch, after server consumption and during keychain replacement. Reopen the slot after the grace window and verify no replay. Confirm another window remains signed in.
- Test wrong-account responses, redirects, stale completions and keychain failures. Confirm errors expose no credentials.
