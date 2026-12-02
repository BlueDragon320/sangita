"""Audio streaming, download, and cover art extraction routes."""

import base64
import io
import mimetypes
import os
import urllib.parse

from flask import Blueprint, Response, abort, g, request, send_file, send_from_directory

import auth_utils
import library_scanner
import runtime_state

stream_bp = Blueprint("stream", __name__)


def _audio_mime_type(full_path):
    lower_path = full_path.lower()
    if lower_path.endswith(".opus"):
        return "audio/ogg; codecs=opus"
    if lower_path.endswith(".flac"):
        return "audio/flac"
    if lower_path.endswith(".m4a"):
        return "audio/mp4"
    if lower_path.endswith(".mp3"):
        return "audio/mpeg"
    if lower_path.endswith(".wav"):
        return "audio/wav"
    if lower_path.endswith(".ogg"):
        return "audio/ogg"
    if lower_path.endswith(".aac"):
        return "audio/aac"
    guessed, _ = mimetypes.guess_type(full_path)
    return guessed or "application/octet-stream"


def _use_x_accel():
    return os.environ.get("USE_X_ACCEL_REDIRECT", "").lower() in ("1", "true", "yes")


def _compute_range_bytes(total_file_size):
    is_new_stream = True
    bytes_count = total_file_size
    if request.range and request.range.ranges:
        r_start, r_end = request.range.ranges[0]
        if r_start is not None and r_start > 0:
            is_new_stream = False
        if r_end is not None and r_start is not None:
            bytes_count = r_end - r_start
        elif r_start is not None and total_file_size:
            bytes_count = max(0, total_file_size - r_start)
        elif r_start is not None and r_start < 0 and total_file_size:
            bytes_count = min(-r_start, total_file_size)
    elif request.headers.get("Range"):
        raw_range = request.headers.get("Range", "").strip()
        if raw_range.startswith("bytes="):
            spec = raw_range[6:].split(",")[0].strip()
            parts = spec.split("-", 1)
            start_s = parts[0].strip()
            end_s = parts[1].strip() if len(parts) > 1 else ""
            if start_s.isdigit():
                r_start = int(start_s)
                if r_start > 0:
                    is_new_stream = False
                if end_s.isdigit():
                    bytes_count = max(0, int(end_s) - r_start + 1)
                elif total_file_size:
                    bytes_count = max(0, total_file_size - r_start)
    return bytes_count, is_new_stream


