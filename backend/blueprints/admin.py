"""Admin, user management, library organization, telemetry, analytics, and system ops routes."""

from datetime import datetime, timedelta, timezone
import os
import sqlite3
import threading
import uuid

from flask import Blueprint, g, jsonify, request
from werkzeug.security import generate_password_hash

import analytics_service
import auth_utils
import db as db_mod
import library_scanner
import runtime_state
import search_engine

admin_bp = Blueprint("admin", __name__)


# =========================================================================
# Admin User Management Routes
# =========================================================================

@admin_bp.route("/api/admin/users", methods=["GET"])
@auth_utils.require_admin
def admin_get_users():
    users = runtime_state.call_hook("load_users")
    return jsonify(
        [
            {
                "username": uname,
                "role": u.get("role", "user"),
                "rules": u.get("rules", {"allowed_playlists": ["*"]}),
            }
            for uname, u in users.items()
        ]
    )


@admin_bp.route("/api/admin/users", methods=["POST"])
@auth_utils.require_admin
def admin_create_user():
    data = request.get_json(silent=True) or {}
    username = (data.get("username") or "").strip()
    password = data.get("password") or ""
    role = data.get("role", "user")
    rules = data.get("rules", {"allowed_playlists": ["*"]})

    if not username or not password:
        return jsonify({"error": "Username and password are required"}), 400
    if not auth_utils.USERNAME_REGEX.match(username):
        return (
            jsonify(
                {
                    "error": "Username must be 2-32 characters and contain only letters, numbers, _, -, ., @"
                }
            ),
            400,
        )
    if len(password) < 6:
        return jsonify({"error": "Password must be at least 6 characters long"}), 400
    if role not in ("admin", "user"):
        return jsonify({"error": "Role must be 'admin' or 'user'"}), 400
    if not isinstance(rules, dict):
        rules = {"allowed_playlists": ["*"]}

    users = runtime_state.call_hook("load_users")
    if username in users:
        return jsonify({"error": "User already exists"}), 400

    users[username] = {
        "username": username,
        "password_hash": generate_password_hash(password),
        "role": role,
        "rules": rules,
    }
    runtime_state.call_hook("save_users", users)
    return jsonify({"message": "User created successfully"}), 201


@admin_bp.route("/api/admin/users/<username>", methods=["PUT"])
@auth_utils.require_admin
def admin_update_user(username):
    data = request.get_json(silent=True) or {}
    password = data.get("password", "")
    role = data.get("role")
    rules = data.get("rules")

    if password and len(password) < 6:
        return jsonify({"error": "Password must be at least 6 characters long"}), 400
    if role and role not in ("admin", "user"):
        return jsonify({"error": "Role must be 'admin' or 'user'"}), 400

    users = runtime_state.call_hook("load_users")
    if username not in users:
        return jsonify({"error": "User not found"}), 404

    if username == g.username and role and role != "admin":
        admin_count = sum(1 for u in users.values() if u.get("role") == "admin")
        if admin_count <= 1:
            return jsonify({"error": "Cannot demote the only remaining admin user"}), 400

    user = users[username]
    if password:
        user["password_hash"] = generate_password_hash(password)
    if role:
        user["role"] = role
    if rules is not None and isinstance(rules, dict):
        user["rules"] = rules

    users[username] = user
    runtime_state.call_hook("save_users", users)
    return jsonify({"message": "User updated successfully"})


@admin_bp.route("/api/admin/users/<username>", methods=["DELETE"])
@auth_utils.require_admin
def admin_delete_user(username):
    if username == g.username:
        return jsonify({"error": "Cannot delete yourself"}), 400

    users = runtime_state.call_hook("load_users")
    if username not in users:
        return jsonify({"error": "User not found"}), 404

    if users[username].get("role") == "admin":
        admin_count = sum(1 for u in users.values() if u.get("role") == "admin")
        if admin_count <= 1:
            return jsonify({"error": "Cannot delete the last remaining admin user"}), 400

    del users[username]
    runtime_state.call_hook("save_users", users)
    return jsonify({"message": "User deleted successfully"})


# =========================================================================
# Admin Library Organization & Global Playlist Inventory Routes
# =========================================================================

def _get_detected_source_folders(conn=None):
    """Return detected source folders with cached track counts and user grants (SQL JOIN)."""
    close_conn = False
    if conn is None:
        conn = runtime_state.call_hook("get_db")
        close_conn = True
    try:
        if not os.path.exists(runtime_state.MUSIC_DIR):
            return []

        library_scanner.ensure_catalog_fresh(conn)
        users = runtime_state.call_hook("load_users")

        rows = conn.execute(
            """
            SELECT sf.folder_name, sf.classification, sf.display_name,
                   sf.mapped_artist_name, sf.mapped_artist_id,
                   COUNT(tc.path) as track_count
            FROM source_folders sf
            LEFT JOIN track_cache tc ON tc.folder_name = sf.folder_name
            GROUP BY sf.folder_name
            ORDER BY CASE WHEN sf.folder_name = 'Library' THEN 0 ELSE 1 END,
                     sf.folder_name COLLATE NOCASE ASC
            """
        ).fetchall()

        folders_list = []
        for r in rows:
            folder = r["folder_name"]
            if folder == "Library" and (r["track_count"] or 0) == 0:
                continue
            grants = [
                uname
                for uname, udata in users.items()
                if auth_utils.user_has_source_access(udata, folder)
            ]
            folders_list.append(
                {
                    "folder": folder,
                    "classification": r["classification"] or "unclassified",
                    "display_name": r["display_name"] or folder,
                    "mapped_artist": r["mapped_artist_name"] or None,
                    "mapped_artist_id": r["mapped_artist_id"] or None,
                    "track_count": int(r["track_count"] or 0),
                    "user_access_grants": grants,
                    "scan_status": "synced",
                }
            )
        return folders_list
    finally:
        if close_conn:
            conn.close()


@admin_bp.route("/api/admin/library/folders", methods=["GET"])
@auth_utils.require_admin
def admin_get_library_folders():
    folders = _get_detected_source_folders()
    if request.args.get("format") == "dict":
        return jsonify({"folders": folders})
    return jsonify(folders)


