"""Favorites, legacy user-playlists, and v2 playlists routes."""

import os
import uuid

from flask import Blueprint, g, jsonify, request

import auth_utils
import library_scanner
import runtime_state

playlists_bp = Blueprint("playlists", __name__)


@playlists_bp.route("/api/favorites", methods=["GET"])
@auth_utils.require_auth
def get_favorites():
    username = g.user.get("username", "admin")
    conn = runtime_state.call_hook("get_db")
    try:
        rows = conn.execute(
            "SELECT track_path FROM playlist_tracks WHERE username = ? AND playlist_name = 'Favorites' ORDER BY added_at DESC, id DESC",
            (username,),
        ).fetchall()
        return jsonify([r["track_path"] for r in rows])
    finally:
        conn.close()


@playlists_bp.route("/api/favorites/toggle", methods=["POST"])
@auth_utils.require_auth
def toggle_favorite():
    username = g.user.get("username", "admin")
    data = request.get_json(force=True, silent=True) or {}
    track_path = data.get("track_path")
    if not track_path:
        return jsonify({"error": "track_path is required"}), 400

    conn = runtime_state.call_hook("get_db")
    try:
        existing = conn.execute(
            "SELECT id FROM playlist_tracks WHERE username = ? AND playlist_name = 'Favorites' AND track_path = ?",
            (username, track_path),
        ).fetchone()

        if existing:
            conn.execute(
                "DELETE FROM playlist_tracks WHERE username = ? AND playlist_name = 'Favorites' AND track_path = ?",
                (username, track_path),
            )
            conn.commit()
            is_fav = False
        else:
            conn.execute(
                "INSERT INTO playlist_tracks (username, playlist_name, track_path) VALUES (?, 'Favorites', ?)",
                (username, track_path),
            )
            try:
                conn.execute(
                    "INSERT OR IGNORE INTO user_saved_tracks (username, track_path) VALUES (?, ?)",
                    (username, track_path),
                )
            except Exception:
                pass
            conn.commit()
            is_fav = True

        fav_rows = conn.execute(
            "SELECT track_path FROM playlist_tracks WHERE username = ? AND playlist_name = 'Favorites' ORDER BY added_at DESC, id DESC",
            (username,),
        ).fetchall()
        favorites_list = [r["track_path"] for r in fav_rows]

        return jsonify(
            {
                "is_favorite": is_fav,
                "track_path": track_path,
                "favorites": favorites_list,
            }
        )
    finally:
        conn.close()


@playlists_bp.route("/api/favorites/set", methods=["POST"])
@auth_utils.require_auth
def set_favorite():
    """Set a favorite to a desired state; repeating a request is safe."""
    data = request.get_json(silent=True) or {}
    track_path = data.get("track_path")
    desired = data.get("is_favorite")
    if not isinstance(track_path, str) or not track_path.strip() or not isinstance(desired, bool):
        return jsonify({"error": "track_path and boolean is_favorite are required"}), 400
    username = g.user.get("username", "admin")
    conn = runtime_state.call_hook("get_db")
    try:
        if desired:
            conn.execute(
                "INSERT OR IGNORE INTO playlist_tracks (username, playlist_name, track_path) VALUES (?, 'Favorites', ?)",
                (username, track_path),
            )
            try:
                conn.execute(
                    "INSERT OR IGNORE INTO user_saved_tracks (username, track_path) VALUES (?, ?)",
                    (username, track_path),
                )
            except Exception:
                pass
        else:
            conn.execute(
                "DELETE FROM playlist_tracks WHERE username = ? AND playlist_name = 'Favorites' AND track_path = ?",
                (username, track_path),
            )
        conn.commit()
        rows = conn.execute(
            "SELECT track_path FROM playlist_tracks WHERE username = ? AND playlist_name = 'Favorites' ORDER BY added_at DESC, id DESC",
            (username,),
        ).fetchall()
        return jsonify(
            {
                "track_path": track_path,
                "is_favorite": desired,
                "favorites": [row["track_path"] for row in rows],
            }
        )
    finally:
        conn.close()


@playlists_bp.route("/api/user-playlists", methods=["GET"])
@auth_utils.require_auth
def get_user_playlists():
    username = g.user.get("username", "admin")
    conn = runtime_state.call_hook("get_db")
    try:
        created = [
            r["name"]
            for r in conn.execute(
                "SELECT name FROM user_playlists WHERE username = ? ORDER BY name ASC", (username,)
            ).fetchall()
        ]
        tracks_pl = [
            r["playlist_name"]
            for r in conn.execute(
                "SELECT DISTINCT playlist_name FROM playlist_tracks WHERE username = ? AND playlist_name != 'Favorites' ORDER BY playlist_name ASC",
                (username,),
            ).fetchall()
        ]
        all_custom = sorted(list(set(created + tracks_pl)))
        return jsonify({"playlists": all_custom})
    finally:
        conn.close()


@playlists_bp.route("/api/user-playlists", methods=["POST"])
@auth_utils.require_auth
def create_user_playlist():
    username = g.user.get("username", "admin")
    data = request.get_json(force=True, silent=True) or {}
    name = auth_utils.sanitize_name(data.get("name"))
    if not name or name in ("Favorites", "Library"):
        return jsonify({"error": "Invalid playlist name"}), 400

    visibility = data.get("visibility", "private")
    if visibility not in ("private", "public"):
        visibility = "private"
    description = (data.get("description") or "").strip()

    conn = runtime_state.call_hook("get_db")
    try:
        conn.execute(
            "INSERT INTO user_playlists (username, name, visibility) VALUES (?, ?, ?) ON CONFLICT(username, name) DO UPDATE SET visibility = excluded.visibility",
            (username, name, visibility),
        )
        existing_v2 = conn.execute(
            "SELECT id FROM playlists WHERE owner = ? AND title = ? AND is_folder_playlist = 0",
            (username, name),
        ).fetchone()
        if not existing_v2:
            pl_id = str(uuid.uuid4())
            conn.execute(
                """
                INSERT INTO playlists (id, owner, title, description, visibility, is_folder_playlist)
                VALUES (?, ?, ?, ?, ?, 0)
                """,
                (pl_id, username, name, description, visibility),
            )
        else:
            pl_id = existing_v2["id"]
            conn.execute(
                "UPDATE playlists SET visibility = ?, description = ? WHERE id = ?",
                (visibility, description, pl_id),
            )
        library_scanner.sync_fts_entities(conn)
        conn.commit()
        return jsonify(
            {
                "status": "created",
                "name": name,
                "id": pl_id,
                "visibility": visibility,
                "description": description,
            }
        )
    finally:
        conn.close()


