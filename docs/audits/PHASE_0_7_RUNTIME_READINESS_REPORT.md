# NOVA AI — PHASE 0.7 CONTROLLED RUNTIME READINESS AUDIT REPORT

- **Repository:** `C:\Projects\Nova-AI`
- **Date:** `2026-12-21`
- **Host Platform:** Windows 11 (Smart App Control `VerifiedAndReputablePolicyState = 1`), Physical RAM `15.69 GiB` (`4.65 GiB` available during inspection), GPU `NVIDIA GeForce RTX 3050 6GB Laptop GPU` (`6144 MiB` total VRAM, `1509 MiB` used, `4493 MiB` free)
- **Audit Mode:** Read-only runtime readiness & configuration inspection (no package changes, no service start/stop, no model downloads, no builds/lint/tests, no computer-control execution).

---

## Executive Readiness Matrix

| Component | Status | Evidence (Static vs Runtime Verified) | Remaining Blockers |
|---|---|---|---|
| **Main Python environment** | **PASS** | **Runtime Verified:** `apps/backend/.venv/Scripts/python.exe` (`Python 3.14.10`, `Valid` PSF Authenticode signature) has `fastapi 0.139.0`, `sqlalchemy 2.0.51`, `pydantic 2.13.4`, `uvicorn 0.51.0`, `websockets 17.4`, `pytest 9.2.0`, `pytest-asyncio 1.5.0`, `edge-tts 7.4.2`; core imports succeeded. (`faster-whisper`, `fastembed`, `onnxruntime` live in `.venv-stt`). | None for core backend/test/browser runtime. |
| **STT/TTS environment** | **PASS** | **Runtime Verified:** `apps/backend/.venv-stt/Scripts/python.exe` now runs under Smart App Control (`Python 3.14.10`, `Status: Valid`, `CN=Python Software Foundation`). `faster-whisper 1.2.1`, `fastembed 0.10.0`, `onnxruntime 1.32.0`, and `edge-tts 7.4.2` all imported cleanly (`STT_IMPORTS_OK`). (`piper-tts` is absent). | Verify `uv` invocations do not reintroduce unsigned standalone interpreters if recreated later. |
| **Backend** | **PARTIAL** | **Import Verified / Daemon Not Running:** `from app.main import app` imported cleanly in `.venv`, registering `141` OpenAPI REST paths, `/ws/dashboard`, `ServerApprovalManager`, `ConnectionManager`, and security middlewares. `.env` sets `DEBUG=False`, `HOST=127.0.0.1`, `PORT=8000`. | Live Uvicorn server on `http://127.0.0.1:8000` is down (`BACKEND_DOWN`); lifespan boot (`RuntimeKernel`) and live `/api/ready` not runtime verified. |
| **Database** | **PARTIAL** | **Static & Read-Only SQLite Inspection:** `.env` enables `USE_SQLITE_FALLBACK=True` resolving `settings.get_database_url` to `sqlite+aiosqlite:///C:/Projects/Nova-AI/data/nova_ai.db`. Root `data/nova_ai.db` (`1,331,200` bytes) holds `61` tables, while `apps/backend/data/nova_ai.db` is `0` bytes (`0` tables). | `alembic_version` table is absent in `data/nova_ai.db` (tables created outside Alembic); `alembic/env.py` imports only a subset of models; live DB connectivity not verified while backend is stopped. |
| **Ollama** | **PARTIAL** | **Daemon Live / Vision Mocked:** `http://127.0.0.1:11434/api/tags` responded live with `qwen3:8b` (`5.23 GB`), `moondream:latest` (`1.74 GB`), and `nomic-embed-text:latest` (`274 MB`). `ProviderRouter` targets `127.0.0.1:11434` (`connect=15s`, `read=120s`). | `OllamaVisionProvider` (`ollama_vision.py`) and frontend `LocalVisionProvider` (`localVisionProvider.ts`) are stubbed placeholders targeting `llava` rather than `moondream:latest` (0 `moondream` references in `apps/`). |
| **STT** | **PASS** | **Runtime Import & Cache Verified (Audio Not Recorded):** `.venv-stt` imports `faster-whisper 1.2.1` cleanly; `%USERPROFILE%\.cache\huggingface\hub\models--Systran--faster-whisper-tiny.en` is cached locally; `LocalSTTEngine` targets `cpu`/`int8` with `vad_filter=True`. | Architectural Phase 1 gap (not a Phase 0 blocker): STT operates via batch file upload (`POST /api/v1/voice/transcribe`), not live WebSocket audio streaming. |
| **TTS** | **PASS** | **Dependencies & SAPI Registry Verified (Speech Not Generated):** `edge-tts 7.4.2` is installed and importable in both `.venv` and `.venv-stt`; Windows SAPI `winreg` discovery returned `5` voices (`Microsoft Zira Desktop`, `Microsoft David Desktop`, etc.); Phase 0.6.1 `argparse` fix verified. | Offline SAPI still spawns PowerShell `Add-Type -AssemblyName System.Speech` (env-var safe, no shell interpolation); HTTP audio output only (`/api/v1/voice/tts/generate`), no WebSocket audio streaming. |
| **Embeddings** | **PARTIAL** | **Ollama Model Live & `fastembed` Installed / Worker Flag Bug:** `nomic-embed-text:latest` is present in Ollama; `fastembed 0.10.0` + `onnxruntime 1.32.0` import in `.venv-stt`. | **Code defect:** `EmbeddingManager.__init__` (`embedding_manager.py:40-43`) runs `import fastembed` inside `.venv`, catching `ImportError` and setting `self._worker_failed = True`, which disables the `.venv-stt` worker fallback; `0.2s` Ollama timeout forces deterministic SHA-256 fallback if Ollama takes >200ms to cold-load. |
| **Native Bridge** | **NOT VERIFIED** | **Static Security Inspection Only:** `nativeBridgeServer.ts`, `bridgeSecurityGuard.ts`, `executableRegistry.ts`, and `windowsNativeHelper.ts` implement HMAC `v1` session auth (`4h` TTL, `2h` rotation, `5m` grace), origin checks, `realpathSync` workspace containment, allowlisted launching, wildcard/protected-process blocks, and `win32_api_wrapper.py` `execFile` delegation (zero PowerShell). | Bridge on `http://127.0.0.1:3001` is down (`BRIDGE_DOWN`); live HTTP HMAC auth, expiry, rotation, and PID checks remain runtime-unverified. Also, `nativeBridgeServer.ts` does not independently verify a `ServerApprovalManager` `approvalToken`. |
| **Frontend** | **FAIL** | **Existing Report & Static Config Inspection:** `APP_CONFIG` points to `localhost:8000/api/v1`, `ws://localhost:8000/ws/dashboard`, `127.0.0.1:3001`, `127.0.0.1:11434`. `SecurityApprovalBanner.tsx` integrates live `/inference/approvals/pending` endpoints; `useDashboardData.ts` guards `/ws/dashboard` behind an auth token. | Per Phase 0.6 report (not re-run here): **`npx tsc -b --noEmit` fails with `27` TS errors** (halting `npm run build`), **`eslint .` fails with `168` problems (`25` errors, `143` warnings)**, and `LocalVisionProvider` / `MockTextToSpeechEngine` remain mocked. |
| **GPU scheduler** | **FAIL** | **Static Config vs Live `nvidia-smi` Hardware Mismatch:** `nvidia-smi` reports one `NVIDIA GeForce RTX 3050 6GB Laptop GPU` (`6144 MiB` total, `4493 MiB` free). | `gpu_scheduler.py:21-22` hardcodes two fake `NVIDIA RTX 4090` GPUs (`24576 MiB` each); `config.py:35` sets `max_vram_reservation_mb=24576`; `model_dispatcher.py:13-14` reserves `8192 MiB` simultaneously (`qwen3-8b` + `faster-whisper-large-v3`); `resource_monitor.py` returns hardcoded dummy stats (`16.0 GB` RAM, `2.1 GB` VRAM). No model-swapping enforcement exists for 6GB VRAM. |

