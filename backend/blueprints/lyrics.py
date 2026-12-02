"""Synced lyrics serving, worker management, and remote GPU node endpoints."""

import csv
import glob
import json
import os
import re
import subprocess
import sys
import time

from flask import Blueprint, abort, g, jsonify, request, send_file
import psutil
import requests

import auth_utils
import library_scanner
import runtime_state

lyrics_bp = Blueprint("lyrics", __name__)


@lyrics_bp.route("/api/lyrics/<path:filepath>", methods=["GET"])
@auth_utils.require_auth
def get_track_lyrics(filepath):
    safe = auth_utils._resolve_music_relpath(filepath)
    if safe.startswith("..") or safe.startswith("/") or os.path.isabs(safe):
        abort(403)

    source_name = library_scanner.get_track_source(safe)
    if not auth_utils.user_has_source_access(g.user, source_name):
        abort(403)

    music_dir = runtime_state.MUSIC_DIR
    full_audio = os.path.join(music_dir, safe)
    real_music_dir = os.path.realpath(music_dir)
    real_audio = os.path.realpath(full_audio)
    if not (real_audio == real_music_dir or real_audio.startswith(real_music_dir + os.sep)):
        abort(403)

    lrc_path = os.path.splitext(full_audio)[0] + ".lrc"
    real_lrc = os.path.realpath(lrc_path)
    if not (real_lrc == real_music_dir or real_lrc.startswith(real_music_dir + os.sep)):
        abort(403)

    if os.path.isfile(lrc_path) and os.path.getsize(lrc_path) > 0:
        try:
            with open(lrc_path, "r", encoding="utf-8", errors="replace") as f:
                content = f.read()
            resp = jsonify({"has_lyrics": True, "raw": content, "filepath": safe})
            resp.headers["Cache-Control"] = "public, max-age=300"
            return resp
        except Exception as e:
            return jsonify({"has_lyrics": False, "raw": "", "error": str(e)}), 200

    return jsonify({"has_lyrics": False, "raw": "", "filepath": safe}), 200


def _get_lyrics_node_config():
    cfg_file = os.path.join(runtime_state.DATA_DIR, "lyrics_node_config.json")
    if os.path.isfile(cfg_file):
        try:
            with open(cfg_file, "r", encoding="utf-8") as f:
                return json.load(f)
        except Exception:
            pass
    return {}


def _update_lyrics_node_config(updates):
    try:
        cfg = _get_lyrics_node_config()
        cfg.update(updates)
        cfg_file = os.path.join(runtime_state.DATA_DIR, "lyrics_node_config.json")
        with open(cfg_file, "w", encoding="utf-8") as f:
            json.dump(cfg, f, indent=2)
        return cfg
    except Exception:
        return {}


