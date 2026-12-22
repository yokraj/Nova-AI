"""Focused tests for Nova Browser Automation V2.4.2 targeted integration fixes."""

import asyncio
from pathlib import Path
from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient

from app.ai.automation.browser_workflow import (
    BrowserWorkflowExecutor,
    BrowserWorkflowState,
    BrowserWorkflowStep,
)
from app.ai.kernel.durable_checkpoint_store import (
    DurableCheckpointStore,
    LongHorizonTaskCheckpoint,
)
from app.api.v1 import browser_workflows_router
from app.identity.infrastructure.security import create_access_token
from app.intelligence.agent_execution_engine import AgentExecutionEngine
from app.intelligence.unified_tool_registry import ToolExecutionResult
from app.main import app
from app.security.approval_manager import approval_manager


@pytest.fixture(autouse=True)
def _reset_shared_executor():
    BrowserWorkflowExecutor.reset_instance()
    yield
    BrowserWorkflowExecutor.reset_instance()


def test_1_shared_executor_identity_across_integration_points(tmp_path: Path):
    store = DurableCheckpointStore(storage_dir=tmp_path)
    shared = BrowserWorkflowExecutor.get_instance(checkpoint_store=store)
    router_exec = browser_workflows_router.get_browser_workflow_executor()
    engine_a = AgentExecutionEngine()
    engine_b = AgentExecutionEngine()

    assert router_exec is shared
    assert engine_a._get_browser_workflow_executor() is shared
    assert engine_b._get_browser_workflow_executor() is shared


@pytest.mark.asyncio
async def test_2_and_3_shared_in_flight_pause_and_cancel_consistency(tmp_path: Path):
    store = DurableCheckpointStore(storage_dir=tmp_path)
    shared = BrowserWorkflowExecutor.get_instance(checkpoint_store=store)
    engine = AgentExecutionEngine()
    router_exec = browser_workflows_router.get_browser_workflow_executor()

    step_started = asyncio.Event()
    allow_step_finish = asyncio.Event()
    calls = []

    async def slow_exec(name, arguments, approval_token=None, user_id=None, **kw):
        calls.append(name)
        step_started.set()
        await allow_step_finish.wait()
        return ToolExecutionResult(
            success=True,
            tool_name=name,
            output={"title": "Page", "url": "https://example.com", "untrusted_web_content": True},
        )

    steps = [
        BrowserWorkflowStep(
            step_id="bstep_1",
            tool_name="browser_observe",
            arguments={},
            description="Observe 1",
            idempotent=True,
            consequential=False,
        ),
        BrowserWorkflowStep(
            step_id="bstep_2",
            tool_name="browser_extract",
            arguments={"query": "pricing"},
            description="Extract 2",
            idempotent=True,
            consequential=False,
        ),
    ]

    with patch.object(shared.tools, "execute_tool", side_effect=slow_exec):
        wf = shared.create_workflow(goal="test", user_id="u-alice", steps=steps, agent_plan_id="plan_shared_1")
        task = asyncio.create_task(shared._run_from_current(wf, approval_tokens={}))
        await step_started.wait()

        # Concurrent resume from AgentExecutionEngine sees shared _in_flight guard
        dup_report = await engine.resume_browser_task("plan_shared_1", user_id="u-alice")
        assert dup_report.workflow_id == wf.workflow_id
        assert len(calls) == 1

        # Pause from router executor stops the running loop before step 2
        router_exec.pause(wf.workflow_id, user_id="u-alice")
        allow_step_finish.set()
        paused_wf = await task
        assert paused_wf.state == BrowserWorkflowState.PAUSED
        assert len(calls) == 1

        # Cancel from AgentExecutionEngine updates the shared workflow & checkpoint
        cancelled_rep = engine.cancel_browser_task("plan_shared_1", user_id="u-alice")
        assert cancelled_rep.workflow_state == BrowserWorkflowState.CANCELLED.value
        assert router_exec.load_workflow(wf.workflow_id, user_id="u-alice").state == BrowserWorkflowState.CANCELLED


@pytest.mark.asyncio
async def test_4_and_5_restore_extracted_results_without_duplication(tmp_path: Path):
    store = DurableCheckpointStore(storage_dir=tmp_path)
    exec1 = BrowserWorkflowExecutor(checkpoint_store=store)

    async def fake_exec(name, arguments, approval_token=None, user_id=None, **kw):
        if name == "browser_observe":
            return ToolExecutionResult(
                success=True,
                tool_name=name,
                output={"title": "Home", "bodyText": "first", "untrusted_web_content": True},
            )
        if name == "browser_extract":
            return ToolExecutionResult(
                success=True,
                tool_name=name,
                output={"title": "Pricing", "extracted_facts": "$10/mo", "untrusted_web_content": True},
            )
        return ToolExecutionResult(success=True, tool_name=name, output={"ok": True})

    steps = [
        BrowserWorkflowStep(
            step_id="bstep_1",
            tool_name="browser_observe",
            arguments={},
            description="Observe home",
            idempotent=True,
            consequential=False,
        ),
        BrowserWorkflowStep(
            step_id="bstep_2",
            tool_name="browser_extract",
            arguments={"query": "pricing"},
            description="Extract pricing",
            idempotent=True,
            consequential=False,
        ),
    ]

    with patch.object(exec1.tools, "execute_tool", side_effect=fake_exec):
        wf = exec1.create_workflow(goal="observe and extract", user_id="u-alice", steps=steps)
        # Execute only step 1 then pause
        exec1._pause_requested[wf.workflow_id] = False
        wf.steps[0].status = "completed"
        wf.steps[0].result = {"title": "Home", "bodyText": "first", "untrusted_web_content": True}
        wf.current_step_index = 1
        wf.state = BrowserWorkflowState.PAUSED
        exec1._save_checkpoint(wf)

    # Simulate restart with fresh executor
    exec2 = BrowserWorkflowExecutor(checkpoint_store=store)
    restored = exec2.load_workflow(wf.workflow_id, user_id="u-alice")
    assert restored is not None
    assert len(restored.extracted_results) == 1
    assert restored.extracted_results[0]["title"] == "Home"

    # Resume remaining step 2 -> should have 2 ordered results, no duplicate of step 1
    with patch.object(exec2.tools, "execute_tool", side_effect=fake_exec):
        completed = await exec2.resume(wf.workflow_id, user_id="u-alice")
    assert completed.state == BrowserWorkflowState.COMPLETED
    assert [r["title"] for r in completed.extracted_results] == ["Home", "Pricing"]

    # Reload again after completion -> still exactly 2 ordered results
    exec3 = BrowserWorkflowExecutor(checkpoint_store=store)
    reloaded = exec3.load_workflow(wf.workflow_id, user_id="u-alice")
    assert [r["title"] for r in reloaded.extracted_results] == ["Home", "Pricing"]