---

## Detailed Findings by Audit Area

### 1. Python Environments (Runtime Verified)
- **Main Backend (`C:\Projects\Nova-AI\apps\backend\.venv\Scripts\python.exe`):** `Python 3.14.10`, Authenticode `Valid` (`CN=Python Software Foundation`). Installed versions verified via `importlib.metadata`: `fastapi 0.139.0`, `sqlalchemy 2.0.51`, `pydantic 2.13.4`, `uvicorn 0.51.0`, `websockets 17.4`, `pytest 9.2.0`, `pytest-asyncio 1.5.0`, `edge-tts 7.4.2`. Intentionally absent from `.venv`: `faster-whisper`, `fastembed`, `onnxruntime` (present in `.venv-stt`).
- **STT/TTS/Embedding (`C:\Projects\Nova-AI\apps\backend\.venv-stt\Scripts\python.exe`):** Rebuilt on `Python 3.14.10`, Authenticode `Valid` (`CN=Python Software Foundation`) — Smart App Control block from Phase 0.6 is **resolved**. Verified installed and importable (`STT_IMPORTS_OK`): `faster-whisper 1.2.1`, `fastembed 0.10.0`, `onnxruntime 1.32.0`, `edge-tts 7.4.2`. `piper-tts` is `MISSING` (not used by `isolated_tts_worker.py` or `voice_router.py`).
- **Windows SAPI Registry (Runtime Verified):** `get_installed_sapi_voices()` via `winreg` succeeded from `.venv`, enumerating `5` voices (`Microsoft David Desktop`, `Microsoft Zira Desktop`, `Microsoft David`, `Microsoft Mark`, `Microsoft Zira`).

