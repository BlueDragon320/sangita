# Sangita Platform Upgrade Plan (`upgrade.md`)

This roadmap outlines performance optimizations, architectural improvements, an upgraded Admin Analytics & Graphing suite, and a unified next-generation Search engine across both Sangita repositories:

- **Main Platform (Backend, Sync Server, Proxy, Web UI):** [BlueDragon320/sangita](https://www.google.com/search?q=https%3A%2F%2Fgithub.com%2FBlueDragon320%2Fsangita)
- **Android Client (Kotlin, Compose, Media3, Room):** [BlueDragon320/sangita-android-app](https://www.google.com/search?q=https%3A%2F%2Fgithub.com%2FBlueDragon320%2Fsangita-android-app)

It builds on top of the foundational reliability fixes already tracked in [upgradeplan.md](https://www.google.com/search?q=https%3A%2F%2Fgithub.com%2FBlueDragon320%2Fsangita%2Fblob%2Fmain%2Fupgradeplan.md) (token log redaction, SQLite online backups, web account isolation, device handoff validation, playlist display names, and the 6-tier search ranking spec).

> **Target Host & Scope Constraints**
> - **Deployment Baseline:** Linux/Docker host with 4 CPU cores, 6 GB RAM, no GPU; 1,000+ track library (~90% MP3, ~10% M4A) across Hindi, English, Punjabi, and Kannada.
> - **Explicit Exclusion:** Slow thumbnail loading caused by the 4 MB/s Wi-Fi bandwidth limit is intentionally excluded from this plan.

---

## 1. Performance & Architecture Optimization

### 1.1 Backend (`backend/app.py`, SQLite, & Gunicorn)

[backend/app.py](https://www.google.com/search?q=https%3A%2F%2Fgithub.com%2FBlueDragon320%2Fsangita%2Fblob%2Fmain%2Fbackend%2Fapp.py) is currently a 6,599-line monolith served by 2 synchronous Gunicorn workers (`--workers 2 --timeout 120`). On a 4-core / 6 GB RAM host, several hot paths block workers unnecessarily.

| Bottleneck Observed | Root Cause | Upgrade Action | Expected Impact |
| :--- | :--- | :--- | :--- |
| Slow `/api/admin/analytics` responses | Runs full synchronous `os.walk(MUSIC_DIR)` and `os.path.getsize()` on every request | Persist file size, bitrate, format, and mtime in `track_cache` during library scans; query `SUM(file_size)` from SQLite instead of walking disk | Reduces analytics latency from seconds of disk I/O to milliseconds |
| Slow artist & library listing endpoints | N+1 SQL queries (`source_folders` queried per artist in Python loops) plus synchronous `os.listdir()` per folder | Replace per-artist loops with single SQL `JOIN` / `GROUP BY` queries against `track_cache` and `source_folders`; refresh folder contents only on explicit rescan or periodic background job | Eliminates disk stalls and cuts query count from O(N) to O(1) |
| Audio streaming blocking API workers | Flask/Gunicorn sync workers (`--workers 2`) serve audio byte streams directly alongside API requests | Offload file streaming to Nginx using `X-Accel-Redirect`: Flask authenticates the token, logs playback telemetry, and returns an internal redirect header so Nginx streams the audio file directly | Frees Python workers for API, search, and admin requests under concurrent playback |
| Limited concurrency & connection overhead | 2 sync Gunicorn workers; every route manually opens and closes `conn = get_db()` | Tune Gunicorn to `--workers 3 --threads 4 --worker-class gthread` (safe within 4 cores / 6 GB RAM) and manage SQLite connections per request via `flask.g` + `teardown_appcontext` | Higher concurrent throughput without excessive RAM usage |
| Missing analytics & filter indexes | `play_events` and `user_daily_data` lack composite time-range indexes | Add composite indexes (`play_events(timestamp, username)`, `play_events(track_id, timestamp)`, `play_events(device_id, timestamp)`, `user_daily_data(date, username)`) and run `PRAGMA optimize` on shutdown/maintenance | Faster 30d/90d/all-time dashboard queries |
| Monolithic maintainability & flat-file auth | 6,599-line `backend/app.py` and JSON-file user store (`load_users()`) | Split `app.py` into Flask Blueprints (`auth`, `library`, `playlists`, `stream`, `search`, `admin`, `lyrics`) and migrate users from JSON into an indexed SQLite `users` table | Cleaner code boundaries, atomic user updates, and safer concurrent access |

### 1.2 Nginx Reverse Proxy (`nginx.conf`)

[nginx.conf](https://www.google.com/search?q=https%3A%2F%2Fgithub.com%2FBlueDragon320%2Fsangita%2Fblob%2Fmain%2Fnginx.conf) already protects session tokens via `sangita_safe` (`$uri` logging) and proxies WebSockets cleanly. Add three high-value optimizations:

1. **Internal Audio Streaming (`X-Accel-Redirect`):** Mount `./music:/app/music:ro` into the `proxy` container and add an `internal;` location (`/internal-music/`) with `sendfile on;`, `tcp_nopush on;`, and `aio threads;` so Nginx serves HTTP Range audio streams at native C speed.
2. **Response Compression:** Enable `gzip on;` (`gzip_comp_level 5;`, `gzip_min_length 1024;`) for `application/json`, `text/css`, `application/javascript`, and `image/svg+xml`. This shrinks catalog and analytics JSON payloads substantially over slower links.
3. **Immutable Asset Caching:** Serve Vite's content-hashed static files under `/assets/` with `Cache-Control: public, max-age=31536000, immutable` while keeping `index.html` at `no-cache`.

### 1.3 Sync Server (`sync-server/server.js`) & Redis

[sync-server/server.js](https://www.google.com/search?q=https%3A%2F%2Fgithub.com%2FBlueDragon320%2Fsangita%2Fblob%2Fmain%2Fsync-server%2Fserver.js) instantiates `RedisClientWrapper` (`ioredis`) and defines Redis key helpers (`sangita:device:*`, `sangita:devices:*`, `sangita:state:*`), yet the active `io.on('connection')` handlers still rely on RAM-only `inMemorySessions` and `inMemoryDevices` maps.

- **Wire Active State to Redis:** Move device registration, heartbeat TTL (`120s`), and active playback session state to `RedisClientWrapper` (keeping `MemoryRedis` only as a degraded fallback). This ensures the `redis` container in `docker-compose.yml` is actually utilized and that restarting `sync-server` does not wipe active sessions or device lists.
- **Tighten CORS:** Replace `CORS_ORIGIN=*` in `docker-compose.yml` with an explicit comma-separated allowlist from `.env` (e.g., your local LAN URL and Cloudflare Tunnel domain).
- **Emit Handoff Telemetry:** Log device transfer attempts (`TRANSFER_PLAYBACK` success vs. `TRANSFER_FAILED`) to Redis or a lightweight backend webhook so transfer reliability can be monitored in the Admin Dashboard.

### 1.4 Web Frontend (`frontend/`)

- **Code-Splitting & Monolith Refactor:** Break [AdminDashboard.jsx](https://www.google.com/search?q=https%3A%2F%2Fgithub.com%2FBlueDragon320%2Fsangita%2Fblob%2Fmain%2Ffrontend%2Fsrc%2Fcomponents%2FAdminDashboard.jsx) (5,504 lines) into modular tab components (`OverviewTab`, `AnalyticsTab`, `LibraryHealthTab`, `UsersTab`, `SearchAnalyticsTab`, `SystemHealthTab`) and split [DiscoverView.jsx](https://www.google.com/search?q=https%3A%2F%2Fgithub.com%2FBlueDragon320%2Fsangita%2Fblob%2Fmain%2Ffrontend%2Fsrc%2Fcomponents%2FDiscoverView.jsx) (1,542 lines). Load the entire Admin Dashboard via `React.lazy()` + `Suspense` so standard listeners never download admin or charting bundles.
- **Client Data Caching:** Add `@tanstack/react-query` (or a lightweight stale-while-revalidate fetch cache) so navigating between Home, Discover, Artist Detail, and Admin tabs reuses cached responses instead of re-fetching full payloads every time.
- **List Virtualization:** Use `@tanstack/react-virtual` for 1,000+ track tables, search results, and admin telemetry history tables to keep DOM node count small and scrolling smooth.

### 1.5 Android App (`sangita-android-app`)

- **Enable Release Shrinking (R8):** In `app/build.gradle.kts`, switch `isMinifyEnabled = true` and `isShrinkResources = true` for the `release` buildType (adding keep rules for `kotlinx.serialization`, Retrofit DTOs, Room entities, Media3, and Socket.IO). This reduces APK size, memory footprint, and cold-start time.
- **Catalog Delta Sync & V2 Consolidation:** [SangitaApiService.kt](https://www.google.com/search?q=https%3A%2F%2Fgithub.com%2FBlueDragon320%2Fsangita-android-app%2Fblob%2Fmain%2Fapp%2Fsrc%2Fmain%2Fjava%2Fcom%2Fsangita%2Fapp%2Fdata%2Fremote%2Fapi%2FSangitaApiService.kt) currently mixes legacy endpoints (`/api/playlists`, `/api/tracks`, `/api/durations`, `/api/track-metadata`) with `/api/v2/*`. Standardize on `/api/v2/*` and support an `ETag` / `catalog_version` check so the app only pulls changed tracks into [SangitaDatabase.kt](https://www.google.com/search?q=https%3A%2F%2Fgithub.com%2FBlueDragon320%2Fsangita-android-app%2Fblob%2Fmain%2Fapp%2Fsrc%2Fmain%2Fjava%2Fcom%2Fsangita%2Fapp%2Fdata%2Flocal%2Fdatabase%2FSangitaDatabase.kt) rather than re-syncing the full 1,000+ catalog on every launch.
- **Richer Offline Telemetry Batching:** [PlaybackController.kt](https://www.google.com/search?q=https%3A%2F%2Fgithub.com%2FBlueDragon320%2Fsangita-android-app%2Fblob%2Fmain%2Fapp%2Fsrc%2Fmain%2Fjava%2Fcom%2Fsangita%2Fapp%2Fplayer%2FPlaybackController.kt) already integrates `PlaybackEventDao` and `SangitaSyncWorker`. Extend `PlaybackEventEntity` to record completion percentage, early skips, seek count, and playback source (`search`, `playlist`, `artist`, `home`), then batch-upload them on reconnect so offline listening is reflected accurately in admin analytics.

---

## 2. Upgraded Admin Dashboard: Statistics, Graphs & Data

Currently, `/api/admin/analytics` and `/api/admin/stats` provide basic timelines, top 10 most-played tracks, device/browser/OS counts, and live sessions, rendered primarily through a single custom inline SVG in [ListeningGraph.jsx](https://www.google.com/search?q=https%3A%2F%2Fgithub.com%2FBlueDragon320%2Fsangita%2Fblob%2Fmain%2Ffrontend%2Fsrc%2Fcomponents%2FListeningGraph.jsx) (359 lines).

### 2.1 Backend Telemetry & Rollup Schema Upgrades

Add three lightweight SQLite tables and extend `play_events` to unlock deeper insights without slowing down queries:

1. **Extend `play_events`:** Add columns `completion_pct REAL`, `skipped INTEGER DEFAULT 0` (e.g., played < 30s or < 25% of duration), `seek_count INTEGER DEFAULT 0`, `source_context TEXT` (`home`, `search`, `playlist`, `artist`, `sync_handoff`), and `client_app TEXT` (`web`, `android`).
2. **Pre-Aggregated Rollup Tables (`analytics_hourly`, `analytics_daily`):** Store pre-computed counts (`play_count`, `unique_tracks`, `unique_users`, `total_seconds`, `skip_count`, `bytes_consumed`) per hour/day. Update incrementally when play events are recorded so 30d, 90d, and all-time graphs render instantly.
3. **Search Telemetry (`search_events`):** Log `id`, `username`, `query`, `normalized_query`, `result_count`, `clicked_type`, `clicked_id`, `client_app`, and `timestamp` to track search demand and missing library songs.
4. **System Health Endpoint (`/api/admin/system`):** Use the already-installed `psutil==5.9.8` package to expose CPU %, RAM usage (against the 6 GB host limit), disk usage on `/app/music` and `/app/data`, SQLite DB + WAL size, Redis connectivity, active Socket.IO device count, and lyrics worker queue status.

### 2.2 New Admin Graphs, Charts & Data Panels

Adopt a lightweight React charting library such as **`recharts`** or **`chart.js` (`react-chartjs-2`)** to replace the hand-rolled SVG in `ListeningGraph.jsx` with interactive tooltips, zoom/brush, responsive legends, and one-click PNG/CSV export.

| Admin Tab | Graph / Visualization | Metric & Data Source | Actionable Value |
| :--- | :--- | :--- | :--- |
| **Overview** | KPI Cards with Period-over-Period Deltas | Total plays, listening hours, active users, avg completion %, total bandwidth (current 7d/30d vs. prior period) | Immediate health snapshot with trend arrows |
| **Overview** | Multi-Series Listening Trend (Area + Line) | Hourly/daily plays overlaid with total listening minutes (`analytics_hourly` / `analytics_daily`) | Spots usage spikes and correlates play counts with session length |
| **Listening Analytics** | Activity Heatmap (Weekday × Hour) | 7×24 grid of play density from `play_events` (timezone-aware via `get_tz_from_request()`) | Shows exact peak listening windows better than separate bar charts |
| **Listening Analytics** | Completion vs. Skip Rate Bar/Scatter | Distribution of `completion_pct`, top "Highest Completion" tracks, and top "Most Skipped" tracks | Reveals which tracks actually hold attention vs. get skipped |
| **Listening Analytics** | Playback Source Funnel (Donut / Horizontal Bar) | Share of plays initiated from `search`, `playlist`, `artist`, `home`, or `sync_handoff` | Shows how users discover and navigate music |
| **Users & Retention** | User Activity & Retention Matrix | DAU/WAU/MAU trend, per-user listening streaks, discovery ratio (new vs. repeat tracks), and Web vs. Android split | Highlights power users, platform habits, and drop-offs |
| **Users & Retention** | Bandwidth Consumption Stacked Area | Daily `bytes_consumed` and `stream_requests` per user from `user_daily_data` | Monitors home network / Cloudflare Tunnel egress by user |
| **Devices & Sync** | Device, OS, & Client Breakdown + Handoff Rate | Grouped bars for Web vs. Android, OS/browser share, live sessions, and `TRANSFER_PLAYBACK` success vs. failure rate | Diagnoses client-specific issues and sync reliability |
| **Library Health** | Codec, Bitrate, & Storage Treemap / Bar | MP3 vs. M4A split, average bitrate distribution, and GB used per source folder/artist (from `track_cache`) | Identifies oversized files or storage hotspots without running `os.walk` |
| **Library Health** | Metadata & Lyrics Coverage Audit Table | % of tracks with `.lrc` synced lyrics, missing artist/album/duration tags, unplayed tracks ("Dead Library"), and duplicate filename/title candidates | Gives one-click visibility into library cleanup priorities |
| **Search & Discovery** | Top Queries & Zero-Result Queries Table | Most frequent searches, search-to-play click-through rate, and queries returning `0` results (`search_events`) | Tells you exactly which songs/artists users want added to the library |
| **System & Ops** | Live Host Resource Gauges & Sparklines | Rolling CPU %, RAM (GB / 6 GB), disk free %, SQLite DB/WAL size, Redis ping, and lyrics batch job progress (`/api/admin/system`) | Ensures lyrics generation (`faster-whisper`) or scans never starve audio streaming |

### 2.3 Admin Data Controls & Android Stats Parity

- **Unified Export Tools:** Add filtered CSV and JSON export buttons to every analytics tab (respecting active timeframe, user, and device filters) instead of a single raw telemetry dump.
- **Explicit Library Rescan & Maintenance Controls:** Add admin buttons to trigger a background library rescan (with live progress), run SQLite `PRAGMA optimize` / `VACUUM INTO` verified backup, and inspect recent error logs (with `SensitiveDataRedactingFilter` intact).
- **Android Stats & Optional Admin View:** Expose `/api/me/stats` so all Android users can view a rich personal listening recap (building on the existing `domain/model/UserStats.kt`), and optionally add a read-only **Admin Summary** card in the Android app (visible only to admin accounts) showing live sessions, today's plays, and server CPU/RAM status.

---

## 3. Next-Generation Search Engine (Backend + Web + Android)

Currently, [frontend/src/utils/searchEngine.js](https://www.google.com/search?q=https%3A%2F%2Fgithub.com%2FBlueDragon320%2Fsangita%2Fblob%2Fmain%2Ffrontend%2Fsrc%2Futils%2FsearchEngine.js) implements a strong 6-tier client-side ranking algorithm with Indic/Kannada-safe NFD/NFC normalization, while server-side filtering still falls back to Python substring loops and SQLite has no full-text index.

### 3.1 Server-Side SQLite FTS5 Unified Search (`/api/v2/search`)

Introduce an SQLite **FTS5** virtual table (`search_index_fts`) powered by the built-in `unicode61` tokenizer (preserving Kannada, Devanagari, and Gurmukhi characters cleanly):

- **Indexed Fields:** `entity_type` (`track`, `artist`, `playlist`), `entity_id`, `title`, `artist_name`, `album`, `folder_name`, `normalized_aliases`, and `lyrics_plain` (timestamp-stripped `.lrc` text).
- **Hybrid Ranking Pipeline:**
  1. Query `search_index_fts` with `MATCH` + `BM25` weights (giving highest weight to `title`, then `artist_name`, `album`, and `lyrics_plain`) to fetch top candidates in <10 ms.
  2. Apply the shared **6-tier deterministic ranker** from `searchEngine.js` (exact → word prefix → ordered tokens → contiguous substring → artist secondary → metadata/lyrics) over the candidate set so exact titles always outrank partial matches.
  3. Deduplicate tracks by canonical `track_id` / canonical path before returning paginated results.
- **Unified API Contract:**
  - `GET /api/v2/search?q=<query>&types=track,artist,playlist,lyrics&artist=<id>&format=mp3|m4a&has_lyrics=true|false&unplayed=true|false&sort=relevance|plays|recent|duration&limit=30&offset=0`
  - `GET /api/v2/search/suggest?q=<prefix>` for lightweight instant autocomplete (top 5–8 suggestions).

### 3.2 Typo Tolerance & Multilingual Transliteration

Because your library spans Hindi, English, Punjabi, and Kannada, Romanized spellings vary constantly (e.g., `kesariya` vs `kesaria`, `tum hi ho` vs `tumhiho`, `bengaluru` vs `bangalore`).

- **Transliteration Folding:** Generate a secondary phonetic/normalized token field at index time that collapses common Indic-to-Latin spelling variations (`aa→a`, `ee→i`, `oo→u`, `ph→f`, `kh→k`, `gh→g`, `sh→s`, plus space-stripped compound variants) alongside the exact original Unicode string.
- **Bounded Fuzzy Fallback:** When FTS5 returns fewer than 5 results for queries ≥ 4 characters, run a fast bounded Levenshtein / trigram pass (edit distance ≤ 1 for 4–6 char words, ≤ 2 for 7+ char words) over cached normalized titles/artists so minor typos still find the right track.

### 3.3 Full-Text Lyrics Search ("Search by Line")

- Parse `.lrc` files during library scans or lyrics-worker completion, strip `[mm:ss.xx]` timestamps, and store both plain text (for FTS5 indexing) and line-timestamp mappings.
- Return a `"lyrics"` result section with a highlighted snippet and the exact timestamp (`start_ms`) so clicking a lyrics search result starts playback right at (or 2 seconds before) the matched line.

### 3.4 Search UX Upgrades (Web & Android)

- **Web Frontend (`DiscoverView.jsx` + Global Command Palette):**
  - Add a global `Ctrl+K` / `/` search modal accessible from anywhere in the app.
  - Debounce input (`150ms`), cancel stale `AbortController` requests, and group results cleanly: **Top Result**, **Tracks**, **Artists**, **Playlists**, and **Lyrics Matches**.
  - Add interactive filter chips (Artist, Format MP3/M4A, Has Synced Lyrics, Favorites Only, Unplayed) and a recent search history strip with one-tap clear.
- **Android App (`SangitaDatabase.kt` & `SearchEngine.kt`):**
  - Add a Room `@Fts4` virtual table (`CatalogTrackFtsEntity` + `LyricsFtsEntity`) in [SangitaDatabase.kt](https://www.google.com/search?q=https%3A%2F%2Fgithub.com%2FBlueDragon320%2Fsangita-android-app%2Fblob%2Fmain%2Fapp%2Fsrc%2Fmain%2Fjava%2Fcom%2Fsangita%2Fapp%2Fdata%2Flocal%2Fdatabase%2FSangitaDatabase.kt) (schema v7 migration) so local/offline search runs in SQLite off the UI thread with near-zero latency across 1,000+ cached tracks.
  - **Hybrid Local + Remote Search:** Show instant local Room FTS results immediately as the user types, then seamlessly merge remote `/api/v2/search` results (such as uncached lyrics matches or server-side playlists) when online.
  - Add matching filter chips (Downloaded Only, Favorites, Has Lyrics, Artist), recent search history stored in Room/DataStore, and search event reporting via `SangitaSyncWorker`.

---

## 4. Phased Implementation Roadmap

| Phase | Focus Area | Repositories | Key Deliverables | Verification Criteria |
| :--- | :--- | :--- | :--- | :--- |
| **Phase 1: Core Performance** | Eliminate disk walks, N+1 queries, & worker blocking | `sangita` (Backend, Nginx, Sync Server) | Cache file sizes/folder listings in SQLite; add composite indexes; enable `X-Accel-Redirect` + `gzip` in `nginx.conf`; tune Gunicorn `gthread`; wire `sync-server` active state to Redis | `/api/admin/analytics` < 100 ms; zero `os.walk` calls during HTTP requests; active sessions survive `sync-server` restart |
| **Phase 2: Unified Search** | SQLite FTS5, fuzzy/transliteration, lyrics search, & Room FTS | `sangita` (Backend, Web) & `sangita-android-app` | `search_index_fts` + `/api/v2/search` + `/api/v2/search/suggest`; phonetic/transliteration folding; lyrics line matching; Web `Ctrl+K` palette & filter chips; Android Room `@Fts4` migration (v7) + hybrid search | Shared JS/Kotlin/Python search test suite passes; Indic/Kannada & Romanized typo queries return exact top hits in < 50 ms |
| **Phase 3: Admin Analytics v2** | Rich telemetry, rollups, new graphs, & system health | `sangita` (Backend, Web) & `sangita-android-app` | Extended `play_events`, `search_events`, `analytics_hourly`/`daily` rollups; `/api/admin/system` (`psutil`); Recharts/Chart.js visualizations (heatmap, skip/completion, bandwidth, library health, search gaps); CSV/JSON exports; Android offline telemetry batching | All 12 dashboard panels load from rollups/cache with live timeframe switching; CPU/RAM stays safely within 4-core / 6 GB budget |
| **Phase 4: Modularity & Client Polish** | Codebase maintainability & release optimization | `sangita` (Backend, Web) & `sangita-android-app` | Split `backend/app.py` into Blueprints + SQLite `users` table; lazy-load modular `AdminDashboard` tabs + virtualized track lists; enable R8/ProGuard shrinking (`isMinifyEnabled = true`) & `/api/v2` delta sync on Android; optional `/api/me/stats` screen | Reduced release APK size; faster initial Web load for non-admin users; automated pytest, Vitest, and Android unit tests passing |
