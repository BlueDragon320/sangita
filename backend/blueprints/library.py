"""Catalog, tracks, sources, artists, and personal library v2 routes."""

import hashlib
import os
import time
import urllib.parse
import uuid

from flask import Blueprint, g, jsonify, make_response, request

import auth_utils
import library_scanner
import runtime_state

library_bp = Blueprint("library", __name__)


def _query_track_rows(conn):
    library_scanner.ensure_catalog_fresh(conn)
    return conn.execute(
        """
        SELECT path, mtime, duration, title, artist, album, folder_name, format, file_size, bitrate, has_lyrics
        FROM track_cache
        ORDER BY folder_name ASC, path ASC
        """
    ).fetchall()


@library_bp.route("/api/playlists")
@auth_utils.require_auth
def get_playlists():
    result = {}
    username = g.user.get("username", "admin")

    conn = runtime_state.call_hook("get_db")
    source_classifications = {}
    try:
        fav_rows = conn.execute(
            "SELECT track_path FROM playlist_tracks WHERE username = ? AND playlist_name = 'Favorites' ORDER BY added_at DESC, id DESC",
            (username,),
        ).fetchall()
        result["Favorites"] = [row["track_path"] for row in fav_rows]

        custom_rows = conn.execute(
            "SELECT playlist_name, track_path FROM playlist_tracks WHERE username = ? AND playlist_name != 'Favorites' ORDER BY playlist_name ASC, added_at ASC, id ASC",
            (username,),
        ).fetchall()
        for row in custom_rows:
            pname = row["playlist_name"]
            result.setdefault(pname, []).append(row["track_path"])

        user_pl_rows = conn.execute(
            "SELECT name FROM user_playlists WHERE username = ? ORDER BY created_at ASC",
            (username,),
        ).fetchall()
        for row in user_pl_rows:
            result.setdefault(row["name"], [])

        try:
            v2_rows = conn.execute(
                "SELECT id, title FROM playlists WHERE owner = ? AND is_folder_playlist = 0 ORDER BY title ASC",
                (username,),
            ).fetchall()
            for v2_pl in v2_rows:
                pname = v2_pl["title"]
                if pname not in result:
                    v2_trks = conn.execute(
                        "SELECT track_path FROM playlist_tracks_v2 WHERE playlist_id = ? ORDER BY position ASC, id ASC",
                        (v2_pl["id"],),
                    ).fetchall()
                    result[pname] = [r["track_path"] for r in v2_trks]
        except Exception:
            pass

        if not os.path.exists(runtime_state.MUSIC_DIR):
            return jsonify(result)

        library_scanner.ensure_catalog_fresh(conn)

        sf_rows = conn.execute("SELECT folder_name, classification FROM source_folders").fetchall()
        for r in sf_rows:
            if r["folder_name"]:
                source_classifications[r["folder_name"]] = r["classification"]

        allowed = auth_utils.get_user_allowed_sources(g.user)
        tc_rows = conn.execute(
            "SELECT path, folder_name FROM track_cache ORDER BY folder_name ASC, path ASC"
        ).fetchall()
        by_folder = {}
        for r in tc_rows:
            fld = r["folder_name"] or library_scanner.get_track_source(r["path"])
            by_folder.setdefault(fld, []).append(r["path"])

        if ("*" in allowed or "Library" in allowed) and by_folder.get("Library"):
            result["Library"] = sorted(by_folder["Library"])

        for folder in sorted(by_folder.keys()):
            if folder == "Library":
                continue
            if source_classifications.get(folder) == "artist":
                continue
            if folder in result:
                continue
            if "*" in allowed or folder in allowed:
                result[folder] = sorted(by_folder[folder])
    except Exception as e:
        print(f"[Playlist DB Error] {e}")
    finally:
        conn.close()

    return jsonify(result)


