"""Database connection management, schema migrations, logging redaction, and user store."""

from collections import deque
from datetime import datetime, timezone
import json
import logging
import os
import re
import sqlite3
import threading
import uuid
from zoneinfo import ZoneInfo

from flask import g, has_request_context, request
from werkzeug.security import generate_password_hash

import library_scanner
import runtime_state


class SensitiveDataRedactingFilter(logging.Filter):
    """Redacts sensitive tokens, passwords, and secrets from logging records and messages."""

    PATTERNS = [
        (re.compile(r'([?&]token=)([^&\s"\']+)', re.IGNORECASE), r"\1[REDACTED]"),
        (re.compile(r'([?&]node_secret=)([^&\s"\']+)', re.IGNORECASE), r"\1[REDACTED]"),
        (re.compile(r"(Bearer\s+)[A-Za-z0-9_\-\.]+", re.IGNORECASE), r"\1[REDACTED]"),
        (re.compile(r'("password"\s*:\s*")[^"]+(")', re.IGNORECASE), r"\1[REDACTED]\2"),
        (re.compile(r'([?&]password=)([^&\s"\']+)', re.IGNORECASE), r"\1[REDACTED]"),
        (re.compile(r"(password[:=]\s*)[^\s,]+", re.IGNORECASE), r"\1[REDACTED]"),
        (re.compile(r"(secret_key[:=]\s*)[^\s,]+", re.IGNORECASE), r"\1[REDACTED]"),
    ]

    def _redact_str(self, text):
        if not isinstance(text, str):
            return text
        for pat, repl in self.PATTERNS:
            text = pat.sub(repl, text)
        return text

    def filter(self, record):
        if isinstance(record.msg, str):
            record.msg = self._redact_str(record.msg)
        if record.args:
            if isinstance(record.args, tuple):
                record.args = tuple(
                    self._redact_str(a) if isinstance(a, str) else a for a in record.args
                )
            elif isinstance(record.args, dict):
                record.args = {
                    k: (self._redact_str(v) if isinstance(v, str) else v)
                    for k, v in record.args.items()
                }
        return True


class RingBufferLogHandler(logging.Handler):
    """Thread-safe ring buffer capturing recent sanitized application logs."""

    def __init__(self, maxlen=300):
        super().__init__()
        self._buf = deque(maxlen=maxlen)
        self._lock = threading.Lock()
        self._redactor = SensitiveDataRedactingFilter()

    def emit(self, record):
        try:
            self._redactor.filter(record)
            msg = self._redactor._redact_str(self.format(record))
            entry = {
                "timestamp": datetime.fromtimestamp(record.created, tz=timezone.utc).strftime(
                    "%Y-%m-%d %H:%M:%S"
                ),
                "level": record.levelname,
                "logger": record.name,
                "message": msg,
            }
            with self._lock:
                self._buf.append(entry)
        except Exception:
            pass

    def get_logs(self, limit=100, level=None):
        with self._lock:
            items = list(self._buf)
        if level:
            lvl = level.upper()
            items = [i for i in items if i["level"] == lvl]
        items.reverse()
        return items[:limit]


_sensitive_filter = SensitiveDataRedactingFilter()
_ring_log_handler = RingBufferLogHandler(maxlen=400)
_ring_log_handler.setLevel(logging.INFO)
_ring_log_handler.addFilter(_sensitive_filter)

logging.getLogger().addFilter(_sensitive_filter)
logging.getLogger("werkzeug").addFilter(_sensitive_filter)
if _ring_log_handler not in logging.getLogger().handlers:
    logging.getLogger().addHandler(_ring_log_handler)
for _h in logging.getLogger().handlers:
    _h.addFilter(_sensitive_filter)
for _h in logging.getLogger("werkzeug").handlers:
    _h.addFilter(_sensitive_filter)


def get_recent_app_logs(limit=100, level=None):
    return _ring_log_handler.get_logs(limit=limit, level=level)


def get_tz_from_request():
    tz_name = None
    try:
        if has_request_context():
            tz_name = request.args.get("tz") or request.headers.get("X-Timezone")
    except Exception:
        pass
    if not tz_name:
        tz_name = runtime_state.DEFAULT_TIMEZONE
    try:
        return ZoneInfo(tz_name), tz_name
    except Exception:
        return ZoneInfo(runtime_state.DEFAULT_TIMEZONE), runtime_state.DEFAULT_TIMEZONE


def get_tz_offset_minutes(tz_obj, dt=None):
    if dt is None:
        dt = datetime.now(tz_obj)
    offset = dt.utcoffset()
    return int(offset.total_seconds() / 60) if offset else 0


def format_tz_offset_sql(offset_minutes):
    return f"{offset_minutes:+d} minutes"


def format_timestamp_tz(ts_str, tz_obj):
    if not ts_str:
        return ""
    try:
        dt_utc = datetime.strptime(ts_str.split(".")[0], "%Y-%m-%d %H:%M:%S").replace(
            tzinfo=timezone.utc
        )
        dt_local = dt_utc.astimezone(tz_obj)
        return dt_local.strftime("%Y-%m-%d %H:%M:%S")
    except Exception:
        return ts_str


