#!/usr/bin/env bash
# Automated end-to-end verification of backup and restore scripts.
# Covers happy path restore into empty dir, active WAL writes, missing source DB,
# corrupt source DB, no-CLI (Python fallback) path, and zero artifact leakage on failure.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WORKSPACE_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

TEST_ROOT=$(mktemp -d -t sangita_test_bkp_XXXXXX)
trap 'rm -rf "${TEST_ROOT}"' EXIT

SRC_ENV="${TEST_ROOT}/source_env"
RESTORE_ENV="${TEST_ROOT}/restore_env"
BACKUP_STORE="${TEST_ROOT}/backups"

mkdir -p "${SRC_ENV}/data" "${SRC_ENV}/music" "${RESTORE_ENV}" "${BACKUP_STORE}"

echo "============================================================"
echo "1. Creating mock source environment in ${SRC_ENV}..."
echo "============================================================"
# Create test secret key
echo "super_secret_test_key_32_bytes_long_here" > "${SRC_ENV}/data/.secret_key"
chmod 600 "${SRC_ENV}/data/.secret_key"

# Create mock users.json
cat > "${SRC_ENV}/data/users.json" << 'EOF'
{
  "testuser": {
    "username": "testuser",
    "password_hash": "dummyhash",
    "role": "user",
    "rules": {"allowed_playlists": ["*"]}
  }
}
EOF

# Create mock SQLite database with WAL mode and test records
sqlite3 "${SRC_ENV}/data/stats.db" << 'EOF'
PRAGMA journal_mode=wal;
CREATE TABLE user_totals (username TEXT PRIMARY KEY, total_seconds INTEGER, total_bytes INTEGER);
INSERT INTO user_totals VALUES ('testuser', 12345, 987654);
CREATE TABLE playlists (id TEXT PRIMARY KEY, name TEXT);
INSERT INTO playlists VALUES ('pl-1', 'Road Trip Classics');
EOF

# Add a mock track
echo "ID3_dummy_audio_bytes" > "${SRC_ENV}/music/test_song.mp3"

echo "============================================================"
echo "2. Running happy path backup and restore into empty directory..."
echo "============================================================"
"${WORKSPACE_ROOT}/scripts/backup.sh" \
    --data-dir "${SRC_ENV}/data" \
    --music-dir "${SRC_ENV}/music" \
    --output-dir "${BACKUP_STORE}"

BACKUP_ARCHIVE=$(find "${BACKUP_STORE}" -name "*.tar.gz" | head -n 1)
if [[ -z "${BACKUP_ARCHIVE}" || ! -f "${BACKUP_ARCHIVE}" ]]; then
    echo "ERROR: Backup archive was not created." >&2
    exit 1
fi
echo "Backup archive created: ${BACKUP_ARCHIVE}"

# Verify no hidden staging directories were left behind in destination root
STAGE_LEFTOVERS=$(find "${BACKUP_STORE}" -maxdepth 1 -name ".stage_*" -o -name ".sangita_stage_*" | wc -l)
if [[ "${STAGE_LEFTOVERS}" -ne 0 ]]; then
    echo "ERROR: Staging directory left behind in ${BACKUP_STORE} on success!" >&2
    exit 1
fi

echo "Running restore dry-run..."
"${WORKSPACE_ROOT}/scripts/restore.sh" \
    --backup "${BACKUP_ARCHIVE}" \
    --target "${RESTORE_ENV}" \
    --dry-run

echo "Running full restore into empty target ${RESTORE_ENV}..."
"${WORKSPACE_ROOT}/scripts/restore.sh" \
    --backup "${BACKUP_ARCHIVE}" \
    --target "${RESTORE_ENV}"

# Verify restored data
if [[ ! -f "${RESTORE_ENV}/data/.secret_key" ]]; then
    echo "ERROR: .secret_key not restored!" >&2
    exit 1
fi
SECRET_PERMS=$(stat -c "%a" "${RESTORE_ENV}/data/.secret_key")
if [[ "${SECRET_PERMS}" != "600" ]]; then
    echo "ERROR: .secret_key permissions are ${SECRET_PERMS}, expected 600!" >&2
    exit 1
fi

if ! grep -q '"testuser"' "${RESTORE_ENV}/data/users.json"; then
    echo "ERROR: users.json testuser missing!" >&2
    exit 1
fi

# Verify listening record in user_totals
RECORD_COUNT=$(sqlite3 "${RESTORE_ENV}/data/stats.db" "SELECT count(*) FROM user_totals WHERE username='testuser';")
if [[ "${RECORD_COUNT}" -ne 1 ]]; then
    echo "ERROR: Database record count for user_totals is ${RECORD_COUNT}, expected 1!" >&2
    exit 1
