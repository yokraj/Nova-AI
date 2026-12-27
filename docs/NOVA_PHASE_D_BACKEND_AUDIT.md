# Nova AI — Phase D: Backend Cleanup Audit (READ-ONLY)

**Date:** 2026-12-23  
**Repository:** `C:\Projects\Nova-AI`  
**Mode:** Strictly Read-Only (0 files modified, deleted, moved, or uninstalled)  
**FINAL VERDICT:** **PASS WITH WARNINGS** *(100% of `pyproject.toml` dependencies are actively referenced; `1` obsolete stub `router_placeholder.py` is `SAFE_TO_REMOVE`; `26` unreferenced modules are conservatively held as `INVESTIGATE` due to dynamic `import_module`/`pkgutil` discovery; `2` pre-existing `test_blender_phase1.py` failure-case tests fail due to Phase 0.5D `ApprovalRequiredError` enforcement)*

---

## 1. Scope & Methodology

- Inspected `apps/backend/` directory structure, manifests (`pyproject.toml`, `uv.lock`, `alembic.ini`), FastAPI startup (`app/main.py`), `import_module`/`pkgutil`/`__import__` dynamic loading (`36` files across `app/`), tests (`tests/`), migrations (`alembic/`), and cross-repo scripts (`scripts/`, `apps/frontend/scripts/`, `.agents/`).
- Verified every candidate against static imports, string/module-name references, dynamic discovery, and runtime tests.

---

## 2. Exact Candidate Paths & Classifications

### 2.1 `SAFE_TO_REMOVE` Application Stub (`1` File)

| Exact Path | Size (B) | Classification | Evidence |
|---|---:|---|---|
| `apps/backend/app/identity/api/router_placeholder.py` | 2,166 | **SAFE_TO_REMOVE** | Every handler raises `NotImplementedError("Concrete ... handler not implemented.")`; `0` imports or string references across `app/`, `tests/`, `alembic/`, or `scripts/`. |

### 2.2 `INVESTIGATE` Modules (`26` Files — Preserved, Do Not Remove Without Deeper Runtime Trace)

- `apps/backend/app/ai/automation/explorer_controller.py` (`3,769` B)
- `apps/backend/app/ai/automation/macro_engine.py` (`2,552` B)
- `apps/backend/app/ai/automation/providers/playwright_provider.py` (`3,226` B)
- `apps/backend/app/ai/automation/providers/windows_provider.py` (`526` B)
- `apps/backend/app/ai/coding/code_context_manager.py` (`7,452` B) — referenced in Phase 0.5C–E security audits
- `apps/backend/app/ai/coding/repo_understanding.py` (`6,420` B)
- `apps/backend/app/ai/coding/safe_code_editor.py` (`5,466` B)
- `apps/backend/app/agents/software_engineer/{debugging,documentation,refactoring,testing}/*.py` (`19` files) — `app/agents/registry/discovery.py` and `app/ai/*/utils.py` (`36` files) use `import_module`/`pkgutil` dynamic loading, so static search alone cannot prove these are unreached at runtime.

### 2.3 Reproducible Generated Caches (Separate from Source)

- `apps/backend/.pytest_cache/` (`5` files, `129,924` B)
- `apps/backend/.ruff_cache/` (`4` files, `2,137` B)
- `apps/backend/__pycache__/` (`35` files, `603,124` B)
- `apps/backend/.nova/` (`11` files, `9,544,609` B — runtime memory/voice cache; **KEEP** unless explicitly resetting local runtime state)

---

## 3. Evidence for `SAFE_TO_REMOVE` Candidate

- `apps/backend/app/identity/api/router_placeholder.py` (lines 1–56) defines `auth_placeholder_router` and `user_placeholder_router` where all 6 routes (`register_placeholder`, `login_placeholder`, `refresh_placeholder`, `logout_placeholder`, `get_profile_placeholder`, `update_profile_placeholder`) unconditionally raise `NotImplementedError`. Neither router is imported or mounted in `app/main.py` or `app/api/router.py`.