@playlists_bp.route("/api/user-playlists/<name>/tracks", methods=["POST"])
@auth_utils.require_auth
def add_track_to_user_playlist(name):
    name = auth_utils.sanitize_name(name)
    if not name or name in ("Favorites", "Library"):
        return jsonify({"error": "Invalid playlist name"}), 400
    username = g.user.get("username", "admin")
    data = request.get_json(force=True, silent=True) or {}
    track_path = data.get("track_path")
    if not track_path or not isinstance(track_path, str) or ".." in track_path or track_path.startswith("/"):
        return jsonify({"error": "track_path is required"}), 400

    music_dir = runtime_state.MUSIC_DIR
    full_path = os.path.join(music_dir, os.path.normpath(track_path))
    real_music_dir = os.path.realpath(music_dir)
    real_target = os.path.realpath(full_path)
    if not (real_target == real_music_dir or real_target.startswith(real_music_dir + os.sep)):
        return jsonify({"error": "Access denied"}), 403
    if not auth_utils.user_can_access_track(g.user, track_path):
        return jsonify({"error": "Access denied to source folder for track"}), 403

    conn = runtime_state.call_hook("get_db")
    try:
        conn.execute(
            "INSERT OR IGNORE INTO playlist_tracks (username, playlist_name, track_path) VALUES (?, ?, ?)",
            (username, name, track_path),
        )
        pl_row = conn.execute(
            "SELECT id FROM playlists WHERE owner = ? AND title = ? AND is_folder_playlist = 0",
            (username, name),
        ).fetchone()
        if pl_row:
            max_p = conn.execute(
                "SELECT COALESCE(MAX(position), -1) as mp FROM playlist_tracks_v2 WHERE playlist_id = ?",
                (pl_row["id"],),
            ).fetchone()["mp"]
            conn.execute(
                "INSERT OR IGNORE INTO playlist_tracks_v2 (playlist_id, track_path, position) VALUES (?, ?, ?)",
                (pl_row["id"], track_path, max_p + 1),
            )
        else:
            pl_id = str(uuid.uuid4())
            conn.execute(
                "INSERT INTO playlists (id, owner, title, description, visibility, is_folder_playlist) VALUES (?, ?, ?, '', 'private', 0)",
                (pl_id, username, name),
            )
            conn.execute(
                "INSERT OR IGNORE INTO playlist_tracks_v2 (playlist_id, track_path, position) VALUES (?, ?, 0)",
                (pl_id, track_path),
            )
        conn.commit()
        return jsonify({"status": "added", "playlist": name, "track_path": track_path})
    finally:
        conn.close()


@playlists_bp.route("/api/user-playlists/<name>/tracks", methods=["DELETE"])
@auth_utils.require_auth
def remove_track_from_user_playlist(name):
    name = auth_utils.sanitize_name(name)
    if not name or name in ("Favorites", "Library"):
        return jsonify({"error": "Invalid playlist name"}), 400
    username = g.user.get("username", "admin")
    data = request.get_json(force=True, silent=True) or {}
    track_path = data.get("track_path") or request.args.get("track_path")
    if not track_path or ".." in track_path or track_path.startswith("/"):
        return jsonify({"error": "track_path is required"}), 400

    conn = runtime_state.call_hook("get_db")
    try:
        conn.execute(
            "DELETE FROM playlist_tracks WHERE username = ? AND playlist_name = ? AND track_path = ?",
            (username, name, track_path),
        )
        pl_row = conn.execute(
            "SELECT id FROM playlists WHERE owner = ? AND title = ? AND is_folder_playlist = 0",
            (username, name),
        ).fetchone()
        if pl_row:
            conn.execute(
                "DELETE FROM playlist_tracks_v2 WHERE playlist_id = ? AND track_path = ?",
                (pl_row["id"], track_path),
            )
        conn.commit()
        return jsonify({"status": "removed", "playlist": name, "track_path": track_path})
    finally:
        conn.close()


@playlists_bp.route("/api/user-playlists/<name>", methods=["DELETE"])
@auth_utils.require_auth
def delete_user_playlist(name):
    name = auth_utils.sanitize_name(name)
    if not name or name in ("Favorites", "Library"):
        return jsonify({"error": "Invalid playlist name"}), 400
    username = g.user.get("username", "admin")
    conn = runtime_state.call_hook("get_db")
    try:
        conn.execute("DELETE FROM user_playlists WHERE username = ? AND name = ?", (username, name))
        conn.execute("DELETE FROM playlist_tracks WHERE username = ? AND playlist_name = ?", (username, name))
        pl_row = conn.execute(
            "SELECT id FROM playlists WHERE owner = ? AND title = ? AND is_folder_playlist = 0",
            (username, name),
        ).fetchone()
        if pl_row:
            conn.execute("DELETE FROM playlist_tracks_v2 WHERE playlist_id = ?", (pl_row["id"],))
            conn.execute("DELETE FROM playlists WHERE id = ?", (pl_row["id"],))
        library_scanner.sync_fts_entities(conn)
        conn.commit()
        return jsonify({"status": "deleted", "name": name, "id": pl_row["id"] if pl_row else None})
    finally:
        conn.close()