fi

# Verify playlist record in playlists
PLAYLIST_NAME=$(sqlite3 "${RESTORE_ENV}/data/stats.db" "SELECT name FROM playlists WHERE id='pl-1';")
if [[ "${PLAYLIST_NAME}" != "Road Trip Classics" ]]; then
    echo "ERROR: Restored playlist name is '${PLAYLIST_NAME}', expected 'Road Trip Classics'!" >&2
    exit 1
fi

if [[ ! -f "${RESTORE_ENV}/music/test_song.mp3" ]]; then
    echo "ERROR: Music file was not restored!" >&2
    exit 1
fi
echo "Happy path verification succeeded!"

echo "============================================================"
echo "3. Testing backup during active WAL writes..."
echo "============================================================"
WAL_BACKUP_STORE="${TEST_ROOT}/backups_wal"
RESTORE_WAL_ENV="${TEST_ROOT}/restore_wal_env"
mkdir -p "${WAL_BACKUP_STORE}" "${RESTORE_WAL_ENV}"

# Start concurrent WAL writer
(
    for i in $(seq 1 40); do
        sqlite3 "${SRC_ENV}/data/stats.db" "INSERT OR REPLACE INTO user_totals VALUES ('wal_user_${i}', ${i}, ${i}*1000);" 2>/dev/null || true
        sleep 0.03
    done
) &
WAL_WRITER_PID=$!

"${WORKSPACE_ROOT}/scripts/backup.sh" \
    --data-dir "${SRC_ENV}/data" \
    --music-dir "${SRC_ENV}/music" \
    --output-dir "${WAL_BACKUP_STORE}"

wait "${WAL_WRITER_PID}" || true

WAL_ARCHIVE=$(find "${WAL_BACKUP_STORE}" -name "*.tar.gz" | head -n 1)
WAL_STAGE_LEFTOVERS=$(find "${WAL_BACKUP_STORE}" -maxdepth 1 -name ".stage_*" -o -name ".sangita_stage_*" | wc -l)
if [[ "${WAL_STAGE_LEFTOVERS}" -ne 0 ]]; then
    echo "ERROR: Staging directory left behind in ${WAL_BACKUP_STORE} on success!" >&2
    exit 1
fi
"${WORKSPACE_ROOT}/scripts/restore.sh" \
    --backup "${WAL_ARCHIVE}" \
    --target "${RESTORE_WAL_ENV}"

WAL_INTEGRITY=$(sqlite3 "${RESTORE_WAL_ENV}/data/stats.db" "PRAGMA integrity_check;")
if [[ "${WAL_INTEGRITY}" != "ok" ]]; then
    echo "ERROR: Restored database after active WAL writes failed integrity check: ${WAL_INTEGRITY}" >&2
    exit 1
fi

WAL_PL=$(sqlite3 "${RESTORE_WAL_ENV}/data/stats.db" "SELECT name FROM playlists WHERE id='pl-1';")
if [[ "${WAL_PL}" != "Road Trip Classics" ]]; then
    echo "ERROR: Playlist record missing in WAL backup!" >&2
    exit 1
fi
echo "Active WAL writes test succeeded!"

echo "============================================================"
echo "4. Testing failure on missing source database..."
echo "============================================================"
MISSING_DATA_ENV="${TEST_ROOT}/missing_db_data"
MISSING_BACKUP_STORE="${TEST_ROOT}/missing_db_backups"
mkdir -p "${MISSING_DATA_ENV}" "${MISSING_BACKUP_STORE}"

set +e
"${WORKSPACE_ROOT}/scripts/backup.sh" \
    --data-dir "${MISSING_DATA_ENV}" \
    --output-dir "${MISSING_BACKUP_STORE}" >/dev/null 2>&1
MISSING_EXIT=$?
set -e

if [[ "${MISSING_EXIT}" -eq 0 ]]; then
    echo "ERROR: backup.sh must exit nonzero when source database is missing!" >&2
    exit 1
fi

LEFTOVER_COUNT=$(find "${MISSING_BACKUP_STORE}" -mindepth 1 | wc -l)
if [[ "${LEFTOVER_COUNT}" -ne 0 ]]; then
    echo "ERROR: backup.sh left artifacts in output directory on missing database failure!" >&2
    exit 1
fi
echo "Missing database failure handling verified (exited nonzero, 0 artifacts left)."

echo "============================================================"
echo "5. Testing failure on corrupt source database..."
echo "============================================================"
CORRUPT_DATA_ENV="${TEST_ROOT}/corrupt_db_data"
CORRUPT_BACKUP_STORE="${TEST_ROOT}/corrupt_db_backups"
mkdir -p "${CORRUPT_DATA_ENV}" "${CORRUPT_BACKUP_STORE}"

