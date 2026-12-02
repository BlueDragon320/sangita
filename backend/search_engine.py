"""Sangita Unified Search Engine.

Implements:
- Indic/Kannada-safe NFD/NFC text normalization matching frontend/src/utils/searchEngine.js
- Exact 6-tier deterministic ranking & UTF-16 code-unit tie-breaking
- Multilingual Romanized transliteration folding (Hindi/Punjabi/Kannada/English variants)
- Bounded Levenshtein typo tolerance fallback
- SQLite FTS5 hybrid search + .lrc line-level timestamped lyrics matching
"""

import os
import re
import unicodedata
import urllib.parse

_LATIN_COMBINING_RE = re.compile(r"[\u0300-\u036f]")
_PUNCT_RE = re.compile(r"[-_.,!?\'\"()\[\]{}/\\:;]")
_WS_RE = re.compile(r"\s+")
_LRC_LINE_RE = re.compile(r"((?:\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\])+)(.*)")
_LRC_TS_RE = re.compile(r"\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]")
_FTS_TOKEN_RE = re.compile(r"[^\w]+", re.UNICODE)

_EQUIV_PLACES = {
    "bengaluru": "bangalore",
    "bangalore": "bangalore",
    "mysuru": "mysore",
    "mysore": "mysore",
    "mumbai": "bombay",
    "bombay": "bombay",
    "kolkata": "calcutta",
    "calcutta": "calcutta",
    "chennai": "madras",
    "madras": "madras",
    "pune": "poona",
    "poona": "poona",
    "varanasi": "banaras",
    "banaras": "banaras",
    "benares": "banaras",
}


def normalize_search_text(text):
    """Normalize text for search matching while preserving Indic vowel signs and viramas."""
    if text is None:
        return ""
    decomposed = unicodedata.normalize("NFD", str(text))
    stripped = _LATIN_COMBINING_RE.sub("", decomposed)
    recomposed = unicodedata.normalize("NFC", stripped)
    no_punct = _PUNCT_RE.sub(" ", recomposed)
    return _WS_RE.sub(" ", no_punct).strip().lower()


def tokenize_search_text(text):
    """Split normalized text into non-empty whitespace-delimited tokens."""
    norm = normalize_search_text(text)
    return [tok for tok in norm.split(" ") if tok] if norm else []


def fold_transliteration(text, strip_spaces=False):
    """Collapse common Indic-to-Latin Romanization variations into canonical phonetic form."""
    norm = normalize_search_text(text)
    if not norm:
        return ""
    tokens = []
    for tok in norm.split(" "):
        if not tok:
            continue
        mapped = _EQUIV_PLACES.get(tok, tok)
        # Apply phonetic folding rules sequentially
        f = mapped
        f = re.sub(r"iy([aeiou])", r"i\1", f)
        f = f.replace("aa", "a")
        f = f.replace("ee", "i")
        f = f.replace("ii", "i")
        f = f.replace("oo", "u")
        f = f.replace("uu", "u")
        f = f.replace("ph", "f")
        f = f.replace("kh", "k")
        f = f.replace("gh", "g")
        f = f.replace("sh", "s")
        f = f.replace("bh", "b")
        f = f.replace("dh", "d")
        f = f.replace("th", "t")
        f = f.replace("zh", "z")
        f = f.replace("w", "v")
        # Collapse double consonants produced by folding (e.g. 'ss' -> 's', 'kk' -> 'k')
        f = re.sub(r"([a-z])\1+", r"\1", f)
        tokens.append(f)
    if strip_spaces:
        return "".join(tokens)
    return " ".join(tokens)


def build_normalized_aliases(title="", artist="", album="", folder_name=""):
    """Generate transliterated, compound, and place-equivalent alias tokens for indexing."""
    aliases = []
    seen = set()

    def _add(val):
        val = (val or "").strip()
        if val and val not in seen:
            seen.add(val)
            aliases.append(val)

    for raw in (title, artist, album, folder_name):
        norm = normalize_search_text(raw)
        if not norm:
            continue
        _add(norm)
        folded = fold_transliteration(norm, strip_spaces=False)
        _add(folded)
        compact_norm = norm.replace(" ", "")
        if len(compact_norm) >= 3:
            _add(compact_norm)
        compact_folded = fold_transliteration(norm, strip_spaces=True)
        if len(compact_folded) >= 3:
            _add(compact_folded)
        for tok in norm.split(" "):
            if tok in _EQUIV_PLACES:
                _add(_EQUIV_PLACES[tok])
                for k, v in _EQUIV_PLACES.items():
                    if v == _EQUIV_PLACES[tok]:
                        _add(k)

    # Artist + Title compound
    if artist and title:
        combo = f"{normalize_search_text(artist)} {normalize_search_text(title)}".strip()
        _add(fold_transliteration(combo, strip_spaces=False))
        _add(fold_transliteration(combo, strip_spaces=True))

    return " ".join(aliases)