@lyrics_bp.route("/api/admin/lyrics/status", methods=["GET"])
@auth_utils.require_admin
def admin_lyrics_status():
    status_file = os.path.join(runtime_state.DATA_DIR, "lyrics_status.json")
    status_data = {
        "state": "idle",
        "pid": None,
        "current_index": 0,
        "total_songs": 0,
        "current_song": "",
        "current_stage": "idle",
        "eta_seconds": 0,
        "counts": {"skipped_existing": 0, "embedded": 0, "lrclib": 0, "whisper": 0, "failed": 0},
    }

    if os.path.isfile(status_file):
        try:
            with open(status_file, "r", encoding="utf-8") as f:
                loaded = json.load(f)
                if isinstance(loaded, dict):
                    status_data = loaded
        except Exception:
            pass

    worker_pid = status_data.get("pid")
    is_alive = False
    worker_cpu = 0.0
    worker_ram_mb = 0.0

    try:
        if worker_pid and psutil.pid_exists(worker_pid):
            try:
                proc = psutil.Process(worker_pid)
                if proc.is_running() and proc.status() != psutil.STATUS_ZOMBIE:
                    is_alive = True
                    worker_cpu = proc.cpu_percent(interval=None)
                    worker_ram_mb = round(proc.memory_info().rss / (1024 * 1024), 1)
            except Exception:
                is_alive = False

        if not is_alive and status_data.get("state") == "running":
            status_data["state"] = "stopped"
            status_data["current_stage"] = "stopped"

        mem = psutil.virtual_memory()
        cpu_perc = psutil.cpu_percent(interval=None)
        per_core = psutil.cpu_percent(interval=None, percpu=True)
        cpu_count = psutil.cpu_count(logical=True) or 1

        resources = {
            "host_cpu_percent": cpu_perc,
            "per_core_percent": per_core,
            "host_ram_used_mb": round(mem.used / (1024 * 1024), 1),
            "host_ram_total_mb": round(mem.total / (1024 * 1024), 1),
            "host_ram_percent": mem.percent,
            "cpu_count": cpu_count,
            "worker_is_alive": is_alive,
            "worker_cpu_percent": worker_cpu,
            "worker_ram_mb": worker_ram_mb,
        }
    except Exception as e:
        resources = {
            "host_cpu_percent": 0,
            "per_core_percent": [],
            "host_ram_used_mb": 0,
            "host_ram_total_mb": 4096,
            "host_ram_percent": 0,
            "cpu_count": 4,
            "worker_is_alive": is_alive,
            "worker_cpu_percent": 0,
            "worker_ram_mb": 0,
            "error": str(e),
        }

    node_cfg = _get_lyrics_node_config()
    return jsonify(
        {
            "job": status_data,
            "resources": resources,
            "remote_whisper_url": node_cfg.get("remote_whisper_url", ""),
            "only_remote_gpu": bool(node_cfg.get("only_remote_gpu", False)),
            "model_source": node_cfg.get("model_source", "online"),
            "ephemeral_ram": bool(node_cfg.get("ephemeral_ram", True)),
            "model": node_cfg.get("model", "small"),
            "compute_type": node_cfg.get("compute_type", "auto"),
            "cooldown_sec": float(node_cfg.get("cooldown_sec", 0.5)),
            "cpu_threads": int(node_cfg.get("cpu_threads", 2)),
            "max_ram_mb": int(node_cfg.get("max_ram_mb", 4096)),
            "low_priority": bool(node_cfg.get("low_priority", True)),
            "remote_settings": node_cfg.get("remote_settings", {}),
        }
    )


@lyrics_bp.route("/api/lyrics/model/<model_name>/info", methods=["GET"])
def lyrics_model_info(model_name):
    if not runtime_state.call_hook("_is_authorized_node_or_admin"):
        return jsonify({"error": "Unauthorized"}), 401
    if not re.match(r"^[a-zA-Z0-9_\-\.]+$", model_name) or ".." in model_name:
        return jsonify({"error": "Invalid model name"}), 400

    cache_dir = os.path.expanduser("~/.cache/huggingface/hub")
    model_dir = os.path.join(cache_dir, f"models--Systran--faster-whisper-{model_name}")
    if not os.path.isdir(model_dir):
        return jsonify({"available": False, "model": model_name, "files": []}), 200

    snapshots = glob.glob(os.path.join(model_dir, "snapshots", "*"))
    target_dir = snapshots[0] if snapshots else model_dir
    files = {}
    for req_file in ["model.bin", "config.json", "tokenizer.json", "vocabulary.txt"]:
        fpath = os.path.join(target_dir, req_file)
        if os.path.isfile(fpath):
            files[req_file] = os.path.getsize(fpath)

    total_mb = round(sum(files.values()) / (1024 * 1024), 1)
    return jsonify(
        {
            "available": len(files) >= 3,
            "model": model_name,
            "total_mb": total_mb,
            "files": files,
        }
    )


@lyrics_bp.route("/api/lyrics/model/<model_name>/<filename>", methods=["GET"])
def lyrics_model_download_file(model_name, filename):
    if not runtime_state.call_hook("_is_authorized_node_or_admin"):
        return jsonify({"error": "Unauthorized"}), 401
    if not re.match(r"^[a-zA-Z0-9_\-\.]+$", model_name) or ".." in model_name:
        return jsonify({"error": "Invalid model name"}), 400
    if filename not in ["model.bin", "config.json", "tokenizer.json", "vocabulary.txt"]:
        return jsonify({"error": "Invalid model file requested"}), 400

    cache_dir = os.path.expanduser("~/.cache/huggingface/hub")
    model_dir = os.path.join(cache_dir, f"models--Systran--faster-whisper-{model_name}")
    snapshots = glob.glob(os.path.join(model_dir, "snapshots", "*"))
    target_dir = snapshots[0] if snapshots else model_dir
    fpath = os.path.join(target_dir, filename)

    real_cache = os.path.realpath(cache_dir)
    real_fpath = os.path.realpath(fpath)
    if not (real_fpath == real_cache or real_fpath.startswith(real_cache + os.sep)):
        return jsonify({"error": "Invalid file path"}), 403
    if not os.path.isfile(fpath):
        return jsonify({"error": f"File '{filename}' not found for model '{model_name}'"}), 404

    return send_file(real_fpath, as_attachment=True, download_name=filename)