### 2. Backend & Database Readiness
- **FastAPI Import & Routing (Import Verified):** `from app.main import app` succeeded cleanly in `.venv`, registering `141` OpenAPI paths across `/api/system/*`, `/api/v1/*`, plus `/ws/dashboard`. `ServerApprovalManager`, `ConnectionManager`, `SecurityHeadersMiddleware`, and `RequestTracingMiddleware` initialize on import.
- **Configuration (`.env` / `Settings`):** `DEBUG=False`, `HOST=127.0.0.1`, `PORT=8000`, `AI_DEFAULT_MODEL=qwen3:8b`, `ZERO_COST_POLICY_ENFORCED=True`, `ALLOW_PAID_APIS=False`.
- **Database State (Read-Only Inspection):**
  - `USE_SQLITE_FALLBACK=True` and `SQLITE_DB_PATH=./data/nova_ai.db` resolve against `ROOT_DIR` to `C:\Projects\Nova-AI\data\nova_ai.db` (`1,331,200` bytes, `61` tables present, **no `alembic_version` table**).
  - A stray empty `0`-byte `C:\Projects\Nova-AI\apps\backend\data\nova_ai.db` (`0` tables) also exists.
  - `alembic.ini` uses a placeholder URL while `alembic/env.py` delegates to `app.database.session.engine`.
- **Live Server Status:** `http://127.0.0.1:8000/health` returned unreachable (`BACKEND_DOWN`), so `lifespan` startup (`RuntimeKernel.boot()`) and live `/api/ready` checks were **not runtime verified**.

### 3. Local AI Readiness (Ollama, Embeddings, Vision)
- **Ollama Daemon (Live Probe Verified):** `http://127.0.0.1:11434/api/tags` returned `qwen3:8b` (`5,225,388,164` bytes), `moondream:latest` (`1,738,451,197` bytes), and `nomic-embed-text:latest` (`274,302,450` bytes).
- **Text Inference (`ProviderRouter` / `InferenceConfig`):** Configured for Ollama (`http://127.0.0.1:11434`, `qwen3:8b`, `ZeroCostPolicy` enforced, bounded `httpx.Timeout(connect=15.0, read=120.0, write=15.0, pool=15.0)`).
- **Embeddings (`EmbeddingRouter` / `EmbeddingManager`):**
  - `VectorConfig` & `EmbeddingRouter` default to `nomic-embed-text` (`768` dimensions) cleanly.
  - However, `EmbeddingManager.__init__` (`apps/backend/app/ai/memory/embedding_manager.py:40-43`) executes `import fastembed` inside `.venv` (which lacks `fastembed`) and sets `self._worker_failed = True`, disabling `.venv-stt` `fastembed` execution even though `.venv-stt` works. Coupled with its `0.2s` Ollama timeout (`embedding_manager.py:106`), cold-start Ollama delays would silently drop `EmbeddingManager` to its SHA-256 fallback vector.
- **Vision (`OllamaVisionProvider` / `LocalVisionProvider`):** **NOT INTEGRATED WITH `moondream`**. Backend `OllamaVisionProvider` (`ollama_vision.py:20-45`) defaults to `llava` and returns hardcoded placeholder responses; frontend `LocalVisionProvider` (`localVisionProvider.ts:22-135`) defaults to `llava:latest` and returns 3 hardcoded UI targets. Zero references to `moondream` exist in `apps/`.

