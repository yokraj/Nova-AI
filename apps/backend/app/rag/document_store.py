"""Isolated Owner-Scoped Document Knowledge Store (V1.6.8).

Persists document metadata, structure-aware chunks, and 768-dimensional float32
embedding vectors in a dedicated SQLite database completely separate from
personal conversation memories (memory_entries / memory_vectors).
"""

from datetime import datetime, timezone
import hashlib
import math
import os
import sqlite3
import struct
from typing import Any, Dict, List, Optional, Sequence, Tuple
import uuid

import structlog

logger = structlog.get_logger(__name__)

DEFAULT_KNOWLEDGE_DB_PATH = os.getenv(
    "NOVA_KNOWLEDGE_DB_PATH",
    os.path.join(os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "..", "..")), "data", "nova_knowledge.db"),
)
DEFAULT_EMBEDDING_DIMENSION = int(os.getenv("NOVA_EMBEDDING_DIMENSION", "768"))
SQLITE_BUSY_TIMEOUT_MS = 5000


def compute_sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def compute_sha256_text(text: str) -> str:
    return hashlib.sha256((text or "").encode("utf-8")).hexdigest()


def _require_owner(owner_user_id: Optional[str]) -> str:
    if not owner_user_id or not str(owner_user_id).strip():
        raise ValueError("owner_user_id is required for knowledge store operations")
    return str(owner_user_id).strip()


def pack_float32_vector(vector: Sequence[float], expected_dim: int = DEFAULT_EMBEDDING_DIMENSION) -> bytes:
    if not isinstance(vector, (list, tuple)):
        raise ValueError("Embedding vector must be a list or tuple of floats")
    if len(vector) != expected_dim:
        raise ValueError(f"Embedding dimension mismatch: expected {expected_dim}, got {len(vector)}")
    vals: List[float] = []
    for v in vector:
        fv = float(v)
        if math.isnan(fv) or math.isinf(fv):
            raise ValueError("Embedding vector contains NaN or Inf value")
        vals.append(fv)
    return struct.pack(f"<{expected_dim}f", *vals)


def unpack_float32_vector(blob: bytes, expected_dim: int = DEFAULT_EMBEDDING_DIMENSION) -> Tuple[float, ...]:
    expected_bytes = expected_dim * 4
    if len(blob) != expected_bytes:
        raise ValueError(f"Corrupt vector blob size: expected {expected_bytes} bytes, got {len(blob)}")
    return struct.unpack(f"<{expected_dim}f", blob)


def cosine_similarity(a: Sequence[float], b: Sequence[float]) -> float:
    dot = 0.0
    na = 0.0
    nb = 0.0
    for x, y in zip(a, b):
        dot += x * y
        na += x * x
        nb += y * y
    if na == 0.0 or nb == 0.0:
        return 0.0
    return dot / (math.sqrt(na) * math.sqrt(nb))


