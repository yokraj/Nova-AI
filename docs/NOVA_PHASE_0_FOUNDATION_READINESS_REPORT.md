# Nova AI — Phase 0: Foundation & Runtime Stabilization Audit

**Audit Date:** 2026-12-22  
**Repository:** `C:\Projects\Nova-AI`  
**Mode:** Strictly Read-Only Audit (no source/config modifications, no service management, no new tests/builds/linters/Git commands executed during this audit)

---

## 1. Executive Summary

Nova AI has a substantial local-first architecture (FastAPI backend, React 19 + TypeScript frontend, Node/TypeScript Native Bridge, Ollama local inference, SQLite + Alembic, `ServerApprovalManager`, and Win32/CDP automation modules). Several foundational blockers from earlier Phase 0.7 reports have now been remediated and verified:
- **Frontend TypeScript & ESLint:** `tsc -b`, `vite build`, and `eslint . --quiet` all pass with **0 errors** (verified in this session).
- **Database & Alembic:** All **61 ORM tables** in `Base.metadata` match `data/nova_ai.db` (`61` tables), and Alembic baseline migration `0005_baseline_61_table_schema` upgrades a fresh SQLite DB cleanly to 61 app tables and is stamped on `data/nova_ai.db`.
- **Primary GPU Scheduler & Default Model:** `apps/backend/app/inference/gpu_scheduler.py` queries real hardware (`NVIDIA GeForce RTX 3050 6GB Laptop GPU`, `6144 MiB total`), flags `qwen3:8b` as `SPLIT [THRASH RISK]`, and recommends `qwen3:4b` (now pulled in Ollama).
- **Vision (`moondream:latest`):** Both `apps/backend/app/ai/vision/providers/ollama_vision.py` and `apps/frontend/src/features/vision/providers/localVisionProvider.ts` are wired to `moondream:latest` (live warm inference verified at `0.84s`).
- **Native Bridge Approval Enforcement:** `apps/frontend/src/features/native-bridge/server/nativeBridgeServer.ts` now enforces `ServerApprovalManager` `approvalToken` verification (HMAC-signed `nbappr_v1.*` and backend-verified `appr_*`, bound to `userId` + canonical SHA-256 `argsHash` + single-use replay + expiry), with 5/5+ approval token tests passing.

**However, Nova is NOT yet ready for Phase 1** due to:
1. **Backend Test Suite Regressions / Stale Tests:** Full `pytest` across 131 suites had **119 failures** (988 passed, 54 skipped) — a mix of pre-Phase-0 approval-gate tests expecting unapproved execution, stale model/dimension assertions (`vllm`, `384` vs `768`), missing optional packages (`pypdf`, `python-docx`), `asyncio` bug in `stt_engine.py`, and sandbox/daemon dependencies.
2. **Voice Runtime Blockers:** `apps/backend/app/ai/voice/stt_engine.py:121` has an `UnboundLocalError` on `asyncio` during transcription, and `.venv-stt` / SAPI TTS runtime requires controlled verification.
3. **Live E2E Daemon Verification Pending:** `:8000` backend + `:3001` Native Bridge + Ollama have not yet been run together end-to-end (`prepare -> approve -> execute -> audit`).
4. **Secondary GPU Scheduler:** `apps/backend/app/ai/orchestrator/gpu_scheduler.py:13-30` still hardcodes `NVIDIA GeForce RTX 4090` (`24576` MiB).

**Overall Verdict:** **CONDITIONAL / NOT YET READY FOR PHASE 1** — complete backend test stabilization, fix `stt_engine.py`, and run live E2E daemon verification first.

---

## 2. Component-by-Component Status

