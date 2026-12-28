# Nova AI — V1.2.5.3 Environment & Authentication Readiness Audit

**Date:** 2026-12-28  
**Repository:** `C:\Projects\Nova-AI`  
**Mode:** Strictly Read-Only (zero source edits, zero env deletions, zero token generation, zero Git operations)

---

## 1. Python Compatibility & `.venv` Repair Recommendation

### Evidence
- `apps/backend/pyproject.toml`: **`requires-python = ">=3.12"`**
  - Key native dependencies: `asyncpg>=0.29.0`, `python-jose[cryptography]>=3.3.0`, `passlib[bcrypt]>=1.7.4`, `psycopg[binary]>=3.1.18`, `pydantic>=2.6.0`, `sqlalchemy>=2.0.29`, `fastapi>=0.110.0`, `uvicorn>=0.28.0`.
- `apps/backend/uv.lock`: **present** (`True`).
- `apps/backend/.venv/pyvenv.cfg`:
  - `uv = 0.11.28`
  - `version_info = 3.14.6`
  - `home = C:\Users\YOKRAJ M S R\AppData\Local\Programs\Python\Python314` (`python.exe` currently missing).
- Installed interpreters on this host:
  - Python `3.11.15` (`uv`) — **incompatible** with `requires-python = ">=3.12"`.
  - Python `3.15` (`pythoncore-3.15-64`) — **higher risk** for prebuilt native wheels (`asyncpg`, `bcrypt`, `cryptography`, `psycopg`).

### Exact Safest Repair Procedure
1. **Reinstall Python `3.14.x` (ideally `3.14.6`)** at `C:\Users\YOKRAJ M S R\AppData\Local\Programs\Python\Python314` (or install Python `3.12`/`3.13` via `uv python install 3.12`), **preserving** `apps/backend/data`, `.env`, and `uv.lock`.
2. Re-sync using `uv sync` from `apps/backend/` against the existing `uv.lock` without upgrading/downgrading pinned dependencies.
3. Verify startup with `apps\backend\.venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8000` and probe `GET /openapi.json`.

---

## 2. Backend Authentication Audit

- Existing FastAPI auth router: `apps/backend/app/identity/api/auth_router.py` (`prefix="/auth"`, mounted under `/api/v1`).
  - `POST /api/v1/auth/register`
  - `POST /api/v1/auth/login` → returns JWT (`LoginResponse`)
  - `POST /api/v1/auth/refresh`
  - `POST /api/v1/auth/logout`
- Memory endpoint: `apps/backend/app/memory/api.py`
  - `GET /api/v1/memory/search?query=...&limit=...&workspace=...` guarded by `PermissionChecker("memory:read")`.
- **Missing dependency in Electron main:** `apps/desktop/src/main.ts` currently holds only ephemeral CSPRNG secrets for local `NativeBridgeServer`. It has **no** FastAPI user login, refresh, or main-process JWT store.

---

## 3. Minimal Proposed Integration Architecture

```text
User signs in (optional)
  → IPC (credentials passed once, never stored in renderer localStorage)
  → Electron main calls POST /api/v1/auth/login
  → Main stores access/refresh JWT in memory only (never returned over IPC)
  → On Swarm start, main instantiates SwarmMemoryBridge({ baseUrl, authToken })
  → GET /api/v1/memory/search (strictly read-only, <=5 items, <=300 chars, 2s timeout)
  → Tagged untrustedReference: true → passed into SwarmLlmPlanner user message
  → Validated via validateSwarmPlan() → ApprovedTaskLedger → NativeBridgeServer
```

- **Token lifecycle:** Hold JWT in main-process memory only; clear on logout/shutdown; refresh on `401` or fail closed gracefully (Swarm continues without memory context).
- **IPC boundary:** Expose only `login`, `logout`, and `{ authenticated: boolean }` status — **never** return raw JWTs to React.
- **Security risks mitigated:** No hardcoded credentials, no renderer secret exposure, no RBAC bypass, no prompt-injection authority.

---

## 4. Acceptance Criteria to Close V1.2.5

1. Compatible Python (`3.14.6` restored or `3.12`/`3.13` via `uv`) starts FastAPI cleanly.
2. Live unauthenticated `GET /api/v1/memory/search` returns `401`/`403`; valid `memory:read` JWT returns `200`.
3. Main-process-only token provider instantiates `SwarmMemoryBridge` without exposing JWTs to React or LLM prompts.
4. End-to-end live Electron Swarm run demonstrates bounded `untrustedReference: true` memory context delivered to `SwarmLlmPlanner`.
