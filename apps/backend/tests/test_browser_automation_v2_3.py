"""Focused tests for Nova Browser Automation V2.3: AgentExecutionEngine -> BrowserWorkflowExecutor bridge."""

import pytest

from app.ai.automation.browser_controller import BrowserController
from app.ai.automation.browser_workflow import BrowserWorkflowExecutor
from app.ai.kernel.durable_checkpoint_store import DurableCheckpointStore
from app.intelligence.agent_execution_engine import AgentExecutionEngine, TaskIntent
from app.security.approval_manager import approval_manager


def _make_engine(tmp_path, provider=None):
    engine = AgentExecutionEngine()
    ctrl = BrowserController(allow_loopback=True)
    if provider is not None:
        ctrl.provider = provider
    engine.tools._browser_controller = ctrl
    cp_store = DurableCheckpointStore(storage_dir=tmp_path / "v23_cp")
    engine._browser_workflow_executor = BrowserWorkflowExecutor(tool_registry=engine.tools, checkpoint_store=cp_store)
    return engine


@pytest.mark.asyncio
async def test_1_and_2_browser_task_planning_and_dispatch(tmp_path):
    class FakeProvider:
        allow_loopback = True
        async def navigate(self, url): pass
        async def get_page_info(self):
            return {"url": "https://example.com", "title": "Example", "bodyText": "Pricing: $0 local", "forms": []}
        async def extract_structured_info(self, q):
            return {"source_url": "https://example.com", "page_title": "Example", "extracted_facts": ["Pricing: $0 local"]}

    engine = _make_engine(tmp_path, FakeProvider())
    prompt = "Navigate to http://127.0.0.1:8080 and extract Pricing"
    analysis = engine.understand_task(prompt)
    assert analysis["intent"] == TaskIntent.BROWSER_WORKFLOW

    plan = engine.create_plan(prompt, analysis)
    assert plan.intent == TaskIntent.BROWSER_WORKFLOW
    assert [s.tool_name for s in plan.steps] == ["browser_navigate", "browser_extract"]

    # Approve navigation step, execute via AgentExecutionEngine
    nav_rec = approval_manager.create_pending_approval("browser_navigate", {"url": "http://127.0.0.1:8080"}, user_id="u-alice")
    approval_manager.approve(nav_rec.approval_id, user_id="u-alice")

    report = await engine.execute_plan(plan, approval_token=nav_rec.approval_id, user_id="u-alice")
    assert report.status == "SUCCEEDED"
    assert report.verified is True
    assert report.steps_succeeded == 2
    wf_id = report.step_results[0]["workflow_id"]
    assert engine._browser_workflow_executor.load_workflow(wf_id, "u-alice") is not None


@pytest.mark.asyncio
async def test_3_non_browser_task_regression(tmp_path):
    engine = _make_engine(tmp_path)
    calc_analysis = engine.understand_task("Calculate 12 * 8")
    assert calc_analysis["intent"] == TaskIntent.CALCULATION
    calc_plan = engine.create_plan("Calculate 12 * 8", calc_analysis)
    report = await engine.execute_plan(calc_plan)
    assert report.status == "SUCCEEDED"
    assert "96" in report.final_output


@pytest.mark.asyncio
async def test_4_user_ownership_isolation_and_missing_user_blocked(tmp_path):
    engine = _make_engine(tmp_path)
    prompt = "Navigate to https://example.com"
    plan = engine.create_plan(prompt, engine.understand_task(prompt))

    # Missing user_id MUST fail closed (never trust text like "user=admin")
    blocked = await engine.execute_plan(plan, user_id=None)
    assert blocked.status == "BLOCKED"
    assert blocked.verified is False

    # Run as Alice -> Bob cannot load/resume Alice's workflow
    report = await engine.execute_plan(plan, user_id="u-alice")
    assert report.status == "NEEDS_APPROVAL"
    wf_id = report.step_results[0]["workflow_id"]
    with pytest.raises(PermissionError):
        engine._browser_workflow_executor.load_workflow(wf_id, "u-bob")


@pytest.mark.asyncio
async def test_5_approval_required_browser_action(tmp_path):
    class SubmitProvider:
        allow_loopback = True
        async def submit_form(self, sel=None): return True

    engine = _make_engine(tmp_path, SubmitProvider())
    prompt = "Submit active form on website"
    analysis = {"intent": TaskIntent.BROWSER_WORKFLOW, "entities": {"goal": prompt}}
    plan = engine.create_plan(prompt, analysis)
    report = await engine.execute_plan(plan, user_id="u-alice")
    assert report.status == "NEEDS_APPROVAL"
    assert report.verified is False
    assert len(report.approval_ids) == 1
    assert report.pending_approvals[0]["preview"]


@pytest.mark.asyncio
async def test_6_authentication_required_pause(tmp_path):
    class LoginProvider:
        allow_loopback = True
        async def navigate(self, url): pass
        async def get_page_info(self):
            return {
                "url": "https://portal.example.com/login",
                "title": "Sign In",
                "bodyText": "Please sign in to continue",
                "forms": [{"inputs": [{"type": "password", "name": "pw"}]}],
            }

    engine = _make_engine(tmp_path, LoginProvider())
    prompt = "Navigate to http://127.0.0.1:8080/dashboard and extract account"
    plan = engine.create_plan(prompt, engine.understand_task(prompt))
    nav_rec = approval_manager.create_pending_approval("browser_navigate", {"url": "http://127.0.0.1:8080/dashboard"}, user_id="u-alice")
    approval_manager.approve(nav_rec.approval_id, user_id="u-alice")

    report = await engine.execute_plan(plan, approval_token=nav_rec.approval_id, user_id="u-alice")
    assert report.status == "AWAITING_AUTH"
    assert report.verified is False
    assert "Authentication Required" in report.final_output


@pytest.mark.asyncio
async def test_7_workflow_failure_and_checkpoint_preservation(tmp_path):
    class FailingProvider:
        allow_loopback = True
        async def navigate(self, url):
            raise TimeoutError("Navigation timed out")

    engine = _make_engine(tmp_path, FailingProvider())
    prompt = "Navigate to https://example.com"
    plan = engine.create_plan(prompt, engine.understand_task(prompt))
    nav_rec = approval_manager.create_pending_approval("browser_navigate", {"url": "https://example.com"}, user_id="u-alice")
    approval_manager.approve(nav_rec.approval_id, user_id="u-alice")

    report = await engine.execute_plan(plan, approval_token=nav_rec.approval_id, user_id="u-alice")
    assert report.status == "FAILED"
    assert report.verified is False
    wf_id = report.step_results[0]["workflow_id"]
    cp = engine._browser_workflow_executor.checkpoints.load_checkpoint(wf_id)
    assert cp is not None
    assert cp.durable_state == "FAILED"