class _RequestDbProxy:
    """Wraps sqlite3.Connection so explicit .close() calls inside request routes are no-ops,
    allowing the connection to be shared per request and closed on app context teardown.
    """

    def __init__(self, conn):
        self._conn = conn

    def close(self):
        pass

    def __getattr__(self, name):
        return getattr(self._conn, name)

    def __setattr__(self, name, value):
        if name == "_conn":
            super().__setattr__(name, value)
        else:
            setattr(self._conn, name, value)


def get_db():
    stats_db = runtime_state.STATS_DB
    if has_request_context():
        # If STATS_DB changed mid-request (rare test edge case), reopen
        if "db" not in g or g.get("db_path") != stats_db:
            old_raw = g.pop("raw_db", None)
            if old_raw is not None:
                try:
                    old_raw.close()
                except Exception:
                    pass
            raw_conn = sqlite3.connect(stats_db)
            raw_conn.row_factory = sqlite3.Row
            raw_conn.execute("PRAGMA foreign_keys = ON;")
            raw_conn.execute("PRAGMA busy_timeout = 5000;")
            g.raw_db = raw_conn
            g.db_path = stats_db
            g.db = _RequestDbProxy(raw_conn)
        return g.db
    conn = sqlite3.connect(stats_db)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON;")
    conn.execute("PRAGMA busy_timeout = 5000;")
    return conn


def close_db(error=None):
    raw_db = g.pop("raw_db", None)
    g.pop("db", None)
    g.pop("db_path", None)
    if raw_db is not None:
        try:
            raw_db.close()
        except Exception:
            pass


def run_pragma_optimize():
    """Run SQLite PRAGMA optimize safely on graceful shutdown or maintenance."""
    try:
        stats_db = runtime_state.STATS_DB
        if stats_db and os.path.exists(stats_db):
            conn = sqlite3.connect(stats_db)
            try:
                conn.execute("PRAGMA optimize;")
                conn.commit()
            finally:
                conn.close()
    except Exception:
        pass


def sync_folder_playlists(conn=None):
    """Reconciles source_folders with classification='playlist' into the playlists table."""
    should_close = False
    if conn is None:
        conn = runtime_state.call_hook("get_db")
        should_close = True
    try:
        folder_sources = conn.execute(
            "SELECT id, folder_name, display_name FROM source_folders WHERE classification = 'playlist'"
        ).fetchall()
        for fs in folder_sources:
            fp_id = str(
                uuid.uuid5(uuid.NAMESPACE_DNS, f"sangita:source_folder:{fs['folder_name']}")
            )
            conn.execute(
                """
                INSERT INTO playlists (id, owner, title, description, visibility, is_folder_playlist, source_folder_id)
                VALUES (?, 'system', ?, '', 'public', 1, ?)
                ON CONFLICT(id) DO UPDATE SET
                    title = excluded.title,
                    description = excluded.description,
                    source_folder_id = excluded.source_folder_id
                """,
                (fp_id, fs["display_name"] or fs["folder_name"], fs["id"]),
            )
        conn.commit()
    finally:
        if should_close:
            conn.close()