@playlists_bp.route("/api/user-playlists/<name>", methods=["PUT"])
@playlists_bp.route("/api/user-playlists", methods=["PUT"])
@auth_utils.require_auth
def update_user_playlist(name=None):
    username = g.user.get("username", "admin")
    data = request.get_json(force=True, silent=True) or {}
    if not name:
        name = data.get("name") or data.get("title")
    name = auth_utils.sanitize_name(name)
    if not name or name in ("Favorites", "Library"):
        return jsonify({"error": "Invalid playlist name"}), 400

    tracks = data.get("tracks")
    if tracks is None:
        tracks = data.get("track_paths") if "track_paths" in data else data.get("track_order")

    music_dir = runtime_state.MUSIC_DIR
    real_music_dir = os.path.realpath(music_dir)
    if tracks is not None:
        if not isinstance(tracks, list):
            return jsonify({"error": "tracks must be a list"}), 400
        for item in tracks:
            tp = item if isinstance(item, str) else (item.get("track_path") if isinstance(item, dict) else None)
            if not tp or not isinstance(tp, str) or ".." in tp or tp.startswith("/"):
                return jsonify({"error": "Invalid track path"}), 400
            full_path = os.path.join(music_dir, os.path.normpath(tp))
            real_target = os.path.realpath(full_path)
            if not (real_target == real_music_dir or real_target.startswith(real_music_dir + os.sep)):
                return jsonify({"error": "Access denied"}), 403
            if not auth_utils.user_can_access_track(g.user, tp):
                return jsonify({"error": "Access denied to source folder for track"}), 403

    conn = runtime_state.call_hook("get_db")
    try:
        pl_row = conn.execute(
            "SELECT id, owner, title FROM playlists WHERE owner = ? AND title = ? AND is_folder_playlist = 0",
            (username, name),
        ).fetchone()

        if tracks is not None:
            conn.execute("DELETE FROM playlist_tracks WHERE username = ? AND playlist_name = ?", (username, name))
            for pos, item in enumerate(tracks):
                tp = item if isinstance(item, str) else item.get("track_path")
                conn.execute(
                    "INSERT INTO playlist_tracks (username, playlist_name, track_path, position) VALUES (?, ?, ?, ?)",
                    (username, name, tp, pos),
                )
            if pl_row:
                conn.execute("DELETE FROM playlist_tracks_v2 WHERE playlist_id = ?", (pl_row["id"],))
                for pos, item in enumerate(tracks):
                    tp = item if isinstance(item, str) else item.get("track_path")
                    conn.execute(
                        "INSERT INTO playlist_tracks_v2 (playlist_id, track_path, position) VALUES (?, ?, ?)",
                        (pl_row["id"], tp, pos),
                    )

        new_name = data.get("new_name") or data.get("new_title")
        if new_name:
            clean_new_name = auth_utils.sanitize_name(new_name)
            if clean_new_name and clean_new_name not in ("Favorites", "Library") and clean_new_name != name:
                conn.execute(
                    "UPDATE user_playlists SET name = ? WHERE username = ? AND name = ?",
                    (clean_new_name, username, name),
                )
                conn.execute(
                    "UPDATE playlist_tracks SET playlist_name = ? WHERE username = ? AND playlist_name = ?",
                    (clean_new_name, username, name),
                )
                if pl_row:
                    conn.execute("UPDATE playlists SET title = ? WHERE id = ?", (clean_new_name, pl_row["id"]))
                name = clean_new_name

        if pl_row:
            vis = data.get("visibility")
            desc = data.get("description")
            if vis in ("private", "public"):
                conn.execute("UPDATE playlists SET visibility = ? WHERE id = ?", (vis, pl_row["id"]))
            if desc is not None:
                conn.execute("UPDATE playlists SET description = ? WHERE id = ?", (desc.strip(), pl_row["id"]))

        library_scanner.sync_fts_entities(conn)
        conn.commit()
        return jsonify({"status": "updated", "playlist": name, "tracks_count": len(tracks) if tracks is not None else 0})
    finally:
        conn.close()


@playlists_bp.route("/api/user-playlists/batch", methods=["POST"])
@auth_utils.require_auth
def create_user_playlist_batch():
    username = g.user.get("username", "admin")
    data = request.get_json(force=True, silent=True) or {}
    name = auth_utils.sanitize_name(data.get("name"))
    track_paths = data.get("tracks") or []
    if not name or name in ("Favorites", "Library"):
        return jsonify({"error": "Invalid playlist name"}), 400

    visibility = data.get("visibility", "private")
    if visibility not in ("private", "public"):
        visibility = "private"
    description = (data.get("description") or "").strip()

    music_dir = runtime_state.MUSIC_DIR
    real_music_dir = os.path.realpath(music_dir)
    for track_path in track_paths:
        if track_path:
            if not isinstance(track_path, str) or ".." in track_path or track_path.startswith("/"):
                return jsonify({"error": "track_path is required"}), 400
            full_path = os.path.join(music_dir, os.path.normpath(track_path))
            real_target = os.path.realpath(full_path)
            if not (real_target == real_music_dir or real_target.startswith(real_music_dir + os.sep)):
                return jsonify({"error": "Access denied"}), 403
            if not auth_utils.user_can_access_track(g.user, track_path):
                return jsonify({"error": "Access denied to source folder for track"}), 403

    conn = runtime_state.call_hook("get_db")
    try:
        conn.execute("INSERT OR IGNORE INTO user_playlists (username, name) VALUES (?, ?)", (username, name))
        existing_v2 = conn.execute(
            "SELECT id FROM playlists WHERE owner = ? AND title = ? AND is_folder_playlist = 0",
            (username, name),
        ).fetchone()
        if existing_v2:
            pl_id = existing_v2["id"]
            conn.execute(
                "UPDATE playlists SET visibility = ?, description = ? WHERE id = ?",
                (visibility, description, pl_id),
            )
        else:
            pl_id = str(uuid.uuid4())
            conn.execute(
                "INSERT INTO playlists (id, owner, title, description, visibility, is_folder_playlist) VALUES (?, ?, ?, ?, ?, 0)",
                (pl_id, username, name, description, visibility),
            )

        for idx, track_path in enumerate(track_paths):
            if track_path:
                conn.execute(
                    "INSERT OR IGNORE INTO playlist_tracks (username, playlist_name, track_path, position) VALUES (?, ?, ?, ?)",
                    (username, name, track_path, idx),
                )
                conn.execute(
                    "INSERT OR IGNORE INTO playlist_tracks_v2 (playlist_id, track_path, position) VALUES (?, ?, ?)",
                    (pl_id, track_path, idx),
                )
        library_scanner.sync_fts_entities(conn)
        conn.commit()
        return jsonify(
            {
                "status": "created",
                "name": name,
                "id": pl_id,
                "tracks_added": len(track_paths),
                "visibility": visibility,
                "description": description,
            }
        )
    finally:
        conn.close()


def _insert_playlist_tracks(conn, user, playlist_id, owner_username, playlist_title, tracks_list):
    inserted = []
    seen = set()
    pos = 0
    music_dir = runtime_state.MUSIC_DIR
    for item in tracks_list:
        track_path = None
        if isinstance(item, str):
            track_path = item
        elif isinstance(item, dict):
            track_path = item.get("track_path") or item.get("path")
        if not track_path or not isinstance(track_path, str) or ".." in track_path or track_path.startswith("/"):
            continue
        if track_path in seen:
            continue
        seen.add(track_path)
        if not auth_utils.user_can_access_track(user, track_path):
            continue

        cur = conn.execute(
            "INSERT INTO playlist_tracks_v2 (playlist_id, track_path, position) VALUES (?, ?, ?)",
            (playlist_id, track_path, pos),
        )
        trk_id = cur.lastrowid
        conn.execute(
            "INSERT OR IGNORE INTO playlist_tracks (username, playlist_name, track_path, position) VALUES (?, ?, ?, ?)",
            (owner_username, playlist_title, track_path, pos),
        )
        info = auth_utils.get_track_info(track_path)
        full_p = os.path.join(music_dir, track_path)
        inserted.append(
            {
                "id": trk_id,
                "position": pos,
                "track_path": track_path,
                "path": track_path,
                "title": info.get("title") or os.path.basename(track_path),
                "artist": info.get("artist") or "Unknown Artist",
                "duration": info.get("duration"),
                "is_available": os.path.isfile(full_p),
            }
        )
        pos += 1
    return inserted


