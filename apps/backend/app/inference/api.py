"""Inference Gateway REST API Endpoints Module.

Provides OpenAPI-compliant endpoints for chat completion, SSE token streaming,
task classification, model catalog, provider listing, telemetry statistics, and health diagnostics,
guarded by RBAC permissions.
"""

import json
from typing import Any, Dict, List, Optional
from fastapi import APIRouter, Depends, HTTPException, Request, status
from fastapi.responses import StreamingResponse
from sqlalchemy.ext.asyncio import AsyncSession

from app.database.session import get_db
from app.identity.infrastructure.rbac import PermissionChecker, ROLE_PERMISSIONS
from app.security.secret_redactor import sanitize_and_bound_tool_output
from app.inference.repository import InferenceRepository
from app.memory.repository import MemoryRepository
from app.memory.service import MemoryService
from app.vector_memory.runtime import get_shared_embedding_provider, get_shared_vector_store
from app.inference.service import (
    InferenceService,
    GatewayService,
    ModelService,
    StreamingService,
    BenchmarkService,
)
from app.inference.schemas import (
    ChatInferenceRequest,
    ChatInferenceResponse,
    TaskClassificationRequest,
    TaskClassificationResponse,
    ModelCatalogItem,
    InferenceHealthResponse,
    InferenceStatisticsResponse,
    ApprovalActionResponse,
    PendingApprovalItem,
)
from app.security.approval_manager import approval_manager

router = APIRouter(prefix="/inference", tags=["Enterprise Inference Gateway"])

# Permission dependencies
require_inference_chat = Depends(PermissionChecker("inference:chat"))
require_inference_stream = Depends(PermissionChecker("inference:stream"))
require_inference_admin = Depends(PermissionChecker("inference:admin"))


@router.post("/chat", response_model=ChatInferenceResponse, status_code=status.HTTP_200_OK)
async def chat_inference(
    request: ChatInferenceRequest,
    db: AsyncSession = Depends(get_db),
    claims: dict = Depends(PermissionChecker("inference:chat")),
) -> Any:
    """Executes chat completion request through model routing and GPU scheduling."""
    user_id = claims.get("user_id")
    memory_service = MemoryService(
        repository=MemoryRepository(db),
        vector_store=get_shared_vector_store(),
        embedding_provider=get_shared_embedding_provider(),
    )
    service = InferenceService(repository=InferenceRepository(db), memory_service=memory_service)
    return await service.execute_chat(request, user_id=user_id)


@router.post("/stream")
async def stream_inference(
    request: ChatInferenceRequest,
    raw_request: Request,
    db: AsyncSession = Depends(get_db),
    claims: dict = Depends(PermissionChecker("inference:stream")),
) -> Any:
    """Streams SSE token completion and structured activity/approval/done/error events."""
    user_id = claims.get("user_id")
    memory_service = MemoryService(
        repository=MemoryRepository(db),
        vector_store=get_shared_vector_store(),
        embedding_provider=get_shared_embedding_provider(),
    )
    service = StreamingService(repository=InferenceRepository(db), memory_service=memory_service)
    model = request.model or "qwen3:8b"
    provider = request.provider or "ollama"
    use_json_events = (raw_request.headers.get("x-nova-stream-format", "").lower() == "json")

    async def event_generator():
        async for chunk in service.stream_chat(
            request.prompt,
            model=model,
            provider=provider,
            messages=request.messages,
            system_prompt=request.system_prompt,
            max_tokens=request.max_tokens,
            use_deterministic_tools=request.use_deterministic_tools,
            tools_enabled=request.tools_enabled,
            approval_token=request.approval_token,
            user_id=user_id,
            is_disconnected=raw_request.is_disconnected,
        ):
            if use_json_events:
                ev_type = str(chunk.get("event") or "token")
                payload = {k: v for k, v in chunk.items() if k != "event"}
                payload["type"] = ev_type
                yield f"event: {ev_type}\ndata: {json.dumps(payload, default=str)}\n\n"
            else:
                if chunk.get("event", "token") == "token" and chunk.get("text"):
                    yield f"data: {chunk['text']}\n\n"

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
        },
    )


