"""Library Scanner & Catalog Cache Synchronizer for Sangita.

Populates and maintains SQLite `track_cache`, `track_lyrics_lines`, `source_folders`,
`catalog_meta`, `catalog_removals`, and `search_index_fts` in a single filesystem walk.
"""

import json
import os
import time
from datetime import datetime, timezone

import runtime_state
import search_engine


def parse_track_name(track_path):
    """Return (title, artist) parsed from a filename like 'Artist - Song.mp3'."""
    base = os.path.basename(track_path)
    clean_name = os.path.splitext(base)[0]
    if " - " in clean_name:
        parts = clean_name.split(" - ", 1)
        return parts[1].strip(), parts[0].strip()
    return clean_name, "Unknown Artist"


def get_track_source(track_path):
    """Extract top-level folder name or 'Library' for root tracks."""
    if not track_path or not isinstance(track_path, str):
        return "Library"
    safe = os.path.normpath(track_path).replace("\\", "/")
    parts = [p for p in safe.split("/") if p]
    if len(parts) > 1:
        return parts[0]
    return "Library"


def read_track_tags(full_path):
    """Read and cache embedded title/artist/album tags for an audio file."""
    mut = runtime_state.mutagen
    try:
        stamp = os.stat(full_path).st_mtime_ns
        cached = runtime_state._track_metadata_cache.get(full_path)
        if not cached or cached[0] != stamp:
            metadata = {}
            if mut:
                try:
                    tags = mut.File(full_path, easy=True)
                    if tags:
                        for key in ("title", "artist", "album"):
                            val = tags.get(key)
                            if val:
                                metadata[key] = val if isinstance(val, str) else str(val[0])
                except Exception:
                    metadata = {}
            cached = (stamp, metadata)
            runtime_state._track_metadata_cache[full_path] = cached
        return cached[1]
    except (OSError, ValueError, TypeError):
        return {}
    except Exception:
        return {}


def is_mutagen_mocked():
    """Return True if mutagen.File has been patched by unit tests."""
    mut = runtime_state.mutagen
    if mut is None:
        return False
    return hasattr(mut.File, "assert_called") or hasattr(mut.File, "side_effect")


def extract_track_metadata(full_path, rel_path, stat_res=None):
    """Extract audio technical & tag metadata for a track in a single mutagen pass."""
    fallback_title, fallback_artist = parse_track_name(rel_path)
    title = ""
    artist = ""
    album = ""
    folder_name = get_track_source(rel_path)
    fmt = os.path.splitext(rel_path)[1].lower().lstrip(".")

    if stat_res is None:
        try:
            stat_res = os.stat(full_path)
        except OSError:
            stat_res = None

    file_size = int(stat_res.st_size) if stat_res else 0
    mtime = float(stat_res.st_mtime) if stat_res else 0.0
    stamp_ns = stat_res.st_mtime_ns if stat_res else 0

    duration = None
    bitrate = 0
    mut = runtime_state.mutagen
    cached = runtime_state._track_metadata_cache.get(full_path)
    if mut is not None:
        try:
            audio = mut.File(full_path, easy=True)
            if audio is not None:
                tags_dict = {}
                for key in ("title", "artist", "album"):
                    try:
                        val = audio.get(key)
                    except Exception:
                        val = None
                    if val:
                        sval = val if isinstance(val, str) else str(val[0])
                        tags_dict[key] = sval
                runtime_state._track_metadata_cache[full_path] = (stamp_ns, tags_dict)
                title = (tags_dict.get("title") or "").strip()
                artist = (tags_dict.get("artist") or "").strip()
                album = (tags_dict.get("album") or "").strip()

                info = getattr(audio, "info", None)
                if info is not None:
                    length = getattr(info, "length", None)
                    if length:
                        duration = round(float(length), 1)
                    br = getattr(info, "bitrate", None)
                    if br:
                        bitrate = int(br)
        except Exception:
            if cached and cached[0] == stamp_ns:
                title = (cached[1].get("title") or "").strip()
                artist = (cached[1].get("artist") or "").strip()
                album = (cached[1].get("album") or "").strip()

    return {
        "path": rel_path,
        "mtime": mtime,
        "file_size": file_size,
        "duration": duration,
        "bitrate": bitrate,
        "format": fmt,
        "title": title or fallback_title,
        "artist": artist or fallback_artist,
        "album": album,
        "folder_name": folder_name,
    }