@lyrics_bp.route("/api/admin/lyrics/test-remote", methods=["POST"])
@auth_utils.require_admin
def admin_lyrics_test_remote():
    data = request.get_json(silent=True) or {}
    raw_url = data.get("url") if "url" in data else data.get("remote_whisper_url")
    if raw_url is not None:
        url = str(raw_url).strip()
    else:
        url = str(_get_lyrics_node_config().get("remote_whisper_url", "")).strip()

    if not url:
        return jsonify({"online": False, "error": "No remote URL provided"}), 400

    clean_url = url.rstrip("/")
    start_t = time.time()
    try:
        res = requests.get(f"{clean_url}/health", timeout=3.5)
        latency_ms = int((time.time() - start_t) * 1000)
        if res.status_code == 200:
            info = res.json()
            _update_lyrics_node_config(
                {"remote_whisper_url": clean_url, "remote_settings": info.get("limits", {})}
            )
            return jsonify(
                {
                    "online": True,
                    "latency_ms": latency_ms,
                    "device": info.get("device", "unknown"),
                    "gpu_name": info.get("gpu_name", "Unknown GPU"),
                    "has_cuda": info.get("has_cuda", False),
                    "cuda_runtime_ready": info.get("cuda_runtime_ready", False),
                    "status_msg": info.get("status_msg", "Ready"),
                    "total_vram_mb": info.get("total_vram_mb", 0),
                    "used_vram_mb": info.get("used_vram_mb", 0),
                    "gpu_util_pct": info.get("gpu_util_pct", info.get("gpu", {}).get("gpu_util_pct", 0)),
                    "active_job": info.get("active_job", "idle"),
                    "model_status": info.get("model_status", {}),
                    "ram_mode": info.get("ram_mode", False),
                    "storage_mode": info.get("storage_mode", "RAM (Ephemeral)"),
                    "limits": info.get("limits", {}),
                    "cpu": info.get("cpu", {}),
                    "ram": info.get("ram", {}),
                    "gpu": info.get("gpu", {}),
                    "specs": info.get("specs", {}),
                    "throughput": info.get("throughput", {}),
                }
            )
        return jsonify({"online": False, "error": f"Server responded with HTTP {res.status_code}"}), 200
    except Exception as e:
        return jsonify({"online": False, "error": f"Unreachable ({e})"}), 200


@lyrics_bp.route("/api/admin/lyrics/remote-telemetry", methods=["GET", "POST"])
@auth_utils.require_admin
def admin_lyrics_remote_telemetry():
    node_cfg = _get_lyrics_node_config()
    data = request.get_json(silent=True) or {} if request.method == "POST" else {}
    raw_url = data.get("url") if "url" in data else request.args.get("url")
    url = str(raw_url).strip() if raw_url is not None else str(node_cfg.get("remote_whisper_url", "")).strip()
    if not url:
        return jsonify({"online": False, "error": "No remote Whisper URL configured"}), 400

    clean_url = url.rstrip("/")
    start_t = time.time()
    try:
        res = requests.get(f"{clean_url}/health", timeout=3.0)
        latency_ms = int((time.time() - start_t) * 1000)
        if res.status_code == 200:
            info = res.json()
            return jsonify(
                {
                    "online": True,
                    "latency_ms": latency_ms,
                    "specs": info.get("specs", {}),
                    "cpu": info.get("cpu", {}),
                    "ram": info.get("ram", {}),
                    "gpu": info.get("gpu", {}),
                    "limits": info.get("limits", {}),
                    "throughput": info.get("throughput", {}),
                    "active_job": info.get("active_job", "idle"),
                    "storage_mode": info.get("storage_mode", "RAM (Ephemeral)"),
                    "total_vram_mb": info.get("total_vram_mb", 0),
                    "used_vram_mb": info.get("used_vram_mb", 0),
                    "gpu_util_pct": info.get("gpu_util_pct", info.get("gpu", {}).get("gpu_util_pct", 0)),
                    "gpu_name": info.get("gpu_name", "Unknown GPU"),
                    "has_cuda": info.get("has_cuda", False),
                    "cuda_runtime_ready": info.get("cuda_runtime_ready", False),
                }
            )
        return jsonify({"online": False, "error": f"Remote node returned HTTP {res.status_code}"}), 200
    except Exception as e:
        return jsonify({"online": False, "error": str(e)}), 200