@library_bp.route("/api/tracks", methods=["GET"])
@auth_utils.require_auth
def get_tracks():
    """Return all tracks accessible to the authenticated user using SQLite track_cache."""
    root = os.path.realpath(runtime_state.MUSIC_DIR)
    if not os.path.exists(root):
        if request.args.get("format") == "list":
            return jsonify([]), 200
        return jsonify({"tracks": [], "total": 0}), 200

    q = (request.args.get("q") or request.args.get("search") or "").strip().lower()
    mut_mocked = library_scanner.is_mutagen_mocked()

    conn = runtime_state.call_hook("get_db")
    try:
        rows = _query_track_rows(conn)
        result = []
        # Root tracks first, then subfolder tracks alphabetically (preserving legacy sort order)
        ordered_rows = sorted(
            rows,
            key=lambda r: (0 if (r["folder_name"] or "Library") == "Library" else 1, r["path"]),
        )
        for r in ordered_rows:
            rel_path = r["path"].replace("\\", "/")
            source = r["folder_name"] or library_scanner.get_track_source(rel_path)
            if not auth_utils.user_has_source_access(g.user, source):
                continue

            title = r["title"]
            artist = r["artist"]
            album = r["album"] or ""

            if mut_mocked:
                full_p = os.path.join(root, rel_path)
                tags = library_scanner.read_track_tags(full_p)
                if tags:
                    title = tags.get("title") or title
                    artist = tags.get("artist") or artist
                    album = tags.get("album") or album

            if not title or not artist:
                fb_title, fb_artist = library_scanner.parse_track_name(rel_path)
                title = title or fb_title
                artist = artist or fb_artist

            if q and not any(q in field.lower() for field in (title, artist, album, rel_path)):
                continue

            result.append(
                {
                    "id": rel_path,
                    "path": rel_path,
                    "track_path": rel_path,
                    "title": title,
                    "artist": artist,
                    "album": album,
                    "duration": r["duration"],
                    "source": source,
                }
            )
    finally:
        conn.close()

    if request.args.get("format") == "list":
        return jsonify(result), 200
    return jsonify({"tracks": result, "total": len(result)}), 200


@library_bp.route("/api/track-metadata")
@auth_utils.require_auth
def get_track_metadata():
    root = os.path.realpath(runtime_state.MUSIC_DIR)
    if not os.path.exists(root):
        return jsonify({})

    mut_mocked = library_scanner.is_mutagen_mocked()
    conn = runtime_state.call_hook("get_db")
    try:
        rows = _query_track_rows(conn)
        result = {}
        for r in rows:
            rel_path = r["path"].replace("\\", "/")
            if rel_path.startswith("..") or os.path.isabs(rel_path):
                continue
            if not auth_utils.user_can_access_track(g.user, rel_path):
                continue
            if mut_mocked:
                full_p = os.path.realpath(os.path.join(root, rel_path))
                if full_p.startswith(root + os.sep) and os.path.isfile(full_p):
                    result[rel_path] = library_scanner.read_track_tags(full_p)
                    continue
            meta = {}
            if r["title"]:
                meta["title"] = r["title"]
            if r["artist"]:
                meta["artist"] = r["artist"]
            if r["album"]:
                meta["album"] = r["album"]
            result[rel_path] = meta
        return jsonify(result)
    finally:
        conn.close()


def get_track_durations():
    cache = runtime_state._durations_cache
    if cache.get("data") is not None and (time.time() - cache.get("ts", 0) < 60):
        return cache["data"]
    if not os.path.exists(runtime_state.MUSIC_DIR):
        return {}
    conn = runtime_state.call_hook("get_db")
    try:
        library_scanner.ensure_catalog_fresh(conn)
        rows = conn.execute("SELECT path, duration FROM track_cache").fetchall()
        durations = {r["path"].replace("\\", "/"): r["duration"] for r in rows}
    except Exception as e:
        print(f"[TrackCache Error] {e}")
        durations = {}
    finally:
        conn.close()
    runtime_state._durations_cache = {"ts": time.time(), "data": durations}
    return durations


@library_bp.route("/api/durations")
@auth_utils.require_auth
def get_durations():
    durations = get_track_durations()
    return jsonify(
        {
            path: dur
            for path, dur in durations.items()
            if auth_utils.user_can_access_track(g.user, path)
        }
    )


