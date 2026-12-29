# Nova AI V1.5 — Memory Intelligence & Agent Orchestration Audit

**Repository:** `C:\Projects\Nova-AI`  
**Date:** 2026-12-29  
**Mode:** STRICT READ-ONLY AUDIT (zero source modifications, zero DB mutations, zero feature implementation).

---

## 1. Executive Summary

Nova AI has an **excellent, battle-tested Swarm Agent Orchestration engine** (`44/44` desktop tests passing) and **well-structured Memory/Vector/RAG module scaffolds**, **but Memory and RAG are currently split/disconnected in production**:
- `/api/v1/memory/*` uses `memory_entries` (`0` rows), while legacy `memories` holds `29` rows.
- `MemorySearch.search_semantic()` is a **simulated text fallback**.
- `VectorStore._initialize_backend()` **always** returns an **in-memory** Python dict (`SQLiteVectorStoreBackend._store = {}`), losing all vectors on restart. **ChromaDB is not implemented.**
- `InferenceService.execute_chat()` does **not** retrieve from Memory or `HybridRAGEngine`.
- `/api/v1/memory/*` enforces RBAC (`memory:read`/`write`) but does **not** scope records by authenticated `user_id`.

---

## 2. Capability Classification Matrix

### A. Memory System

| Capability | Status | Evidence / Relevant File |
|---|---|---|
| SQLite schema & integrity | **PASS** | `PRAGMA integrity_check: [('ok',)]`; Alembic `0006_create_scheduled_tasks_and_runs_tables`. |
| Memory CRUD REST API (`/api/v1/memory/*`) | **PASS** | [api.py](apps/backend/app/memory/api.py) implements create, search, get, update, delete, archive, pin, restore, workspace, project, stats. |
| RBAC gating on Memory endpoints | **PASS** | `GET /api/v1/memory/search` (unauth) → `HTTP 401`. |
| Per-user ownership isolation (`user_id` scoping) | **FAIL** | [api.py](apps/backend/app/memory/api.py) never reads `claims["user_id"]` on CRUD/search — any authenticated `user` role shares the same memory namespace. |
| Semantic search (`MemorySearch.search_semantic`) | **FAIL** | [memory_search.py](apps/backend/app/memory/memory_search.py#L34-L37) contains `# Simulated semantic text fallback` calling `search_text()`. |
| Unified memory table | **PARTIAL** | Legacy `memories: 29`, enterprise `memory_entries: 0`, `conversation_memories: 0`, `project_memories: 0`, `workspace_memories: 0`, `memory_user_preferences: 0`. |
| Duplicate & outdated memory handling | **PARTIAL** | `memory_cleanup.py` and `memory_compression.py` exist as scaffolds; not wired into automatic chat ingestion. |
| Cross-session conversation context | **NOT IMPLEMENTED** | `conversations: 0`; `InferenceService.execute_chat()` only reads `request.messages` from the active frontend session. |

### B. RAG & Vector Memory

| Capability | Status | Evidence / Relevant File |
|---|---|---|
| Local embedding model (`nomic-embed-text:latest`) | **PASS** | Verified live co-loaded with `qwen3:8b`: `768`-dim, **`122.4 ms` warm** (`37.9s` cold load), `0.32 GB` VRAM. |
| Vector store persistence | **FAIL** | [vector_store.py](apps/backend/app/vector_memory/vector_store.py#L37-L41) stores vectors in `self._store: Dict = {}` (volatile RAM, wiped on restart). `data/vector_store` does not exist. |
| ChromaDB backend | **NOT IMPLEMENTED** | [vector_store.py](apps/backend/app/vector_memory/vector_store.py#L122-L124) `_initialize_backend()` unconditionally returns `SQLiteVectorStoreBackend()` regardless of `VectorConfig.vector_store_backend`. |
| Hybrid RAG module (`HybridRAGEngine`) | **PARTIAL** | [engine.py](apps/backend/app/rag/engine.py) exists with context builder, optimizer, grounding rules, and citation generator, **but is not called by Chat (`InferenceService`)**. |
| RAG citation / untrusted separation | **PASS (design)** | `HybridRAGEngine` separates `=== GROUNDING CONTEXT ===` from `=== CURRENT USER REQUEST ===`; `SwarmMemoryBridge` tags all items `untrustedReference: true`. |
| `vector_indexes` / `memory_chunks` populated | **NOT IMPLEMENTED** | SQLite counts: `vector_indexes: 0`, `memory_chunks: 0`, `graph_entities: 0`, `graph_relationships: 0`. |

### C. Agent Orchestration (Swarm)

| Capability | Status | Evidence / Relevant File |
|---|---|---|
| Local LLM planning (`SwarmLlmPlanner`) | **PASS** | Verified via `44/44` desktop tests; native Ollama `/api/chat` with `think: false`, bounded JSON. |
| Strict DAG & capability validation (`SwarmPlanValidator`) | **PASS** | Enforces max 20 tasks, cycle check, tool schemas, `enforceAgentCapabilities: true`. |
| Agent selection & ownership (`SwarmAgentSelector`) | **PASS** | Registered roster only; fail-closed on unsupported capabilities. |
| Agent-to-agent handoffs (`SwarmCommunicator`, `SwarmContextStore`) | **PASS** | Verified-only upstream outputs passed to downstream tasks. |
| Parallel waves, cancellation, timeouts, retries | **PASS** | End-to-end `AbortSignal` propagation; max 2 retries; `TIMED_OUT` vs `CANCELLED` vs `FAILED`. |
| Approval & risk enforcement | **PASS** | `runId:taskId:argsHash` single-use HMAC-SHA256 `nbappr_v1` tokens; fail-closed. |
| Persistent history, recovery claims, reconciliation | **PASS** | `SwarmHistoryStore` schema **v3** in `data/nova_ai.db` (`swarm_schema_migrations: 3`). |
| Live `SwarmMemoryBridge` end-to-end with populated memories | **NOT VERIFIED** | Read-only GET bridge passes unit tests (`BackendAuthManager` 401 refresh / 403 skip); `memory_entries: 0` prevents live non-empty recall verification. |

### D. Memory ↔ Agent / Chat Integration

| Integration | Status | Evidence |
|---|---|---|
| Swarm → read-only Memory (`SwarmMemoryBridge`) | **PASS (unit) / PARTIAL (live)** | Wired in Electron main with `BackendAuthManager`; bounded to `5` results × `300` chars × `2s` timeout, `untrustedReference: true`. Needs populated `memory_entries` and `user_id` scoping. |
| Chat (`InferenceService`) → Memory retrieval | **NOT IMPLEMENTED** | [service.py](apps/backend/app/inference/service.py) has zero imports/calls to `MemoryService` or `HybridRAGEngine`. |
| Chat / Completed tasks → automatic Memory save | **NOT IMPLEMENTED** | Neither `InferenceService` nor `SwarmOrchestrator` writes verified summaries back into `memory_entries` (intentionally read-only in V1.2.5). |
| Memory relevance filtering (preventing noise) | **PARTIAL** | `SwarmMemoryBridge` bounds count/length, but keyword-only `search_text` cannot filter semantically irrelevant entries. |

---

## 3. Confirmed Bugs Summary

1. **`memory_search.py:34-37`:** `search_semantic()` is a placeholder calling `search_text()`.
2. **`vector_store.py:37-41, 122-124`:** `SQLiteVectorStoreBackend` is in-memory only (`self._store = {}`), and `_initialize_backend()` ignores `vector_store_backend` (ChromaDB/FAISS never instantiated).
3. **`memory/api.py`:** Missing `user_id` claim scoping on memory CRUD/search endpoints.
4. **Split tables:** `memories: 29` (legacy) vs `memory_entries: 0` (active API).
5. **Disconnected Chat pipeline:** `InferenceService.execute_chat()` never injects retrieved Memory/RAG context.

---

## 4. Test & Evidence Summary

- **Desktop regression suite:** **`44 / 44 PASS`** (`730 ms`) — covers `BackendAuthManager`, `SwarmMemoryBridge`, `SwarmLlmPlanner`, `SwarmPlanValidator`, `SwarmOrchestrator`, `SwarmTraceCollector`, and `SwarmHistoryStore`.
- **SQLite read-only audit (`data/nova_ai.db`):** `PRAGMA integrity_check: [('ok',)]`; `users: 2`, `inference_requests: 145`, `memories: 29`, `memory_entries: 0`, `conversations: 0`, `missions: 8`, `swarm_schema_migrations: 3`, `vector_indexes: 0`, `memory_chunks: 0`.
- **Local embeddings:** `nomic-embed-text:latest` verified live (`768`-dim, `122.4 ms` warm / `37.9s` cold alongside `qwen3:8b`).
- **Live auth gate:** `GET /api/v1/memory/search` (unauth) → `HTTP 401`.
- **No existing memories or data were modified or deleted.**

---

## 5. Prioritized V1.5 Implementation Plan (Recommended Sequence)

1. **V1.5.1 — Memory Security & Table Unification (P0):**
   - Scope all `/api/v1/memory/*` endpoints by authenticated `claims["user_id"]` (cross-user isolation tests).
   - Provide a safe, non-destructive read/import bridge (or migration) reconciling the `29` existing `memories` rows with `memory_entries`.
2. **V1.5.2 — Persistent SQLite Vector Store + Real Semantic Search (P0):**
   - Replace in-memory `self._store = {}` in `SQLiteVectorStoreBackend` with a real SQLite table (`memory_vectors` using `nomic-embed-text` `768`-dim BLOB/JSON + cosine similarity) so zero extra dependencies (like ChromaDB native wheels on Windows) are required and vectors survive restarts.
   - Replace the `# Simulated semantic text fallback` in `MemorySearch.search_semantic()` with real vector + keyword hybrid ranking (falling back honestly to keyword-only when Ollama embeddings are offline).
3. **V1.5.3 — Chat ↔ Memory & RAG Context Integration (P1):**
   - Wire bounded, untrusted-tagged memory retrieval into `InferenceService.execute_chat()` (`top_k=3`, `max_chars=300`, similarity threshold, `1.5s` timeout) with explicit source citations and zero prompt-injection risk.
   - Persist conversations & optional user-approved memory extraction ("Remember this").
4. **V1.5.4 — Swarm Closed-Loop Memory (P1):**
   - Keep `SwarmMemoryBridge` read-only by default during planning, add relevance-score threshold filtering, and optionally save verified run summaries as tagged project memories.
5. **V1.5.5 — Live End-to-End V1.5 Acceptance (P2):**
   - Verify cross-user isolation, restart persistence of vectors, semantic recall accuracy, Chat memory citations, and Swarm memory-assisted planning on real `qwen3:8b` + `nomic-embed-text`.
