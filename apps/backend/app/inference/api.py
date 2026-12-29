"""Inference Gateway REST API Endpoints Module.

Provides OpenAPI-compliant endpoints for chat completion, SSE token streaming,
task classification, model catalog, provider listing, telemetry statistics, and health diagnostics,
guarded by RBAC permissions.
"""

from typing import Any, Dict, List, Optional
from fastapi import APIRouter, Depends, HTTPException, status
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
    db: AsyncSession = Depends(get_db),
    claims: dict = Depends(PermissionChecker("inference:stream")),
) -> Any:
    """Streams SSE token completion chunks for prompt query."""
    user_id = claims.get("user_id")
    service = StreamingService(repository=InferenceRepository(db))
    model = request.model or "qwen3:8b"
    provider = request.provider or "ollama"

    async def event_generator():
        async for chunk in service.stream_chat(
            request.prompt,
            model=model,
            provider=provider,
            messages=request.messages,
            system_prompt=request.system_prompt,
            max_tokens=request.max_tokens,
            use_deterministic_tools=request.use_deterministic_tools,
            approval_token=request.approval_token,
            user_id=user_id,
        ):
            yield f"data: {chunk['text']}\n\n"

    return StreamingResponse(event_generator(), media_type="text/event-stream")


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

