# NOVA AI — Complete Repository File Audit

**Date:** 2026-12-23  
**Repository:** `C:\Projects\Nova-AI`  
**Audit Mode:** Strictly Read-Only (0 files modified, moved, renamed, or deleted)  
**Audit Coverage:** 100% of accessible repository (`163,686` files, `3,082.10 MB`, `0` inaccessible paths)  
**FINAL VERDICT:** **PASS**

---

## 1. Executive Summary

- **Total Repository Footprint:** `163,686` files totaling `3,082.10 MB` across all tracked, untracked, hidden, dependency, and virtual-environment directories (`0` inaccessible files/directories).
- **Non-Vendor / Non-Venv Project Files:** `2,988` clean source, config, documentation, test, asset, and database files (excluding `node_modules`, `.venv`, `.venv-stt`, `.venv-stt.unsigned-bak`, `.git`, `dist`, `__pycache__`, and `.pytest_cache`/`.ruff_cache`/`.mypy_cache`).
- **Key Findings:**
  1. **Stale Backup Virtual Environment (`apps/backend/.venv-stt.unsigned-bak`):** `6,016` files remaining from an earlier unsigned STT environment backup.
  2. **Empty `0`-Byte / Truncated Files (`8` files):** Includes `apps/backend/data/nova_ai.db` (`0` bytes vs active `data/nova_ai.db` at `1,404,928` bytes), `CHANGELOG.md` (`0` bytes vs `docs/release/CHANGELOG.md`), `CODE_OF_CONDUCT.md`, `CONTRIBUTING.md`, `NOVA_BROWSER_AUTOMATION_V2_4_1_INTEGRATION_AUDIT.md`, `NOVA_BROWSER_AUTOMATION_V2_REPORT.md` (`10` bytes), `docs/audits/PHASE_0_8A_2_EMBEDDING_RUNTIME_REPORT.md`, and `apps/backend/.nova/cache/voice/synthesized_voice_response.wav`.
  3. **Confirmed Byte-for-Byte Duplicates (`11` hash groups outside venvs/caches):** `F2.0.1_BACKEND_ARCHITECTURE_AUDIT.md` is an exact `28,025`-byte duplicate of `docs/audits/F2.0.1_BACKEND_ARCHITECTURE_AUDIT.md`; `apps/backend/.nova/test_caps_{4,5,6,7,8,12,15}` hold `7` identical copies each of `capabilities_metadata.json` (`2,457,326` bytes) and `faiss_index.json` (`2,184,949` bytes).
  4. **Legacy / Obsolete Frontend Components (`40` unreferenced `.ts`/`.tsx` files):** Mostly superseded JARVIS/Orb dashboard widgets and mock engines replaced by the Red Panda companion workspace.
  5. **Unused Frontend Package Dependencies (`3` confirmed):** `react-hook-form`, `react-markdown`, `zod` have `0` imports in `apps/frontend/src` (`@types/three` is actively used by TypeScript for `three`).
  6. **Empty Directory:** `apps/browser-extension/` contains `0` files.

---

## 2. Complete Directory Inventory

### 2.1 Top-Level Breakdown (All `163,686` Files)

| Directory / Scope | File Count | Notes |
|---|---:|---|
| `node_modules/` (root pnpm store) | 113,301 | Monorepo pnpm dependencies |
| `apps/` | 49,028 | Backend, Frontend, Desktop, venvs, caches |
| `.git/` | 1,155 | Git object store & metadata (Protected) |
| `.ruff_cache/` | 52 | Ruff linter cache |
| `<root>` | 49 | Root configs, README, policy, and 41 `.md` reports |
| `docs/` | 37 | Architecture, security, audits, archive, release |
| `.agents/` | 18 | Project-local `nova-development` plugin & skills |
| `.mypy_cache/` | 18 | Mypy typechecker cache |
| `scripts/` | 9 | `scripts/assets/` (`1`) + `scripts/testing/` (`8`) |
| `.nova/` | 6 | Root runtime/cache state |
| `.pytest_cache/` | 5 | Root pytest cache |
| `data/` | 5 | Active `nova_ai.db` (`1,404,928` B) & timestamped backup |
| `assets/` | 2 | `assets/banners/nova-ai-readme-banner.{png,svg}` |
| `.vscode/` | 1 | Editor workspace settings |

