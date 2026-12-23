# Nova AI — Repository Cleanup & File Relevance Audit

**Date:** 2026-12-22  
**Repository:** `C:\Projects\Nova-AI`  
**Audit Mode:** Read-Only (no files modified, moved, or deleted)

---

## 1. Repository Directory Overview

Top-level directories:
- `apps/`: Primary applications (`apps/backend` FastAPI + AI runtime; `apps/frontend` React/Vite Red Panda AI OS; empty placeholders `apps/desktop`, `apps/browser-extension`).
- `docs/`: Architecture, engineering guidelines, security, testing, operations runbooks, release checklists, and audit/spec reports.
- `assets/`: README banner assets (`nova-ai-readme-banner.png`, `nova-ai-readme-banner.svg`).
- `scripts/testing/`: 8 standalone TypeScript test-runner scripts (`runF148*`, `runF150*`, etc.).
- `data/`: Runtime SQLite database (`nova_ai.db`) and `checkpoints/` directory.
- `packages/`, `plugins/`: Empty workspace placeholder directories.
- `.agents/`, `.github/`, `.vscode/`: Agent development plugin rules/skills, CI/GitHub config, editor config.
- `.mypy_cache/`, `.pytest_cache/`, `.ruff_cache/`, `.nova/`, `node_modules/`: Local tool caches, runtime state, and installed JS packages.

---

## 2. Total File Counts by Category (excluding `.git`, `node_modules`, `.venv`, `.venv-stt`, `__pycache__`, `.pytest_cache`, `dist`)

*(Note: counts include `apps/backend/.venv-stt.unsigned-bak` which accounts for the bulk of `.py`/`.pyi`/`.pyd`/`.exe`/`.dll`/`.c`/`.f90` files.)*
- `.py`: 5,033 (includes `.venv-stt.unsigned-bak`)
- `.pyi`: 350 | `.ts`: 326 | `.tsx`: 160 | `.md`: 108 | `.pyd`: 96 | `.txt`: 81 | `.json`: 53 | `.exe`: 40 | `.dll`: 32 | `.db`: 18 | `.onnx`: 6 | `.png`: 4 | `.jpg`: 1 (`red-panda-core.jpg`) | `.svg`: 1

---

## 3. Essential Files to Preserve

- `README.md`, `ZERO_COST_DEVELOPMENT_POLICY.md`, `package.json`, `pnpm-workspace.yaml`, `.gitignore`
- `docs/ENGINEERING_GUIDELINES.md`, `docs/security/SECURITY_GUIDE.md`, `docs/testing/TESTING_GUIDE.md`, `docs/operations/OPERATIONS_RUNBOOK.md`, `docs/release/PRODUCTION_CHECKLIST.md`, `docs/release/CHANGELOG.md`
- All `apps/backend/app/**` and `apps/backend/alembic/**` (including `0001`–`0006` migrations)
- All `apps/frontend/src/**` (except superseded `nova-core.png` and mock references)
- `assets/banners/nova-ai-readme-banner.png` and `.svg` (used in `README.md`)

---

## 4. Blender-Related File Inventory

**Finding:** Zero `.blend` / `.blend1` scene files or unrelated Blender tutorials exist in the repository. All Blender files are **active Nova desktop-automation capabilities** and their unit tests:

| Path | Classification | Code References | Action |
|---|---|---|---|
| `apps/backend/app/ai/desktop_automation/blender_adapter.py` | Required by Nova | `automation_router.py`, `application_adapter.py`, `voice_command_router.py`, `capability_discovery.py` | **Preserve** |
| `apps/backend/app/ai/desktop_automation/blender_executors/*.py` (12 files) | Used by Blender automation feature | Imported by `blender_adapter.py` | **Preserve** |
| `apps/backend/tests/test_blender_phase1.py` – `test_blender_phase9.py` (9 files) | Feature regression tests | Protects `blender_adapter` & executors | **Preserve** |

---

## 5. Reports and Documentation Inventory

- **Essential Documentation:** `README.md`, `ZERO_COST_DEVELOPMENT_POLICY.md`, `docs/security/SECURITY_GUIDE.md`, `docs/ENGINEERING_GUIDELINES.md`, `docs/testing/TESTING_GUIDE.md`, `docs/operations/OPERATIONS_RUNBOOK.md`, `docs/release/*`.
- **Useful Historical Records (Current V1–V2.5.4 + Phase 0):** `NOVA_BROWSER_AUTOMATION_*` (19 reports), `NOVA_PHASE_0_1_*` (2 reports), `NOVA_RED_PANDA_FRONTEND_REDESIGN_REPORT.md`, `docs/audits/NOVA_PHASE_0_FOUNDATION_READINESS_REPORT.md`, `F2.0.1_BACKEND_ARCHITECTURE_AUDIT.md`. (Consider archiving into `docs/reports/` rather than deleting.)
- **Redundant / Superseded Cleanup Reports (P1 Candidates):**
  - `POST_CLEANUP_DELETION_SAFETY_AUDIT.md` — Historical from an earlier cleanup cycle; superseded. Risk: **Low**.
  - `POST_CLEANUP_FINAL_VERIFICATION_REPORT.md` — Historical from earlier cleanup cycle. Risk: **Low**.
  - `POST_CLEANUP_REVIEW_RESOLUTION.md` — Historical from earlier cleanup cycle. Risk: **Low**.
  - `REPOSITORY_CLEANUP_AUDIT_REPORT.md` — Superseded by `NOVA_REPOSITORY_CLEANUP_AUDIT.md`. Risk: **Low**.
  - `REPOSITORY_ORGANIZATION_PLAN.md` — Historical planning doc from prior cleanup cycle. Risk: **Low**.