@playlists_bp.route("/api/v2/playlists", methods=["GET"])
@auth_utils.require_auth
def v2_get_playlists():
    conn = runtime_state.call_hook("get_db")
    username = g.user.get("username", "admin")
    is_admin = g.user.get("role") == "admin"
    discover = request.args.get("discover", "").strip().lower() == "true"
    music_dir = runtime_state.MUSIC_DIR
    audio_exts = runtime_state.AUDIO_EXTS
    try:
        needs_reconcile = conn.execute(
            """
            SELECT 1 FROM source_folders sf
            WHERE sf.classification = 'playlist'
              AND NOT EXISTS (
                  SELECT 1 FROM playlists p
                  WHERE p.is_folder_playlist = 1 AND p.source_folder_id = sf.id
              )
            LIMIT 1
            """
        ).fetchone()
        if needs_reconcile:
            runtime_state.call_hook("sync_folder_playlists", conn)

        saved_ids = {
            r["playlist_id"]
            for r in conn.execute(
                "SELECT playlist_id FROM user_saved_playlists WHERE username = ?", (username,)
            ).fetchall()
        }
        granted_ids = {
            r["playlist_id"]
            for r in conn.execute(
                "SELECT playlist_id FROM playlist_access_grants WHERE username = ?", (username,)
            ).fetchall()
        }

        if discover:
            pl_rows = conn.execute(
                """
                SELECT p.*, sf.folder_name as source_folder_name
                FROM playlists p
                LEFT JOIN source_folders sf ON p.source_folder_id = sf.id
                WHERE (p.visibility = 'public' AND p.owner != ? AND p.is_folder_playlist = 0)
                   OR (p.id IN (SELECT playlist_id FROM playlist_access_grants WHERE username = ?) AND p.owner != ?)
                   OR p.is_folder_playlist = 1
                ORDER BY p.title COLLATE NOCASE ASC
                """,
                (username, username, username),
            ).fetchall()
        else:
            pl_rows = conn.execute(
                """
                SELECT p.*, sf.folder_name as source_folder_name
                FROM playlists p
                LEFT JOIN source_folders sf ON p.source_folder_id = sf.id
                WHERE p.owner = ?
                   OR p.id IN (SELECT playlist_id FROM user_saved_playlists WHERE username = ?)
                ORDER BY p.title COLLATE NOCASE ASC
                """,
                (username, username),
            ).fetchall()

        result = []
        for pl in pl_rows:
            is_folder = bool(pl["is_folder_playlist"])
            cover_tracks = []
            if is_folder:
                sf_name = pl["source_folder_name"] or pl["title"]
                if not (is_admin or auth_utils.user_has_source_access(g.user, sf_name)):
                    continue
                track_cnt = 0
                folder_path = os.path.join(music_dir, sf_name)
                if os.path.isdir(folder_path):
                    files = [f for f in sorted(os.listdir(folder_path)) if f.lower().endswith(audio_exts)]
                    track_cnt = len(files)
                    cover_tracks = [f"{sf_name}/{f}" for f in files[:4]]
                elif sf_name == "Library" and os.path.exists(music_dir):
                    files = [
                        f
                        for f in sorted(os.listdir(music_dir))
                        if os.path.isfile(os.path.join(music_dir, f)) and f.lower().endswith(audio_exts)
                    ]
                    track_cnt = len(files)
                    cover_tracks = files[:4]
            else:
                if not is_admin and pl["owner"] != username and pl["visibility"] == "private":
                    if pl["id"] not in granted_ids:
                        continue
                trks = conn.execute(
                    "SELECT track_path FROM playlist_tracks_v2 WHERE playlist_id = ? ORDER BY position ASC",
                    (pl["id"],),
                ).fetchall()
                cover_tracks = [
                    t["track_path"] for t in trks if auth_utils.user_can_access_track(g.user, t["track_path"])
                ][:4]
                if is_admin or pl["owner"] == username:
                    track_cnt = len(trks)
                else:
                    track_cnt = sum(
                        1 for t in trks if auth_utils.user_can_access_track(g.user, t["track_path"])
                    )

            is_owner = pl["owner"] == username
            is_saved = pl["id"] in saved_ids
            is_granted = pl["id"] in granted_ids

            result.append(
                {
                    "id": pl["id"],
                    "title": pl["title"],
                    "description": pl["description"] or "",
                    "owner": pl["owner"],
                    "visibility": pl["visibility"],
                    "is_folder_playlist": is_folder,
                    "is_owner": is_owner,
                    "is_saved": is_saved,
                    "is_granted": is_granted,
                    "is_shared": is_granted,
                    "track_count": track_cnt,
                    "cover_track_path": ",".join(cover_tracks) if cover_tracks else None,
                    "created_at": pl["created_at"],
                    "updated_at": pl["updated_at"],
                }
            )
        return jsonify({"playlists": result})
    finally:
        conn.close()


@playlists_bp.route("/api/v2/playlists", methods=["POST"])
@auth_utils.require_auth
def v2_create_playlist():
    username = g.user.get("username", "admin")
    data = request.get_json(force=True, silent=True) or {}
    title = auth_utils.sanitize_name(data.get("title"))
    if not title or title in ("Favorites", "Library"):
        return jsonify({"error": "Invalid playlist title"}), 400

    description = (data.get("description") or "").strip()
    visibility = data.get("visibility", "private")
    if visibility not in ("private", "public"):
        return jsonify({"error": "Visibility must be 'private' or 'public'"}), 400

    raw_tracks = data.get("tracks")
    if not isinstance(raw_tracks, list):
        raw_tracks = []

    idempotency_key = (
        data.get("idempotency_key")
        or request.headers.get("Idempotency-Key")
        or request.headers.get("X-Idempotency-Key")
    )
    if idempotency_key:
        idempotency_key = str(idempotency_key).strip() or None

    conn = runtime_state.call_hook("get_db")
    try:
        if idempotency_key:
            existing_by_key = conn.execute(
                "SELECT * FROM playlists WHERE owner = ? AND idempotency_key = ?",
                (username, idempotency_key),
            ).fetchone()
            if existing_by_key:
                pl_id = existing_by_key["id"]
                trks = conn.execute(
                    "SELECT id, track_path, position FROM playlist_tracks_v2 WHERE playlist_id = ? ORDER BY position ASC, id ASC",
                    (pl_id,),
                ).fetchall()
                tracks_list = []
                for t in trks:
                    info = auth_utils.get_track_info(t["track_path"])
                    tracks_list.append(
                        {
                            "id": t["id"],
                            "position": t["position"],
                            "track_path": t["track_path"],
                            "path": t["track_path"],
                            "title": info.get("title") or os.path.basename(t["track_path"]),
                            "artist": info.get("artist") or "Unknown Artist",
                            "duration": info.get("duration"),
                            "is_available": True,
                        }
                    )
                return (
                    jsonify(
                        {
                            "id": pl_id,
                            "title": existing_by_key["title"],
                            "description": existing_by_key["description"] or "",
                            "owner": existing_by_key["owner"],
                            "visibility": existing_by_key["visibility"],
                            "is_folder_playlist": bool(existing_by_key["is_folder_playlist"]),
                            "track_count": len(tracks_list),
                            "tracks": tracks_list,
                        }
                    ),
                    200,
                )

        existing = conn.execute(
            "SELECT id FROM playlists WHERE owner = ? AND LOWER(title) = LOWER(?)",
            (username, title),
        ).fetchone()
        if existing:
            return jsonify({"error": "A playlist with this title already exists"}), 409

        pl_id = str(uuid.uuid4())
        conn.execute(
            """
            INSERT INTO playlists (id, owner, title, description, visibility, is_folder_playlist, idempotency_key)
            VALUES (?, ?, ?, ?, ?, 0, ?)
            """,
            (pl_id, username, title, description, visibility, idempotency_key),
        )
        conn.execute(
            """
            INSERT INTO user_playlists (username, name, visibility)
            VALUES (?, ?, ?)
            ON CONFLICT(username, name) DO UPDATE SET visibility = excluded.visibility
            """,
            (username, title, visibility),
        )
        inserted_tracks = _insert_playlist_tracks(conn, g.user, pl_id, username, title, raw_tracks)
        library_scanner.sync_fts_entities(conn)
        conn.commit()

        return (
            jsonify(
                {
                    "id": pl_id,
                    "title": title,
                    "description": description,
                    "owner": username,
                    "visibility": visibility,
                    "is_folder_playlist": False,
                    "track_count": len(inserted_tracks),
                    "tracks": inserted_tracks,
                }
            ),
            201,
        )
    finally:
        conn.close()


