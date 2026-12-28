# Nova AI — Swarm V1.2 Intelligent Local Orchestration Architecture Audit

**Date:** 2026-12-28  
**Repository:** `C:\Projects\Nova-AI`  
**Mode:** Strictly Read-Only Audit (zero source or build modifications; no Git operations)  
**Final Verdict:** **READY WITH GAPS**

The verified V1.1.10 secure execution foundation (Electron main-process runner, `ToolExecutor`, `ApprovedTaskLedger`, `SWARM_TOOL_RISK_POLICY`, `NativeBridgeServer`) and local Ollama integration (`LocalModelProvider` targeting `qwen3:8b`) are already in place. Turning Swarm into a genuine local LLM-driven orchestrator requires adding structured LLM planning, strict DAG/schema validation, semantic verification, and explicit deterministic fallback—without altering any V1.1.10 security boundary.

---

## 1. Component Readiness Classification

| Area / Component | Exact Path(s) | Status | Finding |
| --- | --- | --- | --- |
| **Local LLM provider (Ollama)** | `apps/frontend/src/features/ai-runtime/providers/localModelProvider.ts` | **IMPLEMENTED** | Implements `isAvailable()` (`/v1/models` + `/api/tags` fallback), `generatePlan()` with `response_format: { type: 'json_object' }`, `AbortController` timeout (`90_000 ms`). |
| **Model config (`qwen3:8b`)** | `apps/frontend/src/features/ai-runtime/config/modelConfigStore.ts` | **IMPLEMENTED** | Defaults to `LOCAL`, `http://127.0.0.1:11434/v1`, `qwen3:8b`, `temperature: 0.1`, `fallbackToMock: false`. Falls back to `DEFAULT_CONFIG` in Node/Electron main where `window.localStorage` is absent. |
| **Live Ollama daemon availability** | `http://127.0.0.1:11434` | **NOT VERIFIED** | Not probed during this read-only audit. |
| **Swarm Orchestrator & DAG Runner** | `apps/frontend/src/features/swarm/runtime/swarmOrchestrator.ts` | **IMPLEMENTED** | Runs ready tasks in parallel, enforces retries (`maxTaskRetries = 2`), non-retryable auth/approval errors, and cancellation. |
| **DAG Dependency Scheduler** | `apps/frontend/src/features/swarm/scheduler/swarmScheduler.ts` | **IMPLEMENTED** | Computes ready tasks from `COMPLETED` dependencies, completion check, and progress %, **but lacks cycle detection / invalid-dependency rejection**. |
| **Agent Selector** | `apps/frontend/src/features/swarm/planner/swarmAgentSelector.ts` | **PARTIAL** | 5-agent static roster with keyword matching (`folder`, `security`, `test`, `screen`). No LLM-based selection. |
| **Task Decomposer** | `apps/frontend/src/features/swarm/planner/swarmTaskDecomposer.ts` | **PARTIAL** | Template/keyword-based decomposition. No LLM-driven structured plan generation. |
| **ToolExecutor & Approval Identity** | `apps/frontend/src/features/ai-runtime/tool-router/toolExecutor.ts`, `apps/desktop/src/swarmRunner.ts`, `apps/desktop/src/main.ts` | **IMPLEMENTED** | Verified V1.1.10 `${runId}:${taskId}:${argsHash}` single-use ledger, HMAC-SHA256 tokens, 60s expiry, `SWARM_TOOL_RISK_POLICY` fail-closed unknown-tool protection. |
| **SQLite / Vector Memory / RAG** | `apps/backend/app/memory`, `vector_memory`, `rag`, `knowledge_graph`, `database`, `context_engine` | **PARTIAL** | Present in Python FastAPI backend; **not bridged** into the Electron main-process TypeScript Swarm runner. |
| **Semantic Result Verification** | `apps/frontend/src/features/swarm/runtime/swarmOrchestrator.ts` | **MISSING** | Only checks `toolRes.success` and `verifiedState`; no LLM or rubric verification of whether outputs satisfy the original goal. |
| **DAG & Plan Schema Validation** | — | **MISSING** | No validator checking unknown tool names, missing/cyclic dependencies, argument schemas, or max task count on LLM-generated plans. |
| **Deterministic Fallback Policy** | `swarmTaskDecomposer.ts` | **PARTIAL** | Existing deterministic decomposer can serve as an explicit fallback when `LocalModelProvider.isAvailable()` is `false` or times out. |