---

## 6. Test Suite Relevance Analysis

- **Total Backend Tests:** 126 `test_*.py` files in `apps/backend/tests/`.
- **Critical Suites to Preserve:**
  - Security, Auth & Approvals: `test_ai_gateway.py`, approval/permission/path-containment suites
  - Browser Automation (V1–V2.4.2): `test_browser_automation_v1.py`, `v2.py`, `v2_3.py`, `v2_4.py`, `v2_4_2.py`, `test_browser_workflows_api.py`
  - Persistent Scheduling (V2.5.1–V2.5.4): `test_schedules_v2_5_1.py`, `test_scheduler_engine_v2_5_2.py`, `test_scheduler_dispatch_v2_5_3.py`, `test_crash_recovery_v2_5_3_2.py`, `test_schedule_notifications_v2_5_4.py`
  - Voice, Memory, Agent Engine, Blender Phase 1–9: All active.
- **Candidates for Review (P3):**
  - `apps/backend/tests/test_prompt3.py` (1,137 B) and `apps/backend/tests/test_prompts_2_and_3.py` (1,697 B): Early prompt-iteration tests; verify whether still relevant before removing.
  - `scripts/testing/*.ts` (8 files: `runAdvancedAIBrainTests.ts`, `runF148MasterIntegrationTests.ts`, `runF150PrivilegeTests.ts`, etc.): **0 references** in `package.json` and `apps/frontend/package.json`. Verify if manually run before removing.

---

## 7. Duplicate and Obsolete / Generated File Candidates

| Exact Relative Path | Reason | References Checked | Risk Level | Recommended Action |
|---|---|---|---|---|
| `apps/backend/.venv-stt.unsigned-bak/` | Backup of old unsigned STT virtualenv | Replaced by signed `.venv-stt/` | **Low** | **Delete (P0)** |
| `apps/backend/.nova/test_caps_3/` .. `test_caps_15/` (10 dirs) | Ephemeral test capability artifacts | Generated by test runs | **Low** | **Delete (P0)** |
| `.mypy_cache/`, `.ruff_cache/`, `.pytest_cache/`, `apps/backend/.pytest_cache/` | Tool caches | Regenerated automatically | **Low** | **Delete (P0)** |
| `apps/backend/data/checkpoints/`, `apps/backend/data/downloads/`, `data/checkpoints/` | Runtime test/workflow artifacts | Runtime generated; untracked | **Low** | **Clean test artifacts (P0)** |
| `apps/frontend/dist/` | Vite production build output | Regenerated by `pnpm run build` | **Low** | **Delete when cleaning (P0)** |

---

## 8. Unused Asset Candidates

| Exact Relative Path | Reason | References Checked | Risk Level | Recommended Action |
|---|---|---|---|---|
| `apps/frontend/src/assets/nova-core.png` | Superseded by `red-panda-core.jpg` in V2.5+ Red Panda redesign | `rg -n "nova-core" apps/frontend/src` shows **0 code imports** (only string mentions in `mockMemoryData.ts` & `mockKnowledgeData.ts`) | **Low** | **Delete (P3)** after updating mock strings |

---

## 9. Dependency Cleanup Candidates

| Package / File | Reason | References Checked | Risk Level | Recommended Action |
|---|---|---|---|---|
| `react-hook-form` (`apps/frontend/package.json`) | Not imported anywhere in `apps/frontend/src` | `rg -n "react-hook-form" apps/frontend/src` -> 0 matches | **Low** | **Remove in P3** after verifying no planned form usage |
| `zod` (`apps/frontend/package.json`) | Not imported anywhere in `apps/frontend/src` | `rg -n "zod" apps/frontend/src` -> 0 matches | **Low** | **Remove in P3** after verifying no planned schema usage |
| `recharts`, `axios` (`apps/frontend/package.json`) | Actively used (`Charts.tsx`, `DashboardAnalyticsWidget.tsx`, `lib/axios.ts`, API services) | Verified via `rg` | N/A | **Preserve** |

---

## 10. Prioritized Cleanup Plan

- **P0 — Safe Temporary / Generated File Cleanup:**
  - Delete `apps/backend/.venv-stt.unsigned-bak/`, `apps/backend/.nova/test_caps_*`, tool caches (`.mypy_cache`, `.ruff_cache`, `.pytest_cache`), and ephemeral `data/checkpoints/` test outputs.
- **P1 — Confirmed Redundant Documentation & Reports:**
  - Delete or archive superseded cleanup reports (`POST_CLEANUP_DELETION_SAFETY_AUDIT.md`, `POST_CLEANUP_FINAL_VERIFICATION_REPORT.md`, `POST_CLEANUP_REVIEW_RESOLUTION.md`, `REPOSITORY_CLEANUP_AUDIT_REPORT.md`, `REPOSITORY_ORGANIZATION_PLAN.md`). Move root `NOVA_*.md` milestone reports into `docs/reports/archive/` if tidying the root directory.
- **P2 — Confirmed Unrelated Blender Materials:**
  - **None found.** All Blender files (`blender_adapter.py`, `blender_executors/*`, `test_blender_phase1..9.py`) are active Nova code and tests and must be preserved.
- **P3 — Unused Code, Assets & Dependencies Requiring Deeper Validation:**
  - Remove `apps/frontend/src/assets/nova-core.png` (and update mock text in `mockMemoryData.ts` / `mockKnowledgeData.ts`).
  - Validate and optionally remove unused `scripts/testing/*.ts`, `test_prompt3.py` / `test_prompts_2_and_3.py`, and unused frontend deps (`react-hook-form`, `zod`).
