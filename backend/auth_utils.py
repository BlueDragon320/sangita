"""Authentication, authorization, rate-limiting, and path-access utilities."""

import base64
from functools import wraps
import hashlib
import hmac
import json
import os
import re
import shutil
import threading
import time
import urllib.parse

from flask import g, jsonify, request

import library_scanner
import runtime_state

USERNAME_REGEX = re.compile(r"^[a-zA-Z0-9_\-\.@]{2,32}$")


def _make_token(username):
    payload = json.dumps({"u": username, "exp": int(time.time()) + int(runtime_state.TOKEN_TTL)})
    b64 = base64.urlsafe_b64encode(payload.encode()).decode()
    sig = hmac.new(runtime_state.SECRET_KEY.encode(), b64.encode(), hashlib.sha256).hexdigest()
    return f"{b64}.{sig}"


def _verify_token(token):
    if not token:
        return None
    try:
        b64, sig = token.rsplit(".", 1)
        expected = hmac.new(runtime_state.SECRET_KEY.encode(), b64.encode(), hashlib.sha256).hexdigest()
        if not hmac.compare_digest(sig, expected):
            return None
        payload = json.loads(base64.urlsafe_b64decode(b64 + "==").decode())
        if payload.get("exp", 0) < time.time():
            return None
        username = payload.get("u")
        users = runtime_state.call_hook("load_users")
        if username not in users:
            return None
        return username
    except Exception:
        return None


def require_auth(f):
    @wraps(f)
    def decorated(*args, **kwargs):
        header = request.headers.get("Authorization", "").replace("Bearer ", "")
        token = header or request.args.get("token", "")
        username = runtime_state.call_hook("_verify_token", token)
        if not username:
            return jsonify({"error": "Unauthorized"}), 401
        users = runtime_state.call_hook("load_users")
        g.username = username
        g.user = users.get(username)
        return f(*args, **kwargs)

    return decorated


def require_admin(f):
    @wraps(f)
    @require_auth
    def decorated(*args, **kwargs):
        if g.user.get("role") != "admin":
            return jsonify({"error": "Forbidden - Admin access required"}), 403
        return f(*args, **kwargs)

    return decorated


def _get_client_ip():
    if request.remote_addr in ("127.0.0.1", "::1", "localhost") and request.headers.get("X-Forwarded-For"):
        return request.headers.get("X-Forwarded-For").split(",")[0].strip()
    return request.remote_addr or "127.0.0.1"


def _check_login_lockout(username, ip):
    now = time.time()
    user_norm = (username or "").strip().lower()
    keys = [f"ip:{ip}"]
    if user_norm:
        keys.append(f"user_ip:{user_norm}@{ip}")

    conn = None
    try:
        conn = runtime_state.call_hook("get_db")
        placeholders = ",".join("?" for _ in keys)
        rows = conn.execute(
            f"SELECT lock_key, failed_attempts, locked_until FROM login_lockouts WHERE lock_key IN ({placeholders})",
            keys,
        ).fetchall()

        max_remaining = 0
        for r in rows:
            locked_until = r["locked_until"] or 0
            if locked_until > now:
                rem = locked_until - now
                if rem > max_remaining:
                    max_remaining = rem

        if max_remaining > 0:
            return True, int(max_remaining)
        return False, 0
    except Exception as e:
        print(f"[Lockout Check Error] {e}")
        return False, 0
    finally:
        if conn is not None:
            conn.close()


