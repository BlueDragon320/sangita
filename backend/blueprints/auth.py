"""Authentication and health-check routes."""

import os
import sqlite3

from flask import Blueprint, g, jsonify, request
import requests
from werkzeug.security import check_password_hash

import auth_utils
import runtime_state

auth_bp = Blueprint("auth", __name__)


@auth_bp.route("/health", methods=["GET", "HEAD"])
@auth_bp.route("/api/health", methods=["GET", "HEAD"])
def api_health():
    """Health check & storage observability endpoint."""
    db_ok = False
    stats_count = 0
    db_status = "ok"
    conn = None

    try:
        conn = runtime_state.call_hook("get_db")
        try:
            row = conn.execute("SELECT COUNT(*) FROM play_events").fetchone()
            stats_count = int(row[0]) if row else 0
            db_ok = True
        except sqlite3.OperationalError:
            conn.execute("SELECT 1").fetchone()
            stats_count = 0
            db_ok = True
    except Exception:
        db_ok = False
        db_status = "error"
        stats_count = None
    finally:
        if conn is not None:
            try:
                conn.close()
            except Exception:
                pass

    database_payload = {
        "status": db_status if db_ok else "error",
        "stats_count": stats_count,
    }

    data_free_mb = auth_utils._get_free_disk_mb(runtime_state.DATA_DIR)
    music_free_mb = auth_utils._get_free_disk_mb(runtime_state.MUSIC_DIR)
    storage_payload = {
        "data_dir_free_mb": data_free_mb,
        "music_dir_free_mb": music_free_mb,
    }
    storage_ok = data_free_mb > 0 and music_free_mb > 0

    sync_url = (os.environ.get("SYNC_SERVER_URL") or "").strip()
    if not sync_url:
        sync_server_status = "disabled"
    else:
        try:
            clean_url = sync_url.rstrip("/")
            res = requests.get(f"{clean_url}/health", timeout=2.0)
            if res.status_code == 200:
                sync_server_status = "ok"
            elif res.status_code < 500:
                res_base = requests.get(clean_url, timeout=2.0)
                sync_server_status = "ok" if res_base.status_code < 400 else "unreachable"
            else:
                sync_server_status = "unreachable"
        except Exception:
            sync_server_status = "unreachable"

    critical_failure = (not db_ok) or (not storage_ok)
    is_degraded = critical_failure or (sync_server_status == "unreachable")
    overall_status = "degraded" if is_degraded else "ok"
    http_code = 503 if critical_failure else 200

    return (
        jsonify(
            {
                "status": overall_status,
                "database": database_payload,
                "storage": storage_payload,
                "sync_server": sync_server_status,
                "version": "2.0.0",
            }
        ),
        http_code,
    )


@auth_bp.route("/api/login", methods=["POST"])
@auth_utils.rate_limit(limit=15, window=60, key_prefix="login")
def login():
    data = request.get_json(silent=True) or {}
    username = (data.get("username") or "").strip()
    password = data.get("password") or ""
    ip = runtime_state.call_hook("_get_client_ip")

    is_locked, remaining_sec = auth_utils._check_login_lockout(username, ip)
    if is_locked:
        mins = remaining_sec // 60
        secs = remaining_sec % 60
        time_msg = f"{mins}m {secs}s" if mins > 0 else f"{secs}s"
        resp = jsonify(
            {
                "error": f"Too many failed login attempts. Locked out for {time_msg}. Please wait before trying again.",
                "retry_after": remaining_sec,
            }
        )
        resp.headers["Retry-After"] = str(remaining_sec)
        return resp, 429

    users = runtime_state.call_hook("load_users")
    user = users.get(username)
    if user and user.get("password_hash") and check_password_hash(user["password_hash"], password):
        auth_utils._clear_login_lockout(username, ip)
        return jsonify(
            {
                "token": runtime_state.call_hook("_make_token", username),
                "username": username,
                "role": user.get("role", "user"),
            }
        )

    is_now_locked, remaining_sec, remaining_attempts = auth_utils._record_failed_login(username, ip)
    if is_now_locked:
        mins = remaining_sec // 60
        secs = remaining_sec % 60
        time_msg = f"{mins}m {secs}s" if mins > 0 else f"{secs}s"
        resp = jsonify(
            {
                "error": f"Too many failed login attempts. Locked out for {time_msg}. Please wait before trying again.",
                "retry_after": remaining_sec,
            }
        )
        resp.headers["Retry-After"] = str(remaining_sec)
        return resp, 429

    if remaining_attempts > 0:
        msg = (
            f"Invalid username or password ({remaining_attempts} attempt"
            f"{'s' if remaining_attempts > 1 else ''} remaining before 5-minute lockout)"
        )
    else:
        msg = "Invalid username or password"
    return jsonify({"error": msg}), 401


@auth_bp.route("/api/me")
@auth_utils.require_auth
def get_me():
    return jsonify(
        {
            "username": g.username,
            "role": g.user.get("role", "user"),
            "rules": g.user.get("rules", {"allowed_playlists": ["*"]}),
        }
    )