@playlists_bp.route("/api/v2/playlists/<playlist_id>/clone", methods=["POST"])
@auth_utils.require_auth
def v2_clone_playlist(playlist_id):
    username = g.user.get("username", "admin")
    data = request.get_json(force=True, silent=True) or {}
    idempotency_key = (
        data.get("idempotency_key")
        or request.headers.get("Idempotency-Key")
        or request.headers.get("X-Idempotency-Key")
    )
    if idempotency_key:
        idempotency_key = str(idempotency_key).strip() or None

    music_dir = runtime_state.MUSIC_DIR
    audio_exts = runtime_state.AUDIO_EXTS
    conn = runtime_state.call_hook("get_db")
    try:
        if idempotency_key:
            existing_by_key = conn.execute(
                "SELECT * FROM playlists WHERE owner = ? AND idempotency_key = ?",
                (username, idempotency_key),
            ).fetchone()
            if existing_by_key:
                pl_id = existing_by_key["id"]
                trks = conn.execute(
                    "SELECT id, track_path, position FROM playlist_tracks_v2 WHERE playlist_id = ? ORDER BY position ASC, id ASC",
                    (pl_id,),
                ).fetchall()
                tracks_list = []
                for t in trks:
                    info = auth_utils.get_track_info(t["track_path"])
                    tracks_list.append(
                        {
                            "id": t["id"],
                            "position": t["position"],
                            "track_path": t["track_path"],
                            "path": t["track_path"],
                            "title": info.get("title") or os.path.basename(t["track_path"]),
                            "artist": info.get("artist") or "Unknown Artist",
                            "duration": info.get("duration"),
                            "is_available": True,
                        }
                    )
                return (
                    jsonify(
                        {
                            "id": pl_id,
                            "title": existing_by_key["title"],
                            "description": existing_by_key["description"] or "",
                            "owner": existing_by_key["owner"],
                            "visibility": existing_by_key["visibility"],
                            "is_folder_playlist": bool(existing_by_key["is_folder_playlist"]),
                            "track_count": len(tracks_list),
                            "tracks": tracks_list,
                        }
                    ),
                    200,
                )

        source_pl = conn.execute(
            """
            SELECT p.*, sf.folder_name as source_folder_name
            FROM playlists p
            LEFT JOIN source_folders sf ON p.source_folder_id = sf.id
            WHERE p.id = ?
            """,
            (playlist_id,),
        ).fetchone()

        if not source_pl and playlist_id.startswith("folder:"):
            folder_name = playlist_id.split("folder:", 1)[1]
            source_pl = conn.execute(
                """
                SELECT p.*, sf.folder_name as source_folder_name
                FROM playlists p
                LEFT JOIN source_folders sf ON p.source_folder_id = sf.id
                WHERE sf.folder_name = ? OR p.title = ?
                """,
                (folder_name, folder_name),
            ).fetchone()

        if not source_pl:
            return jsonify({"error": "Playlist not found"}), 404

        is_folder = bool(source_pl["is_folder_playlist"])
        if not auth_utils.user_has_playlist_access(conn, g.user, source_pl):
            return jsonify({"error": "Playlist not found"}), 404

        raw_title = data.get("title")
        if not raw_title:
            raw_title = source_pl["title"]
            if raw_title in ("Favorites", "Library"):
                raw_title = f"{raw_title} Copy"
        title = auth_utils.sanitize_name(raw_title)
        if not title or title in ("Favorites", "Library"):
            return jsonify({"error": "Invalid playlist title"}), 400

        description = data.get("description")
        description = (source_pl["description"] or "") if description is None else description.strip()
        visibility = data.get("visibility", "private")
        if visibility not in ("private", "public"):
            return jsonify({"error": "Visibility must be 'private' or 'public'"}), 400

        source_tracks = []
        if is_folder:
            sf_name = source_pl["source_folder_name"] or source_pl["title"]
            folder_path = os.path.join(music_dir, sf_name)
            if os.path.isdir(folder_path):
                for f in sorted(os.listdir(folder_path)):
                    if f.lower().endswith(audio_exts):
                        source_tracks.append(f"{sf_name}/{f}")
            elif sf_name == "Library" and os.path.exists(music_dir):
                for f in sorted(os.listdir(music_dir)):
                    if os.path.isfile(os.path.join(music_dir, f)) and f.lower().endswith(audio_exts):
                        source_tracks.append(f)
        else:
            pl_tracks = conn.execute(
                "SELECT track_path FROM playlist_tracks_v2 WHERE playlist_id = ? ORDER BY position ASC, id ASC",
                (source_pl["id"],),
            ).fetchall()
            if not pl_tracks:
                pl_tracks = conn.execute(
                    "SELECT track_path FROM playlist_tracks WHERE username = ? AND playlist_name = ? ORDER BY position ASC, id ASC",
                    (source_pl["owner"], source_pl["title"]),
                ).fetchall()
            source_tracks = [trk["track_path"] for trk in pl_tracks]

        new_pl_id = str(uuid.uuid4())
        conn.execute(
            """
            INSERT INTO playlists (id, owner, title, description, visibility, is_folder_playlist, idempotency_key)
            VALUES (?, ?, ?, ?, ?, 0, ?)
            """,
            (new_pl_id, username, title, description, visibility, idempotency_key),
        )
        conn.execute(
            """
            INSERT INTO user_playlists (username, name, visibility)
            VALUES (?, ?, ?)
            ON CONFLICT(username, name) DO UPDATE SET visibility = excluded.visibility
            """,
            (username, title, visibility),
        )
        inserted_tracks = _insert_playlist_tracks(conn, g.user, new_pl_id, username, title, source_tracks)
        library_scanner.sync_fts_entities(conn)
        conn.commit()

        return (
            jsonify(
                {
                    "id": new_pl_id,
                    "title": title,
                    "description": description,
                    "owner": username,
                    "visibility": visibility,
                    "is_folder_playlist": False,
                    "track_count": len(inserted_tracks),
                    "tracks": inserted_tracks,
                }
            ),
            201,
        )
    finally:
        conn.close()


