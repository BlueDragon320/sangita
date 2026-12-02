"""Phase 3 tests: extended telemetry, rollups, /api/stats/batch, /api/admin/system, rescan, optimize, export, /api/me/stats, and catalog delta sync."""

import os
import struct
import tempfile
import time
import unittest

import app as app_mod

MINIMAL_WAV = (
    b"RIFF" + struct.pack("<I", 36) + b"WAVE"
    + b"fmt " + struct.pack("<IHHIIHH", 16, 1, 1, 8000, 8000, 1, 8)
    + b"data" + struct.pack("<I", 0)
)


class TestPhase3AnalyticsAndSystemOps(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp_dir = tempfile.TemporaryDirectory(prefix="sangita-p3-")
        cls.music_dir = os.path.join(cls.temp_dir.name, "music")
        os.makedirs(os.path.join(cls.music_dir, "Pop"), exist_ok=True)
        with open(os.path.join(cls.music_dir, "Pop", "Singer - Hit Song.wav"), "wb") as f:
            f.write(MINIMAL_WAV)

        cls.orig_music_dir = app_mod.MUSIC_DIR
        app_mod.MUSIC_DIR = cls.music_dir

        cls._users_backup = None
        if os.path.exists(app_mod.USERS_FILE):
            with open(app_mod.USERS_FILE, "r", encoding="utf-8") as f:
                cls._users_backup = f.read()

        app_mod.app.config["TESTING"] = True
        cls.client = app_mod.app.test_client()
        cls.admin_headers = {"Authorization": f"Bearer {app_mod._make_token('admin')}"}

        users = app_mod.load_users()
        users["p3_user"] = {
            "username": "p3_user",
            "password_hash": app_mod.generate_password_hash("pass1234"),
            "role": "user",
            "rules": {"allowed_playlists": ["*"]},
        }
        app_mod.save_users(users)
        cls.user_headers = {"Authorization": f"Bearer {app_mod._make_token('p3_user')}"}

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
            conn.execute("DELETE FROM play_events WHERE username = 'p3_user'")
            conn.execute("DELETE FROM user_totals WHERE username = 'p3_user'")
            conn.execute("DELETE FROM user_track_totals WHERE username = 'p3_user'")
            conn.execute("DELETE FROM user_device_totals WHERE username = 'p3_user'")
            conn.execute("DELETE FROM search_events WHERE username = 'p3_user'")
            conn.commit()
            app_mod.scan_library_to_cache(conn=conn, force=True)
        finally:
            conn.close()
        cls.temp_dir.cleanup()

    def test_stats_ping_batch_rollups_and_me_stats(self):
        res_ping = self.client.post(
            "/api/stats/ping",
            headers=self.user_headers,
            json={
                "track_id": "Pop/Singer - Hit Song.wav",
                "playlist": "Pop",
                "device_id": "web-dev-1",
                "device_name": "Chrome",
                "device_type": "desktop",
                "browser": "Chrome",
                "os": "Linux",
                "duration": 45,
                "completion_pct": 85.0,
                "skipped": False,
                "seek_count": 1,
                "source_context": "search",
                "client_app": "web",
            },
        )
        self.assertEqual(res_ping.status_code, 200)

        res_batch = self.client.post(
            "/api/stats/batch",
            headers=self.user_headers,
            json={
                "events": [
                    {
                        "track_id": "Pop/Singer - Hit Song.wav",
                        "playlist": "Pop",
                        "device_id": "android-dev-1",
                        "device_name": "Pixel",
                        "device_type": "mobile",
                        "browser": "SangitaAndroid",
                        "os": "Android",
                        "duration": 15,
                        "completion_pct": 20.0,
                        "skipped": True,
                        "seek_count": 0,
                        "source_context": "home",
                        "client_app": "android",
                        "bytes_consumed": 4096,
                    }
                ],
                "search_events": [
                    {
                        "query": "missing anthem",
                        "result_count": 0,
                        "client_app": "android",
                    }
                ],
            },
        )
        self.assertEqual(res_batch.status_code, 200)
        batch_json = res_batch.get_json()
        self.assertEqual(batch_json["events_processed"], 1)
        self.assertEqual(batch_json["accepted"], 1)
        self.assertEqual(batch_json["search_events_processed"], 1)
        self.assertEqual(batch_json["search_accepted"], 1)

        conn = app_mod.get_db()
        try:
            cnt_h = conn.execute("SELECT SUM(play_count) as p FROM analytics_hourly").fetchone()["p"]
            cnt_d = conn.execute("SELECT SUM(play_count) as p FROM analytics_daily").fetchone()["p"]
            self.assertGreaterEqual(cnt_h or 0, 2)
            self.assertGreaterEqual(cnt_d or 0, 2)
        finally:
            conn.close()

        res_me = self.client.get("/api/me/stats", headers=self.user_headers)
        self.assertEqual(res_me.status_code, 200)
        me_data = res_me.get_json()
        self.assertGreaterEqual(me_data["streak_days"], 1)
        self.assertIn("avg_completion_pct", me_data)
        self.assertIn("top_source_context", me_data)

    def test_admin_analytics_v2_fields(self):
        res = self.client.get("/api/admin/analytics?timeframe=7d", headers=self.admin_headers)
        self.assertEqual(res.status_code, 200)
        data = res.get_json()
        for key in (
            "kpis",
            "timeline",
            "hourly_distribution",
            "weekday_distribution",
            "activity_heatmap",
            "completion_analytics",
            "source_funnel",
            "user_retention",
            "bandwidth_series",
            "sync_handoff_stats",
            "library_health",
            "search_analytics",
        ):
            self.assertIn(key, data, f"Missing v2 analytics key: {key}")

        self.assertIn("deltas", data["kpis"])
        for delta_alias in (
            "total_plays_pct",
            "total_seconds_pct",
            "unique_listeners_pct",
            "avg_completion_pct_delta",
            "total_bandwidth_pct",
        ):
            self.assertIn(delta_alias, data["kpis"]["deltas"])
        self.assertIn("avg_completion_pct", data["kpis"])
        self.assertIn("total_bandwidth_bytes", data["kpis"])
        self.assertEqual(len(data["activity_heatmap"]), 7)
        self.assertEqual(len(data["activity_heatmap"][0]["hours"]), 24)
        self.assertIn("handoff_stats", data["sync_handoff_stats"])
        self.assertIn("active_sessions", data["sync_handoff_stats"])
        if data["format_stats"]:
            self.assertIn("avg_bitrate_kbps", data["format_stats"][0])
            self.assertIn("total_bytes", data["format_stats"][0])
        if data["source_funnel"]:
            self.assertIn("total_seconds", data["source_funnel"][0])
        if data["user_retention"]["users"]:
            u0 = data["user_retention"]["users"][0]
            self.assertIn("discovery_ratio_pct", u0)
            self.assertIn("web_pct", u0)
            self.assertIn("android_pct", u0)
        if data["completion_analytics"]["highest_completion_tracks"]:
            self.assertIn("name", data["completion_analytics"]["highest_completion_tracks"][0])
        if data["completion_analytics"]["most_skipped_tracks"]:
            self.assertIn("name", data["completion_analytics"]["most_skipped_tracks"][0])
            self.assertIn("skip_count", data["completion_analytics"]["most_skipped_tracks"][0])

    def test_system_health_logs_rescan_optimize_and_export(self):
        res_sys = self.client.get("/api/admin/system", headers=self.admin_headers)
        self.assertEqual(res_sys.status_code, 200)
        sys_data = res_sys.get_json()
        self.assertIn("cpu", sys_data)
        self.assertEqual(sys_data["memory"]["budget_gb"], 6.0)
        self.assertIn("database", sys_data)
        self.assertIn("disk", sys_data)
        self.assertIn("connected", sys_data["redis"])
        self.assertIn("live_sessions", sys_data)
        self.assertIn("plays_today", sys_data)

        res_logs = self.client.get("/api/admin/system/logs?limit=20", headers=self.admin_headers)
        self.assertEqual(res_logs.status_code, 200)
        self.assertIn("logs", res_logs.get_json())

        res_scan = self.client.post("/api/admin/library/rescan", headers=self.admin_headers, json={"force": True})
        self.assertIn(res_scan.status_code, (202, 409))
        for _ in range(30):
            st = self.client.get("/api/admin/library/rescan/status", headers=self.admin_headers).get_json()
            if not st.get("running"):
                break
            time.sleep(0.05)
        self.assertFalse(st.get("running"))

        res_opt = self.client.post("/api/admin/maintenance/optimize", headers=self.admin_headers)
        self.assertEqual(res_opt.status_code, 200)
        opt_data = res_opt.get_json()
        self.assertEqual(opt_data["status"], "ok")
        self.assertEqual(opt_data["integrity"], "ok")
        self.assertTrue(os.path.isfile(opt_data["backup_path"]))
        os.remove(opt_data["backup_path"])

        for tab in ("overview", "listening", "users", "devices", "library", "search", "logs"):
            r_json = self.client.get(f"/api/admin/export?format=json&tab={tab}", headers=self.admin_headers)
            self.assertEqual(r_json.status_code, 200)
            r_csv = self.client.get(f"/api/admin/export?format=csv&tab={tab}", headers=self.admin_headers)
            self.assertEqual(r_csv.status_code, 200)
            self.assertIn("text/csv", r_csv.content_type)

    def test_catalog_tracks_delta_sync_and_etag(self):
        r1 = self.client.get("/api/v2/catalog/tracks", headers=self.user_headers)
        self.assertEqual(r1.status_code, 200)
        d1 = r1.get_json()
        self.assertTrue(d1["full_sync"])
        v1 = d1["catalog_version"]
        etag = r1.headers.get("ETag")
        self.assertIsNotNone(etag)

        # Conditional 304 Not Modified
        r_304 = self.client.get(
            "/api/v2/catalog/tracks",
            headers={**self.user_headers, "If-None-Match": etag},
        )
        self.assertEqual(r_304.status_code, 304)

        # Add a new track and verify delta sync returns only the new track
        new_track = os.path.join(self.music_dir, "Pop", "Singer - New Single.wav")
        with open(new_track, "wb") as f:
            f.write(MINIMAL_WAV)
        try:
            r2 = self.client.get(f"/api/v2/catalog/tracks?since_version={v1}", headers=self.user_headers)
            self.assertEqual(r2.status_code, 200)
            d2 = r2.get_json()
            self.assertFalse(d2["full_sync"])
            self.assertGreater(d2["catalog_version"], v1)
            self.assertEqual([t["path"] for t in d2["tracks"]], ["Pop/Singer - New Single.wav"])
            v2 = d2["catalog_version"]
        finally:
            if os.path.exists(new_track):
                os.remove(new_track)

        # Verify removed_ids reports deleted track
        r3 = self.client.get(f"/api/v2/catalog/tracks?since_version={v2}", headers=self.user_headers)
        self.assertEqual(r3.status_code, 200)
        d3 = r3.get_json()
        self.assertIn("Pop/Singer - New Single.wav", d3["removed_ids"])


if __name__ == "__main__":
    unittest.main()
