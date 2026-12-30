"""Backup Manager Module.

Creates WAL-consistent online SQLite backups using sqlite3.Connection.backup(),
verifies integrity independently with PRAGMA integrity_check, computes real file
size and SHA-256 hash, and fails closed with temporary-file cleanup on errors.
"""

from datetime import datetime, timezone
import hashlib
import os
from pathlib import Path
import re
import secrets
import sqlite3
import time
from typing import Any, Dict, Optional
import structlog

from app.core.config import ROOT_DIR, settings
from app.platform_validation.config import ValidationConfig
from app.platform_validation.exceptions import BackupFailedError

logger = structlog.get_logger(__name__)

_SAFE_BACKUP_TYPE_RE = re.compile(r"^[a-zA-Z0-9_-]{1,32}$")
_SHA256_CHUNK_SIZE = 1024 * 1024
_BUSY_TIMEOUT_MS = 5000


def _compute_file_sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as fh:
        while True:
            chunk = fh.read(_SHA256_CHUNK_SIZE)
            if not chunk:
                break
            digest.update(chunk)
    return digest.hexdigest()


class BackupManager:
    """SQLite Online Backup & Integrity Verification Manager."""

    def __init__(
        self,
        config: Optional[ValidationConfig] = None,
        source_db_path: Optional[Path | str] = None,
    ) -> None:
        self.config = config or ValidationConfig()
        raw_source = Path(source_db_path) if source_db_path is not None else Path(settings.SQLITE_DB_PATH)
        self.source_db_path = raw_source.resolve() if raw_source.is_absolute() else (ROOT_DIR / raw_source).resolve()
        raw_dir = Path(self.config.backup_directory)
        self.backup_dir = raw_dir.resolve() if raw_dir.is_absolute() else (ROOT_DIR / raw_dir).resolve()
        logger.info("backup_manager_initialized", backup_dir=str(self.backup_dir))

    def create_snapshot(self, backup_type: str = "full") -> Dict[str, Any]:
        """Creates a WAL-consistent online SQLite backup and verifies integrity.

        Raises:
            BackupFailedError: If source is missing/invalid, destination collides,
                backup fails, or independent integrity check does not return 'ok'.
        """
        if not isinstance(backup_type, str) or not _SAFE_BACKUP_TYPE_RE.fullmatch(backup_type):
            raise BackupFailedError(
                "Invalid backup_type; only alphanumeric, underscore, and hyphen (1-32 chars) are allowed."
            )

        if not self.source_db_path.is_file():
            raise BackupFailedError(
                "Source SQLite database file does not exist.",
                details={"source_db_path": str(self.source_db_path)},
            )

        self.backup_dir.mkdir(parents=True, exist_ok=True)
        now = datetime.now(timezone.utc)
        timestamp = int(time.time())
        stamp = now.strftime("%Y%m%dT%H%M%SZ")
        nonce = secrets.token_hex(4)
        snapshot_id = f"snapshot-{backup_type}-{stamp}-{nonce}"
        final_path = (self.backup_dir / f"nova-backup-{backup_type}-{stamp}-{nonce}.db").resolve()
        temp_path = self.backup_dir / f".{final_path.name}.tmp"

        # Contain backup output strictly within the configured backup directory
        try:
            final_path.relative_to(self.backup_dir)
        except ValueError as exc:
            raise BackupFailedError("Resolved backup path escapes configured backup directory.") from exc

        if final_path.exists():
            raise BackupFailedError(
                "Backup destination already exists; refusing to overwrite.",
                details={"backup_path": str(final_path)},
            )

        src_conn: Optional[sqlite3.Connection] = None
        dst_conn: Optional[sqlite3.Connection] = None
        verify_conn: Optional[sqlite3.Connection] = None
        completed = False
        try:
            # Open source read-only via URI so backup stays safe under live WAL mode
            src_uri = f"file:{self.source_db_path.as_posix()}?mode=ro"
            src_conn = sqlite3.connect(src_uri, uri=True, timeout=_BUSY_TIMEOUT_MS / 1000.0)
            src_conn.execute(f"PRAGMA busy_timeout={_BUSY_TIMEOUT_MS}")

            dst_conn = sqlite3.connect(str(temp_path), timeout=_BUSY_TIMEOUT_MS / 1000.0)
            dst_conn.execute(f"PRAGMA busy_timeout={_BUSY_TIMEOUT_MS}")
            src_conn.backup(dst_conn)
            dst_conn.commit()
            dst_conn.close()
            dst_conn = None
            src_conn.close()
            src_conn = None

            # Independently open the completed backup and verify SQLite integrity
            verify_uri = f"file:{temp_path.resolve().as_posix()}?mode=ro"
            verify_conn = sqlite3.connect(verify_uri, uri=True, timeout=_BUSY_TIMEOUT_MS / 1000.0)
            integrity_rows = verify_conn.execute("PRAGMA integrity_check").fetchall()
            verify_conn.close()
            verify_conn = None
            if integrity_rows != [("ok",)]:
                raise BackupFailedError(
                    "Backup failed independent PRAGMA integrity_check.",
                    details={"integrity_check": [row[0] for row in integrity_rows]},
                )

            size_bytes = temp_path.stat().st_size
            if size_bytes <= 0:
                raise BackupFailedError("Completed backup file is empty.")
            snapshot_hash = _compute_file_sha256(temp_path)

            # Never overwrite an existing backup file
            if final_path.exists():
                raise BackupFailedError("Backup destination appeared concurrently; refusing to overwrite.")
            os.rename(temp_path, final_path)
            completed = True

            logger.info(
                "snapshot_created",
                snapshot_id=snapshot_id,
                backup_type=backup_type,
                size_bytes=size_bytes,
                integrity_hash=snapshot_hash,
            )
            return {
                "snapshot_id": snapshot_id,
                "backup_type": backup_type,
                "backup_path": str(final_path),
                "integrity_hash": snapshot_hash,
                "integrity_check": "ok",
                "size_bytes": size_bytes,
                "timestamp": timestamp,
                "status": "created",
            }
        except BackupFailedError:
            raise
        except Exception as exc:
            logger.error("snapshot_failed", backup_type=backup_type, error_type=type(exc).__name__)
            raise BackupFailedError(
                f"SQLite backup failed ({type(exc).__name__}).",
                details={"error_type": type(exc).__name__},
            ) from exc
        finally:
            for conn in (verify_conn, dst_conn, src_conn):
                if conn is not None:
                    try:
                        conn.close()
                    except Exception:
                        pass
            if not completed:
                self._cleanup_temp(temp_path)

    @staticmethod
    def _cleanup_temp(temp_path: Path) -> None:
        try:
            if temp_path.exists():
                temp_path.unlink()
        except OSError:
            pass