def test_6_checkpoint_backward_compatibility(tmp_path: Path):
    store = DurableCheckpointStore(storage_dir=tmp_path)
    legacy_cp = LongHorizonTaskCheckpoint(
        task_id="bwf_legacy001",
        user_goal="legacy task",
        durable_state=BrowserWorkflowState.PAUSED.value,
        completed_nodes=["bstep_1"],
        world_state_references={
            "owner_user_id": "u-alice",
            "current_step_index": 1,
            "steps": [
                {
                    "step_id": "bstep_1",
                    "tool_name": "browser_observe",
                    "arguments": {},
                    "description": "Observe",
                    "idempotent": True,
                    "consequential": False,
                    "status": "completed",
                    "result": None,
                }
            ],
        },
    )
    store.save_checkpoint(legacy_cp)

    exec1 = BrowserWorkflowExecutor(checkpoint_store=store)
    wf = exec1.load_workflow("bwf_legacy001", user_id="u-alice")
    assert wf is not None
    assert wf.extracted_results == []
    assert wf.state == BrowserWorkflowState.PAUSED


def test_7_authenticated_ownership_and_approval_via_http(tmp_path: Path):
    store = DurableCheckpointStore(storage_dir=tmp_path)
    shared = BrowserWorkflowExecutor.get_instance(checkpoint_store=store)

    async def fake_exec(name, arguments, approval_token=None, user_id=None, **kw):
        if name in ("browser_navigate", "browser_submit_form"):
            ok, msg = approval_manager.validate_and_consume_approval(
                approval_token, name, arguments, user_id=user_id
            )
            if not ok:
                return ToolExecutionResult(success=False, tool_name=name, output=None, error=msg)
        return ToolExecutionResult(
            success=True,
            tool_name=name,
            output={"title": "Example", "url": "https://example.com", "untrusted_web_content": True},
        )

    alice_tok = create_access_token(
        {"sub": "u-alice", "user_id": "u-alice", "role": "admin", "permissions": ["inference:chat", "platform:read", "platform:write"]}
    )
    bob_tok = create_access_token(
        {"sub": "u-bob", "user_id": "u-bob", "role": "admin", "permissions": ["inference:chat", "platform:read", "platform:write"]}
    )
    alice_hdr = {"Authorization": f"Bearer {alice_tok}"}
    bob_hdr = {"Authorization": f"Bearer {bob_tok}"}

    client = TestClient(app)

    # Unauthenticated rejected
    assert client.post("/api/v1/agents/execute", json={"goal": "open https://example.com"}).status_code == 401

    with patch.object(shared.tools, "execute_tool", side_effect=fake_exec):
        r_exec = client.post(
            "/api/v1/agents/execute",
            headers=alice_hdr,
            json={"goal": "navigate to https://example.com and submit form"},
        )
        assert r_exec.status_code == 200, r_exec.text
        body = r_exec.json()
        assert body["status"] == "NEEDS_APPROVAL"
        assert body["verified"] is False
        wf_id = body["workflow_id"]
        appr_id = body["pending_approvals"][0]["approval_id"]

        # Cross-user rejected with 403
        assert client.get(f"/api/v1/browser-workflows/{wf_id}", headers=bob_hdr).status_code == 403

        # Approve step 1 and resume via browser-workflows router (shares exact same executor)
        approval_manager.approve(appr_id, user_id="u-alice")
        r_res1 = client.post(
            f"/api/v1/browser-workflows/{wf_id}/resume",
            headers=alice_hdr,
            json={"approvalToken": appr_id},
        )
        assert r_res1.status_code == 200
        d1 = r_res1.json()
        assert d1["agentPlanId"] == body["plan_id"]
        if d1["state"] == "AWAITING_APPROVAL":
            appr_id2 = d1["pendingApprovalId"]
            approval_manager.approve(appr_id2, user_id="u-alice")
            r_res2 = client.post(
                f"/api/v1/browser-workflows/{wf_id}/resume",
                headers=alice_hdr,
                json={"approvalToken": appr_id2},
            )
            assert r_res2.status_code == 200
            assert r_res2.json()["state"] == "COMPLETED"