@lyrics_bp.route("/api/admin/lyrics/remote-prime", methods=["POST"])
@auth_utils.require_admin
def admin_lyrics_remote_prime():
    data = request.get_json(silent=True) or {}
    node_cfg = _get_lyrics_node_config()
    url = (data.get("url") or data.get("node_url") or data.get("remote_whisper_url") or node_cfg.get("remote_whisper_url") or "").strip()
    if not url:
        return jsonify({"success": False, "error": "No remote PC Whisper URL provided"}), 400

    clean_url = url.rstrip("/")
    model = (data.get("model") or node_cfg.get("model") or "small").strip()
    source = (data.get("source") or data.get("model_source") or node_cfg.get("model_source") or "online").strip()
    compute_type = (data.get("compute_type") or node_cfg.get("compute_type") or "auto").strip()
    ram_mode = bool(data.get("ram_mode", data.get("ephemeral_ram", node_cfg.get("ephemeral_ram", True))))
    server_url = (data.get("server_url") or "").strip()
    if not server_url and source == "server":
        server_url = request.host_url.rstrip("/")

    payload = {
        "model": model,
        "source": source,
        "server_url": server_url,
        "compute_type": compute_type,
        "ram_mode": ram_mode,
    }
    _update_lyrics_node_config(
        {
            "remote_whisper_url": clean_url,
            "model": model,
            "model_source": source,
            "compute_type": compute_type,
            "ephemeral_ram": ram_mode,
        }
    )

    try:
        res = requests.post(f"{clean_url}/api/model/load", json=payload, timeout=120)
        resp_data = res.json() if res.status_code == 200 else {"error": res.text}
        return jsonify(resp_data), res.status_code
    except Exception as e:
        return jsonify({"success": False, "error": f"Failed to prime remote node: {e}"}), 502


@lyrics_bp.route("/api/admin/lyrics/remote-purge", methods=["POST"])
@auth_utils.require_admin
def admin_lyrics_remote_purge():
    data = request.get_json(silent=True) or {}
    node_cfg = _get_lyrics_node_config()
    url = (data.get("url") or data.get("node_url") or data.get("remote_whisper_url") or node_cfg.get("remote_whisper_url") or "").strip()
    if not url:
        return jsonify({"success": False, "error": "No remote PC Whisper URL provided"}), 400
    clean_url = url.rstrip("/")
    try:
        res = requests.post(f"{clean_url}/api/model/purge", json={}, timeout=15)
        resp_data = res.json() if res.status_code == 200 else {"error": res.text}
        return jsonify(resp_data), res.status_code
    except Exception as e:
        return jsonify({"success": False, "error": f"Failed to purge remote node: {e}"}), 502


