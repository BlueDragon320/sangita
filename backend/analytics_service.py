"""Analytics v2, rollups, offline telemetry batching, system health, and export service."""

import csv
from datetime import datetime, timedelta, timezone
import io
import json
import os
import shutil
import socket
import urllib.parse

from flask import Response, jsonify
import psutil
import requests

import db as db_mod
import library_scanner
import runtime_state


def _parse_event_timestamp(raw_ts):
    """Parse optional ISO-8601 or SQLite timestamp into UTC '%Y-%m-%d %H:%M:%S'."""
    if not raw_ts:
        return datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")
    s = str(raw_ts).strip()
    try:
        if s.endswith("Z"):
            s = s[:-1] + "+00:00"
        dt = datetime.fromisoformat(s)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        else:
            dt = dt.astimezone(timezone.utc)
        return dt.strftime("%Y-%m-%d %H:%M:%S")
    except Exception:
        pass
    try:
        dt = datetime.strptime(s.split(".")[0], "%Y-%m-%d %H:%M:%S").replace(tzinfo=timezone.utc)
        return dt.strftime("%Y-%m-%d %H:%M:%S")
    except Exception:
        return datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")


def update_rollups_for_event(
    conn,
    ts_utc_str,
    duration_sec,
    is_new_play=True,
    skipped=0,
    bytes_consumed=0,
):
    """Incrementally update analytics_hourly and analytics_daily rollup tables."""
    hour_bucket = ts_utc_str[:13] + ":00"
    date_bucket = ts_utc_str[:10]
    play_inc = 1 if is_new_play else 0
    skip_inc = 1 if (is_new_play and skipped) else 0
    dur = int(duration_sec or 0)
    b_inc = int(bytes_consumed or 0)

    # Compute exact unique tracks/users for this bucket from play_events
    u_tracks_h = 0
    u_users_h = 0
    u_tracks_d = 0
    u_users_d = 0
    try:
        r_h = conn.execute(
            """
            SELECT COUNT(DISTINCT track_id) as ut, COUNT(DISTINCT username) as uu
            FROM play_events
            WHERE strftime('%Y-%m-%d %H:00', timestamp) = ?
            """,
            (hour_bucket,),
        ).fetchone()
        if r_h:
            u_tracks_h = int(r_h["ut"] or 0)
            u_users_h = int(r_h["uu"] or 0)
        r_d = conn.execute(
            """
            SELECT COUNT(DISTINCT track_id) as ut, COUNT(DISTINCT username) as uu
            FROM play_events
            WHERE strftime('%Y-%m-%d', timestamp) = ?
            """,
            (date_bucket,),
        ).fetchone()
        if r_d:
            u_tracks_d = int(r_d["ut"] or 0)
            u_users_d = int(r_d["uu"] or 0)
    except Exception:
        pass

    conn.execute(
        """
        INSERT INTO analytics_hourly (
            hour_bucket, play_count, unique_tracks, unique_users,
            total_seconds, skip_count, bytes_consumed
        )
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(hour_bucket) DO UPDATE SET
            play_count = COALESCE(play_count, 0) + ?,
            unique_tracks = MAX(COALESCE(unique_tracks, 0), ?),
            unique_users = MAX(COALESCE(unique_users, 0), ?),
            total_seconds = COALESCE(total_seconds, 0) + ?,
            skip_count = COALESCE(skip_count, 0) + ?,
            bytes_consumed = COALESCE(bytes_consumed, 0) + ?
        """,
        (
            hour_bucket,
            play_inc,
            u_tracks_h,
            u_users_h,
            dur,
            skip_inc,
            b_inc,
            play_inc,
            u_tracks_h,
            u_users_h,
            dur,
            skip_inc,
            b_inc,
        ),
    )

    conn.execute(
        """
        INSERT INTO analytics_daily (
            date_bucket, play_count, unique_tracks, unique_users,
            total_seconds, skip_count, bytes_consumed
        )
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(date_bucket) DO UPDATE SET
            play_count = COALESCE(play_count, 0) + ?,
            unique_tracks = MAX(COALESCE(unique_tracks, 0), ?),
            unique_users = MAX(COALESCE(unique_users, 0), ?),
            total_seconds = COALESCE(total_seconds, 0) + ?,
            skip_count = COALESCE(skip_count, 0) + ?,
            bytes_consumed = COALESCE(bytes_consumed, 0) + ?
        """,
        (
            date_bucket,
            play_inc,
            u_tracks_d,
            u_users_d,
            dur,
            skip_inc,
            b_inc,
            play_inc,
            u_tracks_d,
            u_users_d,
            dur,
            skip_inc,
            b_inc,
        ),
    )


