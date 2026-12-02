"""Phase 2 tests: FTS5 search, 6-tier parity, Indic/Kannada & transliteration folding, fuzzy typos, and .lrc line search."""

import json
import os
import struct
import tempfile
import unittest

import app as app_mod
import lyrics_worker
import search_engine

MINIMAL_WAV = (
    b"RIFF" + struct.pack("<I", 36) + b"WAVE"
    + b"fmt " + struct.pack("<IHHIIHH", 16, 1, 1, 8000, 8000, 1, 8)
    + b"data" + struct.pack("<I", 0)
)


class TestPhase2UnifiedSearch(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp_dir = tempfile.TemporaryDirectory(prefix="sangita-p2-")
        cls.music_dir = os.path.join(cls.temp_dir.name, "music")
        os.makedirs(os.path.join(cls.music_dir, "Hindi"), exist_ok=True)
        os.makedirs(os.path.join(cls.music_dir, "Kannada"), exist_ok=True)
        os.makedirs(os.path.join(cls.music_dir, "Restricted"), exist_ok=True)

        cls.files = [
            "Hindi/Arijit - Kesariya.mp3",
            "Hindi/Arijit - Tum Hi Ho.mp3",
            "Kannada/Bengaluru Days.m4a",
            "Kannada/C Ashwath - ಕನ್ನಡ ಭಾವಗೀತೆಗಳು.mp3",
            "Restricted/Secret - Hidden Track.mp3",
        ]
        for rel in cls.files:
            fp = os.path.join(cls.music_dir, rel)
            with open(fp, "wb") as f:
                f.write(MINIMAL_WAV)

        with open(os.path.join(cls.music_dir, "Hindi/Arijit - Kesariya.lrc"), "w", encoding="utf-8") as f:
            f.write("[00:08.25] Kesariya tera ishq hai piya\n[00:15.00] Rabba ne tujhko banane mein\n")

        with open(os.path.join(cls.music_dir, "Restricted/Secret - Hidden Track.lrc"), "w", encoding="utf-8") as f:
            f.write("[00:02.00] Kesariya secret restricted line\n")

        cls.orig_music_dir = app_mod.MUSIC_DIR
        app_mod.MUSIC_DIR = cls.music_dir

        cls._users_backup = None
        if os.path.exists(app_mod.USERS_FILE):
            with open(app_mod.USERS_FILE, "r", encoding="utf-8") as f:
                cls._users_backup = f.read()

        app_mod.app.config["TESTING"] = True
        cls.client = app_mod.app.test_client()

        users = app_mod.load_users()
        users["p2_listener"] = {
            "username": "p2_listener",
            "password_hash": app_mod.generate_password_hash("pass1234"),
            "role": "user",
            "rules": {"allowed_playlists": ["Hindi", "Kannada"]},
        }
        app_mod.save_users(users)

        cls.admin_headers = {"Authorization": f"Bearer {app_mod._make_token('admin')}"}
        cls.user_headers = {"Authorization": f"Bearer {app_mod._make_token('p2_listener')}"}

        conn = app_mod.get_db()
        try:
            conn.execute("INSERT OR IGNORE INTO artists (name, bio) VALUES ('Arijit', 'Playback singer')")
            conn.execute(
                """
                INSERT OR REPLACE INTO playlists (id, owner, title, description, visibility, is_folder_playlist)
                VALUES ('p2-pub-pl', 'admin', 'Monsoon Classics', 'Best Hindi songs', 'public', 0)
                """
            )
            conn.execute(
                """
                INSERT OR REPLACE INTO playlists (id, owner, title, description, visibility, is_folder_playlist)
                VALUES ('p2-priv-pl', 'admin', 'Admin Private Vault', 'Secret', 'private', 0)
                """
            )
            conn.commit()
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
            conn.execute("DELETE FROM playlists WHERE id IN ('p2-pub-pl', 'p2-priv-pl')")
            conn.execute("DELETE FROM artists WHERE name = 'Arijit'")
            conn.commit()
            app_mod.scan_library_to_cache(conn=conn, force=True)
        finally:
            conn.close()
        cls.temp_dir.cleanup()

    def test_shared_search_parity_fixtures(self):
        fixtures_path = os.path.join(
            os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
            "frontend",
            "src",
            "test",
            "fixtures",
            "search_parity_fixtures.json",
        )
        with open(fixtures_path, "r", encoding="utf-8") as f:
            fixtures = json.load(f)

        catalog = fixtures["catalog"]
        for case in fixtures["cases"]:
            norm_q = search_engine.normalize_search_text(case["query"])
            matched = []
            for item in catalog:
                r = search_engine.rank_match(
                    case["query"],
                    item["title"],
                    {
                        "artist": item.get("artist", ""),
                        "album": item.get("album", ""),
                        "path": item.get("path", ""),
                    },
                )
                if r is not None:
                    matched.append(
                        {
                            "id": item["id"],
                            "matchTier": r["tier"],
                            "matchTitle": item["title"],
                            "matchId": item["id"],
                        }
                    )
            ordered = search_engine.sort_search_results(matched, norm_q)
            got_ids = [x["id"] for x in ordered]
            self.assertEqual(got_ids, case["expectedIds"], f"Parity mismatch on case: {case['name']}")

    def test_v2_search_transliteration_fuzzy_and_kannada(self):
        # 1. Transliteration: kesaria -> Kesariya
        res = self.client.get("/api/v2/search?q=kesaria", headers=self.user_headers)
        self.assertEqual(res.status_code, 200)
        data = res.get_json()
        self.assertTrue(any(t["title"] == "Kesariya" for t in data["tracks"]))

        # 2. Compound variant: tumhiho -> Tum Hi Ho
        res2 = self.client.get("/api/v2/search?q=tumhiho", headers=self.user_headers)
        self.assertEqual(res2.status_code, 200)
        self.assertTrue(any(t["title"] == "Tum Hi Ho" for t in res2.get_json()["tracks"]))

        # 3. Place equivalent: bangalore -> Bengaluru Days
        res3 = self.client.get("/api/v2/search?q=bangalore", headers=self.user_headers)
        self.assertEqual(res3.status_code, 200)
        self.assertTrue(any(t["title"] == "Bengaluru Days" for t in res3.get_json()["tracks"]))

        # 4. Bounded Levenshtein typo: 'kesariy' / 'kesriaya' (dist 1-2) -> Kesariya
        res4 = self.client.get("/api/v2/search?q=kesaryia", headers=self.user_headers)
        self.assertEqual(res4.status_code, 200)
        self.assertTrue(any(t["title"] == "Kesariya" for t in res4.get_json()["tracks"]))

        # 5. Kannada vowel signs preserved
        res5 = self.client.get("/api/v2/search?q=ಕನ್ನಡ", headers=self.user_headers)
        self.assertEqual(res5.status_code, 200)
        self.assertEqual(len(res5.get_json()["tracks"]), 1)

    def test_v2_search_lyrics_lines_filters_and_permissions(self):
        # Lyrics line search returns start_ms and respects folder permissions
        res = self.client.get("/api/v2/search?q=ishq&types=track,lyrics", headers=self.user_headers)
        self.assertEqual(res.status_code, 200)
        data = res.get_json()
        self.assertEqual(len(data["lyrics"]), 1)
        lyr = data["lyrics"][0]
        self.assertEqual(lyr["track_path"], "Hindi/Arijit - Kesariya.mp3")
        self.assertEqual(lyr["start_ms"], 8250)
        self.assertIn("Kesariya tera ishq", lyr["line_text"])

        # Restricted track & private playlist must NEVER leak to p2_listener
        res_sec = self.client.get("/api/v2/search?q=Secret", headers=self.user_headers)
        self.assertEqual(res_sec.status_code, 200)
        sec_data = res_sec.get_json()
        self.assertEqual(len(sec_data["tracks"]), 0)
        self.assertEqual(len(sec_data["playlists"]), 0)
        self.assertEqual(len(sec_data["lyrics"]), 0)

        # Format & has_lyrics filters
        res_m4a = self.client.get("/api/v2/search?format=m4a", headers=self.user_headers)
        self.assertEqual(res_m4a.status_code, 200)
        self.assertTrue(all(t["format"] == "m4a" for t in res_m4a.get_json()["tracks"]))

        res_hl = self.client.get("/api/v2/search?has_lyrics=true", headers=self.user_headers)
        self.assertEqual(res_hl.status_code, 200)
        hl_tracks = res_hl.get_json()["tracks"]
        self.assertEqual([t["title"] for t in hl_tracks], ["Kesariya"])
        self.assertIn("play_count", hl_tracks[0])
        self.assertEqual(hl_tracks[0]["play_count"], hl_tracks[0]["plays"])
        self.assertEqual(hl_tracks[0]["playlist"], "Hindi")

        # Playlist search includes track_count
        res_pl = self.client.get("/api/v2/search?q=Monsoon&types=playlist", headers=self.user_headers)
        self.assertEqual(res_pl.status_code, 200)
        pls = res_pl.get_json()["playlists"]
        self.assertEqual(len(pls), 1)
        self.assertIn("track_count", pls[0])
        self.assertEqual(pls[0]["track_count"], 0)

        # Artist ID filter resolves artists.id -> artists.name
        conn = app_mod.get_db()
        try:
            art_id = conn.execute("SELECT id FROM artists WHERE name = 'Arijit'").fetchone()["id"]
        finally:
            conn.close()
        res_art_id = self.client.get(f"/api/v2/search?artist={art_id}&types=track", headers=self.user_headers)
        self.assertEqual(res_art_id.status_code, 200)
        self.assertTrue(len(res_art_id.get_json()["tracks"]) >= 2)
        self.assertTrue(all(t["artist"] == "Arijit" for t in res_art_id.get_json()["tracks"]))

        # favorites_only alias filter
        res_fav = self.client.post(
            "/api/favorites/set",
            headers=self.user_headers,
            json={"track_path": "Hindi/Arijit - Kesariya.mp3", "is_favorite": True},
        )
        self.assertEqual(res_fav.status_code, 200)
        try:
            res_fo = self.client.get("/api/v2/search?favorites_only=true&types=track", headers=self.user_headers)
            self.assertEqual(res_fo.status_code, 200)
            self.assertEqual([t["path"] for t in res_fo.get_json()["tracks"]], ["Hindi/Arijit - Kesariya.mp3"])
        finally:
            self.client.post(
                "/api/favorites/set",
                headers=self.user_headers,
                json={"track_path": "Hindi/Arijit - Kesariya.mp3", "is_favorite": False},
            )

    def test_suggest_and_click_telemetry(self):
        res_s = self.client.get("/api/v2/search/suggest?q=Monsoon", headers=self.user_headers)
        self.assertEqual(res_s.status_code, 200)
        sug = res_s.get_json()["suggestions"]
        self.assertTrue(any(s["type"] == "playlist" and s["text"] == "Monsoon Classics" for s in sug))

        res_q = self.client.get("/api/v2/search?q=Kesariya", headers=self.user_headers)
        ev_id = res_q.get_json().get("search_event_id")
        self.assertIsNotNone(ev_id)

        res_c = self.client.post(
            "/api/v2/search/click",
            headers=self.user_headers,
            json={
                "search_event_id": ev_id,
                "query": "Kesariya",
                "clicked_type": "track",
                "clicked_id": "Hindi/Arijit - Kesariya.mp3",
            },
        )
        self.assertEqual(res_c.status_code, 200)

        conn = app_mod.get_db()
        try:
            row = conn.execute(
                "SELECT clicked_type, clicked_id FROM search_events WHERE id = ?", (ev_id,)
            ).fetchone()
            self.assertEqual(row["clicked_type"], "track")
            self.assertEqual(row["clicked_id"], "Hindi/Arijit - Kesariya.mp3")
        finally:
            conn.close()

    def test_lyrics_worker_sync_lrc_to_db(self):
        lrc_path = os.path.join(self.music_dir, "Hindi/Arijit - Tum Hi Ho.lrc")
        with open(lrc_path, "w", encoding="utf-8") as f:
            f.write("[00:04.00] Hum tere bin ab reh nahi sakte\n")

        try:
            ok = lyrics_worker.sync_lrc_to_db(app_mod.DATA_DIR, "Hindi/Arijit - Tum Hi Ho.mp3", lrc_path)
            self.assertTrue(ok)

            res = self.client.get("/api/v2/search?q=reh%20nahi&types=lyrics", headers=self.user_headers)
            self.assertEqual(res.status_code, 200)
            lyrics_hits = res.get_json()["lyrics"]
            self.assertTrue(any(l["track_path"] == "Hindi/Arijit - Tum Hi Ho.mp3" and l["start_ms"] == 4000 for l in lyrics_hits))
        finally:
            if os.path.exists(lrc_path):
                os.remove(lrc_path)
            lyrics_worker.sync_lrc_to_db(app_mod.DATA_DIR, "Hindi/Arijit - Tum Hi Ho.mp3", lrc_path)


if __name__ == "__main__":
    unittest.main()
