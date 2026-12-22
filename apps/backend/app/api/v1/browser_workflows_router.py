"""Authenticated FastAPI REST router for Browser Automation V2 Multi-Step Workflows."""

from typing import Any, Dict, List, Optional
from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field

from app.ai.automation.browser_workflow import (
    BrowserWorkflowExecution,
    BrowserWorkflowExecutor,
)
from app.identity.infrastructure.rbac import PermissionChecker

router = APIRouter(prefix="/browser-workflows", tags=["browser-workflows"])
require_platform_read = PermissionChecker("platform:read")
require_platform_write = PermissionChecker("platform:write")

def get_browser_workflow_executor() -> BrowserWorkflowExecutor:
    """Shared application-scoped accessor for BrowserWorkflowExecutor."""
    return BrowserWorkflowExecutor.get_instance()


class StartBrowserWorkflowRequest(BaseModel):
    goal: str = Field(..., min_length=1, max_length=2000)


class ResumeBrowserWorkflowRequest(BaseModel):
    approvalToken: Optional[str] = None
    approvalTokens: Optional[Dict[str, str]] = None


def _require_user_id(claims: dict) -> str:
    user_id = str(claims.get("user_id") or "").strip()
    if not user_id:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authenticated user_id required.",
        )
    return user_id


def _serialize_workflow(wf: BrowserWorkflowExecution) -> Dict[str, Any]:
    current_action = None
    if 0 <= wf.current_step_index < len(wf.steps):
        current_action = wf.steps[wf.current_step_index].description

    return {
        "workflowId": wf.workflow_id,
        "agentPlanId": wf.agent_plan_id,
        "goal": wf.goal,
        "state": wf.state.value,
        "progressPercent": wf.progress_percent,
        "currentStepIndex": wf.current_step_index,
        "currentAction": current_action,
        "steps": [s.to_dict() for s in wf.steps],
        "pendingApprovalId": wf.pending_approval_id,
        "pendingActionPreview": wf.pending_action_preview,
        "authPrompt": wf.auth_prompt,
        "recoveryExplanation": wf.recovery_explanation,
        "extractedResults": wf.extracted_results,
        "createdAt": wf.created_at,
        "updatedAt": wf.updated_at,
    }


@router.post("/start", response_model=dict, status_code=status.HTTP_201_CREATED)
async def start_browser_workflow(
    payload: StartBrowserWorkflowRequest,
    claims: dict = Depends(require_platform_write),
):
    user_id = _require_user_id(claims)
    executor = get_browser_workflow_executor()
    wf = await executor.start(goal=payload.goal, user_id=user_id)
    return _serialize_workflow(wf)


@router.get("/", response_model=List[dict])
async def list_browser_workflows(
    claims: dict = Depends(require_platform_read),
):
    user_id = _require_user_id(claims)
    executor = get_browser_workflow_executor()
    workflows = executor.list_workflows(user_id=user_id)
    return [_serialize_workflow(w) for w in workflows]


@router.get("/{workflow_id}", response_model=dict)
async def get_browser_workflow(
    workflow_id: str,
    claims: dict = Depends(require_platform_read),
):
    user_id = _require_user_id(claims)
    executor = get_browser_workflow_executor()
    try:
        wf = executor.load_workflow(workflow_id, user_id=user_id)
    except PermissionError as exc:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=str(exc)) from exc
    if not wf:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Workflow '{workflow_id}' not found.")
    return _serialize_workflow(wf)


@router.post("/{workflow_id}/pause", response_model=dict)
async def pause_browser_workflow(
    workflow_id: str,
    claims: dict = Depends(require_platform_write),
):
    user_id = _require_user_id(claims)
    executor = get_browser_workflow_executor()
    try:
        wf = executor.pause(workflow_id, user_id=user_id)
    except PermissionError as exc:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=str(exc)) from exc
    except KeyError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    return _serialize_workflow(wf)


@router.post("/{workflow_id}/resume", response_model=dict)
async def resume_browser_workflow(
    workflow_id: str,
    payload: Optional[ResumeBrowserWorkflowRequest] = None,
    claims: dict = Depends(require_platform_write),
):
    user_id = _require_user_id(claims)
    executor = get_browser_workflow_executor()
    try:
        wf = await executor.resume(
            workflow_id,
            user_id=user_id,
            approval_token=payload.approvalToken if payload else None,
            approval_tokens=payload.approvalTokens if payload else None,
        )
    except PermissionError as exc:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=str(exc)) from exc
    except KeyError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    return _serialize_workflow(wf)


@router.post("/{workflow_id}/cancel", response_model=dict)
async def cancel_browser_workflow(
    workflow_id: str,
    claims: dict = Depends(require_platform_write),
):
    user_id = _require_user_id(claims)
    executor = get_browser_workflow_executor()
    try:
        wf = executor.cancel(workflow_id, user_id=user_id)
    except PermissionError as exc:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=str(exc)) from exc
    except KeyError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    return _serialize_workflow(wf)
