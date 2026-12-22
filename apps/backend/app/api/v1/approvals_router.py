"""FastAPI REST router for ServerApprovalManager preparation, decisions, and bridge token verification."""

import hmac
from typing import Any, Dict, Optional
from fastapi import APIRouter, Depends, Header, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.database.models.audit_model import AuditEventModel
from app.database.session import get_db
from app.identity.infrastructure.rbac import PermissionChecker, ROLE_PERMISSIONS
from app.security.approval_manager import (
    approval_manager,
    compute_bridge_args_hash,
    resolve_bridge_signing_secret,
)

router = APIRouter(prefix="/approvals", tags=["approvals"])
require_platform_read = PermissionChecker("platform:read")
require_platform_write = PermissionChecker("platform:write")


def _is_platform_admin(claims: dict) -> bool:
    role = str(claims.get("role") or "")
    return role == "admin" or "platform:admin" in ROLE_PERMISSIONS.get(role, set())


class PrepareApprovalSchema(BaseModel):
    toolName: str = Field(..., min_length=1, max_length=150)
    arguments: Dict[str, Any] = Field(default_factory=dict)
    actionDescription: str = ""
    sessionId: Optional[str] = None
    ttlSeconds: float = Field(default=300.0, ge=5.0, le=3600.0)


class ApprovalDecisionSchema(BaseModel):
    decision: str = Field(..., pattern="^(APPROVE|REJECT|APPROVED|REJECTED)$")


class BridgeVerifySchema(BaseModel):
    approvalToken: str = Field(..., min_length=1)
    userId: str = Field(..., min_length=1)
    capability: str = Field(..., min_length=1)
    action: str = Field(..., min_length=1)
    target: Dict[str, Any] = Field(default_factory=dict)
    parameters: Dict[str, Any] = Field(default_factory=dict)
    argsHash: str = Field(..., min_length=64, max_length=64)


async def _record_audit(
    db: AsyncSession,
    *,
    action: str,
    tool_name: str,
    actor: str,
    decision: str,
    risk_level: str = "MEDIUM",
    details: Optional[Dict[str, Any]] = None,
) -> None:
    event = AuditEventModel(
        event_type="APPROVAL",
        action=action,
        tool_name=tool_name,
        risk_level=risk_level,
        actor=actor,
        decision=decision,
        details_json=details or {},
    )
    db.add(event)
    await db.commit()


@router.post("/prepare", response_model=dict, status_code=status.HTTP_201_CREATED)
async def prepare_approval(
    payload: PrepareApprovalSchema,
    claims: dict = Depends(require_platform_write),
    db: AsyncSession = Depends(get_db),
):
    user_id = str(claims.get("user_id") or "")
    if not user_id:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Authenticated user_id required.")

    record = approval_manager.create_pending_approval(
        tool_name=payload.toolName,
        arguments=payload.arguments,
        action_description=payload.actionDescription,
        user_id=user_id,
        session_id=payload.sessionId,
        ttl_seconds=payload.ttlSeconds,
    )
    await _record_audit(
        db,
        action="APPROVAL_PREPARED",
        tool_name=payload.toolName,
        actor=user_id,
        decision="PENDING",
        details={"approval_id": record.approval_id, "arguments_hash": record.arguments_hash},
    )
    return {
        "approvalId": record.approval_id,
        "toolName": record.tool_name,
        "argumentsHash": record.arguments_hash,
        "status": record.status.value,
        "userId": record.user_id,
        "expiresAt": record.expires_at,
    }