@playlists_bp.route("/api/v2/playlists/<playlist_id>", methods=["GET"])
@auth_utils.require_auth
def v2_get_playlist_detail(playlist_id):
    conn = runtime_state.call_hook("get_db")
    username = g.user.get("username", "admin")
    is_admin = g.user.get("role") == "admin"
    music_dir = runtime_state.MUSIC_DIR
    audio_exts = runtime_state.AUDIO_EXTS
    try:
        pl = conn.execute(
            """
            SELECT p.*, sf.folder_name as source_folder_name
            FROM playlists p
            LEFT JOIN source_folders sf ON p.source_folder_id = sf.id
            WHERE p.id = ?
            """,
            (playlist_id,),
        ).fetchone()
        if not pl:
            return jsonify({"error": "Playlist not found"}), 404

        is_owner = pl["owner"] == username
        is_folder = bool(pl["is_folder_playlist"])
        if not auth_utils.user_has_playlist_access(conn, g.user, pl):
            return jsonify({"error": "Playlist not found"}), 404

        is_saved = bool(
            conn.execute(
                "SELECT 1 FROM user_saved_playlists WHERE username = ? AND playlist_id = ?",
                (username, pl["id"]),
            ).fetchone()
        )
        is_granted = bool(
            conn.execute(
                "SELECT 1 FROM playlist_access_grants WHERE username = ? AND playlist_id = ?",
                (username, pl["id"]),
            ).fetchone()
        )

        tracks = []
        unavailable_count = 0

        if is_folder:
            sf_name = pl["source_folder_name"] or pl["title"]
            folder_path = os.path.join(music_dir, sf_name)
            if os.path.isdir(folder_path):
                for idx, f in enumerate(sorted(os.listdir(folder_path))):
                    if f.lower().endswith(audio_exts):
                        rel_path = f"{sf_name}/{f}"
                        info = auth_utils.get_track_info(rel_path)
                        tracks.append(
                            {
                                "position": idx,
                                "track_path": rel_path,
                                "title": info["title"],
                                "artist": info["artist"],
                                "duration": info["duration"],
                                "is_available": True,
                            }
                        )
            elif sf_name == "Library" and os.path.exists(music_dir):
                for idx, f in enumerate(sorted(os.listdir(music_dir))):
                    if os.path.isfile(os.path.join(music_dir, f)) and f.lower().endswith(audio_exts):
                        info = auth_utils.get_track_info(f)
                        tracks.append(
                            {
                                "position": idx,
                                "track_path": f,
                                "title": info["title"],
                                "artist": info["artist"],
                                "duration": info["duration"],
                                "is_available": True,
                            }
                        )
        else:
            pl_tracks = conn.execute(
                "SELECT id, track_path, position FROM playlist_tracks_v2 WHERE playlist_id = ? ORDER BY position ASC, id ASC",
                (playlist_id,),
            ).fetchall()
            for trk in pl_tracks:
                tp = trk["track_path"]
                accessible = auth_utils.user_can_access_track(g.user, tp)
                file_exists = os.path.isfile(os.path.join(music_dir, tp))

                if is_owner or is_admin or is_saved:
                    available = accessible and file_exists
                    if not available:
                        unavailable_count += 1
                    info = auth_utils.get_track_info(tp)
                    tracks.append(
                        {
                            "id": trk["id"],
                            "position": trk["position"],
                            "track_path": tp,
                            "title": info["title"],
                            "artist": info["artist"],
                            "duration": info["duration"],
                            "is_available": available,
                        }
                    )
                else:
                    if accessible and file_exists:
                        info = auth_utils.get_track_info(tp)
                        tracks.append(
                            {
                                "id": trk["id"],
                                "position": trk["position"],
                                "track_path": tp,
                                "title": info["title"],
                                "artist": info["artist"],
                                "duration": info["duration"],
                                "is_available": True,
                            }
                        )
                    else:
                        unavailable_count += 1

        return jsonify(
            {
                "id": pl["id"],
                "title": pl["title"],
                "description": pl["description"] or "",
                "owner": pl["owner"],
                "visibility": pl["visibility"],
                "is_folder_playlist": is_folder,
                "is_owner": is_owner,
                "is_saved": is_saved,
                "is_granted": is_granted,
                "is_shared": is_granted,
                "track_count": len(tracks),
                "unavailable_count": unavailable_count,
                "tracks": tracks,
                "created_at": pl["created_at"],
                "updated_at": pl["updated_at"],
            }
        )
    finally:
        conn.close()