def match_ordered_tokens(query_tokens, target_tokens):
    """Check if query_tokens match target_tokens sequentially as prefixes."""
    if not query_tokens:
        return True
    if not target_tokens:
        return False
    target_idx = 0
    for q_tok in query_tokens:
        matched = False
        while target_idx < len(target_tokens):
            t_tok = target_tokens[target_idx]
            target_idx += 1
            if t_tok.startswith(q_tok):
                matched = True
                break
        if not matched:
            return False
    return True


def rank_match(query, primary_text, secondary_fields=None):
    """Evaluate 6-tier match rank for query against primary_text and secondary_fields.

    Mirrors frontend/src/utils/searchEngine.js exactly.
    """
    secondary_fields = secondary_fields or {}
    norm_query = normalize_search_text(query)
    if not norm_query:
        return {"tier": 0, "matchLength": 0}

    query_tokens = tokenize_search_text(norm_query)
    norm_primary = (
        secondary_fields["normPrimary"]
        if "normPrimary" in secondary_fields and secondary_fields["normPrimary"] is not None
        else normalize_search_text(primary_text)
    )
    primary_tokens = (
        secondary_fields["primaryTokens"]
        if "primaryTokens" in secondary_fields and secondary_fields["primaryTokens"] is not None
        else tokenize_search_text(norm_primary)
    )

    # Tier 1: Exact match on primary text
    if norm_primary and norm_primary == norm_query:
        return {"tier": 1, "matchLength": len(norm_primary)}

    # Tier 2: Word prefix match on primary text
    if norm_primary:
        if norm_primary.startswith(norm_query):
            return {"tier": 2, "matchLength": len(norm_primary)}
        if any(tok.startswith(norm_query) for tok in primary_tokens):
            return {"tier": 2, "matchLength": len(norm_primary)}

    # Tier 3: Ordered token match on primary text
    if len(query_tokens) > 1 and len(primary_tokens) >= len(query_tokens):
        if match_ordered_tokens(query_tokens, primary_tokens):
            return {"tier": 3, "matchLength": len(norm_primary)}

    # Tier 4: Contiguous substring match on primary text
    if norm_primary and norm_query in norm_primary:
        return {"tier": 4, "matchLength": len(norm_primary)}

    # Tier 5: Artist match
    artist_text = secondary_fields.get("artist") or ""
    norm_artist = (
        secondary_fields["normArtist"]
        if "normArtist" in secondary_fields and secondary_fields["normArtist"] is not None
        else normalize_search_text(artist_text)
    )
    artist_tokens = (
        secondary_fields["artistTokens"]
        if "artistTokens" in secondary_fields and secondary_fields["artistTokens"] is not None
        else tokenize_search_text(norm_artist)
    )

    if norm_artist:
        if (
            norm_artist == norm_query
            or norm_artist.startswith(norm_query)
            or any(t.startswith(norm_query) for t in artist_tokens)
        ):
            return {"tier": 5, "matchLength": len(norm_artist)}
        if norm_query in norm_artist:
            return {"tier": 5, "matchLength": len(norm_artist)}
        if len(query_tokens) > 1:
            combined_tokens = artist_tokens + primary_tokens
            combined_alt = primary_tokens + artist_tokens
            if match_ordered_tokens(query_tokens, combined_tokens) or match_ordered_tokens(
                query_tokens, combined_alt
            ):
                return {"tier": 5, "matchLength": len(norm_artist) + len(norm_primary)}

    # Tier 6: Other metadata
    other_fields = [
        f
        for f in (
            secondary_fields.get("album"),
            secondary_fields.get("description"),
            secondary_fields.get("curator"),
            secondary_fields.get("owner"),
            secondary_fields.get("folder"),
            secondary_fields.get("path"),
        )
        if f
    ]

    for field in other_fields:
        norm_field = normalize_search_text(field)
        if not norm_field:
            continue
        field_tokens = tokenize_search_text(norm_field)
        if (
            norm_field == norm_query
            or norm_field.startswith(norm_query)
            or any(t.startswith(norm_query) for t in field_tokens)
        ):
            return {"tier": 6, "matchLength": len(norm_field)}
        if norm_query in norm_field:
            return {"tier": 6, "matchLength": len(norm_field)}
        if len(query_tokens) > 1 and match_ordered_tokens(query_tokens, field_tokens):
            return {"tier": 6, "matchLength": len(norm_field)}

    # Multi-field token match
    if query_tokens:
        all_tokens = list(primary_tokens) + list(artist_tokens)
        for f in other_fields:
            all_tokens.extend(tokenize_search_text(f))
        if all(
            any(t_tok.startswith(q_tok) or q_tok in t_tok for t_tok in all_tokens)
            for q_tok in query_tokens
        ):
            return {"tier": 6, "matchLength": len(norm_primary)}

    return None