@admin_bp.route("/api/admin/library/folders/classify", methods=["POST"])
@auth_utils.require_admin
def admin_classify_folder():
    data = request.get_json(silent=True) or {}
    folder = (data.get("folder") or "").strip()
    classification = (data.get("classification") or "unclassified").strip().lower()
    display_name = (data.get("display_name") or folder).strip()
    mapped_artist = (data.get("mapped_artist") or "").strip() or None
    mapped_artist_id = data.get("mapped_artist_id")

    if not folder:
        return jsonify({"error": "Folder name is required"}), 400
    if classification not in ("artist", "playlist", "unclassified"):
        return jsonify({"error": "Classification must be 'artist', 'playlist', or 'unclassified'"}), 400

    conn = runtime_state.call_hook("get_db")
    try:
        if classification == "artist":
            if mapped_artist and not mapped_artist_id:
                row = conn.execute(
                    "SELECT id FROM artists WHERE LOWER(name) = LOWER(?)", (mapped_artist,)
                ).fetchone()
                if row:
                    mapped_artist_id = row["id"]
                else:
                    cur = conn.execute("INSERT INTO artists (name, bio) VALUES (?, ?)", (mapped_artist, ""))
                    mapped_artist_id = cur.lastrowid
            elif mapped_artist_id and not mapped_artist:
                row = conn.execute("SELECT name FROM artists WHERE id = ?", (mapped_artist_id,)).fetchone()
                if row:
                    mapped_artist = row["name"]
        else:
            mapped_artist = None
            mapped_artist_id = None

        conn.execute(
            """
            INSERT INTO source_folders (folder_name, classification, display_name, mapped_artist_name, mapped_artist_id, updated_at)
            VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
            ON CONFLICT(folder_name) DO UPDATE SET
                classification = excluded.classification,
                display_name = excluded.display_name,
                mapped_artist_name = excluded.mapped_artist_name,
                mapped_artist_id = excluded.mapped_artist_id,
                updated_at = CURRENT_TIMESTAMP
            """,
            (folder, classification, display_name, mapped_artist, mapped_artist_id),
        )

        details = f"Classified folder '{folder}' as '{classification}' (display_name='{display_name}', mapped_artist='{mapped_artist or ''}')"
        conn.execute(
            """
            INSERT INTO admin_audit_logs (admin_username, action, target_type, target_id, details)
            VALUES (?, 'classify_folder', 'folder', ?, ?)
            """,
            (g.username, folder, details),
        )
        library_scanner.sync_fts_entities(conn)
        conn.commit()
        return jsonify(
            {
                "message": f"Folder '{folder}' successfully classified as '{classification}'",
                "folder": {
                    "folder": folder,
                    "classification": classification,
                    "display_name": display_name,
                    "mapped_artist": mapped_artist,
                    "mapped_artist_id": mapped_artist_id,
                },
            }
        )
    finally:
        conn.close()


@admin_bp.route("/api/admin/library/playlists", methods=["GET"])
@auth_utils.require_admin
def admin_get_library_playlists():
    search = (request.args.get("search") or "").strip().lower()
    visibility_filter = (request.args.get("visibility") or "all").strip().lower()

    conn = runtime_state.call_hook("get_db")
    try:
        library_scanner.ensure_catalog_fresh(conn)
        up_rows = conn.execute(
            """
            SELECT up.id, up.username, up.name, COALESCE(up.visibility, 'private') as visibility, up.created_at,
                   (SELECT COUNT(*) FROM playlist_tracks pt WHERE pt.username = up.username AND pt.playlist_name = up.name) as track_count
            FROM user_playlists up
            ORDER BY up.id DESC
            """
        ).fetchall()

        playlists = []
        for r in up_rows:
            vis = r["visibility"] or "private"
            if visibility_filter != "all" and vis != visibility_filter:
                continue
            title = r["name"]
            owner = r["username"]
            if search and search not in title.lower() and search not in owner.lower():
                continue
            playlists.append(
                {
                    "id": r["id"],
                    "title": title,
                    "owner": owner,
                    "visibility": vis,
                    "track_count": r["track_count"] or 0,
                    "is_folder_playlist": False,
                    "created_at": r["created_at"],
                }
            )

        if visibility_filter in ("all", "public"):
            sf_rows = conn.execute(
                """
                SELECT sf.*, COUNT(tc.path) as track_count
                FROM source_folders sf
                LEFT JOIN track_cache tc ON tc.folder_name = sf.folder_name
                WHERE sf.classification = 'playlist'
                GROUP BY sf.id
                """
            ).fetchall()
            for sf in sf_rows:
                fname = sf["folder_name"]
                dname = sf["display_name"] or fname
                if search and search not in fname.lower() and search not in dname.lower():
                    continue
                playlists.append(
                    {
                        "id": f"folder:{fname}",
                        "title": dname,
                        "owner": "system",
                        "visibility": "public",
                        "track_count": int(sf["track_count"] or 0),
                        "is_folder_playlist": True,
                        "created_at": sf["updated_at"],
                    }
                )

        if request.args.get("format") == "dict":
            return jsonify({"playlists": playlists})
        return jsonify(playlists)
    finally:
        conn.close()


