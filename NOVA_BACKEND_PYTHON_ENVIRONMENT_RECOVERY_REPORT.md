# Nova AI — Backend Python Environment Recovery Report

**Repository:** `C:\Projects\Nova-AI`  
**Backend:** `C:\Projects\Nova-AI\apps\backend`  
**Date:** 2026-12-29  
**Overall Status:** **PASS (Backend Recovery & Startup Script)** / **PARTIAL (Signed-in UI Regression Pending)**

---

## 1. Root Cause & Confirmed Windows Application Control Findings

- **Exact Error:** Windows Application Control policy blocked executable (`OS error 4551`) on `uv`-generated virtual-environment trampoline stubs (`Scripts\python.exe`).
- **Distinction:** This is an **OS execution policy restriction**, **not** a Python package compatibility error.
- **Authenticode & Execution Matrix:**

| Executable | Signature Status | Launches? | Notes |
|---|---|---|---|
| `apps\backend\.venv\Scripts\python.exe` | `NotSigned` | **BLOCKED (4551)** | Preserved untouched for rollback. |
| `apps\backend\.venv-recovery\Scripts\python.exe` | `NotSigned` | **BLOCKED (4551)** | Freshly created `uv` stub also blocked by the same policy. |
| `C:\Users\YOKRAJ M S R\.local\bin\python3.11.exe` | *(blocked shim)* | **BLOCKED (4551)** | Causes `uv python list` to fail before discovery completes. |
| `...\uv\python\cpython-3.12.13-windows-x86_64-none\python.exe` | `NotSigned` | **PASS (`Python 3.12.13`)** | **Selected interpreter.** Runs cleanly and loads `.venv-recovery\Lib\site-packages`. |
| `...\uv\python\cpython-3.14.6-windows-x86_64-none\python.exe` | `NotSigned` | **PASS (`Python 3.14.6`)** | Exists under `uv\python`, but `.venv.py314-broken` remains preserved from prior 3.14 incompatibility. |
| `C:\Users\YOKRAJ M S R\AppData\Local\Python\pythoncore-3.15-64\python.exe` | `Valid` | **PASS (`Python 3.15.3`)** | Not selected — `uv.lock` / native wheels are validated on Python 3.12. |

- **No Windows security controls (Smart App Control, WDAC, Defender) were disabled or bypassed.**

---

## 2. Interpreter Selected & Justification

- **Selected:** Astral `CPython 3.12.13` (`C:\Users\YOKRAJ M S R\AppData\Roaming\uv\python\cpython-3.12.13-windows-x86_64-none\python.exe`)
- **Justification:** Satisfies `pyproject.toml` (`requires-python = ">=3.12"`), matches the validated `uv.lock` stack (51 locked packages, including native wheels `cryptography`, `bcrypt`, `psycopg-binary`, `greenlet`, `pydantic-core`, `psutil`), and is allowed by Windows Application Control.

---

## 3. Dependency Recovery Status (`.venv-recovery`)

- Preserved untouched: `.venv`, `.venv-stt`, `.venv.py314-broken`, `.env`, and `data/nova_ai.db`.
- Command executed (exact lockfile, zero upgrades, zero constraint edits):
  ```powershell
  $env:UV_PROJECT_ENVIRONMENT = "C:\Projects\Nova-AI\apps\backend\.venv-recovery"
  Set-Location C:\Projects\Nova-AI\apps\backend
  uv sync --locked --no-dev --python "C:\Users\YOKRAJ M S R\AppData\Roaming\uv\python\cpython-3.12.13-windows-x86_64-none\python.exe"
  ```
- **Result:** **PASS** — `Resolved 51 packages in 2ms`, `Installed 51 packages in 1.13s` (`UV_SYNC_EXIT=0`).
  - `fastapi==0.139.0`
  - `uvicorn==0.51.0`
  - `sqlalchemy==2.0.51`
  - `aiosqlite==0.22.1`
  - `httpx==0.29.0`
  - `python-jose==3.5.0`, `passlib==1.7.4`, `bcrypt==5.0.0`, `cryptography==49.0.0`
  - `pydantic==2.13.4`, `pydantic-settings==2.14.2`, `structlog==26.1.0`, `websockets==17.4`, `psutil==7.2.2`