@lyrics_bp.route("/api/admin/lyrics/remote-settings", methods=["GET", "POST"])
@auth_utils.require_admin
def admin_lyrics_remote_settings():
    node_cfg = _get_lyrics_node_config()
    if request.method == "GET":
        url = (request.args.get("url") or request.args.get("node_url") or node_cfg.get("remote_whisper_url") or "").strip()
        if not url:
            return jsonify({"error": "No remote PC Whisper URL provided"}), 400
        clean_url = url.rstrip("/")
        try:
            res = requests.get(f"{clean_url}/api/settings", timeout=5)
            if res.status_code == 200:
                settings_data = res.json()
                _update_lyrics_node_config({"remote_settings": settings_data.get("limits", {})})
                return jsonify(settings_data)
            return jsonify({"error": f"Remote node returned HTTP {res.status_code}"}), res.status_code
        except Exception as e:
            return jsonify({"error": f"Unreachable remote node: {e}"}), 502

    data = request.get_json(silent=True) or {}
    url = (data.get("url") or data.get("node_url") or data.get("remote_whisper_url") or node_cfg.get("remote_whisper_url") or "").strip()
    if not url:
        return jsonify({"success": False, "error": "No remote PC Whisper URL provided"}), 400

    clean_url = url.rstrip("/")
    forward_keys = ["cpu_threads", "max_ram_mb", "cooldown_sec", "low_priority", "compute_type"]
    node_payload = {k: data[k] for k in forward_keys if k in data}
    saved_updates = dict(node_payload)
    saved_updates["remote_whisper_url"] = clean_url
    _update_lyrics_node_config(saved_updates)

    try:
        res = requests.post(f"{clean_url}/api/settings", json=node_payload, timeout=8)
        resp_data = res.json() if res.status_code == 200 else {"error": res.text}
        return jsonify(resp_data), res.status_code
    except Exception as e:
        return jsonify({"success": False, "error": f"Failed to update remote settings: {e}"}), 502


@lyrics_bp.route("/api/admin/lyrics/start", methods=["POST"])
@auth_utils.require_admin
def admin_lyrics_start():
    status_file = os.path.join(runtime_state.DATA_DIR, "lyrics_status.json")
    if os.path.isfile(status_file):
        try:
            with open(status_file, "r") as f:
                cur = json.load(f)
                pid = cur.get("pid")
                if pid and psutil.pid_exists(pid):
                    p = psutil.Process(pid)
                    if p.is_running() and p.status() != psutil.STATUS_ZOMBIE and cur.get("state") == "running":
                        return jsonify({"error": "Lyrics worker is already running", "pid": pid}), 409
        except Exception:
            pass

    data = request.get_json(silent=True) or {}
    model = data.get("model", "small")
    language = data.get("language", "auto")
    cores = int(data.get("cores", 2))
    max_ram_mb = int(data.get("max_ram_mb", 4096))
    limit = int(data.get("limit", 0))
    song = data.get("song")
    playlist = data.get("playlist")
    force = bool(data.get("force", False))
    demucs = bool(data.get("demucs", False))
    api = bool(data.get("api", True))
    remote_whisper_url = str(data.get("remote_whisper_url") or data.get("remote_url") or "").strip()
    only_remote_gpu = bool(data.get("only_remote_gpu", False))
    model_source = str(data.get("model_source", "online")).strip()
    ephemeral_ram = bool(data.get("ephemeral_ram", True))

    worker_script = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "lyrics_worker.py")
    cmd = [
        sys.executable,
        worker_script,
        "--music-dir",
        runtime_state.MUSIC_DIR,
        "--data-dir",
        runtime_state.DATA_DIR,
        "--model",
        model,
        "--language",
        language,
        "--cores",
        str(cores),
        "--max-ram-mb",
        str(max_ram_mb),
    ]
    if limit > 0:
        cmd.extend(["--limit", str(limit)])
    if song:
        cmd.extend(["--song", str(song).strip()])
    elif playlist:
        cmd.extend(["--playlist", str(playlist).strip()])
    if force:
        cmd.append("--force")
    if demucs:
        cmd.append("--demucs")
    if not api:
        cmd.append("--no-api")
    if remote_whisper_url:
        cmd.extend(["--remote-whisper-url", remote_whisper_url])
        if model_source:
            cmd.extend(["--model-source", model_source])
            if model_source == "server":
                server_base = (data.get("server_url") or request.host_url).rstrip("/")
                cmd.extend(["--server-url", server_base])
        if ephemeral_ram:
            cmd.append("--ephemeral-ram")
    if only_remote_gpu:
        cmd.append("--only-remote-gpu")

    if remote_whisper_url or "only_remote_gpu" in data or "model_source" in data:
        updates = {
            "only_remote_gpu": only_remote_gpu,
            "model_source": model_source,
            "ephemeral_ram": ephemeral_ram,
            "model": model,
        }
        if remote_whisper_url:
            updates["remote_whisper_url"] = remote_whisper_url
        _update_lyrics_node_config(updates)

    try:
        proc = subprocess.Popen(
            cmd,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            start_new_session=True,
        )
        return (
            jsonify(
                {
                    "status": "started",
                    "pid": proc.pid,
                    "config": {
                        "api": api,
                        "model": model,
                        "language": language,
                        "cores": cores,
                        "max_ram_mb": max_ram_mb,
                        "limit": limit,
                        "song": song,
                        "playlist": playlist,
                        "force": force,
                        "demucs": demucs,
                        "remote_whisper_url": remote_whisper_url,
                    },
                }
            ),
            202,
        )
    except Exception as e:
        return jsonify({"error": f"Failed to start worker: {e}"}), 500


