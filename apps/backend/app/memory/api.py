"""Memory REST API Endpoints Module.

Provides OpenAPI-compliant endpoints for Memory CRUD, searching, workspace isolation,
project memories, archival/pinning, and statistics guarded by RBAC permissions and
strict per-user ownership derived exclusively from authenticated JWT claims.
"""

from typing import Any, List, Optional
from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.database.session import get_db
from app.identity.infrastructure.rbac import PermissionChecker
from app.memory.exceptions import MemoryConflictError, MemoryNotFoundError
from app.memory.memory_intelligence import find_exact_duplicate
from app.memory.repository import MemoryRepository
from app.memory.service import MemoryService
from app.vector_memory.runtime import get_shared_embedding_provider, get_shared_vector_store
from app.memory.schemas import (
    MemoryEntryCreate,
    MemoryEntryUpdate,
    MemoryEntryResponse,
    MemoryStatisticsSchema,
)

router = APIRouter(prefix="/memory", tags=["Enterprise Memory"])


def _build_memory_service(db: AsyncSession) -> MemoryService:
    return MemoryService(
        repository=MemoryRepository(db),
        vector_store=get_shared_vector_store(),
        embedding_provider=get_shared_embedding_provider(),
    )


def _require_owner_user_id(claims: dict) -> str:
    user_id = claims.get("user_id")
    if not user_id or not str(user_id).strip():
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authenticated user identity missing.",
        )
    return str(user_id).strip()


@router.post("", response_model=MemoryEntryResponse, status_code=status.HTTP_201_CREATED)
async def create_memory(
    schema: MemoryEntryCreate,
    db: AsyncSession = Depends(get_db),
    claims: dict = Depends(PermissionChecker("memory:write")),
) -> Any:
    """Creates a new memory entry bound strictly to the authenticated user (deduplicating active matches)."""
    owner_user_id = _require_owner_user_id(claims)
    service = _build_memory_service(db)
    existing = await service.search(
        query="",
        workspace=schema.workspace,
        owner_user_id=owner_user_id,
        limit=100,
    )
    same_project = [item for item in existing if (item.project or None) == (schema.project or None)]
    dup = find_exact_duplicate(same_project, schema.content)
    if dup is not None:
        return dup
    return await service.create_memory(schema, owner_user_id=owner_user_id)


@router.get("/search", response_model=List[MemoryEntryResponse])
async def search_memories(
    query: str = Query(default="", description="Search query string"),
    workspace: Optional[str] = Query(default=None, description="Filter by workspace"),
    project: Optional[str] = Query(default=None, description="Filter by project"),
    semantic: bool = Query(default=False, description="Enable persistent vector semantic search"),
    min_similarity: float = Query(default=0.25, ge=0.0, le=1.0, description="Minimum cosine similarity"),
    limit: int = Query(default=20, ge=1, le=100),
    db: AsyncSession = Depends(get_db),
    claims: dict = Depends(PermissionChecker("memory:read")),
) -> Any:
    """Searches memory entries owned by the authenticated user."""
    owner_user_id = _require_owner_user_id(claims)
    service = _build_memory_service(db)
    if semantic and query.strip():
        out = await service.search_engine.search_semantic_with_metadata(
            concept_query=query,
            user_id=owner_user_id,
            workspace=workspace,
            project=project,
            limit=limit,
            min_similarity=min_similarity,
        )
        return out["results"]
    return await service.search(
        query=query, workspace=workspace, owner_user_id=owner_user_id, limit=limit
    )


@router.get("/statistics", response_model=MemoryStatisticsSchema)
async def get_memory_statistics(
    db: AsyncSession = Depends(get_db),
    claims: dict = Depends(PermissionChecker("memory:read")),
) -> Any:
    """Returns memory statistics scoped strictly to the authenticated user."""
    owner_user_id = _require_owner_user_id(claims)
    service = _build_memory_service(db)
    return await service.get_statistics(owner_user_id=owner_user_id)


@router.get("/workspaces/{workspace_name}", response_model=List[MemoryEntryResponse])
async def get_workspace_memories(
    workspace_name: str,
    db: AsyncSession = Depends(get_db),
    claims: dict = Depends(PermissionChecker("memory:read")),
) -> Any:
    """Retrieves memories scoped strictly to the authenticated user and target workspace."""
    owner_user_id = _require_owner_user_id(claims)
    service = _build_memory_service(db)
    return await service.search(query="", workspace=workspace_name, owner_user_id=owner_user_id, limit=100)


