# Nova AI — V1.2.5.7 Backend Dependency Inventory & Repair Report

**Date:** 2026-12-28  
**Repository:** `C:\Projects\Nova-AI`  
**Git operations:** None (per request)  
**Verdict:** **PARTIAL** *(all 4 missing direct runtime dependencies declared, locked, and synced cleanly into Python 3.12.13 with zero wheel errors; FastAPI passed `vector_memory`, `rag`, `inference`, and `intelligence` before hitting a single remaining Python 3.12 eager-annotation `NameError` for `Any` in `app/security/middleware.py:27`)*

---

## 1. Old vs. New Environment Comparison

- **Preserved `.venv.py314-broken`:** `63` dist-info packages
- **Fresh `.venv` (Python 3.12.13) before fix:** `35` dist-info packages
- **Missing count:** `28` packages

### Classification of the 28 Missing Packages
- **Direct runtime dependencies imported in `apps/backend/app/` (4 — declared):**
  - `httpx` — `12` direct imports (old: `0.28.1` → locked: `0.29.0`)
  - `psutil` — `13` direct imports (old: `7.2.2` → locked: `7.2.2`)
  - `websockets` — `1` direct import (old: `17.4` → locked: `17.4`)
  - `edge-tts` — `1` direct import (old: `7.4.2` → locked: `7.4.3`)
- **Transitive dependencies automatically resolved by `uv lock` (11):** `aiohappyeyeballs`, `aiohttp`, `aiosignal`, `attrs`, `certifi`, `frozenlist`, `httpcore`, `multidict`, `propcache`, `tabulate`, `yarl`.
- **Dev / test / optional packages NOT blindly added (13):** `pytest`, `pytest-asyncio`, `iniconfig`, `pluggy`, `pygments`, `pip`, `alembic`, `mako`, `markupsafe`, `packaging`, `dnspython`, `email-validator`, `python-multipart`.

---

## 2. Exact `pyproject.toml` & `uv.lock` Changes

Added to `apps/backend/pyproject.toml`:
```toml
    "httpx>=0.28.1",
    "psutil>=7.2.2",
    "websockets>=14.0",
    "edge-tts>=7.0.0",
```

Executed `uv lock && uv sync --locked --python 3.12`:
- `Resolved 50 packages`
- `Installed 16 packages in 137ms` (zero unrelated upgrades; zero wheel failures).
- `.venv.py314-broken`, `.env`, databases, and memory data preserved untouched.

---

## 3. Startup Verification Result — **BLOCKED (1 Typing Import)**

Ran `uvicorn app.main:app --host 127.0.0.1 --port 8000` on Python `3.12.13`:
- Progressed cleanly past `vector_memory`, `rag`, `inference`, and `intelligence`.
- Exact remaining traceback:
  ```text
  File "C:\Projects\Nova-AI\apps\backend\app\security\middleware.py", line 22, in <module>
      class DashboardSecurityMiddleware(BaseHTTPMiddleware):
  File "C:\Projects\Nova-AI\apps\backend\app\security\middleware.py", line 27, in DashboardSecurityMiddleware
      app: Any,
           ^^^
  NameError: name 'Any' is not defined. Did you mean: 'any'?
  ```
- Stopped cleanly per constraints before making the next source edit.

---

## 4. Recommended Next Step

Add `Any` to the `typing` import in `apps/backend/app/security/middleware.py`, then re-run live FastAPI startup, `GET /openapi.json`, and unauthenticated `GET /api/v1/memory/search` (`401`/`403`) checks.
