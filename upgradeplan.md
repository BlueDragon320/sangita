# Sangita upgrade plan

Deliver the reliability fixes in the server and web repository, then ship playlist naming and search improvements to both the web and native Android apps. Each phase below can be reviewed and tested independently.

## 1. Keep session tokens out of logs and make expiry configurable

- Set an explicit Gunicorn access-log format in `Dockerfile` that records the method, path, status, and duration. Omit query strings, authorization headers, and referrers. Keep the existing Nginx path-only logging. Verify both layers with a disposable marker in a local container request and check that neither log contains it.
- Pass `TOKEN_TTL` through the backend environment in `docker-compose.yml`, document seconds in `.env.example`, and retain the 30-day default (2,592,000 seconds). Validate positive integer values with a clear startup error for invalid settings.
- **Acceptance:** In an isolated Compose run, a newly issued session gets the configured expiry. With the setting omitted it gets 30 days. Streaming and cover requests still work.

## 2. Make a verified backup mean it can be restored

- In `scripts/backup.sh`, fail if the expected database is missing. Use SQLite’s online backup facility or the existing `VACUUM INTO`. If the CLI is unavailable, use Python’s SQLite backup API or stop with an actionable error. Copying live database and WAL files separately cannot guarantee a consistent snapshot.
- Require the integrity check on the snapshot to return exactly `ok`. Stage output in a temporary directory, and publish the completed backup and print `VERIFIED` only after all checks pass.
- **Acceptance:** Extend `scripts/test_backup_restore.sh` to restore into an empty temporary directory and check known playlist and listening records. Cover active WAL writes, a missing source, a corrupt snapshot, and the no-CLI path. A failed run must exit nonzero and leave no completed backup.

## 3. Isolate web accounts during sign-out and sign-in

- In `frontend/src/App.jsx`, reset account-specific state as one operation, including the current playlist, favorites, listening history, library metadata, search results, queue, and device session. Keep device preferences such as theme.
- Cancel outstanding account requests on logout or token change. Guard late success, failure, and loading callbacks so an old response cannot populate the next account or sign it out.
- **Acceptance:** Sign out of account A while its library and stats requests are pending, then sign in to account B with an empty library. Deliver A’s responses late, including a 401. B stays signed in and sees only B’s data.

## 4. Make device transfers reliable and restore sync test coverage

- First repair the Socket.IO test double in `frontend/src/test/useDeviceSync.test.jsx` to model manager reconnect events separately from socket events. Run the seven previously failing tests through their assertions and investigate any remaining failures.
- In `sync-server/server.js`, validate the target’s current registration and live connection before changing playback ownership. Return a failure the requesting client can display if the device has gone offline. Handle an unsuccessful handoff in the web and Android clients without leaving the sender paused or showing a successful transfer.
- **Acceptance:** Disconnect the target after opening the device picker, then request the transfer. The original device retains playback and the user gets a retryable message. Verify successful transfers in both directions, reconnects, and compatibility with existing clients.

## 5. Show the actual playlist name when saving

- Trace the bookmark and private-copy flows separately. The web has a generic save confirmation and a copy fallback named `Saved Playlist`. Android playlist details also use a generic success message. Check Discover, playlist details, the web sidebar, and Android Library from the user’s normal entry points.
- Resolve the display title from the playlist record by stable ID. Prefer a nonblank display title, then the legacy name. If necessary, fetch details before creating a copy. Preserve user spelling, punctuation, and non-Latin scripts. If no name can be recovered, explain the failure before creating a generically named copy.
- Saving **Road Trip** should show **Saved “Road Trip” to your library**, and the library row should read **Road Trip** after refresh or relaunch. Where a copy has a collision suffix, display the actual persisted copy name. Show success only after the save succeeds, or mark an Android offline operation as pending until confirmed.
- **Acceptance:** Check both platforms with bookmarks, copies, duplicate titles belonging to different owners, legacy name-only records, and failed saves. For older saved entries, recover a source title only when a reliable ID exists. Preserve user-renamed copies.

## 6. Improve search across web and Android

- **Match what the user meant.** Web global search and Discover, and Android Discover, currently use loose letter matching. The web sidebar and Android Library have separate filters. Define one ranking specification and a small shared set of examples for JavaScript and Kotlin. Rank exact titles or names first, then word prefixes, then ordered token matches, with artist, album, and playlist metadata as secondary signals. Remove arbitrary letter rearrangement as a match by itself.
- **Keep each search scoped.** Global search and Discover should find authorized catalog songs, artists, and playlists even for someone with an empty library. Library and sidebar searches should return the user’s own or saved items. Android offline search should use locally available records and make download availability clear.
- **Handle real music names.** Normalize case, Unicode equivalents, whitespace, and punctuation for matching while displaying the original names. Preserve meaningful marks in scripts such as Kannada. Deduplicate tracks by stable ID or canonical path and playlists by ID so two playlists with the same title remain distinguishable. Use a deterministic tie-breaker.
- **Keep typing responsive.** Precompute normalized fields when catalog data changes, reuse them across keystrokes, and avoid repeated full scans for each result group. On Android, move expensive filtering off the UI thread and discard stale results. Measure latency on a representative large library before deciding whether server-side indexing is needed.
- **Acceptance:** Use the same fixtures for both clients. Include an exact playlist title, an artist plus partial song title, punctuation and accent variants, Kannada titles, unrelated anagrams, duplicate titles, and an empty query. Verify the same ordering for equivalent catalogs, correct play/open actions, no private results from another account, and no stale results after rapid typing or clearing. Compare typing latency before and after on the web and Android performance build.

## Delivery and verification

Ship the server, logging, and backup fixes first. Verify backup restoration in a disposable directory before using the new script on production data. Land the session and transfer changes next, then playlist naming before search so search results use the corrected titles. Run the relevant backend, sync-server, frontend, and Android unit suites. Finish with a web browser and the Android performance build on a phone, using the same catalog for the search and playlist checks.