@library_bp.route("/api/v2/catalog/tracks", methods=["GET"])
@auth_utils.require_auth
def v2_catalog_tracks():
    """Delta sync endpoint returning tracks changed since `since_version` with ETag support."""
    conn = runtime_state.call_hook("get_db")
    try:
        library_scanner.ensure_catalog_fresh(conn)
        ver_row = conn.execute(
            "SELECT value FROM catalog_meta WHERE key = 'catalog_version'"
        ).fetchone()
        cur_version = int(ver_row["value"]) if ver_row and str(ver_row["value"]).isdigit() else 1

        allowed_sig = ",".join(sorted(auth_utils.get_user_allowed_sources(g.user)))
        scope_hash = hashlib.sha1(allowed_sig.encode("utf-8")).hexdigest()[:10]
        since_raw = request.args.get("since_version")
        since_ver = int(since_raw) if (since_raw is not None and str(since_raw).lstrip("-").isdigit()) else 0
        etag = f'"catalog-v{cur_version}-s{since_ver}-{scope_hash}"'

        inm = request.headers.get("If-None-Match")
        if inm and (inm == etag or inm.strip('"') == etag.strip('"')):
            resp = make_response("", 304)
            resp.headers["ETag"] = etag
            resp.headers["Cache-Control"] = "private, max-age=0, must-revalidate"
            return resp

        if since_ver <= 0:
            full_sync = True
            rows = conn.execute(
                """
                SELECT path, duration, title, artist, album, folder_name, format, file_size, bitrate, has_lyrics, updated_version
                FROM track_cache
                ORDER BY path ASC
                """
            ).fetchall()
            removed_ids = []
        else:
            full_sync = False
            rows = conn.execute(
                """
                SELECT path, duration, title, artist, album, folder_name, format, file_size, bitrate, has_lyrics, updated_version
                FROM track_cache
                WHERE COALESCE(updated_version, 1) > ?
                ORDER BY path ASC
                """,
                (since_ver,),
            ).fetchall()
            rem_rows = conn.execute(
                "SELECT track_path FROM catalog_removals WHERE version > ? ORDER BY version ASC",
                (since_ver,),
            ).fetchall()
            removed_ids = [
                r["track_path"]
                for r in rem_rows
                if auth_utils.user_can_access_track(g.user, r["track_path"])
            ]

        tracks = []
        for r in rows:
            rel = r["path"].replace("\\", "/")
            if not auth_utils.user_can_access_track(g.user, rel):
                continue
            tracks.append(
                {
                    "id": rel,
                    "path": rel,
                    "track_path": rel,
                    "title": r["title"] or library_scanner.parse_track_name(rel)[0],
                    "artist": r["artist"] or library_scanner.parse_track_name(rel)[1],
                    "album": r["album"] or "",
                    "source": r["folder_name"] or library_scanner.get_track_source(rel),
                    "duration": r["duration"],
                    "format": r["format"] or "",
                    "file_size": r["file_size"] or 0,
                    "bitrate": r["bitrate"] or 0,
                    "has_lyrics": bool(r["has_lyrics"]),
                }
            )

        resp = make_response(
            jsonify(
                {
                    "catalog_version": cur_version,
                    "full_sync": full_sync,
                    "tracks": tracks,
                    "removed_ids": removed_ids,
                }
            ),
            200,
        )
        resp.headers["ETag"] = etag
        resp.headers["Cache-Control"] = "private, max-age=0, must-revalidate"
        return resp
    finally:
        conn.close()


@library_bp.route("/api/v2/catalog/sources", methods=["GET"])
@auth_utils.require_auth
def v2_get_sources():
    """List sources with classification, track count (single SQL JOIN/GROUP BY), and access indicator."""
    conn = runtime_state.call_hook("get_db")
    try:
        library_scanner.ensure_catalog_fresh(conn)
        rows = conn.execute(
            """
            SELECT sf.*, COUNT(tc.path) as cached_track_count
            FROM source_folders sf
            LEFT JOIN track_cache tc
              ON tc.folder_name = COALESCE(NULLIF(sf.folder_name, ''), sf.name)
            GROUP BY sf.id
            ORDER BY sf.display_name COLLATE NOCASE ASC
            """
        ).fetchall()

        result = []
        for r in rows:
            s_name = r["folder_name"] if ("folder_name" in r.keys() and r["folder_name"]) else r["name"]
            d_name = r["display_name"] or s_name
            classification = r["classification"] or "unclassified"
            has_access = auth_utils.user_has_source_access(g.user, s_name)
            track_count = int(r["cached_track_count"] or 0) if has_access else 0

            art_id = None
            if "artist_id" in r.keys() and r["artist_id"]:
                art_id = str(r["artist_id"])
            elif "mapped_artist_id" in r.keys() and r["mapped_artist_id"]:
                art_id = str(r["mapped_artist_id"])

            result.append(
                {
                    "id": r["id"],
                    "name": s_name,
                    "display_name": d_name,
                    "classification": classification,
                    "artist_id": art_id,
                    "has_access": has_access,
                    "track_count": track_count,
                }
            )
        return jsonify({"sources": result})
    finally:
        conn.close()