@admin_bp.route("/api/admin/library/playlists/<playlist_id>", methods=["DELETE"])
@auth_utils.require_admin
def admin_delete_library_playlist(playlist_id):
    conn = runtime_state.call_hook("get_db")
    try:
        if str(playlist_id).isdigit():
            pid = int(playlist_id)
            row = conn.execute("SELECT * FROM user_playlists WHERE id = ?", (pid,)).fetchone()
            if not row:
                return jsonify({"error": "Playlist not found"}), 404
            name = row["name"]
            owner = row["username"]
            tcount = conn.execute(
                "SELECT COUNT(*) as cnt FROM playlist_tracks WHERE username = ? AND playlist_name = ?",
                (owner, name),
            ).fetchone()["cnt"]

            details = f"Admin '{g.username}' administratively deleted user playlist '{name}' owned by '{owner}' with {tcount} tracks"
            conn.execute(
                """
                INSERT INTO admin_audit_logs (admin_username, action, target_type, target_id, details)
                VALUES (?, 'delete_playlist', 'playlist', ?, ?)
                """,
                (g.username, str(pid), details),
            )
            conn.execute("DELETE FROM playlist_tracks WHERE username = ? AND playlist_name = ?", (owner, name))
            conn.execute("DELETE FROM user_playlists WHERE id = ?", (pid,))

            v2_match = conn.execute(
                "SELECT id FROM playlists WHERE owner = ? AND title = ? AND is_folder_playlist = 0",
                (owner, name),
            ).fetchone()
            if v2_match:
                conn.execute("DELETE FROM playlist_tracks_v2 WHERE playlist_id = ?", (v2_match["id"],))
                conn.execute("DELETE FROM playlists WHERE id = ?", (v2_match["id"],))

            library_scanner.sync_fts_entities(conn)
            conn.commit()
            return jsonify(
                {
                    "status": "ok",
                    "message": f"Playlist '{name}' owned by '{owner}' was permanently deleted",
                    "id": pid,
                }
            )

        if str(playlist_id).startswith("folder:"):
            folder_name = playlist_id.split("folder:", 1)[1]
            row = conn.execute("SELECT * FROM source_folders WHERE folder_name = ?", (folder_name,)).fetchone()
            if not row or row["classification"] != "playlist":
                return jsonify({"error": "Folder playlist not found"}), 404

            details = f"Admin '{g.username}' removed folder playlist status for folder '{folder_name}' (reset to unclassified)"
            conn.execute(
                """
                INSERT INTO admin_audit_logs (admin_username, action, target_type, target_id, details)
                VALUES (?, 'remove_folder_playlist', 'folder', ?, ?)
                """,
                (g.username, folder_name, details),
            )
            conn.execute(
                "UPDATE source_folders SET classification = 'unclassified', updated_at = CURRENT_TIMESTAMP WHERE folder_name = ?",
                (folder_name,),
            )
            fp_id = str(uuid.uuid5(uuid.NAMESPACE_DNS, f"sangita:source_folder:{folder_name}"))
            conn.execute(
                """
                DELETE FROM playlists
                WHERE is_folder_playlist = 1 AND (source_folder_id = ? OR id = ? OR title = ? OR title = ?)
                """,
                (row["id"], fp_id, folder_name, row["display_name"]),
            )
            library_scanner.sync_fts_entities(conn)
            conn.commit()
            return jsonify(
                {
                    "status": "ok",
                    "message": f"Folder playlist '{folder_name}' reclassified to unclassified",
                    "id": playlist_id,
                }
            )

        pl_row = conn.execute("SELECT * FROM playlists WHERE id = ?", (str(playlist_id),)).fetchone()
        if not pl_row:
            return jsonify({"error": "Playlist not found"}), 404

        name = pl_row["title"]
        owner = pl_row["owner"]
        tcount = conn.execute(
            "SELECT COUNT(*) as cnt FROM playlist_tracks_v2 WHERE playlist_id = ?",
            (str(playlist_id),),
        ).fetchone()["cnt"]

        details = f"Admin '{g.username}' administratively deleted user playlist '{name}' owned by '{owner}' with {tcount} tracks"
        conn.execute(
            """
            INSERT INTO admin_audit_logs (admin_username, action, target_type, target_id, details)
            VALUES (?, 'delete_playlist', 'playlist', ?, ?)
            """,
            (g.username, str(playlist_id), details),
        )
        conn.execute("DELETE FROM playlist_tracks_v2 WHERE playlist_id = ?", (str(playlist_id),))
        conn.execute("DELETE FROM playlists WHERE id = ?", (str(playlist_id),))
        conn.execute("DELETE FROM user_playlists WHERE username = ? AND name = ?", (owner, name))
        conn.execute("DELETE FROM playlist_tracks WHERE username = ? AND playlist_name = ?", (owner, name))
        library_scanner.sync_fts_entities(conn)
        conn.commit()
        return jsonify(
            {
                "status": "ok",
                "message": f"Playlist '{name}' owned by '{owner}' was permanently deleted",
                "id": playlist_id,
            }
        )
    finally:
        conn.close()


@admin_bp.route("/api/admin/library/artists", methods=["GET"])
@auth_utils.require_admin
def admin_get_library_artists():
    conn = runtime_state.call_hook("get_db")
    try:
        library_scanner.ensure_catalog_fresh(conn)
        rows = conn.execute(
            """
            SELECT a.id, a.name, a.bio, a.created_at,
                   COUNT(DISTINCT sf.folder_name) as folder_count,
                   COUNT(tc.path) as track_count
            FROM artists a
            LEFT JOIN source_folders sf
              ON sf.mapped_artist_id = a.id OR sf.mapped_artist_name = a.name
            LEFT JOIN track_cache tc
              ON tc.folder_name = sf.folder_name
            GROUP BY a.id
            ORDER BY a.name COLLATE NOCASE ASC
            """
        ).fetchall()

        artists = [
            {
                "id": r["id"],
                "name": r["name"],
                "bio": r["bio"] or "",
                "created_at": r["created_at"],
                "folder_count": int(r["folder_count"] or 0),
                "track_count": int(r["track_count"] or 0),
            }
            for r in rows
        ]

        if request.args.get("format") == "dict":
            return jsonify({"artists": artists})
        return jsonify(artists)
    finally:
        conn.close()


@admin_bp.route("/api/admin/library/artists", methods=["POST"])
@auth_utils.require_admin
def admin_create_library_artist():
    data = request.get_json(silent=True) or {}
    name = (data.get("name") or "").strip()
    bio = (data.get("bio") or "").strip()
    if not name:
        return jsonify({"error": "Artist name is required"}), 400

    conn = runtime_state.call_hook("get_db")
    try:
        existing = conn.execute(
            "SELECT id FROM artists WHERE LOWER(name) = LOWER(?)", (name,)
        ).fetchone()
        if existing:
            return jsonify({"error": f"Artist '{name}' already exists"}), 400

        cur = conn.execute("INSERT INTO artists (name, bio) VALUES (?, ?)", (name, bio))
        artist_id = cur.lastrowid

        details = f"Created catalog artist '{name}' (id={artist_id})"
        conn.execute(
            """
            INSERT INTO admin_audit_logs (admin_username, action, target_type, target_id, details)
            VALUES (?, 'create_artist', 'artist', ?, ?)
            """,
            (g.username, str(artist_id), details),
        )
        library_scanner.sync_fts_entities(conn)
        conn.commit()
        row = conn.execute("SELECT * FROM artists WHERE id = ?", (artist_id,)).fetchone()
        return (
            jsonify(
                {
                    "status": "created",
                    "artist": {
                        "id": row["id"],
                        "name": row["name"],
                        "bio": row["bio"] or "",
                        "folder_count": 0,
                        "track_count": 0,
                        "created_at": row["created_at"],
                    },
                }
            ),
            201,
        )
    finally:
        conn.close()