@stream_bp.route("/api/stream/<path:filepath>")
@auth_utils.require_auth
def stream_audio(filepath):
    safe = auth_utils._resolve_music_relpath(filepath)
    if safe.startswith("..") or safe.startswith("/") or os.path.isabs(safe):
        abort(403)

    pl_id = request.args.get("playlist_id") or request.args.get("playlist")
    if pl_id:
        conn = runtime_state.call_hook("get_db")
        try:
            pl = conn.execute(
                """
                SELECT p.*, sf.folder_name as source_folder_name
                FROM playlists p
                LEFT JOIN source_folders sf ON p.source_folder_id = sf.id
                WHERE p.id = ?
                """,
                (pl_id,),
            ).fetchone()
            if pl and pl["visibility"] == "private":
                if not auth_utils.user_has_playlist_access(conn, g.user, pl):
                    abort(404)
        finally:
            conn.close()

    source_name = library_scanner.get_track_source(safe)
    if not auth_utils.user_has_source_access(g.user, source_name):
        abort(403)

    music_dir = runtime_state.MUSIC_DIR
    full_path = os.path.join(music_dir, safe)
    real_music_dir = os.path.realpath(music_dir)
    real_target = os.path.realpath(full_path)
    if not (real_target == real_music_dir or real_target.startswith(real_music_dir + os.sep)):
        abort(403)
    if not any(real_target.lower().endswith(ext) for ext in runtime_state.AUDIO_EXTS):
        abort(403)
    if not os.path.isfile(full_path):
        abort(404)

    mime_type = _audio_mime_type(full_path)
    total_file_size = os.path.getsize(full_path) if os.path.isfile(full_path) else 0

    if _use_x_accel():
        try:
            bytes_count, is_new_stream = _compute_range_bytes(total_file_size)
            if bytes_count and hasattr(g, "username") and g.username:
                dev_id = request.args.get("device_id") or request.headers.get("X-Device-Id")
                runtime_state.call_hook(
                    "record_user_data_consumption",
                    g.username,
                    bytes_count,
                    dev_id,
                    is_new_stream=is_new_stream,
                )
        except Exception as e:
            print(f"[Stream Data Tracking Error] {e}")

        encoded = urllib.parse.quote(safe.replace("\\", "/"), safe="/")
        resp = Response(b"", status=200, mimetype=mime_type)
        resp.headers["X-Accel-Redirect"] = f"/internal-music/{encoded}"
        resp.headers["Content-Type"] = mime_type
        resp.headers["Cache-Control"] = "public, max-age=86400"
        resp.headers["Accept-Ranges"] = "bytes"
        return resp

    resp = send_from_directory(
        os.path.dirname(full_path), os.path.basename(full_path), conditional=True
    )
    resp.headers["Cache-Control"] = "public, max-age=86400"
    lower_path = full_path.lower()
    if lower_path.endswith((".opus", ".flac", ".m4a")):
        resp.headers["Content-Type"] = mime_type

    try:
        is_range_req = (resp.status_code == 206) or (request.range is not None)
        _, is_new_stream = _compute_range_bytes(total_file_size)
        bytes_count = resp.content_length or resp.calculate_content_length()
        if not bytes_count and is_range_req:
            bytes_count, _ = _compute_range_bytes(total_file_size)
        if not bytes_count:
            bytes_count = total_file_size

        if bytes_count and hasattr(g, "username") and g.username:
            dev_id = request.args.get("device_id") or request.headers.get("X-Device-Id")
            runtime_state.call_hook(
                "record_user_data_consumption",
                g.username,
                bytes_count,
                dev_id,
                is_new_stream=is_new_stream,
            )
    except Exception as e:
        print(f"[Stream Data Tracking Error] {e}")

    return resp


@stream_bp.route("/api/download/<path:filepath>")
@auth_utils.require_auth
def download_audio(filepath):
    safe = auth_utils._resolve_music_relpath(filepath)
    if safe.startswith("..") or safe.startswith("/") or os.path.isabs(safe):
        abort(403)

    source_name = library_scanner.get_track_source(safe)
    if not auth_utils.user_has_source_access(g.user, source_name):
        abort(403)

    music_dir = runtime_state.MUSIC_DIR
    full_path = os.path.join(music_dir, safe)
    real_music_dir = os.path.realpath(music_dir)
    real_target = os.path.realpath(full_path)
    if not (real_target == real_music_dir or real_target.startswith(real_music_dir + os.sep)):
        abort(403)
    if not any(real_target.lower().endswith(ext) for ext in runtime_state.AUDIO_EXTS):
        abort(403)
    if not os.path.isfile(full_path):
        abort(404)

    try:
        bytes_count = os.path.getsize(full_path)
        if bytes_count and hasattr(g, "username") and g.username:
            dev_id = request.args.get("device_id") or request.headers.get("X-Device-Id")
            runtime_state.call_hook("record_user_data_consumption", g.username, bytes_count, dev_id)
    except Exception as e:
        print(f"[Download Data Tracking Error] {e}")

    if _use_x_accel():
        encoded = urllib.parse.quote(safe.replace("\\", "/"), safe="/")
        mime_type = _audio_mime_type(full_path)
        fname = os.path.basename(full_path).replace('"', "'")
        resp = Response(b"", status=200, mimetype=mime_type)
        resp.headers["X-Accel-Redirect"] = f"/internal-music/{encoded}"
        resp.headers["Content-Type"] = mime_type
        resp.headers["Content-Disposition"] = f'attachment; filename="{fname}"'
        resp.headers["Cache-Control"] = "public, max-age=86400"
        resp.headers["Accept-Ranges"] = "bytes"
        return resp

    resp = send_file(full_path, as_attachment=True, download_name=os.path.basename(full_path))
    resp.headers["Cache-Control"] = "public, max-age=86400"
    return resp