@library_bp.route("/api/v2/catalog/sources/<int:source_id>", methods=["PUT"])
@auth_utils.require_admin
def v2_update_source(source_id):
    """Admin endpoint to classify or reclassify source folder."""
    conn = runtime_state.call_hook("get_db")
    try:
        sf = conn.execute("SELECT * FROM source_folders WHERE id = ?", (source_id,)).fetchone()
        if not sf:
            return jsonify({"error": "Source folder not found"}), 404

        data = request.get_json(force=True, silent=True) or {}
        new_class = data.get("classification")
        new_display = data.get("display_name")
        new_artist_id = data.get("artist_id")

        if new_class and new_class not in ("artist", "playlist", "unclassified"):
            return jsonify({"error": "Classification must be 'artist', 'playlist', or 'unclassified'"}), 400

        classification = new_class if new_class is not None else sf["classification"]
        display_name = (
            new_display.strip() if (new_display is not None and new_display.strip()) else sf["display_name"]
        )
        artist_id = (
            str(new_artist_id)
            if new_artist_id is not None
            else (str(sf["artist_id"]) if "artist_id" in sf.keys() and sf["artist_id"] else None)
        )
        s_name = sf["folder_name"] if ("folder_name" in sf.keys() and sf["folder_name"]) else sf["name"]

        if classification == "artist":
            if not artist_id:
                existing_art = conn.execute(
                    "SELECT id FROM artists WHERE LOWER(name) = LOWER(?)", (display_name,)
                ).fetchone()
                if existing_art:
                    artist_id = str(existing_art["id"])
                else:
                    cur = conn.execute("INSERT OR IGNORE INTO artists (name, bio) VALUES (?, '')", (display_name,))
                    if cur.lastrowid:
                        artist_id = str(cur.lastrowid)
                    else:
                        row = conn.execute(
                            "SELECT id FROM artists WHERE LOWER(name) = LOWER(?)", (display_name,)
                        ).fetchone()
                        artist_id = str(row["id"]) if row else None

        if classification == "playlist":
            folder_pl_id = str(uuid.uuid5(uuid.NAMESPACE_DNS, f"sangita:source_folder:{s_name}"))
            conn.execute(
                """
                INSERT INTO playlists (id, owner, title, description, visibility, is_folder_playlist, source_folder_id)
                VALUES (?, 'system', ?, '', 'public', 1, ?)
                ON CONFLICT(id) DO UPDATE SET
                    title = excluded.title,
                    description = excluded.description,
                    source_folder_id = excluded.source_folder_id,
                    updated_at = CURRENT_TIMESTAMP
                """,
                (folder_pl_id, display_name, sf["id"]),
            )
        else:
            conn.execute("DELETE FROM playlists WHERE source_folder_id = ? AND is_folder_playlist = 1", (sf["id"],))

        conn.execute(
            """
            UPDATE source_folders
            SET classification = ?, display_name = ?, artist_id = ?, updated_at = CURRENT_TIMESTAMP
            WHERE id = ?
            """,
            (classification, display_name, artist_id, source_id),
        )
        library_scanner.sync_fts_entities(conn)
        conn.commit()

        updated = conn.execute("SELECT * FROM source_folders WHERE id = ?", (source_id,)).fetchone()
        return jsonify(
            {
                "id": updated["id"],
                "name": updated["folder_name"]
                if "folder_name" in updated.keys() and updated["folder_name"]
                else updated["name"],
                "display_name": updated["display_name"],
                "classification": updated["classification"],
                "artist_id": str(updated["artist_id"]) if updated["artist_id"] else None,
            }
        )
    finally:
        conn.close()


