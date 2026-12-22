"""Focused lifecycle tests for Nova V2.4: Long-running Agent-Browser Workflow Integration."""

import http.server
import socketserver
import threading
import pytest

from app.ai.automation.browser_controller import BrowserController
from app.ai.automation.browser_workflow import BrowserWorkflowExecutor, BrowserWorkflowState
from app.ai.automation.providers.chrome_cdp_provider import ChromeCDPBrowserProvider
from app.ai.kernel.durable_checkpoint_store import DurableCheckpointStore
from app.intelligence.agent_execution_engine import AgentExecutionEngine, TaskIntent
from app.security.approval_manager import approval_manager


class _V24LiveHandler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        html = (
            "<!doctype html><html><head><title>Nova V2.4 Agent Page</title></head>"
            "<body><h1>Nova V2.4</h1><p>Visible status: Agent Lifecycle Ready.</p>"
            "<form id='v24-form'><input id='username' name='username'/><button type='submit'>Submit</button></form>"
            "</body></html>"
        ).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(html)))
        self.end_headers()
        self.wfile.write(html)

    def log_message(self, format, *args):
        return


@pytest.fixture
def local_v24_http():
    server = socketserver.TCPServer(("127.0.0.1", 0), _V24LiveHandler)
    port = server.server_address[1]
    t = threading.Thread(target=server.serve_forever, daemon=True)
    t.start()
    try:
        yield f"http://127.0.0.1:{port}"
    finally:
        server.shutdown()
        server.server_close()


def _make_engine(tmp_path, provider=None):
    engine = AgentExecutionEngine()
    ctrl = BrowserController(allow_loopback=True)
    if provider is not None:
        ctrl.provider = provider
    engine.tools._browser_controller = ctrl
    cp_store = DurableCheckpointStore(storage_dir=tmp_path / "v24_cp")
    engine._browser_workflow_executor = BrowserWorkflowExecutor(tool_registry=engine.tools, checkpoint_store=cp_store)
    return engine


@pytest.mark.asyncio
async def test_1_and_2_association_and_approval_pause_resume(tmp_path):
    nav_calls = {"n": 0}
    sub_calls = {"n": 0}

    class FakeProvider:
        allow_loopback = True
        async def navigate(self, url): nav_calls["n"] += 1
        async def get_page_info(self):
            return {"url": "http://127.0.0.1:8080", "title": "Portal", "bodyText": "Ready", "forms": []}
        async def submit_form(self, sel=None):
            sub_calls["n"] += 1
            return True

    engine = _make_engine(tmp_path, FakeProvider())
    prompt = "Navigate to http://127.0.0.1:8080 and submit form"
    plan = engine.create_plan(prompt, engine.understand_task(prompt))

    # Starts unapproved -> pauses at NEEDS_APPROVAL for navigate, linked to workflow_id
    rep1 = await engine.execute_plan(plan, user_id="u-alice")
    assert rep1.status == "NEEDS_APPROVAL"
    assert rep1.verified is False
    assert rep1.workflow_id is not None
    assert rep1.workflow_state == "AWAITING_APPROVAL"

    # Approve navigate -> resume -> pauses at NEEDS_APPROVAL for submit
    appr_nav = rep1.approval_ids[0]
    approval_manager.approve(appr_nav, user_id="u-alice")
    rep2 = await engine.resume_browser_task(plan.plan_id, user_id="u-alice", approval_token=appr_nav)
    assert rep2.status == "NEEDS_APPROVAL"
    assert rep2.workflow_id == rep1.workflow_id
    assert nav_calls["n"] == 1
    assert sub_calls["n"] == 0

    # Approve submit -> resume -> SUCCEEDED & verified
    appr_sub = rep2.approval_ids[0]
    approval_manager.approve(appr_sub, user_id="u-alice")
    rep3 = await engine.resume_browser_task(plan.plan_id, user_id="u-alice", approval_token=appr_sub)
    assert rep3.status == "SUCCEEDED"
    assert rep3.verified is True
    assert rep3.workflow_state == "COMPLETED"
    assert nav_calls["n"] == 1  # step 1 NOT re-executed on subsequent resume
    assert sub_calls["n"] == 1