def process_cover_image(img_data):
    if not img_data:
        return None, None
    try:
        from PIL import Image, ImageChops, ImageStat

        img = Image.open(io.BytesIO(img_data))
        w, h = img.size
        rgb_img = img.convert("RGB")

        top_crop = rgb_img.crop((0, 0, w, int(h * 0.15)))
        bot_crop = rgb_img.crop((0, int(h * 0.85), w, h))
        top_std = max(ImageStat.Stat(top_crop).stddev)
        bot_std = max(ImageStat.Stat(bot_crop).stddev)
        best_cropped = None

        if top_std < 8 and bot_std < 8:
            for bg_color in [
                (255, 255, 255),
                (0, 0, 0),
                rgb_img.getpixel((0, 0)),
                rgb_img.getpixel((w - 1, h - 1)),
            ]:
                bg = Image.new("RGB", (w, h), bg_color)
                diff = ImageChops.difference(rgb_img, bg).point(lambda p: 255 if p > 15 else 0)
                bbox = diff.getbbox()
                if bbox and (bbox[3] - bbox[1] < h * 0.95):
                    v_cropped = img.crop(bbox)
                    cw, ch = v_cropped.size
                    if cw > ch * 1.08:
                        offset = (cw - ch) // 2
                        best_cropped = v_cropped.crop((offset, 0, offset + ch, ch))
                    else:
                        best_cropped = v_cropped
                    break

        if best_cropped is None:
            candidate_bg_colors = [
                rgb_img.getpixel((0, 0)),
                rgb_img.getpixel((w - 1, 0)),
                rgb_img.getpixel((0, h - 1)),
                rgb_img.getpixel((w - 1, h - 1)),
                (0, 0, 0),
                (255, 255, 255),
            ]
            for bg_color in candidate_bg_colors:
                bg = Image.new("RGB", (w, h), bg_color)
                diff = ImageChops.difference(rgb_img, bg).point(lambda p: 255 if p > 15 else 0)
                bbox = diff.getbbox()
                if bbox:
                    bw = bbox[2] - bbox[0]
                    bh = bbox[3] - bbox[1]
                    if (w - bw >= w * 0.05) or (h - bh >= h * 0.05):
                        cropped = img.crop(bbox)
                        cw, ch = cropped.size
                        if cw > ch * 1.08:
                            offset = (cw - ch) // 2
                            best_cropped = cropped.crop((offset, 0, offset + ch, ch))
                        elif ch > cw * 1.08:
                            offset = (ch - cw) // 2
                            best_cropped = cropped.crop((0, offset, cw, offset + cw))
                        else:
                            best_cropped = cropped
                        break

        if best_cropped is None:
            if w > h * 1.08:
                offset = (w - h) // 2
                best_cropped = img.crop((offset, 0, offset + h, h))
            elif h > w * 1.08:
                offset = (h - w) // 2
                best_cropped = img.crop((0, offset, w, offset + w))
            else:
                best_cropped = img

        out = io.BytesIO()
        if best_cropped.mode in ("RGBA", "LA", "P"):
            best_cropped.save(out, format="PNG")
            return out.getvalue(), "image/png"
        best_cropped.save(out, format="JPEG", quality=95)
        return out.getvalue(), "image/jpeg"
    except Exception as e:
        print(f"[CoverProcess Error] {e}")
    return img_data, "image/jpeg"