def _fetch_artists_with_counts(conn, user, saved_only=False):
    """Single-query JOIN/GROUP BY across artists, source_folders, and track_cache."""
    library_scanner.ensure_catalog_fresh(conn)
    username = user.get("username", "admin")
    is_admin = user.get("role") == "admin"

    saved_rows = conn.execute(
        "SELECT artist_id FROM user_saved_artists WHERE username = ?", (username,)
    ).fetchall()
    saved_ids = {r["artist_id"] for r in saved_rows}

    join_saved = (
        "JOIN user_saved_artists usa ON usa.artist_id = a.id AND usa.username = ?"
        if saved_only
        else ""
    )
    params = (username,) if saved_only else ()

    rows = conn.execute(
        f"""
        SELECT a.id, a.name, a.bio, a.image_url,
               tc.folder_name as track_folder,
               COUNT(tc.path) as folder_track_count,
               MIN(tc.path) as first_track_path
        FROM artists a
        {join_saved}
        LEFT JOIN source_folders sf
          ON sf.classification = 'artist'
         AND (sf.mapped_artist_id = a.id
              OR sf.mapped_artist_name = a.name
              OR sf.artist_id = CAST(a.id AS TEXT)
              OR sf.display_name = a.name)
        LEFT JOIN track_cache tc
          ON tc.folder_name = sf.folder_name
        GROUP BY a.id, tc.folder_name
        ORDER BY a.name COLLATE NOCASE ASC, tc.folder_name ASC
        """,
        params,
    ).fetchall()

    aggregated = {}
    for r in rows:
        aid = r["id"]
        entry = aggregated.get(aid)
        if entry is None:
            entry = {
                "id": str(aid),
                "raw_id": aid,
                "name": r["name"],
                "bio": r["bio"] or "",
                "image_url": r["image_url"],
                "track_count": 0,
                "first_track": None,
                "is_saved": aid in saved_ids,
            }
            aggregated[aid] = entry

        fld = r["track_folder"]
        cnt = int(r["folder_track_count"] or 0)
        if fld and cnt > 0 and (is_admin or auth_utils.user_has_source_access(user, fld)):
            entry["track_count"] += cnt
            if entry["first_track"] is None and r["first_track_path"]:
                entry["first_track"] = r["first_track_path"]

    result = []
    for entry in aggregated.values():
        if saved_only and entry["track_count"] == 0:
            continue
        if not saved_only and not is_admin and entry["track_count"] == 0:
            continue
        img = entry["image_url"]
        if not img and entry["first_track"]:
            img = f"/api/cover/{urllib.parse.quote(entry['first_track'])}"
        result.append(
            {
                "id": entry["id"],
                "name": entry["name"],
                "bio": entry["bio"],
                "image_url": img,
                "track_count": entry["track_count"],
                "is_saved": entry["is_saved"],
            }
        )
    return result


@library_bp.route("/api/v2/library/artists", methods=["GET"])
@auth_utils.require_auth
def v2_get_library_artists():
    conn = runtime_state.call_hook("get_db")
    try:
        return jsonify({"artists": _fetch_artists_with_counts(conn, g.user, saved_only=True)})
    finally:
        conn.close()


@library_bp.route("/api/v2/artists/<id>/save", methods=["POST"])
@auth_utils.require_auth
def v2_save_artist(id):
    username = g.user.get("username", "admin")
    conn = runtime_state.call_hook("get_db")
    try:
        art = conn.execute("SELECT id, name FROM artists WHERE id = ? OR name = ?", (id, id)).fetchone()
        if not art:
            return jsonify({"error": "Artist not found"}), 404

        detail = v2_get_artist(str(art["id"]))
        if isinstance(detail, tuple):
            return detail

        art_id = int(art["id"])
        conn.execute(
            "INSERT OR IGNORE INTO user_saved_artists (username, artist_id) VALUES (?, ?)",
            (username, art_id),
        )
        conn.commit()
        return jsonify({"status": "saved", "artist_id": id}), 200
    finally:
        conn.close()


@library_bp.route("/api/v2/artists/<id>/save", methods=["DELETE"])
@auth_utils.require_auth
def v2_unsave_artist(id):
    username = g.user.get("username", "admin")
    conn = runtime_state.call_hook("get_db")
    try:
        art = conn.execute("SELECT id FROM artists WHERE id = ? OR name = ?", (id, id)).fetchone()
        if art:
            conn.execute(
                "DELETE FROM user_saved_artists WHERE username = ? AND artist_id = ?",
                (username, art["id"]),
            )
            conn.commit()
        elif str(id).isdigit():
            conn.execute(
                "DELETE FROM user_saved_artists WHERE username = ? AND artist_id = ?",
                (username, int(id)),
            )
            conn.commit()
        return jsonify({"status": "removed", "artist_id": id}), 200
    finally:
        conn.close()


@library_bp.route("/api/v2/artists", methods=["GET"])
@auth_utils.require_auth
def v2_get_artists():
    conn = runtime_state.call_hook("get_db")
    try:
        return jsonify({"artists": _fetch_artists_with_counts(conn, g.user, saved_only=False)})
    finally:
        conn.close()