def migrate_v2_schema(conn):
    """Migrates database schema for catalog entities, source folders, artists, playlists, and playlist tracks v2.
    Idempotent, transactional, and safe to execute multiple times.
    """
    music_dir = runtime_state.MUSIC_DIR
    audio_exts = runtime_state.AUDIO_EXTS

    with conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS source_folders (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                folder_name TEXT UNIQUE NOT NULL,
                name TEXT,
                classification TEXT NOT NULL DEFAULT 'unclassified',
                display_name TEXT,
                mapped_artist_id INTEGER,
                mapped_artist_name TEXT,
                artist_id TEXT,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
            )
            """
        )
        for col_name, col_type in [
            ("name", "TEXT"),
            ("artist_id", "TEXT"),
            ("created_at", "DATETIME DEFAULT CURRENT_TIMESTAMP"),
        ]:
            try:
                conn.execute(f"ALTER TABLE source_folders ADD COLUMN {col_name} {col_type}")
            except Exception:
                pass

        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS artists (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT UNIQUE NOT NULL,
                bio TEXT DEFAULT '',
                image_url TEXT,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
            )
            """
        )
        for col_name, col_type in [
            ("image_url", "TEXT"),
            ("updated_at", "DATETIME DEFAULT CURRENT_TIMESTAMP"),
        ]:
            try:
                conn.execute(f"ALTER TABLE artists ADD COLUMN {col_name} {col_type}")
            except Exception:
                pass

        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS playlists (
                id TEXT PRIMARY KEY,
                owner TEXT NOT NULL,
                title TEXT NOT NULL,
                description TEXT DEFAULT '',
                visibility TEXT NOT NULL DEFAULT 'private',
                is_folder_playlist INTEGER DEFAULT 0,
                source_folder_id INTEGER,
                idempotency_key TEXT,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (source_folder_id) REFERENCES source_folders (id) ON DELETE SET NULL
            )
            """
        )
        try:
            conn.execute("ALTER TABLE playlists ADD COLUMN idempotency_key TEXT")
        except Exception:
            pass

        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS playlist_tracks_v2 (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                playlist_id TEXT NOT NULL,
                track_path TEXT NOT NULL,
                position INTEGER DEFAULT 0,
                added_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                UNIQUE (playlist_id, track_path),
                FOREIGN KEY (playlist_id) REFERENCES playlists (id) ON DELETE CASCADE
            )
            """
        )

        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS user_saved_playlists (
                username TEXT NOT NULL,
                playlist_id TEXT NOT NULL,
                added_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                PRIMARY KEY (username, playlist_id)
            )
            """
        )

        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS user_saved_artists (
                username TEXT NOT NULL,
                artist_id INTEGER NOT NULL,
                added_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                PRIMARY KEY (username, artist_id),
                FOREIGN KEY (artist_id) REFERENCES artists (id) ON DELETE CASCADE
            )
            """
        )

        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS user_saved_tracks (
                username TEXT NOT NULL,
                track_path TEXT NOT NULL,
                added_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                PRIMARY KEY (username, track_path)
            )
            """
        )

        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS playlist_access_grants (
                playlist_id TEXT NOT NULL,
                username TEXT NOT NULL,
                granted_by TEXT NOT NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                PRIMARY KEY (playlist_id, username)
            )
            """
        )

        conn.execute("CREATE INDEX IF NOT EXISTS idx_source_folders_name ON source_folders (folder_name)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_source_folders_classification ON source_folders (classification)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_artists_name ON artists (name)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_playlists_owner ON playlists (owner)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_playlists_visibility ON playlists (visibility)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_playlists_owner_idempotency ON playlists (owner, idempotency_key)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_playlist_tracks_v2_pl_pos ON playlist_tracks_v2 (playlist_id, position)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_user_saved_playlists_user ON user_saved_playlists (username)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_user_saved_playlists_pl ON user_saved_playlists (playlist_id)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_user_saved_artists_user ON user_saved_artists (username)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_user_saved_tracks_user ON user_saved_tracks (username)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_pag_pl ON playlist_access_grants (playlist_id)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_pag_user ON playlist_access_grants (username)")

        try:
            conn.execute(
                "UPDATE playlists SET description = '' WHERE is_folder_playlist = 1 AND description LIKE 'Folder playlist for %'"
            )
        except Exception:
            pass

        if os.path.exists(music_dir):
            try:
                for entry in sorted(os.listdir(music_dir)):
                    entry_path = os.path.join(music_dir, entry)
                    if os.path.isdir(entry_path) and not entry.startswith("."):
                        conn.execute(
                            """
                            INSERT OR IGNORE INTO source_folders (folder_name, name, display_name, classification)
                            VALUES (?, ?, ?, 'unclassified')
                            """,
                            (entry, entry, entry),
                        )

                root_has_audio = any(
                    os.path.isfile(os.path.join(music_dir, f)) and f.lower().endswith(audio_exts)
                    for f in os.listdir(music_dir)
                )
                if root_has_audio:
                    conn.execute(
                        """
                        INSERT OR IGNORE INTO source_folders (folder_name, name, display_name, classification)
                        VALUES ('Library', 'Library', 'Library', 'unclassified')
                        """
                    )
            except Exception as e:
                print(f"[Migration scan warning] {e}")

        try:
            conn.execute("UPDATE source_folders SET name = folder_name WHERE name IS NULL OR name = ''")
        except Exception:
            pass

        try:
            user_pls = conn.execute(
                "SELECT id, username, name, COALESCE(created_at, CURRENT_TIMESTAMP) as created_at FROM user_playlists"
            ).fetchall()
            for r in user_pls:
                u_name = r["username"]
                p_title = r["name"]
                c_at = r["created_at"]
                existing = conn.execute(
                    "SELECT id FROM playlists WHERE owner = ? AND title = ? AND is_folder_playlist = 0",
                    (u_name, p_title),
                ).fetchone()
                if not existing:
                    pl_id = str(uuid.uuid4())
                    conn.execute(
                        """
                        INSERT INTO playlists (id, owner, title, description, visibility, is_folder_playlist, created_at, updated_at)
                        VALUES (?, ?, ?, '', 'private', 0, ?, ?)
                        """,
                        (pl_id, u_name, p_title, c_at, c_at),
                    )
                else:
                    pl_id = existing["id"]

                pl_tracks = conn.execute(
                    """
                    SELECT track_path, position, COALESCE(added_at, CURRENT_TIMESTAMP) as added_at
                    FROM playlist_tracks
                    WHERE username = ? AND playlist_name = ?
                    ORDER BY position ASC, id ASC
                    """,
                    (u_name, p_title),
                ).fetchall()
                for idx, trk in enumerate(pl_tracks):
                    t_pos = trk["position"] if trk["position"] is not None else idx
                    conn.execute(
                        """
                        INSERT OR IGNORE INTO playlist_tracks_v2 (playlist_id, track_path, position, added_at)
                        VALUES (?, ?, ?, ?)
                        """,
                        (pl_id, trk["track_path"], t_pos, trk["added_at"]),
                    )
        except Exception as e:
            print(f"[Migration user_playlists warning] {e}")

        try:
            orphan_pls = conn.execute(
                """
                SELECT DISTINCT username, playlist_name
                FROM playlist_tracks
                WHERE playlist_name != 'Favorites'
                """
            ).fetchall()
            for r in orphan_pls:
                u_name = r["username"]
                p_title = r["playlist_name"]
                existing = conn.execute(
                    "SELECT id FROM playlists WHERE owner = ? AND title = ? AND is_folder_playlist = 0",
                    (u_name, p_title),
                ).fetchone()
                if not existing:
                    pl_id = str(uuid.uuid4())
                    conn.execute(
                        """
                        INSERT INTO playlists (id, owner, title, description, visibility, is_folder_playlist)
                        VALUES (?, ?, ?, '', 'private', 0)
                        """,
                        (pl_id, u_name, p_title),
                    )
                    conn.execute(
                        "INSERT OR IGNORE INTO user_playlists (username, name) VALUES (?, ?)",
                        (u_name, p_title),
                    )
                    pl_tracks = conn.execute(
                        """
                        SELECT track_path, position, COALESCE(added_at, CURRENT_TIMESTAMP) as added_at
                        FROM playlist_tracks
                        WHERE username = ? AND playlist_name = ?
                        ORDER BY position ASC, id ASC
                        """,
                        (u_name, p_title),
                    ).fetchall()
                    for idx, trk in enumerate(pl_tracks):
                        t_pos = trk["position"] if trk["position"] is not None else idx
                        conn.execute(
                            """
                            INSERT OR IGNORE INTO playlist_tracks_v2 (playlist_id, track_path, position, added_at)
                            VALUES (?, ?, ?, ?)
                            """,
                            (pl_id, trk["track_path"], t_pos, trk["added_at"]),
                        )
        except Exception as e:
            print(f"[Migration orphan playlists warning] {e}")

        try:
            conn.execute("CREATE TABLE IF NOT EXISTS library_migrations (name TEXT PRIMARY KEY)")
            migrated = conn.execute(
                "SELECT 1 FROM library_migrations WHERE name = 'favorites_to_saved_tracks_v1'"
            ).fetchone()
            if not migrated:
                conn.execute(
                    """
                    INSERT OR IGNORE INTO user_saved_tracks (username, track_path, added_at)
                    SELECT username, track_path, COALESCE(added_at, CURRENT_TIMESTAMP)
                    FROM playlist_tracks
                    WHERE playlist_name = 'Favorites'
                    """
                )
                conn.execute(
                    "INSERT INTO library_migrations (name) VALUES ('favorites_to_saved_tracks_v1')"
                )
        except Exception as e:
            print(f"[Migration user_saved_tracks warning] {e}")

        try:
            sync_folder_playlists(conn)
        except Exception as e:
            print(f"[Migration sync_folder_playlists warning] {e}")


