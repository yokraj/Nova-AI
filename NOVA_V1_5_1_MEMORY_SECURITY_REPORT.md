# Nova AI V1.5.1 — Memory Security & Data Unification Report

**Repository:** `C:\Projects\Nova-AI`  
**Reference:** [NOVA_V1_5_MEMORY_AGENT_AUDIT.md](NOVA_V1_5_MEMORY_AGENT_AUDIT.md)  
**Date:** 2026-12-29  
**Overall Verdict:** **PASS** (Per-user ownership isolation enforced at query level across every `/api/v1/memory/*` endpoint; legacy reconciliation helper implemented, idempotent, and verified; all `29` legacy rows with no owner metadata left untouched without guessing.)

---

## 1. Authoritative Claim & Schema Inspection

- **Authoritative identity claim:** `claims["user_id"]` extracted exclusively from `PermissionChecker(...)` (verified HS256 JWT `sub` claim in [rbac.py](apps/backend/app/identity/infrastructure/rbac.py)).
- **`memories` (legacy, `29` rows):** Columns: `id`, `content`, `memory_type`, `metadata_json`, `importance_score`, `embedding`, `created_at`, `updated_at`. **No `user_id` column.** All `29` rows checked for `user_id` / `owner_id` / `created_by` / `sub` in `metadata_json` → **`0` matched**.
- **`memory_entries` (active, `0` rows):** Has explicit `user_id VARCHAR(100)` column.

---

## 2. Files Changed

| File | Change |
|---|---|
| [repository.py](apps/backend/app/memory/repository.py) | Added query-level `user_id` scoping to `get_entry_by_id`, `update_entry`, `delete_entry`, and `get_statistics_counts`; blocked mutating `user_id` on update. |
| [memory_manager.py](apps/backend/app/memory/memory_manager.py) | Threaded `owner_user_id` through create/update/delete/archive/pin/restore; always overrides `schema.user_id` on create and strips `user_id` on update. |
| [memory_search.py](apps/backend/app/memory/memory_search.py) | Threaded `user_id` through `search_text()`. |
| [service.py](apps/backend/app/memory/service.py) | Threaded `owner_user_id` through `MemoryService` CRUD, search, and `get_statistics()` (fixed `MemoryStatisticsSchema` field names caught by live test). |
| [api.py](apps/backend/app/memory/api.py) | Derived `owner_user_id = _require_owner_user_id(claims)` on **all 11** `/api/v1/memory/*` endpoints (`POST /`, `GET /search`, `GET /statistics`, `GET /workspaces/{name}`, `GET /projects/{name}`, `GET /{id}`, `PUT /{id}`, `DELETE /{id}`, `POST /{id}/archive`, `POST /{id}/pin`, `POST /{id}/restore`). Cross-user access returns `404` without leaking record existence. |
| [legacy_reconciliation.py](apps/backend/app/memory/legacy_reconciliation.py) *(new)* | Non-destructive, idempotent reconciliation helper (`reconcile_legacy_memories(db_path, dry_run)`). Only migrates rows whose `metadata_json` carries a verified owner matching an existing `users.id`, deduplicates via `metadata_json["legacy_memory_id"]`, and never deletes or modifies legacy rows. |

---

## 3. Legacy Reconciliation Status

- **Live DB dry-run (`data/nova_ai.db`):**
  - `total_legacy`: `29`
  - `reconciled`: `0`
  - `skipped_duplicates`: `0`
  - **`unresolved`: `29`** (all 29 rows lack any `user_id`/`owner_id`/`created_by`/`sub` metadata — **left completely untouched** per policy never to guess ownership).

---

## 4. Test Results

| Test | Result | Evidence |
|---|---|---|
| User A create with spoofed `user_id="user-b"` | **PASS** | `PASS: spoof_blocked_on_create` (stored `user_id == "user-a"`). |
| User A read & search own memory | **PASS** | `PASS: user_a_read_and_search`. |
| User B read / search / update / archive / pin / restore / delete User A's memory | **PASS** | `PASS: cross_user_isolation_all_ops` (`None` / `[]` / `MemoryNotFoundError` / `False`; User A's record intact). |
| Per-user statistics scoping | **PASS** | `PASS: stats_scoped_per_user` (`user-a: 1`, `user-b: 0`). |
| Unauthenticated `/api/v1/memory/search` (live FastAPI) | **PASS** | `LIVE_UNAUTH_STATUS=401`. |
| `app.memory.api` import | **PASS** | `MEMORY_API_IMPORT_OK`. |
| Live DB reconciliation dry-run | **PASS** | `29` legacy rows preserved untouched (`reconciled: 0`, `unresolved: 29`). |
| Temp DB idempotent reconciliation (`run1` + `run2`) | **PASS** | `run1`: `reconciled: 1, unresolved: 1, skipped_duplicates: 0`; `run2`: `reconciled: 0, unresolved: 1, skipped_duplicates: 1`; legacy rows untouched (`2`). |
| Frontend TypeScript (`tsc --noEmit`) | **PASS** | `TSC_EXIT=0`. |

---

## 5. Remaining Limitations & Next Step

- **Restart FastAPI** so the live server on `127.0.0.1:8000` loads the updated `app/memory/*` modules.
- All `29` legacy `memories` rows have no owner identity and remain untouched in the legacy table (awaiting explicit owner assignment only if the user ever chooses to claim them).
- Vector persistence (`memory_vectors`) and real semantic search are intentionally deferred to **V1.5.2**.