### 2.2 Heavy Dependency / Venv / VCS Subtrees

| Subtree | File Count |
|---|---:|
| `node_modules` | 113,301 |
| `apps/frontend/node_modules` | 25,326 |
| `apps/backend/.venv` | 6,485 |
| `apps/backend/.venv-stt.unsigned-bak` | 6,016 |
| `apps/backend/.venv-stt` | 5,460 |
| `.git` | 1,155 |
| `apps/desktop/node_modules` | 233 |

### 2.3 Clean Project Extension Counts (`2,988` Files, Excluding Venvs/Caches/Build Outputs)

- `.py`: `2,307` (backend `app/`, `tests/`, `alembic/`, `scripts/`)
- `.ts`: `334` (frontend, desktop, `scripts/testing/`)
- `.tsx`: `166` (frontend React components & pages)
- `.md`: `96` (root reports, `docs/`, `.agents/`)
- `.json`: `46` (configs, package manifests, `.nova/` metadata)
- `<no_ext>`: `9`, `.wav`: `4`, `.pdf`: `3`, `.example`: `2`, `.yaml`: `2`, `.db`: `2`, `.png`: `2`
- `.ini`, `.toml`, `.lock`, `.mako`, `.typed`, `.csv`, `.docx`, `.js`, `.html`, `.txt`, `.glb`, `.jpg`, `.css`, `.svg`, `.bak_20261223_181301`: `1` each

---

## 3. File Classification Report (Categories A–I)

| Category | Scope / Examples | Count / Footprint |
|---|---|---|
| **A. ESSENTIAL** | `apps/backend/app/main.py`, `apps/backend/alembic/`, `apps/frontend/src/App.tsx`, `apps/frontend/src/layouts/`, `apps/desktop/src/{main,preload,shortcutManager}.ts`, `package.json`, `pnpm-workspace.yaml`, `apps/backend/pyproject.toml`, `README.md`, `ZERO_COST_DEVELOPMENT_POLICY.md` | Core runtime & build configs |
| **B. ACTIVE** | `apps/backend/app/ai/**`, `apps/backend/app/api/v1/**`, `apps/backend/app/security/**`, `apps/backend/app/identity/**`, `apps/frontend/src/features/**`, `apps/frontend/public/models/red_panda.glb`, `apps/frontend/src/assets/red-panda-core.jpg`, `apps/frontend/src/assets/nova-core.png`, `scripts/assets/generate_red_panda_glb.py`, `assets/banners/*` | Active backend, frontend, 3D companion, Blender adapter |
| **C. GENERATED** | `apps/frontend/dist/` (`43` files), `apps/desktop/dist/`, `__pycache__/`, `.pytest_cache/`, `.ruff_cache/`, `.mypy_cache/` | Reproducible build/lint/test caches |
| **D. DUPLICATE** | `F2.0.1_BACKEND_ARCHITECTURE_AUDIT.md` (duplicate of `docs/audits/F2.0.1_BACKEND_ARCHITECTURE_AUDIT.md`), `apps/backend/.nova/test_caps_{4,5,6,7,8,12,15}/{capabilities_metadata.json,faiss_index.json}` | `11` hash-verified duplicate groups |
| **E. OBSOLETE** | `apps/backend/.venv-stt.unsigned-bak` (`6,016` files), legacy JARVIS/Orb UI (`JarvisHolographicCore.tsx`, `JarvisFloatingCommandBar.tsx`, `JarvisBottomQuickActions.tsx`, `JarvisRightContextPanels.tsx`, `NovaIntelligenceCore.tsx`, `novaCoreAnimations.ts`), `apps/backend/data/nova_ai.db` (`0` B stale file) | Superseded env, legacy UI, stale 0B DB |
| **F. UNUSED CANDIDATE** | `apps/backend/app/identity/api/router_placeholder.py`, `apps/backend/app/ai/automation/providers/{playwright_provider,windows_provider}.py`, `apps/backend/app/agents/software_engineer/{debugging,documentation,refactoring,testing}/*.py` (`27` unreferenced backend modules), `40` unreferenced frontend files (`mockVoiceEngine.ts`, `mockBrowserEngine.ts`, `mockConversationEngine.ts`, `mockExecutionEngine.ts`, old stores `useAgentStore.ts`/`useChatStore.ts`/`useDashboardStore.ts`/`useMemoryStore.ts`/`useThemeStore.ts`), `apps/browser-extension/` (empty) | Requires targeted verification before removal |
| **G. DEVELOPMENT ONLY** | `apps/backend/tests/` (`553` files including `test_blender_phase1..9.py`), `apps/desktop/src/shortcutManager.test.ts`, `apps/frontend/scripts/` (`25` files), `scripts/testing/` (`8` scripts), `docs/audits/`, `docs/archive/`, root phase/implementation `.md` reports (`41` root `.md` files) | Regression tests, dev harnesses, historical reports |
| **H. RUNTIME DATA** | `data/nova_ai.db` (`1,404,928` B), `data/nova_ai.db.bak_20261223_181301` (`1,339,392` B), `.nova/`, `apps/backend/.nova/`, `apps/backend/.venv/`, `apps/backend/.venv-stt/` | Active DB, backup, local memory/voice caches, active venvs |
| **I. UNKNOWN** | `0` files unaccounted for; `NOVA_BROWSER_AUTOMATION_V2_REPORT.md` (`10` B) and `0`-byte root markdowns (`CHANGELOG.md`, `CODE_OF_CONDUCT.md`, `CONTRIBUTING.md`, `NOVA_BROWSER_AUTOMATION_V2_4_1_INTEGRATION_AUDIT.md`, `docs/audits/PHASE_0_8A_2_EMBEDDING_RUNTIME_REPORT.md`) are aborted/empty placeholders | Empty/aborted files |

