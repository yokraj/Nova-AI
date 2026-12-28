# Nova AI — Swarm V1.2.1 Strict Plan Schema & DAG Validator Report

**Date:** 2026-12-28  
**Repository:** `C:\Projects\Nova-AI`  
**Git operations:** None (per request)  
**Verdict:** **PASS**

Implemented and integrated a pure, deterministic, fail-closed plan schema and DAG validator at the Swarm execution boundary without weakening any V1.1.10 security invariant or altering existing valid execution flows.

---

## 1. Files Created / Modified

1. `apps/frontend/src/features/swarm/planner/swarmPlanValidator.ts` *(new)*
   - Single source of truth for `SWARM_TOOL_RISK_POLICY`, `getSwarmToolRiskLevel()`, `MAX_PLAN_TASKS = 20`, `MAX_TASK_DEPENDENCIES = 10`, `TOOL_ARG_SCHEMAS`, and `validateSwarmPlan()`.
   - Rejects non-plain objects, dangerous prototype keys (`__proto__`, `constructor`, `prototype`), empty/oversized plans, duplicate/missing task IDs, invalid agent assignments, unknown/shell tools, missing/empty/wrong-type/unexpected tool arguments, missing/self/duplicate/oversized dependencies, and dependency cycles (via Kahn's algorithm topological sort).
   - Returns structured errors `{ code, message, taskId?, field? }` and `topologicalOrder` on success.
2. `apps/frontend/src/features/swarm/runtime/swarmOrchestrator.ts`
   - Re-exports `SWARM_TOOL_RISK_POLICY` and `getSwarmToolRiskLevel` from `swarmPlanValidator.ts` (zero duplication).
   - Runs `validateSwarmPlan({ tasks, dependencies }, agents.map((a) => a.agentId))` before the execution loop; fails closed immediately with `PLAN_VALIDATION_FAILED` and zero executed tasks on any invalid plan.
3. `apps/desktop/scripts/bundle-swarm.cjs`
   - Exported `validateSwarmPlan`, `MAX_PLAN_TASKS`, and `MAX_TASK_DEPENDENCIES` into `dist/swarmRuntime.cjs`.
4. `apps/desktop/src/swarmRunner.test.ts`
   - Added 16-case regression test `validateSwarmPlan enforces schema, limits, tool args, DAG rules, and prototype safety`.

---

## 2. Registered Tool Argument Schemas

| Tool | Required Args | Allowed Args | Non-Empty | Risk (`SWARM_TOOL_RISK_POLICY`) |
| --- | --- | --- | --- | --- |
| `system.get_info` | — | — | — | `LOW` |
| `system.process_list` | — | — | — | `LOW` |
| `filesystem.read_file` | `path` | `path` | `path` | `LOW` |
| `filesystem.create_directory` | `path` | `path` | `path` | `HIGH` |
| `filesystem.create_file` | `path` | `path` | `path` | `HIGH` |
| `filesystem.write_file` | `path`, `content` | `path`, `content` | `path` | `HIGH` |
| *Any other tool* | *Rejected (`UNKNOWN_TOOL`)* | — | — | `HIGH` (fail closed) |

---

## 3. Validation Results — **PASS**

- **Desktop build & Swarm bundle:** `tsc.cmd -p tsconfig.json && node scripts/bundle-swarm.cjs` → `dist\swarmRuntime.cjs` (`242.7kb`, `51ms`)
- **Desktop unit tests:** `node --test dist/shortcutManager.test.js dist/swarmRunner.test.js` → **`8 passed, 0 failed`** (`177.04 ms`)
- **Frontend TypeScript:** `.\node_modules\.bin\tsc.cmd --noEmit` → **PASS** (exit code `0`)
- **Frontend production build:** `.\node_modules\.bin\vite.cmd build` → **PASS** (`✓ built in 12.19s`)

### Live Production Electron Validation (CDP `127.0.0.1:9222`) — **PASS**

- Read-only `Check system info` (`srun_d7b227189ef48a31`): **`COMPLETED`** (valid DAG accepted, zero unnecessary approvals).
- State-changing `Create directory and write README file`:
  - `srun_a06542ac4b166cec`: dialog rendered → modified args rejected (`APPROVAL_ARGS_MISMATCH`) → reloaded mid-approval with exact dialog restored → rejected via UI (`clicked: true`, `FAILED`) → replay rejected (`UNKNOWN_OR_HANDLED_APPROVAL`).
  - `srun_93da78c6eca23031`: approved `create_directory` and `write_file` via UI → **`COMPLETED`**.

---

## 4. Limitations

- LLM planner adapter is intentionally deferred to **V1.2.2**.
- Full standalone Windows E2E (`scripts/runSwarmTests.ts`) was not re-run in this turn.