def _utf16_key(s):
    """Return UTF-16-BE bytes for exact JS UTF-16 code-unit lexicographical ordering."""
    return (s or "").encode("utf-16-be", errors="surrogatepass")


def compare_search_results(a, b, norm_query=""):
    """Comparator matching compareSearchResults in frontend/src/utils/searchEngine.js."""
    t_a = a.get("matchTier", 99)
    t_b = b.get("matchTier", 99)
    if t_a != t_b:
        return -1 if t_a < t_b else 1

    q_len = len(norm_query) if norm_query else 0
    norm_a = normalize_search_text(a.get("matchTitle", ""))
    norm_b = normalize_search_text(b.get("matchTitle", ""))
    a_dist = abs(len(norm_a) - q_len)
    b_dist = abs(len(norm_b) - q_len)
    if a_dist != b_dist:
        return -1 if a_dist < b_dist else 1

    if norm_a != norm_b:
        ka, kb = _utf16_key(norm_a), _utf16_key(norm_b)
        return -1 if ka < kb else 1

    id_a = str(a.get("matchId") or "")
    id_b = str(b.get("matchId") or "")
    if id_a != id_b:
        ka, kb = _utf16_key(id_a), _utf16_key(id_b)
        return -1 if ka < kb else 1

    return 0


def sort_search_results(items, norm_query=""):
    """Sort list of search result dicts deterministically using compare_search_results."""
    from functools import cmp_to_key

    return sorted(items, key=cmp_to_key(lambda a, b: compare_search_results(a, b, norm_query)))


def bounded_levenshtein(s1, s2, max_dist):
    """Compute Levenshtein edit distance bounded by max_dist. Returns max_dist + 1 if exceeded."""
    if s1 == s2:
        return 0
    len1, len2 = len(s1), len(s2)
    if abs(len1 - len2) > max_dist:
        return max_dist + 1
    if len1 == 0:
        return len2 if len2 <= max_dist else max_dist + 1
    if len2 == 0:
        return len1 if len1 <= max_dist else max_dist + 1

    if len1 > len2:
        s1, s2 = s2, s1
        len1, len2 = len2, len1

    prev = list(range(len1 + 1))
    for i in range(1, len2 + 1):
        curr = [i] + [max_dist + 1] * len1
        j_start = max(1, i - max_dist)
        j_end = min(len1, i + max_dist)
        ch2 = s2[i - 1]
        row_min = curr[0]
        for j in range(j_start, j_end + 1):
            cost = 0 if s1[j - 1] == ch2 else 1
            val = min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost)
            curr[j] = val
            if val < row_min:
                row_min = val
        if row_min > max_dist:
            return max_dist + 1
        prev = curr
    return prev[len1] if prev[len1] <= max_dist else max_dist + 1


def parse_lrc_content(raw_lrc):
    """Parse .lrc content into (lines, plain_text).

    lines is a list of tuples: (line_idx, start_ms, line_text) sorted by start_ms.
    """
    if not raw_lrc:
        return [], ""
    parsed = []
    for raw_line in str(raw_lrc).splitlines():
        line = raw_line.strip()
        if not line:
            continue
        m = _LRC_LINE_RE.match(line)
        if m:
            ts_block, text = m.group(1), m.group(2).strip()
            if not text:
                continue
            for tm in _LRC_TS_RE.finditer(ts_block):
                mins = int(tm.group(1))
                secs = int(tm.group(2))
                frac = tm.group(3) or "0"
                if len(frac) == 1:
                    ms = int(frac) * 100
                elif len(frac) == 2:
                    ms = int(frac) * 10
                else:
                    ms = int(frac[:3])
                start_ms = (mins * 60 + secs) * 1000 + ms
                parsed.append((start_ms, text))
        else:
            # Skip LRC metadata headers like [ti:...], [ar:...], [al:...], [by:...]
            if re.match(r"^\[[a-zA-Z]{1,4}:.*\]$", line):
                continue
            parsed.append((0, line))

    parsed.sort(key=lambda x: x[0])
    lines = [(idx, start_ms, text) for idx, (start_ms, text) in enumerate(parsed)]
    plain_text = "\n".join(text for _, _, text in lines)
    return lines, plain_text


def _build_fts_match_expr(tokens, prefix=True):
    """Build safe SQLite FTS5 MATCH expression from tokens."""
    safe_terms = []
    for tok in tokens:
        cleaned = _FTS_TOKEN_RE.sub("", tok).strip()
        if not cleaned:
            continue
        if prefix:
            safe_terms.append(f'"{cleaned}"*')
        else:
            safe_terms.append(f'"{cleaned}"')
    return " AND ".join(safe_terms)


