"""Sangita Backend Application Factory & Compatibility Entry Point."""

import atexit
import os
import sys
import types

_BACKEND_DIR = os.path.dirname(os.path.abspath(__file__))
if _BACKEND_DIR not in sys.path:
    sys.path.insert(0, _BACKEND_DIR)

from flask import Flask, abort, jsonify, request, send_from_directory
from werkzeug.security import check_password_hash, generate_password_hash

import auth_utils
from blueprints import ALL_BLUEPRINTS
from blueprints.library import get_track_durations
from blueprints.stream import extract_cover_art, process_cover_image
import db as db_mod
import library_scanner
import runtime_state

# Re-export compatibility constants & helpers
DEFAULT_TIMEZONE = runtime_state.DEFAULT_TIMEZONE
AUDIO_EXTS = runtime_state.AUDIO_EXTS
DEFAULT_TOKEN_TTL = runtime_state.DEFAULT_TOKEN_TTL
MAX_FAILED_LOGIN_ATTEMPTS = runtime_state.MAX_FAILED_LOGIN_ATTEMPTS
LOGIN_LOCKOUT_SECONDS = runtime_state.LOGIN_LOCKOUT_SECONDS

MUSIC_DIR = runtime_state.MUSIC_DIR
USERNAME = runtime_state.USERNAME
PASSWORD = runtime_state.PASSWORD
DATA_DIR = runtime_state.DATA_DIR
USERS_FILE = runtime_state.USERS_FILE
STATS_DB = runtime_state.STATS_DB
SECRET_KEY = runtime_state.SECRET_KEY
TOKEN_TTL = runtime_state.TOKEN_TTL
_users_cache = runtime_state._users_cache
_durations_cache = runtime_state._durations_cache
_track_metadata_cache = runtime_state._track_metadata_cache
mutagen = runtime_state.mutagen
Picture = runtime_state.Picture

_load_or_generate_secret_key = runtime_state.load_or_generate_secret_key
_load_and_validate_token_ttl = runtime_state.load_and_validate_token_ttl

SensitiveDataRedactingFilter = db_mod.SensitiveDataRedactingFilter
_sensitive_filter = db_mod._sensitive_filter
get_tz_from_request = db_mod.get_tz_from_request
get_tz_offset_minutes = db_mod.get_tz_offset_minutes
format_tz_offset_sql = db_mod.format_tz_offset_sql
format_timestamp_tz = db_mod.format_timestamp_tz
get_db = db_mod.get_db
close_db = db_mod.close_db
init_db = db_mod.init_db
migrate_v2_schema = db_mod.migrate_v2_schema
sync_folder_playlists = db_mod.sync_folder_playlists
format_bytes = db_mod.format_bytes
record_user_data_consumption = db_mod.record_user_data_consumption
load_users = db_mod.load_users
save_users = db_mod.save_users

USERNAME_REGEX = auth_utils.USERNAME_REGEX
_make_token = auth_utils._make_token
_verify_token = auth_utils._verify_token
require_auth = auth_utils.require_auth
require_admin = auth_utils.require_admin
_get_client_ip = auth_utils._get_client_ip
_check_login_lockout = auth_utils._check_login_lockout
_record_failed_login = auth_utils._record_failed_login
_clear_login_lockout = auth_utils._clear_login_lockout
SlidingWindowRateLimiter = auth_utils.SlidingWindowRateLimiter
rate_limiter = auth_utils.rate_limiter
rate_limit = auth_utils.rate_limit
sanitize_name = auth_utils.sanitize_name
get_user_allowed_sources = auth_utils.get_user_allowed_sources
user_has_source_access = auth_utils.user_has_source_access
_resolve_music_relpath = auth_utils._resolve_music_relpath
user_can_access_track = auth_utils.user_can_access_track
user_has_playlist_access = auth_utils.user_has_playlist_access
get_track_info = auth_utils.get_track_info
_is_authorized_node_or_admin = auth_utils._is_authorized_node_or_admin
_get_free_disk_mb = auth_utils._get_free_disk_mb

parse_track_name = library_scanner.parse_track_name
get_track_source = library_scanner.get_track_source
_read_track_tags = library_scanner.read_track_tags
scan_library_to_cache = library_scanner.scan_library_to_cache
ensure_catalog_fresh = library_scanner.ensure_catalog_fresh


def _register_default_hooks():
    defaults = {
        "get_db": db_mod.get_db,
        "close_db": db_mod.close_db,
        "load_users": db_mod.load_users,
        "save_users": db_mod.save_users,
        "_make_token": auth_utils._make_token,
        "_verify_token": auth_utils._verify_token,
        "_get_client_ip": auth_utils._get_client_ip,
        "_is_authorized_node_or_admin": auth_utils._is_authorized_node_or_admin,
        "get_tz_from_request": db_mod.get_tz_from_request,
        "record_user_data_consumption": db_mod.record_user_data_consumption,
        "migrate_v2_schema": db_mod.migrate_v2_schema,
        "sync_folder_playlists": db_mod.sync_folder_playlists,
    }
    for k, v in defaults.items():
        runtime_state.hooks.setdefault(k, v)