@router.get("/projects/{project_name}")
async def get_project_memories(
    project_name: str,
    db: AsyncSession = Depends(get_db),
    claims: dict = Depends(PermissionChecker("memory:read")),
) -> Any:
    """Retrieves project memories scoped strictly to the authenticated user."""
    owner_user_id = _require_owner_user_id(claims)
    repo = MemoryRepository(db)
    entries = await repo.search_entries(project=project_name, user_id=owner_user_id, limit=100)
    return {
        "project": project_name,
        "total_memories": len(entries),
        "memories": [
            {
                "id": e.id,
                "title": e.title,
                "summary": e.summary,
                "importance": e.importance,
                "created_at": e.created_at.isoformat() if e.created_at else None,
            }
            for e in entries
        ],
    }


@router.get("/{memory_id}", response_model=MemoryEntryResponse)
async def get_memory(
    memory_id: str,
    db: AsyncSession = Depends(get_db),
    claims: dict = Depends(PermissionChecker("memory:read")),
) -> Any:
    """Fetches a memory entry owned by the authenticated user."""
    owner_user_id = _require_owner_user_id(claims)
    service = _build_memory_service(db)
    res = await service.get_memory(memory_id, owner_user_id=owner_user_id)
    if not res:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail=f"Memory '{memory_id}' not found."
        )
    return res


@router.put("/{memory_id}", response_model=MemoryEntryResponse)
async def update_memory(
    memory_id: str,
    schema: MemoryEntryUpdate,
    db: AsyncSession = Depends(get_db),
    claims: dict = Depends(PermissionChecker("memory:write")),
) -> Any:
    """Updates fields of an existing memory entry owned by the authenticated user.

    Never trusts a client-supplied explicit_user flag. Server-side protection enforces:
    - Lower-confidence updates (confidence < 1.0) cannot overwrite pinned or higher-confidence memories (HTTP 409).
    - Legitimate explicit owner edits (omitted confidence or confidence >= 1.0) are allowed.
    """
    owner_user_id = _require_owner_user_id(claims)
    service = _build_memory_service(db)
    # Derive intent strictly server-side from authenticated ownership & confidence
    effective_explicit = schema.confidence is None or schema.confidence >= 1.0
    try:
        return await service.update_memory(
            memory_id,
            schema,
            owner_user_id=owner_user_id,
            explicit_user=effective_explicit,
        )
    except MemoryNotFoundError:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail=f"Memory '{memory_id}' not found."
        )
    except MemoryConflictError as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={"message": exc.message, **exc.details},
        )


@router.delete("/{memory_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_memory(
    memory_id: str,
    db: AsyncSession = Depends(get_db),
    claims: dict = Depends(PermissionChecker("memory:write")),
) -> None:
    """Deletes a memory entry owned by the authenticated user."""
    owner_user_id = _require_owner_user_id(claims)
    service = _build_memory_service(db)
    deleted = await service.delete_memory(memory_id, owner_user_id=owner_user_id)
    if not deleted:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail=f"Memory '{memory_id}' not found."
        )


@router.post("/{memory_id}/archive", response_model=MemoryEntryResponse)
async def archive_memory(
    memory_id: str,
    db: AsyncSession = Depends(get_db),
    claims: dict = Depends(PermissionChecker("memory:write")),
) -> Any:
    """Archives a memory entry owned by the authenticated user."""
    owner_user_id = _require_owner_user_id(claims)
    service = _build_memory_service(db)
    try:
        return await service.archive_memory(memory_id, owner_user_id=owner_user_id)
    except MemoryNotFoundError:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail=f"Memory '{memory_id}' not found."
        )


@router.post("/{memory_id}/pin", response_model=MemoryEntryResponse)
async def pin_memory(
    memory_id: str,
    db: AsyncSession = Depends(get_db),
    claims: dict = Depends(PermissionChecker("memory:write")),
) -> Any:
    """Pins a memory entry owned by the authenticated user."""
    owner_user_id = _require_owner_user_id(claims)
    service = _build_memory_service(db)
    try:
        return await service.pin_memory(memory_id, owner_user_id=owner_user_id)
    except MemoryNotFoundError:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail=f"Memory '{memory_id}' not found."
        )


@router.post("/{memory_id}/restore", response_model=MemoryEntryResponse)
async def restore_memory(
    memory_id: str,
    db: AsyncSession = Depends(get_db),
    claims: dict = Depends(PermissionChecker("memory:write")),
) -> Any:
    """Restores an archived memory entry owned by the authenticated user."""
    owner_user_id = _require_owner_user_id(claims)
    service = _build_memory_service(db)
    try:
        return await service.restore_memory(memory_id, owner_user_id=owner_user_id)
    except MemoryNotFoundError:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail=f"Memory '{memory_id}' not found."
        )