@admin_bp.route("/api/admin/library/audit-logs", methods=["GET"])
@auth_utils.require_admin
def admin_get_library_audit_logs():
    limit = min(200, max(10, int(request.args.get("limit", 50))))
    conn = runtime_state.call_hook("get_db")
    try:
        rows = conn.execute(
            """
            SELECT id, admin_username, action, target_type, target_id, details, created_at
            FROM admin_audit_logs
            ORDER BY id DESC
            LIMIT ?
            """,
            (limit,),
        ).fetchall()
        return jsonify([dict(r) for r in rows])
    finally:
        conn.close()


# =========================================================================
# Background Library Rescan, Maintenance & System Health
# =========================================================================

@admin_bp.route("/api/admin/library/rescan", methods=["POST"])
@auth_utils.require_admin
def admin_library_rescan():
    with runtime_state.rescan_lock:
        if runtime_state.rescan_state.get("running"):
            return jsonify({"status": "already_running", "rescan": dict(runtime_state.rescan_state)}), 409
        runtime_state.rescan_state.update(
            {
                "running": True,
                "scanned": 0,
                "total": 0,
                "updated": 0,
                "started_at": datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S"),
                "finished_at": None,
                "error": None,
            }
        )

    data = request.get_json(silent=True) or {}
    force = bool(data.get("force", True))
    stats_db = runtime_state.STATS_DB

    def _run_scan():
        tconn = sqlite3.connect(stats_db)
        tconn.row_factory = sqlite3.Row
        tconn.execute("PRAGMA foreign_keys = ON;")
        tconn.execute("PRAGMA busy_timeout = 5000;")
        try:
            def _progress(scanned, total, updated):
                runtime_state.rescan_state["scanned"] = scanned
                runtime_state.rescan_state["total"] = total
                runtime_state.rescan_state["updated"] = updated

            res = library_scanner.scan_library_to_cache(
                conn=tconn, force=force, progress_cb=_progress
            )
            runtime_state.rescan_state.update(
                {
                    "running": False,
                    "scanned": res["scanned"],
                    "total": res["scanned"],
                    "updated": res["updated"],
                    "finished_at": datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S"),
                }
            )
        except Exception as e:
            runtime_state.rescan_state.update(
                {
                    "running": False,
                    "finished_at": datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S"),
                    "error": str(e),
                }
            )
        finally:
            tconn.close()

    t = threading.Thread(target=_run_scan, daemon=True)
    t.start()
    return jsonify({"status": "started", "rescan": dict(runtime_state.rescan_state)}), 202


@admin_bp.route("/api/admin/library/rescan/status", methods=["GET"])
@auth_utils.require_admin
def admin_library_rescan_status():
    return jsonify(dict(runtime_state.rescan_state)), 200


@admin_bp.route("/api/admin/maintenance/optimize", methods=["POST"])
@auth_utils.require_admin
def admin_maintenance_optimize():
    backups_dir = os.path.join(runtime_state.DATA_DIR, "backups")
    os.makedirs(backups_dir, exist_ok=True)
    stamp = datetime.now(timezone.utc).strftime("%Y%m%d_%H%M%S_%f")
    backup_path = os.path.join(backups_dir, f"sangita_backup_{stamp}.db")

    conn = runtime_state.call_hook("get_db")
    try:
        conn.execute("PRAGMA optimize;")
        conn.execute("VACUUM INTO ?", (backup_path,))
        conn.commit()
    finally:
        conn.close()

    integrity = "error"
    bconn = sqlite3.connect(backup_path)
    try:
        row = bconn.execute("PRAGMA integrity_check;").fetchone()
        integrity = row[0] if row else "error"
    finally:
        bconn.close()

    return jsonify({"status": "ok", "integrity": integrity, "backup_path": backup_path}), 200


@admin_bp.route("/api/admin/system", methods=["GET"])
@auth_utils.require_admin
def admin_system_health():
    conn = runtime_state.call_hook("get_db")
    try:
        return jsonify(analytics_service.get_system_health(conn)), 200
    finally:
        conn.close()


@admin_bp.route("/api/admin/system/logs", methods=["GET"])
@auth_utils.require_admin
def admin_system_logs():
    limit = min(400, max(1, int(request.args.get("limit", 100))))
    level = request.args.get("level")
    logs = db_mod.get_recent_app_logs(limit=limit, level=level)
    return jsonify({"logs": logs, "total": len(logs)}), 200


# =========================================================================
# Telemetry, Personal Recap & Admin Analytics Routes
# =========================================================================

@admin_bp.route("/api/stats/ping", methods=["POST"])
@auth_utils.require_auth
def stats_ping():
    data = request.get_json(silent=True) or {}
    if not data.get("track_id"):
        return jsonify({"error": "Missing track_id"}), 400

    conn = runtime_state.call_hook("get_db")
    try:
        analytics_service.record_play_event(
            conn, g.username, data, default_client_app="web", allow_merge=True
        )
        conn.execute(
            """
            DELETE FROM play_events
            WHERE username = ? AND id NOT IN (
                SELECT id FROM play_events
                WHERE username = ?
                ORDER BY id DESC
                LIMIT 1000
            )
            """,
            (g.username, g.username),
        )
        conn.commit()
    finally:
        conn.close()

    try:
        bytes_consumed = data.get("bytes_consumed")
        if bytes_consumed and int(bytes_consumed) > 0:
            runtime_state.call_hook(
                "record_user_data_consumption",
                g.username,
                int(bytes_consumed),
                data.get("device_id"),
            )
    except Exception as e:
        print(f"[Ping Data Tracking Error] {e}")

    return jsonify({"status": "ok"})