@playlists_bp.route("/api/v2/playlists/<playlist_id>", methods=["PUT"])
@auth_utils.require_auth
def v2_update_playlist(playlist_id):
    conn = runtime_state.call_hook("get_db")
    username = g.user.get("username", "admin")
    is_admin = g.user.get("role") == "admin"
    try:
        pl = conn.execute("SELECT * FROM playlists WHERE id = ?", (playlist_id,)).fetchone()
        if not pl:
            return jsonify({"error": "Playlist not found"}), 404
        if pl["owner"] != username and not is_admin:
            return jsonify({"error": "Forbidden - Only owner or admin can update this playlist"}), 403

        data = request.get_json(force=True, silent=True) or {}
        new_title = data.get("title")
        new_desc = data.get("description")
        new_vis = data.get("visibility")
        track_order = data.get("tracks") or data.get("track_order") or data.get("track_paths")

        old_title = pl["title"]
        title = pl["title"]
        if new_title is not None:
            t = auth_utils.sanitize_name(new_title)
            if not t or t in ("Favorites", "Library"):
                return jsonify({"error": "Invalid playlist title"}), 400
            existing = conn.execute(
                "SELECT id FROM playlists WHERE owner = ? AND LOWER(title) = LOWER(?) AND id != ?",
                (pl["owner"], t, playlist_id),
            ).fetchone()
            if existing:
                return jsonify({"error": "A playlist with this title already exists"}), 409
            title = t

        description = pl["description"] if new_desc is None else new_desc.strip()
        visibility = pl["visibility"]
        if new_vis is not None:
            if new_vis not in ("private", "public"):
                return jsonify({"error": "Visibility must be 'private' or 'public'"}), 400
            visibility = new_vis

        if pl["is_folder_playlist"] and track_order is not None:
            return jsonify({"error": "Cannot reorder tracks in a folder playlist"}), 400

        conn.execute(
            "UPDATE playlists SET title = ?, description = ?, visibility = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
            (title, description, visibility, playlist_id),
        )

        if track_order is not None and not pl["is_folder_playlist"]:
            for pos, item in enumerate(track_order):
                tp = item if isinstance(item, str) else item.get("track_path")
                if tp:
                    conn.execute(
                        "UPDATE playlist_tracks_v2 SET position = ? WHERE playlist_id = ? AND track_path = ?",
                        (pos, playlist_id, tp),
                    )
                    conn.execute(
                        "UPDATE playlist_tracks SET position = ? WHERE username = ? AND playlist_name = ? AND track_path = ?",
                        (pos, pl["owner"], title, tp),
                    )

        if new_title is not None and title != old_title:
            conn.execute(
                "UPDATE user_playlists SET name = ? WHERE username = ? AND name = ?",
                (title, pl["owner"], old_title),
            )
            conn.execute(
                "UPDATE playlist_tracks SET playlist_name = ? WHERE username = ? AND playlist_name = ?",
                (title, pl["owner"], old_title),
            )

        library_scanner.sync_fts_entities(conn)
        conn.commit()
        updated = conn.execute("SELECT * FROM playlists WHERE id = ?", (playlist_id,)).fetchone()
        return jsonify(
            {
                "id": updated["id"],
                "title": updated["title"],
                "description": updated["description"] or "",
                "owner": updated["owner"],
                "visibility": updated["visibility"],
                "is_folder_playlist": bool(updated["is_folder_playlist"]),
                "updated_at": updated["updated_at"],
            }
        )
    finally:
        conn.close()


@playlists_bp.route("/api/v2/playlists/<playlist_id>", methods=["DELETE"])
@auth_utils.require_auth
def v2_delete_playlist(playlist_id):
    conn = runtime_state.call_hook("get_db")
    username = g.user.get("username", "admin")
    is_admin = g.user.get("role") == "admin"
    try:
        pl = conn.execute("SELECT * FROM playlists WHERE id = ?", (playlist_id,)).fetchone()
        if not pl:
            return jsonify({"error": "Playlist not found"}), 404
        if pl["owner"] != username and not is_admin:
            return jsonify({"error": "Forbidden - Only owner or admin can delete this playlist"}), 403
        if pl["is_folder_playlist"] and not is_admin:
            return jsonify({"error": "Forbidden - Only admin can delete folder playlists"}), 403

        conn.execute("DELETE FROM playlist_tracks_v2 WHERE playlist_id = ?", (playlist_id,))
        conn.execute("DELETE FROM user_saved_playlists WHERE playlist_id = ?", (playlist_id,))
        conn.execute("DELETE FROM playlist_access_grants WHERE playlist_id = ?", (playlist_id,))
        conn.execute("DELETE FROM playlists WHERE id = ?", (playlist_id,))
        conn.execute("DELETE FROM user_playlists WHERE username = ? AND name = ?", (pl["owner"], pl["title"]))
        conn.execute("DELETE FROM playlist_tracks WHERE username = ? AND playlist_name = ?", (pl["owner"], pl["title"]))
        library_scanner.sync_fts_entities(conn)
        conn.commit()
        return jsonify({"status": "deleted", "id": playlist_id})
    finally:
        conn.close()


@playlists_bp.route("/api/v2/playlists/<playlist_id>/tracks", methods=["POST"])
@auth_utils.require_auth
def v2_add_playlist_track(playlist_id):
    conn = runtime_state.call_hook("get_db")
    username = g.user.get("username", "admin")
    is_admin = g.user.get("role") == "admin"
    music_dir = runtime_state.MUSIC_DIR
    try:
        pl = conn.execute("SELECT * FROM playlists WHERE id = ?", (playlist_id,)).fetchone()
        if not pl:
            return jsonify({"error": "Playlist not found"}), 404
        if pl["owner"] != username and not is_admin:
            return jsonify({"error": "Forbidden - Only owner or admin can add tracks"}), 403
        if pl["is_folder_playlist"]:
            return jsonify({"error": "Cannot add tracks to a folder playlist"}), 400

        data = request.get_json(force=True, silent=True) or {}
        track_path = data.get("track_path")
        if not track_path or not isinstance(track_path, str) or ".." in track_path or track_path.startswith("/"):
            return jsonify({"error": "track_path is required"}), 400

        full_path = os.path.join(music_dir, os.path.normpath(track_path))
        real_music_dir = os.path.realpath(music_dir)
        real_target = os.path.realpath(full_path)
        if not (real_target == real_music_dir or real_target.startswith(real_music_dir + os.sep)):
            return jsonify({"error": "Access denied"}), 403
        if not os.path.isfile(full_path) or not any(real_target.lower().endswith(ext) for ext in runtime_state.AUDIO_EXTS):
            return jsonify({"error": "Audio file not found"}), 404
        if not auth_utils.user_can_access_track(g.user, track_path):
            return jsonify({"error": "Access denied to source folder for track"}), 403

        existing = conn.execute(
            "SELECT id FROM playlist_tracks_v2 WHERE playlist_id = ? AND track_path = ?",
            (playlist_id, track_path),
        ).fetchone()
        if existing:
            return jsonify({"error": "Track already exists in playlist", "status": "exists"}), 409

        max_pos_row = conn.execute(
            "SELECT COALESCE(MAX(position), -1) as mp FROM playlist_tracks_v2 WHERE playlist_id = ?",
            (playlist_id,),
        ).fetchone()
        pos = (max_pos_row["mp"] if max_pos_row else -1) + 1

        conn.execute(
            "INSERT INTO playlist_tracks_v2 (playlist_id, track_path, position) VALUES (?, ?, ?)",
            (playlist_id, track_path, pos),
        )
        conn.execute(
            "INSERT OR IGNORE INTO playlist_tracks (username, playlist_name, track_path, position) VALUES (?, ?, ?, ?)",
            (pl["owner"], pl["title"], track_path, pos),
        )
        conn.execute("UPDATE playlists SET updated_at = CURRENT_TIMESTAMP WHERE id = ?", (playlist_id,))
        conn.commit()
        return jsonify({"status": "added", "playlist_id": playlist_id, "track_path": track_path, "position": pos}), 201
    finally:
        conn.close()


