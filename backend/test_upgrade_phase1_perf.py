"""Phase 1 tests: track_cache scanner, zero os.walk in analytics, X-Accel-Redirect, composite indexes, and SQLite users table."""

import os
import struct
import tempfile
import unittest
from unittest.mock import patch

import app as app_mod

MINIMAL_WAV = (
    b"RIFF" + struct.pack("<I", 36) + b"WAVE"
    + b"fmt " + struct.pack("<IHHIIHH", 16, 1, 1, 8000, 8000, 1, 8)
    + b"data" + struct.pack("<I", 0)
)


class TestPhase1PerformanceAndUsers(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp_dir = tempfile.TemporaryDirectory(prefix="sangita-p1-")
        cls.music_dir = os.path.join(cls.temp_dir.name, "music")
        os.makedirs(os.path.join(cls.music_dir, "Hindi"), exist_ok=True)
        os.makedirs(os.path.join(cls.music_dir, "Kannada"), exist_ok=True)

        cls.track_1 = os.path.join(cls.music_dir, "Hindi", "Arijit - Kesariya Song.wav")
        cls.track_2 = os.path.join(cls.music_dir, "Kannada", "SPB - Geethe.mp3")
        with open(cls.track_1, "wb") as f:
            f.write(MINIMAL_WAV)
        with open(cls.track_2, "wb") as f:
            f.write(b"ID3dummy" * 100)
        with open(os.path.splitext(cls.track_1)[0] + ".lrc", "w", encoding="utf-8") as f:
            f.write("[00:05.50] Kesariya tera ishq hai piya\n[00:12.00] Rang jaaun jo main haath lagaaun\n")

        cls.orig_music_dir = app_mod.MUSIC_DIR
        app_mod.MUSIC_DIR = cls.music_dir

        cls._users_backup = None
        if os.path.exists(app_mod.USERS_FILE):
            with open(app_mod.USERS_FILE, "r", encoding="utf-8") as f:
                cls._users_backup = f.read()

        app_mod.app.config["TESTING"] = True
        cls.client = app_mod.app.test_client()
        cls.admin_token = app_mod._make_token("admin")
        cls.admin_headers = {"Authorization": f"Bearer {cls.admin_token}"}

        conn = app_mod.get_db()
        try:
            app_mod.scan_library_to_cache(conn=conn, force=True)
        finally:
            conn.close()

    @classmethod
    def tearDownClass(cls):
        app_mod.MUSIC_DIR = cls.orig_music_dir
        if cls._users_backup is not None:
            with open(app_mod.USERS_FILE, "w", encoding="utf-8") as f:
                f.write(cls._users_backup)
            app_mod.load_users()
        conn = app_mod.get_db()
        try:
            app_mod.scan_library_to_cache(conn=conn, force=True)
        finally:
            conn.close()
        cls.temp_dir.cleanup()

    def test_track_cache_extended_columns_and_lyrics_lines(self):
        conn = app_mod.get_db()
        try:
            row = conn.execute(
                "SELECT * FROM track_cache WHERE path = 'Hindi/Arijit - Kesariya Song.wav'"
            ).fetchone()
            self.assertIsNotNone(row)
            self.assertGreater(row["file_size"], 0)
            self.assertEqual(row["format"], "wav")
            self.assertEqual(row["folder_name"], "Hindi")
            self.assertEqual(row["has_lyrics"], 1)
            self.assertIn("Kesariya tera ishq hai piya", row["lyrics_plain"])

            lines = conn.execute(
                "SELECT line_idx, start_ms, line_text FROM track_lyrics_lines WHERE track_path = 'Hindi/Arijit - Kesariya Song.wav' ORDER BY line_idx"
            ).fetchall()
            self.assertEqual(len(lines), 2)
            self.assertEqual(lines[0]["start_ms"], 5500)
            self.assertEqual(lines[1]["start_ms"], 12000)

            meta = conn.execute("SELECT key, value FROM catalog_meta WHERE key = 'catalog_version'").fetchone()
            self.assertIsNotNone(meta)
            self.assertGreaterEqual(int(meta["value"]), 1)
        finally:
            conn.close()

    def test_zero_os_walk_in_admin_analytics(self):
        with patch("os.walk", side_effect=AssertionError("os.walk must NOT be called in /api/admin/analytics")):
            res = self.client.get("/api/admin/analytics?timeframe=7d", headers=self.admin_headers)
            self.assertEqual(res.status_code, 200)
            data = res.get_json()
            self.assertIn("system_metrics", data)
            self.assertEqual(data["system_metrics"]["total_tracks"], 2)
            self.assertGreater(data["system_metrics"]["music_size_bytes"], 0)
            self.assertIn("format_stats", data)
            self.assertIn("library_health", data)
            self.assertEqual(data["library_health"]["tracks_with_lyrics"], 1)

    def test_x_accel_redirect_stream_and_download(self):
        with patch.dict(os.environ, {"USE_X_ACCEL_REDIRECT": "true"}):
            res = self.client.get(
                "/api/stream/Hindi/Arijit%20-%20Kesariya%20Song.wav",
                headers={**self.admin_headers, "Range": "bytes=0-19"},
            )
            self.assertEqual(res.status_code, 200)
            self.assertEqual(res.data, b"")
            self.assertEqual(
                res.headers.get("X-Accel-Redirect"),
                "/internal-music/Hindi/Arijit%20-%20Kesariya%20Song.wav",
            )
            self.assertEqual(res.headers.get("Accept-Ranges"), "bytes")
            self.assertEqual(res.headers.get("Cache-Control"), "public, max-age=86400")
            self.assertEqual(res.headers.get("Content-Type"), "audio/wav")

            res_dl = self.client.get(
                "/api/download/Hindi/Arijit%20-%20Kesariya%20Song.wav",
                headers=self.admin_headers,
            )
            self.assertEqual(res_dl.status_code, 200)
            self.assertEqual(res_dl.data, b"")
            self.assertEqual(
                res_dl.headers.get("X-Accel-Redirect"),
                "/internal-music/Hindi/Arijit%20-%20Kesariya%20Song.wav",
            )
            self.assertIn("attachment;", res_dl.headers.get("Content-Disposition", ""))

    def test_composite_indexes_exist(self):
        conn = app_mod.get_db()
        try:
            indexes = {
                r["name"]
                for r in conn.execute("SELECT name FROM sqlite_master WHERE type = 'index'").fetchall()
            }
            for expected in (
                "idx_play_events_ts_user",
                "idx_play_events_track_ts",
                "idx_play_events_device_ts",
                "idx_user_daily_data_date_user",
            ):
                self.assertIn(expected, indexes)
        finally:
            conn.close()

    def test_sqlite_users_table_crud_and_external_restore_sync(self):
        users = app_mod.load_users()
        users["p1_user"] = {
            "username": "p1_user",
            "password_hash": app_mod.generate_password_hash("secret123"),
            "role": "user",
            "rules": {"allowed_playlists": ["Hindi"]},
        }
        app_mod.save_users(users)

        conn = app_mod.get_db()
        try:
            row = conn.execute("SELECT username, role, rules_json FROM users WHERE username = 'p1_user'").fetchone()
            self.assertIsNotNone(row)
            self.assertEqual(row["role"], "user")
            self.assertIn("Hindi", row["rules_json"])
        finally:
            conn.close()

        # Simulate external test fixture restore of USERS_FILE
        import json
        import time

        time.sleep(0.01)
        restored = {k: v for k, v in users.items() if k != "p1_user"}
        with open(app_mod.USERS_FILE, "w", encoding="utf-8") as f:
            json.dump(restored, f, indent=2)

        loaded = app_mod.load_users()
        self.assertNotIn("p1_user", loaded)
        conn = app_mod.get_db()
        try:
            row = conn.execute("SELECT username FROM users WHERE username = 'p1_user'").fetchone()
            self.assertIsNone(row)
        finally:
            conn.close()


if __name__ == "__main__":
    unittest.main()