def _match_transliterated_or_fuzzy(query, title, artist, album, folder_name, allow_fuzzy=False):
    """Fallback matcher using transliteration folding and bounded Levenshtein distance."""
    folded_q = fold_transliteration(query, strip_spaces=False)
    compact_q = fold_transliteration(query, strip_spaces=True)
    if not folded_q:
        return None

    # 1. Transliteration-folded 6-tier check
    folded_fields = {
        "artist": fold_transliteration(artist),
        "album": fold_transliteration(album),
        "folder": fold_transliteration(folder_name),
    }
    folded_title = fold_transliteration(title)
    res = rank_match(folded_q, folded_title, folded_fields)
    if res is not None:
        # Downgrade exact/prefix folded matches slightly below literal matches
        return {"tier": max(4, res["tier"]), "matchLength": res["matchLength"], "fuzzy": False}

    # Check space-stripped compound variant (e.g. 'tumhiho' vs 'tum hi ho')
    if compact_q and len(compact_q) >= 4:
        for idx, cand in enumerate(
            (
                fold_transliteration(title, strip_spaces=True),
                fold_transliteration(artist, strip_spaces=True),
                fold_transliteration(f"{artist} {title}", strip_spaces=True),
            )
        ):
            if cand and (compact_q == cand or compact_q in cand or cand.startswith(compact_q)):
                return {"tier": 4 if idx == 0 else 5, "matchLength": len(cand), "fuzzy": False}

    # 2. Bounded Levenshtein fallback for queries >= 4 chars
    if allow_fuzzy:
        norm_q = normalize_search_text(query)
        q_len = len(norm_q)
        if q_len >= 4:
            max_dist = 1 if q_len <= 6 else 2
            q_tokens = tokenize_search_text(norm_q)
            cand_strings = []
            norm_title = normalize_search_text(title)
            norm_artist = normalize_search_text(artist)
            if norm_title:
                cand_strings.append((norm_title, 4))
                for tok in norm_title.split(" "):
                    if tok:
                        cand_strings.append((tok, 4))
            if norm_artist:
                cand_strings.append((norm_artist, 5))
                for tok in norm_artist.split(" "):
                    if tok:
                        cand_strings.append((tok, 5))

            for cand, tier in cand_strings:
                if bounded_levenshtein(norm_q, cand, max_dist) <= max_dist:
                    return {"tier": tier + 1 if tier < 6 else 6, "matchLength": len(cand), "fuzzy": True}
            if len(q_tokens) > 1 and norm_title:
                title_words = norm_title.split(" ") + norm_artist.split(" ")
                all_close = True
                for qt in q_tokens:
                    if len(qt) < 3:
                        if not any(w.startswith(qt) for w in title_words):
                            all_close = False
                            break
                    else:
                        md = 1 if len(qt) <= 6 else 2
                        if not any(bounded_levenshtein(qt, w, md) <= md for w in title_words if w):
                            all_close = False
                            break
                if all_close:
                    return {"tier": 6, "matchLength": len(norm_title), "fuzzy": True}

    return None


def _make_snippet(line_text, norm_query):
    if not line_text:
        return ""
    if not norm_query:
        return line_text[:120]
    lower = line_text.lower()
    idx = lower.find(norm_query)
    if idx < 0:
        tokens = tokenize_search_text(norm_query)
        for tok in tokens:
            idx = lower.find(tok)
            if idx >= 0:
                break
    if idx < 0:
        return line_text[:120]
    start = max(0, idx - 30)
    end = min(len(line_text), idx + len(norm_query) + 60)
    prefix = "..." if start > 0 else ""
    suffix = "..." if end < len(line_text) else ""
    return f"{prefix}{line_text[start:end]}{suffix}"


def _log_search_event(conn, username, query, normalized_query, result_count, client_app="web"):
    try:
        cur = conn.execute(
            """
            INSERT INTO search_events (username, query, normalized_query, result_count, client_app)
            VALUES (?, ?, ?, ?, ?)
            """,
            (username, query, normalized_query, int(result_count), client_app or "web"),
        )
        conn.commit()
        return cur.lastrowid
    except Exception:
        return None


