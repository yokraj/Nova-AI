# Nova AI — Repository Structure & Organization Audit

**Date:** 2026-12-23  
**Repository:** `C:\Projects\Nova-AI`  
**Mode:** Strictly Read-Only (0 files moved, renamed, deleted, created, or modified)  
**FINAL VERDICT:** **READY FOR ORGANIZATION**

---

## 1. Current Repository Structure

### 1.1 Root-Level Layout
- **Apps (`apps/`):** `backend/`, `frontend/`, `desktop/`, `browser-extension/` (empty)
- **Workspace & Config:** `package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `.env.example`, `.editorconfig`, `.gitattributes`, `.gitignore`, `LICENSE`
- **Documentation & Policies:** `README.md`, `ZERO_COST_DEVELOPMENT_POLICY.md`, `CODE_OF_CONDUCT.md` (`0` B), `CONTRIBUTING.md` (`0` B), `docs/` (`architecture/`, `archive/` [`40`], `audits/` [`16`], `database/`, `deployment/`, `operations/`, `release/`, `reports/`, `security/`, `testing/`, plus `4` empty subdirs)
- **Root Audit Reports (`8`):** `NOVA_COMPLETE_REPOSITORY_AUDIT.md`, `NOVA_DEEP_DEPENDENCY_VERIFICATION.md`, `NOVA_PHASE_A_CLEANUP_REPORT.md`, `NOVA_PHASE_B_ARCHIVING_REPORT.md`, `NOVA_PHASE_C_FRONTEND_AUDIT.md`, `NOVA_PHASE_C_CLEANUP_REPORT.md`, `NOVA_PHASE_D_BACKEND_AUDIT.md`, `NOVA_PHASE_D_CLEANUP_REPORT.md`
- **Shared / Scripts / Assets / Runtime:** `packages/{config,sdk,shared,ui}` (all empty), `plugins/` (empty), `scripts/{assets,testing}`, `assets/banners/`, `data/` (`nova_ai.db`, backup, `checkpoints/`, `downloads/`), `.nova/`, `.agents/`

### 1.2 Area-by-Area Snapshot
- **Frontend (`apps/frontend/`):** `src/` (`features/`, `components/`, `layouts/`, `pages/`, `services/`, `utils/`), `public/models/red_panda.glb`, `scripts/` (`25` TS test/bridge runners), `dist/` (build output), plus `.nova_skills_store.json` and `.nova_swarm_workspace/`.
- **Backend (`apps/backend/`):** `app/` (FastAPI domain modules), `tests/` (pytest + `verify_*.py`), `alembic/` (`0001`–`0006`), `.venv/`, `.venv-stt/`, `.nova/`, `data/` (empty dir), `plugins/` (empty), `scripts/` (empty), `pyproject.toml`, `uv.lock`, plus `3` root-level `verify_*.py` scripts.
- **Desktop (`apps/desktop/`):** Clean Electron shell (`package.json`, `tsconfig.json`, `src/{main,preload,shortcutManager,shortcutManager.test}.ts`, `dist/`).
- **Shared Code (`packages/`):** `4` empty scaffold directories (`config`, `sdk`, `shared`, `ui`).

---

## 2. Structural Problems Discovered

1. **Root-Level Audit Clutter (`8` files):** Current-session audit and phase cleanup reports (`NOVA_*.md`) sit at the repository root instead of `docs/audits/` or `docs/reports/`.
2. **Misplaced Verification Scripts (`apps/backend/`):** `verify_autonomous_engine.py`, `verify_deployment.py`, and `verify_project_manager.py` sit at `apps/backend/` root instead of `apps/backend/tests/` (where other `verify_*.py` files live).
3. **Runtime Artifacts Inside `apps/frontend/`:** `.nova_skills_store.json` and `.nova_swarm_workspace/` live inside `apps/frontend/` instead of root `data/` or `.nova/`, with `swarmTaskDecomposer.ts` (`lines 61, 78, 114`) hardcoding the absolute `apps/frontend/.nova_swarm_workspace` path.
4. **Empty / Post-Cleanup Leftover Directories (`17` non-runtime empty directories):**
   - `apps/frontend/src/features/nova-core/animations/` & `apps/frontend/src/features/browser/mock/` (emptied by Phase C cleanup)
   - `apps/browser-extension/`, `packages/{config,sdk,shared,ui}/`, `plugins/`, `apps/backend/plugins/`, `apps/backend/scripts/`, `apps/backend/app/database/migrations/` (superseded by `apps/backend/alembic/`), `docs/{adr,api,diagrams,engineering-bible}/`, `.qodo/{agents,workflows}/`
5. **Dual `.nova/` Runtime Directories:** Both root `.nova/` and `apps/backend/.nova/` exist depending on command working directory.
6. **Split Test Runner Locations:** `scripts/testing/` (`8` TS scripts) vs `apps/frontend/scripts/` (`25` TS scripts, including `startNativeBridge.ts`).

---

## 3. Proposed Target Folder Tree

```text
C:\Projects\Nova-AI\
├── .agents/                          # Project plugins & skills
├── apps/
│   ├── backend/                      # FastAPI + AI + Automation + Alembic + pytest
│   │   ├── alembic/                  # Active DB migrations (0001–0006)
│   │   ├── app/                      # Domain modules (ai, api, core, identity, security, websocket)
│   │   ├── tests/                    # All pytest & verify_*.py scripts
│   │   ├── .venv/ & .venv-stt/       # Active Python environments
│   │   ├── pyproject.toml & uv.lock
│   ├── desktop/                      # Electron main, preload, globalShortcut
│   │   └── src/
│   └── frontend/                     # React + Vite + R3F Red Panda + Settings
│       ├── public/models/            # red_panda.glb
│       ├── scripts/                  # Frontend TS test & native-bridge runners
│       └── src/                      # features/, pages/, layouts/, services/, components/
├── assets/banners/                   # Repository README banners
├── data/                             # Runtime DB (nova_ai.db), backups, checkpoints, downloads
├── docs/
│   ├── architecture/
│   ├── archive/                      # Historical phase reports
│   ├── audits/                       # Audit & cleanup reports (move 8 root NOVA_* reports here)
│   ├── database/ deployment/ operations/ release/ reports/ security/ testing/
├── scripts/
│   ├── assets/                       # generate_red_panda_glb.py
│   └── testing/                      # Cross-stack E2E TS test runners
├── README.md
├── ZERO_COST_DEVELOPMENT_POLICY.md
├── package.json / pnpm-workspace.yaml / pnpm-lock.yaml
└── .env.example / .gitignore / LICENSE
```

---

## 4. Exact File Movement Manifest

| Current Path | Proposed Path | Classification | Reason | Dependency Risk | Required Reference Updates |
|---|---|---|---|---|---|
| `NOVA_COMPLETE_REPOSITORY_AUDIT.md`, `NOVA_DEEP_DEPENDENCY_VERIFICATION.md`, `NOVA_PHASE_{A,B,C,D}_*.md` (`8` files) | `docs/audits/<filename>` | **SAFE_TO_MOVE** | Remove root-level report clutter | None | None (update cross-links inside those reports if desired) |
| `apps/backend/verify_{autonomous_engine,deployment,project_manager}.py` (`3` files) | `apps/backend/tests/verify_*.py` | **SAFE_TO_MOVE** | Co-locate with existing `tests/verify_*.py` | Low | None in repo (`0` external refs); verify `sys.path` if invoked directly |
| `apps/frontend/src/features/nova-core/animations/`, `apps/frontend/src/features/browser/mock/` | *(Remove empty dirs)* | **SAFE_TO_MOVE** *(prune empty)* | Left empty after Phase C file deletion | None | None |
| `apps/frontend/.nova_swarm_workspace/` | `data/swarm_workspace/` | **MOVE_WITH_REFERENCE_UPDATES** | Separate runtime state from frontend app root | Medium | Update `apps/frontend/src/features/swarm/planner/swarmTaskDecomposer.ts` (`lines 61, 78, 114`) |
| `apps/frontend/.nova_skills_store.json` | `apps/frontend/.nova_skills_store.json` | **KEEP_IN_CURRENT_LOCATION** | Referenced in `diagnosticsService.ts:55` & skill runtime | Medium | None |
| `data/nova_ai.db`, `data/nova_ai.db.bak_20261223_181301`, `data/checkpoints/`, `data/downloads/` | *(Unchanged)* | **KEEP_IN_CURRENT_LOCATION** | Runtime DB, backup, browser checkpoints & downloads | Critical | None |
| `apps/frontend/public/models/red_panda.glb`, `scripts/assets/generate_red_panda_glb.py`, `apps/desktop/src/**` | *(Unchanged)* | **KEEP_IN_CURRENT_LOCATION** | Runtime URL (`/models/red_panda.glb`), Electron & generator contracts | Critical | None |
| `apps/browser-extension/`, `packages/{config,sdk,shared,ui}/`, `plugins/`, `apps/backend/{plugins,scripts,app/database/migrations}/`, `docs/{adr,api,diagrams,engineering-bible}/` | *(Keep or prune after confirmation)* | **INVESTIGATE** | Empty scaffold directories (note `packages/*` is listed in `pnpm-workspace.yaml`) | Low | If removing `packages/*`, update `pnpm-workspace.yaml` |

### Files That Must Remain at Repository Root
- `README.md`, `LICENSE`, `CODE_OF_CONDUCT.md`, `CONTRIBUTING.md` (standard repo root docs)
- `ZERO_COST_DEVELOPMENT_POLICY.md` (referenced by `apps/backend/app/core/zero_cost_policy.py`)
- `package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `.env.example`, `.editorconfig`, `.gitattributes`, `.gitignore` (toolchain & workspace root contracts)

---

## 5. Dependency & Runtime-Path Risks

- **Hardcoded Windows Path:** `apps/frontend/src/features/swarm/planner/swarmTaskDecomposer.ts` hardcodes `c:\Projects\Nova-AI\apps\frontend\.nova_swarm_workspace`; moving it without updating that file will break swarm decomposition smoke tasks.
- **Public Model URL Contract:** `RedPanda3DCanvas.tsx` loads `/models/red_panda.glb` from `apps/frontend/public/models/red_panda.glb` (and `generate_red_panda_glb.py` writes directly to that path).
- **Database Path Contract:** `apps/backend/app/core/config.py:94` resolves `ROOT_DIR / "data" / "nova_ai.db"`.
- **Electron Preload & Dist:** `apps/desktop/src/main.ts` resolves `path.join(__dirname, 'preload.js')` and `../../frontend/dist/index.html`.

---

## 6. Protected Files & Directories

- `data/nova_ai.db`, `data/nova_ai.db.bak_20261223_181301`, `data/checkpoints/`, `data/downloads/`
- `apps/backend/alembic/**`, `apps/backend/.venv/`, `apps/backend/.venv-stt/`, `apps/backend/.nova/`
- `apps/backend/app/ai/desktop_automation/blender_adapter.py` & `apps/backend/tests/test_blender_phase1..9.py`
- `apps/frontend/public/models/red_panda.glb`, `scripts/assets/generate_red_panda_glb.py`, `apps/frontend/src/features/companion/**`
- `apps/desktop/**`, `apps/frontend/src/features/voice/**`, `apps/backend/app/{security,identity,ai,api,websocket}/**`

---

## 7. Naming Convention & Documentation Organization Recommendations

- **Frontend:** Keep PascalCase for React components (`RedPanda3DCanvas.tsx`), camelCase for hooks/utils (`useCompanionShortcutSync.ts`, `desktopBridge.ts`).
- **Backend:** Keep `snake_case.py` across all modules and `test_*.py` / `verify_*.py` in `apps/backend/tests/`.
- **Documentation:** Keep `README.md` + `ZERO_COST_DEVELOPMENT_POLICY.md` at root; place active audits in `docs/audits/`, release notes in `docs/release/`, and historical reports in `docs/archive/`.

---

## 8. Recommended Execution Order, Validation & Rollback

1. **Step 1 (Zero Risk):** Move the `8` root `NOVA_*` audit/cleanup reports into `docs/audits/` and prune the `2` empty Phase C frontend folders (`nova-core/animations`, `browser/mock`).
2. **Step 2 (Low Risk):** Move `apps/backend/verify_*.py` (`3` files) into `apps/backend/tests/` and verify `python -m py_compile`.
3. **Step 3 (Medium Risk — Optional):** Move `apps/frontend/.nova_swarm_workspace` → `data/swarm_workspace/` alongside updating `swarmTaskDecomposer.ts`.
4. **Validation Commands:**
   - Backend: `.\.venv\Scripts\python.exe -c "import app.main"` and `pytest tests/test_schedules_v2_5_1.py tests/test_voice_security_filtering.py`
   - Frontend: `tsc --noEmit`, `eslint .`, `tsc -b && vite build`
   - Desktop: `node --test dist/shortcutManager.test.js`
5. **Rollback:** Because each step is a pure path move (with `git mv` or reversible `shutil.move`), rollback is a single inverse move + reverting `swarmTaskDecomposer.ts` if Step 3 was executed.