def _migrate_upgrade_schema(conn):
    """Apply Phase 1, 2, 3, and 4 schema upgrades idempotently."""
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS users (
            username TEXT PRIMARY KEY,
            password_hash TEXT NOT NULL,
            role TEXT NOT NULL,
            rules_json TEXT NOT NULL,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )
        """
    )

    # Extended track_cache columns
    for col_name, col_def in [
        ("file_size", "INTEGER DEFAULT 0"),
        ("bitrate", "INTEGER DEFAULT 0"),
        ("format", "TEXT DEFAULT ''"),
        ("album", "TEXT DEFAULT ''"),
        ("folder_name", "TEXT DEFAULT ''"),
        ("has_lyrics", "INTEGER DEFAULT 0"),
        ("lyrics_plain", "TEXT DEFAULT ''"),
        ("lyrics_mtime", "REAL DEFAULT 0"),
        ("lyrics_lines_json", "TEXT DEFAULT '[]'"),
        ("updated_version", "INTEGER DEFAULT 1"),
    ]:
        try:
            conn.execute(f"ALTER TABLE track_cache ADD COLUMN {col_name} {col_def}")
        except Exception:
            pass

    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS catalog_meta (
            key TEXT PRIMARY KEY,
            value TEXT
        )
        """
    )
    conn.execute(
        "INSERT OR IGNORE INTO catalog_meta (key, value) VALUES ('catalog_version', '1')"
    )

    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS catalog_removals (
            version INTEGER NOT NULL,
            track_path TEXT NOT NULL,
            PRIMARY KEY (version, track_path)
        )
        """
    )

    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS track_lyrics_lines (
            track_path TEXT NOT NULL,
            line_idx INTEGER NOT NULL,
            start_ms INTEGER NOT NULL,
            line_text TEXT NOT NULL,
            PRIMARY KEY (track_path, line_idx)
        )
        """
    )

    conn.execute(
        """
        CREATE VIRTUAL TABLE IF NOT EXISTS search_index_fts USING fts5(
            entity_type UNINDEXED,
            entity_id UNINDEXED,
            title,
            artist_name,
            album,
            folder_name,
            normalized_aliases,
            lyrics_plain,
            tokenize='unicode61'
        )
        """
    )

    # Extended play_events columns
    for col_name, col_def in [
        ("completion_pct", "REAL"),
        ("skipped", "INTEGER DEFAULT 0"),
        ("seek_count", "INTEGER DEFAULT 0"),
        ("source_context", "TEXT"),
        ("client_app", "TEXT DEFAULT 'web'"),
    ]:
        try:
            conn.execute(f"ALTER TABLE play_events ADD COLUMN {col_name} {col_def}")
        except Exception:
            pass

    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS analytics_hourly (
            hour_bucket TEXT PRIMARY KEY,
            play_count INTEGER DEFAULT 0,
            unique_tracks INTEGER DEFAULT 0,
            unique_users INTEGER DEFAULT 0,
            total_seconds INTEGER DEFAULT 0,
            skip_count INTEGER DEFAULT 0,
            bytes_consumed INTEGER DEFAULT 0
        )
        """
    )

    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS analytics_daily (
            date_bucket TEXT PRIMARY KEY,
            play_count INTEGER DEFAULT 0,
            unique_tracks INTEGER DEFAULT 0,
            unique_users INTEGER DEFAULT 0,
            total_seconds INTEGER DEFAULT 0,
            skip_count INTEGER DEFAULT 0,
            bytes_consumed INTEGER DEFAULT 0
        )
        """
    )

    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS search_events (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            username TEXT,
            query TEXT,
            normalized_query TEXT,
            result_count INTEGER DEFAULT 0,
            clicked_type TEXT,
            clicked_id TEXT,
            client_app TEXT DEFAULT 'web',
            timestamp DATETIME DEFAULT CURRENT_TIMESTAMP
        )
        """
    )

    # Composite indexes for Phase 1 & Phase 3
    for idx_sql in (
        "CREATE INDEX IF NOT EXISTS idx_play_events_ts_user ON play_events (timestamp, username)",
        "CREATE INDEX IF NOT EXISTS idx_play_events_track_ts ON play_events (track_id, timestamp)",
        "CREATE INDEX IF NOT EXISTS idx_play_events_device_ts ON play_events (device_id, timestamp)",
        "CREATE INDEX IF NOT EXISTS idx_user_daily_data_date_user ON user_daily_data (date, username)",
        "CREATE INDEX IF NOT EXISTS idx_track_cache_folder ON track_cache (folder_name)",
        "CREATE INDEX IF NOT EXISTS idx_track_cache_artist ON track_cache (artist)",
        "CREATE INDEX IF NOT EXISTS idx_search_events_ts ON search_events (timestamp, normalized_query)",
    ):
        try:
            conn.execute(idx_sql)
        except Exception:
            pass

    # Backfill rollups if empty and play_events has rows
    try:
        cnt_h = conn.execute("SELECT COUNT(*) as c FROM analytics_hourly").fetchone()["c"]
        cnt_d = conn.execute("SELECT COUNT(*) as c FROM analytics_daily").fetchone()["c"]
        if cnt_h == 0 or cnt_d == 0:
            ev_cnt = conn.execute("SELECT COUNT(*) as c FROM play_events").fetchone()["c"]
            if ev_cnt > 0:
                if cnt_h == 0:
                    conn.execute(
                        """
                        INSERT OR IGNORE INTO analytics_hourly (
                            hour_bucket, play_count, unique_tracks, unique_users,
                            total_seconds, skip_count, bytes_consumed
                        )
                        SELECT strftime('%Y-%m-%d %H:00', timestamp) as hb,
                               COUNT(id),
                               COUNT(DISTINCT track_id),
                               COUNT(DISTINCT username),
                               COALESCE(SUM(duration_sec), 0),
                               COALESCE(SUM(COALESCE(skipped, 0)), 0),
                               0
                        FROM play_events
                        WHERE timestamp IS NOT NULL
                        GROUP BY hb
                        """
                    )
                if cnt_d == 0:
                    conn.execute(
                        """
                        INSERT OR IGNORE INTO analytics_daily (
                            date_bucket, play_count, unique_tracks, unique_users,
                            total_seconds, skip_count, bytes_consumed
                        )
                        SELECT strftime('%Y-%m-%d', timestamp) as dbkt,
                               COUNT(id),
                               COUNT(DISTINCT track_id),
                               COUNT(DISTINCT username),
                               COALESCE(SUM(duration_sec), 0),
                               COALESCE(SUM(COALESCE(skipped, 0)), 0),
                               0
                        FROM play_events
                        WHERE timestamp IS NOT NULL
                        GROUP BY dbkt
                        """
                    )
    except Exception as e:
        print(f"[DB Rollup Backfill Warning] {e}")


def init_db():
    conn = get_db()
    try:
        conn.isolation_level = None
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("PRAGMA synchronous=NORMAL")
        conn.execute("PRAGMA cache_size=-8000")
        conn.isolation_level = ""
    except Exception as e:
        print(f"[DB Pragma Warning] {e}")

    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS play_events (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            username TEXT,
            track_id TEXT,
            playlist TEXT,
            device_id TEXT,
            device_name TEXT,
            device_type TEXT,
            browser TEXT,
            os TEXT,
            timestamp DATETIME DEFAULT CURRENT_TIMESTAMP,
            duration_sec INTEGER
        )
        """
    )
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS user_totals (
            username TEXT PRIMARY KEY,
            total_seconds INTEGER DEFAULT 0
        )
        """
    )
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS user_track_totals (
            username TEXT,
            track_id TEXT,
            playlist TEXT,
            total_seconds INTEGER DEFAULT 0,
            play_count INTEGER DEFAULT 0,
            PRIMARY KEY (username, track_id, playlist)
        )
        """
    )
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS user_device_totals (
            username TEXT,
            device_id TEXT,
            device_name TEXT,
            device_type TEXT,
            browser TEXT,
            os TEXT,
            total_seconds INTEGER DEFAULT 0,
            last_seen DATETIME DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (username, device_id)
        )
        """
    )
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS track_cache (
            path TEXT PRIMARY KEY,
            mtime REAL,
            duration REAL,
            title TEXT,
            artist TEXT
        )
        """
    )
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS playlist_tracks (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            username TEXT NOT NULL,
            playlist_name TEXT NOT NULL,
            track_path TEXT NOT NULL,
            position INTEGER DEFAULT 0,
            added_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            UNIQUE (username, playlist_name, track_path)
        )
        """
    )
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS user_playlists (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            username TEXT NOT NULL,
            name TEXT NOT NULL,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            UNIQUE (username, name)
        )
        """
    )
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS login_lockouts (
            lock_key TEXT PRIMARY KEY,
            failed_attempts INTEGER DEFAULT 0,
            locked_until REAL DEFAULT 0,
            last_attempt REAL DEFAULT 0
        )
        """
    )
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS user_daily_data (
            username TEXT NOT NULL,
            date TEXT NOT NULL,
            bytes_consumed INTEGER DEFAULT 0,
            stream_requests INTEGER DEFAULT 0,
            last_updated DATETIME DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (username, date)
        )
        """
    )
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS source_folders (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            folder_name TEXT UNIQUE NOT NULL,
            classification TEXT NOT NULL DEFAULT 'unclassified',
            display_name TEXT,
            mapped_artist_id INTEGER,
            mapped_artist_name TEXT,
            updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )
        """
    )
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS artists (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT UNIQUE NOT NULL,
            bio TEXT DEFAULT '',
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )
        """
    )
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS admin_audit_logs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            admin_username TEXT NOT NULL,
            action TEXT NOT NULL,
            target_type TEXT NOT NULL,
            target_id TEXT,
            details TEXT,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )
        """
    )
    for alter_sql in (
        "ALTER TABLE user_totals ADD COLUMN total_bytes INTEGER DEFAULT 0",
        "ALTER TABLE user_device_totals ADD COLUMN bytes_consumed INTEGER DEFAULT 0",
        "ALTER TABLE user_playlists ADD COLUMN visibility TEXT DEFAULT 'private'",
    ):
        try:
            conn.execute(alter_sql)
        except Exception:
            pass

    try:
        row = conn.execute("SELECT COUNT(*) as cnt FROM user_totals").fetchone()
        if row and row["cnt"] == 0:
            events = conn.execute("SELECT COUNT(*) as cnt FROM play_events").fetchone()
            if events and events["cnt"] > 0:
                conn.execute(
                    """
                    INSERT INTO user_totals (username, total_seconds)
                    SELECT username, SUM(duration_sec) FROM play_events GROUP BY username
                    """
                )
                conn.execute(
                    """
                    INSERT INTO user_track_totals (username, track_id, playlist, total_seconds, play_count)
                    SELECT username, track_id, playlist, SUM(duration_sec), COUNT(*)
                    FROM play_events GROUP BY username, track_id, playlist
                    """
                )
                conn.execute(
                    """
                    INSERT INTO user_device_totals (username, device_id, device_name, device_type, browser, os, total_seconds, last_seen)
                    SELECT username, device_id, device_name, device_type, browser, os, SUM(duration_sec), MAX(timestamp)
                    FROM play_events GROUP BY username, device_id
                    """
                )
    except Exception as e:
        print(f"[DB Migration Error] {e}")

    try:
        conn.execute("CREATE INDEX IF NOT EXISTS idx_play_events_user_ts ON play_events (username, timestamp DESC)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_play_events_user_device ON play_events (username, device_id, id DESC)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_user_track_totals_user ON user_track_totals (username, total_seconds DESC)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_playlist_tracks_user_playlist ON playlist_tracks (username, playlist_name)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_user_daily_data_user_date ON user_daily_data (username, date)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_source_folders_name ON source_folders (folder_name)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_artists_name ON artists (name)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_admin_audit_logs_action ON admin_audit_logs (action, created_at DESC)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_user_playlists_visibility ON user_playlists (visibility)")
    except Exception as e:
        print(f"[DB Index Creation Warning] {e}")

    try:
        conn.execute(
            """
            INSERT OR IGNORE INTO user_playlists (username, name, visibility)
            SELECT DISTINCT username, playlist_name, 'private'
            FROM playlist_tracks
            WHERE playlist_name != 'Favorites'
            """
        )
    except Exception as e:
        print(f"[DB Playlist Migration Warning] {e}")

    try:
        migrate_v2_schema(conn)
    except Exception as e:
        print(f"[DB V2 Migration Warning] {e}")

    try:
        _migrate_upgrade_schema(conn)
    except Exception as e:
        print(f"[DB Upgrade Schema Warning] {e}")

    conn.commit()

    # Populate track_cache on startup if empty so /api/admin/analytics never needs os.walk
    try:
        tc_cnt = conn.execute("SELECT COUNT(*) as cnt FROM track_cache").fetchone()["cnt"]
        if tc_cnt == 0 and os.path.exists(runtime_state.MUSIC_DIR):
            library_scanner.scan_library_to_cache(conn=conn, force=False)
    except Exception as e:
        print(f"[DB Initial Scan Warning] {e}")

    conn.close()

    try:
        other_backend_db = os.path.join(os.path.dirname(os.path.abspath(__file__)), "data", "stats.db")
        if os.path.isfile(other_backend_db) and os.path.abspath(other_backend_db) != os.path.abspath(runtime_state.STATS_DB):
            bconn = sqlite3.connect(other_backend_db)
            bconn.row_factory = sqlite3.Row
            migrate_v2_schema(bconn)
            _migrate_upgrade_schema(bconn)
            bconn.commit()
            bconn.close()
    except Exception as e:
        print(f"[DB V2 Secondary DB Migration Warning] {e}")


def format_bytes(b):
    if not b or b <= 0:
        return "0 B"
    for unit in ["B", "KB", "MB", "GB", "TB"]:
        if b < 1024.0:
            return f"{b:.1f} {unit}" if unit != "B" else f"{int(b)} B"
        b /= 1024.0
    return f"{b:.1f} PB"


def record_user_data_consumption(username, num_bytes, device_id=None, is_new_stream=True):
    if not username or not num_bytes or num_bytes <= 0:
        return
    conn = None
    try:
        tz_obj, _ = runtime_state.call_hook("get_tz_from_request")
        today_str = datetime.now(tz_obj).strftime("%Y-%m-%d")
        conn = runtime_state.call_hook("get_db")
        req_inc = 1 if is_new_stream else 0
        conn.execute(
            """
            INSERT INTO user_daily_data (username, date, bytes_consumed, stream_requests, last_updated)
            VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)
            ON CONFLICT(username, date) DO UPDATE SET
                bytes_consumed = bytes_consumed + ?,
                stream_requests = stream_requests + ?,
                last_updated = CURRENT_TIMESTAMP
            """,
            (username, today_str, int(num_bytes), req_inc, int(num_bytes), req_inc),
        )

        conn.execute(
            """
            INSERT INTO user_totals (username, total_seconds, total_bytes)
            VALUES (?, 0, ?)
            ON CONFLICT(username) DO UPDATE SET
                total_bytes = COALESCE(total_bytes, 0) + ?
            """,
            (username, int(num_bytes), int(num_bytes)),
        )

        if device_id:
            try:
                conn.execute(
                    """
                    UPDATE user_device_totals
                    SET bytes_consumed = COALESCE(bytes_consumed, 0) + ?
                    WHERE username = ? AND device_id = ?
                    """,
                    (int(num_bytes), username, device_id),
                )
            except Exception:
                pass

        # Incrementally update analytics_hourly & analytics_daily bytes_consumed
        try:
            now_utc = datetime.now(timezone.utc)
            hb = now_utc.strftime("%Y-%m-%d %H:00")
            dbkt = now_utc.strftime("%Y-%m-%d")
            conn.execute(
                """
                INSERT INTO analytics_hourly (hour_bucket, bytes_consumed)
                VALUES (?, ?)
                ON CONFLICT(hour_bucket) DO UPDATE SET
                    bytes_consumed = COALESCE(bytes_consumed, 0) + excluded.bytes_consumed
                """,
                (hb, int(num_bytes)),
            )
            conn.execute(
                """
                INSERT INTO analytics_daily (date_bucket, bytes_consumed)
                VALUES (?, ?)
                ON CONFLICT(date_bucket) DO UPDATE SET
                    bytes_consumed = COALESCE(bytes_consumed, 0) + excluded.bytes_consumed
                """,
                (dbkt, int(num_bytes)),
            )
        except Exception:
            pass

        conn.commit()
    except Exception as e:
        print(f"[RecordDataConsumption Error] {e}")
    finally:
        if conn is not None:
            conn.close()


def _ensure_users_table(conn):
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS users (
            username TEXT PRIMARY KEY,
            password_hash TEXT NOT NULL,
            role TEXT NOT NULL,
            rules_json TEXT NOT NULL,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )
        """
    )