# Write corrupted content into stats.db
echo "CORRUPTED_DATABASE_CONTENT_NOT_A_VALID_SQLITE_HEADER" > "${CORRUPT_DATA_ENV}/stats.db"

set +e
"${WORKSPACE_ROOT}/scripts/backup.sh" \
    --data-dir "${CORRUPT_DATA_ENV}" \
    --output-dir "${CORRUPT_BACKUP_STORE}" >/dev/null 2>&1
CORRUPT_EXIT=$?
set -e

if [[ "${CORRUPT_EXIT}" -eq 0 ]]; then
    echo "ERROR: backup.sh must exit nonzero when source database is corrupt!" >&2
    exit 1
fi

CORRUPT_LEFTOVERS=$(find "${CORRUPT_BACKUP_STORE}" -mindepth 1 | wc -l)
if [[ "${CORRUPT_LEFTOVERS}" -ne 0 ]]; then
    echo "ERROR: backup.sh left artifacts in output directory on corrupt database failure!" >&2
    exit 1
fi
echo "Corrupt database failure handling verified (exited nonzero, 0 artifacts left)."

echo "============================================================"
echo "6. Testing no-CLI path (Python sqlite backup fallback)..."
echo "============================================================"
NOCLI_BIN="${TEST_ROOT}/bin_no_sqlite"
NOCLI_BACKUP_STORE="${TEST_ROOT}/nocli_backups"
RESTORE_NOCLI_ENV="${TEST_ROOT}/restore_nocli_env"
mkdir -p "${NOCLI_BIN}" "${NOCLI_BACKUP_STORE}" "${RESTORE_NOCLI_ENV}"

# Populate mock bin with necessary utilities EXCEPT sqlite3
for cmd in dirname basename pwd date mkdir chmod python3 python bash sh cp git grep cat sha256sum find tar gzip mv rm du cut mktemp stat head; do
    cmd_path=$(command -v "${cmd}" || true)
    if [[ -n "${cmd_path}" ]]; then
        ln -s "${cmd_path}" "${NOCLI_BIN}/${cmd}"
    fi
done

# Run backup using shadowed PATH without sqlite3 CLI
PATH="${NOCLI_BIN}" "${WORKSPACE_ROOT}/scripts/backup.sh" \
    --data-dir "${SRC_ENV}/data" \
    --music-dir "${SRC_ENV}/music" \
    --output-dir "${NOCLI_BACKUP_STORE}"

NOCLI_ARCHIVE=$(find "${NOCLI_BACKUP_STORE}" -name "*.tar.gz" | head -n 1)
if [[ -z "${NOCLI_ARCHIVE}" || ! -f "${NOCLI_ARCHIVE}" ]]; then
    echo "ERROR: No-CLI fallback backup archive was not created!" >&2
    exit 1
fi
NOCLI_STAGE_LEFTOVERS=$(find "${NOCLI_BACKUP_STORE}" -maxdepth 1 -name ".stage_*" -o -name ".sangita_stage_*" | wc -l)
if [[ "${NOCLI_STAGE_LEFTOVERS}" -ne 0 ]]; then
    echo "ERROR: Staging directory left behind in ${NOCLI_BACKUP_STORE} on success!" >&2
    exit 1
fi

# Restore and verify with standard tools
"${WORKSPACE_ROOT}/scripts/restore.sh" \
    --backup "${NOCLI_ARCHIVE}" \
    --target "${RESTORE_NOCLI_ENV}"

NOCLI_INTEGRITY=$(sqlite3 "${RESTORE_NOCLI_ENV}/data/stats.db" "PRAGMA integrity_check;")
if [[ "${NOCLI_INTEGRITY}" != "ok" ]]; then
    echo "ERROR: Restored no-CLI database failed integrity check: ${NOCLI_INTEGRITY}" >&2
    exit 1
fi

NOCLI_USER=$(sqlite3 "${RESTORE_NOCLI_ENV}/data/stats.db" "SELECT count(*) FROM user_totals WHERE username='testuser';")
NOCLI_PL=$(sqlite3 "${RESTORE_NOCLI_ENV}/data/stats.db" "SELECT name FROM playlists WHERE id='pl-1';")
if [[ "${NOCLI_USER}" -ne 1 || "${NOCLI_PL}" != "Road Trip Classics" ]]; then
    echo "ERROR: Data records mismatch in no-CLI restored database!" >&2
    exit 1
fi
echo "No-CLI path with Python SQLite online backup fallback succeeded!"

echo "============================================================"
echo "=== All Backup & Restore Verification Tests Passed 100% ==="
echo "============================================================"
