# Nova AI — Swarm V1.2.2 Local LLM Planner Adapter Report

**Date:** 2026-12-28  
**Repository:** `C:\Projects\Nova-AI`  
**Git operations:** None (per request)  
**Verdict:** **PARTIAL** *(adapter, validator gate, fallback policy, builds, and 9/9 unit tests PASS; live Ollama `qwen3:8b` and `qwen3:4b` both timed out at 60s under `/v1/chat/completions`, failing closed as designed)*

---

## 1. Files Created / Modified

1. `apps/frontend/src/features/swarm/planner/swarmLlmPlanner.ts` *(new)*
   - Reuses `LocalModelProvider.isAvailable()` and `ModelConfigStore.getConfig()`.
   - Builds a bounded, read-only system prompt containing only the allowed agent IDs and the 6 registered Swarm tools & exact argument schemas (no secrets, no shell tools, no unrestricted filesystem data).
   - Bounds prompt length (`MAX_GOAL_LENGTH = 1000`), output tokens (`max_tokens = 1500`), timeout (`60_000 ms`), and repair attempts (`maxAttempts = 2`).
   - Supports external `AbortSignal` cancellation.
   - Runs strict **`validateSwarmPlan()`** on raw parsed JSON before trusting or normalizing any task field.
   - Explicit fallback policy reporting `planningMode: 'LLM' | 'DETERMINISTIC_FALLBACK' | 'FAILED'` and `fallbackReason`. Never silently pretends deterministic output came from an LLM.
2. `apps/frontend/src/features/swarm/runtime/swarmOrchestrator.ts`
   - Added optional `useLocalLlmPlanner`, `allowDeterministicFallback`, and `llmPlanner` options to `SwarmOrchestratorOptions`.
   - Preserves existing deterministic execution behavior by default when `useLocalLlmPlanner` is not enabled.
   - Logs explicit `planningMode` (`LLM` vs `DETERMINISTIC_FALLBACK`) or fails closed with zero executed tasks when fallback is disabled.
3. `apps/desktop/scripts/bundle-swarm.cjs`
   - Exported `SwarmLlmPlanner` into `dist/swarmRuntime.cjs`.
4. `apps/desktop/src/swarmRunner.test.ts`
   - Added `SwarmLlmPlanner validates LLM plans, handles failures, and respects fallback policy` covering: valid LLM plan, Ollama unavailable (fallback disabled & enabled), timeout, malformed JSON (max 2 attempts), unknown tool, cyclic dependencies, and cancellation.

---

## 2. Build & Unit Test Results — **PASS**

- **Desktop TypeScript & Swarm bundle:** `tsc.cmd -p tsconfig.json && node scripts/bundle-swarm.cjs` → `dist\swarmRuntime.cjs` (`273.0kb`, `58ms`)
- **Desktop unit tests:** `node --test dist/shortcutManager.test.js dist/swarmRunner.test.js` → **`9 passed, 0 failed`** (`189.64 ms`)
- **Frontend TypeScript:** `.\node_modules\.bin\tsc.cmd --noEmit` → **PASS** (exit code `0`)
- **Frontend production build:** `.\node_modules\.bin\vite.cmd build` → **PASS** (`✓ built in 12.93s`)

---

## 3. Live Local Ollama Integration Test — **TIMEOUT (FAILED CLOSED)**

Ollama daemon confirmed online at `http://127.0.0.1:11434` with installed models: `qwen3:8b` (`5.23 GB`), `qwen3:4b` (`2.50 GB`), `moondream:latest`, `nomic-embed-text:latest`.

| Model | Endpoint | Timeout | Elapsed | Result |
| --- | --- | --- | --- | --- |
| `qwen3:8b` | `http://127.0.0.1:11434/v1/chat/completions` | `60_000 ms` | `60,124 ms` | `ok: false`, `planningMode: "FAILED"`, `error: "OLLAMA_TIMEOUT"` |
| `qwen3:4b` | `http://127.0.0.1:11434/v1/chat/completions` | `60_000 ms` | `60,117 ms` | `ok: false`, `planningMode: "FAILED"`, `error: "OLLAMA_TIMEOUT"` |

**Diagnosis & Next Step (V1.2.2.1):** Both Qwen3 models timed out at 60s under `/v1/chat/completions` (likely Qwen3's default thinking/reasoning mode or cold-load latency). Follow-up fix: switch to Ollama's native `/api/chat` with `think: false` (or `reasoning_effort: "none"`) and `format: "json"` to emit structured plans directly within a few seconds on RTX 3050 6GB.

---

## 4. Security & Regression Guarantees Preserved

- Zero changes to `SWARM_TOOL_RISK_POLICY`, `ApprovedTaskLedger` (`runId:taskId:argsHash`), HMAC-SHA256 approval tokens, single-use expiry, IPC authorization, or `NativeBridgeServer`.
- No cloud APIs used; no Git operations performed.
