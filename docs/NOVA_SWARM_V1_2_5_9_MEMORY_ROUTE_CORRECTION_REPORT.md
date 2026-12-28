# Nova AI — V1.2.5.9 Memory Route Prefix Correction Report

**Date:** 2026-12-28  
**Repository:** `C:\Projects\Nova-AI`  
**Git operations:** None (per request)  
**Verdict:** **PASS**

Removed the confirmed duplicate `/api/v1` router prefix from `memory` and all 6 affected sibling routers mounted under `v1_router`, and verified live on CPython `3.12.13` FastAPI that `/api/v1/memory/search` is mounted, guarded by `401` when unauthenticated, and zero `/api/v1/api/v1/*` routes remain.

---

## 1. Confirmed Duplicate Prefixes Fixed (7 Routers)

| File | Before | After |
| --- | --- | --- |
| `apps/backend/app/memory/api.py:26` | `prefix="/api/v1/memory"` | `prefix="/memory"` |
| `apps/backend/app/code_intelligence/api.py:32` | `prefix="/api/v1/repositories"` | `prefix="/repositories"` |
| `apps/backend/app/context_engine/api.py:28` | `prefix="/api/v1/context"` | `prefix="/context"` |
| `apps/backend/app/knowledge_graph/api.py:30` | `prefix="/api/v1/graph"` | `prefix="/graph"` |
| `apps/backend/app/platform_validation/api.py:18` | `prefix="/api/v1/validation"` | `prefix="/validation"` |
| `apps/backend/app/rag/api.py:16` | `prefix="/api/v1/rag"` | `prefix="/rag"` |
| `apps/backend/app/vector_memory/api.py:27` | `prefix="/api/v1/vectors"` | `prefix="/vectors"` |

All handlers, RBAC permissions (`PermissionChecker`), authentication dependencies, and request/response schemas were preserved unchanged.

---

## 2. Live FastAPI Verification Evidence (CPython `3.12.13`) — **PASS**

```text
HEALTH_STATUS=200
OPENAPI_STATUS=200
DOUBLE_PREFIX_COUNT=0
SEARCH_MOUNTED=True
UNAUTH_NEW_ROUTE=401
OLD_DOUBLE_ROUTE=404
```

- `GET http://127.0.0.1:8000/api/v1/health` → **`200`**
- `GET http://127.0.0.1:8000/api/v1/openapi.json` → **`200`** (`0` double-prefixed routes remain; `/api/v1/memory/search` is mounted)
- `GET http://127.0.0.1:8000/api/v1/memory/search?query=test&limit=5` (unauthenticated) → **`401`** (fail closed)
- `GET http://127.0.0.1:8000/api/v1/api/v1/memory/search?query=test&limit=5` → **`404`** (old duplicate removed)

`SwarmMemoryBridge` (`apps/frontend/src/features/swarm/context/swarmMemoryBridge.ts`) targets `${baseUrl}/api/v1/memory/search?...`, which now matches the live mounted FastAPI route exactly.

---

## 3. Restrictions Preserved

- No database or memory mutations.
- No authentication bypass or fake JWTs.
- No unrelated refactoring; no Git operations.
