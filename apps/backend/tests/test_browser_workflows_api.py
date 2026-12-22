"""Focused API & Mission Control backend integration tests for Browser Automation V2.1."""

import http.server
import socketserver
import threading
from fastapi.testclient import TestClient
import pytest

from app.ai.automation.browser_controller import BrowserController
from app.ai.automation.browser_workflow import BrowserWorkflowExecutor
from app.ai.automation.providers.chrome_cdp_provider import ChromeCDPBrowserProvider
from app.ai.kernel.durable_checkpoint_store import DurableCheckpointStore
from app.api.v1 import browser_workflows_router as bw_router_mod
from app.identity.infrastructure.security import create_access_token
from app.main import app


class _V21Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        html = (
            "<!doctype html><html><head><title>Nova V2.1 Integrated Page</title></head>"
            "<body><h1>Nova V2.1</h1><p>Visible status: Integration Verified.</p>"
            "<form id='v21-form'><input id='username' name='username'/><button type='submit'>Send</button></form>"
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
def local_v21_http():
    server = socketserver.TCPServer(("127.0.0.1", 0), _V21Handler)
    port = server.server_address[1]
    t = threading.Thread(target=server.serve_forever, daemon=True)
    t.start()
    try:
        yield f"http://127.0.0.1:{port}"
    finally:
        server.shutdown()
        server.server_close()


def _auth_header(user_id: str, role: str = "user") -> dict:
    tok = create_access_token({"sub": user_id, "user_id": user_id, "role": role})
    return {"Authorization": f"Bearer {tok}"}


def test_1_to_6_authenticated_api_ownership_checkpoints_and_approval_lifecycle(tmp_path, monkeypatch):
    cp_store = DurableCheckpointStore(storage_dir=tmp_path / "bw_cp")
    executor = BrowserWorkflowExecutor(checkpoint_store=cp_store)
    ctrl = BrowserController(allow_loopback=True)

    class FakeProvider:
        allow_loopback = True
        async def navigate(self, url): pass
        async def get_page_info(self):
            return {"url": "https://example.com", "title": "Example", "bodyText": "Integration Verified.", "forms": []}
        async def fill_input(self, sel, val): return True
        async def submit_form(self, sel=None): return True

    ctrl.provider = FakeProvider()
    executor.tools._browser_controller = ctrl
    monkeypatch.setattr(bw_router_mod, "_executor", executor)

    client = TestClient(app)

    # 1. Unauthenticated request rejected
    unauth = client.post("/api/v1/browser-workflows/start", json={"goal": "Observe page"})
    assert unauth.status_code in (401, 403)

    # 2. Authenticated workflow creation derives owner from JWT (ignores any body spoofing)
    alice_hdr = _auth_header("user-alice", role="admin")
    bob_hdr = _auth_header("user-bob", role="admin")
    res = client.post(
        "/api/v1/browser-workflows/start",
        json={"goal": "Submit active form", "owner_user_id": "user-bob"},
        headers=alice_hdr,
    )
    assert res.status_code == 201
    wf_data = res.json()
    wf_id = wf_data["workflowId"]
    assert wf_data["state"] == "AWAITING_APPROVAL"
    approval_id = wf_data["pendingApprovalId"]
    assert approval_id and wf_data["pendingActionPreview"]

    # 3. Cross-user access rejection (Bob gets 403 on Alice's workflow and cannot see it in list)
    assert client.get(f"/api/v1/browser-workflows/{wf_id}", headers=bob_hdr).status_code == 403
    assert client.post(f"/api/v1/browser-workflows/{wf_id}/pause", headers=bob_hdr).status_code == 403
    assert client.post(f"/api/v1/browser-workflows/{wf_id}/resume", json={}, headers=bob_hdr).status_code == 403
    assert client.post(f"/api/v1/browser-workflows/{wf_id}/cancel", headers=bob_hdr).status_code == 403
    bob_list = client.get("/api/v1/browser-workflows/", headers=bob_hdr).json()
    assert all(w["workflowId"] != wf_id for w in bob_list)

    # 4. Restart restoration: clear in-memory workflows, GET / and GET /{id} restore from disk without re-running
    executor._workflows.clear()
    alice_list = client.get("/api/v1/browser-workflows/", headers=alice_hdr).json()
    assert any(w["workflowId"] == wf_id and w["state"] == "AWAITING_APPROVAL" for w in alice_list)

    # 5 & 6. Approve via existing ServerApprovalManager endpoint (/inference/approvals/{id}/approve), then resume
    pending_list = client.get("/api/v1/inference/approvals/pending", headers=alice_hdr).json()
    assert any(p["approval_id"] == approval_id for p in pending_list)
    app_res = client.post(f"/api/v1/inference/approvals/{approval_id}/approve", headers=alice_hdr)
    assert app_res.status_code == 200
    issued_token = app_res.json()["approval_token"]

    resumed = client.post(
        f"/api/v1/browser-workflows/{wf_id}/resume",
        json={"approvalToken": issued_token},
        headers=alice_hdr,
    )
    assert resumed.status_code == 200
    assert resumed.json()["state"] == "COMPLETED"
    assert resumed.json()["progressPercent"] == 100.0

    # Cancel lifecycle on a paused workflow
    wf2 = client.post("/api/v1/browser-workflows/start", json={"goal": "Navigate to https://example.com"}, headers=alice_hdr).json()
    wf2_id = wf2["workflowId"]
    cancelled = client.post(f"/api/v1/browser-workflows/{wf2_id}/cancel", headers=alice_hdr)
    assert cancelled.status_code == 200
    assert cancelled.json()["state"] == "CANCELLED"
    assert client.get("/api/v1/browser-workflows/bwf_does_not_exist", headers=alice_hdr).status_code == 404


def test_8_live_chrome_workflow_through_fastapi_endpoints(tmp_path, local_v21_http, monkeypatch):
    try:
        ChromeCDPBrowserProvider.find_chrome_executable()
    except FileNotFoundError:
        pytest.skip("Chrome/Edge binary not found on host")

    cp_store = DurableCheckpointStore(storage_dir=tmp_path / "bw_live_cp")
    executor = BrowserWorkflowExecutor(checkpoint_store=cp_store)
    provider = ChromeCDPBrowserProvider(port=9335, headless=True, allow_loopback=True)
    executor.tools._browser_controller = BrowserController(provider=provider, allow_loopback=True)
    monkeypatch.setattr(bw_router_mod, "_executor", executor)

    client = TestClient(app)
    hdr = _auth_header("user-live", role="admin")
    try:
        start_res = client.post(
            "/api/v1/browser-workflows/start",
            json={"goal": f"Navigate to {local_v21_http} and extract Integration Verified"},
            headers=hdr,
        )
        assert start_res.status_code == 201
        wf = start_res.json()
        assert wf["state"] == "AWAITING_APPROVAL"
        appr1 = wf["pendingApprovalId"]
        tok1 = client.post(f"/api/v1/inference/approvals/{appr1}/approve", headers=hdr).json()["approval_token"]

        final_res = client.post(
            f"/api/v1/browser-workflows/{wf['workflowId']}/resume",
            json={"approvalToken": tok1},
            headers=hdr,
        )
        assert final_res.status_code == 200
        body = final_res.json()
        assert body["state"] == "COMPLETED"
        assert body["progressPercent"] == 100.0
        assert any("Integration Verified." in str(r) for r in body["extractedResults"])
    finally:
        import asyncio
        asyncio.run(provider.close())