def _record_failed_login(username, ip):
    now = time.time()
    user_norm = (username or "").strip().lower()
    keys = [f"ip:{ip}"]
    if user_norm:
        keys.append(f"user_ip:{user_norm}@{ip}")

    conn = None
    try:
        conn = runtime_state.call_hook("get_db")
        max_attempts = 0
        is_locked = False
        remaining = 0

        for key in keys:
            row = conn.execute(
                "SELECT failed_attempts, locked_until FROM login_lockouts WHERE lock_key = ?",
                (key,),
            ).fetchone()

            current_count = 0
            if row:
                if (row["locked_until"] or 0) > 0 and (row["locked_until"] or 0) <= now:
                    current_count = 0
                else:
                    current_count = row["failed_attempts"] or 0

            new_count = current_count + 1
            max_attempts = max(max_attempts, new_count)

            locked_until = 0
            if new_count >= runtime_state.MAX_FAILED_LOGIN_ATTEMPTS:
                locked_until = now + runtime_state.LOGIN_LOCKOUT_SECONDS
                is_locked = True
                remaining = runtime_state.LOGIN_LOCKOUT_SECONDS

            conn.execute(
                """
                INSERT INTO login_lockouts (lock_key, failed_attempts, locked_until, last_attempt)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(lock_key) DO UPDATE SET
                    failed_attempts = excluded.failed_attempts,
                    locked_until = excluded.locked_until,
                    last_attempt = excluded.last_attempt
                """,
                (key, new_count, locked_until, now),
            )

        conn.commit()
        remaining_attempts = max(0, runtime_state.MAX_FAILED_LOGIN_ATTEMPTS - max_attempts)
        return is_locked, remaining, remaining_attempts
    except Exception as e:
        print(f"[Record Failed Login Error] {e}")
        return False, 0, 0
    finally:
        if conn is not None:
            conn.close()


def _clear_login_lockout(username, ip):
    user_norm = (username or "").strip().lower()
    keys = [f"ip:{ip}"]
    if user_norm:
        keys.append(f"user_ip:{user_norm}@{ip}")

    conn = None
    try:
        conn = runtime_state.call_hook("get_db")
        placeholders = ",".join("?" for _ in keys)
        conn.execute(f"DELETE FROM login_lockouts WHERE lock_key IN ({placeholders})", keys)
        conn.commit()
    except Exception:
        pass
    finally:
        if conn is not None:
            conn.close()


class SlidingWindowRateLimiter:
    """Thread-safe in-memory sliding-window IP rate limiter."""

    def __init__(self):
        self._records = {}
        self._lock = threading.Lock()

    def is_allowed(self, key, limit, window):
        flask_app = runtime_state.flask_app
        if flask_app is not None and flask_app.config.get("TESTING"):
            return True, 0
        now = time.time()
        with self._lock:
            timestamps = self._records.get(key, [])
            timestamps = [t for t in timestamps if t > now - window]
            if len(timestamps) >= limit:
                oldest = timestamps[0]
                retry_after = max(1, int(window - (now - oldest)))
                self._records[key] = timestamps
                return False, retry_after
            timestamps.append(now)
            self._records[key] = timestamps
            if len(self._records) > 5000:
                self._records = {
                    k: v for k, v in self._records.items() if v and v[-1] > now - 3600
                }
            return True, 0


rate_limiter = SlidingWindowRateLimiter()


def rate_limit(limit=60, window=60, key_prefix="general"):
    def decorator(f):
        @wraps(f)
        def wrapped(*args, **kwargs):
            ip = runtime_state.call_hook("_get_client_ip")
            allowed, retry_after = rate_limiter.is_allowed(
                f"{key_prefix}:{ip}", limit, window
            )
            if not allowed:
                resp = jsonify(
                    {
                        "error": "Too many requests. Please slow down.",
                        "retry_after": retry_after,
                    }
                )
                resp.headers["Retry-After"] = str(retry_after)
                return resp, 429
            return f(*args, **kwargs)

        return wrapped

    return decorator


def sanitize_name(name, max_len=64):
    """Sanitize user playlist and identifier strings against injection and traversal."""
    if not name or not isinstance(name, str):
        return None
    cleaned = "".join(
        ch for ch in name.strip() if ch.isprintable() and ch not in ("\n", "\r", "\t", "\0")
    )
    if not cleaned or len(cleaned) > max_len or "/" in cleaned or "\\" in cleaned or ".." in cleaned:
        return None
    return cleaned


