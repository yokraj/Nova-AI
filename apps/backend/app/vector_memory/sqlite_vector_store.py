"""Persistent SQLite float32 vector store for Nova AI Memory V1.5.2.

Zero extra native dependencies:
- Uses Python standard-library `sqlite3`, `struct`, `math`, and `hashlib`.
- Stores IEEE-754 float32 vectors compactly as SQLite BLOBs.
- Strictly enforces owner `user_id`, `model_name`, and `dimensions` isolation in SQL.
- Prevents duplicate rows via PRIMARY KEY(memory_id) upsert.
"""

import hashlib
import math
import os
import sqlite3
import struct
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Sequence
import structlog

logger = structlog.get_logger(__name__)

DEFAULT_DB_PATH = os.path.abspath(
    os.path.join(os.path.dirname(__file__), "../../../../data/nova_ai.db")
)


def compute_content_hash(text: str) -> str:
    return hashlib.sha256((text or "").strip().encode("utf-8")).hexdigest()


def pack_float32(vector: Sequence[float]) -> bytes:
    if not vector:
        raise ValueError("Vector cannot be empty.")
    validated: List[float] = []
    for v in vector:
        fv = float(v)
        if math.isnan(fv) or math.isinf(fv):
            raise ValueError("Vector contains NaN or Inf values.")
        validated.append(fv)
    return struct.pack(f"<{len(validated)}f", *validated)


def unpack_float32(blob: bytes, expected_dim: Optional[int] = None) -> List[float]:
    if not blob or len(blob) % 4 != 0:
        raise ValueError("Corrupted float32 vector BLOB.")
    count = len(blob) // 4
    if expected_dim is not None and count != expected_dim:
        raise ValueError(f"Vector dimension mismatch: expected {expected_dim}, got {count}.")
    return list(struct.unpack(f"<{count}f", blob))


def cosine_similarity(a: Sequence[float], b: Sequence[float]) -> float:
    if len(a) != len(b) or not a:
        return 0.0
    dot = 0.0
    mag_a = 0.0
    mag_b = 0.0
    for x, y in zip(a, b):
        dot += x * y
        mag_a += x * x
        mag_b += y * y
    if mag_a <= 0.0 or mag_b <= 0.0:
        return 0.0
    return dot / (math.sqrt(mag_a) * math.sqrt(mag_b))