---

## 4. Files Changed

| File | Action |
|---|---|
| [scripts/start-nova-backend.ps1](scripts/start-nova-backend.ps1) | **Created** — Permanent dynamic startup script that checks port `8000` (prevents duplicates), selects an accessible Python 3.12 base interpreter, loads `.venv-recovery\Lib\site-packages` via `PYTHONPATH` (avoiding blocked `Scripts\python.exe`), verifies imports without installing/updating packages, preserves `.env`, and launches `uvicorn app.main:app --host 127.0.0.1 --port 8000`. |
| `NOVA_BACKEND_PYTHON_ENVIRONMENT_RECOVERY_REPORT.md` | **Created** — This report. |

No application source code, `pyproject.toml`, `uv.lock`, `.env`, or database files were modified.

---

## 5. Verification & Health-Check Results

| Check | Status | Evidence |
|---|---|---|
| `uv lock --check` | **PASS** | `Resolved 51 packages in 1ms` (`UV_LOCK_CHECK_EXIT=0`). |
| Full backend imports via base `cpython-3.12.13` + `.venv-recovery\Lib\site-packages` | **PASS** | `FASTAPI: 0.139.0`, `UVICORN: 0.51.0`, `SQLALCHEMY: 2.0.51`, `ALL_IMPORTS_AND_DB_OK`, `EXIT=0`. |
| SQLite database integrity (read-only) | **PASS** | `DB_INTEGRITY: [('ok',)]` |
| Alembic migration state | **PASS** | `ALEMBIC: [('0006_create_scheduled_tasks_and_runs_tables',)]` |
| Live startup via `scripts/start-nova-backend.ps1` | **PASS** | `BACKEND_STARTED=True` |
| `GET http://127.0.0.1:8000/api/v1/health` | **PASS** | `200 {"status":"healthy","version":"0.1.0"}` |
| `GET http://127.0.0.1:8000/api/v1/openapi.json` | **PASS** | `200` |
| `GET /api/v1/memory/search` (unauthenticated) | **PASS** | `401` |
| `POST /api/v1/inference/chat` (unauthenticated) | **PASS** | `401` |
| Duplicate-process guard (second script run) | **PASS** | `Nova AI backend port 127.0.0.1:8000 is already in use (PID: 1092). Not launching a duplicate process.` |
| Signed-in Electron UI Chat → Approved Notepad launch & `PROCESS_ENUMERATION_TIMEOUT` re-test | **NOT VERIFIED** | Requires your signed-in Electron session (no password available in this automated session; prior NativeBridge direct Notepad/Calculator launches and `LIST_PROCESSES` cache fix remain green). |

---

## 6. Permanent Startup & Recovery Commands

**Start Nova AI Backend:**
```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File C:\Projects\Nova-AI\scripts\start-nova-backend.ps1
```
**Start with auto-reload (development):**
```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File C:\Projects\Nova-AI\scripts\start-nova-backend.ps1 -Reload
```
**Recreate `.venv-recovery` from `uv.lock` if ever needed:**
```powershell
$env:UV_PROJECT_ENVIRONMENT = "C:\Projects\Nova-AI\apps\backend\.venv-recovery"
Set-Location C:\Projects\Nova-AI\apps\backend
uv sync --locked --no-dev --python "$env:APPDATA\uv\python\cpython-3.12.13-windows-x86_64-none\python.exe"
```

---

## 7. Remaining Blockers / Authorized Remediation

- Unsigned `uv` venv trampoline executables (`Scripts\python.exe`) remain blocked by Windows Application Control (`OS error 4551`). Using `scripts/start-nova-backend.ps1` (base `cpython-3.12.13` + `PYTHONPATH`) avoids this cleanly without modifying OS security policy.
- **Authorized long-term OS option (if desired):** An administrator may allowlist signed Python binaries or use a signed corporate/official Python 3.12 installer from python.org via standard IT policy.

---

## 8. Rollback Instructions

1. Stop any running backend process listening on `127.0.0.1:8000`.
2. Remove `apps\backend\.venv-recovery` and `scripts\start-nova-backend.ps1`.
3. Original `.venv`, `.venv-stt`, `.venv.py314-broken`, `.env`, and `data\nova_ai.db` remain completely intact and unmodified.