@admin_bp.route("/api/stats/batch", methods=["POST"])
@auth_utils.require_auth
def stats_batch():
    """Batch ingestion endpoint for Android offline playback and search telemetry."""
    payload = request.get_json(silent=True) or {}
    events = payload.get("events") or []
    search_events = payload.get("search_events") or []
    if not isinstance(events, list) or not isinstance(search_events, list):
        return jsonify({"error": "events and search_events must be lists"}), 400

    conn = runtime_state.call_hook("get_db")
    events_processed = 0
    search_processed = 0
    total_bytes = 0
    last_dev_id = None
    try:
        for ev in events:
            if not isinstance(ev, dict) or not ev.get("track_id"):
                continue
            if analytics_service.record_play_event(
                conn, g.username, ev, default_client_app="android", allow_merge=False
            ):
                events_processed += 1
                bc = int(ev.get("bytes_consumed") or 0)
                if bc > 0:
                    total_bytes += bc
                    last_dev_id = ev.get("device_id")

        for se in search_events:
            if not isinstance(se, dict) or not se.get("query"):
                continue
            q = str(se.get("query")).strip()
            norm_q = search_engine.normalize_search_text(q)
            ts_utc = analytics_service._parse_event_timestamp(se.get("timestamp"))
            conn.execute(
                """
                INSERT INTO search_events (
                    username, query, normalized_query, result_count,
                    clicked_type, clicked_id, client_app, timestamp
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    g.username,
                    q,
                    norm_q,
                    int(se.get("result_count") or 0),
                    se.get("clicked_type"),
                    se.get("clicked_id"),
                    (se.get("client_app") or "android").strip().lower(),
                    ts_utc,
                ),
            )
            search_processed += 1

        conn.execute(
            """
            DELETE FROM play_events
            WHERE username = ? AND id NOT IN (
                SELECT id FROM play_events
                WHERE username = ?
                ORDER BY id DESC
                LIMIT 1000
            )
            """,
            (g.username, g.username),
        )
        conn.commit()
    finally:
        conn.close()

    if total_bytes > 0:
        try:
            runtime_state.call_hook(
                "record_user_data_consumption", g.username, total_bytes, last_dev_id
            )
        except Exception:
            pass

    return (
        jsonify(
            {
                "status": "ok",
                "accepted": events_processed,
                "search_accepted": search_processed,
                "events_processed": events_processed,
                "search_events_processed": search_processed,
            }
        ),
        200,
    )


@admin_bp.route("/api/me/stats", methods=["GET"])
@admin_bp.route("/api/user/stats", methods=["GET"])
@auth_utils.require_auth
def get_current_user_stats():
    tz_obj, _ = runtime_state.call_hook("get_tz_from_request")
    conn = runtime_state.call_hook("get_db")
    try:
        return jsonify(analytics_service.compute_user_recap(conn, g.username, tz_obj))
    finally:
        conn.close()


@admin_bp.route("/api/user/data-usage", methods=["GET", "POST"])
@auth_utils.require_auth
def user_data_usage():
    username = g.username
    tz_obj, _ = runtime_state.call_hook("get_tz_from_request")
    today_str = datetime.now(tz_obj).strftime("%Y-%m-%d")

    if request.method == "POST":
        data = request.get_json(silent=True) or {}
        inc_bytes = int(data.get("bytes", 0))
        dev_id = data.get("device_id")
        if inc_bytes > 0:
            runtime_state.call_hook("record_user_data_consumption", username, inc_bytes, dev_id)

    conn = runtime_state.call_hook("get_db")
    try:
        today_row = conn.execute(
            "SELECT bytes_consumed, stream_requests, last_updated FROM user_daily_data WHERE username = ? AND date = ?",
            (username, today_str),
        ).fetchone()
        today_bytes = today_row["bytes_consumed"] if today_row else 0
        today_reqs = today_row["stream_requests"] if today_row else 0
        last_updated = today_row["last_updated"] if today_row else None

        tot_row = conn.execute("SELECT total_bytes FROM user_totals WHERE username = ?", (username,)).fetchone()
        total_bytes = (
            tot_row["total_bytes"]
            if tot_row and "total_bytes" in tot_row.keys() and tot_row["total_bytes"] is not None
            else 0
        )

        history_rows = conn.execute(
            "SELECT date, bytes_consumed, stream_requests FROM user_daily_data WHERE username = ? ORDER BY date DESC LIMIT 7",
            (username,),
        ).fetchall()
        history = [
            {
                "date": r["date"],
                "bytes": r["bytes_consumed"],
                "formatted": db_mod.format_bytes(r["bytes_consumed"]),
                "requests": r["stream_requests"],
            }
            for r in history_rows
        ]

        return jsonify(
            {
                "username": username,
                "today": {
                    "date": today_str,
                    "bytes": today_bytes,
                    "formatted": db_mod.format_bytes(today_bytes),
                    "requests": today_reqs,
                    "last_updated": last_updated,
                },
                "total": {
                    "bytes": total_bytes,
                    "formatted": db_mod.format_bytes(total_bytes),
                },
                "history": history,
            }
        )
    finally:
        conn.close()


@admin_bp.route("/api/user/listening-history", methods=["GET"])
@auth_utils.require_auth
def get_user_listening_history():
    username = g.username
    range_type = request.args.get("range", "24h")
    start_str = request.args.get("start", "")
    end_str = request.args.get("end", "")

    tz_obj, tz_name = runtime_state.call_hook("get_tz_from_request")
    conn = runtime_state.call_hook("get_db")
    try:
        now = datetime.now(tz_obj)
        offset_minutes = db_mod.get_tz_offset_minutes(tz_obj, now)
        offset_sql = db_mod.format_tz_offset_sql(offset_minutes)
        data_points = []
        total_range_seconds = 0

        if range_type == "24h":
            cutoff = (now - timedelta(hours=23)).replace(minute=0, second=0, microsecond=0)
            cutoff_utc = cutoff.astimezone(timezone.utc)
            rows = conn.execute(
                """
                SELECT strftime('%Y-%m-%d %H', datetime(timestamp, ?)) as hour_key,
                       SUM(duration_sec) as total_sec,
                       COUNT(id) as play_count
                FROM play_events
                WHERE username = ? AND timestamp >= ?
                GROUP BY hour_key
                """,
                (offset_sql, username, cutoff_utc.strftime("%Y-%m-%d %H:%M:%S")),
            ).fetchall()
            row_dict = {r["hour_key"]: (r["total_sec"], r["play_count"]) for r in rows}

            for i in range(24):
                slot_time = cutoff + timedelta(hours=i)
                slot_key = slot_time.strftime("%Y-%m-%d %H")
                sec, cnt = row_dict.get(slot_key, (0, 0))
                total_range_seconds += sec
                hour_val = slot_time.hour
                am_pm = "AM" if hour_val < 12 else "PM"
                hour_12 = 12 if hour_val % 12 == 0 else hour_val % 12
                data_points.append(
                    {
                        "key": slot_key,
                        "label": f"{hour_12} {am_pm}",
                        "full_label": slot_time.strftime("%b %d, %I:%M %p"),
                        "seconds": sec,
                        "minutes": round(sec / 60.0, 1),
                        "plays": cnt,
                    }
                )
        elif range_type == "7d":
            cutoff = (now - timedelta(days=6)).replace(hour=0, minute=0, second=0, microsecond=0)
            cutoff_utc = cutoff.astimezone(timezone.utc)
            rows = conn.execute(
                """
                SELECT strftime('%Y-%m-%d', datetime(timestamp, ?)) as day_key,
                       SUM(duration_sec) as total_sec,
                       COUNT(id) as play_count
                FROM play_events
                WHERE username = ? AND timestamp >= ?
                GROUP BY day_key
                """,
                (offset_sql, username, cutoff_utc.strftime("%Y-%m-%d %H:%M:%S")),
            ).fetchall()
            row_dict = {r["day_key"]: (r["total_sec"], r["play_count"]) for r in rows}
            for i in range(7):
                slot_time = cutoff + timedelta(days=i)
                slot_key = slot_time.strftime("%Y-%m-%d")
                sec, cnt = row_dict.get(slot_key, (0, 0))
                total_range_seconds += sec
                data_points.append(
                    {
                        "key": slot_key,
                        "label": slot_time.strftime("%a"),
                        "full_label": slot_time.strftime("%A, %b %d"),
                        "seconds": sec,
                        "minutes": round(sec / 60.0, 1),
                        "plays": cnt,
                    }
                )
        else:
            try:
                if start_str and end_str:
                    start_dt = datetime.strptime(start_str, "%Y-%m-%d").replace(
                        hour=0, minute=0, second=0, tzinfo=tz_obj
                    )
                    end_dt = datetime.strptime(end_str, "%Y-%m-%d").replace(
                        hour=23, minute=59, second=59, tzinfo=tz_obj
                    )
                else:
                    start_dt = (now - timedelta(days=29)).replace(hour=0, minute=0, second=0)
                    end_dt = now
            except Exception:
                start_dt = (now - timedelta(days=29)).replace(hour=0, minute=0, second=0)
                end_dt = now

            if start_dt > end_dt:
                start_dt, end_dt = end_dt, start_dt
            days_diff = min((end_dt - start_dt).days + 1, 90)
            start_utc = start_dt.astimezone(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")
            end_utc = end_dt.astimezone(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")
            rows = conn.execute(
                """
                SELECT strftime('%Y-%m-%d', datetime(timestamp, ?)) as day_key,
                       SUM(duration_sec) as total_sec,
                       COUNT(id) as play_count
                FROM play_events
                WHERE username = ? AND timestamp >= ? AND timestamp <= ?
                GROUP BY day_key
                """,
                (offset_sql, username, start_utc, end_utc),
            ).fetchall()
            row_dict = {r["day_key"]: (r["total_sec"], r["play_count"]) for r in rows}
            for i in range(days_diff):
                slot_time = start_dt + timedelta(days=i)
                slot_key = slot_time.strftime("%Y-%m-%d")
                sec, cnt = row_dict.get(slot_key, (0, 0))
                total_range_seconds += sec
                data_points.append(
                    {
                        "key": slot_key,
                        "label": slot_time.strftime("%b %d"),
                        "full_label": slot_time.strftime("%A, %b %d, %Y"),
                        "seconds": sec,
                        "minutes": round(sec / 60.0, 1),
                        "plays": cnt,
                    }
                )

        return jsonify(
            {
                "range": range_type,
                "timezone": tz_name,
                "total_seconds": total_range_seconds,
                "data": data_points,
            }
        )
    finally:
        conn.close()


@admin_bp.route("/api/admin/analytics", methods=["GET"])
@auth_utils.require_admin
def admin_get_analytics():
    """Admin Analytics v2 endpoint — strictly zero os.walk calls."""
    timeframe = request.args.get("timeframe", "7d")
    start_str = request.args.get("start_date", "")
    end_str = request.args.get("end_date", "")

    tz_obj, tz_name = runtime_state.call_hook("get_tz_from_request")
    conn = runtime_state.call_hook("get_db")
    try:
        return jsonify(
            analytics_service.compute_admin_analytics(
                conn, timeframe, start_str, end_str, tz_obj, tz_name
            )
        )
    finally:
        conn.close()


@admin_bp.route("/api/admin/logs", methods=["GET"])
@auth_utils.require_admin
def admin_get_logs():
    page = max(1, int(request.args.get("page", 1)))
    limit = min(200, max(10, int(request.args.get("limit", 50))))
    offset = (page - 1) * limit
    username_filter = request.args.get("username", "").strip()
    playlist_filter = request.args.get("playlist", "").strip()
    search = request.args.get("search", "").strip()

    conn = runtime_state.call_hook("get_db")
    try:
        where_clauses = ["1=1"]
        params = []
        if username_filter:
            where_clauses.append("username = ?")
            params.append(username_filter)
        if playlist_filter:
            where_clauses.append("playlist = ?")
            params.append(playlist_filter)
        if search:
            where_clauses.append("(track_id LIKE ? OR device_name LIKE ? OR browser LIKE ? OR os LIKE ?)")
            pattern = f"%{search}%"
            params.extend([pattern, pattern, pattern, pattern])

        where_sql = " AND ".join(where_clauses)
        total_count = conn.execute(
            f"SELECT COUNT(*) as cnt FROM play_events WHERE {where_sql}", params
        ).fetchone()["cnt"]
        rows = conn.execute(
            f"""
            SELECT id, username, track_id, playlist, device_id, device_name, device_type, browser, os, timestamp, duration_sec
            FROM play_events
            WHERE {where_sql}
            ORDER BY id DESC
            LIMIT ? OFFSET ?
            """,
            params + [limit, offset],
        ).fetchall()

        events = []
        for r in rows:
            tp = r["track_id"]
            name, artist = library_scanner.parse_track_name(tp)
            events.append(
                {
                    "id": r["id"],
                    "username": r["username"],
                    "track_id": tp,
                    "name": name,
                    "artist": artist,
                    "playlist": r["playlist"] or "Library",
                    "device_id": r["device_id"],
                    "device_name": r["device_name"],
                    "device_type": r["device_type"],
                    "browser": r["browser"],
                    "os": r["os"],
                    "timestamp": r["timestamp"],
                    "duration_sec": r["duration_sec"],
                }
            )

        return jsonify(
            {
                "events": events,
                "total": total_count,
                "page": page,
                "limit": limit,
                "total_pages": max(1, (total_count + limit - 1) // limit),
            }
        )
    finally:
        conn.close()


@admin_bp.route("/api/admin/export", methods=["GET"])
@auth_utils.require_admin
def admin_export():
    tz_obj, tz_name = runtime_state.call_hook("get_tz_from_request")
    fmt = request.args.get("format", "csv")
    tab = request.args.get("tab", "logs")
    timeframe = request.args.get("timeframe", "7d")
    username_filter = request.args.get("username", "").strip()

    conn = runtime_state.call_hook("get_db")
    try:
        return analytics_service.build_export_response(
            conn, fmt, tab, timeframe, username_filter, tz_obj, tz_name
        )
    finally:
        conn.close()


@admin_bp.route("/api/admin/stats", methods=["GET"])
@auth_utils.require_admin
def admin_get_stats():
    username = request.args.get("username", "")
    conn = runtime_state.call_hook("get_db")
    try:
        if username:
            time_per_user = conn.execute(
                """
                SELECT username, total_seconds,
                       (SELECT COUNT(*) FROM user_track_totals WHERE username = ?) as unique_tracks
                FROM user_totals
                WHERE username = ?
                """,
                (username, username),
            ).fetchall()
            most_played = conn.execute(
                """
                SELECT track_id, playlist, total_seconds, play_count
                FROM user_track_totals
                WHERE username = ?
                ORDER BY total_seconds DESC, play_count DESC
                LIMIT 10
                """,
                (username,),
            ).fetchall()
            device_stats = conn.execute(
                "SELECT device_type, total_seconds FROM user_device_totals WHERE username = ?",
                (username,),
            ).fetchall()
            browser_stats = conn.execute(
                "SELECT browser, total_seconds FROM user_device_totals WHERE username = ?",
                (username,),
            ).fetchall()
            os_stats = conn.execute(
                "SELECT os, total_seconds FROM user_device_totals WHERE username = ?",
                (username,),
            ).fetchall()
            history = conn.execute(
                """
                SELECT username, device_id, device_name, device_type, browser, os, last_seen, total_seconds
                FROM user_device_totals
                WHERE username = ?
                ORDER BY last_seen DESC
                """,
                (username,),
            ).fetchall()
        else:
            time_per_user = conn.execute(
                """
                SELECT t.username, t.total_seconds, COUNT(ut.track_id) as unique_tracks
                FROM user_totals t
                LEFT JOIN user_track_totals ut ON t.username = ut.username
                GROUP BY t.username
                """
            ).fetchall()
            most_played = conn.execute(
                """
                SELECT track_id, playlist, SUM(total_seconds) as total_seconds, SUM(play_count) as play_count
                FROM user_track_totals
                GROUP BY track_id, playlist
                ORDER BY total_seconds DESC, play_count DESC
                LIMIT 10
                """
            ).fetchall()
            device_stats = conn.execute(
                "SELECT device_type, SUM(total_seconds) as total_seconds FROM user_device_totals GROUP BY device_type"
            ).fetchall()
            browser_stats = conn.execute(
                "SELECT browser, SUM(total_seconds) as total_seconds FROM user_device_totals GROUP BY browser"
            ).fetchall()
            os_stats = conn.execute(
                "SELECT os, SUM(total_seconds) as total_seconds FROM user_device_totals GROUP BY os"
            ).fetchall()
            history = conn.execute(
                """
                SELECT username, device_id, device_name, device_type, browser, os, last_seen, total_seconds
                FROM user_device_totals
                ORDER BY last_seen DESC
                """
            ).fetchall()

        return jsonify(
            {
                "time_per_user": [dict(r) for r in time_per_user],
                "most_played": [dict(r) for r in most_played],
                "device_stats": [dict(r) for r in device_stats],
                "browser_stats": [dict(r) for r in browser_stats],
                "os_stats": [dict(r) for r in os_stats],
                "history": [dict(r) for r in history],
            }
        )
    finally:
        conn.close()


@admin_bp.route("/api/admin/users/<username>/stats", methods=["GET"])
@auth_utils.require_admin
def get_user_stats(username):
    users = runtime_state.call_hook("load_users")
    if username not in users:
        return jsonify({"error": "User not found"}), 404

    u = users[username]
    timeframe = request.args.get("timeframe", "7d")
    start_date = request.args.get("start_date", "")
    end_date = request.args.get("end_date", "")

    tz_obj, tz_name = runtime_state.call_hook("get_tz_from_request")
    now = datetime.now(tz_obj)
    offset_minutes = db_mod.get_tz_offset_minutes(tz_obj, now)
    offset_sql = db_mod.format_tz_offset_sql(offset_minutes)

    conn = runtime_state.call_hook("get_db")
    try:
        time_filter = ""
        params = [username]

        if timeframe == "24h":
            start_dt = (now - timedelta(hours=23)).replace(minute=0, second=0, microsecond=0)
            time_filter = "AND timestamp >= ?"
            params.append(start_dt.astimezone(timezone.utc).strftime("%Y-%m-%d %H:%M:%S"))
        elif timeframe == "7d":
            start_dt = (now - timedelta(days=6)).replace(hour=0, minute=0, second=0, microsecond=0)
            time_filter = "AND timestamp >= ?"
            params.append(start_dt.astimezone(timezone.utc).strftime("%Y-%m-%d %H:%M:%S"))
        elif timeframe == "30d":
            start_dt = (now - timedelta(days=29)).replace(hour=0, minute=0, second=0, microsecond=0)
            time_filter = "AND timestamp >= ?"
            params.append(start_dt.astimezone(timezone.utc).strftime("%Y-%m-%d %H:%M:%S"))
        elif timeframe == "90d":
            start_dt = (now - timedelta(days=89)).replace(hour=0, minute=0, second=0, microsecond=0)
            time_filter = "AND timestamp >= ?"
            params.append(start_dt.astimezone(timezone.utc).strftime("%Y-%m-%d %H:%M:%S"))
        elif timeframe == "custom" and start_date and end_date:
            start_dt = datetime.strptime(start_date, "%Y-%m-%d").replace(
                hour=0, minute=0, second=0, tzinfo=tz_obj
            )
            end_dt = datetime.strptime(end_date, "%Y-%m-%d").replace(
                hour=23, minute=59, second=59, tzinfo=tz_obj
            )
            time_filter = "AND timestamp >= ? AND timestamp <= ?"
            params.extend(
                [
                    start_dt.astimezone(timezone.utc).strftime("%Y-%m-%d %H:%M:%S"),
                    end_dt.astimezone(timezone.utc).strftime("%Y-%m-%d %H:%M:%S"),
                ]
            )

        total_time_row = conn.execute(
            f"""
            SELECT COALESCE(SUM(duration_sec), 0) as total_seconds,
                   COUNT(id) as total_plays
            FROM play_events
            WHERE username = ? {time_filter}
            """,
            params,
        ).fetchone()
        total_seconds = total_time_row["total_seconds"] or 0
        total_plays = total_time_row["total_plays"] or 0

        last_login_row = conn.execute(
            "SELECT MAX(last_seen) as last_seen FROM user_device_totals WHERE username = ?",
            (username,),
        ).fetchone()
        last_seen = last_login_row["last_seen"] or None

        avg_daily_row = conn.execute(
            f"""
            SELECT COALESCE(AVG(daily_sum), 0) as avg_seconds
            FROM (
                SELECT date(datetime(timestamp, ?)) as day, SUM(duration_sec) as daily_sum
                FROM play_events
                WHERE username = ? {time_filter}
                GROUP BY day
            )
            """,
            [offset_sql] + params,
        ).fetchone()
        avg_daily_seconds = avg_daily_row["avg_seconds"] or 0

        most_played_rows = conn.execute(
            f"""
            SELECT track_id, playlist, SUM(duration_sec) as total_seconds, COUNT(*) as pings
            FROM play_events
            WHERE username = ? {time_filter}
            GROUP BY track_id, playlist
            ORDER BY total_seconds DESC
            LIMIT 10
            """,
            params,
        ).fetchall()
        most_played = []
        for r in most_played_rows:
            tp = r["track_id"]
            name, artist = library_scanner.parse_track_name(tp)
            most_played.append(
                {
                    "track_id": tp,
                    "name": name,
                    "artist": artist,
                    "playlist": r["playlist"] or "Library",
                    "total_seconds": r["total_seconds"],
                    "pings": r["pings"],
                }
            )

        user_artist_map = {}
        for r in conn.execute(
            f"SELECT track_id, duration_sec FROM play_events WHERE username = ? {time_filter}",
            params,
        ).fetchall():
            _, art = library_scanner.parse_track_name(r["track_id"])
            if art not in user_artist_map:
                user_artist_map[art] = {"artist": art, "total_seconds": 0, "play_count": 0}
            user_artist_map[art]["total_seconds"] += r["duration_sec"]
            user_artist_map[art]["play_count"] += 1
        top_artists = sorted(
            user_artist_map.values(),
            key=lambda x: (x["total_seconds"], x["play_count"]),
            reverse=True,
        )[:6]

        if timeframe == "24h":
            rows = conn.execute(
                f"""
                SELECT strftime('%H:00', datetime(timestamp, ?)) as label, SUM(duration_sec) as seconds, COUNT(id) as plays
                FROM play_events
                WHERE username = ? {time_filter}
                GROUP BY label
                ORDER BY label ASC
                """,
                [offset_sql] + params,
            ).fetchall()
        else:
            rows = conn.execute(
                f"""
                SELECT date(datetime(timestamp, ?)) as label, SUM(duration_sec) as seconds, COUNT(id) as plays
                FROM play_events
                WHERE username = ? {time_filter}
                GROUP BY label
                ORDER BY label ASC
                """,
                [offset_sql] + params,
            ).fetchall()
        graph_data = [dict(r) for r in rows]

        devices = conn.execute(
            """
            SELECT device_id, device_name, device_type, browser, os, last_seen, total_seconds
            FROM user_device_totals
            WHERE username = ?
            ORDER BY last_seen DESC
            """,
            (username,),
        ).fetchall()

        today_str = now.strftime("%Y-%m-%d")
        daily_row = conn.execute(
            "SELECT bytes_consumed, stream_requests FROM user_daily_data WHERE username = ? AND date = ?",
            (username, today_str),
        ).fetchone()
        today_bytes = daily_row["bytes_consumed"] if daily_row else 0
        tot_row = conn.execute("SELECT total_bytes FROM user_totals WHERE username = ?", (username,)).fetchone()
        total_bytes = (
            tot_row["total_bytes"]
            if tot_row and "total_bytes" in tot_row.keys() and tot_row["total_bytes"] is not None
            else 0
        )

        return jsonify(
            {
                "username": username,
                "role": u.get("role", "user"),
                "rules": u.get("rules", {"allowed_playlists": ["*"]}),
                "timezone": tz_name,
                "total_seconds": total_seconds,
                "total_plays": total_plays,
                "avg_daily_seconds": avg_daily_seconds,
                "last_seen": last_seen,
                "most_played": most_played,
                "top_artists": top_artists,
                "graph_data": graph_data,
                "devices": [dict(r) for r in devices],
                "data_consumed_today": {
                    "bytes": today_bytes,
                    "formatted": db_mod.format_bytes(today_bytes),
                    "date": today_str,
                },
                "data_consumed_total": {
                    "bytes": total_bytes,
                    "formatted": db_mod.format_bytes(total_bytes),
                },
            }
        )
    finally:
        conn.close()
