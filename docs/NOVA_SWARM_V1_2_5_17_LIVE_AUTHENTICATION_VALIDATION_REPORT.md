# Nova AI — V1.2.5.17 Live Account Authentication Validation Report

**Date:** 2026-12-28  
**Repository:** `C:\Projects\Nova-AI`  
**Git operations:** None (per request)  
**Final Verdict:** **PARTIAL** *(precondition not met: `users` table still contains `0` rows, and neither FastAPI nor Electron CDP is running)*

---

## 1. Check Classification Table

| Check | Classification | Observed Evidence |
| --- | --- | --- |
| Read-only DB check (`data/nova_ai.db?mode=ro`) | **LIVE PASS (count verified)** | `USERS_COUNT: 0`, `MEMORIES_COUNT: 29`, `MEMORY_ENTRIES_COUNT: 0` |
| FastAPI server (`127.0.0.1:8000`) | **NOT TESTED** | `BACKEND_ONLINE=False` |
| Electron CDP (`127.0.0.1:9222`) | **NOT TESTED** | `ELECTRON_CDP_ONLINE=False` |
| `BackendAuthManager` reports `authenticated=true` | **NOT TESTED** | No running authenticated session; `USERS_COUNT: 0` |
| Token non-disclosure in renderer/`localStorage` | **MOCKED PASS / LIVE UI PASS (V1.2.5.16)** | `21/21` unit tests pass; live UI `localStorageHasJwt: false`, `hasSecretKeys: null` |
| Authenticated `GET /api/v1/memory/search` via `SwarmMemoryBridge` | **NOT TESTED** | Requires registered user & running FastAPI |
| Logout clears in-memory session & skips subsequent retrieval | **MOCKED PASS (V1.2.5.12/13)** | Covered by `backendAuthManager.test.ts` |

---

## 2. Exact Next Steps for User

1. Start FastAPI backend:
   ```powershell
   cd C:\Projects\Nova-AI\apps\backend
   .\.venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8000
   ```
2. Start Nova Desktop (unset `ELECTRON_RUN_AS_NODE` if present):
   ```powershell
   cd C:\Projects\Nova-AI\apps\desktop
   Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
   $env:NODE_ENV='production'
   .\node_modules\.bin\electron.cmd . --remote-debugging-address=127.0.0.1 --remote-debugging-port=9222
   ```
3. Navigate to `#/auth`, register an account on **Create Account**, then sign in on **Sign In**.
4. Re-run V1.2.5.17 to capture the live authenticated `GET /api/v1/memory/search` and logout checks.

No accounts were fabricated, no credentials were printed, no database records were modified, and no Git operations were performed.
