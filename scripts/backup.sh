#!/usr/bin/env bash
# Sangita Production Backup Script
# Creates a verified, atomic backup of Sangita data (SQLite DB with WAL, users, secret key) and music library.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WORKSPACE_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

DATA_DIR="${DATA_DIR:-${WORKSPACE_ROOT}/data}"
MUSIC_DIR="${MUSIC_DIR:-${WORKSPACE_ROOT}/music}"
TIMESTAMP="$(date -u +"%Y%m%d_%H%M%SZ")"
BACKUP_ROOT="${BACKUP_ROOT:-${WORKSPACE_ROOT}/backups}"
BACKUP_NAME="sangita_backup_${TIMESTAMP}"
BACKUP_DIR="${BACKUP_ROOT}/${BACKUP_NAME}"
ARCHIVE_MODE=true
INCLUDE_MUSIC=true

usage() {
    echo "Usage: $0 [options]"
    echo ""
    echo "Options:"
    echo "  --data-dir DIR      Source data directory (default: ./data)"
    echo "  --music-dir DIR     Source music directory (default: ./music)"
    echo "  --output-dir DIR    Destination backup root (default: ./backups)"
    echo "  --no-music          Exclude music files, backing up database and credentials only"
    echo "  --no-archive        Keep uncompressed backup directory instead of tar.gz"
    echo "  -h, --help          Show this help message"
    exit 1
}

while [[ $# -gt 0 ]]; do
    case "$1" in
        --data-dir) DATA_DIR="$2"; shift 2 ;;
        --music-dir) MUSIC_DIR="$2"; shift 2 ;;
        --output-dir) BACKUP_ROOT="$2"; BACKUP_DIR="${BACKUP_ROOT}/${BACKUP_NAME}"; shift 2 ;;
        --no-music) INCLUDE_MUSIC=false; shift ;;
        --no-archive) ARCHIVE_MODE=false; shift ;;
        -h|--help) usage ;;
        *) echo "Unknown option: $1" >&2; usage ;;
    esac
done

if [[ ! -d "${DATA_DIR}" ]]; then
    echo "ERROR: Data directory '${DATA_DIR}' does not exist." >&2
    exit 1
fi

DB_PATH="${DATA_DIR}/stats.db"
if [[ ! -f "${DB_PATH}" ]]; then
    echo "ERROR: Expected database '${DB_PATH}' does not exist." >&2
    exit 1
fi

START_TIME=$(date +%s)
echo "=== Sangita Backup Started at $(date -u) ==="
echo "Source Data:   ${DATA_DIR}"
echo "Source Music:  $([ "${INCLUDE_MUSIC}" = true ] && echo "${MUSIC_DIR}" || echo "[Skipped]")"
echo "Target Root:   ${BACKUP_ROOT}"

STAGE_DIR=""
cleanup() {
    local exit_code="${1:-$?}"
    trap - EXIT INT TERM
    if [[ -n "${STAGE_DIR:-}" && -d "${STAGE_DIR}" ]]; then
        rm -rf "${STAGE_DIR}"
    fi
    exit "${exit_code}"
}
trap cleanup EXIT
trap 'cleanup 130' INT
trap 'cleanup 143' TERM

# Ensure destination backup root exists before staging
mkdir -p "${BACKUP_ROOT}"

# Setup temporary staging directory inside destination root to guarantee atomic same-filesystem publishing
STAGE_DIR=$(mktemp -d "${BACKUP_ROOT}/.stage_XXXXXX" 2>/dev/null || mktemp -d -p "${BACKUP_ROOT}" .stage_XXXXXX)
chmod 700 "${STAGE_DIR}"

STAGE_BACKUP_DIR="${STAGE_DIR}/${BACKUP_NAME}"
mkdir -p "${STAGE_BACKUP_DIR}/data"
chmod 700 "${STAGE_BACKUP_DIR}"

# 1. Atomic SQLite Backup (WAL-safe via online backup API or VACUUM INTO)
echo "[1/4] Creating atomic snapshot of SQLite database..."
if command -v sqlite3 >/dev/null 2>&1; then
    # VACUUM INTO produces an atomic, clean single-file snapshot even under active WAL writes
    sqlite3 "${DB_PATH}" "VACUUM INTO '${STAGE_BACKUP_DIR}/data/stats.db';"
elif command -v python3 >/dev/null 2>&1; then
    echo "Notice: sqlite3 CLI not found. Using Python SQLite online backup API..."
    python3 -c "
import sqlite3, sys
try:
    src = sqlite3.connect('${DB_PATH}')
    dst = sqlite3.connect('${STAGE_BACKUP_DIR}/data/stats.db')
    with dst:
        src.backup(dst)
    dst.close()
    src.close()
except Exception as e:
    sys.stderr.write(f'ERROR: Python SQLite backup failed: {e}\n')
    sys.exit(1)
"
else
    echo "ERROR: Neither sqlite3 CLI nor python3 sqlite3 module is available for safe online backup." >&2
    exit 1
fi