def _sync_users_dict_to_db(conn, users):
    _ensure_users_table(conn)
    existing = {
        r["username"]
        for r in conn.execute("SELECT username FROM users").fetchall()
    }
    for uname in existing - set(users.keys()):
        conn.execute("DELETE FROM users WHERE username = ?", (uname,))

    for uname, udata in users.items():
        pw_hash = udata.get("password_hash") or ""
        role = udata.get("role") or "user"
        rules_json = json.dumps(udata.get("rules", {"allowed_playlists": ["*"]}))
        conn.execute(
            """
            INSERT INTO users (username, password_hash, role, rules_json, created_at, updated_at)
            VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
            ON CONFLICT(username) DO UPDATE SET
                password_hash = excluded.password_hash,
                role = excluded.role,
                rules_json = excluded.rules_json,
                updated_at = CURRENT_TIMESTAMP
            """,
            (uname, pw_hash, role, rules_json),
        )
    conn.commit()


def _read_users_from_db(conn):
    _ensure_users_table(conn)
    rows = conn.execute(
        "SELECT username, password_hash, role, rules_json FROM users ORDER BY username ASC"
    ).fetchall()
    result = {}
    for r in rows:
        try:
            rules = json.loads(r["rules_json"] or "{}")
        except Exception:
            rules = {"allowed_playlists": ["*"]}
        result[r["username"]] = {
            "username": r["username"],
            "password_hash": r["password_hash"],
            "role": r["role"],
            "rules": rules,
        }
    return result