@library_bp.route("/api/v2/artists/<artist_id>", methods=["GET"])
@auth_utils.require_auth
def v2_get_artist(artist_id):
    """Retrieve artist info and accessible tracks via single SQL JOIN."""
    conn = runtime_state.call_hook("get_db")
    try:
        library_scanner.ensure_catalog_fresh(conn)
        art = conn.execute(
            "SELECT id, name, bio, image_url FROM artists WHERE id = ? OR name = ?",
            (artist_id, artist_id),
        ).fetchone()
        if not art:
            return jsonify({"error": "Artist not found"}), 404

        is_admin = g.user.get("role") == "admin"
        art_name = art["name"]

        rows = conn.execute(
            """
            SELECT tc.path, tc.title, tc.artist, tc.duration, tc.folder_name
            FROM source_folders sf
            JOIN track_cache tc ON tc.folder_name = sf.folder_name
            WHERE sf.classification = 'artist'
              AND (sf.mapped_artist_id = ? OR sf.mapped_artist_name = ? OR sf.artist_id = ? OR sf.display_name = ?)
            ORDER BY tc.path ASC
            """,
            (art["id"], art_name, str(art["id"]), art_name),
        ).fetchall()

        tracks_list = []
        for r in rows:
            s_name = r["folder_name"] or library_scanner.get_track_source(r["path"])
            if is_admin or auth_utils.user_has_source_access(g.user, s_name):
                fb_title, fb_art = library_scanner.parse_track_name(r["path"])
                t_art = r["artist"] or fb_art
                tracks_list.append(
                    {
                        "path": r["path"],
                        "title": r["title"] or fb_title,
                        "artist": t_art if t_art != "Unknown Artist" else art_name,
                        "duration": r["duration"],
                    }
                )

        if not is_admin and len(tracks_list) == 0:
            return jsonify({"error": "Artist not found"}), 404

        img = art["image_url"]
        if not img and tracks_list:
            img = f"/api/cover/{urllib.parse.quote(tracks_list[0]['path'])}"

        return jsonify(
            {
                "id": str(art["id"]),
                "name": art["name"],
                "bio": art["bio"] or "",
                "image_url": img,
                "track_count": len(tracks_list),
                "tracks": tracks_list,
            }
        )
    finally:
        conn.close()


@library_bp.route("/api/v2/artists", methods=["POST"])
@auth_utils.require_admin
def v2_create_artist():
    data = request.get_json(force=True, silent=True) or {}
    name = (data.get("name") or "").strip()
    if not name:
        return jsonify({"error": "Artist name is required"}), 400
    bio = (data.get("bio") or "").strip()
    image_url = data.get("image_url")

    conn = runtime_state.call_hook("get_db")
    try:
        existing = conn.execute(
            "SELECT id FROM artists WHERE LOWER(name) = LOWER(?)", (name,)
        ).fetchone()
        if existing:
            return jsonify({"error": f"Artist '{name}' already exists"}), 400

        cur = conn.execute(
            "INSERT INTO artists (name, bio, image_url) VALUES (?, ?, ?)",
            (name, bio, image_url),
        )
        artist_id = str(cur.lastrowid)
        library_scanner.sync_fts_entities(conn)
        conn.commit()
        return (
            jsonify(
                {
                    "id": artist_id,
                    "name": name,
                    "bio": bio,
                    "image_url": image_url,
                    "track_count": 0,
                }
            ),
            201,
        )
    finally:
        conn.close()


