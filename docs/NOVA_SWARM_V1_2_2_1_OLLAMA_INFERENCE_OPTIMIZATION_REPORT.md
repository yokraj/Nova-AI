# Nova AI — Swarm V1.2.2.1 Ollama Native Inference Optimization Report

**Date:** 2026-12-28  
**Repository:** `C:\Projects\Nova-AI`  
**Git operations:** None (per request)  
**Verdict:** **PASS**

Switching `SwarmLlmPlanner` from `/v1/chat/completions` to Ollama's native **`/api/chat`** endpoint with `think: false`, `format: "json"`, `stream: false`, and `keep_alive: "5m"` eliminated the 60-second Qwen3 thinking-mode timeout on RTX 3050 6GB. **All 4 live Ollama benchmarks (cold & warm, simple & multi-step, both `qwen3:4b` and `qwen3:8b`) succeeded and passed `validateSwarmPlan()`.**

---

## 1. Files Modified

1. `apps/frontend/src/features/swarm/planner/swarmLlmPlanner.ts`
   - Calls native `${nativeBaseUrl}/api/chat` (stripping trailing `/v1` cleanly) with:
     - `think: false`
     - `format: 'json'`
     - `stream: false`
     - `keep_alive: '5m'` (configurable via `options.keepAlive`)
     - `options: { temperature: config.temperature, num_predict: maxTokens }` (`DEFAULT_MAX_TOKENS = 1024`)
   - Parses `message.content` (with backward-compatible fallback to `choices[0].message.content`).
   - Returns Ollama timing metrics (`loadDurationMs`, `promptEvalDurationMs`, `evalDurationMs`, `totalDurationMs`).
   - Preserves mandatory `validateSwarmPlan()` gate, max 1 repair retry, explicit `planningMode` (`LLM` / `DETERMINISTIC_FALLBACK` / `FAILED`), and `AbortSignal` cancellation.
2. `apps/desktop/src/swarmRunner.test.ts`
   - Updated mock response shape to native Ollama `message.content` + nanosecond duration fields.

---

## 2. Live Local Ollama Benchmark (RTX 3050 6GB, `http://127.0.0.1:11434/api/chat`) — **PASS (4/4)**

| Case | Model | Elapsed | Load | Prompt Eval | Generation | Validated DAG | Mode |
| --- | --- | ---: | ---: | ---: | ---: | --- | --- |
| Cold simple (`Check system info`) | `qwen3:4b` | `23,548 ms` | `10 ms` | `21,691 ms` | `1,603 ms` | `t1: system.get_info` | **`LLM`** |
| **Warm multi-step** (`info → README`) | **`qwen3:4b`** | **`3,713 ms`** | **`8 ms`** | **`49 ms`** | **`3,586 ms`** | **`t1 → t2: filesystem.read_file`** | **`LLM`** |
| Cold simple (`Check system info`) | `qwen3:8b` | `18,060 ms` | `12,252 ms` | `722 ms` | `4,981 ms` | `t1: system.get_info` | **`LLM`** |
| Warm multi-step (`info → README`) | `qwen3:8b` | `11,416 ms` | `9 ms` | `517 ms` | `10,825 ms` | `t1 → t2: filesystem.read_file`** | **`LLM`** |

**Before (V1.2.2 `/v1/chat/completions`):** Both `qwen3:8b` and `qwen3:4b` timed out at `>60,000 ms`.  
**After (V1.2.2.1 `/api/chat`, `think: false`):** **`3.7s` warm (`qwen3:4b`, 3.1× faster than `qwen3:8b`)** and **`11.4s` warm (`qwen3:8b`)**.

**Hardware-aware recommendation:** `qwen3:4b` is the fastest warm planner for RTX 3050 6GB (`3.7s` multi-step). Per constraints, the user's configured default in `ModelConfigStore` (`qwen3:8b`) was **not** automatically changed.

---

## 3. Build & Test Results — **PASS**

- **Desktop build & Swarm bundle:** `tsc.cmd -p tsconfig.json && node scripts/bundle-swarm.cjs` → `dist\swarmRuntime.cjs` (`273.8kb`, `83ms`)
- **Desktop unit tests:** `node --test dist/shortcutManager.test.js dist/swarmRunner.test.js` → **`9 passed, 0 failed`** (`268.38 ms`)
- **Frontend TypeScript:** `.\node_modules\.bin\tsc.cmd --noEmit` → **PASS** (exit code `0`)
- **Frontend production build:** `.\node_modules\.bin\vite.cmd build` → **PASS** (`✓ built in 15.34s`)

---

## 4. Security & Guarantees Preserved

- Zero changes to `SWARM_TOOL_RISK_POLICY`, `ApprovedTaskLedger` (`runId:taskId:argsHash`), HMAC-SHA256 approval tokens, single-use expiry, IPC authorization, or `NativeBridgeServer`.
- No cloud APIs; no arbitrary shell execution; no Git operations.
