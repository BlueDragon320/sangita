"""Unified v2 Search, Suggest, and Click-Through Telemetry routes."""

from flask import Blueprint, g, jsonify, request

import auth_utils
import library_scanner
import runtime_state
import search_engine

search_bp = Blueprint("search", __name__)


def _parse_bool_arg(val):
    if val is None or val == "":
        return None
    s = str(val).strip().lower()
    if s in ("1", "true", "yes"):
        return True
    if s in ("0", "false", "no"):
        return False
    return None


@search_bp.route("/api/v2/search", methods=["GET"])
@auth_utils.require_auth
def v2_search():
    q = request.args.get("q") or request.args.get("query") or ""
    raw_types = (request.args.get("types") or "track,artist,playlist,lyrics").strip()
    types = [t.strip().lower() for t in raw_types.split(",") if t.strip()]
    artist_filter = request.args.get("artist", "").strip()
    format_filter = request.args.get("format", "").strip()
    has_lyrics = _parse_bool_arg(request.args.get("has_lyrics"))
    unplayed = _parse_bool_arg(request.args.get("unplayed"))
    raw_fav = request.args.get("favorites")
    if raw_fav is None:
        raw_fav = request.args.get("favorites_only")
    favorites = _parse_bool_arg(raw_fav)
    sort_by = (request.args.get("sort") or "relevance").strip().lower()
    if sort_by not in ("relevance", "plays", "recent", "duration"):
        sort_by = "relevance"

    try:
        limit = min(100, max(1, int(request.args.get("limit", 30))))
    except (ValueError, TypeError):
        limit = 30
    try:
        offset = max(0, int(request.args.get("offset", 0)))
    except (ValueError, TypeError):
        offset = 0

    client_app = (request.args.get("client_app") or request.headers.get("X-Client-App") or "web").strip().lower()

    conn = runtime_state.call_hook("get_db")
    try:
        library_scanner.ensure_catalog_fresh(conn)
        payload = search_engine.search_catalog(
            conn,
            g.user,
            q,
            auth_utils.user_can_access_track,
            auth_utils.user_has_source_access,
            auth_utils.user_has_playlist_access,
            types=types,
            artist_filter=artist_filter,
            format_filter=format_filter,
            has_lyrics_filter=has_lyrics,
            unplayed_filter=unplayed,
            favorites_filter=favorites,
            sort_by=sort_by,
            limit=limit,
            offset=offset,
            client_app=client_app,
            log_event=True,
        )
        return jsonify(payload), 200
    finally:
        conn.close()


@search_bp.route("/api/v2/search/suggest", methods=["GET"])
@auth_utils.require_auth
def v2_search_suggest():
    q = (request.args.get("q") or "").strip()
    try:
        limit = min(12, max(1, int(request.args.get("limit", 8))))
    except (ValueError, TypeError):
        limit = 8

    if not q:
        return jsonify({"query": "", "suggestions": []}), 200

    conn = runtime_state.call_hook("get_db")
    try:
        library_scanner.ensure_catalog_fresh(conn)
        payload = search_engine.suggest_catalog(
            conn,
            g.user,
            q,
            auth_utils.user_can_access_track,
            auth_utils.user_has_source_access,
            auth_utils.user_has_playlist_access,
            limit=limit,
        )
        return jsonify(payload), 200
    finally:
        conn.close()


@search_bp.route("/api/v2/search/click", methods=["POST"])
@auth_utils.require_auth
def v2_search_click():
    data = request.get_json(silent=True) or {}
    clicked_type = (data.get("clicked_type") or "").strip()
    clicked_id = (data.get("clicked_id") or "").strip()
    search_event_id = data.get("search_event_id")
    query = (data.get("query") or "").strip()
    client_app = (data.get("client_app") or "web").strip().lower()

    if not clicked_type or not clicked_id:
        return jsonify({"error": "clicked_type and clicked_id are required"}), 400

    username = g.user.get("username", "admin")
    conn = runtime_state.call_hook("get_db")
    try:
        updated = False
        if search_event_id:
            cur = conn.execute(
                """
                UPDATE search_events
                SET clicked_type = ?, clicked_id = ?
                WHERE id = ? AND username = ?
                """,
                (clicked_type, clicked_id, int(search_event_id), username),
            )
            updated = cur.rowcount > 0

        if not updated and query:
            norm_q = search_engine.normalize_search_text(query)
            row = conn.execute(
                """
                SELECT id FROM search_events
                WHERE username = ? AND normalized_query = ?
                ORDER BY id DESC LIMIT 1
                """,
                (username, norm_q),
            ).fetchone()
            if row:
                conn.execute(
                    "UPDATE search_events SET clicked_type = ?, clicked_id = ? WHERE id = ?",
                    (clicked_type, clicked_id, row["id"]),
                )
                updated = True

        if not updated:
            conn.execute(
                """
                INSERT INTO search_events (username, query, normalized_query, result_count, clicked_type, clicked_id, client_app)
                VALUES (?, ?, ?, 1, ?, ?, ?)
                """,
                (
                    username,
                    query or clicked_id,
                    search_engine.normalize_search_text(query or clicked_id),
                    clicked_type,
                    clicked_id,
                    client_app,
                ),
            )
        conn.commit()
        return jsonify({"status": "ok"}), 200
    finally:
        conn.close()
