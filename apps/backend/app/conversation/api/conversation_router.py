"""REST API endpoints for managing conversations and thread messages.

Exposes CRUD resources mapped to CQRS use cases with JWT protection.
"""

from typing import Any, List
import uuid
from fastapi import APIRouter, Depends, Query, status
from sqlalchemy import or_, select

from app.database.models import Conversation, Message
from app.database.models.enums import ConversationStatus
from app.database.session import get_db
from app.core.dependency_container import register_request_dependencies, resolve
from app.identity.infrastructure.rbac import get_current_user_claims

from app.conversation.application.commands import (
    CreateConversationCommand,
    SendMessageCommand,
    RenameConversationCommand,
    ArchiveConversationCommand,
    DeleteConversationCommand,
    RestoreConversationCommand,
)
from app.conversation.application.queries import (
    GetConversationQuery,
    ListConversationsQuery,
    GetMessagesQuery,
)
from app.conversation.application.use_cases import (
    CreateConversationUseCase,
    SendMessageUseCase,
    ListConversationsUseCase,
    GetConversationUseCase,
    RenameConversationUseCase,
    ArchiveConversationUseCase,
    DeleteConversationUseCase,
    RestoreConversationUseCase,
    GetMessagesUseCase,
)
from app.conversation.schemas.domain_schemas import (
    ConversationRequest,
    ConversationResponse,
    ConversationSearchResult,
    ConversationSummary,
    MessageRequest,
    MessageResponse,
)

router = APIRouter(prefix="/conversations", tags=["conversations"])


async def setup_dependencies(session=Depends(get_db)) -> None:
    """Dependency that registers request-scoped providers inside the container."""
    register_request_dependencies(session)


@router.post(
    "",
    response_model=ConversationResponse,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(setup_dependencies)],
)
async def create_conversation(
    payload: ConversationRequest,
    claims: dict = Depends(get_current_user_claims),
) -> Any:
    """Initializes a new chat conversation thread."""
    user_id = uuid.UUID(claims["user_id"])
    use_case = resolve(CreateConversationUseCase)
    command = CreateConversationCommand(user_id=user_id, title=payload.title)
    return await use_case.execute(command)


@router.get(
    "",
    response_model=List[ConversationSummary],
    dependencies=[Depends(setup_dependencies)],
)
async def list_conversations(
    limit: int = Query(20, ge=1, le=100),
    offset: int = Query(0, ge=0),
    claims: dict = Depends(get_current_user_claims),
) -> Any:
    """Retrieves paginated user conversation history list."""
    user_id = uuid.UUID(claims["user_id"])
    use_case = resolve(ListConversationsUseCase)
    query = ListConversationsQuery(user_id=user_id)
    return await use_case.execute(query, limit=limit, offset=offset)


def _escape_like(term: str) -> str:
    return term.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def _build_snippet(content: str, needle: str, max_len: int = 120) -> str:
    clean = " ".join((content or "").split())
    if not clean:
        return ""
    idx = clean.lower().find(needle.lower())
    if idx == -1 or len(clean) <= max_len:
        return clean[:max_len] + ("..." if len(clean) > max_len else "")
    start = max(0, idx - 36)
    end = min(len(clean), idx + len(needle) + 64)
    prefix = "..." if start > 0 else ""
    suffix = "..." if end < len(clean) else ""
    return f"{prefix}{clean[start:end].strip()}{suffix}"