@library_bp.route("/api/v2/artists/<artist_id>/add-to-playlist", methods=["POST"])
@auth_utils.require_auth
def v2_artist_add_to_playlist(artist_id):
    username = g.user.get("username", "admin")
    is_admin = g.user.get("role") == "admin"
    conn = runtime_state.call_hook("get_db")
    try:
        library_scanner.ensure_catalog_fresh(conn)
        art = conn.execute(
            "SELECT id, name, bio, image_url FROM artists WHERE id = ? OR name = ?",
            (artist_id, artist_id),
        ).fetchone()
        if not art:
            return jsonify({"error": "Artist not found"}), 404

        art_id = str(art["id"])
        art_name = art["name"]

        data = request.get_json(force=True, silent=True) or {}
        playlist_id = data.get("playlist_id")
        new_playlist_title = data.get("new_playlist_title")
        description = (data.get("description") or "").strip()
        visibility = data.get("visibility", "private")
        if visibility not in ("private", "public"):
            visibility = "private"

        if not playlist_id and not new_playlist_title:
            return (
                jsonify({"error": "Either 'playlist_id' or 'new_playlist_title' must be provided"}),
                400,
            )

        if new_playlist_title:
            title = auth_utils.sanitize_name(new_playlist_title)
            if not title or title in ("Favorites", "Library"):
                return jsonify({"error": "Invalid playlist title"}), 400

            existing = conn.execute(
                "SELECT id FROM playlists WHERE owner = ? AND LOWER(title) = LOWER(?)",
                (username, title),
            ).fetchone()
            if existing:
                return jsonify({"error": "A playlist with this title already exists"}), 409

            target_id = str(uuid.uuid4())
            conn.execute(
                """
                INSERT INTO playlists (id, owner, title, description, visibility, is_folder_playlist)
                VALUES (?, ?, ?, ?, ?, 0)
                """,
                (target_id, username, title, description, visibility),
            )
            conn.execute(
                """
                INSERT INTO user_playlists (username, name, visibility)
                VALUES (?, ?, ?)
                ON CONFLICT(username, name) DO UPDATE SET visibility = excluded.visibility
                """,
                (username, title, visibility),
            )
            target_title = title
        else:
            pl = conn.execute("SELECT * FROM playlists WHERE id = ?", (playlist_id,)).fetchone()
            if not pl:
                return jsonify({"error": "Playlist not found"}), 404
            if pl["owner"] != username or pl["is_folder_playlist"]:
                return (
                    jsonify(
                        {"error": "Forbidden - Playlist must be owned by user and not a folder playlist"}
                    ),
                    403,
                )
            target_id = pl["id"]
            target_title = pl["title"]

        rows = conn.execute(
            """
            SELECT tc.path, tc.folder_name
            FROM source_folders sf
            JOIN track_cache tc ON tc.folder_name = sf.folder_name
            WHERE sf.classification = 'artist'
              AND (sf.mapped_artist_id = ? OR sf.mapped_artist_name = ? OR sf.artist_id = ? OR sf.display_name = ?)
            ORDER BY tc.path ASC
            """,
            (art["id"], art_name, art_id, art_name),
        ).fetchall()

        tracks_to_add = []
        seen = set()
        for r in rows:
            rel_path = r["path"]
            s_name = r["folder_name"] or library_scanner.get_track_source(rel_path)
            if (is_admin or auth_utils.user_has_source_access(g.user, s_name)) and rel_path not in seen:
                if auth_utils.user_can_access_track(g.user, rel_path):
                    seen.add(rel_path)
                    tracks_to_add.append(rel_path)

        for trk in conn.execute(
            "SELECT path FROM track_cache WHERE LOWER(artist) = LOWER(?)", (art_name,)
        ).fetchall():
            tp = trk["path"]
            if tp not in seen and auth_utils.user_can_access_track(g.user, tp):
                seen.add(tp)
                tracks_to_add.append(tp)

        existing_set = {
            r["track_path"]
            for r in conn.execute(
                "SELECT track_path FROM playlist_tracks_v2 WHERE playlist_id = ?", (target_id,)
            ).fetchall()
        }
        max_pos_row = conn.execute(
            "SELECT MAX(position) as max_pos FROM playlist_tracks_v2 WHERE playlist_id = ?",
            (target_id,),
        ).fetchone()
        current_pos = (
            (max_pos_row["max_pos"] + 1) if (max_pos_row and max_pos_row["max_pos"] is not None) else 0
        )

        tracks_added = 0
        duplicates_skipped = 0
        for tp in tracks_to_add:
            if tp in existing_set:
                duplicates_skipped += 1
                continue
            conn.execute(
                "INSERT INTO playlist_tracks_v2 (playlist_id, track_path, position) VALUES (?, ?, ?)",
                (target_id, tp, current_pos),
            )
            conn.execute(
                "INSERT OR IGNORE INTO playlist_tracks (username, playlist_name, track_path, position) VALUES (?, ?, ?, ?)",
                (username, target_title, tp, current_pos),
            )
            existing_set.add(tp)
            current_pos += 1
            tracks_added += 1

        conn.execute("UPDATE playlists SET updated_at = CURRENT_TIMESTAMP WHERE id = ?", (target_id,))
        conn.commit()

        return (
            jsonify(
                {
                    "status": "added",
                    "playlist_id": target_id,
                    "tracks_added": tracks_added,
                    "duplicates_skipped": duplicates_skipped,
                    "total_tracks": len(existing_set),
                }
            ),
            200,
        )
    finally:
        conn.close()