def add_security_headers(response):
    """OWASP Security Headers and strict CORS."""
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "SAMEORIGIN"
    response.headers["X-XSS-Protection"] = "1; mode=block"
    response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    response.headers["Permissions-Policy"] = (
        "accelerometer=(), camera=(), geolocation=(), gyroscope=(), "
        "magnetometer=(), microphone=(), payment=(), usb=()"
    )
    response.headers["Content-Security-Policy"] = (
        "default-src 'self'; "
        "script-src 'self' 'unsafe-inline' 'unsafe-eval'; "
        "style-src 'self' 'unsafe-inline'; "
        "img-src 'self' data: blob:; "
        "media-src 'self' blob:; "
        "connect-src 'self' ws: wss: http: https:; "
        "font-src 'self' data:; "
        "frame-ancestors 'self';"
    )
    cors_env = (os.environ.get("CORS_ORIGIN") or "").strip()
    req_origin = request.headers.get("Origin")
    if cors_env == "*":
        response.headers["Access-Control-Allow-Origin"] = "*"
    elif cors_env:
        allowed_origins = {o.strip() for o in cors_env.split(",") if o.strip()}
        if req_origin in allowed_origins:
            response.headers["Access-Control-Allow-Origin"] = req_origin
            response.headers["Vary"] = "Origin"
    elif req_origin:
        host = request.host.split(":")[0]
        if "localhost" in req_origin or "127.0.0.1" in req_origin or host in req_origin:
            response.headers["Access-Control-Allow-Origin"] = req_origin
            response.headers["Vary"] = "Origin"

    response.headers["Access-Control-Allow-Credentials"] = "true"
    response.headers["Access-Control-Allow-Methods"] = "GET, POST, PUT, DELETE, OPTIONS"
    response.headers["Access-Control-Allow-Headers"] = (
        "Content-Type, Authorization, X-Forwarded-For, X-Timezone, X-Sangita-Node-Secret, X-Client-App"
    )
    return response


def handle_options(path=""):
    return jsonify({"status": "ok"}), 200


def serve_frontend(path):
    if path.startswith("api/") or path == "api" or path.lstrip("/").startswith("api/"):
        abort(404)
    if request.method not in ("GET", "HEAD"):
        abort(405)
    static_dir = os.path.abspath(os.path.join(os.path.dirname(__file__), "static"))
    if not os.path.isdir(static_dir):
        return jsonify({"status": "Sangita Backend API is running", "version": "2.0.0"}), 200
    if path:
        safe_path = os.path.normpath(path)
        if safe_path.startswith("..") or safe_path.startswith("/"):
            abort(403)
        full_path = os.path.join(static_dir, safe_path)
        real_static = os.path.realpath(static_dir)
        real_target = os.path.realpath(full_path)
        if not (real_target == real_static or real_target.startswith(real_static + os.sep)):
            abort(403)
        if os.path.isfile(full_path):
            return send_from_directory(static_dir, safe_path)
    index_file = os.path.join(static_dir, "index.html")
    if os.path.isfile(index_file):
        return send_from_directory(static_dir, "index.html")
    return jsonify({"status": "Sangita Backend API is running", "version": "2.0.0"}), 200


def create_app():
    if runtime_state.flask_app is not None:
        return runtime_state.flask_app

    flask_app = Flask(__name__, static_folder=None)
    flask_app.logger.addFilter(db_mod._sensitive_filter)
    flask_app.config["DEBUG"] = False
    flask_app.config["ENV"] = os.environ.get("FLASK_ENV", "production")
    runtime_state.flask_app = flask_app

    _register_default_hooks()
    db_mod.init_db()
    atexit.register(db_mod.run_pragma_optimize)

    flask_app.teardown_appcontext(db_mod.close_db)
    flask_app.after_request(add_security_headers)
    flask_app.add_url_rule("/<path:path>", view_func=handle_options, methods=["OPTIONS"])
    flask_app.add_url_rule("/", view_func=handle_options, methods=["OPTIONS"])

    for bp in ALL_BLUEPRINTS:
        flask_app.register_blueprint(bp)

    flask_app.add_url_rule(
        "/", defaults={"path": ""}, view_func=serve_frontend, methods=["GET", "POST", "PUT", "DELETE", "PATCH", "HEAD", "OPTIONS"]
    )
    flask_app.add_url_rule(
        "/<path:path>", view_func=serve_frontend, methods=["GET", "POST", "PUT", "DELETE", "PATCH", "HEAD", "OPTIONS"]
    )

    @flask_app.errorhandler(400)
    def bad_request(e):
        return jsonify({"error": "Bad request"}), 400

    @flask_app.errorhandler(403)
    def forbidden(e):
        return jsonify({"error": "Forbidden"}), 403

    @flask_app.errorhandler(404)
    def not_found(e):
        return jsonify({"error": "Resource not found"}), 404

    @flask_app.errorhandler(405)
    def method_not_allowed(e):
        return jsonify({"error": "Method not allowed"}), 405

    @flask_app.errorhandler(429)
    def too_many_requests(e):
        return jsonify({"error": "Too many requests. Please slow down."}), 429

    @flask_app.errorhandler(500)
    def internal_error(e):
        return jsonify({"error": "Internal server error"}), 500

    return flask_app


app = create_app()


class _SangitaModule(types.ModuleType):
    """Synchronizes dynamic test mutations and mock.patch calls across app & backend.app."""

    def __getattribute__(self, name):
        if name in runtime_state.STATE_ATTRS:
            return getattr(runtime_state, name)
        if name in runtime_state.HOOK_ATTRS and name in runtime_state.hooks:
            return runtime_state.hooks[name]
        return super().__getattribute__(name)

    def __setattr__(self, name, value):
        super().__setattr__(name, value)
        if name in runtime_state.STATE_ATTRS:
            setattr(runtime_state, name, value)
            if name == "MUSIC_DIR":
                runtime_state._catalog_fresh_cache["music_dir"] = None
            elif name == "STATS_DB":
                runtime_state._catalog_fresh_cache["stats_db"] = None
        elif name in runtime_state.HOOK_ATTRS:
            runtime_state.hooks[name] = value


sys.modules[__name__].__class__ = _SangitaModule

if __name__ == "__main__":
    app.run(host="0.0.0.0", port=5000, debug=False)