def search_catalog(
    conn,
    user,
    query,
    user_can_access_track_fn,
    user_has_source_access_fn,
    user_has_playlist_access_fn,
    *,
    types=None,
    artist_filter="",
    format_filter="",
    has_lyrics_filter=None,
    unplayed_filter=None,
    favorites_filter=None,
    sort_by="relevance",
    limit=30,
    offset=0,
    client_app="web",
    log_event=True,
):
    """Run hybrid FTS5 + 6-tier ranking + transliteration + bounded fuzzy + lyrics search."""
    raw_query = (query or "").strip()
    norm_query = normalize_search_text(raw_query)
    username = (user or {}).get("username", "admin")
    is_admin = (user or {}).get("role") == "admin"

    allowed_types = set(types) if types else {"track", "artist", "playlist", "lyrics"}
    fmt_norm = (format_filter or "").strip().lower().lstrip(".")
    artist_filter_raw = (artist_filter or "").strip()
    artist_filter_norm = artist_filter_raw.lower()
    artist_resolved_name = ""
    artist_mapped_folders = set()
    if artist_filter_raw:
        try:
            art_row = conn.execute(
                "SELECT id, name FROM artists WHERE CAST(id AS TEXT) = ? OR LOWER(name) = LOWER(?)",
                (artist_filter_raw, artist_filter_raw),
            ).fetchone()
            if art_row:
                artist_resolved_name = (art_row["name"] or "").strip().lower()
                sf_rows = conn.execute(
                    """
                    SELECT folder_name FROM source_folders
                    WHERE classification = 'artist'
                      AND (mapped_artist_id = ? OR mapped_artist_name = ? OR artist_id = ? OR display_name = ?)
                    """,
                    (art_row["id"], art_row["name"], str(art_row["id"]), art_row["name"]),
                ).fetchall()
                artist_mapped_folders = {
                    (r["folder_name"] or "").strip().lower() for r in sf_rows if r["folder_name"]
                }
        except Exception:
            pass

    def _matches_artist_filter(t_artist_str, t_folder_str, art_id_val=None):
        if not artist_filter_norm:
            return True
        if art_id_val is not None and str(art_id_val).lower() == artist_filter_norm:
            return True
        a_low = (t_artist_str or "").lower()
        f_low = (t_folder_str or "").lower()
        if artist_filter_norm in a_low or (f_low and artist_filter_norm == f_low):
            return True
        if artist_resolved_name and (
            artist_resolved_name in a_low or (f_low and artist_resolved_name == f_low)
        ):
            return True
        if f_low and f_low in artist_mapped_folders:
            return True
        return False

    # Load user's favorites, play counts, and recent timestamps
    fav_set = set()
    play_counts = {}
    last_played_map = {}
    try:
        for r in conn.execute(
            "SELECT track_path FROM playlist_tracks WHERE username = ? AND playlist_name = 'Favorites'",
            (username,),
        ).fetchall():
            fav_set.add(os.path.normpath(r["track_path"]).replace("\\", "/"))
    except Exception:
        pass

    try:
        for r in conn.execute(
            "SELECT track_id, SUM(play_count) as plays FROM user_track_totals WHERE username = ? GROUP BY track_id",
            (username,),
        ).fetchall():
            play_counts[os.path.normpath(r["track_id"]).replace("\\", "/")] = int(r["plays"] or 0)
    except Exception:
        pass

    try:
        for r in conn.execute(
            "SELECT track_id, MAX(timestamp) as last_ts FROM play_events WHERE username = ? GROUP BY track_id",
            (username,),
        ).fetchall():
            last_played_map[os.path.normpath(r["track_id"]).replace("\\", "/")] = r["last_ts"]
    except Exception:
        pass

    # Candidate fetching via FTS5 (when query is non-empty)
    fts_track_ids = []
    fts_artist_ids = []
    fts_playlist_ids = []

    if norm_query:
        tokens = tokenize_search_text(norm_query)
        folded_tokens = tokenize_search_text(fold_transliteration(norm_query))
        expr_lit = _build_fts_match_expr(tokens, prefix=True)
        expr_fold = _build_fts_match_expr(folded_tokens, prefix=True)

        seen_fts = set()
        for expr in (expr_lit, expr_fold):
            if not expr:
                continue
            try:
                rows = conn.execute(
                    """
                    SELECT entity_type, entity_id,
                           bm25(search_index_fts, 10.0, 6.0, 3.0, 2.0, 4.0, 1.5) as score
                    FROM search_index_fts
                    WHERE search_index_fts MATCH ?
                    ORDER BY score ASC
                    LIMIT 250
                    """,
                    (expr,),
                ).fetchall()
                for r in rows:
                    key = (r["entity_type"], r["entity_id"])
                    if key in seen_fts:
                        continue
                    seen_fts.add(key)
                    if r["entity_type"] == "track":
                        fts_track_ids.append(r["entity_id"])
                    elif r["entity_type"] == "artist":
                        fts_artist_ids.append(r["entity_id"])
                    elif r["entity_type"] == "playlist":
                        fts_playlist_ids.append(r["entity_id"])
            except Exception:
                pass

    # ---------------- TRACKS ----------------
    tracks_out = []
    if "track" in allowed_types:
        all_tc_rows = conn.execute(
            """
            SELECT path, duration, title, artist, album, folder_name, format, file_size, bitrate, has_lyrics
            FROM track_cache
            """
        ).fetchall()
        tc_by_path = {
            os.path.normpath(r["path"]).replace("\\", "/"): r for r in all_tc_rows
        }

        # Start with FTS candidates if query non-empty; expand to full cache if < 5 hits
        if norm_query and len(fts_track_ids) >= 5 and not (artist_filter_norm or fmt_norm or has_lyrics_filter is not None or unplayed_filter is not None or favorites_filter is not None):
            candidate_rows = [tc_by_path[p] for p in fts_track_ids if p in tc_by_path]
        else:
            candidate_rows = list(tc_by_path.values())

        seen_paths = set()
        scored_tracks = []
        allow_fuzzy = bool(norm_query and len(norm_query) >= 4 and len(fts_track_ids) < 5)

        def _evaluate_track_row(r, allow_fuzzy_pass=False):
            canon = os.path.normpath(r["path"]).replace("\\", "/")
            if canon in seen_paths:
                return None
            if not user_can_access_track_fn(user, canon):
                return None
            t_format = (r["format"] or os.path.splitext(canon)[1].lstrip(".")).lower()
            t_artist = r["artist"] or ""
            t_title = r["title"] or os.path.splitext(os.path.basename(canon))[0]
            t_album = r["album"] or ""
            t_folder = r["folder_name"] or ""
            t_has_lyrics = bool(r["has_lyrics"])
            t_plays = play_counts.get(canon, 0)
            t_fav = canon in fav_set

            if fmt_norm and t_format != fmt_norm:
                return None
            if not _matches_artist_filter(t_artist, t_folder):
                return None
            if has_lyrics_filter is True and not t_has_lyrics:
                return None
            if has_lyrics_filter is False and t_has_lyrics:
                return None
            if unplayed_filter is True and t_plays > 0:
                return None
            if favorites_filter is True and not t_fav:
                return None

            if not norm_query:
                match_info = {"tier": 0, "matchLength": 0}
            else:
                match_info = rank_match(
                    raw_query,
                    t_title,
                    {
                        "artist": t_artist,
                        "album": t_album,
                        "folder": t_folder,
                        "path": canon,
                    },
                )
                if match_info is None:
                    match_info = _match_transliterated_or_fuzzy(
                        raw_query,
                        t_title,
                        t_artist,
                        t_album,
                        t_folder,
                        allow_fuzzy=allow_fuzzy_pass,
                    )
                if match_info is None:
                    return None

            seen_paths.add(canon)
            return {
                "type": "track",
                "id": canon,
                "path": canon,
                "track_path": canon,
                "title": t_title,
                "artist": t_artist or "Unknown Artist",
                "album": t_album,
                "folder_name": t_folder,
                "playlist": t_folder or "Library",
                "source": t_folder or "Library",
                "duration": r["duration"],
                "format": t_format,
                "file_size": r["file_size"] or 0,
                "bitrate": r["bitrate"] or 0,
                "has_lyrics": t_has_lyrics,
                "is_favorite": t_fav,
                "plays": t_plays,
                "play_count": t_plays,
                "last_played": last_played_map.get(canon, ""),
                "matchTier": match_info["tier"],
                "matchTitle": t_title,
                "matchId": canon,
            }

        for r in candidate_rows:
            item = _evaluate_track_row(r, allow_fuzzy_pass=allow_fuzzy)
            if item is not None:
                scored_tracks.append(item)

        # If FTS returned >= 5 hits globally, but filters or permissions pruned below 5, check full cache
        if norm_query and len(scored_tracks) < 5 and len(candidate_rows) < len(tc_by_path):
            allow_fuzzy_full = len(norm_query) >= 4
            for r in tc_by_path.values():
                item = _evaluate_track_row(r, allow_fuzzy_pass=allow_fuzzy_full)
                if item is not None:
                    scored_tracks.append(item)

        if sort_by == "plays":
            scored_tracks.sort(key=lambda x: (-x["plays"], x["matchTier"], x["title"].lower()))
        elif sort_by == "recent":
            scored_tracks.sort(key=lambda x: (x["last_played"] or "", -x["matchTier"]), reverse=True)
        elif sort_by == "duration":
            scored_tracks.sort(key=lambda x: (-(x["duration"] or 0), x["matchTier"], x["title"].lower()))
        else:
            scored_tracks = sort_search_results(scored_tracks, norm_query)

        tracks_out = scored_tracks

    # ---------------- ARTISTS ----------------
    artists_out = []
    if "artist" in allowed_types:
        art_rows = conn.execute(
            """
            SELECT a.id, a.name, a.bio, a.image_url,
                   GROUP_CONCAT(DISTINCT sf.folder_name) as folders
            FROM artists a
            LEFT JOIN source_folders sf
              ON sf.classification = 'artist'
             AND (sf.mapped_artist_id = a.id OR sf.mapped_artist_name = a.name OR sf.artist_id = CAST(a.id AS TEXT) OR sf.display_name = a.name)
            GROUP BY a.id
            """
        ).fetchall()

        folder_track_counts = {
            r["folder_name"]: r["cnt"]
            for r in conn.execute(
                "SELECT folder_name, COUNT(*) as cnt FROM track_cache GROUP BY folder_name"
            ).fetchall()
        }
        folder_first_track = {
            r["folder_name"]: r["first_path"]
            for r in conn.execute(
                "SELECT folder_name, MIN(path) as first_path FROM track_cache GROUP BY folder_name"
            ).fetchall()
        }

        scored_artists = []
        allow_fuzzy_art = bool(norm_query and len(norm_query) >= 4 and len(fts_artist_ids) < 5)
        for art in art_rows:
            folders = [f for f in (art["folders"] or "").split(",") if f]
            accessible_folders = [f for f in folders if is_admin or user_has_source_access_fn(user, f)]
            track_cnt = sum(folder_track_counts.get(f, 0) for f in accessible_folders)
            if not is_admin and track_cnt == 0:
                continue

            if not _matches_artist_filter(art["name"], "", art_id_val=art["id"]):
                continue

            if not norm_query:
                m_info = {"tier": 0, "matchLength": 0}
            else:
                m_info = rank_match(raw_query, art["name"], {"description": art["bio"] or ""})
                if m_info is None:
                    m_info = _match_transliterated_or_fuzzy(
                        raw_query, art["name"], "", "", "", allow_fuzzy=allow_fuzzy_art
                    )
                if m_info is None:
                    continue

            img = art["image_url"]
            if not img and accessible_folders:
                first_p = folder_first_track.get(accessible_folders[0])
                if first_p:
                    img = f"/api/cover/{urllib.parse.quote(first_p)}"

            scored_artists.append({
                "type": "artist",
                "id": str(art["id"]),
                "name": art["name"],
                "bio": art["bio"] or "",
                "image_url": img,
                "track_count": track_cnt,
                "matchTier": m_info["tier"],
                "matchTitle": art["name"],
                "matchId": str(art["id"]),
            })

        artists_out = sort_search_results(scored_artists, norm_query)

    # ---------------- PLAYLISTS ----------------
    playlists_out = []
    if "playlist" in allowed_types:
        pl_rows = conn.execute(
            """
            SELECT p.*, sf.folder_name as source_folder_name
            FROM playlists p
            LEFT JOIN source_folders sf ON p.source_folder_id = sf.id
            """
        ).fetchall()

        folder_counts_pl = {
            r["folder_name"]: int(r["cnt"] or 0)
            for r in conn.execute(
                "SELECT folder_name, COUNT(*) as cnt FROM track_cache GROUP BY folder_name"
            ).fetchall()
        }
        custom_pl_tracks_map = {}
        for r in conn.execute(
            "SELECT playlist_id, track_path FROM playlist_tracks_v2"
        ).fetchall():
            custom_pl_tracks_map.setdefault(r["playlist_id"], []).append(r["track_path"])

        scored_playlists = []
        allow_fuzzy_pl = bool(norm_query and len(norm_query) >= 4 and len(fts_playlist_ids) < 5)
        for pl in pl_rows:
            if not user_has_playlist_access_fn(conn, user, pl):
                continue
            if not norm_query:
                m_info = {"tier": 0, "matchLength": 0}
            else:
                m_info = rank_match(
                    raw_query,
                    pl["title"],
                    {"description": pl["description"] or "", "owner": pl["owner"]},
                )
                if m_info is None:
                    m_info = _match_transliterated_or_fuzzy(
                        raw_query, pl["title"], "", "", pl["owner"] or "", allow_fuzzy=allow_fuzzy_pl
                    )
                if m_info is None:
                    continue

            is_folder_pl = bool(pl["is_folder_playlist"])
            if is_folder_pl:
                sf_name = pl["source_folder_name"] or pl["title"]
                pl_track_count = folder_counts_pl.get(sf_name, 0)
            else:
                trks_list = custom_pl_tracks_map.get(pl["id"], [])
                if is_admin or pl["owner"] == username:
                    pl_track_count = len(trks_list)
                else:
                    pl_track_count = sum(1 for tp in trks_list if user_can_access_track_fn(user, tp))

            scored_playlists.append({
                "type": "playlist",
                "id": pl["id"],
                "title": pl["title"],
                "description": pl["description"] or "",
                "owner": pl["owner"],
                "visibility": pl["visibility"],
                "is_folder_playlist": is_folder_pl,
                "track_count": pl_track_count,
                "matchTier": m_info["tier"],
                "matchTitle": pl["title"],
                "matchId": str(pl["id"]),
            })

        playlists_out = sort_search_results(scored_playlists, norm_query)

    # ---------------- LYRICS ----------------
    lyrics_out = []
    if "lyrics" in allowed_types and norm_query:
        # Match against track_lyrics_lines for exact timestamped line matches
        tokens = tokenize_search_text(norm_query)
        like_clauses = []
        like_params = []
        for tok in tokens[:5]:
            like_clauses.append("LOWER(tll.line_text) LIKE ?")
            like_params.append(f"%{tok}%")

        if like_clauses:
            where_sql = " AND ".join(like_clauses)
            lyric_rows = conn.execute(
                f"""
                SELECT tll.track_path, tll.line_idx, tll.start_ms, tll.line_text,
                       tc.title, tc.artist, tc.folder_name, tc.format
                FROM track_lyrics_lines tll
                JOIN track_cache tc ON tc.path = tll.track_path
                WHERE {where_sql}
                ORDER BY tll.track_path ASC, tll.start_ms ASC
                LIMIT 200
                """,
                like_params,
            ).fetchall()

            seen_lyric_tracks = set()
            for r in lyric_rows:
                canon = os.path.normpath(r["track_path"]).replace("\\", "/")
                if not user_can_access_track_fn(user, canon):
                    continue
                if fmt_norm and (r["format"] or "").lower() != fmt_norm:
                    continue
                if not _matches_artist_filter(r["artist"] or "", r["folder_name"] or ""):
                    continue
                if favorites_filter is True and canon not in fav_set:
                    continue
                if unplayed_filter is True and play_counts.get(canon, 0) > 0:
                    continue
                # Keep best (first) matching line per track to avoid duplicate track spam
                if canon in seen_lyric_tracks:
                    continue
                seen_lyric_tracks.add(canon)
                line_text = r["line_text"]
                lyrics_out.append({
                    "type": "lyrics",
                    "track_id": canon,
                    "track_path": canon,
                    "title": r["title"] or os.path.splitext(os.path.basename(canon))[0],
                    "artist": r["artist"] or "Unknown Artist",
                    "playlist": r["folder_name"] or "Library",
                    "snippet": _make_snippet(line_text, norm_query),
                    "start_ms": int(r["start_ms"] or 0),
                    "line_text": line_text,
                    "matchTier": 6,
                    "matchTitle": r["title"] or canon,
                    "matchId": f"{canon}:{r['line_idx']}",
                })

    # Pagination
    sliced_tracks = tracks_out[offset : offset + limit]
    sliced_artists = artists_out[offset : offset + limit]
    sliced_playlists = playlists_out[offset : offset + limit]
    sliced_lyrics = lyrics_out[offset : offset + limit]

    # Top result selection across entity types
    candidates_top = []
    if sliced_tracks:
        candidates_top.append(sliced_tracks[0])
    if sliced_artists:
        candidates_top.append(sliced_artists[0])
    if sliced_playlists:
        candidates_top.append(sliced_playlists[0])
    if candidates_top:
        candidates_top = sort_search_results(candidates_top, norm_query)
        top_result = candidates_top[0]
    elif sliced_lyrics:
        top_result = sliced_lyrics[0]
    else:
        top_result = None

    total_count = len(tracks_out) + len(artists_out) + len(playlists_out) + len(lyrics_out)

    # Strip internal tie-breaker keys cleanly or keep clean fields
    for coll in (sliced_tracks, sliced_artists, sliced_playlists, sliced_lyrics):
        for item in coll:
            item.pop("matchTitle", None)
            item.pop("matchId", None)

    search_event_id = None
    if log_event and raw_query:
        search_event_id = _log_search_event(
            conn, username, raw_query, norm_query, total_count, client_app=client_app
        )

    return {
        "query": raw_query,
        "normalized_query": norm_query,
        "total": total_count,
        "top_result": top_result,
        "tracks": sliced_tracks,
        "artists": sliced_artists,
        "playlists": sliced_playlists,
        "lyrics": sliced_lyrics,
        "search_event_id": search_event_id,
    }