class PersistentSQLiteVectorStore:
    """Durable, user-isolated SQLite BLOB vector store."""

    def __init__(self, db_path: Optional[str] = None) -> None:
        self.db_path = db_path or DEFAULT_DB_PATH
        self._ensure_schema()

    def _connect(self) -> sqlite3.Connection:
        con = sqlite3.connect(self.db_path, timeout=10.0)
        con.row_factory = sqlite3.Row
        return con

    def _ensure_schema(self) -> None:
        os.makedirs(os.path.dirname(self.db_path), exist_ok=True)
        with self._connect() as con:
            con.execute(
                """
                CREATE TABLE IF NOT EXISTS memory_vectors (
                    memory_id TEXT PRIMARY KEY,
                    user_id TEXT NOT NULL,
                    workspace TEXT NOT NULL DEFAULT 'Nova',
                    project TEXT,
                    model_name TEXT NOT NULL,
                    dimensions INTEGER NOT NULL,
                    vector_blob BLOB NOT NULL,
                    is_archived INTEGER NOT NULL DEFAULT 0,
                    content_hash TEXT,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                )
                """
            )
            con.execute("CREATE INDEX IF NOT EXISTS ix_memory_vectors_user_id ON memory_vectors (user_id)")
            con.execute(
                "CREATE INDEX IF NOT EXISTS ix_memory_vectors_user_workspace ON memory_vectors (user_id, workspace)"
            )
            con.execute(
                "CREATE INDEX IF NOT EXISTS ix_memory_vectors_model ON memory_vectors (model_name, dimensions)"
            )
            con.commit()

    def upsert(
        self,
        memory_id: str,
        user_id: str,
        vector: Sequence[float],
        model_name: str,
        workspace: str = "Nova",
        project: Optional[str] = None,
        is_archived: bool = False,
        content_hash: Optional[str] = None,
    ) -> None:
        if not memory_id or not user_id or not model_name:
            raise ValueError("memory_id, user_id, and model_name are required.")
        blob = pack_float32(vector)
        dims = len(vector)
        now_iso = datetime.now(timezone.utc).isoformat()

        with self._connect() as con:
            existing = con.execute(
                "SELECT user_id FROM memory_vectors WHERE memory_id = ?", (memory_id,)
            ).fetchone()
            if existing and existing["user_id"] != user_id:
                raise PermissionError("Cannot overwrite a vector owned by another user.")

            con.execute(
                """
                INSERT INTO memory_vectors (
                    memory_id, user_id, workspace, project, model_name, dimensions,
                    vector_blob, is_archived, content_hash, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(memory_id) DO UPDATE SET
                    workspace = excluded.workspace,
                    project = excluded.project,
                    model_name = excluded.model_name,
                    dimensions = excluded.dimensions,
                    vector_blob = excluded.vector_blob,
                    is_archived = excluded.is_archived,
                    content_hash = excluded.content_hash,
                    updated_at = excluded.updated_at
                """,
                (
                    memory_id,
                    user_id,
                    workspace or "Nova",
                    project,
                    model_name,
                    dims,
                    blob,
                    1 if is_archived else 0,
                    content_hash,
                    now_iso,
                    now_iso,
                ),
            )
            con.commit()

    def get_content_hash(self, memory_id: str, user_id: str) -> Optional[str]:
        with self._connect() as con:
            row = con.execute(
                "SELECT content_hash FROM memory_vectors WHERE memory_id = ? AND user_id = ?",
                (memory_id, user_id),
            ).fetchone()
            return str(row["content_hash"]) if row and row["content_hash"] else None

    def set_archived(self, memory_id: str, user_id: str, is_archived: bool) -> bool:
        now_iso = datetime.now(timezone.utc).isoformat()
        with self._connect() as con:
            cur = con.execute(
                "UPDATE memory_vectors SET is_archived = ?, updated_at = ? WHERE memory_id = ? AND user_id = ?",
                (1 if is_archived else 0, now_iso, memory_id, user_id),
            )
            con.commit()
            return cur.rowcount > 0

    def delete(self, memory_id: str, user_id: str) -> bool:
        with self._connect() as con:
            cur = con.execute(
                "DELETE FROM memory_vectors WHERE memory_id = ? AND user_id = ?",
                (memory_id, user_id),
            )
            con.commit()
            return cur.rowcount > 0

    def count(self, user_id: Optional[str] = None) -> int:
        with self._connect() as con:
            if user_id is not None:
                return int(
                    con.execute("SELECT COUNT(*) FROM memory_vectors WHERE user_id = ?", (user_id,)).fetchone()[0]
                )
            return int(con.execute("SELECT COUNT(*) FROM memory_vectors").fetchone()[0])

    def search(
        self,
        query_vector: Sequence[float],
        user_id: str,
        model_name: str,
        top_k: int = 20,
        min_similarity: float = 0.0,
        workspace: Optional[str] = None,
        project: Optional[str] = None,
        include_archived: bool = False,
        max_candidates: int = 1000,
    ) -> List[Dict[str, Any]]:
        if not query_vector or not user_id or not model_name:
            return []
        q_dim = len(query_vector)
        # Validate query vector has no NaN/Inf
        pack_float32(query_vector)

        clauses = ["user_id = ?", "model_name = ?", "dimensions = ?"]
        params: List[Any] = [user_id, model_name, q_dim]
        if not include_archived:
            clauses.append("is_archived = 0")
        if workspace:
            clauses.append("workspace = ?")
            params.append(workspace)
        if project:
            clauses.append("project = ?")
            params.append(project)
        params.append(max(1, min(max_candidates, 5000)))

        sql = (
            "SELECT memory_id, workspace, project, model_name, dimensions, vector_blob, updated_at "
            f"FROM memory_vectors WHERE {' AND '.join(clauses)} "
            "ORDER BY updated_at DESC LIMIT ?"
        )

        scored: List[Dict[str, Any]] = []
        with self._connect() as con:
            rows = con.execute(sql, params).fetchall()

        for row in rows:
            try:
                vec = unpack_float32(row["vector_blob"], expected_dim=q_dim)
            except ValueError:
                continue
            sim = cosine_similarity(query_vector, vec)
            if sim < min_similarity:
                continue
            scored.append(
                {
                    "memory_id": row["memory_id"],
                    "similarity_score": round(sim, 6),
                    "distance": round(1.0 - sim, 6),
                    "workspace": row["workspace"],
                    "project": row["project"],
                    "model_name": row["model_name"],
                    "dimensions": row["dimensions"],
                    "updated_at": row["updated_at"],
                }
            )

        # Deterministic ranking: highest similarity first, then memory_id ascending
        scored.sort(key=lambda r: (-r["similarity_score"], r["memory_id"]))
        return scored[: max(1, top_k)]