@router.post("/classify", response_model=TaskClassificationResponse, dependencies=[require_inference_chat])
async def classify_task(request: TaskClassificationRequest, db: AsyncSession = Depends(get_db)) -> Any:
    """Classifies task intent category and detects required capabilities."""
    service = GatewayService(repository=InferenceRepository(db))
    return service.classify_task(request)


@router.get("/models", response_model=List[ModelCatalogItem], dependencies=[require_inference_chat])
async def list_models(db: AsyncSession = Depends(get_db)) -> Any:
    """Lists registered AI models in catalog."""
    service = ModelService(repository=InferenceRepository(db))
    return service.list_models()


@router.get("/providers", dependencies=[require_inference_chat])
async def list_providers(db: AsyncSession = Depends(get_db)) -> Any:
    """Lists registered local and cloud AI providers."""
    service = ModelService(repository=InferenceRepository(db))
    return service.list_providers()


@router.get("/statistics", response_model=InferenceStatisticsResponse, dependencies=[require_inference_admin])
async def get_inference_statistics(db: AsyncSession = Depends(get_db)) -> Any:
    """Returns inference gateway telemetry statistics."""
    service = BenchmarkService(repository=InferenceRepository(db))
    return await service.get_statistics()


@router.get("/health", response_model=InferenceHealthResponse, dependencies=[require_inference_chat])
async def get_inference_health(db: AsyncSession = Depends(get_db)) -> Any:
    """Runs gateway diagnostic health checks."""
    service = BenchmarkService(repository=InferenceRepository(db))
    return await service.check_health()


# =============================================================================
# Server-Managed Sensitive Tool Approvals (F2.0.3.2)
# =============================================================================

@router.post(
    "/approvals/{approval_id}/approve",
    response_model=ApprovalActionResponse,
)
async def approve_tool_execution(
    approval_id: str,
    claims: dict = Depends(PermissionChecker("inference:chat")),
) -> Any:
    """Approves a pending sensitive tool execution request for the authenticated user."""
    user_id = claims.get("user_id")
    role = claims.get("role", "user")
    is_admin = "inference:admin" in ROLE_PERMISSIONS.get(role, set())
    success, msg = approval_manager.approve(
        approval_id=approval_id,
        user_id=user_id,
        is_admin=is_admin,
    )
    if not success:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=msg,
        )
    return ApprovalActionResponse(
        status="APPROVED",
        approval_id=approval_id,
        message=msg,
        approval_token=approval_id,
    )


_BACKEND_RESUMABLE_APPROVAL_TOOLS = frozenset({
    "create_file",
    "file_operation",
    "browser_navigate",
    "browser_tabs",
    "browser_click",
    "browser_scroll",
    "browser_type",
    "browser_press_key",
    "browser_fill_form",
    "browser_submit_form",
    "browser_download",
})

_shared_approval_registry = None


def _get_shared_approval_registry():
    global _shared_approval_registry
    if _shared_approval_registry is None:
        from app.intelligence.unified_tool_registry import UnifiedToolRegistry
        _shared_approval_registry = UnifiedToolRegistry()
    return _shared_approval_registry