@router.get(
    "/search",
    response_model=List[ConversationSearchResult],
)
async def search_conversations(
    q: str = Query(..., min_length=1, max_length=200),
    limit: int = Query(20, ge=1, le=50),
    session=Depends(get_db),
    claims: dict = Depends(get_current_user_claims),
) -> Any:
    """Searches all persisted, owner-authorized conversations by title and message content."""
    raw_query = (q or "").strip()
    if not raw_query:
        return []

    user_id = uuid.UUID(claims["user_id"])
    pattern = f"%{_escape_like(raw_query)}%"

    # 1. Matching messages owned by the authenticated user (newest first)
    msg_stmt = (
        select(
            Conversation.id,
            Conversation.title,
            Conversation.status,
            Conversation.created_at,
            Conversation.updated_at,
            Message.content,
        )
        .join(Message, Message.conversation_id == Conversation.id)
        .where(
            Conversation.user_id == user_id,
            Conversation.status != ConversationStatus.DELETED.value,
            Message.content.ilike(pattern, escape="\\"),
        )
        .order_by(Message.created_at.desc())
        .limit(limit * 4)
    )
    msg_rows = (await session.execute(msg_stmt)).all()

    # 2. Matching conversation titles owned by the authenticated user (newest first)
    title_stmt = (
        select(
            Conversation.id,
            Conversation.title,
            Conversation.status,
            Conversation.created_at,
            Conversation.updated_at,
        )
        .where(
            Conversation.user_id == user_id,
            Conversation.status != ConversationStatus.DELETED.value,
            Conversation.title.ilike(pattern, escape="\\"),
        )
        .order_by(Conversation.created_at.desc())
        .limit(limit * 2)
    )
    title_rows = (await session.execute(title_stmt)).all()

    results_by_id: dict[uuid.UUID, ConversationSearchResult] = {}
    for row in msg_rows:
        conv_id, title, conv_status, created_at, updated_at, content = row
        if conv_id in results_by_id:
            continue
        results_by_id[conv_id] = ConversationSearchResult(
            id=conv_id,
            title=title,
            status=conv_status,
            matched_in="message",
            snippet=_build_snippet(content, raw_query),
            created_at=created_at,
            updated_at=updated_at,
        )
        if len(results_by_id) >= limit:
            break

    if len(results_by_id) < limit:
        for row in title_rows:
            conv_id, title, conv_status, created_at, updated_at = row
            if conv_id in results_by_id:
                continue
            results_by_id[conv_id] = ConversationSearchResult(
                id=conv_id,
                title=title,
                status=conv_status,
                matched_in="title",
                snippet=title,
                created_at=created_at,
                updated_at=updated_at,
            )
            if len(results_by_id) >= limit:
                break

    ordered = sorted(results_by_id.values(), key=lambda r: r.updated_at or r.created_at, reverse=True)
    return ordered[:limit]


@router.get(
    "/{id}",
    response_model=ConversationResponse,
    dependencies=[Depends(setup_dependencies)],
)
async def get_conversation(
    id: uuid.UUID,
    claims: dict = Depends(get_current_user_claims),
) -> Any:
    """Retrieves metadata properties for a specific conversation thread."""
    user_id = uuid.UUID(claims["user_id"])
    use_case = resolve(GetConversationUseCase)
    query = GetConversationQuery(conversation_id=id)
    return await use_case.execute(query, user_id=user_id)


@router.patch(
    "/{id}",
    response_model=ConversationResponse,
    dependencies=[Depends(setup_dependencies)],
)
async def rename_conversation(
    id: uuid.UUID,
    payload: ConversationRequest,
    claims: dict = Depends(get_current_user_claims),
) -> Any:
    """Renames display title for a conversation thread."""
    user_id = uuid.UUID(claims["user_id"])
    use_case = resolve(RenameConversationUseCase)
    command = RenameConversationCommand(conversation_id=id, title=payload.title)
    return await use_case.execute(command, user_id=user_id)


@router.delete(
    "/{id}",
    status_code=status.HTTP_204_NO_CONTENT,
    dependencies=[Depends(setup_dependencies)],
)
async def delete_conversation(
    id: uuid.UUID,
    claims: dict = Depends(get_current_user_claims),
) -> None:
    """Soft-deletes a conversation thread."""
    user_id = uuid.UUID(claims["user_id"])
    use_case = resolve(DeleteConversationUseCase)
    command = DeleteConversationCommand(conversation_id=id)
    await use_case.execute(command, user_id=user_id)


@router.post(
    "/{id}/messages",
    response_model=MessageResponse,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(setup_dependencies)],
)
async def send_message(
    id: uuid.UUID,
    payload: MessageRequest,
    claims: dict = Depends(get_current_user_claims),
) -> Any:
    """Appends a new chat message content inside thread."""
    user_id = uuid.UUID(claims["user_id"])
    use_case = resolve(SendMessageUseCase)
    command = SendMessageCommand(
        conversation_id=id,
        role=payload.role,
        content=payload.content,
        attachments=None,
    )
    return await use_case.execute(command, user_id=user_id)


@router.get(
    "/{id}/messages",
    response_model=List[MessageResponse],
    dependencies=[Depends(setup_dependencies)],
)
async def get_messages(
    id: uuid.UUID,
    limit: int = Query(50, ge=1, le=100),
    offset: int = Query(0, ge=0),
    claims: dict = Depends(get_current_user_claims),
) -> Any:
    """Retrieves paginated messages lists in thread."""
    user_id = uuid.UUID(claims["user_id"])
    use_case = resolve(GetMessagesUseCase)
    query = GetMessagesQuery(conversation_id=id)
    return await use_case.execute(query, user_id=user_id, limit=limit, offset=offset)
