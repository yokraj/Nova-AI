# Nova AI V1.5.2 — Persistent Vector Memory & Real Semantic Search Report

**Date:** 2026-12-29  
**Repository:** `C:\Projects\Nova-AI`  
**Status:** PASS (all 11 V1.5.2 tests verified with live Ollama `nomic-embed-text:latest`, V1.5.1 regression tests passed, desktop `44/44` passed)

---

## 1. Summary

Replaced the in-memory vector store and simulated semantic text fallback with a real, persistent, SQLite-backed float32 BLOB vector store (`memory_vectors`) powered by Nova's existing local Ollama embedding provider (`nomic-embed-text:latest`, 768 dimensions), with strict per-user ownership isolation and full lifecycle synchronization.

No new native dependencies (ChromaDB/FAISS) were introduced. All vector storage, packing, cosine similarity, and content hashing use Python standard library modules (`sqlite3`, `struct`, `math`, `hashlib`).

---

## 2. Changed & Added Files

| File | Change |
| --- | --- |
| `apps/backend/alembic/versions/0007_create_memory_vectors_table.py` | Reversible Alembic migration (`upgrade` / `downgrade`) creating `memory_vectors` and indexes `ix_memory_vectors_user_id`, `ix_memory_vectors_user_workspace`, `ix_memory_vectors_model`. |
| `apps/backend/app/vector_memory/sqlite_vector_store.py` | Zero-extra-dependency `PersistentSQLiteVectorStore` with IEEE-754 float32 BLOB pack/unpack, NaN/Inf/empty/dimension validation, owner-checked upsert (duplicate prevention), content-hash lookup, archive toggle, delete, count, and SQL-scoped deterministic cosine search. |
| `apps/backend/app/memory/memory_search.py` | Replaced simulated semantic fallback with `search_semantic_with_metadata()` hybrid ranking (`0.75 * cosine + 0.25 * keyword_hit`), returning explicit `mode: "keyword_fallback"` and `fallback_used: True` when embeddings are unavailable. Fixed response field assignment to use `MemoryEntryResponse.calculated_score`. |
| `apps/backend/app/memory/memory_manager.py` | Added optional `vector_store` and `embedding_provider` injection and `_sync_vector()` helper (skips unresolved `system_user` ownership and unchanged `content_hash`; syncs create, update, archive, restore, and delete). |
| `apps/backend/app/memory/service.py` | Added optional `vector_store` and `embedding_provider` parameters to `MemoryService.__init__`, forwarding them into `MemoryManager` and `MemorySearch` while preserving backward compatibility for existing callers. |

---

## 3. Database Schema & Non-Destructive Initialization

Table `memory_vectors` was initialized non-destructively on `C:\Projects\Nova-AI\data\nova_ai.db`:

- `memory_id` (`TEXT PRIMARY KEY`) — prevents duplicate rows per memory.
- `user_id` (`TEXT NOT NULL`) — authoritative owner scope enforced in SQL and upsert checks.
- `workspace` (`TEXT NOT NULL DEFAULT 'Nova'`), `project` (`TEXT`)
- `model_name` (`TEXT NOT NULL`), `dimensions` (`INTEGER NOT NULL`)
- `vector_blob` (`BLOB NOT NULL`) — little-endian float32 array (`768 * 4 = 3072` bytes for `nomic-embed-text:latest`).
- `is_archived` (`INTEGER NOT NULL DEFAULT 0`), `content_hash` (`TEXT`)
- `created_at` (`TEXT NOT NULL`), `updated_at` (`TEXT NOT NULL`)

Verification on `data/nova_ai.db`:
- `PRAGMA integrity_check`: `[('ok',)]`
- Legacy `memories` rows: `29` (untouched; all lack owner metadata)
- `memory_entries` rows: `0`
- `memory_vectors` rows: `0`
- `alembic_version`: `0006_create_scheduled_tasks_and_runs_tables` (table created via `CREATE TABLE IF NOT EXISTS` in `PersistentSQLiteVectorStore`; migration `0007` is ready for Alembic pipelines)

---

## 4. Verification Results

### 4.1 Live Ollama V1.5.2 Suite (`test_v1_5_2_vector_memory.py`)

Executed with base `cpython-3.12.13` and `PYTHONPATH=apps\backend;apps\backend\.venv-recovery\Lib\site-packages` against live Ollama at `http://127.0.0.1:11434`:

- **PASS 1–2:** Real `nomic-embed-text:latest` embedding generation (`768`-dim, `11657.2 ms` including cold load).
- **PASS 3:** Persistent SQLite float32 BLOB storage (`typeof='blob'`, `length=3072`, `dimensions=768`).
- **PASS 4:** Restart persistence across fresh `PersistentSQLiteVectorStore` instance (`similarity=1.0`).
- **PASS 5:** Cosine similarity mathematical correctness (identical, orthogonal, opposite, zero-vector, dimension mismatch).
- **PASS 6:** Real semantic retrieval of differently worded text: query `"computer processor and hardware specs"` ranked `"Workstation Details"` (`"My workstation runs AMD Ryzen 5 with 16 GB RAM"`) first (`calculated_score=0.487185`, `mode=hybrid_semantic`, `fallback_used=False`).
- **PASS 7:** Cross-user isolation (`user-a` cannot see `user-b` memories; cross-user overwrite raises `PermissionError`).
- **PASS 8:** Lifecycle sync: unchanged content update skipped re-embed via `content_hash`, content update re-embedded once, archive hid entry from semantic search, restore returned entry, delete removed vector without orphans.
- **PASS 9:** Duplicate prevention (`upsert` keeps `count=1`).
- **PASS 10:** Ollama offline honest fallback (`mode="keyword_fallback"`, `fallback_used=True`, `reason="EMBEDDING_UNAVAILABLE: EmbeddingGenerationError"`).
- **PASS 11:** Empty/NaN/Inf vectors, dimension mismatches, and model mismatches rejected cleanly.
- Result: `ALL_V1_5_2_TESTS_PASS` (exit code `0`).

### 4.2 Regression Tests

- **V1.5.1 Memory Security (`test_v1_5_1_memory_security.py`):** `ALL_V1_5_1_TESTS_PASS` (exit code `0`).
- **Desktop Suite (`npm --prefix apps/desktop test`):** `44/44` passed (`0` failed, `847.37 ms`).

---

## 5. Known Limitations & Deferred Scope

- **Chat / RAG Integration (V1.5.3):** Memory retrieval is intentionally not connected to the chat pipeline yet.
- **Legacy `memories` Table:** All `29` legacy rows lack owner metadata (`user_id`) and remain intentionally untouched and unembedded.
- **Alembic Stamp:** `data/nova_ai.db` remains stamped at `0006_create_scheduled_tasks_and_runs_tables` because `memory_vectors` was initialized non-destructively via `PersistentSQLiteVectorStore._ensure_schema()`.
- **UI & Swarm:** Unmodified per V1.5.2 scope.