| # | Area | Status | Verification Basis |
|---|---|---|---|
| 1 | Backend | **PARTIAL** | Static + import verified (`app.main` loads, 145 OpenAPI paths); `pytest` has 119 failures across 131 suites |
| 2 | Frontend | **PASS** | Runtime verified (`tsc -b` exit 0, `eslint . --quiet` exit 0, `vite build` exit 0) |
| 3 | Native Bridge | **PASS (Unit/HTTP)** / **NOT VERIFIED (Live :8000 E2E)** | Ephemeral HTTP approval-token tests pass (5/5+); live `:3001` <-> `:8000` daemon E2E not yet run |
| 4 | Security & Approvals | **PASS (Core)** / **PARTIAL (Legacy Tests)** | `ServerApprovalManager`, `approvals_router.py`, `NativeBridgeServer` fail closed; legacy tests still expect unapproved execution |
| 5 | Database & Migrations | **PASS** | Runtime verified (`0005_baseline_61_table_schema` yields 61/61 tables on fresh DB; `nova_ai.db` stamped) |
| 6 | AI Infrastructure & Vision | **PASS** | Runtime verified (`qwen3:4b`, `moondream:latest`, `nomic-embed-text:latest`, `qwen3:8b` in Ollama; `moondream` warm 0.84s) |
| 7 | Automation | **PARTIAL** | Real Win32 ctypes & `ApplicationLauncher` allowlist exist; `UniversalDesktopAutomationEngine` & `BrowserController` have mock/unverified paths |
| 8 | Agent Infrastructure | **PARTIAL** | Planner, `UnifiedToolRegistry`, `missions_router.py`, checkpoints exist; persistent background scheduler & proactive execution not yet built |
| 9 | Voice | **FAIL / PARTIAL** | `stt_engine.py:121` `UnboundLocalError` on `asyncio`; batch REST exists, realtime WS streaming not implemented |
| 10 | Hardware & GPU Scheduling | **PASS (Primary)** / **PARTIAL (Secondary)** | `app/inference/gpu_scheduler.py` & `resource_monitor.py` use real `nvidia-smi`; `app/ai/orchestrator/gpu_scheduler.py` still hardcodes RTX 4090 |

---

## 3. Confirmed Blockers (Exact File Paths & Line References)

1. **`apps/backend/app/ai/voice/stt_engine.py:121`** — `UnboundLocalError: cannot access local variable 'asyncio' where it is not associated with a value` during `transcribe()`, causing `test_local_stt_real_transcription` to fail.
2. **Backend `pytest` suite (119 failures across 131 suites):**
   - Pre-Phase-0 approval-gate tests expecting unapproved execution to succeed:
     - `apps/backend/tests/test_agent_execution_engine.py:100,129,147,208,230,250`
     - `apps/backend/tests/test_automation_engine.py:38,82,114,129,158`
     - `apps/backend/tests/test_desktop_automation.py:14,25,35,46,56,64,109,126,135,155,185`
     - `apps/backend/tests/test_plugin_engine.py:82,93,126,247`
     - `apps/backend/tests/test_safety_engine.py:44`
     - `apps/backend/tests/test_workflow_engine.py:64`
     - `apps/backend/tests/test_f157a_foundation.py:231`
     - `apps/backend/tests/test_v2_1_desktop_interaction.py:84`
   - Stale assertions / contract drift:
     - `apps/backend/tests/inference/test_inference.py:167` (expects `"vllm"` instead of `"ollama"` under Zero-Cost Policy)
     - `apps/backend/tests/vector_memory/test_vector_memory.py:167` (expects `384` instead of `768`)
     - `apps/backend/tests/test_dashboard_api.py:355,377,416,452,471` (`401` without auth)
     - `apps/backend/tests/test_ai_gateway.py` (10 failures on legacy `GenerationRequest.model` / `AIGateway` v2 contracts)
     - `apps/backend/tests/test_software_engineer_foundation.py:52,76,96,127,143` (`PyAutoGUIProvider` missing `clipboard`)
3. **`apps/backend/app/ai/orchestrator/gpu_scheduler.py:13-30`** — Still hardcodes `NVIDIA GeForce RTX 4090` (`total_vram_mb=24576`, `total_ram_mb=32768`), contradicting the real RTX 3050 6GB host.
4. **Live Daemon E2E (`:8000` + `:3001` + Ollama):** Not yet executed end-to-end.

---

## 4. Working Capabilities vs. Mocks, Placeholders & Unverified Implementations

- **Verified Working (Runtime):**
  - Frontend build/typecheck/lint (`tsc -b`, `vite build`, `eslint . --quiet`).
  - Alembic 61-table baseline (`0005_baseline_61_table_schema`) on fresh SQLite DB and stamped `data/nova_ai.db`.
  - Primary GPU scheduler (`apps/backend/app/inference/gpu_scheduler.py`) with `nvidia-smi` + `psutil` + `qwen3:4b` default.
  - Ollama models (`qwen3:4b`, `moondream:latest`, `nomic-embed-text:latest`, `qwen3:8b`) and live `moondream:latest` vision inference (`0.84s` warm).
  - `NativeBridgeServer` approval-token enforcement (`approvalTokenVerification.test.ts`: valid, replay, tampered args, wrong owner, missing token, expired token, unreachable backend).
- **Implemented (Static / Partially Verified):**
  - `ServerApprovalManager` (`apps/backend/app/security/approval_manager.py`), `approvals_router.py`, `missions_router.py`, `UnifiedToolRegistry` (`apps/backend/app/intelligence/unified_tool_registry.py`), `ApplicationLauncher` allowlist (`apps/backend/app/ai/desktop_automation/application_launcher.py`).
  - `BrowserController` (`apps/backend/app/ai/automation/browser_controller.py`) with `ChromeCDPBrowserProvider` and `ServerApprovalManager` boundary checks.
