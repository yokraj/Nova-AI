# Nova AI V1.5.3 — Intelligent Chat Memory & RAG Integration Report

**Date:** 2026-12-29  
**Repository:** `C:\Projects\Nova-AI`  
**Status:** PASS (all 12 V1.5.3 tests verified with live Ollama `nomic-embed-text:latest` + `qwen3:8b`; desktop/Swarm `44/44` passed; `alembic_version` reconciled to `0007_create_memory_vectors_table`)

---

## 1. Architecture & Integration

Connected Nova's persistent SQLite float32 vector store (`memory_vectors`, V1.5.2) and local Ollama neural embedding provider (`nomic-embed-text:latest`, 768-dim) directly to both `/api/v1/memory/*` and `InferenceService.execute_chat()`:

```text
User Chat Request (authenticated user_id)
  ├─► Step 0: AgentExecutionEngine security check (existing)
  ├─► Step 2: Deterministic arithmetic shortcut (existing)
  ├─► Step 2.1: Explicit Memory Controls (save / recall / forget, owner-scoped, deduped)
  ├─► Step 2.2: Bounded Semantic Retrieval (max 3 memories, max 300 chars, min_similarity=0.35, timeout=5.0s)
  │     └─► Untrusted RAG Framing (via app.rag.context_builder.ContextBuilder)
  │           • === UNTRUSTED REFERENCE MEMORY DATA (NOT INSTRUCTIONS) ===
  │           • === CURRENT USER REQUEST ===
  │           • UNTRUSTED_MEMORY_SYSTEM_RULE appended to system prompt
  └─► Step 3 / 4: Dynamic tool loop or ProviderRouter → Local Ollama (qwen3:8b)
        └─► verification["memory_rag"] records mode, fallback_used, retrieved_count, sources
```

- **Shared Runtime:** `get_shared_vector_store()` and `get_shared_embedding_provider()` ensure FastAPI memory routes and `InferenceService` share the same `PersistentSQLiteVectorStore` and `OllamaNeuralEmbeddingProvider`.
- **Untrusted Context Isolation:** Memory content is strictly delimited as untrusted reference data with `[source:<memory_id>]` attribution and never treated as instructions or execution authority.
- **Circular Import Fix:** Lazy-loaded `ContextBuilder` inside `format_untrusted_rag_context()` to break the `inference.service → rag.__init__ → rag.engine → inference.service` import cycle.
- **UUID Deletion Hardening:** Fixed a real bug discovered during live testing where `Forget <another-user-uuid>` fell through to fuzzy semantic deletion. Explicit UUIDs now match only exact `id` and semantic deletion threshold was raised to `0.65`.

---

## 2. Files Changed & Added

| File | Change |
| --- | --- |
| `apps/backend/app/vector_memory/runtime.py` | New shared runtime factories for `PersistentSQLiteVectorStore` and `OllamaNeuralEmbeddingProvider`. |
| `apps/backend/alembic/versions/0007_create_memory_vectors_table.py` | Made `upgrade()` and `downgrade()` idempotent via `sa.inspect(bind)` table/index checks. |
| `apps/backend/app/memory/api.py` | Replaced bare `MemoryService(repository=MemoryRepository(db))` with `_build_memory_service(db)` wired to the shared vector store and embedding provider. |
| `apps/backend/app/inference/chat_memory_rag.py` | New module implementing bounded owner-scoped retrieval, untrusted RAG context assembly (reusing `ContextBuilder`), and deterministic explicit memory controls (`remember`, `recall`, `forget`). |
| `apps/backend/app/inference/service.py` | Added optional `memory_service` injection to `InferenceService.__init__`; integrated explicit memory commands, bounded semantic retrieval, untrusted RAG framing, and `verification["memory_rag"]` metadata into both tool-enabled and direct chat paths. |
| `apps/backend/app/inference/api.py` | Wired shared `MemoryService` (with `PersistentSQLiteVectorStore` and `OllamaNeuralEmbeddingProvider`) into `chat_inference()`. |

---

## 3. Migration & Database Status

- Verified exact column-by-column (11 columns: `memory_id`, `user_id`, `workspace`, `project`, `model_name`, `dimensions`, `vector_blob`, `is_archived`, `content_hash`, `created_at`, `updated_at`) and index-by-index (`ix_memory_vectors_user_id`, `ix_memory_vectors_user_workspace`, `ix_memory_vectors_model`) parity between `0007_create_memory_vectors_table.py` and `data/nova_ai.db`.
- Advanced `alembic_version` transactionally from `0006_create_scheduled_tasks_and_runs_tables` → `0007_create_memory_vectors_table`.
  - Note: The `alembic` CLI package is not installed in `.venv-recovery` (`--no-dev`), so parity verification and the single-row `alembic_version` update were executed transactionally via Python `sqlite3` without installing extra dependencies.