@pytest.mark.asyncio
async def test_3_and_4_auth_pause_restart_recovery_and_no_duplicate_exec(tmp_path):
    state = {"authed": False, "nav_count": 0, "extract_count": 0}

    class AuthProvider:
        allow_loopback = True
        async def navigate(self, url): state["nav_count"] += 1
        async def get_page_info(self):
            if not state["authed"]:
                return {
                    "url": "http://127.0.0.1:8080/login",
                    "title": "Login",
                    "bodyText": "Please sign in to continue",
                    "forms": [{"inputs": [{"type": "password", "name": "pw"}]}],
                }
            return {"url": "http://127.0.0.1:8080/home", "title": "Home", "bodyText": "Summary OK", "forms": []}
        async def extract_structured_info(self, q):
            state["extract_count"] += 1
            return {"source_url": "http://127.0.0.1:8080/home", "page_title": "Home", "extracted_facts": ["Summary OK"]}

    engine = _make_engine(tmp_path, AuthProvider())
    prompt = "Navigate to http://127.0.0.1:8080/home and extract Summary"
    plan = engine.create_plan(prompt, engine.understand_task(prompt))

    nav_rec = approval_manager.create_pending_approval("browser_navigate", {"url": "http://127.0.0.1:8080/home"}, user_id="u-alice")
    approval_manager.approve(nav_rec.approval_id, user_id="u-alice")
    rep_auth = await engine.execute_plan(plan, approval_token=nav_rec.approval_id, user_id="u-alice")
    assert rep_auth.status == "AWAITING_AUTH"
    assert rep_auth.verified is False
    assert state["nav_count"] == 1

    # Simulate backend restart: brand-new AgentExecutionEngine + BrowserWorkflowExecutor pointing at same cp_store
    engine_restarted = _make_engine(tmp_path, AuthProvider())
    restored_status = engine_restarted.get_browser_task_status(plan.plan_id, user_id="u-alice")
    assert restored_status.workflow_id == rep_auth.workflow_id
    assert restored_status.workflow_state == "AWAITING_AUTH"

    # User completes auth in Chrome, then resumes on restarted engine
    state["authed"] = True
    rep_done = await engine_restarted.resume_browser_task(plan.plan_id, user_id="u-alice")
    assert rep_done.status == "SUCCEEDED"
    assert rep_done.verified is True
    assert state["nav_count"] == 1  # NOT re-executed after restart
    assert state["extract_count"] == 1

    # Test 6: Duplicate resume on completed workflow does NOT re-run any step
    rep_dup = await engine_restarted.resume_browser_task(plan.plan_id, user_id="u-alice")
    assert rep_dup.status == "SUCCEEDED"
    assert state["extract_count"] == 1


@pytest.mark.asyncio
async def test_5_and_7_cancellation_and_cross_user_isolation(tmp_path):
    engine = _make_engine(tmp_path)
    prompt = "Navigate to http://127.0.0.1:8080"
    plan = engine.create_plan(prompt, engine.understand_task(prompt))

    rep = await engine.execute_plan(plan, user_id="u-alice")
    assert rep.status == "NEEDS_APPROVAL"

    # Cross-user Bob rejected on status, pause, resume, cancel
    with pytest.raises(PermissionError):
        engine.get_browser_task_status(plan.plan_id, user_id="u-bob")
    with pytest.raises(PermissionError):
        engine.pause_browser_task(plan.plan_id, user_id="u-bob")
    with pytest.raises(PermissionError):
        await engine.resume_browser_task(plan.plan_id, user_id="u-bob")
    with pytest.raises(PermissionError):
        engine.cancel_browser_task(plan.plan_id, user_id="u-bob")

    # Alice cancels -> workflow cancelled and cannot resume
    cancelled = engine.cancel_browser_task(plan.plan_id, user_id="u-alice")
    assert cancelled.status == "CANCELLED"
    assert cancelled.verified is False
    after = await engine.resume_browser_task(plan.plan_id, user_id="u-alice")
    assert after.status == "CANCELLED"


@pytest.mark.asyncio
async def test_8_and_9_failure_checkpoint_and_non_browser_regression(tmp_path):
    class FailingProvider:
        allow_loopback = True
        async def navigate(self, url):
            raise TimeoutError("Timed out")

    engine = _make_engine(tmp_path, FailingProvider())
    prompt = "Navigate to http://127.0.0.1:8080"
    plan = engine.create_plan(prompt, engine.understand_task(prompt))
    nav_rec = approval_manager.create_pending_approval("browser_navigate", {"url": "http://127.0.0.1:8080"}, user_id="u-alice")
    approval_manager.approve(nav_rec.approval_id, user_id="u-alice")

    fail_rep = await engine.execute_plan(plan, approval_token=nav_rec.approval_id, user_id="u-alice")
    assert fail_rep.status == "FAILED"
    assert fail_rep.verified is False
    cp = engine._browser_workflow_executor.checkpoints.load_checkpoint(fail_rep.workflow_id)
    assert cp is not None and cp.durable_state == "FAILED"

    # Non-browser calculation task still executes normally
    calc_plan = engine.create_plan("Calculate 7 * 9", engine.understand_task("Calculate 7 * 9"))
    assert calc_plan.intent == TaskIntent.CALCULATION
    calc_rep = await engine.execute_plan(calc_plan)
    assert calc_rep.status == "SUCCEEDED"
    assert "63" in calc_rep.final_output


@pytest.mark.asyncio
async def test_10_live_chrome_cdp_agent_lifecycle(tmp_path, local_v24_http):
    try:
        ChromeCDPBrowserProvider.find_chrome_executable()
    except FileNotFoundError:
        pytest.skip("Chrome/Edge binary not found on host")

    provider = ChromeCDPBrowserProvider(port=9336, headless=True, allow_loopback=True)
    engine = _make_engine(tmp_path, provider=provider)
    try:
        prompt = f"Navigate to {local_v24_http} and extract Agent Lifecycle Ready"
        plan = engine.create_plan(prompt, engine.understand_task(prompt))
        rep1 = await engine.execute_plan(plan, user_id="u-live")
        assert rep1.status == "NEEDS_APPROVAL"
        appr_id = rep1.approval_ids[0]
        approval_manager.approve(appr_id, user_id="u-live")

        rep2 = await engine.resume_browser_task(plan.plan_id, user_id="u-live", approval_token=appr_id)
        assert rep2.status == "SUCCEEDED"
        assert rep2.verified is True
        assert "Agent Lifecycle Ready." in rep2.final_output
    finally:
        await provider.close()