- **Mocks / Placeholders / Missing:**
  - `apps/backend/app/ai/vision/providers/mock_provider.py` and `apps/frontend/src/features/vision/providers/mockVisionProvider.ts` (explicit mock fallbacks).
  - `apps/desktop`, `apps/browser-extension`, `packages/{config,sdk,shared,ui}` are empty placeholders.
  - Persistent background mission scheduler (missions continuing after UI closes), proactive memory-driven nudges, and realtime WebSocket STT streaming are **not implemented**.
  - Embedding work in Phase 0.8A remains **paused** (not reopened).

---

## 5. Security and Approval Risks

- **Resolved in Phase 0:**
  - `NativeBridgeServer` (`nativeBridgeServer.ts`) no longer executes OS/FS/process/CDP actions without a valid `ServerApprovalManager` `approvalToken` bound to `userId` and canonical SHA-256 `argsHash`.
  - `ApplicationLauncher` enforces a strict executable allowlist and `DISALLOWED_INTERPRETERS` / `DISALLOWED_CLI_FLAGS`.
- **Remaining Risks:**
  - `NativeBridgeClient.execute_native` (`apps/backend/app/ai/desktop_automation/native_bridge_client.py`) and `UniversalDesktopAutomationEngine` (`apps/backend/app/ai/desktop_automation/engine.py`) have legacy paths that require runtime E2E verification to confirm zero bypasses when `:3001` is live.
  - `apps/backend/.venv/Scripts/alembic.exe` (and similar pip `.exe` shims) are blocked by Windows Smart App Control `[WinError 4551]`; always invoke via `python.exe -m <module>`.

---

## 6. Hardware Compatibility Findings

- **Host Hardware (Measured):** Windows 11, **NVIDIA GeForce RTX 3050 6GB Laptop GPU** (`6144 MiB` total, ~`4493–4992 MiB` free), **16068 MiB (~15.69 GiB) RAM**.
- **Model Feasibility:**
  - `nomic-embed-text:latest` (`274 MiB`), `qwen3:4b` (`2500 MiB`), and `moondream:latest` (`1740 MiB`) fit in VRAM; however `qwen3:4b + moondream:latest` (`4240 MiB`) is tight against usable VRAM after 10% headroom, so `OllamaVisionProvider._ensure_vram_capacity()` uses `plan_eviction()` to swap sequentially when needed.
  - `qwen3:8b` (`5230 MiB`) exceeds usable VRAM and is correctly flagged `SPLIT [THRASH RISK]` (opt-in fallback only).
- **Remaining Hardware Defect:** `apps/backend/app/ai/orchestrator/gpu_scheduler.py` still reports `NVIDIA GeForce RTX 4090` (`24576 MiB`).

---

## 7. Dependency and Environment Issues

- **Python `.venv`:** Python 3.14.10 (PSF-signed, Smart App Control compliant). Missing optional document/vision packages: `PIL`/`Pillow`, `pypdf`, `python-docx` (causing `ModuleNotFoundError` in `test_research_engine.py` and `test_vertical_1_document_intelligence.py`, while `ollama_vision.py` was hardened to work without Pillow).
- **Pip `.exe` shims:** Blocked by Smart App Control `[WinError 4551]`; use `python.exe -m pytest`, `python.exe -m alembic`, `python.exe -m uvicorn`.
- **Paused:** `.venv-stt` / Phase 0.8A embedding work was not reopened.

---

## 8. Recommended Fixes Ranked by Severity and Dependency

1. **HIGH — Fix `stt_engine.py:121` `UnboundLocalError` (`asyncio`)** and verify local STT/TTS in `.venv`.
2. **HIGH — Run Live E2E Verification (`:8000` + `:3001` + Ollama):** Verify `prepare -> approve -> execute -> audit` and live OS action through Native Bridge.
3. **MEDIUM — Update Pre-Phase-0 & Stale `pytest` Suites:** Invert the legacy approval-gate tests to assert `ServerApprovalManager` blocks unapproved actions, update stale assertions (`vllm` -> `ollama`, `768`d, auth headers), and fix `app/ai/orchestrator/gpu_scheduler.py` RTX 4090 literals.
4. **LOW — Optional Dependencies:** Decide whether to install `pypdf` / `python-docx` / `Pillow` in `.venv` or mark those tests optional.

---

## 9. Recommended Next Development Phase

Complete the remaining **Phase 0 Stabilization** items above (fix `stt_engine.py`, align legacy `pytest` suites, and pass the live `:8000` + `:3001` + Ollama E2E gate) **before** starting **Phase 1 (Real-Time Desktop Awareness & Control)**.