def _read_lrc_for_audio(full_audio_path):
    lrc_path = os.path.splitext(full_audio_path)[0] + ".lrc"
    if not os.path.isfile(lrc_path):
        return False, 0.0, [], ""
    try:
        st = os.stat(lrc_path)
        if st.st_size <= 0:
            return False, 0.0, [], ""
        with open(lrc_path, "r", encoding="utf-8", errors="replace") as f:
            raw = f.read()
        lines, plain = search_engine.parse_lrc_content(raw)
        return True, float(st.st_mtime), lines, plain
    except Exception:
        return False, 0.0, [], ""


def sync_track_lyrics(conn, rel_path, full_audio_path, bump_version=True):
    """Parse matching .lrc sidecar for a single track and update track_cache, track_lyrics_lines, and FTS5."""
    canon = os.path.normpath(rel_path).replace("\\", "/")
    has_lyrics, lrc_mtime, lines, plain = _read_lrc_for_audio(full_audio_path)
    lines_json = json.dumps(
        [{"idx": idx, "start_ms": ms, "text": txt} for idx, ms, txt in lines],
        ensure_ascii=False,
    )

    conn.execute("DELETE FROM track_lyrics_lines WHERE track_path = ?", (canon,))
    if has_lyrics and lines:
        conn.executemany(
            """
            INSERT INTO track_lyrics_lines (track_path, line_idx, start_ms, line_text)
            VALUES (?, ?, ?, ?)
            """,
            [(canon, idx, ms, txt) for idx, ms, txt in lines],
        )

    row = conn.execute(
        "SELECT title, artist, album, folder_name FROM track_cache WHERE path = ?",
        (canon,),
    ).fetchone()

    if row:
        conn.execute(
            """
            UPDATE track_cache
            SET has_lyrics = ?, lyrics_plain = ?, lyrics_mtime = ?, lyrics_lines_json = ?
            WHERE path = ?
            """,
            (1 if has_lyrics else 0, plain, lrc_mtime, lines_json, canon),
        )
        upsert_fts_track(
            conn,
            canon,
            row["title"] or "",
            row["artist"] or "",
            row["album"] or "",
            row["folder_name"] or "",
            plain,
        )
    if bump_version:
        _bump_catalog_version(conn)
    conn.commit()
    return has_lyrics, len(lines)