---

## 4. Duplicate File Report (SHA-256 Verified)

1. `F2.0.1_BACKEND_ARCHITECTURE_AUDIT.md` == `docs/audits/F2.0.1_BACKEND_ARCHITECTURE_AUDIT.md` (`28,025` bytes) — confirmed exact duplicate.
2. `apps/backend/.nova/test_caps_{4,5,6,7,8,12,15}/capabilities_metadata.json` (`2,457,326` bytes × `7` = `17.20 MB`) — 7 identical test artifact copies.
3. `apps/backend/.nova/test_caps_{4,5,6,7,8,12,15}/faiss_index.json` (`2,184,949` bytes × `7` = `15.29 MB`) — 7 identical test artifact copies.
4. `.nova/memory/graph_index.json` == `apps/backend/.nova/memory/graph_index.json` (`2,727` bytes).
5. `.nova/shared_memory.json` == `apps/backend/.nova/shared_memory.json` (`196` bytes).
6. `.nova/cache/voice/synthesized_response.wav` == `apps/backend/.nova/cache/voice/synthesized_response.wav` (`44` bytes).
7. `.pytest_cache/*` and `.ruff_cache/*` mirror `apps/backend/.pytest_cache/*` and `apps/backend/.ruff_cache/*`.

---

## 5. Obsolete & Unreferenced Implementation Candidates

### 5.1 Confirmed Obsolete / Stale Items
- `apps/backend/.venv-stt.unsigned-bak/` (`6,016` files) — superseded backup STT venv (active venvs are `apps/backend/.venv` and `apps/backend/.venv-stt`).
- `apps/backend/data/nova_ai.db` (`0` bytes) — empty stale DB file (active DB is `C:\Projects\Nova-AI\data\nova_ai.db`).
- `apps/backend/.nova/cache/voice/synthesized_voice_response.wav` (`0` bytes) — empty failed/placeholder WAV.
- `CHANGELOG.md` (`0` B), `CODE_OF_CONDUCT.md` (`0` B), `CONTRIBUTING.md` (`0` B), `NOVA_BROWSER_AUTOMATION_V2_4_1_INTEGRATION_AUDIT.md` (`0` B), `NOVA_BROWSER_AUTOMATION_V2_REPORT.md` (`10` B), `docs/audits/PHASE_0_8A_2_EMBEDDING_RUNTIME_REPORT.md` (`0` B).