def get_user_allowed_sources(user):
    """Return list of allowed source folder names or ['*'] for admin/wildcard."""
    if not user:
        return []
    if user.get("role") == "admin":
        return ["*"]
    rules = user.get("rules", {})
    if "allowed_folders" in rules:
        return rules.get("allowed_folders") or []
    return rules.get("allowed_playlists", ["*"])


def user_has_source_access(user, source_name):
    """Return True if user is authorized to access songs in source_name."""
    if not user:
        return False
    if user.get("role") == "admin":
        return True
    allowed = get_user_allowed_sources(user)
    if "*" in allowed:
        return True
    return source_name in allowed


def _resolve_music_relpath(filepath):
    """Normalize music relative path from request/URL parameter safely."""
    if not filepath or not isinstance(filepath, str):
        return ""
    music_dir = runtime_state.MUSIC_DIR
    cand = os.path.normpath(filepath).replace("\\", "/")
    if os.path.exists(os.path.join(music_dir, cand)):
        return cand
    unquoted = os.path.normpath(urllib.parse.unquote(filepath)).replace("\\", "/")
    if os.path.exists(os.path.join(music_dir, unquoted)):
        return unquoted
    return cand


def user_can_access_track(user, track_path):
    """Return True if user has access to the source folder containing track_path."""
    source_name = library_scanner.get_track_source(track_path)
    return user_has_source_access(user, source_name)


def user_has_playlist_access(conn, user, playlist):
    """Return True if user is authorized to access the given playlist."""
    if not user or not playlist:
        return False
    if user.get("role") == "admin":
        return True
    pl = dict(playlist) if not isinstance(playlist, dict) else playlist
    username = user.get("username", "admin")
    if pl.get("owner") == username:
        return True
    if pl.get("is_folder_playlist"):
        sf_name = pl.get("source_folder_name") or pl.get("title")
        return user_has_source_access(user, sf_name)
    if pl.get("visibility") == "public":
        return True
    grant = conn.execute(
        "SELECT 1 FROM playlist_access_grants WHERE playlist_id = ? AND username = ?",
        (pl["id"], username),
    ).fetchone()
    return bool(grant)


def get_track_info(track_path):
    """Retrieve metadata (title, artist, duration) for a given track_path."""
    name, artist = library_scanner.parse_track_name(track_path)
    duration = None
    conn = None
    try:
        conn = runtime_state.call_hook("get_db")
        row = conn.execute(
            "SELECT duration, title, artist FROM track_cache WHERE path = ?",
            (track_path,),
        ).fetchone()
        if row:
            if row["duration"]:
                duration = row["duration"]
            if row["title"]:
                name = row["title"]
            if row["artist"]:
                artist = row["artist"]
    except Exception:
        pass
    finally:
        if conn is not None:
            conn.close()
    return {
        "track_path": track_path,
        "title": name,
        "artist": artist,
        "duration": duration,
    }


def _is_authorized_node_or_admin():
    """Verify authorization via Bearer JWT (admin only), internal node cluster secret, or loopback."""
    header = request.headers.get("Authorization", "").replace("Bearer ", "")
    token = header or request.args.get("token", "")
    if token:
        username = runtime_state.call_hook("_verify_token", token)
        if username:
            users = runtime_state.call_hook("load_users")
            user = users.get(username)
            if user and user.get("role") == "admin":
                return True
        return False

    node_secret = request.headers.get("X-Sangita-Node-Secret") or request.args.get("node_secret")
    if node_secret and hmac.compare_digest(node_secret, runtime_state.SECRET_KEY):
        return True

    client_ip = runtime_state.call_hook("_get_client_ip")
    if client_ip in ("127.0.0.1", "::1", "localhost"):
        return True

    return False


def _get_free_disk_mb(path):
    """Safely calculate available disk space in megabytes for a given path using shutil.disk_usage."""
    try:
        p = os.path.abspath(path)
        while p and not os.path.exists(p):
            parent = os.path.dirname(p)
            if parent == p:
                break
            p = parent
        if os.path.exists(p):
            usage = shutil.disk_usage(p)
            return round(usage.free / (1024 * 1024), 2)
    except Exception:
        pass
    return 0.0