---

## 4. Dependency Removal Analysis (`apps/backend/pyproject.toml` & `uv.lock`)

All `10` declared dependencies in `apps/backend/pyproject.toml` are referenced in `apps/backend/app/`:

| Dependency | Module Search | Code Hits | Classification |
|---|---|---:|---|
| `fastapi>=0.110.0` | `fastapi` | 71 files | **KEEP** |
| `pydantic>=2.6.0` | `pydantic` | 185 files | **KEEP** |
| `pydantic-settings>=2.2.0` | `pydantic_settings` | 14 files | **KEEP** |
| `sqlalchemy>=2.0.29` | `sqlalchemy` | 86 files | **KEEP** |
| `asyncpg>=0.29.0` | `asyncpg` | 2 files (`app/core/config.py`, `environment_analyzer.py`) | **KEEP** (PostgreSQL support) |
| `structlog>=24.1.0` | `structlog` | 613 files | **KEEP** |
| `uvicorn>=0.28.0` | `uvicorn` | 4 files + ASGI runner | **KEEP** |
| `python-jose[cryptography]>=3.3.0` | `jose` | 5 files (JWT/WS auth) | **KEEP** |
| `passlib[bcrypt]>=1.7.4` | `passlib` | 2 files (`password_hasher.py`) | **KEEP** |
| `psycopg[binary]>=3.1.18` | `psycopg` | 1 file (`environment_analyzer.py`) | **KEEP** (PostgreSQL support) |

**Dependency Removal Candidates:** `0` (`NONE`).

---

## 5. Protected Integrations & Verification Results

- **Active Database & Migrations:** `data/nova_ai.db` (`1,404,928` B, Alembic `0006`) + backup `data/nova_ai.db.bak_20261223_181301` (`1,339,392` B) intact.
- **Active Virtual Environments:** `apps/backend/.venv/` and `apps/backend/.venv-stt/` intact.
- **Startup Import Check:** `.\.venv\Scripts\python.exe -c "import app.main; print('APP_MAIN_OK', len(app.main.app.routes))"` → `APP_MAIN_OK 8` (exit code `0`).
- **Focused Regression Tests (`26` collected):**
  - `tests/test_schedules_v2_5_1.py`: **5 passed**
  - `tests/test_voice_security_filtering.py`: **4 passed**
  - `tests/test_blender_phase1.py`: **14 passed**, **1 skipped** (`test_physical_blender_phase1_workflow`), **2 failed**

---

## 6. Existing Test Failures vs Newly Observed Failures

- **Newly Observed Failures:** `0` (no files were modified).
- **Pre-Existing Failures Observed (`tests/test_blender_phase1.py`):**
  - `TestBlenderFailureCasesPhase1::test_failure_on_nonexistent_object`
  - `TestBlenderFailureCasesPhase1::test_failure_on_sole_scene_delete`
  - **Cause:** Both legacy Phase 1 tests call `await executor.execute_bpy(...)` without an approval token, triggering `ApprovalRequiredError` introduced in `blender_adapter.py:986` (`SecurityEngine().enforce_security_check`) during Phase 0.5D security hardening.

---

## 7. Risks & Unresolved Uncertainties

- `36` files across `app/` use `import_module` / `pkgutil` dynamic loading (`apps/backend/app/agents/registry/discovery.py`, `apps/backend/app/ai/*/utils.py`), preventing safe static deletion of `software_engineer/*`, `ai/coding/*`, or automation providers without dedicated runtime coverage tracing.

---

## 8. Recommended Minimal Phase D Execution Manifest

1. Delete **only** `apps/backend/app/identity/api/router_placeholder.py` (`2,166` B).
2. Remove **0** packages from `apps/backend/pyproject.toml`.
3. Re-run `import app.main` and `pytest` regression checks (`test_schedules_v2_5_1.py`, `test_voice_security_filtering.py`).
4. Leave the `26` `INVESTIGATE` modules and `.nova/` runtime data untouched.