@playlists_bp.route("/api/v2/playlists/<playlist_id>/tracks", methods=["DELETE"])
@auth_utils.require_auth
def v2_remove_playlist_track(playlist_id):
    conn = runtime_state.call_hook("get_db")
    username = g.user.get("username", "admin")
    is_admin = g.user.get("role") == "admin"
    try:
        pl = conn.execute("SELECT * FROM playlists WHERE id = ?", (playlist_id,)).fetchone()
        if not pl:
            return jsonify({"error": "Playlist not found"}), 404
        if pl["owner"] != username and not is_admin:
            return jsonify({"error": "Forbidden - Only owner or admin can remove tracks"}), 403
        if pl["is_folder_playlist"]:
            return jsonify({"error": "Cannot remove tracks from a folder playlist"}), 400

        data = request.get_json(force=True, silent=True) or {}
        track_path = data.get("track_path") or request.args.get("track_path")
        if not track_path:
            return jsonify({"error": "track_path is required"}), 400

        conn.execute(
            "DELETE FROM playlist_tracks_v2 WHERE playlist_id = ? AND track_path = ?",
            (playlist_id, track_path),
        )
        conn.execute(
            "DELETE FROM playlist_tracks WHERE username = ? AND playlist_name = ? AND track_path = ?",
            (pl["owner"], pl["title"], track_path),
        )
        conn.execute("UPDATE playlists SET updated_at = CURRENT_TIMESTAMP WHERE id = ?", (playlist_id,))
        conn.commit()
        return jsonify({"status": "removed", "playlist_id": playlist_id, "track_path": track_path})
    finally:
        conn.close()


@playlists_bp.route("/api/v2/playlists/<playlist_id>/save", methods=["POST"])
@auth_utils.require_auth
def v2_save_playlist(playlist_id):
    username = g.user.get("username", "admin")
    conn = runtime_state.call_hook("get_db")
    try:
        pl = conn.execute(
            """
            SELECT p.*, sf.folder_name as source_folder_name
            FROM playlists p
            LEFT JOIN source_folders sf ON p.source_folder_id = sf.id
            WHERE p.id = ?
            """,
            (playlist_id,),
        ).fetchone()
        if not pl or not auth_utils.user_has_playlist_access(conn, g.user, pl):
            return jsonify({"error": "Playlist not found"}), 404

        conn.execute(
            "INSERT OR IGNORE INTO user_saved_playlists (username, playlist_id) VALUES (?, ?)",
            (username, playlist_id),
        )
        conn.commit()
        return jsonify({"status": "saved", "playlist_id": playlist_id}), 200
    finally:
        conn.close()


@playlists_bp.route("/api/v2/playlists/<playlist_id>/save", methods=["DELETE"])
@auth_utils.require_auth
def v2_unsave_playlist(playlist_id):
    username = g.user.get("username", "admin")
    conn = runtime_state.call_hook("get_db")
    try:
        conn.execute(
            "DELETE FROM user_saved_playlists WHERE username = ? AND playlist_id = ?",
            (username, playlist_id),
        )
        conn.commit()
        return jsonify({"status": "unsaved", "playlist_id": playlist_id}), 200
    finally:
        conn.close()


@playlists_bp.route("/api/v2/admin/playlists/<playlist_id>/access", methods=["GET"])
@auth_utils.require_admin
def v2_admin_get_playlist_access(playlist_id):
    conn = runtime_state.call_hook("get_db")
    try:
        pl = conn.execute(
            "SELECT id, title, owner, visibility FROM playlists WHERE id = ?", (playlist_id,)
        ).fetchone()
        if not pl:
            return jsonify({"error": "Playlist not found"}), 404
        grants = conn.execute(
            "SELECT username FROM playlist_access_grants WHERE playlist_id = ? ORDER BY username ASC",
            (playlist_id,),
        ).fetchall()
        return (
            jsonify(
                {
                    "playlist_id": pl["id"],
                    "title": pl["title"],
                    "owner": pl["owner"],
                    "visibility": pl["visibility"],
                    "grants": [gr["username"] for gr in grants],
                }
            ),
            200,
        )
    finally:
        conn.close()


@playlists_bp.route("/api/v2/admin/playlists/<playlist_id>/access", methods=["POST"])
@auth_utils.require_admin
def v2_admin_modify_playlist_access(playlist_id):
    conn = runtime_state.call_hook("get_db")
    try:
        pl = conn.execute(
            "SELECT id, title, owner, visibility FROM playlists WHERE id = ?", (playlist_id,)
        ).fetchone()
        if not pl:
            return jsonify({"error": "Playlist not found"}), 404

        data = request.get_json(force=True, silent=True) or {}
        grant_user = data.get("grant_user")
        revoke_user = data.get("revoke_user")
        if not grant_user and not revoke_user:
            return jsonify({"error": "Either 'grant_user' or 'revoke_user' must be specified"}), 400

        admin_username = g.user.get("username", "admin")
        if grant_user:
            conn.execute(
                "INSERT OR REPLACE INTO playlist_access_grants (playlist_id, username, granted_by) VALUES (?, ?, ?)",
                (playlist_id, str(grant_user).strip(), admin_username),
            )
        if revoke_user:
            conn.execute(
                "DELETE FROM playlist_access_grants WHERE playlist_id = ? AND username = ?",
                (playlist_id, str(revoke_user).strip()),
            )
        conn.commit()
        grants = conn.execute(
            "SELECT username FROM playlist_access_grants WHERE playlist_id = ? ORDER BY username ASC",
            (playlist_id,),
        ).fetchall()
        return jsonify({"status": "success", "playlist_id": pl["id"], "grants": [gr["username"] for gr in grants]}), 200
    finally:
        conn.close()


@playlists_bp.route("/api/v2/admin/playlists/<playlist_id>/visibility", methods=["PUT"])
@auth_utils.require_admin
def v2_admin_update_playlist_visibility(playlist_id):
    conn = runtime_state.call_hook("get_db")
    try:
        pl = conn.execute(
            "SELECT id, title, owner, visibility FROM playlists WHERE id = ?", (playlist_id,)
        ).fetchone()
        if not pl:
            return jsonify({"error": "Playlist not found"}), 404
        data = request.get_json(force=True, silent=True) or {}
        visibility = data.get("visibility")
        if visibility not in ("public", "private"):
            return jsonify({"error": "Visibility must be 'public' or 'private'"}), 400

        conn.execute(
            "UPDATE playlists SET visibility = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
            (visibility, playlist_id),
        )
        conn.execute(
            "UPDATE user_playlists SET visibility = ? WHERE username = ? AND name = ?",
            (visibility, pl["owner"], pl["title"]),
        )
        conn.commit()
        return jsonify({"status": "updated", "playlist_id": pl["id"], "visibility": visibility}), 200
    finally:
        conn.close()