@router.post("/approvals/{approval_id}/execute")
async def execute_approved_tool(
    approval_id: str,
    claims: dict = Depends(PermissionChecker("inference:chat")),
) -> Any:
    """Executes an already-APPROVED backend filesystem tool once using server-stored arguments.

    Security invariants:
    - Accepts zero caller-supplied tool arguments or paths.
    - Authorizes strictly against ServerApprovalManager (owner, status=APPROVED, unexpired, single-use).
    - Allowlists only create_file and file_operation.
    - Fails closed if approval manager is unavailable or any check fails.
    """
    if approval_manager is None:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Approval service unavailable.",
        )
    user_id = claims.get("user_id")
    role = claims.get("role", "user")
    is_admin = "inference:admin" in ROLE_PERMISSIONS.get(role, set())

    record = approval_manager.get_approval(approval_id)
    if not record:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Approval record not found or access denied.",
        )
    if not is_admin:
        if not user_id or not record.user_id or record.user_id != user_id:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Approval record does not belong to the authenticated user.",
            )
    if record.tool_name not in _BACKEND_RESUMABLE_APPROVAL_TOOLS:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Tool '{record.tool_name}' is not eligible for backend approval execution.",
        )
    if record.is_expired():
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Approval record has expired.",
        )
    if record.status.value != "APPROVED":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Approval record is in status '{record.status.value}', not APPROVED.",
        )

    registry = _get_shared_approval_registry()

    # If this approval belongs to an adaptive BrowserWorkflowExecutor run ([bwf_xxx:astep_y] ...),
    # delegate EXCLUSIVELY to executor.resume() so the approved step executes EXACTLY ONCE and
    # the same adaptive workflow automatically continues with preserved history & checkpoints.
    import re as _re
    wf_match = _re.match(r"^\[(bwf_[a-f0-9]+):([^\]]+)\]", record.action_description or "")
    if wf_match:
        from app.ai.automation.browser_workflow import BrowserWorkflowExecutor, BrowserWorkflowState

        wf_id = wf_match.group(1)
        step_id = wf_match.group(2)
        bw_exec = BrowserWorkflowExecutor.get_instance(tool_registry=registry)
        t0 = __import__("time").perf_counter()
        wf = await bw_exec.resume(
            workflow_id=wf_id,
            user_id=user_id,
            approval_tokens={step_id: approval_id},
            approval_token=approval_id,
        )
        dur = round(__import__("time").perf_counter() - t0, 4)
        summary_text = ""
        if wf.extracted_results and isinstance(wf.extracted_results[-1], dict):
            summary_text = str(wf.extracted_results[-1].get("summary") or "")
        if wf.state == BrowserWorkflowState.FAILED:
            return {
                "status": "FAILED",
                "approval_id": approval_id,
                "workflow_id": wf_id,
                "workflow_state": wf.state.value,
                "tool_name": record.tool_name,
                "verified": False,
                "error": wf.recovery_explanation or "ADAPTIVE_WORKFLOW_FAILED",
                "duration_seconds": dur,
            }
        pending_tool_name = ""
        if wf.pending_approval_id:
            for _s in wf.steps:
                if _s.approval_id == wf.pending_approval_id:
                    pending_tool_name = _s.tool_name
                    break
        return {
            "status": "COMPLETED",
            "approval_id": approval_id,
            "workflow_id": wf_id,
            "workflow_state": wf.state.value,
            "tool_name": record.tool_name,
            "verified": wf.state in (BrowserWorkflowState.COMPLETED, BrowserWorkflowState.AWAITING_APPROVAL, BrowserWorkflowState.AWAITING_AUTH),
            "pending_approval_id": wf.pending_approval_id,
            "output": {
                "workflow_id": wf_id,
                "workflow_state": wf.state.value,
                "summary": summary_text or wf.auth_prompt or wf.recovery_explanation or "",
                "steps_completed": sum(1 for s in wf.steps if s.status == "completed"),
                "pending_approval_id": wf.pending_approval_id,
                "pending_tool_name": pending_tool_name,
                "pending_action_preview": wf.pending_action_preview,
            },
            "duration_seconds": dur,
        }

    # Atomic single-use validation + SHA-256 args hash verification + execution + verification
    result = await registry.execute_tool(
        name=record.tool_name,
        arguments=dict(record.arguments),
        approval_token=approval_id,
        user_id=user_id,
    )
    sanitized_output = sanitize_and_bound_tool_output(result.output) if result.output is not None else None
    if not result.success:
        return {
            "status": "FAILED",
            "approval_id": approval_id,
            "tool_name": record.tool_name,
            "verified": False,
            "verification_details": result.verification_details,
            "error": result.error or "EXECUTION_FAILED",
            "duration_seconds": result.duration_sec,
        }
    return {
        "status": "COMPLETED",
        "approval_id": approval_id,
        "tool_name": record.tool_name,
        "verified": bool(result.verified),
        "verification_details": result.verification_details,
        "output": sanitized_output,
        "duration_seconds": result.duration_sec,
    }