### 4. Voice Readiness (Static + Env Verified; Audio/Speech Not Invoked)
- **STT:** `.venv-stt` loads `faster-whisper 1.2.1`; `models--Systran--faster-whisper-tiny.en` is cached locally; `LocalSTTEngine` runs batch transcription on `cpu`/`int8` with `vad_filter=True`. Voice WebSocket audio streaming is **not implemented** (`POST /api/v1/voice/transcribe` uses multipart upload).
- **TTS:** `edge-tts 7.4.2` is present in `.venv` and `.venv-stt`; Windows SAPI `winreg` lists `5` voices; `isolated_tts_worker.py` `argparse` crash fixed. Offline SAPI still spawns PowerShell `System.Speech` via environment variables (`shell=False`); HTTP streaming endpoint is `/api/v1/voice/tts/generate`.
- **Frontend Capture/VAD:** `audioCapture.ts` (`MediaRecorder`, `audio/webm;codecs=opus`) and `vadService.ts` (`AudioContext`) operate locally and upload batches over REST.

### 5. Native Bridge Security Readiness (Static Only — Bridge Down)
- **Live Status:** `http://127.0.0.1:3001/health` returned unreachable (`BRIDGE_DOWN`) — all HTTP auth, expiry, rotation, and live execution behaviors are **NOT VERIFIED** at runtime.
- **Static Code Findings:**
  - `nativeBridgeServer.ts`: Enforces `verifySessionToken` (HMAC `v1.<expMs>.<nonce>.<sig>` with `4h` TTL / `2h` rotation / `5m` grace or ephemeral 256-bit secret via `crypto.timingSafeEqual`), `bridgeOriginGuard` origin filtering, `realpathSync` canonical workspace containment + ancestor deletion lock, `ExecutableRegistry` allowlisting (`OPEN_APPLICATION` arg flag checks), wildcard/`protectedProcesses` blocks on `TERMINATE_PROCESS`, and `execFile(..., { shell: false })` delegation to `win32_api_wrapper.py` (via `windowsNativeHelper.ts`).
  - Gap noted: `nativeBridgeServer.ts` validates the bridge session token + `BridgeSecurityGuard`, but does **not** independently validate a per-action `ServerApprovalManager` `approvalToken`.

### 6. Frontend Readiness (Static Inspection + Phase 0.6 Report)
- **Build & Lint Status (from `docs/audits/PHASE_0_6_RUNTIME_VERIFICATION_REPORT.md`, not re-run):**
  - `npx tsc -b --noEmit`: **FAIL** (`27` TypeScript errors across dashboard widgets, `DashboardPage.tsx`, `UniversalCommandArea.tsx`, `novaCoreAnimations.ts`, `NovaCore.tsx`, `NovaStatus.tsx`, `mockVoiceEngine.ts`), halting `npm run build`.
  - `npm run lint`: **FAIL** (`168` problems: `25` errors, `143` warnings). Zero errors/warnings in `SecurityApprovalBanner.tsx`, `useDashboardData.ts`, `dashboardApiService.ts`, or `nativeBridgeServer.ts`.
- **API / WS / Approval Integration:** `APP_CONFIG` configures `localhost:8000/api/v1`, `ws://localhost:8000/ws/dashboard`, `127.0.0.1:3001`, and `127.0.0.1:11434`. `useDashboardData.ts` gates `/ws/dashboard` on presence of an auth token; `SecurityApprovalBanner.tsx` polls and calls live `/inference/approvals/*` APIs. Mocked/stubbed modules remain (`LocalVisionProvider`, `MockTextToSpeechEngine`).