# Verify snapshot integrity - must return strictly 'ok'
echo "Verifying snapshot integrity..."
INTEGRITY_RESULT=""
if command -v sqlite3 >/dev/null 2>&1; then
    INTEGRITY_RESULT=$(sqlite3 "${STAGE_BACKUP_DIR}/data/stats.db" "PRAGMA integrity_check;")
elif command -v python3 >/dev/null 2>&1; then
    INTEGRITY_RESULT=$(python3 -c "
import sqlite3
conn = sqlite3.connect('${STAGE_BACKUP_DIR}/data/stats.db')
res = conn.execute('PRAGMA integrity_check;').fetchone()[0]
conn.close()
print(res)
")
fi

if [[ "${INTEGRITY_RESULT}" != "ok" ]]; then
    echo "ERROR: Database integrity check failed. Expected 'ok', got '${INTEGRITY_RESULT}'" >&2
    exit 1
fi
echo "Database integrity check: OK"

# 2. Copy application configuration and secret credentials
echo "[2/4] Archiving credentials, users, and node configuration..."
for f in users.json .secret_key lyrics_node_config.json lyrics_status.json lyrics_report.csv; do
    if [[ -f "${DATA_DIR}/${f}" ]]; then
        cp -p "${DATA_DIR}/${f}" "${STAGE_BACKUP_DIR}/data/"
    fi
done

# Ensure secret key file has restricted permissions in backup
if [[ -f "${STAGE_BACKUP_DIR}/data/.secret_key" ]]; then
    chmod 600 "${STAGE_BACKUP_DIR}/data/.secret_key"
fi

# Include .env if present in root
if [[ -f "${WORKSPACE_ROOT}/.env" ]]; then
    cp -p "${WORKSPACE_ROOT}/.env" "${STAGE_BACKUP_DIR}/"
    chmod 600 "${STAGE_BACKUP_DIR}/.env"
fi

# 3. Optional Music Library Backup
if [[ "${INCLUDE_MUSIC}" = true && -d "${MUSIC_DIR}" ]]; then
    echo "[3/4] Copying music library..."
    mkdir -p "${STAGE_BACKUP_DIR}/music"
    cp -rp "${MUSIC_DIR}/." "${STAGE_BACKUP_DIR}/music/"
else
    echo "[3/4] Skipping music files as requested or music directory absent."
fi

# 4. Generate Manifest with SHA-256 Checksums
echo "[4/4] Generating backup manifest and integrity checksums..."
GIT_COMMIT="unknown"
if command -v git >/dev/null 2>&1 && git -C "${WORKSPACE_ROOT}" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    GIT_COMMIT=$(git -C "${WORKSPACE_ROOT}" rev-parse HEAD)
fi

USER_COUNT=0
if [[ -f "${STAGE_BACKUP_DIR}/data/users.json" ]]; then
    USER_COUNT=$(grep -c '"username"' "${STAGE_BACKUP_DIR}/data/users.json" || true)
fi

MANIFEST_FILE="${STAGE_BACKUP_DIR}/manifest.json"
cat > "${MANIFEST_FILE}" <<EOF
{
  "timestamp": "${TIMESTAMP}",
  "git_commit": "${GIT_COMMIT}",
  "includes_music": ${INCLUDE_MUSIC},
  "user_count": ${USER_COUNT},
  "files": {}
}
EOF

# Calculate checksums for data files
if command -v sha256sum >/dev/null 2>&1; then
    (cd "${STAGE_BACKUP_DIR}" && find data -type f -exec sha256sum {} + > checksums.sha256)
fi

# 5. Atomic Publish to Destination (same-filesystem atomic rename)
FINAL_OUTPUT=""

if [[ "${ARCHIVE_MODE}" = true ]]; then
    ARCHIVE_NAME="${BACKUP_NAME}.tar.gz"
    ARCHIVE_FILE="${BACKUP_ROOT}/${ARCHIVE_NAME}"
    STAGE_ARCHIVE="${STAGE_DIR}/${ARCHIVE_NAME}"
    echo "Compressing backup into ${ARCHIVE_FILE}..."
    tar -czf "${STAGE_ARCHIVE}" -C "${STAGE_DIR}" "${BACKUP_NAME}"
    chmod 600 "${STAGE_ARCHIVE}"
    mv "${STAGE_DIR}/${ARCHIVE_NAME}" "${BACKUP_ROOT}/${ARCHIVE_NAME}"
    FINAL_OUTPUT="${ARCHIVE_FILE}"
else
    mv "${STAGE_BACKUP_DIR}" "${BACKUP_ROOT}/${BACKUP_NAME}"
    FINAL_OUTPUT="${BACKUP_ROOT}/${BACKUP_NAME}"
fi

# Clean up staging directory immediately after publication
rm -rf "${STAGE_DIR}"
STAGE_DIR=""

END_TIME=$(date +%s)
ELAPSED=$((END_TIME - START_TIME))
SIZE=$(du -sh "${FINAL_OUTPUT}" | cut -f1)

echo "=== Sangita Backup Complete ==="
echo "Location:  ${FINAL_OUTPUT}"
echo "Size:      ${SIZE}"
echo "Duration:  ${ELAPSED}s"
echo "Status:    VERIFIED"