_users_lock = threading.RLock()


def _normalize_users_dict(raw):
    if not isinstance(raw, dict):
        return {}
    normalized = {}
    for uname, udata in raw.items():
        if not isinstance(udata, dict):
            continue
        rules = udata.get("rules")
        if not isinstance(rules, dict):
            rules = {"allowed_playlists": ["*"]}
        elif "allowed_playlists" not in rules and "allowed_folders" not in rules:
            rules = {**rules, "allowed_playlists": ["*"]}
        normalized[uname] = {
            "username": udata.get("username") or uname,
            "password_hash": udata.get("password_hash") or "",
            "role": udata.get("role") or "user",
            "rules": rules,
        }
    return normalized


def load_users():
    """Load users from SQLite `users` table, transparently syncing external USERS_FILE edits."""
    with _users_lock:
        users_file = runtime_state.USERS_FILE
        stats_db = runtime_state.STATS_DB
        cache = runtime_state._users_cache

        file_exists = os.path.exists(users_file)
        file_sig = None
        if file_exists:
            try:
                st = os.stat(users_file)
                file_sig = (st.st_mtime_ns, st.st_size)
            except OSError:
                file_sig = None

        conn = None
        try:
            conn = get_db()
            db_users = _normalize_users_dict(_read_users_from_db(conn))

            # Case 1: External modification of USERS_FILE (e.g., test fixture restore)
            if file_exists and file_sig is not None:
                cached_sig = (cache.get("mtime"), cache.get("size"))
                same_target = (
                    cache.get("users_file") == users_file
                    and cache.get("stats_db") == stats_db
                )
                if (same_target and cached_sig != file_sig) or (not db_users):
                    try:
                        with open(users_file, "r", encoding="utf-8") as f:
                            file_data = _normalize_users_dict(json.load(f))
                        if file_data:
                            _sync_users_dict_to_db(conn, file_data)
                            runtime_state._users_cache = {
                                "mtime": file_sig[0],
                                "size": file_sig[1],
                                "users_file": users_file,
                                "stats_db": stats_db,
                                "data": file_data,
                            }
                            return file_data
                    except Exception:
                        pass

            # Case 2: If USERS_FILE is missing on disk while SQLite users table already has rows,
            # do NOT wipe existing DB users; return db_users cleanly.
            if not file_exists and db_users:
                runtime_state._users_cache = {
                    "mtime": None,
                    "size": None,
                    "users_file": users_file,
                    "stats_db": stats_db,
                    "data": db_users,
                }
                return db_users

            # Case 3: Both DB and USERS_FILE empty -> seed default admin
            if not db_users and not file_exists:
                admin_user = {
                    "username": runtime_state.USERNAME,
                    "password_hash": generate_password_hash(runtime_state.PASSWORD),
                    "role": "admin",
                    "rules": {"allowed_playlists": ["*"]},
                }
                users = {runtime_state.USERNAME: admin_user}
                save_users(users)
                return users

            # Case 4: SQLite users table is primary store
            runtime_state._users_cache = {
                "mtime": file_sig[0] if file_sig else None,
                "size": file_sig[1] if file_sig else None,
                "users_file": users_file,
                "stats_db": stats_db,
                "data": db_users,
            }
            return db_users
        except Exception:
            if cache.get("data") is not None and cache.get("stats_db") == stats_db:
                return cache["data"]
            return {}
        finally:
            if conn is not None:
                conn.close()


def save_users(users):
    """Persist users to SQLite `users` table (primary) and atomically mirror to USERS_FILE."""
    with _users_lock:
        users_file = runtime_state.USERS_FILE
        stats_db = runtime_state.STATS_DB
        normalized = _normalize_users_dict(users)

        conn = None
        try:
            conn = get_db()
            _sync_users_dict_to_db(conn, normalized)
        finally:
            if conn is not None:
                conn.close()

        users_dir = os.path.dirname(os.path.abspath(users_file))
        os.makedirs(users_dir, exist_ok=True)
        tmp_path = f"{users_file}.tmp.{os.getpid()}.{threading.get_ident()}"
        with open(tmp_path, "w", encoding="utf-8") as f:
            json.dump(normalized, f, indent=2)
        os.replace(tmp_path, users_file)

        try:
            st = os.stat(users_file)
            runtime_state._users_cache = {
                "mtime": st.st_mtime_ns,
                "size": st.st_size,
                "users_file": users_file,
                "stats_db": stats_db,
                "data": normalized,
            }
        except Exception:
            runtime_state._users_cache = {
                "mtime": None,
                "size": None,
                "users_file": users_file,
                "stats_db": stats_db,
                "data": normalized,
            }