### 7. Hardware Compatibility & GPU Scheduler Audit
- **Measured Host Hardware (`nvidia-smi`, `psutil`):**
  - **GPU:** `NVIDIA GeForce RTX 3050 6GB Laptop GPU` — `6144 MiB` total VRAM (`1509 MiB` in OS/desktop use, **`4493 MiB` free**).
  - **System Memory:** `15.69 GiB` physical RAM (`4.65 GiB` available right now — vs prompt's `12GB` nominal baseline; system is already near ~70% RAM commitment before loading backend/models).
- **Scheduler Accuracy Gaps:**
  - `gpu_scheduler.py:21-22` hardcodes **two `NVIDIA RTX 4090` devices (`24576 MiB` each)**.
  - `config.py:35` defaults `max_vram_reservation_mb` to **`24576`**.
  - `model_dispatcher.py:13-14` lists **`8192 MiB`** of concurrent loaded models (`qwen3-8b-instruct` 5120 MB + `faster-whisper-large-v3` 3072 MB).
  - `resource_monitor.py:11-37` assumes `16.0 GB` RAM and returns static dummy usage numbers.
- **Coexistence & Model Swapping Analysis:**
  - With `~4.49 GiB` free VRAM (`6144 MiB` total) and `~4.65 GiB` free system RAM, `qwen3:8b` (`5.23 GB`) already exceeds free GPU VRAM alone and triggers partial CPU/RAM offloading in Ollama.
  - Keeping `qwen3:8b` (`5.23 GB`) and `moondream:latest` (`1.74 GB`) loaded simultaneously in VRAM is **infeasible** on RTX 3050 6GB.
  - **Model swapping is mandatory:** Ollama calls must enforce explicit eviction/swapping (`keep_alive=0` or sequential slot scheduling) between `qwen3:8b` and `moondream:latest`, while keeping `faster-whisper` (`tiny.en`, already configured on `cpu`/`int8`) and `nomic-embed-text` (`274 MB`) CPU-resident or small-footprint to avoid OOM/thrashing.

---

## Conclusions

1. **Overall Runtime Readiness Verdict:** **NOT READY (`PARTIAL / FAIL`)** — While the Python interpreter/package recovery succeeded (`Smart App Control` resolved for `.venv-stt` and missing backend `.venv` packages installed), live Backend/Bridge services were not running/tested, the frontend fails TypeScript/ESLint builds, `gpu_scheduler.py` mismodels the RTX 3050 6GB hardware, Vision (`moondream`) is unimplemented, and `EmbeddingManager` disables its `.venv-stt` worker.
2. **Confirmed Working Components (Verified in This Audit):**
   - `apps/backend/.venv` (`Python 3.14.10`, PSF-signed) + `fastapi`, `sqlalchemy`, `pydantic`, `uvicorn`, `websockets`, `pytest`, `pytest-asyncio`, `edge-tts`.
   - `apps/backend/.venv-stt` (`Python 3.14.10`, PSF-signed, passes Smart App Control) + `faster-whisper 1.2.1`, `fastembed 0.10.0`, `onnxruntime 1.32.0`, `edge-tts 7.4.2`.
   - Windows SAPI registry discovery (`5` voices) & cached local Whisper model (`tiny.en`).
   - FastAPI `app.main` import (`141` OpenAPI paths, security middlewares, `ServerApprovalManager`, `DEBUG=False`, `HOST=127.0.0.1`).
   - Live Ollama (`127.0.0.1:11434`) with `qwen3:8b`, `moondream:latest`, and `nomic-embed-text:latest` pulled.
3. **Remaining Blockers:**
   - **Frontend Build/Lint Failure:** `27` TypeScript errors + `25` ESLint errors prevent `npm run build`.
   - **Live Services Unverified:** Backend (`:8000`) and Native Bridge (`:3001`) are down (`BACKEND_DOWN` / `BRIDGE_DOWN`).
   - **GPU Scheduler Hardware Mismatch:** Hardcoded dual `RTX 4090` (`24576 MiB`) & `resource_monitor.py` dummy stats instead of RTX 3050 6GB detection and model-swapping.
   - **Mocked Vision & Broken Embedding Worker Flag:** `OllamaVisionProvider` & `LocalVisionProvider` mock `llava` instead of calling Ollama `moondream:latest`; `EmbeddingManager.__init__` sets `_worker_failed = True` when imported from `.venv`.
   - **Database Migration Alignment:** `C:\Projects\Nova-AI\data\nova_ai.db` lacks `alembic_version`, and an empty `0`-byte `apps/backend/data/nova_ai.db` exists.
4. **Exact Next Recommended Milestone:** **Phase 0.8 — Service & Build Stabilization + Live Runtime Integration Test**
   1. Fix `EmbeddingManager._worker_failed` initialization and raise/configure its Ollama embedding timeout.
   2. Fix the `27` TypeScript and `25` ESLint errors in `apps/frontend` so `tsc -b && vite build` and `eslint .` pass cleanly.
   3. Replace hardcoded RTX 4090 values in `gpu_scheduler.py` / `config.py` / `resource_monitor.py` with real RTX 3050 6GB bounds and sequential Ollama model-swapping (`keep_alive`) policy (either here or as Phase 1 entry prerequisite).
   4. Start Backend (`:8000`) and Native Bridge (`:3001`) under controlled verification to test live `/api/ready`, `/ws/dashboard`, and Native Bridge HMAC/process/workspace enforcement end-to-end.
5. **Is Phase 0 Security Sign-Off Justified?** **NO — NOT YET JUSTIFIED.** Although Python backend security gates passed Phase 0.6/0.6.1 unit checks and `.venv-stt` now runs under Smart App Control, live Native Bridge (`:3001`) HMAC/session verification and live FastAPI `/api/ready` + `/ws/dashboard` checks have not executed against running servers, `nativeBridgeServer.ts` does not independently verify `ServerApprovalManager` tokens, and `apps/frontend` fails `tsc -b` and `eslint`.