@router.get("/local-status", status_code=status.HTTP_200_OK)
async def get_local_model_status(
    claims: dict = Depends(PermissionChecker("inference:chat")),
) -> Any:
    """Returns read-only local Ollama model inventory, residency, GPU/RAM, profiles, and metrics."""
    from app.inference.config import InferenceConfig
    from app.inference.gpu_scheduler import query_gpu, query_ram
    from app.inference.model_profiles import (
        list_inference_profiles,
        query_ollama_installed_models,
        query_ollama_resident_models,
        runtime_metrics,
    )

    cfg = InferenceConfig()
    installed = await query_ollama_installed_models(cfg.ollama_base_url)
    resident = await query_ollama_resident_models(cfg.ollama_base_url)
    gpus = query_gpu(cfg)
    ram = query_ram()

    return {
        "default_model": cfg.default_model,
        "explicit_only_models": ["qwen3:4b"],
        "ollama_reachable": bool(installed["reachable"]),
        "ollama_error": installed["error"],
        "installed_models": installed["models"],
        "resident_models": resident["models"],
        "gpu": [
            {
                "gpu_id": g.gpu_id,
                "device_name": g.device_name,
                "vram_total_mb": g.vram_total_mb,
                "vram_used_mb": g.vram_used_mb,
                "vram_free_mb": g.vram_free_mb,
            }
            for g in gpus
        ],
        "ram": {
            "total_mb": ram.total_mb,
            "used_mb": ram.used_mb,
            "available_mb": ram.available_mb,
        },
        "profiles": list_inference_profiles(),
        "runtime_metrics": runtime_metrics.summary(),
    }


@router.post(
    "/approvals/{approval_id}/reject",
    response_model=ApprovalActionResponse,
)
async def reject_tool_execution(
    approval_id: str,
    claims: dict = Depends(PermissionChecker("inference:chat")),
) -> Any:
    """Rejects a pending sensitive tool execution request for the authenticated user."""
    user_id = claims.get("user_id")
    role = claims.get("role", "user")
    is_admin = "inference:admin" in ROLE_PERMISSIONS.get(role, set())
    success, msg = approval_manager.reject(
        approval_id=approval_id,
        user_id=user_id,
        is_admin=is_admin,
    )
    if not success:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=msg,
        )
    return ApprovalActionResponse(
        status="REJECTED",
        approval_id=approval_id,
        message=msg,
    )


@router.get(
    "/approvals/pending",
    response_model=List[PendingApprovalItem],
)
async def list_pending_approvals(
    claims: dict = Depends(PermissionChecker("inference:chat")),
) -> Any:
    """Lists active pending sensitive action approvals for the authenticated user or all if admin."""
    user_id = claims.get("user_id")
    role = claims.get("role", "user")
    is_admin = "inference:admin" in ROLE_PERMISSIONS.get(role, set())
    query_user_id = None if is_admin else user_id
    pending = approval_manager.list_pending(user_id=query_user_id, include_all=is_admin)
    return [
        PendingApprovalItem(
            approval_id=rec.approval_id,
            tool_name=rec.tool_name,
            arguments=sanitize_and_bound_tool_output(rec.arguments),
            action_description=rec.action_description,
            user_id=rec.user_id,
            created_at=rec.created_at,
            expires_at=rec.expires_at,
        )
        for rec in pending
    ]