def record_play_event(conn, username, data, default_client_app="web", allow_merge=True):
    """Record or merge a playback telemetry event and update totals + rollups."""
    track_id = data.get("track_id")
    if not track_id:
        return False

    playlist = data.get("playlist")
    device_id = data.get("device_id")
    device_name = data.get("device_name", "Unknown")
    device_type = data.get("device_type", "desktop")
    browser = data.get("browser", "Unknown")
    os_name = data.get("os", "Unknown")
    duration = int(data.get("duration") if data.get("duration") is not None else data.get("duration_sec", 10))
    completion_pct = data.get("completion_pct")
    if completion_pct is not None:
        try:
            completion_pct = max(0.0, min(100.0, float(completion_pct)))
        except (ValueError, TypeError):
            completion_pct = None
    skipped = 1 if data.get("skipped") else 0
    seek_count = int(data.get("seek_count") or 0)
    source_context = data.get("source_context")
    client_app = (data.get("client_app") or default_client_app or "web").strip().lower()
    ts_utc = _parse_event_timestamp(data.get("timestamp"))
    bytes_consumed = int(data.get("bytes_consumed") or 0)

    should_merge = False
    last_event = None
    if allow_merge:
        last_event = conn.execute(
            """
            SELECT id, track_id, duration_sec,
                   (strftime('%s', 'now') - strftime('%s', timestamp)) as elapsed_sec
            FROM play_events
            WHERE username = ? AND device_id = ?
            ORDER BY id DESC LIMIT 1
            """,
            (username, device_id),
        ).fetchone()
        if (
            last_event
            and last_event["track_id"] == track_id
            and last_event["elapsed_sec"] is not None
            and last_event["elapsed_sec"] < 120
        ):
            should_merge = True

    conn.execute(
        """
        INSERT INTO user_totals (username, total_seconds)
        VALUES (?, ?)
        ON CONFLICT(username) DO UPDATE SET
            total_seconds = total_seconds + ?
        """,
        (username, duration, duration),
    )

    if should_merge:
        conn.execute(
            """
            INSERT INTO user_track_totals (username, track_id, playlist, total_seconds, play_count)
            VALUES (?, ?, ?, ?, 1)
            ON CONFLICT(username, track_id, playlist) DO UPDATE SET
                total_seconds = total_seconds + ?
            """,
            (username, track_id, playlist, duration, duration),
        )
    else:
        conn.execute(
            """
            INSERT INTO user_track_totals (username, track_id, playlist, total_seconds, play_count)
            VALUES (?, ?, ?, ?, 1)
            ON CONFLICT(username, track_id, playlist) DO UPDATE SET
                total_seconds = total_seconds + ?,
                play_count = play_count + 1
            """,
            (username, track_id, playlist, duration, duration),
        )

    conn.execute(
        """
        INSERT INTO user_device_totals (username, device_id, device_name, device_type, browser, os, total_seconds, last_seen)
        VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'))
        ON CONFLICT(username, device_id) DO UPDATE SET
            device_name = ?,
            device_type = ?,
            browser = ?,
            os = ?,
            total_seconds = total_seconds + ?,
            last_seen = datetime('now')
        """,
        (
            username,
            device_id,
            device_name,
            device_type,
            browser,
            os_name,
            duration,
            device_name,
            device_type,
            browser,
            os_name,
            duration,
        ),
    )

    if should_merge and last_event:
        conn.execute(
            """
            UPDATE play_events
            SET duration_sec = duration_sec + ?,
                timestamp = CURRENT_TIMESTAMP,
                completion_pct = COALESCE(?, completion_pct),
                skipped = COALESCE(?, skipped),
                seek_count = COALESCE(seek_count, 0) + ?,
                source_context = COALESCE(?, source_context),
                client_app = COALESCE(?, client_app)
            WHERE id = ?
            """,
            (
                duration,
                completion_pct,
                skipped if "skipped" in data else None,
                seek_count,
                source_context,
                client_app,
                last_event["id"],
            ),
        )
    else:
        conn.execute(
            """
            INSERT INTO play_events (
                username, track_id, playlist, device_id, device_name, device_type,
                browser, os, timestamp, duration_sec,
                completion_pct, skipped, seek_count, source_context, client_app
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                username,
                track_id,
                playlist,
                device_id,
                device_name,
                device_type,
                browser,
                os_name,
                ts_utc,
                duration,
                completion_pct,
                skipped,
                seek_count,
                source_context,
                client_app,
            ),
        )

    update_rollups_for_event(
        conn,
        ts_utc,
        duration,
        is_new_play=not should_merge,
        skipped=skipped,
        bytes_consumed=bytes_consumed,
    )
    return True


def _calc_delta_pct(current_val, prev_val):
    cur = float(current_val or 0)
    prev = float(prev_val or 0)
    if prev == 0:
        return 100.0 if cur > 0 else 0.0
    return round(((cur - prev) / prev) * 100.0, 1)


def _normalize_sync_telemetry(raw=None, default_status="disabled"):
    raw = raw if isinstance(raw, dict) else {}
    hs = raw.get("handoff_stats") if isinstance(raw.get("handoff_stats"), dict) else {}
    h_success = int(raw.get("handoff_success", hs.get("success", 0)) or 0)
    h_failed = int(raw.get("handoff_failed", hs.get("failed", 0)) or 0)
    h_total = int(hs.get("total", h_success + h_failed) or (h_success + h_failed))
    default_rate = 100.0 if default_status == "disabled" and h_total == 0 else (
        round((h_success / h_total) * 100.0, 1) if h_total > 0 else 0.0
    )
    h_rate = float(raw.get("handoff_rate_pct", hs.get("success_rate", default_rate)) or 0.0)
    recent = hs.get("recent") if isinstance(hs.get("recent"), list) else []
    return {
        "status": raw.get("status", default_status),
        "active_devices": int(raw.get("active_devices", 0) or 0),
        "active_sessions": int(raw.get("active_sessions", 0) or 0),
        "handoff_stats": {
            "success": h_success,
            "failed": h_failed,
            "total": h_total,
            "success_rate": h_rate,
            "recent": recent,
        },
        "handoff_success": h_success,
        "handoff_failed": h_failed,
        "handoff_rate_pct": h_rate,
    }


def _fetch_sync_telemetry():
    sync_url = (os.environ.get("SYNC_SERVER_URL") or "").strip()
    if not sync_url:
        return _normalize_sync_telemetry(default_status="disabled")
    clean = sync_url.rstrip("/")
    try:
        res = requests.get(f"{clean}/telemetry", timeout=1.5)
        if res.status_code == 200:
            payload = res.json()
            if isinstance(payload, dict):
                payload.setdefault("status", "ok")
                return _normalize_sync_telemetry(payload, default_status="ok")
    except Exception:
        pass
    return _normalize_sync_telemetry(default_status="unreachable")


def _compute_streak_days(dates_set, ref_date):
    if not dates_set:
        return 0
    streak = 0
    cur = ref_date
    # Allow streak if user played today or yesterday
    if cur.strftime("%Y-%m-%d") not in dates_set:
        cur = cur - timedelta(days=1)
    while cur.strftime("%Y-%m-%d") in dates_set:
        streak += 1
        cur = cur - timedelta(days=1)
    return streak


def compute_user_recap(conn, username, tz_obj):
    """Build enriched personal listening recap for /api/me/stats and /api/user/stats."""
    row_tot = conn.execute(
        "SELECT total_seconds, total_bytes FROM user_totals WHERE username = ?",
        (username,),
    ).fetchone()
    total_seconds = row_tot["total_seconds"] if row_tot else 0

    row_counts = conn.execute(
        """
        SELECT COUNT(DISTINCT track_id) as unique_tracks,
               COALESCE(SUM(play_count), 0) as total_plays
        FROM user_track_totals
        WHERE username = ?
        """,
        (username,),
    ).fetchone()
    unique_tracks = row_counts["unique_tracks"] if row_counts else 0
    total_plays = row_counts["total_plays"] if row_counts else 0

    top_rows = conn.execute(
        """
        SELECT track_id, playlist, total_seconds, play_count
        FROM user_track_totals
        WHERE username = ?
        ORDER BY play_count DESC, total_seconds DESC
        LIMIT 10
        """,
        (username,),
    ).fetchall()

    top_tracks = []
    for r in top_rows:
        track_path = r["track_id"]
        name, artist = library_scanner.parse_track_name(track_path)
        top_tracks.append(
            {
                "path": track_path,
                "name": name,
                "artist": artist,
                "playlist": r["playlist"] or "Library",
                "total_seconds": r["total_seconds"],
                "play_count": r["play_count"],
            }
        )

    recent_rows = conn.execute(
        """
        SELECT track_id, playlist, duration_sec, timestamp
        FROM play_events
        WHERE username = ?
        ORDER BY id DESC
        LIMIT 10
        """,
        (username,),
    ).fetchall()
    recently_played = []
    for r in recent_rows:
        track_path = r["track_id"]
        name, artist = library_scanner.parse_track_name(track_path)
        recently_played.append(
            {
                "path": track_path,
                "name": name,
                "artist": artist,
                "playlist": r["playlist"] or "Library",
                "duration_sec": r["duration_sec"],
                "played_at": r["timestamp"],
            }
        )

    artist_map = {}
    for r in conn.execute(
        "SELECT track_id, play_count, total_seconds FROM user_track_totals WHERE username = ?",
        (username,),
    ).fetchall():
        _, art = library_scanner.parse_track_name(r["track_id"])
        if art not in artist_map:
            artist_map[art] = {"artist": art, "play_count": 0, "total_seconds": 0, "tracks": 0}
        artist_map[art]["play_count"] += r["play_count"]
        artist_map[art]["total_seconds"] += r["total_seconds"]
        artist_map[art]["tracks"] += 1
    top_artists = sorted(
        artist_map.values(),
        key=lambda x: (x["play_count"], x["total_seconds"]),
        reverse=True,
    )[:6]

    now_local = datetime.now(tz_obj)
    today_str = now_local.strftime("%Y-%m-%d")
    daily_row = conn.execute(
        """
        SELECT bytes_consumed, stream_requests
        FROM user_daily_data
        WHERE username = ? AND date = ?
        """,
        (username, today_str),
    ).fetchone()
    today_bytes = daily_row["bytes_consumed"] if daily_row else 0
    total_bytes = (
        row_tot["total_bytes"]
        if row_tot and "total_bytes" in row_tot.keys() and row_tot["total_bytes"] is not None
        else 0
    )

    offset_minutes = db_mod.get_tz_offset_minutes(tz_obj, now_local)
    offset_sql = db_mod.format_tz_offset_sql(offset_minutes)

    day_rows = conn.execute(
        """
        SELECT DISTINCT date(datetime(timestamp, ?)) as d
        FROM play_events
        WHERE username = ?
        """,
        (offset_sql, username),
    ).fetchall()
    dates_set = {r["d"] for r in day_rows if r["d"]}
    streak_days = _compute_streak_days(dates_set, now_local.date())

    comp_row = conn.execute(
        """
        SELECT COALESCE(AVG(completion_pct), 0) as avg_comp
        FROM play_events
        WHERE username = ? AND completion_pct IS NOT NULL
        """,
        (username,),
    ).fetchone()
    avg_completion_pct = round(float(comp_row["avg_comp"] or 0), 1) if comp_row else 0.0

    src_row = conn.execute(
        """
        SELECT source_context, COUNT(*) as cnt
        FROM play_events
        WHERE username = ? AND source_context IS NOT NULL AND source_context != ''
        GROUP BY source_context
        ORDER BY cnt DESC
        LIMIT 1
        """,
        (username,),
    ).fetchone()
    top_source_context = src_row["source_context"] if src_row else None

    return {
        "username": username,
        "total_seconds": total_seconds,
        "unique_tracks": unique_tracks,
        "total_plays": total_plays,
        "top_tracks": top_tracks,
        "recently_played": recently_played,
        "top_artists": top_artists,
        "streak_days": streak_days,
        "avg_completion_pct": avg_completion_pct,
        "top_source_context": top_source_context,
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


def compute_admin_analytics(conn, timeframe, start_str, end_str, tz_obj, tz_name):
    """Compute full Admin Analytics v2 payload using ZERO filesystem/os.walk calls."""
    now = datetime.now(tz_obj)
    offset_minutes = db_mod.get_tz_offset_minutes(tz_obj, now)
    offset_sql = db_mod.format_tz_offset_sql(offset_minutes)

    if timeframe == "24h":
        start_dt = (now - timedelta(hours=23)).replace(minute=0, second=0, microsecond=0)
        end_dt = now
        group_type = "hourly"
        num_slots = 24
    elif timeframe == "7d":
        start_dt = (now - timedelta(days=6)).replace(hour=0, minute=0, second=0, microsecond=0)
        end_dt = now
        group_type = "daily"
        num_slots = 7
    elif timeframe == "30d":
        start_dt = (now - timedelta(days=29)).replace(hour=0, minute=0, second=0, microsecond=0)
        end_dt = now
        group_type = "daily"
        num_slots = 30
    elif timeframe == "90d":
        start_dt = (now - timedelta(days=89)).replace(hour=0, minute=0, second=0, microsecond=0)
        end_dt = now
        group_type = "daily"
        num_slots = 90
    elif timeframe == "all":
        row_min = conn.execute("SELECT MIN(timestamp) as min_ts FROM play_events").fetchone()
        if row_min and row_min["min_ts"]:
            try:
                dt_utc = datetime.strptime(
                    row_min["min_ts"].split(".")[0], "%Y-%m-%d %H:%M:%S"
                ).replace(tzinfo=timezone.utc)
                start_dt = dt_utc.astimezone(tz_obj).replace(hour=0, minute=0, second=0)
            except Exception:
                start_dt = (now - timedelta(days=29)).replace(hour=0, minute=0, second=0)
        else:
            start_dt = (now - timedelta(days=29)).replace(hour=0, minute=0, second=0)
        end_dt = now
        group_type = "daily"
        num_slots = min((end_dt - start_dt).days + 1, 365)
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
                start_dt = (now - timedelta(days=6)).replace(hour=0, minute=0, second=0)
                end_dt = now
        except Exception:
            start_dt = (now - timedelta(days=6)).replace(hour=0, minute=0, second=0)
            end_dt = now
        if start_dt > end_dt:
            start_dt, end_dt = end_dt, start_dt
        days_diff = (end_dt - start_dt).days + 1
        if days_diff <= 2:
            group_type = "hourly"
            num_slots = days_diff * 24
        else:
            group_type = "daily"
            num_slots = min(days_diff, 365)

    start_utc = start_dt.astimezone(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")
    end_utc = end_dt.astimezone(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")
    start_query_str = start_dt.strftime("%Y-%m-%d %H:%M:%S")
    end_query_str = end_dt.strftime("%Y-%m-%d %H:%M:%S")
    date_params = [start_utc, end_utc]

    window_delta = end_dt - start_dt
    prev_end_dt = start_dt - timedelta(seconds=1)
    prev_start_dt = prev_end_dt - window_delta
    prev_start_utc = prev_start_dt.astimezone(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")
    prev_end_utc = prev_end_dt.astimezone(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")

    # 1. KPIs (current & prior window)
    kpi_row = conn.execute(
        """
        SELECT COALESCE(SUM(duration_sec), 0) as total_seconds,
               COUNT(id) as total_plays,
               COUNT(DISTINCT username) as unique_listeners,
               COUNT(DISTINCT device_id) as active_devices,
               COALESCE(AVG(duration_sec), 0) as avg_session_sec,
               COALESCE(AVG(CASE WHEN completion_pct IS NOT NULL THEN completion_pct END), 0) as avg_comp,
               COALESCE(SUM(COALESCE(skipped, 0)), 0) as skip_count
        FROM play_events
        WHERE timestamp >= ? AND timestamp <= ?
        """,
        date_params,
    ).fetchone()

    prev_kpi_row = conn.execute(
        """
        SELECT COALESCE(SUM(duration_sec), 0) as total_seconds,
               COUNT(id) as total_plays,
               COUNT(DISTINCT username) as unique_listeners,
               COALESCE(AVG(CASE WHEN completion_pct IS NOT NULL THEN completion_pct END), 0) as avg_comp
        FROM play_events
        WHERE timestamp >= ? AND timestamp <= ?
        """,
        [prev_start_utc, prev_end_utc],
    ).fetchone()

    start_date_local = start_dt.strftime("%Y-%m-%d")
    end_date_local = end_dt.strftime("%Y-%m-%d")
    prev_start_local = prev_start_dt.strftime("%Y-%m-%d")
    prev_end_local = prev_end_dt.strftime("%Y-%m-%d")

    bw_cur_row = conn.execute(
        "SELECT COALESCE(SUM(bytes_consumed), 0) as total_b FROM user_daily_data WHERE date >= ? AND date <= ?",
        (start_date_local, end_date_local),
    ).fetchone()
    bw_prev_row = conn.execute(
        "SELECT COALESCE(SUM(bytes_consumed), 0) as total_b FROM user_daily_data WHERE date >= ? AND date <= ?",
        (prev_start_local, prev_end_local),
    ).fetchone()

    total_seconds = kpi_row["total_seconds"]
    total_plays = kpi_row["total_plays"]
    unique_listeners = kpi_row["unique_listeners"]
    active_devices = kpi_row["active_devices"]
    avg_session_sec = round(kpi_row["avg_session_sec"], 1)
    avg_completion_pct = round(float(kpi_row["avg_comp"] or 0), 1)
    total_bandwidth_bytes = int(bw_cur_row["total_b"] or 0) if bw_cur_row else 0
    prev_bandwidth_bytes = int(bw_prev_row["total_b"] or 0) if bw_prev_row else 0

    delta_plays = _calc_delta_pct(total_plays, prev_kpi_row["total_plays"])
    delta_seconds = _calc_delta_pct(total_seconds, prev_kpi_row["total_seconds"])
    delta_listeners = _calc_delta_pct(unique_listeners, prev_kpi_row["unique_listeners"])
    delta_comp = _calc_delta_pct(avg_completion_pct, prev_kpi_row["avg_comp"])
    delta_bw = _calc_delta_pct(total_bandwidth_bytes, prev_bandwidth_bytes)

    kpi_deltas = {
        "total_plays": delta_plays,
        "total_plays_pct": delta_plays,
        "total_seconds": delta_seconds,
        "total_seconds_pct": delta_seconds,
        "unique_listeners": delta_listeners,
        "unique_listeners_pct": delta_listeners,
        "avg_completion_pct": delta_comp,
        "avg_completion_pct_delta": delta_comp,
        "total_bandwidth_bytes": delta_bw,
        "total_bandwidth_pct": delta_bw,
    }

    avg_daily_row = conn.execute(
        """
        SELECT COALESCE(AVG(daily_user_sec), 0) as avg_daily_sec
        FROM (
            SELECT date(datetime(timestamp, ?)) as day, username, SUM(duration_sec) as daily_user_sec
            FROM play_events
            WHERE timestamp >= ? AND timestamp <= ?
            GROUP BY day, username
        )
        """,
        [offset_sql, start_utc, end_utc],
    ).fetchone()
    avg_daily_seconds = round(avg_daily_row["avg_daily_sec"], 1)

    # 2. Timeline Time-Series
    timeline = []
    if group_type == "hourly":
        rows = conn.execute(
            """
            SELECT strftime('%Y-%m-%d %H', datetime(timestamp, ?)) as slot_key,
                   COALESCE(SUM(duration_sec), 0) as sec,
                   COUNT(id) as plays,
                   COUNT(DISTINCT username) as users
            FROM play_events
            WHERE timestamp >= ? AND timestamp <= ?
            GROUP BY slot_key
            """,
            [offset_sql, start_utc, end_utc],
        ).fetchall()
        row_dict = {r["slot_key"]: (r["sec"], r["plays"], r["users"]) for r in rows}

        for i in range(num_slots):
            slot_time = start_dt + timedelta(hours=i)
            if slot_time > end_dt + timedelta(hours=1):
                break
            slot_key = slot_time.strftime("%Y-%m-%d %H")
            sec, plays, users = row_dict.get(slot_key, (0, 0, 0))
            h = slot_time.hour
            am_pm = "AM" if h < 12 else "PM"
            h12 = 12 if h % 12 == 0 else h % 12
            timeline.append(
                {
                    "key": slot_key,
                    "label": f"{h12} {am_pm}",
                    "full_label": slot_time.strftime("%b %d, %I:%M %p"),
                    "seconds": sec,
                    "minutes": round(sec / 60.0, 1),
                    "hours": round(sec / 3600.0, 2),
                    "plays": plays,
                    "active_users": users,
                }
            )
    else:
        rows = conn.execute(
            """
            SELECT strftime('%Y-%m-%d', datetime(timestamp, ?)) as slot_key,
                   COALESCE(SUM(duration_sec), 0) as sec,
                   COUNT(id) as plays,
                   COUNT(DISTINCT username) as users
            FROM play_events
            WHERE timestamp >= ? AND timestamp <= ?
            GROUP BY slot_key
            """,
            [offset_sql, start_utc, end_utc],
        ).fetchall()
        row_dict = {r["slot_key"]: (r["sec"], r["plays"], r["users"]) for r in rows}

        for i in range(num_slots):
            slot_time = start_dt + timedelta(days=i)
            if slot_time > end_dt + timedelta(days=1):
                break
            slot_key = slot_time.strftime("%Y-%m-%d")
            sec, plays, users = row_dict.get(slot_key, (0, 0, 0))
            timeline.append(
                {
                    "key": slot_key,
                    "label": slot_time.strftime("%b %d") if num_slots > 7 else slot_time.strftime("%a"),
                    "full_label": slot_time.strftime("%A, %b %d, %Y"),
                    "seconds": sec,
                    "minutes": round(sec / 60.0, 1),
                    "hours": round(sec / 3600.0, 2),
                    "plays": plays,
                    "active_users": users,
                }
            )

    # 3. 24-Hour Distribution
    hour_rows = conn.execute(
        """
        SELECT CAST(strftime('%H', datetime(timestamp, ?)) AS INTEGER) as hr,
               COALESCE(SUM(duration_sec), 0) as total_sec,
               COUNT(id) as play_count
        FROM play_events
        WHERE timestamp >= ? AND timestamp <= ?
        GROUP BY hr
        """,
        [offset_sql, start_utc, end_utc],
    ).fetchall()
    hour_dict = {r["hr"]: (r["total_sec"], r["play_count"]) for r in hour_rows}

    hourly_distribution = []
    max_hour_sec = 0
    peak_hour_index = 0
    for h in range(24):
        sec, cnt = hour_dict.get(h, (0, 0))
        if sec > max_hour_sec:
            max_hour_sec = sec
            peak_hour_index = h
        am_pm = "AM" if h < 12 else "PM"
        h12 = 12 if h % 12 == 0 else h % 12
        pct = round((sec / total_seconds * 100), 1) if total_seconds > 0 else 0
        hourly_distribution.append(
            {
                "hour": h,
                "label": f"{h12} {am_pm}",
                "full_label": f"{h12}:00 {am_pm} - {(h12 % 12) + 1}:00 {'PM' if 12 <= (h + 1) < 24 else 'AM'}",
                "seconds": sec,
                "minutes": round(sec / 60.0, 1),
                "hours": round(sec / 3600.0, 2),
                "plays": cnt,
                "percentage": pct,
            }
        )

    peak_h = peak_hour_index
    peak_am_pm = "AM" if peak_h < 12 else "PM"
    peak_h12 = 12 if peak_h % 12 == 0 else peak_h % 12
    next_h = (peak_h + 1) % 24
    next_am_pm = "AM" if next_h < 12 else "PM"
    next_h12 = 12 if next_h % 12 == 0 else next_h % 12
    peak_hour_info = {
        "hour": peak_h,
        "label": f"{peak_h12}:00 {peak_am_pm} – {next_h12}:00 {next_am_pm}",
        "seconds": max_hour_sec,
        "hours": round(max_hour_sec / 3600.0, 2),
        "percentage": round((max_hour_sec / total_seconds * 100), 1) if total_seconds > 0 else 0,
    }

    # 4. Weekday Distribution + 7x24 Activity Heatmap
    dow_rows = conn.execute(
        """
        SELECT CAST(strftime('%w', datetime(timestamp, ?)) AS INTEGER) as dow,
               COALESCE(SUM(duration_sec), 0) as total_sec,
               COUNT(id) as play_count
        FROM play_events
        WHERE timestamp >= ? AND timestamp <= ?
        GROUP BY dow
        """,
        [offset_sql, start_utc, end_utc],
    ).fetchall()
    dow_dict = {r["dow"]: (r["total_sec"], r["play_count"]) for r in dow_rows}

    dow_order = [
        (1, "Mon", "Monday"),
        (2, "Tue", "Tuesday"),
        (3, "Wed", "Wednesday"),
        (4, "Thu", "Thursday"),
        (5, "Fri", "Friday"),
        (6, "Sat", "Saturday"),
        (0, "Sun", "Sunday"),
    ]
    weekday_distribution = []
    for dow_num, short_lbl, full_lbl in dow_order:
        sec, cnt = dow_dict.get(dow_num, (0, 0))
        pct = round((sec / total_seconds * 100), 1) if total_seconds > 0 else 0
        weekday_distribution.append(
            {
                "dow": dow_num,
                "label": short_lbl,
                "full_label": full_lbl,
                "seconds": sec,
                "minutes": round(sec / 60.0, 1),
                "hours": round(sec / 3600.0, 2),
                "plays": cnt,
                "percentage": pct,
            }
        )

    hm_rows = conn.execute(
        """
        SELECT CAST(strftime('%w', datetime(timestamp, ?)) AS INTEGER) as dow,
               CAST(strftime('%H', datetime(timestamp, ?)) AS INTEGER) as hr,
               COUNT(id) as cnt
        FROM play_events
        WHERE timestamp >= ? AND timestamp <= ?
        GROUP BY dow, hr
        """,
        [offset_sql, offset_sql, start_utc, end_utc],
    ).fetchall()
    hm_map = {(r["dow"], r["hr"]): int(r["cnt"] or 0) for r in hm_rows}
    activity_heatmap = []
    for idx, (dow_num, short_lbl, _) in enumerate(dow_order):
        activity_heatmap.append(
            {
                "weekday": idx,
                "day_name": short_lbl,
                "hours": [hm_map.get((dow_num, h), 0) for h in range(24)],
            }
        )

    total_timeframe_hours = max(1, int((end_dt - start_dt).total_seconds() / 3600.0))
    avg_hourly_seconds = round(total_seconds / total_timeframe_hours, 1)
    peak_vs_avg = {
        "peak_hour_seconds": max_hour_sec,
        "avg_hourly_seconds": avg_hourly_seconds,
        "peak_vs_avg_ratio": round(max_hour_sec / max(1, avg_hourly_seconds), 2),
        "total_active_hours": sum(1 for dp in hourly_distribution if dp["seconds"] > 0),
    }

    # 5. Top Tracks, Top Artists, Top Playlists
    top_song_rows = conn.execute(
        """
        SELECT track_id, playlist,
               SUM(duration_sec) as total_seconds,
               COUNT(id) as play_count,
               COUNT(DISTINCT username) as unique_listeners,
               MAX(timestamp) as last_played
        FROM play_events
        WHERE timestamp >= ? AND timestamp <= ?
        GROUP BY track_id, playlist
        ORDER BY total_seconds DESC, play_count DESC
        LIMIT 20
        """,
        date_params,
    ).fetchall()

    top_tracks = []
    for r in top_song_rows:
        tp = r["track_id"]
        name, artist = library_scanner.parse_track_name(tp)
        top_tracks.append(
            {
                "track_id": tp,
                "name": name,
                "artist": artist,
                "playlist": r["playlist"] or "Library",
                "total_seconds": r["total_seconds"],
                "hours": round(r["total_seconds"] / 3600.0, 2),
                "play_count": r["play_count"],
                "unique_listeners": r["unique_listeners"],
                "last_played": r["last_played"],
            }
        )

    artist_map = {}
    all_period_events = conn.execute(
        """
        SELECT pe.track_id, pe.duration_sec, tc.artist as cached_artist
        FROM play_events pe
        LEFT JOIN track_cache tc ON tc.path = pe.track_id
        WHERE pe.timestamp >= ? AND pe.timestamp <= ?
        """,
        date_params,
    ).fetchall()
    for r in all_period_events:
        art = (r["cached_artist"] or "").strip() or library_scanner.parse_track_name(r["track_id"])[1]
        if art not in artist_map:
            artist_map[art] = {"artist": art, "total_seconds": 0, "play_count": 0, "tracks": set()}
        artist_map[art]["total_seconds"] += r["duration_sec"]
        artist_map[art]["play_count"] += 1
        artist_map[art]["tracks"].add(r["track_id"])

    top_artists = [
        {
            "artist": art,
            "total_seconds": d["total_seconds"],
            "hours": round(d["total_seconds"] / 3600.0, 2),
            "play_count": d["play_count"],
            "track_count": len(d["tracks"]),
            "percentage": round((d["total_seconds"] / total_seconds * 100), 1) if total_seconds > 0 else 0,
        }
        for art, d in sorted(
            artist_map.items(),
            key=lambda x: (x[1]["total_seconds"], x[1]["play_count"]),
            reverse=True,
        )[:10]
    ]

    top_playlist_rows = conn.execute(
        """
        SELECT COALESCE(playlist, 'Library') as playlist,
               SUM(duration_sec) as total_seconds,
               COUNT(id) as play_count,
               COUNT(DISTINCT track_id) as unique_tracks,
               COUNT(DISTINCT username) as unique_listeners
        FROM play_events
        WHERE timestamp >= ? AND timestamp <= ?
        GROUP BY playlist
        ORDER BY total_seconds DESC
        LIMIT 10
        """,
        date_params,
    ).fetchall()
    top_playlists = [
        {
            "playlist": r["playlist"],
            "total_seconds": r["total_seconds"],
            "hours": round(r["total_seconds"] / 3600.0, 2),
            "play_count": r["play_count"],
            "unique_tracks": r["unique_tracks"],
            "unique_listeners": r["unique_listeners"],
            "percentage": round((r["total_seconds"] / total_seconds * 100), 1) if total_seconds > 0 else 0,
        }
        for r in top_playlist_rows
    ]

    # 6. Platform, Device, OS, Browser Breakdowns
    device_rows = conn.execute(
        """
        SELECT COALESCE(device_type, 'desktop') as device_type,
               SUM(duration_sec) as total_seconds,
               COUNT(id) as count
        FROM play_events
        WHERE timestamp >= ? AND timestamp <= ?
        GROUP BY device_type
        ORDER BY total_seconds DESC
        """,
        date_params,
    ).fetchall()
    device_stats = [
        {
            "device_type": r["device_type"],
            "total_seconds": r["total_seconds"],
            "count": r["count"],
            "percentage": round((r["total_seconds"] / total_seconds * 100), 1) if total_seconds > 0 else 0,
        }
        for r in device_rows
    ]

    os_rows = conn.execute(
        """
        SELECT COALESCE(os, 'Unknown') as os,
               SUM(duration_sec) as total_seconds,
               COUNT(id) as count
        FROM play_events
        WHERE timestamp >= ? AND timestamp <= ?
        GROUP BY os
        ORDER BY total_seconds DESC
        """,
        date_params,
    ).fetchall()
    os_stats = [
        {
            "os": r["os"],
            "total_seconds": r["total_seconds"],
            "count": r["count"],
            "percentage": round((r["total_seconds"] / total_seconds * 100), 1) if total_seconds > 0 else 0,
        }
        for r in os_rows
    ]

    browser_rows = conn.execute(
        """
        SELECT COALESCE(browser, 'Unknown') as browser,
               SUM(duration_sec) as total_seconds,
               COUNT(id) as count
        FROM play_events
        WHERE timestamp >= ? AND timestamp <= ?
        GROUP BY browser
        ORDER BY total_seconds DESC
        """,
        date_params,
    ).fetchall()
    browser_stats = [
        {
            "browser": r["browser"],
            "total_seconds": r["total_seconds"],
            "count": r["count"],
            "percentage": round((r["total_seconds"] / total_seconds * 100), 1) if total_seconds > 0 else 0,
        }
        for r in browser_rows
    ]

    # 7. Completion & Skip Analytics
    comp_bucket_row = conn.execute(
        """
        SELECT
            SUM(CASE WHEN completion_pct >= 0 AND completion_pct < 25 THEN 1 ELSE 0 END) as b0_25,
            SUM(CASE WHEN completion_pct >= 25 AND completion_pct < 50 THEN 1 ELSE 0 END) as b25_50,
            SUM(CASE WHEN completion_pct >= 50 AND completion_pct < 75 THEN 1 ELSE 0 END) as b50_75,
            SUM(CASE WHEN completion_pct >= 75 THEN 1 ELSE 0 END) as b75_100
        FROM play_events
        WHERE timestamp >= ? AND timestamp <= ? AND completion_pct IS NOT NULL
        """,
        date_params,
    ).fetchone()
    buckets = [
        {"range": "0-25%", "count": int((comp_bucket_row["b0_25"] or 0) if comp_bucket_row else 0)},
        {"range": "25-50%", "count": int((comp_bucket_row["b25_50"] or 0) if comp_bucket_row else 0)},
        {"range": "50-75%", "count": int((comp_bucket_row["b50_75"] or 0) if comp_bucket_row else 0)},
        {"range": "75-100%", "count": int((comp_bucket_row["b75_100"] or 0) if comp_bucket_row else 0)},
    ]

    highest_comp_rows = conn.execute(
        """
        SELECT track_id, AVG(completion_pct) as avg_comp, COUNT(*) as plays
        FROM play_events
        WHERE timestamp >= ? AND timestamp <= ? AND completion_pct IS NOT NULL
        GROUP BY track_id
        ORDER BY avg_comp DESC, plays DESC
        LIMIT 10
        """,
        date_params,
    ).fetchall()
    highest_completion_tracks = []
    for r in highest_comp_rows:
        t_name = library_scanner.parse_track_name(r["track_id"])[0]
        highest_completion_tracks.append(
            {
                "track_id": r["track_id"],
                "title": t_name,
                "name": t_name,
                "avg_completion_pct": round(float(r["avg_comp"] or 0), 1),
                "plays": r["plays"],
            }
        )

    most_skipped_rows = conn.execute(
        """
        SELECT track_id, SUM(COALESCE(skipped, 0)) as skips, COUNT(*) as plays
        FROM play_events
        WHERE timestamp >= ? AND timestamp <= ?
        GROUP BY track_id
        HAVING skips > 0
        ORDER BY skips DESC, plays DESC
        LIMIT 10
        """,
        date_params,
    ).fetchall()
    most_skipped_tracks = []
    for r in most_skipped_rows:
        t_name = library_scanner.parse_track_name(r["track_id"])[0]
        sk = int(r["skips"] or 0)
        most_skipped_tracks.append(
            {
                "track_id": r["track_id"],
                "title": t_name,
                "name": t_name,
                "skips": sk,
                "skip_count": sk,
                "plays": int(r["plays"] or 0),
                "skip_rate_pct": round((sk / r["plays"]) * 100.0, 1) if r["plays"] else 0.0,
            }
        )

    skip_rate_pct = (
        round((float(kpi_row["skip_count"] or 0) / total_plays) * 100.0, 1)
        if total_plays > 0
        else 0.0
    )
    completion_analytics = {
        "avg_completion_pct": avg_completion_pct,
        "skip_rate_pct": skip_rate_pct,
        "buckets": buckets,
        "highest_completion_tracks": highest_completion_tracks,
        "most_skipped_tracks": most_skipped_tracks,
    }

    # 8. Playback Source Funnel
    src_rows = conn.execute(
        """
        SELECT COALESCE(NULLIF(source_context, ''), 'direct') as src,
               COUNT(*) as cnt,
               COALESCE(SUM(duration_sec), 0) as total_sec
        FROM play_events
        WHERE timestamp >= ? AND timestamp <= ?
        GROUP BY src
        ORDER BY cnt DESC
        """,
        date_params,
    ).fetchall()
    src_total = sum(r["cnt"] for r in src_rows)
    source_funnel = [
        {
            "source_context": r["src"],
            "count": r["cnt"],
            "total_seconds": int(r["total_sec"] or 0),
            "percentage": round((r["cnt"] / src_total) * 100.0, 1) if src_total > 0 else 0.0,
        }
        for r in src_rows
    ]

    # 9. User Retention Matrix (DAU/WAU/MAU + per-user stats)
    now_utc = datetime.now(timezone.utc)
    dau_cut = (now_utc - timedelta(days=1)).strftime("%Y-%m-%d %H:%M:%S")
    wau_cut = (now_utc - timedelta(days=7)).strftime("%Y-%m-%d %H:%M:%S")
    mau_cut = (now_utc - timedelta(days=30)).strftime("%Y-%m-%d %H:%M:%S")

    dau = conn.execute(
        "SELECT COUNT(DISTINCT username) as c FROM play_events WHERE timestamp >= ?",
        (dau_cut,),
    ).fetchone()["c"]
    wau = conn.execute(
        "SELECT COUNT(DISTINCT username) as c FROM play_events WHERE timestamp >= ?",
        (wau_cut,),
    ).fetchone()["c"]
    mau = conn.execute(
        "SELECT COUNT(DISTINCT username) as c FROM play_events WHERE timestamp >= ?",
        (mau_cut,),
    ).fetchone()["c"]

    users_dict = runtime_state.call_hook("load_users")
    all_usernames = sorted(set(users_dict.keys()) | {
        r["username"]
        for r in conn.execute("SELECT DISTINCT username FROM user_totals").fetchall()
    })
    user_retention_list = []
    for uname in all_usernames:
        ut_row = conn.execute(
            "SELECT total_seconds, total_bytes FROM user_totals WHERE username = ?",
            (uname,),
        ).fetchone()
        utt_row = conn.execute(
            """
            SELECT COUNT(DISTINCT track_id) as unique_tracks,
                   COALESCE(SUM(play_count), 0) as total_plays
            FROM user_track_totals
            WHERE username = ?
            """,
            (uname,),
        ).fetchone()
        client_row = conn.execute(
            """
            SELECT
                SUM(CASE WHEN COALESCE(client_app, 'web') = 'web' THEN 1 ELSE 0 END) as web_plays,
                SUM(CASE WHEN client_app = 'android' THEN 1 ELSE 0 END) as android_plays
            FROM play_events
            WHERE username = ?
            """,
            (uname,),
        ).fetchone()
        d_rows = conn.execute(
            "SELECT DISTINCT date(datetime(timestamp, ?)) as d FROM play_events WHERE username = ?",
            (offset_sql, uname),
        ).fetchall()
        u_dates = {r["d"] for r in d_rows if r["d"]}
        u_plays = int(utt_row["total_plays"] or 0) if utt_row else 0
        u_unique = int(utt_row["unique_tracks"] or 0) if utt_row else 0
        web_p = int((client_row["web_plays"] or 0) if client_row else 0)
        and_p = int((client_row["android_plays"] or 0) if client_row else 0)
        cli_tot = web_p + and_p
        disc_ratio = round(u_unique / u_plays, 2) if u_plays > 0 else 0.0
        user_retention_list.append(
            {
                "username": uname,
                "total_seconds": int(ut_row["total_seconds"] or 0) if ut_row else 0,
                "total_plays": u_plays,
                "streak_days": _compute_streak_days(u_dates, now.date()),
                "unique_tracks": u_unique,
                "discovery_ratio": disc_ratio,
                "discovery_ratio_pct": round(min(100.0, disc_ratio * 100.0), 1),
                "web_plays": web_p,
                "android_plays": and_p,
                "web_pct": round((web_p / cli_tot) * 100.0, 1) if cli_tot > 0 else 0.0,
                "android_pct": round((and_p / cli_tot) * 100.0, 1) if cli_tot > 0 else 0.0,
                "bytes_consumed": int((ut_row["total_bytes"] or 0) if ut_row and ut_row["total_bytes"] else 0),
            }
        )
    user_retention = {"dau": dau, "wau": wau, "mau": mau, "users": user_retention_list}

    # 10. Bandwidth Series from user_daily_data
    bw_rows = conn.execute(
        """
        SELECT date, username, bytes_consumed, stream_requests
        FROM user_daily_data
        WHERE date >= ? AND date <= ?
        ORDER BY date ASC, username ASC
        """,
        (start_date_local, end_date_local),
    ).fetchall()
    bandwidth_series = [
        {
            "date": r["date"],
            "username": r["username"],
            "bytes_consumed": int(r["bytes_consumed"] or 0),
            "stream_requests": int(r["stream_requests"] or 0),
        }
        for r in bw_rows
    ]

    # 11. Format Stats & Library Health purely from SQLite track_cache (ZERO os.walk!)
    tc_rows = conn.execute(
        """
        SELECT path, duration, title, artist, album, folder_name, format, file_size, bitrate, has_lyrics
        FROM track_cache
        """
    ).fetchall()
    total_audio_files = len(tc_rows)
    format_counts = {}
    format_bytes = {}
    format_bitrates = {}
    codec_breakdown = {}
    bitrate_buckets = {"<128k": 0, "128-192k": 0, "192-320k": 0, "320k+": 0, "unknown": 0}
    storage_by_folder_map = {}
    tracks_with_lyrics = 0
    missing_metadata_count = 0
    total_library_seconds = 0.0
    music_size = 0
    title_groups = {}

    for r in tc_rows:
        fmt_raw = (r["format"] or os.path.splitext(r["path"])[1].lstrip(".")).upper() or "UNKNOWN"
        format_counts[fmt_raw] = format_counts.get(fmt_raw, 0) + 1
        codec_breakdown[fmt_raw] = codec_breakdown.get(fmt_raw, 0) + 1

        fsize = int(r["file_size"] or 0)
        format_bytes[fmt_raw] = format_bytes.get(fmt_raw, 0) + fsize
        if (r["bitrate"] or 0) > 0:
            format_bitrates.setdefault(fmt_raw, []).append(float(r["bitrate"]) / 1000.0)
        music_size += fsize
        dur = float(r["duration"] or 0)
        total_library_seconds += dur
        if r["has_lyrics"]:
            tracks_with_lyrics += 1
        if not (r["artist"] or "").strip() or (r["artist"] == "Unknown Artist") or not dur:
            missing_metadata_count += 1

        br_kbps = int((r["bitrate"] or 0) / 1000)
        if br_kbps <= 0:
            bitrate_buckets["unknown"] += 1
        elif br_kbps < 128:
            bitrate_buckets["<128k"] += 1
        elif br_kbps < 192:
            bitrate_buckets["128-192k"] += 1
        elif br_kbps < 320:
            bitrate_buckets["192-320k"] += 1
        else:
            bitrate_buckets["320k+"] += 1

        fld = r["folder_name"] or library_scanner.get_track_source(r["path"])
        if fld not in storage_by_folder_map:
            storage_by_folder_map[fld] = {"folder": fld, "bytes": 0, "tracks": 0}
        storage_by_folder_map[fld]["bytes"] += fsize
        storage_by_folder_map[fld]["tracks"] += 1

        t_key = ((r["title"] or "").strip().lower(), (r["artist"] or "").strip().lower())
        if t_key[0]:
            title_groups.setdefault(t_key, []).append(r["path"])

    format_stats = [
        {
            "format": fmt,
            "count": cnt,
            "total_bytes": format_bytes.get(fmt, 0),
            "avg_bitrate_kbps": round(
                sum(format_bitrates[fmt]) / len(format_bitrates[fmt]), 1
            )
            if format_bitrates.get(fmt)
            else 0.0,
            "percentage": round((cnt / total_audio_files * 100), 1) if total_audio_files > 0 else 0,
        }
        for fmt, cnt in sorted(format_counts.items(), key=lambda x: x[1], reverse=True)
    ]

    played_set = {
        r["track_id"]
        for r in conn.execute("SELECT DISTINCT track_id FROM user_track_totals").fetchall()
    }
    unplayed_tracks = [
        {
            "path": r["path"],
            "title": r["title"] or r["path"],
            "artist": r["artist"] or "Unknown Artist",
            "folder": r["folder_name"] or library_scanner.get_track_source(r["path"]),
            "file_size": int(r["file_size"] or 0),
        }
        for r in tc_rows
        if r["path"] not in played_set
    ][:50]

    duplicate_candidates = [
        {"title": k[0], "artist": k[1], "paths": paths}
        for k, paths in title_groups.items()
        if len(paths) > 1
    ][:25]

    library_health = {
        "codec_breakdown": [
            {"codec": k, "count": v}
            for k, v in sorted(codec_breakdown.items(), key=lambda x: x[1], reverse=True)
        ],
        "bitrate_distribution": [{"bucket": k, "count": v} for k, v in bitrate_buckets.items()],
        "storage_by_folder": sorted(
            storage_by_folder_map.values(), key=lambda x: x["bytes"], reverse=True
        ),
        "lyrics_coverage_pct": round((tracks_with_lyrics / total_audio_files) * 100.0, 1)
        if total_audio_files > 0
        else 0.0,
        "tracks_with_lyrics": tracks_with_lyrics,
        "missing_metadata_count": missing_metadata_count,
        "unplayed_tracks": unplayed_tracks,
        "duplicate_candidates": duplicate_candidates,
    }

    # 12. Search Analytics
    se_totals = conn.execute(
        """
        SELECT COUNT(*) as total_searches,
               SUM(CASE WHEN result_count = 0 THEN 1 ELSE 0 END) as zero_results,
               SUM(CASE WHEN clicked_id IS NOT NULL AND clicked_id != '' THEN 1 ELSE 0 END) as clicked
        FROM search_events
        WHERE timestamp >= ? AND timestamp <= ?
        """,
        date_params,
    ).fetchone()
    tot_searches = int((se_totals["total_searches"] or 0) if se_totals else 0)
    zero_results = int((se_totals["zero_results"] or 0) if se_totals else 0)
    clicked_cnt = int((se_totals["clicked"] or 0) if se_totals else 0)

    top_q_rows = conn.execute(
        """
        SELECT normalized_query as query,
               COUNT(*) as count,
               AVG(result_count) as avg_results,
               SUM(CASE WHEN clicked_id IS NOT NULL AND clicked_id != '' THEN 1 ELSE 0 END) as clicks
        FROM search_events
        WHERE timestamp >= ? AND timestamp <= ? AND normalized_query != ''
        GROUP BY normalized_query
        ORDER BY count DESC
        LIMIT 15
        """,
        date_params,
    ).fetchall()
    zero_q_rows = conn.execute(
        """
        SELECT normalized_query as query, COUNT(*) as count, MAX(timestamp) as last_searched
        FROM search_events
        WHERE timestamp >= ? AND timestamp <= ? AND result_count = 0 AND normalized_query != ''
        GROUP BY normalized_query
        ORDER BY count DESC
        LIMIT 15
        """,
        date_params,
    ).fetchall()
    search_analytics = {
        "total_searches": tot_searches,
        "zero_result_count": zero_results,
        "click_through_rate": round((clicked_cnt / tot_searches) * 100.0, 1) if tot_searches > 0 else 0.0,
        "top_queries": [
            {
                "query": r["query"],
                "count": r["count"],
                "avg_results": round(float(r["avg_results"] or 0), 1),
                "clicks": int(r["clicks"] or 0),
                "ctr_pct": round((int(r["clicks"] or 0) / r["count"]) * 100.0, 1)
                if r["count"]
                else 0.0,
            }
            for r in top_q_rows
        ],
        "zero_result_queries": [
            {"query": r["query"], "count": r["count"], "last_searched": r["last_searched"]}
            for r in zero_q_rows
        ],
    }

    # 13. Live Sessions
    live_rows = conn.execute(
        """
        SELECT id, username, track_id, playlist, device_id, device_name, device_type, browser, os, timestamp, duration_sec
        FROM play_events
        WHERE timestamp >= datetime('now', '-120 seconds')
        ORDER BY timestamp DESC
        """
    ).fetchall()
    live_sessions = []
    for r in live_rows:
        tp = r["track_id"]
        name, artist = library_scanner.parse_track_name(tp)
        live_sessions.append(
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

    # 14. System Metrics (pure SQL + DB file size, zero MUSIC_DIR walk!)
    stats_db = runtime_state.STATS_DB
    db_size = os.path.getsize(stats_db) if os.path.exists(stats_db) else 0
    users_count = len(users_dict)
    event_count = conn.execute("SELECT COUNT(*) as cnt FROM play_events").fetchone()["cnt"]
    folder_count = conn.execute("SELECT COUNT(*) as cnt FROM source_folders").fetchone()["cnt"]

    system_metrics = {
        "total_tracks": total_audio_files,
        "total_playlists": folder_count,
        "total_library_seconds": round(total_library_seconds, 1),
        "total_library_hours": round(total_library_seconds / 3600.0, 1),
        "registered_users": users_count,
        "recorded_events": event_count,
        "db_size_bytes": db_size,
        "music_size_bytes": music_size,
        "cache_entries": total_audio_files,
    }

    return {
        "timeframe": timeframe,
        "start_date": start_query_str,
        "end_date": end_query_str,
        "kpis": {
            "total_seconds": total_seconds,
            "total_hours": round(total_seconds / 3600.0, 2),
            "total_plays": total_plays,
            "unique_listeners": unique_listeners,
            "active_devices": active_devices,
            "avg_daily_seconds": avg_daily_seconds,
            "avg_daily_minutes": round(avg_daily_seconds / 60.0, 1),
            "avg_session_seconds": avg_session_sec,
            "avg_session_minutes": round(avg_session_sec / 60.0, 1),
            "avg_completion_pct": avg_completion_pct,
            "total_bandwidth_bytes": total_bandwidth_bytes,
            "deltas": kpi_deltas,
            "peak_hour": peak_hour_info,
            "peak_vs_avg": peak_vs_avg,
        },
        "timeline": timeline,
        "hourly_distribution": hourly_distribution,
        "weekday_distribution": weekday_distribution,
        "activity_heatmap": activity_heatmap,
        "completion_analytics": completion_analytics,
        "source_funnel": source_funnel,
        "user_retention": user_retention,
        "bandwidth_series": bandwidth_series,
        "sync_handoff_stats": _fetch_sync_telemetry(),
        "library_health": library_health,
        "search_analytics": search_analytics,
        "top_tracks": top_tracks,
        "top_artists": top_artists,
        "top_playlists": top_playlists,
        "device_stats": device_stats,
        "os_stats": os_stats,
        "browser_stats": browser_stats,
        "format_stats": format_stats,
        "live_sessions": live_sessions,
        "system_metrics": system_metrics,
        "timezone": tz_name,
    }


def _resp_command(*args):
    parts = [f"*{len(args)}\r\n".encode("utf-8")]
    for a in args:
        b = str(a).encode("utf-8")
        parts.append(f"${len(b)}\r\n".encode("utf-8") + b + b"\r\n")
    return b"".join(parts)


def _check_redis_status():
    redis_url = (os.environ.get("REDIS_URL") or "").strip()
    if not redis_url:
        return {"status": "disabled", "connected": False, "latency_ms": None}
    try:
        parsed = urllib.parse.urlparse(redis_url)
        host = parsed.hostname or "127.0.0.1"
        port = parsed.port or 6379
        t0 = datetime.now(timezone.utc)
        with socket.create_connection((host, port), timeout=0.6) as sock:
            if parsed.password:
                if parsed.username:
                    sock.sendall(_resp_command("AUTH", parsed.username, parsed.password))
                else:
                    sock.sendall(_resp_command("AUTH", parsed.password))
                auth_resp = sock.recv(128)
                if not auth_resp.startswith(b"+OK"):
                    lat = round((datetime.now(timezone.utc) - t0).total_seconds() * 1000.0, 2)
                    return {"status": "auth_error", "connected": False, "latency_ms": lat}
            sock.sendall(_resp_command("PING"))
            resp = sock.recv(64)
        lat = round((datetime.now(timezone.utc) - t0).total_seconds() * 1000.0, 2)
        if b"PONG" in resp:
            return {"status": "ok", "connected": True, "latency_ms": lat}
        return {"status": "error", "connected": False, "latency_ms": lat}
    except Exception:
        return {"status": "unreachable", "connected": False, "latency_ms": None}


def _disk_stats(path):
    try:
        p = os.path.abspath(path)
        while p and not os.path.exists(p):
            parent = os.path.dirname(p)
            if parent == p:
                break
            p = parent
        du = shutil.disk_usage(p)
        return {
            "total_bytes": du.total,
            "used_bytes": du.used,
            "free_bytes": du.free,
            "free_pct": round((du.free / du.total) * 100.0, 1) if du.total else 0.0,
        }
    except Exception:
        return {"total_bytes": 0, "used_bytes": 0, "free_bytes": 0, "free_pct": 0.0}


def get_system_health(conn):
    """Collect host CPU/RAM, disk, SQLite DB+WAL, Redis, sync-server, and lyrics worker status."""
    mem = psutil.virtual_memory()
    cpu_pct = psutil.cpu_percent(interval=None)
    cpu_count = psutil.cpu_count(logical=True) or 1
    budget_bytes = 6 * 1024 * 1024 * 1024
    ram_used_gb = round(mem.used / (1024 ** 3), 2)
    ram_total_gb = round(mem.total / (1024 ** 3), 2)

    stats_db = runtime_state.STATS_DB
    wal_path = stats_db + "-wal"
    db_bytes = os.path.getsize(stats_db) if os.path.isfile(stats_db) else 0
    wal_bytes = os.path.getsize(wal_path) if os.path.isfile(wal_path) else 0

    lyrics_status_file = os.path.join(runtime_state.DATA_DIR, "lyrics_status.json")
    lyrics_job = {"state": "idle", "current_index": 0, "total_songs": 0}
    if os.path.isfile(lyrics_status_file):
        try:
            with open(lyrics_status_file, "r", encoding="utf-8") as f:
                loaded = json.load(f)
            if isinstance(loaded, dict):
                lyrics_job = loaded
        except Exception:
            pass
    pid = lyrics_job.get("pid")
    is_alive = bool(pid and psutil.pid_exists(pid))
    if not is_alive and lyrics_job.get("state") == "running":
        lyrics_job["state"] = "stopped"

    sync_telemetry = _fetch_sync_telemetry()

    live_sessions_count = 0
    plays_today_count = 0
    try:
        ls_row = conn.execute(
            """
            SELECT COUNT(DISTINCT COALESCE(NULLIF(device_id, ''), username || ':' || id)) as cnt
            FROM play_events
            WHERE timestamp >= datetime('now', '-120 seconds')
            """
        ).fetchone()
        live_sessions_count = int(ls_row["cnt"] or 0) if ls_row else 0

        tz_obj, _ = runtime_state.call_hook("get_tz_from_request")
        now_local = datetime.now(tz_obj)
        today_start_utc = now_local.replace(hour=0, minute=0, second=0, microsecond=0).astimezone(
            timezone.utc
        ).strftime("%Y-%m-%d %H:%M:%S")
        pt_row = conn.execute(
            "SELECT COUNT(*) as cnt FROM play_events WHERE timestamp >= ?",
            (today_start_utc,),
        ).fetchone()
        plays_today_count = int(pt_row["cnt"] or 0) if pt_row else 0
    except Exception:
        pass

    return {
        "cpu": {
            "percent": cpu_pct,
            "cores": cpu_count,
            "budget_cores": 4,
        },
        "memory": {
            "used_bytes": mem.used,
            "total_bytes": mem.total,
            "percent": mem.percent,
            "used_gb": ram_used_gb,
            "total_gb": ram_total_gb,
            "budget_gb": 6.0,
            "budget_pct": round((mem.used / budget_bytes) * 100.0, 1),
        },
        "disk": {
            "music": _disk_stats(runtime_state.MUSIC_DIR),
            "data": _disk_stats(runtime_state.DATA_DIR),
        },
        "database": {
            "db_size_bytes": db_bytes,
            "wal_size_bytes": wal_bytes,
            "total_bytes": db_bytes + wal_bytes,
        },
        "redis": _check_redis_status(),
        "sync_server": sync_telemetry,
        "live_sessions": live_sessions_count,
        "plays_today": plays_today_count,
        "lyrics_worker": {
            "state": lyrics_job.get("state", "idle"),
            "is_alive": is_alive,
            "current_index": lyrics_job.get("current_index", 0),
            "total_songs": lyrics_job.get("total_songs", 0),
            "current_song": lyrics_job.get("current_song", ""),
        },
        "rescan": dict(runtime_state.rescan_state),
    }


def build_export_response(conn, fmt, tab, timeframe, username_filter, tz_obj, tz_name):
    """Build filtered CSV or JSON export response for any admin analytics tab."""
    fmt = (fmt or "csv").strip().lower()
    tab = (tab or "logs").strip().lower()
    stamp = datetime.now(tz_obj).strftime("%Y%m%d_%H%M%S")

    if tab == "logs" and fmt == "csv" and not username_filter:
        rows = conn.execute(
            """
            SELECT id, timestamp, username, track_id, playlist, device_name, device_type, browser, os, duration_sec
            FROM play_events
            ORDER BY id DESC
            """
        ).fetchall()
        output = io.StringIO()
        writer = csv.writer(output)
        writer.writerow(
            [
                "Event ID",
                f"Timestamp ({tz_name})",
                "Username",
                "Track Path",
                "Song Title",
                "Artist",
                "Playlist",
                "Device Name",
                "Device Type",
                "Browser",
                "Operating System",
                "Duration (Seconds)",
            ]
        )
        for r in rows:
            tp = r["track_id"]
            name, artist = library_scanner.parse_track_name(tp)
            writer.writerow(
                [
                    r["id"],
                    db_mod.format_timestamp_tz(r["timestamp"], tz_obj),
                    r["username"],
                    tp,
                    name,
                    artist,
                    r["playlist"] or "Library",
                    r["device_name"],
                    r["device_type"],
                    r["browser"],
                    r["os"],
                    r["duration_sec"],
                ]
            )
        return Response(
            output.getvalue(),
            mimetype="text/csv",
            headers={
                "Content-Disposition": f"attachment; filename=sangita_telemetry_{stamp}.csv",
                "Content-Type": "text/csv; charset=utf-8",
            },
        )

    analytics = compute_admin_analytics(conn, timeframe or "7d", "", "", tz_obj, tz_name)

    if tab == "overview":
        payload = {"timeframe": analytics["timeframe"], "kpis": analytics["kpis"], "timeline": analytics["timeline"]}
        csv_rows = analytics["timeline"]
    elif tab == "listening":
        payload = {
            "top_tracks": analytics["top_tracks"],
            "completion_analytics": analytics["completion_analytics"],
            "source_funnel": analytics["source_funnel"],
        }
        csv_rows = analytics["top_tracks"]
    elif tab == "users":
        users_list = analytics["user_retention"]["users"]
        if username_filter:
            users_list = [u for u in users_list if u["username"] == username_filter]
        payload = {"user_retention": {**analytics["user_retention"], "users": users_list}}
        csv_rows = users_list
    elif tab == "devices":
        payload = {
            "device_stats": analytics["device_stats"],
            "os_stats": analytics["os_stats"],
            "browser_stats": analytics["browser_stats"],
            "sync_handoff_stats": analytics["sync_handoff_stats"],
        }
        csv_rows = analytics["device_stats"]
    elif tab == "library":
        payload = {"library_health": analytics["library_health"], "format_stats": analytics["format_stats"]}
        csv_rows = analytics["library_health"]["storage_by_folder"]
    elif tab == "search":
        payload = {"search_analytics": analytics["search_analytics"]}
        csv_rows = analytics["search_analytics"]["top_queries"]
    else:
        where = "WHERE username = ?" if username_filter else ""
        params = [username_filter] if username_filter else []
        rows = conn.execute(
            f"""
            SELECT id, timestamp, username, track_id, playlist, device_name, device_type,
                   browser, os, duration_sec, completion_pct, skipped, source_context, client_app
            FROM play_events
            {where}
            ORDER BY id DESC
            LIMIT 2000
            """,
            params,
        ).fetchall()
        csv_rows = [dict(r) for r in rows]
        payload = {"tab": "logs", "timezone": tz_name, "events": csv_rows}

    if fmt == "json":
        resp = jsonify(payload)
        resp.headers["Content-Disposition"] = f"attachment; filename=sangita_{tab}_{stamp}.json"
        return resp

    output = io.StringIO()
    if csv_rows:
        headers = list(csv_rows[0].keys())
        writer = csv.DictWriter(output, fieldnames=headers)
        writer.writeheader()
        for row in csv_rows:
            writer.writerow(row)
    return Response(
        output.getvalue(),
        mimetype="text/csv",
        headers={
            "Content-Disposition": f"attachment; filename=sangita_{tab}_{stamp}.csv",
            "Content-Type": "text/csv; charset=utf-8",
        },
    )
