# Nova AI — Swarm V1.2.3 Dynamic Agent Selection & Context Passing Report

**Date:** 2026-12-28  
**Repository:** `C:\Projects\Nova-AI`  
**Git operations:** None (per request)  
**Verdict:** **PASS**

Swarm now supports **context-aware, LLM-driven dynamic agent selection** across the full 5-agent registered roster (strictly validated against the roster) and **scoped, size-bounded upstream dependency context passing** that prevents unrelated task data leakage.

---

## 1. Files Modified

1. `apps/frontend/src/features/swarm/planner/swarmAgentSelector.ts`
   - Added `getAvailableRoster()` returning defensive copies of the 5 registered agents.
   - Added `resolveAgentsByIds(agentIds)` deduplicating and strictly filtering against the registered roster (unknown/rogue agent IDs ignored).
2. `apps/frontend/src/features/swarm/context/swarmContextStore.ts`
   - Added `ScopedTaskContext` and `buildTaskContext(task, maxCharsPerDep = 400, maxTotalChars = 1500)`.
   - Includes only the original goal, assigned agent, task description, and outputs from the task's **declared upstream dependencies** (isolating unrelated tasks and bounding length).
3. `apps/frontend/src/features/swarm/runtime/swarmOrchestrator.ts`
   - When `useLocalLlmPlanner` is enabled, passes the full registered roster to `SwarmLlmPlanner.planGoal()` and resolves `agents` dynamically from the validated plan's `assignedAgentId`s.
   - Preserves deterministic keyword fallback when unavailable or disabled.
   - Builds `contextStore.buildTaskContext(t)` before executing each ready task and records a structured `AGENT_HANDOFF` message when upstream outputs exist (never treated as execution authority).
4. `apps/desktop/scripts/bundle-swarm.cjs`
   - Exported `SwarmAgentSelector` and `SwarmContextStore` into `dist/swarmRuntime.cjs`.
5. `apps/desktop/src/swarmRunner.test.ts`
   - Added `SwarmAgentSelector resolves registered agents only and SwarmContextStore isolates & bounds context`.

---

## 2. Build & Unit Test Results — **PASS**

- **Desktop build & Swarm bundle:** `tsc.cmd -p tsconfig.json && node scripts/bundle-swarm.cjs` → `dist\swarmRuntime.cjs` (`276.3kb`, `111ms`)
- **Desktop unit tests:** `node --test dist/shortcutManager.test.js dist/swarmRunner.test.js` → **`10 passed, 0 failed`** (`314.60 ms`)
- **Frontend TypeScript:** `.\node_modules\.bin\tsc.cmd --noEmit` → **PASS** (exit code `0`)
- **Frontend production build:** `.\node_modules\.bin\vite.cmd build` → **PASS** (`✓ built in 15.67s`)

---

## 3. Live Local Ollama `qwen3:4b` Dynamic Multi-Agent Test — **PASS**

Goal: `"Check system info, list running processes, and read data/swarm_workspace/README.txt"` (full 5-agent roster supplied):

- **`ok`:** `true` | **`planningMode`:** `"LLM"`
- **Dynamically selected agents (3 of 5):** `["agent-arch-01", "agent-ops-04", "agent-vis-05"]`
- **Validated DAG:**
  1. `t1` (`agent-arch-01`): `system.get_info`, `deps: []`
  2. `t2` (`agent-ops-04`): `system.process_list`, `deps: ["t1"]`
  3. `t3` (`agent-vis-05`): `filesystem.read_file`, `deps: ["t1", "t2"]`
- **Timings:** `load: 12ms`, `promptEval: 80ms`, `eval: 6416ms`, `total: 6514ms` (wall `19,041ms` including validation retry).

---

## 4. Security & Guarantees Preserved

- Zero changes to `SWARM_TOOL_RISK_POLICY`, `ApprovedTaskLedger` (`runId:taskId:argsHash`), HMAC-SHA256 approval tokens, single-use expiry, IPC authorization, or `NativeBridgeServer`.
- Note: `qwen3:4b` assigned `agent-vis-05` to `filesystem.read_file`; adding optional agent-capability-to-tool matching in `validateSwarmPlan()` can tighten semantic assignment accuracy in V1.2.4.
- No cloud APIs; no Git operations.