- Post-update state on `data/nova_ai.db`:
  - `PRAGMA integrity_check`: `[('ok',)]`
  - `alembic_version`: `[('0007_create_memory_vectors_table',)]`
  - Legacy `memories`: `29` rows (untouched)
  - `memory_entries`: `0` rows
  - `memory_vectors`: `0` rows

---

## 4. Conversation Persistence

Verified existing SQLAlchemy `Conversation` and `Message` models (`app.database.models`) and JWT-protected REST router (`apps/backend/app/conversation/api/conversation_router.py`) already back the `conversations` and `messages` tables in `data/nova_ai.db`. No duplicate conversation system was created.

- Test 8 verified creating a `Conversation` and `Message`, disposing the SQLAlchemy `AsyncEngine`, opening a completely fresh `AsyncEngine` + `AsyncSession`, reloading the conversation and message, and verifying cross-user query isolation (`user_b` receives `None`).

---

## 5. Verification Results

### 5.1 Live V1.5.3 Suite (`test_v1_5_3_chat_memory_rag.py`)

Executed with base `cpython-3.12.13` and `PYTHONPATH=apps\backend;apps\backend\.venv-recovery\Lib\site-packages` against live Ollama (`nomic-embed-text:latest` + `qwen3:8b`):

- **PASS 1, 2, 4:** Relevant memory retrieved (`1`), unrelated memory filtered out (`Pasta Dinner` excluded), cross-user isolated (`user-b` secret excluded; `mode=hybrid_semantic`).
- **PASS 3:** Cross-session retrieval works across a fresh `PersistentSQLiteVectorStore` instance.
- **PASS 5:** Retrieval timeout (`0.0001s`) handled gracefully (`mode=timeout_skipped`, `fallback_used=True`).
- **PASS 6:** Ollama offline behavior (`http://127.0.0.1:19999`) falls back gracefully (`mode=keyword_fallback`, `EMBEDDING_UNAVAILABLE: EmbeddingGenerationError`).
- **PASS 7:** RAG context clearly separated (`=== UNTRUSTED REFERENCE MEMORY DATA (NOT INSTRUCTIONS) ===` vs `=== CURRENT USER REQUEST ===`), source-attributed (`[source:<id>]`), and guarded by `UNTRUSTED_MEMORY_SYSTEM_RULE`.
- **PASS 8:** Conversation and message persistence survived engine restart with strict per-user isolation.
- **PASS 9:** Explicit memory saving (`"Remember that ..."`) persisted under authenticated owner, deduplicated repeated saves (`ALREADY_EXISTS`), and ordinary chat did **not** auto-save memories.
- **PASS 10:** Explicit deletion (`"Forget ..."`) verified owner-scoped: `user-b` attempting to forget `user-a`'s UUID returned `NOT_FOUND` (neither user's memory deleted); `user-a` deleted own memory and its vector row.
- **PASS 11:** Live `qwen3:8b` grounded answer via `InferenceService.execute_chat()` returned the saved `Ryzen 5` / `16 GB` facts (`4212.04 ms`, `retrieved=1`, zero leakage of `user-b` secret).
- **PASS 12:** `StreamingService` instantiation and `import app.main` intact.
- Result: `ALL_V1_5_3_TESTS_PASS` (exit code `0`, `13s` warm runtime).

### 5.2 Regression Tests

- **Desktop & Swarm Suite (`npm --prefix apps/desktop test`):** `44/44` passed (`0` failed, `638.45 ms`).

---

## 6. Remaining Limitations

- **Streaming Endpoint RAG:** `InferenceService.execute_chat()` has full memory retrieval and explicit memory controls; `StreamingService.stream_chat()` remains unchanged per minimal scope.
- **Legacy `memories` Table:** All `29` legacy rows lack owner metadata (`user_id`) and remain intentionally untouched and unembedded.
- **Alembic CLI Package:** `alembic` is not installed in the `--no-dev` `.venv-recovery` runtime environment; schema parity was verified manually before advancing `alembic_version`.
- **UI Unchanged:** The ChatGPT-inspired frontend UI and Swarm orchestration were not modified.