### 5.2 Unreferenced Frontend Modules (`40` files in `apps/frontend/src`)
- **Legacy JARVIS/Orb UI:** `components/dashboard/{ActivityTimelineWidget,DashboardAnalyticsWidget,JarvisBottomQuickActions,JarvisRightContextPanels,NovaHeader,NovaIntelligenceCore,QuickActionsWidget,UniversalCommandArea}.tsx`, `features/dashboard/components/{ActiveWorkCenter,NovaCommandSurface}.tsx`, `features/nova-core/animations/novaCoreAnimations.ts`, `features/nova-core/components/{IntelligenceCapabilities,JarvisHolographicCore,NovaCommandInput,NovaContextPanel,NovaStatus,NovaVoiceControl}.tsx`, `features/nova-core/hooks/useNovaCommand.ts`, `features/universal-command/components/JarvisFloatingCommandBar.tsx`.
- **Unused Legacy Stores:** `stores/{useAgentStore,useChatStore,useDashboardStore,useMemoryStore,useThemeStore}.ts`.
- **Unused Mock Engines / Misc:** `features/voice/mock/mockVoiceEngine.ts`, `features/universal-command/mock/mockExecutionEngine.ts`, `features/conversation/mock/mockConversationEngine.ts`, `features/browser/mock/mockBrowserEngine.ts`, `components/RuntimeDiagnosticsDrawer.tsx`, `layouts/{NavigationItem,SidebarSection,StatusBar}.tsx`, `features/vision/components/VisionTargetPreview.tsx`, `features/device-control/components/SystemExecutionCard.tsx`, `features/browser/hooks/useBrowserControl.ts`, `features/browser/resolvers/pageTargetResolver.ts`, `features/browser/types/browserError.ts`, plus 3 standalone `.test.ts` files (`skillEngine.test.ts`, `approvalTokenVerification.test.ts`, `browserRuntime.test.ts`).

### 5.3 Unreferenced Backend Modules (`27` files in `apps/backend/app`)
- `apps/backend/app/identity/api/router_placeholder.py`
- `apps/backend/app/ai/automation/{explorer_controller,macro_engine}.py`
- `apps/backend/app/ai/automation/providers/{playwright_provider,windows_provider}.py`
- `apps/backend/app/ai/coding/{code_context_manager,repo_understanding,safe_code_editor}.py`
- `apps/backend/app/agents/software_engineer/{debugging,documentation,refactoring,testing}/*.py` (`19` generator/helper modules — keep unless explicitly retiring software-engineer agent sub-capabilities).

---

## 6. Unused Dependency Candidates

- **`apps/frontend/package.json`:** `react-hook-form`, `react-markdown`, and `zod` have `0` imports in `apps/frontend/src`. (`@types/three` is actively required for TypeScript compilation of `three`.)
- **Root `package.json`:** Placeholder echo scripts only; workspace dependencies live in `apps/frontend`, `apps/desktop`, and `apps/backend`.

---

## 7. Broken or Missing References

- **No broken runtime asset paths in active frontend:** Confirmed `/models/red_panda.glb` (`apps/frontend/public/models/red_panda.glb`), `red-panda-core.jpg` (`apps/frontend/src/assets/red-panda-core.jpg`), and `nova-core.png` (`apps/frontend/src/assets/nova-core.png`, still referenced by `VoiceOrb.tsx` and `useNovaVoiceAssistant.ts`) all exist.
- **Empty Workspace Directory:** `apps/browser-extension/` exists under `apps/*` with `0` files.
- **Root `CHANGELOG.md` (`0` B):** Empty placeholder shadows `docs/release/CHANGELOG.md` (`3,760` B).

---

## 8. Runtime and Generated-File Analysis

