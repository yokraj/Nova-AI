# Nova Browser Automation V2.5.3.1 — Narrow Crash-Window Audit

**Date:** 2026-12-22  
**Repository:** `C:\Projects\Nova-AI`  
**Audit Type:** Read-Only Crash-Window Audit (no production code modified)

---

## 1. Audited Code Paths & Checkpoint Format

- `apps/backend/app/ai/automation/proactive_scheduler.py`:
  - `dispatch_run()` (lines 466–556)
  - `recover_stale_claims()` (lines 344–387)
  - `recover_interrupted_runs()` (lines 688–778)
- `apps/backend/app/ai/automation/browser_workflow.py`:
  - `_save_checkpoint()` (lines 364–386)
  - `load_workflow()` (lines 388–439)
  - `get_workflow_by_agent_plan()` (lines 464–471)
  - `create_workflow()` (lines 473–495)

Checkpoint `world_state_references` currently persists (`browser_workflow.py:374-383`):
- `owner_user_id`
- `agent_plan_id`
- `current_step_index`, `pending_approval_id`, `pending_action_preview`, `auth_prompt`, `recovery_explanation`, `steps`
- **No `scheduled_run_id` field is persisted.**

---

## 2. Direct Answers to Audit Questions

### Q1. Can a workflow exist on disk while its scheduled run has neither association ID?
**YES (Confirmed Gap).**  
In `proactive_scheduler.py:508-532`:
1. Line 512 calls `executor.create_workflow(goal=plan.user_goal, user_id=owner_user_id, agent_plan_id=plan.plan_id)`, which writes `bwf_<id>.json` to `DurableCheckpointStore` (`browser_workflow.py:486`).
2. Lines 519–532 only *then* execute `UPDATE scheduled_task_runs SET status='RUNNING', agent_plan_id=..., workflow_id=... WHERE id=run_id AND status='CLAIMED'` and `await session.commit()`.

If the process crashes (or `session.commit()` fails) between line 512 and line 532, `bwf_<id>.json` exists on disk in `PENDING` state while `scheduled_task_runs` still has `status='CLAIMED'`, `agent_plan_id=None`, and `workflow_id=None`.

### Q2. Can `recover_interrupted_runs()` discover such an orphan workflow?
**NO.**  
In `proactive_scheduler.py:706-714`, `recover_interrupted_runs()` only searches by `run.workflow_id` (line 707) or `run.agent_plan_id` (line 711). When both are `None`, `wf` is `None`. It falls through to lines 763–773, marks the `CLAIMED` run `FAILED` (`"Interrupted scheduled run recovered without blind retry; external execution status unknown."`), clears `active_run_id`, and leaves `bwf_<id>.json` orphaned on disk.

*(Note: Because `create_workflow()` has not executed any browser steps yet, no external browser side effect occurred in this window, and failing the run prevents duplicate execution — but the orphan checkpoint is not discovered or linked.)*

### Q3. Is there a stable correlation identifier persisted before workflow creation?
**NO.**  
`plan.plan_id` is generated ephemerally in memory by `engine.create_plan()` (`proactive_scheduler.py:503`) and is not written to `scheduled_task_runs` until line 525 (after `create_workflow()`). Likewise, `BrowserWorkflowExecution` does not store `scheduled_run_id`.

### Q4. Can repeated dispatch create duplicate workflows for one scheduled run?
- **Across sequential polls / restarts:** No, once line 532 commits `status='RUNNING'`, `agent_plan_id`, and `workflow_id` (and line 499 short-circuits if either ID is already set).
- **Under concurrent `dispatch_run(same_run_id)` calls before line 532 commits:** Yes — two concurrent callers could both pass line 499 (`CLAIMED`, no IDs), both call `create_workflow()` (creating two `bwf_*.json` files), and then one would fail `upd.rowcount == 0` at line 529 and roll back.

### Q5. Can non-browser execution be duplicated after a crash?
**No automatic retry occurs.**  
If a crash happens before line 532 commits, `engine.execute_plan()` (line 535) has not been called. If a crash happens during `engine.execute_plan()`, `run.status` is `RUNNING` with `workflow_id=None`; on restart, `recover_interrupted_runs()` (lines 763–773) marks it `FAILED` and clears `active_run_id` without retrying. *(Exactly-once external side effects are not claimed if a crash occurs mid-execution.)*

### Q6. Are approval/authentication pauses preserved through restart?
**YES (with fail-closed approval behavior).**  
`AWAITING_APPROVAL` and `AWAITING_AUTH` states are persisted in both `bwf_<id>.json` and `scheduled_task_runs` (`status`, `approval_id`, `workflow_id`, `active_run_id`). On restart, `recover_interrupted_runs()` (lines 716–731) preserves `AWAITING_APPROVAL` and `AWAITING_AUTH` without auto-approving or auto-resuming. *(Note: `ServerApprovalManager` holds approval records in memory; after a full process restart, `verify_approval()` will reject stale in-memory IDs and fail closed until a new approval is issued.)*

---

## 3. Recommended Smallest Targeted Fix

To close the crash window and eliminate orphan workflows completely:

1. **Persist `agent_plan_id` (and transition `CLAIMED -> RUNNING`) *before* calling `create_workflow()`:**
   - In `dispatch_run()`, immediately after `plan = engine.create_plan(...)`, execute the conditional `UPDATE scheduled_task_runs SET status='RUNNING', agent_plan_id=plan.plan_id, started_at_utc=now WHERE id=run_id AND status='CLAIMED'` and `commit()` **first**.
   - This both eliminates concurrent `dispatch_run(same_run_id)` races before `create_workflow()` and guarantees `agent_plan_id` is durably persisted in the DB before `bwf_<id>.json` is created.
2. **Persist `scheduled_run_id` on `BrowserWorkflowExecution`:**
   - Add `scheduled_run_id: Optional[str] = None` to `BrowserWorkflowExecution` and `world_state_references` in `_save_checkpoint()` / `load_workflow()`.
   - Pass `scheduled_run_id=run.id` into `executor.create_workflow(...)`.
3. **Update `workflow_id` after `create_workflow()` and support `scheduled_run_id` fallback in `recover_interrupted_runs()`:**
   - Save `run.workflow_id = pre_workflow_id` in DB before `execute_plan()`.
   - In `recover_interrupted_runs()`, if `run.workflow_id` is `None`, check `get_workflow_by_agent_plan(run.agent_plan_id, run.owner_user_id)` and fall back to `get_workflow_by_scheduled_run(run.id, run.owner_user_id)`. If the recovered workflow is still `PENDING` (0 steps executed), it can be safely linked and started or marked `FAILED` cleanly without leaving an orphan on disk.
