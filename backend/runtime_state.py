"""Shared runtime state and configuration registry for Sangita backend.

Keeps module-level configuration and patchable test hooks synchronized whether
`app` is imported as `import app` or `from backend import app`.
"""

import os
import secrets
import threading

try:
    import mutagen
    from mutagen.flac import Picture
except ImportError:
    mutagen = None
    Picture = None

try:
    from PIL import Image, ImageChops, ImageStat
except ImportError:
    Image = None
    ImageChops = None
    ImageStat = None

DEFAULT_TIMEZONE = "Asia/Kolkata"
AUDIO_EXTS = (".mp3", ".wav", ".ogg", ".flac", ".m4a", ".aac", ".opus")
DEFAULT_TOKEN_TTL = 2592000  # 30 days in seconds (86400 * 30)
MAX_FAILED_LOGIN_ATTEMPTS = 3
LOGIN_LOCKOUT_SECONDS = 300

MUSIC_DIR = os.path.abspath(os.environ.get("MUSIC_DIR", "./music"))
USERNAME = os.environ.get("SANGITA_USER", "admin")
PASSWORD = os.environ.get("SANGITA_PASS", "sangita123")


def _resolve_initial_data_dir():
    data_dir = os.environ.get("DATA_DIR", "/app/data")
    if not os.path.exists(data_dir):
        cand_root = os.path.join(
            os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data"
        )
        if os.path.exists(cand_root):
            data_dir = cand_root
        else:
            data_dir = os.path.join(os.path.dirname(os.path.abspath(__file__)), "data")
    os.makedirs(data_dir, exist_ok=True)
    return data_dir


DATA_DIR = _resolve_initial_data_dir()
USERS_FILE = os.path.join(DATA_DIR, "users.json")
STATS_DB = os.path.join(DATA_DIR, "stats.db")


def load_or_generate_secret_key():
    """Ensure cryptographically secure persistent SECRET_KEY if not configured via environment."""
    env_secret = (os.environ.get("SECRET_KEY") or "").strip()
    if env_secret and env_secret != "change-this-secret":
        return env_secret
    key_path = os.path.join(DATA_DIR, ".secret_key")
    if os.path.isfile(key_path):
        try:
            with open(key_path, "r", encoding="utf-8") as f:
                saved = f.read().strip()
                if len(saved) >= 32:
                    return saved
        except Exception:
            pass
    new_secret = secrets.token_hex(32)
    try:
        with open(key_path, "w", encoding="utf-8") as f:
            f.write(new_secret)
        try:
            os.chmod(key_path, 0o600)
        except Exception:
            pass
    except Exception:
        pass
    return new_secret


def load_and_validate_token_ttl(raw=None):
    if raw is None:
        raw = os.environ.get("TOKEN_TTL")
    if raw is None or (isinstance(raw, str) and not raw.strip()):
        return DEFAULT_TOKEN_TTL
    try:
        val = int(raw)
    except (ValueError, TypeError) as e:
        raise ValueError(
            f"Invalid TOKEN_TTL configuration: '{raw}' is not a valid integer. Expected positive integer number of seconds."
        ) from e
    if val <= 0:
        raise ValueError(
            f"Invalid TOKEN_TTL configuration: '{val}' must be a positive integer greater than 0."
        )
    return val


SECRET_KEY = load_or_generate_secret_key()
TOKEN_TTL = load_and_validate_token_ttl()

if PASSWORD == "sangita123":
    print("[SECURITY WARNING] Default admin password 'sangita123' is active. Set SANGITA_PASS in production.")

# Shared caches
_users_cache = {"mtime": None, "size": None, "users_file": None, "stats_db": None, "data": None}
_durations_cache = {"ts": 0, "data": None}
_track_metadata_cache = {}
_catalog_fresh_cache = {"music_dir": None, "stats_db": None, "dir_sig": None, "checked_ts": 0.0}

rescan_lock = threading.Lock()
rescan_state = {
    "running": False,
    "scanned": 0,
    "total": 0,
    "updated": 0,
    "started_at": None,
    "finished_at": None,
    "error": None,
}

# Shared Flask app and patchable function hooks
flask_app = None
hooks = {}

# Keys kept dynamically synchronized across module namespaces
STATE_ATTRS = frozenset({
    "MUSIC_DIR",
    "DATA_DIR",
    "USERS_FILE",
    "STATS_DB",
    "USERNAME",
    "PASSWORD",
    "SECRET_KEY",
    "TOKEN_TTL",
    "_users_cache",
    "_durations_cache",
    "_track_metadata_cache",
    "mutagen",
    "Picture",
})

HOOK_ATTRS = frozenset({
    "get_db",
    "close_db",
    "load_users",
    "save_users",
    "_make_token",
    "_verify_token",
    "_get_client_ip",
    "_is_authorized_node_or_admin",
    "get_tz_from_request",
    "record_user_data_consumption",
    "migrate_v2_schema",
    "sync_folder_playlists",
})


def call_hook(name, *args, **kwargs):
    fn = hooks.get(name)
    if fn is None:
        raise RuntimeError(f"Runtime hook '{name}' is not registered")
    return fn(*args, **kwargs)