@lyrics_bp.route("/api/admin/lyrics/stop", methods=["POST"])
@auth_utils.require_admin
def admin_lyrics_stop():
    status_file = os.path.join(runtime_state.DATA_DIR, "lyrics_status.json")
    pid = None
    if os.path.isfile(status_file):
        try:
            with open(status_file, "r") as f:
                pid = json.load(f).get("pid")
        except Exception:
            pass

    if pid:
        try:
            if psutil.pid_exists(pid):
                p = psutil.Process(pid)
                p.terminate()
                try:
                    p.wait(timeout=3)
                except psutil.TimeoutExpired:
                    p.kill()
        except Exception as e:
            print(f"[Worker Stop Error] {e}")

    if os.path.isfile(status_file):
        try:
            with open(status_file, "r") as f:
                cur = json.load(f)
            cur["state"] = "stopped"
            cur["current_stage"] = "stopped"
            with open(status_file, "w") as f:
                json.dump(cur, f, indent=2)
        except Exception:
            pass

    return jsonify({"status": "stopped"})


@lyrics_bp.route("/api/admin/lyrics/logs", methods=["GET"])
@auth_utils.require_admin
def admin_lyrics_logs():
    limit = min(500, max(10, int(request.args.get("limit", 100))))
    report_file = os.path.join(runtime_state.DATA_DIR, "lyrics_report.csv")
    if not os.path.isfile(report_file):
        return jsonify({"logs": [], "total": 0})

    rows = []
    try:
        with open(report_file, "r", encoding="utf-8", errors="replace") as f:
            reader = csv.DictReader(f)
            for row in reader:
                rows.append(row)
    except Exception as e:
        return jsonify({"logs": [], "error": str(e)})

    rows.reverse()
    return jsonify({"logs": rows[:limit], "total": len(rows)})


@lyrics_bp.route("/api/admin/lyrics/edit", methods=["PUT"])
@auth_utils.require_admin
def admin_lyrics_edit():
    data = request.get_json(silent=True) or {}
    filepath = data.get("filepath", "").strip()
    content = data.get("content", "")
    if not filepath:
        return jsonify({"error": "filepath is required"}), 400

    safe = auth_utils._resolve_music_relpath(filepath)
    if safe.startswith("..") or safe.startswith("/"):
        abort(403)

    music_dir = runtime_state.MUSIC_DIR
    full_audio = os.path.join(music_dir, safe)
    real_music_dir = os.path.realpath(music_dir)
    real_audio = os.path.realpath(full_audio)
    if not (real_audio == real_music_dir or real_audio.startswith(real_music_dir + os.sep)):
        abort(403)

    lrc_path = os.path.splitext(full_audio)[0] + ".lrc"
    real_lrc = os.path.realpath(lrc_path)
    if not (real_lrc == real_music_dir or real_lrc.startswith(real_music_dir + os.sep)):
        abort(403)

    try:
        os.makedirs(os.path.dirname(os.path.abspath(lrc_path)), exist_ok=True)
        with open(lrc_path, "w", encoding="utf-8") as f:
            f.write(content.strip() + "\n")
        conn = runtime_state.call_hook("get_db")
        try:
            library_scanner.sync_track_lyrics(conn, safe, full_audio)
        finally:
            conn.close()
        return jsonify({"status": "saved", "filepath": safe, "bytes": len(content)})
    except Exception as e:
        return jsonify({"error": f"Failed to save lyrics: {e}"}), 500