class KnowledgeDocumentStore:
    """Thread-safe, owner-isolated SQLite store for documents, chunks, and float32 vectors."""

    def __init__(
        self,
        db_path: Optional[str] = None,
        expected_dimension: int = DEFAULT_EMBEDDING_DIMENSION,
    ) -> None:
        self.db_path = db_path or DEFAULT_KNOWLEDGE_DB_PATH
        self.expected_dimension = expected_dimension
        parent = os.path.dirname(os.path.abspath(self.db_path))
        if parent:
            os.makedirs(parent, exist_ok=True)
        self._init_schema()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self.db_path, timeout=SQLITE_BUSY_TIMEOUT_MS / 1000.0, isolation_level=None)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys=ON")
        conn.execute(f"PRAGMA busy_timeout={SQLITE_BUSY_TIMEOUT_MS}")
        conn.execute("PRAGMA journal_mode=WAL")
        return conn

    def _init_schema(self) -> None:
        conn = self._connect()
        try:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS rag_documents (
                    id TEXT PRIMARY KEY,
                    owner_user_id TEXT NOT NULL,
                    source_key TEXT NOT NULL,
                    title TEXT NOT NULL,
                    file_type TEXT NOT NULL,
                    workspace TEXT NOT NULL DEFAULT 'Nova',
                    project TEXT,
                    content_hash TEXT NOT NULL,
                    char_count INTEGER NOT NULL DEFAULT 0,
                    chunk_count INTEGER NOT NULL DEFAULT 0,
                    embedding_model TEXT NOT NULL,
                    embedding_dimension INTEGER NOT NULL,
                    status TEXT NOT NULL DEFAULT 'indexed',
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    UNIQUE(owner_user_id, source_key, workspace)
                );

                CREATE INDEX IF NOT EXISTS idx_rag_documents_owner
                    ON rag_documents(owner_user_id, workspace, project);

                CREATE TABLE IF NOT EXISTS rag_chunks (
                    id TEXT PRIMARY KEY,
                    document_id TEXT NOT NULL,
                    owner_user_id TEXT NOT NULL,
                    chunk_index INTEGER NOT NULL,
                    section TEXT,
                    char_start INTEGER NOT NULL,
                    char_end INTEGER NOT NULL,
                    content TEXT NOT NULL,
                    chunk_hash TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    FOREIGN KEY(document_id) REFERENCES rag_documents(id) ON DELETE CASCADE
                );

                CREATE INDEX IF NOT EXISTS idx_rag_chunks_owner_doc
                    ON rag_chunks(owner_user_id, document_id, chunk_index);

                CREATE TABLE IF NOT EXISTS rag_chunk_vectors (
                    chunk_id TEXT PRIMARY KEY,
                    document_id TEXT NOT NULL,
                    owner_user_id TEXT NOT NULL,
                    embedding_model TEXT NOT NULL,
                    dimension INTEGER NOT NULL,
                    vector_blob BLOB NOT NULL,
                    updated_at TEXT NOT NULL,
                    FOREIGN KEY(chunk_id) REFERENCES rag_chunks(id) ON DELETE CASCADE,
                    FOREIGN KEY(document_id) REFERENCES rag_documents(id) ON DELETE CASCADE
                );

                CREATE INDEX IF NOT EXISTS idx_rag_vectors_owner_model
                    ON rag_chunk_vectors(owner_user_id, embedding_model);
                """
            )
        finally:
            conn.close()

    def get_document_by_source_key(
        self,
        owner_user_id: str,
        source_key: str,
        workspace: str = "Nova",
    ) -> Optional[Dict[str, Any]]:
        safe_owner = _require_owner(owner_user_id)
        conn = self._connect()
        try:
            row = conn.execute(
                """
                SELECT * FROM rag_documents
                WHERE owner_user_id = ? AND source_key = ? AND workspace = ?
                """,
                (safe_owner, source_key, workspace),
            ).fetchone()
            return dict(row) if row else None
        finally:
            conn.close()

    def get_document(self, doc_id: str, owner_user_id: str) -> Optional[Dict[str, Any]]:
        safe_owner = _require_owner(owner_user_id)
        conn = self._connect()
        try:
            row = conn.execute(
                "SELECT * FROM rag_documents WHERE id = ? AND owner_user_id = ?",
                (doc_id, safe_owner),
            ).fetchone()
            return dict(row) if row else None
        finally:
            conn.close()

    def list_documents(
        self,
        owner_user_id: str,
        workspace: Optional[str] = None,
        project: Optional[str] = None,
        limit: int = 100,
    ) -> List[Dict[str, Any]]:
        safe_owner = _require_owner(owner_user_id)
        clauses = ["owner_user_id = ?"]
        params: List[Any] = [safe_owner]
        if workspace:
            clauses.append("workspace = ?")
            params.append(workspace)
        if project is not None:
            clauses.append("project = ?")
            params.append(project)
        params.append(max(1, min(500, int(limit))))
        sql = f"SELECT * FROM rag_documents WHERE {' AND '.join(clauses)} ORDER BY updated_at DESC LIMIT ?"
        conn = self._connect()
        try:
            rows = conn.execute(sql, params).fetchall()
            return [dict(r) for r in rows]
        finally:
            conn.close()

    def get_document_chunks(self, doc_id: str, owner_user_id: str) -> List[Dict[str, Any]]:
        safe_owner = _require_owner(owner_user_id)
        conn = self._connect()
        try:
            rows = conn.execute(
                """
                SELECT id, document_id, chunk_index, section, char_start, char_end, content, chunk_hash, created_at
                FROM rag_chunks
                WHERE document_id = ? AND owner_user_id = ?
                ORDER BY chunk_index ASC
                """,
                (doc_id, safe_owner),
            ).fetchall()
            return [dict(r) for r in rows]
        finally:
            conn.close()

    def upsert_document_atomic(
        self,
        *,
        owner_user_id: str,
        source_key: str,
        title: str,
        file_type: str,
        content_hash: str,
        char_count: int,
        embedding_model: str,
        chunks: List[Dict[str, Any]],
        vectors: List[Sequence[float]],
        workspace: str = "Nova",
        project: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Atomically creates or reindexes a document with all chunks and vectors.

        Rolls back cleanly on any dimension mismatch or persistence error,
        preserving the previous indexed version intact.
        """
        safe_owner = _require_owner(owner_user_id)
        if not chunks:
            raise ValueError("Cannot index a document with zero chunks")
        if len(chunks) != len(vectors):
            raise ValueError(f"Chunk/vector count mismatch: {len(chunks)} chunks vs {len(vectors)} vectors")

        # Validate & pack all vectors BEFORE opening write transaction
        packed_vectors = [pack_float32_vector(v, self.expected_dimension) for v in vectors]

        now_iso = datetime.now(timezone.utc).isoformat()
        conn = self._connect()
        try:
            conn.execute("BEGIN IMMEDIATE")
            existing = conn.execute(
                """
                SELECT id, content_hash FROM rag_documents
                WHERE owner_user_id = ? AND source_key = ? AND workspace = ?
                """,
                (safe_owner, source_key, workspace),
            ).fetchone()

            if existing and existing["content_hash"] == content_hash:
                conn.execute("ROLLBACK")
                doc = self.get_document(existing["id"], safe_owner)
                return {"status": "unchanged", "document": doc, "chunks_indexed": 0}

            if existing:
                doc_id = existing["id"]
                created_at = conn.execute(
                    "SELECT created_at FROM rag_documents WHERE id = ?", (doc_id,)
                ).fetchone()["created_at"]
                # Remove old chunks & vectors atomically before replacing
                conn.execute("DELETE FROM rag_chunks WHERE document_id = ? AND owner_user_id = ?", (doc_id, safe_owner))
                conn.execute(
                    """
                    UPDATE rag_documents
                    SET title = ?, file_type = ?, project = ?, content_hash = ?, char_count = ?,
                        chunk_count = ?, embedding_model = ?, embedding_dimension = ?, status = 'indexed', updated_at = ?
                    WHERE id = ? AND owner_user_id = ?
                    """,
                    (
                        title,
                        file_type,
                        project,
                        content_hash,
                        int(char_count),
                        len(chunks),
                        embedding_model,
                        self.expected_dimension,
                        now_iso,
                        doc_id,
                        safe_owner,
                    ),
                )
                action_status = "reindexed"
            else:
                doc_id = f"doc_{uuid.uuid4().hex}"
                created_at = now_iso
                conn.execute(
                    """
                    INSERT INTO rag_documents (
                        id, owner_user_id, source_key, title, file_type, workspace, project,
                        content_hash, char_count, chunk_count, embedding_model, embedding_dimension,
                        status, created_at, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'indexed', ?, ?)
                    """,
                    (
                        doc_id,
                        safe_owner,
                        source_key,
                        title,
                        file_type,
                        workspace,
                        project,
                        content_hash,
                        int(char_count),
                        len(chunks),
                        embedding_model,
                        self.expected_dimension,
                        created_at,
                        now_iso,
                    ),
                )
                action_status = "indexed"

            for chunk, blob in zip(chunks, packed_vectors):
                chunk_id = f"chk_{uuid.uuid4().hex}"
                chunk_content = chunk["content"]
                chunk_hash = chunk.get("chunk_hash") or compute_sha256_text(chunk_content)
                conn.execute(
                    """
                    INSERT INTO rag_chunks (
                        id, document_id, owner_user_id, chunk_index, section,
                        char_start, char_end, content, chunk_hash, created_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        chunk_id,
                        doc_id,
                        safe_owner,
                        int(chunk["chunk_index"]),
                        chunk.get("section"),
                        int(chunk["char_start"]),
                        int(chunk["char_end"]),
                        chunk_content,
                        chunk_hash,
                        now_iso,
                    ),
                )
                conn.execute(
                    """
                    INSERT INTO rag_chunk_vectors (
                        chunk_id, document_id, owner_user_id, embedding_model, dimension, vector_blob, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        chunk_id,
                        doc_id,
                        safe_owner,
                        embedding_model,
                        self.expected_dimension,
                        blob,
                        now_iso,
                    ),
                )

            conn.execute("COMMIT")
        except Exception:
            if conn.in_transaction:
                conn.execute("ROLLBACK")
            raise
        finally:
            conn.close()

        doc = self.get_document(doc_id, safe_owner)
        logger.info(
            "knowledge_document_persisted",
            status=action_status,
            document_id=doc_id,
            chunk_count=len(chunks),
            file_type=file_type,
        )
        return {"status": action_status, "document": doc, "chunks_indexed": len(chunks)}

    def delete_document(self, doc_id: str, owner_user_id: str) -> bool:
        """Safely deletes a document and cascades deletion to all chunks and vectors."""
        safe_owner = _require_owner(owner_user_id)
        conn = self._connect()
        try:
            conn.execute("BEGIN IMMEDIATE")
            cur = conn.execute(
                "DELETE FROM rag_documents WHERE id = ? AND owner_user_id = ?",
                (doc_id, safe_owner),
            )
            deleted = cur.rowcount > 0
            conn.execute("COMMIT")
            if deleted:
                logger.info("knowledge_document_deleted", document_id=doc_id)
            return deleted
        except Exception:
            if conn.in_transaction:
                conn.execute("ROLLBACK")
            raise
        finally:
            conn.close()

    def fetch_owner_chunks(
        self,
        owner_user_id: str,
        workspace: Optional[str] = None,
        project: Optional[str] = None,
        embedding_model: Optional[str] = None,
    ) -> List[Dict[str, Any]]:
        """Fetches owner-scoped chunks joined with document metadata and optional vector blobs."""
        safe_owner = _require_owner(owner_user_id)
        clauses = ["c.owner_user_id = ?", "d.owner_user_id = ?"]
        params: List[Any] = [safe_owner, safe_owner]
        if workspace:
            clauses.append("d.workspace = ?")
            params.append(workspace)
        if project is not None:
            clauses.append("d.project = ?")
            params.append(project)
        if embedding_model:
            clauses.append("v.embedding_model = ?")
            params.append(embedding_model)

        sql = f"""
            SELECT
                c.id AS chunk_id,
                c.document_id,
                d.title,
                d.file_type,
                d.workspace,
                d.project,
                c.chunk_index,
                c.section,
                c.char_start,
                c.char_end,
                c.content,
                c.chunk_hash,
                v.vector_blob,
                v.dimension
            FROM rag_chunks c
            JOIN rag_documents d ON d.id = c.document_id
            LEFT JOIN rag_chunk_vectors v ON v.chunk_id = c.id AND v.owner_user_id = c.owner_user_id
            WHERE {' AND '.join(clauses)}
        """
        conn = self._connect()
        try:
            rows = conn.execute(sql, params).fetchall()
            return [dict(r) for r in rows]
        finally:
            conn.close()

    def check_integrity(self) -> Dict[str, Any]:
        conn = self._connect()
        try:
            integrity = [r[0] for r in conn.execute("PRAGMA integrity_check").fetchall()]
            fk_errors = conn.execute("PRAGMA foreign_key_check").fetchall()
            docs = conn.execute("SELECT COUNT(*) FROM rag_documents").fetchone()[0]
            chunks = conn.execute("SELECT COUNT(*) FROM rag_chunks").fetchone()[0]
            vectors = conn.execute("SELECT COUNT(*) FROM rag_chunk_vectors").fetchone()[0]
            return {
                "integrity": integrity,
                "foreign_key_errors": len(fk_errors),
                "document_count": docs,
                "chunk_count": chunks,
                "vector_count": vectors,
            }
        finally:
            conn.close()