- **Active Database:** `data/nova_ai.db` (`1,404,928` B, Alembic revision `0006`) + pre-migration backup `data/nova_ai.db.bak_20261223_181301` (`1,339,392` B).
- **Redundant Test Runtime Caches:** `apps/backend/.nova/test_caps_{4,5,6,7,8,12,15}/` (~`32.5 MB` total).
- **Build & Tool Caches:** `apps/frontend/dist/`, `apps/desktop/dist/`, `.ruff_cache/`, `.mypy_cache/`, `.pytest_cache/`, `__pycache__/`.

---

## 9. Feature-to-File Dependency Map

| Capability | Primary Implementation Files |
|---|---|
| **AI Conversation & Inference** | `apps/backend/app/ai/gateway/`, `apps/backend/app/inference/`, `apps/backend/app/intelligence/agent_execution_engine.py`, `apps/frontend/src/features/conversation/` |
| **Voice Assistant** | `apps/backend/app/ai/voice/{stt_engine,tts_engine,security_filter}.py`, `apps/backend/app/ai/voice/text_to_speech/isolated_tts_worker.py`, `apps/frontend/src/features/voice/` |
| **Memory & RAG** | `apps/backend/app/ai/memory/embedding_manager.py`, `apps/backend/app/ai/memory/isolated_embedding_worker.py`, `apps/frontend/src/features/memory/` |
| **Agents & Workflows** | `apps/backend/app/intelligence/agent_execution_engine.py`, `apps/backend/app/ai/workflow/branching_engine.py`, `apps/backend/app/ai/orchestrator/gpu_scheduler.py` |
| **Browser Automation** | `apps/backend/app/ai/automation/{browser_controller,browser_workflow,navigation_engine,download_manager}.py`, `apps/backend/app/ai/automation/providers/chrome_cdp_provider.py`, `apps/backend/app/api/v1/browser_workflows_router.py` |
| **Computer Use & Desktop Automation** | `apps/backend/app/ai/desktop_automation/{engine,application_adapter,photoshop_adapter}.py`, `apps/frontend/src/features/native-bridge/` |
| **Scheduling & Proactive Tasks** | `apps/backend/app/ai/automation/proactive_scheduler.py` / `schedules_router.py`, `apps/backend/alembic/versions/0006_*.py`, `apps/frontend/src/features/missions/components/SchedulePanel.tsx` |
| **Approval & Security** | `apps/backend/app/security/approval_manager.py`, `apps/backend/app/identity/`, `apps/backend/app/ai/plugins/{permission_manager,execution_manager}.py` |
| **Notifications & WebSockets** | `apps/backend/app/websocket/router.py`, `apps/backend/app/security/websocket_security.py`, `apps/frontend/src/features/companion/hooks/useCompanionEventSync.ts` |
| **Blender Integration** | `apps/backend/app/ai/desktop_automation/blender_adapter.py`, `apps/backend/tests/test_blender_phase1..9.py` |
| **Red Panda Companion** | `scripts/assets/generate_red_panda_glb.py`, `apps/frontend/public/models/red_panda.glb`, `apps/frontend/src/assets/red-panda-core.jpg`, `apps/frontend/src/features/companion/{components/RedPanda3DCanvas.tsx,components/RedPandaCompanionView.tsx,stores/useCompanionStore.ts}` |
| **Electron Desktop Shell & Shortcuts** | `apps/desktop/src/{main,preload,shortcutManager}.ts`, `apps/frontend/src/features/companion/{types/desktopBridge.ts,hooks/useCompanionShortcutSync.ts}`, `apps/frontend/src/features/settings/components/KeyboardShortcutsSection.tsx` |
| **Database & Persistence** | `data/nova_ai.db`, `apps/backend/alembic/versions/` |

---

## 10. Cleanup Recommendations (With Risk Levels)