---

## 2. Proposed V1.2 Architecture (Preserving V1.1.10 Security)

```mermaid
flowchart TD
    Goal["User Goal (SwarmExecutionPanel)"] --> IPC["Electron Main (main.ts)"]
    IPC --> Planner["SwarmPlanRouter"]
    Planner -->|"Ollama online"| LLM["LocalModelProvider (qwen3:8b, JSON mode)"]
    Planner -->|"Ollama offline / timeout"| Det["Deterministic SwarmTaskDecomposer (fallback)"]
    LLM --> Val["Strict Plan & DAG Validator (fail closed)"]
    Det --> Val
    Val --> Orch["SwarmOrchestrator (SWARM_TOOL_RISK_POLICY)"]
    Orch -->|"HIGH / unknown"| Broker["SwarmApprovalBroker + ApprovedTaskLedger (runId:taskId:argsHash)"]
    Orch -->|"LOW read-only"| Exec["ToolExecutor"]
    Broker -->|"Approved once"| Exec
    Exec --> Bridge["NativeBridgeServer (HMAC + session auth)"]
    Bridge --> Verify["Task & Goal Verifier"]
```

### Non-Negotiable Security Invariants
- LLM output is **untrusted data**: it may only propose tasks using registered Swarm tool names and schema-validated arguments.
- Every task **must** pass through `SwarmOrchestrator` → `SWARM_TOOL_RISK_POLICY` → `ToolExecutor` → `NativeBridgeServer`.
- Unknown tools, cyclic DAGs, missing dependencies, or malformed JSON plans **fail closed** (or trigger explicit deterministic fallback—never silent partial execution).
- Zero cloud APIs (`ZeroCostPolicy`); zero arbitrary shell execution; zero secrets exposed to the renderer.

---

## 3. Recommended Implementation Phases (Dependency Order)

1. **Phase V1.2.1 — Plan Schema & DAG Validator:** Add pure TypeScript validator enforcing allowed tool names, argument schemas, unique task IDs, valid dependency IDs, acyclicity (Kahn/DFS), and bounded task count (`maxTasks`).
2. **Phase V1.2.2 — `LocalModelProvider` Swarm Planner Adapter:** Add strict JSON prompt using the 5-agent roster and 6 registered tools, targeting `qwen3:8b` (`http://127.0.0.1:11434/v1`), with bounded timeout and explicit fallback to deterministic `SwarmTaskDecomposer` when unavailable.
3. **Phase V1.2.3 — Dynamic Agent Selection & Context Passing:** Route LLM-selected agents and structured upstream task outputs into `SwarmContextStore` for downstream tasks.
4. **Phase V1.2.4 — Semantic Result Verification:** Add post-execution verifier comparing task outputs against task descriptions/goal, reporting `VERIFIED` / `UNVERIFIED` / `FAILED` honestly.
5. **Phase V1.2.5 — Optional Backend Memory Bridge:** Read-only context fetch from existing FastAPI memory/RAG endpoints when backend is running.

---

## 4. Testing Strategy

- **Unit tests (no Ollama required):** Valid DAG acceptance, cycle rejection, missing dependency rejection, unknown tool rejection, malformed JSON rejection, oversized plan rejection, fallback on timeout/offline.
- **Integration tests (live local Ollama `qwen3:8b`):** Multi-step planning, agent assignment, valid argument generation, approval gating preserved for `HIGH` risk tools.
- **Security regressions:** Confirm LLM-proposed `HIGH` tool still requires interactive approval and cannot forge `runId`, `taskId`, `argsHash`, or bypass `ToolExecutor`.