def extract_cover_art(full_path):
    raw_data, mime = None, None
    try:
        mut = runtime_state.mutagen
        if mut is not None:
            audio = mut.File(full_path)
            if audio is not None and audio.tags:
                if hasattr(audio.tags, "getall"):
                    apics = audio.tags.getall("APIC")
                    if apics:
                        raw_data, mime = apics[0].data, apics[0].mime or "image/jpeg"
                if not raw_data:
                    for k, v in getattr(audio, "tags", {}).items():
                        if k.startswith("APIC"):
                            raw_data, mime = v.data, getattr(v, "mime", "image/jpeg") or "image/jpeg"
                            break
                if not raw_data and hasattr(audio, "pictures") and audio.pictures:
                    raw_data, mime = audio.pictures[0].data, audio.pictures[0].mime or "image/jpeg"
                if not raw_data and "covr" in audio.tags and audio.tags["covr"]:
                    covr = audio.tags["covr"][0]
                    mime = "image/png" if getattr(covr, "imageformat", None) == 14 else "image/jpeg"
                    raw_data = bytes(covr)
                if not raw_data and "metadata_block_picture" in audio.tags and runtime_state.Picture:
                    pic_data = base64.b64decode(audio.tags["metadata_block_picture"][0])
                    pic = runtime_state.Picture(pic_data)
                    raw_data, mime = pic.data, pic.mime or "image/jpeg"
    except Exception as e:
        print(f"[CoverArt Error] {e}")

    if not raw_data:
        dir_path = os.path.dirname(full_path)
        for img_name in ("cover.jpg", "cover.png", "folder.jpg", "folder.png", "album.jpg", "album.png"):
            candidate = os.path.join(dir_path, img_name)
            if os.path.isfile(candidate):
                mime = "image/png" if img_name.endswith(".png") else "image/jpeg"
                try:
                    with open(candidate, "rb") as f:
                        raw_data = f.read()
                        break
                except Exception:
                    pass

    if raw_data:
        return process_cover_image(raw_data)
    return None, None


@stream_bp.route("/api/cover/<path:filepath>")
@auth_utils.require_auth
def get_cover_art(filepath):
    safe = auth_utils._resolve_music_relpath(filepath)
    if safe.startswith("..") or safe.startswith("/") or os.path.isabs(safe):
        abort(403)

    music_dir = runtime_state.MUSIC_DIR
    full_path = os.path.join(music_dir, safe)
    if os.path.isdir(full_path):
        if not auth_utils.user_has_source_access(g.user, safe):
            abort(403)
        found = False
        for root, _, files in os.walk(full_path):
            for f in sorted(files):
                if f.lower().endswith(runtime_state.AUDIO_EXTS):
                    full_path = os.path.join(root, f)
                    found = True
                    break
            if found:
                break
    elif not os.path.isfile(full_path):
        conn = runtime_state.call_hook("get_db")
        try:
            v2_row = conn.execute(
                "SELECT id, owner, visibility FROM playlists WHERE id = ? OR (owner = ? AND title = ?)",
                (safe, g.user.get("username", "admin"), safe),
            ).fetchone()
            if v2_row:
                if (
                    v2_row["visibility"] == "private"
                    and g.user.get("role") != "admin"
                    and v2_row["owner"] != g.user.get("username", "admin")
                ):
                    abort(404)
                v2_tracks = conn.execute(
                    "SELECT track_path FROM playlist_tracks_v2 WHERE playlist_id = ? ORDER BY position ASC, id ASC",
                    (v2_row["id"],),
                ).fetchall()
                for trk in v2_tracks:
                    tp = trk["track_path"]
                    if auth_utils.user_can_access_track(g.user, tp):
                        full_path = os.path.join(music_dir, tp)
                        break
            else:
                row = conn.execute(
                    "SELECT track_path FROM playlist_tracks WHERE username = ? AND playlist_name = ? ORDER BY added_at DESC, id DESC LIMIT 1",
                    (g.user.get("username", "admin"), safe),
                ).fetchone()
                if row:
                    tp = row["track_path"]
                    if auth_utils.user_can_access_track(g.user, tp):
                        full_path = os.path.join(music_dir, tp)
        finally:
            conn.close()
    else:
        source_name = library_scanner.get_track_source(safe)
        if not auth_utils.user_has_source_access(g.user, source_name):
            abort(403)

    real_music_dir = os.path.realpath(music_dir)
    real_target = os.path.realpath(full_path)
    if not (real_target == real_music_dir or real_target.startswith(real_music_dir + os.sep)):
        abort(403)
    if not os.path.isfile(full_path):
        abort(404)

    data, mime = extract_cover_art(full_path)
    if not data:
        abort(404)

    return Response(
        data,
        mimetype=mime,
        headers={
            "Cache-Control": "public, max-age=604800, immutable",
            "Content-Length": str(len(data)),
        },
    )