| Risk | Target Path(s) | Evidence & Rationale |
|---|---|---|
| **Low** | `apps/backend/.venv-stt.unsigned-bak/` (`6,016` files) | Superseded backup venv; active venvs are `.venv` and `.venv-stt` |
| **Low** | `apps/backend/.nova/test_caps_{4,5,6,7,8,12,15}/` | 7 identical ~4.6 MB test capability/FAISS dump folders |
| **Low** | `F2.0.1_BACKEND_ARCHITECTURE_AUDIT.md` (root) | Byte-identical duplicate of `docs/audits/F2.0.1_BACKEND_ARCHITECTURE_AUDIT.md` |
| **Low** | `0`-byte stale files: `apps/backend/data/nova_ai.db`, `apps/backend/.nova/cache/voice/synthesized_voice_response.wav`, `CHANGELOG.md`, `CODE_OF_CONDUCT.md`, `CONTRIBUTING.md`, `NOVA_BROWSER_AUTOMATION_V2_4_1_INTEGRATION_AUDIT.md`, `docs/audits/PHASE_0_8A_2_EMBEDDING_RUNTIME_REPORT.md`, `NOVA_BROWSER_AUTOMATION_V2_REPORT.md` (`10` B) | Empty/aborted files; `docs/release/CHANGELOG.md` and `data/nova_ai.db` are the real files |
| **Low** | Root phase/version `.md` reports (`35+` historical reports) | Archive into `docs/archive/reports/` (do not delete) |
| **Medium** | `apps/frontend/src/features/nova-core/**`, `components/dashboard/{Jarvis*,NovaIntelligenceCore,NovaHeader,...}.tsx`, `stores/use{Agent,Chat,Dashboard,Memory,Theme}Store.ts`, `mock*.ts` | Unreferenced legacy orb/mock modules; verify no dynamic route/test relies on them before deletion |
| **Medium** | `apps/frontend/package.json` (`react-hook-form`, `react-markdown`, `zod`) | Zero imports in `apps/frontend/src`; run `tsc` + `vite build` after removal |
| **Medium** | `apps/backend/app/identity/api/router_placeholder.py`, `apps/backend/app/ai/automation/{explorer_controller,macro_engine}.py` | Unreferenced modules; verify no dynamic plugin/string import |

---

## 11. Protected Files (Never Delete Without Explicit Approval)

- `data/nova_ai.db` and `data/nova_ai.db.bak_20261223_181301`
- `apps/backend/alembic/**` (all migrations `0001`–`0006`)
- `apps/backend/app/ai/desktop_automation/blender_adapter.py` and `apps/backend/tests/test_blender_phase1..9.py`
- `apps/frontend/public/models/red_panda.glb`, `scripts/assets/generate_red_panda_glb.py`, `apps/frontend/src/assets/red-panda-core.jpg`, `apps/frontend/src/assets/nova-core.png`
- `apps/desktop/**` (Electron main, preload, `shortcutManager.ts`, and tests)
- `apps/backend/app/security/**`, `apps/backend/app/identity/**`, `apps/backend/app/ai/plugins/**`, `apps/backend/app/ai/voice/**`, `apps/backend/app/ai/memory/**`, `apps/backend/app/ai/automation/**`, `apps/backend/app/ai/orchestrator/**`
- All regression tests in `apps/backend/tests/` and `apps/desktop/src/shortcutManager.test.ts`
- `apps/backend/.venv/` and `apps/backend/.venv-stt/`
- `README.md`, `ZERO_COST_DEVELOPMENT_POLICY.md`, and `.agents/`

---

## 12. Recommended Cleanup Order

1. **Remove zero-risk stale caches & duplicate backup venv:** `apps/backend/.venv-stt.unsigned-bak/`, `apps/backend/.nova/test_caps_*`, and `0`-byte stale files (`apps/backend/data/nova_ai.db`, `0`-byte `.wav`/`.md` placeholders).
2. **Deduplicate & organize docs:** Remove root duplicate `F2.0.1_BACKEND_ARCHITECTURE_AUDIT.md` and move historical root `NOVA_*` / `POST_CLEANUP_*` / `REPOSITORY_*` reports into `docs/archive/`.
3. **Verify & prune unused frontend dependencies:** Remove `react-hook-form`, `react-markdown`, `zod` from `apps/frontend/package.json` and re-run `tsc -b && vite build`.
4. **Verify & remove legacy JARVIS/Orb UI & unused stores:** Audit imports one final time, remove confirmed dead legacy UI/mock files, and re-run `tsc -b`, `eslint`, and `vite build`.
5. **Verify & remove `router_placeholder.py` / unused backend stubs** with full `pytest` regression run.
