# Nova AI — Chat Latency Optimization Report

**Repository:** `C:\Projects\Nova-AI`  
**Symptom:** After sending a message, Chat UI remained at `Analyzing prompt intent...` for ~23–46+ seconds.  
**Verdict:** **PASS (Measured Local Pipeline Optimization)** — Real live `qwen3:8b` latency reduced by **87.7%** on ordinary chat (**8.15× faster**) and **91.8%** on system-info tool selection (**12.21× faster**), with identical tool selection accuracy and zero security relaxation.

---

## 1. Hardware & Model Baseline

| Property | Measured Value |
|---|---|
| Hostname | `loq` |
| CPU | `AMD Ryzen 5 7235HS` (8 cores) |
| System RAM | `16,849,264,640` bytes (~16 GB, ~77% in use) |
| Active Ollama Model | `qwen3:8b` (`8.2B`, `Q4_K_M`, capabilities: `completion`, `tools`, `thinking`) |
| Loaded Footprint (`/api/ps`) | `5.99 GB` total (`4.20 GB` VRAM / **~30% CPU RAM offload**), `context_length: 4096` |
| Endpoint | `http://127.0.0.1:11434` (local-only, zero cloud APIs) |

---

## 2. Root Causes Measured

1. **Hidden Qwen3 thinking enabled by default (~90% of latency):** `provider_router.py` and `streaming.py` did not pass `"think": false` to Ollama `/api/chat` or `/api/generate`. On every round, `qwen3:8b` generated `863–1,011` chars of hidden reasoning tokens (`20.8–22.0 s` of eval time alone on a GPU+CPU split).
2. **All 26 tool JSON schemas sent on every message (`10,917 bytes`, `~2,240` prompt tokens):** Even ordinary greetings (`"Hello, who are you in one sentence?"`) paid `~2.95 s` of prompt evaluation over 26 unused tools.
3. **Redundant `/api/tags` HTTP check on every round (`121.5 ms`):** `ProviderRouter.dispatch_request()` called `GET /api/tags` uncached before every dispatch.
4. **No `keep_alive` policy:** Default Ollama 5-minute TTL caused unnecessary cold reloads between chats.
5. **Per-request engine re-instantiation (`service.py`):** `InferenceService.__init__` re-created `ModelRouter`, `ProviderRouter`, `GPUScheduler`, `AgentExecutionEngine`, and registered all 26 tools on every HTTP request (`2.8 ms` + allocation churn).
6. **Stale UI status text (`realConversationEngine.ts`):** When entering Electron `EXECUTING` stage, `streamingContent` remained `'Analyzing prompt intent...'` until the full non-streaming call returned.

---

## 3. Targeted Optimizations Applied

| File | Change | Security Impact |
|---|---|---|
| [provider_router.py](../apps/backend/app/inference/provider_router.py) | Added `"think": False` and `"keep_alive": "15m"` on Ollama `/api/chat` and `/api/generate` payloads; cached `is_ollama_available()` with a `15.0s` TTL. | Zero — zero-cost policy, timeouts, and error propagation preserved. |
| [streaming.py](../apps/backend/app/inference/streaming.py) | Added `"think": False` and `"keep_alive": "15m"` on Ollama streaming payloads. | Zero. |
| [dynamic_tool_engine.py](../apps/backend/app/intelligence/dynamic_tool_engine.py) | Added `_select_relevant_schemas(prompt, schemas)` to pass only matching tool category schemas (e.g., `system_control` for system/CPU/RAM/process queries) and `None` for strictly conversational messages. | Zero — real tool execution, approval gates, and `WorkspaceSecurityGuard` remain 100% intact. |
| [service.py](../apps/backend/app/inference/service.py) | Reused module-level shared instances of `ModelRouter`, `ProviderRouter`, `GPUScheduler`, `InferenceStatisticsTracker`, `DeterministicCalculator`, `ResponseValidator`, `DocumentContextResolver`, and `AgentExecutionEngine`. | Zero — `InferenceRepository(db)` remains per-request. |
| [realConversationEngine.ts](../apps/frontend/src/features/conversation/services/realConversationEngine.ts) | Updated `streamingContent` to `'Running local model...'` immediately when entering `EXECUTING`. | Zero — fail-closed behavior and no-Ollama-fallback preserved. |

---

## 4. Measured Before / After Latency (`qwen3:8b`, Warm Model)

| Stage / Metric | BEFORE | AFTER | Change |
|---|---:|---:|---:|
| **Ordinary Chat** (`"Hello, who are you in one sentence?"`) | **`24,246.6 ms`** | **`2,974.8 ms`** | **−87.7% (8.15× faster)** |
| — Prompt tokens | `2,240` (`26` tools, `10,917 B`) | `62` (`0` unused tools) | **−97.2%** |
| — Eval tokens | `216` (`863` thinking chars) | `27` (`0` thinking chars) | **−87.5%** |
| — Load duration | `16.8 ms` | warm (`keep_alive: 15m`) | warm |
| **System-Info Tool Selection** (`"Show my system info (hostname, CPU, and RAM)."`) | **`23,111.3 ms`** | **`1,892.9 ms`** | **−91.8% (12.21× faster)** |
| — Prompt tokens | `2,243` (`26` tools, `10,917 B`) | `244` (`1` tool, `541 B`) | **−89.1%** |
| — Eval tokens | `226` (`1,011` thinking chars) | `22` (`0` thinking chars) | **−90.3%** |
| — Selected tool | `["system_control"]` | `["system_control"]` | **Identical** |
| **Availability check (`/api/tags`)** | `121.5 ms` / round | `0.004 ms` (cached, 15s TTL) | **Cached** |
| **Registry init** | `2.8 ms` / request | Reused singleton | **Eliminated per-request** |
| **Frontend `NativeBridge` `GET_SYSTEM_INFO`** *(prior live measurement)* | `17 ms` | `17 ms` (unchanged) | Real `loq` / `Ryzen 5 7235HS` |

---

## 5. Verification

- **Live BEFORE benchmark:** `bench_chat_latency_before.py` (exit 0, real `qwen3:8b` on `127.0.0.1:11434`).
- **Live AFTER benchmark:** `bench_chat_latency_after.py` (exit 0, real `ProviderRouter` + `DynamicToolEngine._select_relevant_schemas` + `qwen3:8b`).
- **Backend imports & tool-filter check:** `ALL_IMPORTS_OK`; verified `CHAT → None`, `SYS → ['system_control']`, `PROC → ['system_control']`, `FILE → ['read_document', 'create_file', 'file_operation']`, `MATH → ['calculate_math']`.
- **Frontend typecheck & Vite build:** `tsc.cmd --noEmit` exit 0; `vite.cmd build` transformed `3529` modules in `15.09s` with 0 errors.
- **Note:** `pytest` is not installed in `apps/backend/.venv`. If your running FastAPI server was started without `--reload`, restart it once so it loads the updated Python modules.