@router.post("/{approval_id}/decision", response_model=dict)
async def decide_approval(
    approval_id: str,
    payload: ApprovalDecisionSchema,
    claims: dict = Depends(require_platform_write),
    db: AsyncSession = Depends(get_db),
):
    user_id = str(claims.get("user_id") or "")
    if not user_id:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Authenticated user_id required.")
    is_admin = _is_platform_admin(claims)
    approve = payload.decision.upper() in {"APPROVE", "APPROVED"}

    if approve:
        ok, msg = approval_manager.approve(approval_id=approval_id, user_id=user_id, is_admin=is_admin)
    else:
        ok, msg = approval_manager.reject(approval_id=approval_id, user_id=user_id, is_admin=is_admin)

    rec = approval_manager.get_approval(approval_id)
    if not ok:
        await _record_audit(
            db,
            action="APPROVAL_DECISION_DENIED",
            tool_name=rec.tool_name if rec else "unknown",
            actor=user_id,
            decision="DENIED",
            risk_level="HIGH",
            details={"approval_id": approval_id, "reason": msg},
        )
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=msg)

    await _record_audit(
        db,
        action="APPROVAL_GRANTED" if approve else "APPROVAL_REJECTED",
        tool_name=rec.tool_name if rec else "unknown",
        actor=user_id,
        decision="APPROVED" if approve else "REJECTED",
        details={"approval_id": approval_id},
    )
    return {
        "approvalId": approval_id,
        "status": rec.status.value if rec else ("APPROVED" if approve else "REJECTED"),
        "message": msg,
    }


@router.get("/{approval_id}", response_model=dict)
async def get_approval_status(
    approval_id: str,
    claims: dict = Depends(require_platform_read),
):
    user_id = str(claims.get("user_id") or "")
    is_admin = _is_platform_admin(claims)
    rec = approval_manager.get_approval(approval_id)
    if not rec:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Approval record not found.")
    if not is_admin and (not user_id or rec.user_id != user_id):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Access denied to approval record.")
    return rec.to_dict()


@router.post("/bridge-verify", response_model=dict)
async def verify_bridge_approval(
    payload: BridgeVerifySchema,
    x_nova_bridge_token: Optional[str] = Header(default=None, alias="X-Nova-Bridge-Token"),
    db: AsyncSession = Depends(get_db),
):
    expected_secret = resolve_bridge_signing_secret()
    provided_secret = (x_nova_bridge_token or "").strip()
    if not expected_secret or not provided_secret or not hmac.compare_digest(expected_secret, provided_secret):
        await _record_audit(
            db,
            action="BRIDGE_VERIFY_UNAUTHORIZED",
            tool_name=f"{payload.capability}:{payload.action}",
            actor=payload.userId,
            decision="DENIED",
            risk_level="HIGH",
            details={"approval_id": payload.approvalToken},
        )
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Unauthorized Native Bridge verifier request.")

    computed_hash = compute_bridge_args_hash(
        capability=payload.capability,
        action=payload.action,
        target=payload.target,
        parameters=payload.parameters,
    )
    if not hmac.compare_digest(computed_hash.lower(), payload.argsHash.lower()):
        await _record_audit(
            db,
            action="APPROVAL_DENIED",
            tool_name=f"{payload.capability}:{payload.action}",
            actor=payload.userId,
            decision="DENIED",
            risk_level="HIGH",
            details={"approval_id": payload.approvalToken, "reason": "BRIDGE_ARGS_HASH_MISMATCH"},
        )
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Bridge argument hash mismatch.")

    canonical_args = {
        "capability": payload.capability,
        "action": payload.action,
        "target": payload.target,
        "parameters": payload.parameters,
    }
    tool_name = f"{payload.capability}:{payload.action}"
    ok, msg = approval_manager.validate_and_consume_approval(
        approval_token=payload.approvalToken,
        tool_name=tool_name,
        arguments=canonical_args,
        user_id=payload.userId,
    )
    if not ok:
        await _record_audit(
            db,
            action="APPROVAL_DENIED",
            tool_name=tool_name,
            actor=payload.userId,
            decision="DENIED",
            risk_level="HIGH",
            details={"approval_id": payload.approvalToken, "reason": msg},
        )
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=msg)

    await _record_audit(
        db,
        action="APPROVAL_CONSUMED",
        tool_name=tool_name,
        actor=payload.userId,
        decision="CONSUMED",
        details={"approval_id": payload.approvalToken, "args_hash": computed_hash},
    )
    return {
        "valid": True,
        "approvalId": payload.approvalToken,
        "argsHash": computed_hash,
        "message": msg,
    }