def upsert_fts_track(conn, track_path, title, artist, album, folder_name, lyrics_plain):
    """Update FTS5 entry for a single track."""
    aliases = search_engine.build_normalized_aliases(title, artist, album, folder_name)
    conn.execute(
        "DELETE FROM search_index_fts WHERE entity_type = 'track' AND entity_id = ?",
        (track_path,),
    )
    conn.execute(
        """
        INSERT INTO search_index_fts
            (entity_type, entity_id, title, artist_name, album, folder_name, normalized_aliases, lyrics_plain)
        VALUES ('track', ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            track_path,
            title or "",
            artist or "",
            album or "",
            folder_name or "",
            aliases,
            lyrics_plain or "",
        ),
    )


def sync_fts_entities(conn):
    """Synchronize artists and playlists rows into search_index_fts."""
    conn.execute("DELETE FROM search_index_fts WHERE entity_type IN ('artist', 'playlist')")
    artists = conn.execute("SELECT id, name, bio FROM artists").fetchall()
    for art in artists:
        aliases = search_engine.build_normalized_aliases(art["name"], art["name"], "", "")
        conn.execute(
            """
            INSERT INTO search_index_fts
                (entity_type, entity_id, title, artist_name, album, folder_name, normalized_aliases, lyrics_plain)
            VALUES ('artist', ?, ?, ?, '', '', ?, ?)
            """,
            (str(art["id"]), art["name"], art["name"], aliases, art["bio"] or ""),
        )

    playlists = conn.execute("SELECT id, title, description, owner FROM playlists").fetchall()
    for pl in playlists:
        aliases = search_engine.build_normalized_aliases(pl["title"], pl["owner"], "", "")
        conn.execute(
            """
            INSERT INTO search_index_fts
                (entity_type, entity_id, title, artist_name, album, folder_name, normalized_aliases, lyrics_plain)
            VALUES ('playlist', ?, ?, ?, '', '', ?, ?)
            """,
            (str(pl["id"]), pl["title"], pl["owner"] or "", aliases, pl["description"] or ""),
        )


def _get_catalog_version(conn):
    row = conn.execute(
        "SELECT value FROM catalog_meta WHERE key = 'catalog_version'"
    ).fetchone()
    if row and str(row["value"]).isdigit():
        return int(row["value"])
    return 1


def _bump_catalog_version(conn):
    new_ver = _get_catalog_version(conn) + 1
    conn.execute(
        """
        INSERT INTO catalog_meta (key, value) VALUES ('catalog_version', ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value
        """,
        (str(new_ver),),
    )
    return new_ver


def _compute_music_dir_signature(music_dir):
    """Fast O(folders) signature without os.walk: top-level stat + immediate child dir mtimes."""
    if not music_dir or not os.path.exists(music_dir):
        return "missing"
    try:
        top_st = os.stat(music_dir)
        parts = [str(top_st.st_mtime_ns)]
        subdirs = []
        with os.scandir(music_dir) as it:
            for entry in it:
                if entry.name.startswith("."):
                    continue
                if entry.is_dir(follow_symlinks=False):
                    try:
                        st = entry.stat(follow_symlinks=False)
                        subdirs.append((entry.name, st.st_mtime_ns))
                    except OSError:
                        pass
        subdirs.sort(key=lambda x: x[0])
        for name, m_ns in subdirs:
            parts.append(f"{name}:{m_ns}")
        return "|".join(parts)
    except OSError:
        return "error"


def ensure_catalog_fresh(conn):
    """O(1) freshness guard for listing/search endpoints.

    Detects dynamic MUSIC_DIR mutations in tests or new/deleted top-level files
    and runs scan_library_to_cache only when stale. Never called by /api/admin/analytics.
    """
    music_dir = os.path.realpath(runtime_state.MUSIC_DIR)
    stats_db = os.path.abspath(runtime_state.STATS_DB)
    sig = _compute_music_dir_signature(music_dir)

    cached = runtime_state._catalog_fresh_cache
    if (
        cached.get("music_dir") == music_dir
        and cached.get("stats_db") == stats_db
        and cached.get("dir_sig") == sig
    ):
        return False

    # Check DB catalog_meta
    meta_rows = conn.execute(
        "SELECT key, value FROM catalog_meta WHERE key IN ('last_scan_music_dir', 'last_scan_sig')"
    ).fetchall()
    meta = {r["key"]: r["value"] for r in meta_rows}
    cache_cnt = conn.execute("SELECT COUNT(*) as cnt FROM track_cache").fetchone()["cnt"]

    needs_scan = False
    if meta.get("last_scan_music_dir") != music_dir:
        needs_scan = True
    elif meta.get("last_scan_sig") != sig:
        needs_scan = True
    elif cache_cnt == 0 and sig != "missing":
        # Only scan if there are actually audio files
        try:
            has_any = False
            with os.scandir(music_dir) as it:
                for entry in it:
                    if entry.name.startswith("."):
                        continue
                    if entry.is_file() and entry.name.lower().endswith(runtime_state.AUDIO_EXTS):
                        has_any = True
                        break
                    if entry.is_dir():
                        has_any = True
                        break
            if has_any:
                needs_scan = True
        except OSError:
            pass

    if needs_scan:
        scan_library_to_cache(conn=conn, force=False)
        sig = _compute_music_dir_signature(music_dir)

    runtime_state._catalog_fresh_cache = {
        "music_dir": music_dir,
        "stats_db": stats_db,
        "dir_sig": sig,
        "checked_ts": time.time(),
    }
    return needs_scan


def _walk_music_scandir(music_dir, audio_exts):
    """Fast single-pass scandir walk yielding (rel_path, full_path, audio_stat, lrc_path_or_none, lrc_stat_or_none)."""
    scanned = []
    detected_folders = set()

    def _recurse(cur_dir, rel_prefix, is_top=False):
        try:
            entries = sorted(os.scandir(cur_dir), key=lambda e: e.name)
        except OSError:
            return
        lrc_entries = {}
        audio_entries = []
        subdirs = []
        for entry in entries:
            name = entry.name
            if name.startswith("."):
                continue
            try:
                if entry.is_dir(follow_symlinks=False):
                    if is_top:
                        detected_folders.add(name)
                    subdirs.append(entry)
                elif entry.is_file(follow_symlinks=False):
                    low = name.lower()
                    if low.endswith(".lrc"):
                        lrc_entries[os.path.splitext(name)[0]] = entry
                    elif low.endswith(audio_exts):
                        audio_entries.append(entry)
            except OSError:
                continue

        if is_top and audio_entries:
            detected_folders.add("Library")

        for entry in audio_entries:
            rel_path = entry.name if not rel_prefix else f"{rel_prefix}/{entry.name}"
            stem = os.path.splitext(entry.name)[0]
            lrc_entry = lrc_entries.get(stem)
            try:
                audio_st = entry.stat(follow_symlinks=False)
            except OSError:
                continue
            lrc_path = lrc_entry.path if lrc_entry is not None else None
            lrc_st = None
            if lrc_entry is not None:
                try:
                    lrc_st = lrc_entry.stat(follow_symlinks=False)
                except OSError:
                    lrc_st = None
            scanned.append((rel_path, entry.path, audio_st, lrc_path, lrc_st))

        for sub in subdirs:
            sub_rel = sub.name if not rel_prefix else f"{rel_prefix}/{sub.name}"
            _recurse(sub.path, sub_rel, is_top=False)

    if os.path.exists(music_dir):
        _recurse(music_dir, "", is_top=True)
    return scanned, detected_folders


def scan_library_to_cache(conn=None, force=False, progress_cb=None):
    """Walk MUSIC_DIR once, extract metadata + .lrc lyrics, and batch-update SQLite cache & FTS5."""
    should_close = False
    if conn is None:
        conn = runtime_state.call_hook("get_db")
        should_close = True

    try:
        music_dir = os.path.realpath(runtime_state.MUSIC_DIR)
        audio_exts = runtime_state.AUDIO_EXTS

        existing_rows = conn.execute(
            """
            SELECT path, mtime, file_size, duration, bitrate, format, title, artist, album,
                   folder_name, has_lyrics, lyrics_mtime, lyrics_plain, lyrics_lines_json, updated_version
            FROM track_cache
            """
        ).fetchall()
        existing_map = {
            os.path.normpath(r["path"]).replace("\\", "/"): dict(r)
            for r in existing_rows
        }

        cur_version = _get_catalog_version(conn)
        next_version = cur_version + 1
        changed_count = 0

        scanned_files, detected_folders = _walk_music_scandir(music_dir, audio_exts)
        total = len(scanned_files)
        seen_paths = set()

        tc_upsert_with_lyrics = []
        tc_upsert_no_lyrics_update = []
        lrc_delete_paths = []
        lrc_insert_rows = []
        fts_delete_ids = []
        fts_insert_rows = []

        for idx, (rel_path, full_path, audio_st, lrc_path, lrc_st) in enumerate(scanned_files, 1):
            canon = os.path.normpath(rel_path).replace("\\", "/")
            seen_paths.add(canon)
            folder = get_track_source(canon)
            detected_folders.add(folder)

            cur_mtime = float(audio_st.st_mtime)
            cur_size = int(audio_st.st_size)
            cur_lrc_mtime = float(lrc_st.st_mtime) if (lrc_st is not None and lrc_st.st_size > 0) else 0.0

            prev = existing_map.get(canon)
            audio_unchanged = (
                not force
                and prev is not None
                and prev.get("mtime") == cur_mtime
                and (prev.get("file_size") or 0) == cur_size
                and prev.get("title")
                and prev.get("format")
            )
            lyrics_unchanged = (
                not force
                and prev is not None
                and (prev.get("lyrics_mtime") or 0.0) == cur_lrc_mtime
            )

            if audio_unchanged and lyrics_unchanged:
                if progress_cb:
                    progress_cb(idx, total, changed_count)
                continue

            changed_count += 1
            if not audio_unchanged:
                meta = extract_track_metadata(full_path, canon, stat_res=audio_st)
            else:
                meta = {
                    "path": canon,
                    "mtime": cur_mtime,
                    "file_size": cur_size,
                    "duration": prev.get("duration"),
                    "bitrate": prev.get("bitrate") or 0,
                    "format": prev.get("format") or os.path.splitext(canon)[1].lstrip(".").lower(),
                    "title": prev.get("title") or parse_track_name(canon)[0],
                    "artist": prev.get("artist") or parse_track_name(canon)[1],
                    "album": prev.get("album") or "",
                    "folder_name": prev.get("folder_name") or folder,
                }

            if not lyrics_unchanged:
                if lrc_path and lrc_st is not None and lrc_st.st_size > 0:
                    has_lyrics, lrc_mtime, lines, plain = _read_lrc_for_audio(full_path)
                else:
                    has_lyrics, lrc_mtime, lines, plain = False, 0.0, [], ""
                lines_json = json.dumps(
                    [{"idx": li, "start_ms": ms, "text": txt} for li, ms, txt in lines],
                    ensure_ascii=False,
                )
                lrc_delete_paths.append((canon,))
                if has_lyrics and lines:
                    for li, ms, txt in lines:
                        lrc_insert_rows.append((canon, li, ms, txt))
                tc_upsert_with_lyrics.append(
                    (
                        canon,
                        meta["mtime"],
                        meta["duration"],
                        meta["title"],
                        meta["artist"],
                        meta["file_size"],
                        meta["bitrate"],
                        meta["format"],
                        meta["album"],
                        meta["folder_name"],
                        1 if has_lyrics else 0,
                        plain,
                        lrc_mtime,
                        lines_json,
                        next_version,
                    )
                )
            else:
                has_lyrics = bool(prev.get("has_lyrics"))
                lrc_mtime = cur_lrc_mtime
                plain = prev.get("lyrics_plain") or ""
                tc_upsert_no_lyrics_update.append(
                    (
                        canon,
                        meta["mtime"],
                        meta["duration"],
                        meta["title"],
                        meta["artist"],
                        meta["file_size"],
                        meta["bitrate"],
                        meta["format"],
                        meta["album"],
                        meta["folder_name"],
                        1 if has_lyrics else 0,
                        plain,
                        lrc_mtime,
                        next_version,
                    )
                )

            aliases = search_engine.build_normalized_aliases(
                meta["title"], meta["artist"], meta["album"], meta["folder_name"]
            )
            fts_delete_ids.append((canon,))
            fts_insert_rows.append(
                (
                    canon,
                    meta["title"] or "",
                    meta["artist"] or "",
                    meta["album"] or "",
                    meta["folder_name"] or "",
                    aliases,
                    plain or "",
                )
            )

            if progress_cb:
                progress_cb(idx, total, changed_count)

        # Batch apply track_cache, track_lyrics_lines, and FTS updates
        if lrc_delete_paths:
            conn.executemany("DELETE FROM track_lyrics_lines WHERE track_path = ?", lrc_delete_paths)
        if lrc_insert_rows:
            conn.executemany(
                "INSERT INTO track_lyrics_lines (track_path, line_idx, start_ms, line_text) VALUES (?, ?, ?, ?)",
                lrc_insert_rows,
            )
        if tc_upsert_with_lyrics:
            conn.executemany(
                """
                INSERT INTO track_cache (
                    path, mtime, duration, title, artist,
                    file_size, bitrate, format, album, folder_name,
                    has_lyrics, lyrics_plain, lyrics_mtime, lyrics_lines_json, updated_version
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(path) DO UPDATE SET
                    mtime = excluded.mtime,
                    duration = excluded.duration,
                    title = excluded.title,
                    artist = excluded.artist,
                    file_size = excluded.file_size,
                    bitrate = excluded.bitrate,
                    format = excluded.format,
                    album = excluded.album,
                    folder_name = excluded.folder_name,
                    has_lyrics = excluded.has_lyrics,
                    lyrics_plain = excluded.lyrics_plain,
                    lyrics_mtime = excluded.lyrics_mtime,
                    lyrics_lines_json = excluded.lyrics_lines_json,
                    updated_version = excluded.updated_version
                """,
                tc_upsert_with_lyrics,
            )
        if tc_upsert_no_lyrics_update:
            conn.executemany(
                """
                INSERT INTO track_cache (
                    path, mtime, duration, title, artist,
                    file_size, bitrate, format, album, folder_name,
                    has_lyrics, lyrics_plain, lyrics_mtime, updated_version
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(path) DO UPDATE SET
                    mtime = excluded.mtime,
                    duration = excluded.duration,
                    title = excluded.title,
                    artist = excluded.artist,
                    file_size = excluded.file_size,
                    bitrate = excluded.bitrate,
                    format = excluded.format,
                    album = excluded.album,
                    folder_name = excluded.folder_name,
                    updated_version = excluded.updated_version
                """,
                tc_upsert_no_lyrics_update,
            )

        # Remove tracks no longer present in MUSIC_DIR
        removed_paths = [p for p in existing_map.keys() if p not in seen_paths]
        if removed_paths:
            changed_count += len(removed_paths)
            rp_tuples = [(rp,) for rp in removed_paths]
            conn.executemany("DELETE FROM track_cache WHERE path = ?", rp_tuples)
            conn.executemany("DELETE FROM track_lyrics_lines WHERE track_path = ?", rp_tuples)
            conn.executemany(
                "DELETE FROM search_index_fts WHERE entity_type = 'track' AND entity_id = ?",
                rp_tuples,
            )
            conn.executemany(
                "INSERT OR REPLACE INTO catalog_removals (version, track_path) VALUES (?, ?)",
                [(next_version, rp) for rp in removed_paths],
            )

        # Ensure source_folders entries exist for detected directories
        if detected_folders:
            conn.executemany(
                """
                INSERT OR IGNORE INTO source_folders (folder_name, name, display_name, classification)
                VALUES (?, ?, ?, 'unclassified')
                """,
                [(folder, folder, folder) for folder in sorted(detected_folders)],
            )

        # Update FTS5 tracks cleanly in batch
        if force:
            conn.execute("DELETE FROM search_index_fts WHERE entity_type = 'track'")
            if fts_insert_rows:
                conn.executemany(
                    """
                    INSERT INTO search_index_fts
                        (entity_type, entity_id, title, artist_name, album, folder_name, normalized_aliases, lyrics_plain)
                    VALUES ('track', ?, ?, ?, ?, ?, ?, ?)
                    """,
                    fts_insert_rows,
                )
        else:
            if fts_delete_ids:
                conn.executemany(
                    "DELETE FROM search_index_fts WHERE entity_type = 'track' AND entity_id = ?",
                    fts_delete_ids,
                )
            if fts_insert_rows:
                conn.executemany(
                    """
                    INSERT INTO search_index_fts
                        (entity_type, entity_id, title, artist_name, album, folder_name, normalized_aliases, lyrics_plain)
                    VALUES ('track', ?, ?, ?, ?, ?, ?, ?)
                    """,
                    fts_insert_rows,
                )
            fts_track_cnt = conn.execute(
                "SELECT COUNT(*) as cnt FROM search_index_fts WHERE entity_type = 'track'"
            ).fetchone()["cnt"]
            if fts_track_cnt != len(seen_paths):
                conn.execute("DELETE FROM search_index_fts WHERE entity_type = 'track'")
                all_rows = conn.execute(
                    "SELECT path, title, artist, album, folder_name, lyrics_plain FROM track_cache"
                ).fetchall()
                rebuild_rows = [
                    (
                        r["path"],
                        r["title"] or "",
                        r["artist"] or "",
                        r["album"] or "",
                        r["folder_name"] or "",
                        search_engine.build_normalized_aliases(
                            r["title"] or "", r["artist"] or "", r["album"] or "", r["folder_name"] or ""
                        ),
                        r["lyrics_plain"] or "",
                    )
                    for r in all_rows
                ]
                if rebuild_rows:
                    conn.executemany(
                        """
                        INSERT INTO search_index_fts
                            (entity_type, entity_id, title, artist_name, album, folder_name, normalized_aliases, lyrics_plain)
                        VALUES ('track', ?, ?, ?, ?, ?, ?, ?)
                        """,
                        rebuild_rows,
                    )

        sync_fts_entities(conn)

        final_version = next_version if changed_count > 0 else cur_version
        sig = _compute_music_dir_signature(music_dir)
        now_iso = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")
        conn.executemany(
            """
            INSERT INTO catalog_meta (key, value) VALUES (?, ?)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value
            """,
            [
                ("catalog_version", str(final_version)),
                ("last_scan_music_dir", music_dir),
                ("last_scan_ts", now_iso),
                ("last_scan_sig", sig),
            ],
        )

        conn.commit()
        runtime_state._durations_cache = {"ts": 0, "data": None}
        runtime_state._catalog_fresh_cache = {
            "music_dir": music_dir,
            "stats_db": os.path.abspath(runtime_state.STATS_DB),
            "dir_sig": sig,
            "checked_ts": time.time(),
        }
        return {
            "scanned": total,
            "updated": changed_count,
            "removed": len(removed_paths),
            "catalog_version": final_version,
        }
    finally:
        if should_close:
            conn.close()