def suggest_catalog(
    conn,
    user,
    query,
    user_can_access_track_fn,
    user_has_source_access_fn,
    user_has_playlist_access_fn,
    limit=8,
):
    """Lightweight prefix autocomplete across tracks, artists, and playlists (top 5-8)."""
    res = search_catalog(
        conn,
        user,
        query,
        user_can_access_track_fn,
        user_has_source_access_fn,
        user_has_playlist_access_fn,
        types=("track", "artist", "playlist"),
        limit=limit,
        offset=0,
        log_event=False,
    )
    suggestions = []
    seen = set()

    for art in res["artists"][:3]:
        key = ("artist", art["id"])
        if key not in seen:
            seen.add(key)
            suggestions.append({
                "type": "artist",
                "id": art["id"],
                "text": art["name"],
                "subtitle": f"{art['track_count']} tracks",
            })

    for pl in res["playlists"][:2]:
        key = ("playlist", pl["id"])
        if key not in seen:
            seen.add(key)
            suggestions.append({
                "type": "playlist",
                "id": pl["id"],
                "text": pl["title"],
                "subtitle": f"Playlist · {pl['owner']}",
            })

    for trk in res["tracks"]:
        if len(suggestions) >= limit:
            break
        key = ("track", trk["id"])
        if key not in seen:
            seen.add(key)
            suggestions.append({
                "type": "track",
                "id": trk["id"],
                "text": trk["title"],
                "subtitle": trk["artist"],
            })

    return {
        "query": (query or "").strip(),
        "suggestions": suggestions[:limit],
    }