@library_bp.route("/api/v2/library/tracks", methods=["GET"])
@auth_utils.require_auth
def v2_get_library_tracks():
    username = g.user.get("username", "admin")
    conn = runtime_state.call_hook("get_db")
    try:
        fav_paths = {
            r["track_path"]
            for r in conn.execute(
                "SELECT track_path FROM playlist_tracks WHERE username = ? AND playlist_name = 'Favorites'",
                (username,),
            ).fetchall()
        }
        rows = conn.execute(
            "SELECT track_path, added_at FROM user_saved_tracks WHERE username = ? ORDER BY added_at DESC",
            (username,),
        ).fetchall()

        result = []
        for r in rows:
            tp = r["track_path"]
            if not auth_utils.user_can_access_track(g.user, tp):
                continue
            info = auth_utils.get_track_info(tp)
            result.append(
                {
                    "track_path": tp,
                    "title": info["title"],
                    "artist": info["artist"],
                    "duration": info["duration"],
                    "is_favorite": tp in fav_paths,
                    "added_at": r["added_at"],
                }
            )
        return jsonify({"tracks": result}), 200
    finally:
        conn.close()


@library_bp.route("/api/v2/library/tracks", methods=["POST"])
@auth_utils.require_auth
def v2_save_library_track():
    username = g.user.get("username", "admin")
    data = request.get_json(force=True, silent=True) or {}
    track_path = data.get("track_path")
    if not track_path or not isinstance(track_path, str) or not track_path.strip():
        return jsonify({"error": "track_path is required"}), 400

    safe = os.path.normpath(track_path.strip()).replace("\\", "/")
    if safe.startswith("..") or os.path.isabs(safe):
        return jsonify({"error": "Invalid track path"}), 400
    if not auth_utils.user_can_access_track(g.user, safe):
        return jsonify({"error": "Access denied to track source"}), 403

    music_dir = runtime_state.MUSIC_DIR
    full_path = os.path.realpath(os.path.join(music_dir, safe))
    music_root = os.path.realpath(music_dir)
    if (
        not full_path.startswith(music_root + os.sep)
        or not os.path.isfile(full_path)
        or not full_path.lower().endswith(runtime_state.AUDIO_EXTS)
    ):
        return jsonify({"error": "Audio file not found"}), 404

    conn = runtime_state.call_hook("get_db")
    try:
        conn.execute(
            "INSERT OR IGNORE INTO user_saved_tracks (username, track_path) VALUES (?, ?)",
            (username, safe),
        )
        is_favorite = data.get("is_favorite")
        if is_favorite is True or data.get("favorite") is True:
            conn.execute(
                "INSERT OR IGNORE INTO playlist_tracks (username, playlist_name, track_path) VALUES (?, 'Favorites', ?)",
                (username, safe),
            )
        elif is_favorite is False or data.get("favorite") is False:
            conn.execute(
                "DELETE FROM playlist_tracks WHERE username = ? AND playlist_name = 'Favorites' AND track_path = ?",
                (username, safe),
            )
        conn.commit()
        fav_check = conn.execute(
            "SELECT 1 FROM playlist_tracks WHERE username = ? AND playlist_name = 'Favorites' AND track_path = ?",
            (username, safe),
        ).fetchone()
        return (
            jsonify(
                {
                    "status": "saved",
                    "track_path": safe,
                    "is_favorite": bool(fav_check),
                }
            ),
            200,
        )
    finally:
        conn.close()


@library_bp.route("/api/v2/library/tracks", methods=["DELETE"])
@auth_utils.require_auth
def v2_remove_library_track():
    username = g.user.get("username", "admin")
    track_path = request.args.get("track_path")
    if not track_path:
        data = request.get_json(force=True, silent=True) or {}
        track_path = data.get("track_path")

    if not track_path or not isinstance(track_path, str) or not track_path.strip():
        return jsonify({"error": "track_path is required"}), 400

    track_path = track_path.strip()
    safe = os.path.normpath(track_path).replace("\\", "/")
    conn = runtime_state.call_hook("get_db")
    try:
        conn.execute(
            "DELETE FROM user_saved_tracks WHERE username = ? AND (track_path = ? OR track_path = ?)",
            (username, safe, track_path),
        )
        conn.commit()
        return jsonify({"status": "removed", "track_path": safe}), 200
    finally:
        conn.close()
