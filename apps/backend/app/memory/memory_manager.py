"""Memory Manager Module.

Implements MemoryManager providing core Memory CRUD, pin/archive operations,
restoration, memory merging, and memory splitting.
"""

import asyncio
from typing import Any, Dict, List, Optional
import structlog

from app.memory.repository import MemoryRepository
from app.memory.schemas import MemoryEntryCreate, MemoryEntryUpdate, MemoryEntryResponse
from app.memory.memory_scoring import MemoryScoringEngine
from app.memory.exceptions import MemoryConflictError, MemoryNotFoundError
from app.memory.memory_intelligence import classify_memory_update
from app.vector_memory.embedding_models import OllamaNeuralEmbeddingProvider
from app.vector_memory.sqlite_vector_store import PersistentSQLiteVectorStore, compute_content_hash

logger = structlog.get_logger(__name__)


class MemoryManager:
    """Enterprise Master Memory Entry Lifecycle Manager."""

    def __init__(
        self,
        repository: MemoryRepository,
        scoring_engine: Optional[MemoryScoringEngine] = None,
        vector_store: Optional[PersistentSQLiteVectorStore] = None,
        embedding_provider: Optional[OllamaNeuralEmbeddingProvider] = None,
    ) -> None:
        self.repository = repository
        self.scoring_engine = scoring_engine or MemoryScoringEngine()
        self.vector_store = vector_store
        self.embedding_provider = embedding_provider
        logger.info("memory_manager_initialized")

    async def _sync_vector(self, entry: Any) -> None:
        if not self.vector_store or not self.embedding_provider:
            return
        user_id = getattr(entry, "user_id", None)
        if not user_id or user_id == "system_user":
            # Never embed memories with unresolved ownership
            return
        text = f"{entry.title}\n{entry.content}".strip()
        if not text:
            return
        content_hash = compute_content_hash(text)
        existing_hash = await asyncio.to_thread(
            self.vector_store.get_content_hash, entry.id, user_id
        )
        if existing_hash == content_hash:
            return
        try:
            vec = await self.embedding_provider.generate_vector(text)
            await asyncio.to_thread(
                self.vector_store.upsert,
                entry.id,
                user_id,
                vec,
                self.embedding_provider.model_name,
                entry.workspace or "Nova",
                entry.project,
                bool(entry.is_archived),
                content_hash,
            )
        except Exception as exc:
            logger.warning("memory_vector_sync_skipped", memory_id=entry.id, error=str(exc))

    async def create_memory(
        self, schema: MemoryEntryCreate, owner_user_id: Optional[str] = None
    ) -> MemoryEntryResponse:
        """Creates a new memory entry bound to the authoritative authenticated owner_user_id."""
        effective_user_id = owner_user_id if owner_user_id is not None else schema.user_id
        entry = await self.repository.create_entry(
            title=schema.title,
            content=schema.content,
            summary=schema.summary,
            memory_type=schema.memory_type.value if hasattr(schema.memory_type, "value") else schema.memory_type,
            workspace=schema.workspace,
            project=schema.project,
            user_id=effective_user_id,
            importance=schema.importance,
            confidence=schema.confidence,
            is_pinned=schema.is_pinned,
            expires_at=schema.expires_at,
            tags=schema.tags,
            metadata_json=schema.metadata,
        )
        await self._sync_vector(entry)
        return self._to_response(entry)

    async def update_memory(
        self,
        memory_id: str,
        schema: MemoryEntryUpdate,
        owner_user_id: Optional[str] = None,
        explicit_user: bool = False,
    ) -> MemoryEntryResponse:
        """Updates fields of an existing memory entry (owner-scoped) with pinned/confidence protection."""
        existing = await self.repository.get_entry_by_id(memory_id, user_id=owner_user_id)
        if not existing:
            raise MemoryNotFoundError(f"Memory entry '{memory_id}' not found.")

        kwargs = schema.model_dump(exclude_unset=True)
        kwargs.pop("user_id", None)
        if "memory_type" in kwargs and hasattr(kwargs["memory_type"], "value"):
            kwargs["memory_type"] = kwargs["memory_type"].value

        if "content" in kwargs and kwargs["content"] is not None:
            new_conf = float(kwargs.get("confidence", existing.confidence if existing.confidence is not None else 1.0))
            old_conf = float(existing.confidence if existing.confidence is not None else 1.0)
            decision, reason = classify_memory_update(
                existing_content=existing.content or "",
                new_content=kwargs["content"],
                existing_confidence=old_conf,
                new_confidence=new_conf,
                is_pinned=bool(existing.is_pinned),
                explicit_user=explicit_user,
            )
            if decision == "skip_duplicate":
                logger.info("memory_update_skipped_duplicate", memory_id=memory_id, reason=reason)
                return self._to_response(existing)
            if decision == "require_confirmation":
                logger.info("memory_update_blocked_conflict", memory_id=memory_id, reason=reason)
                raise MemoryConflictError(
                    f"Memory update blocked ({reason}): cannot silently overwrite protected memory.",
                    details={"memory_id": memory_id, "reason": reason},
                )

        entry = await self.repository.update_entry(memory_id, user_id=owner_user_id, **kwargs)
        await self._sync_vector(entry)
        return self._to_response(entry)

    async def delete_memory(self, memory_id: str, owner_user_id: Optional[str] = None) -> bool:
        """Deletes a memory entry (owner-scoped)."""
        deleted = await self.repository.delete_entry(memory_id, user_id=owner_user_id)
        if deleted and self.vector_store and owner_user_id:
            await asyncio.to_thread(self.vector_store.delete, memory_id, owner_user_id)
        return deleted

    async def archive_memory(self, memory_id: str, owner_user_id: Optional[str] = None) -> MemoryEntryResponse:
        """Archives a memory entry (owner-scoped)."""
        entry = await self.repository.update_entry(memory_id, user_id=owner_user_id, is_archived=True)
        if self.vector_store and owner_user_id:
            await asyncio.to_thread(self.vector_store.set_archived, memory_id, owner_user_id, True)
        return self._to_response(entry)

    async def pin_memory(self, memory_id: str, owner_user_id: Optional[str] = None) -> MemoryEntryResponse:
        """Pins a memory entry to prevent automatic expiration/archival (owner-scoped)."""
        entry = await self.repository.update_entry(memory_id, user_id=owner_user_id, is_pinned=True)
        return self._to_response(entry)

    async def restore_memory(self, memory_id: str, owner_user_id: Optional[str] = None) -> MemoryEntryResponse:
        """Restores an archived memory entry (owner-scoped)."""
        entry = await self.repository.update_entry(memory_id, user_id=owner_user_id, is_archived=False)
        if self.vector_store and owner_user_id:
            await asyncio.to_thread(self.vector_store.set_archived, memory_id, owner_user_id, False)
        return self._to_response(entry)

    async def merge_memories(
        self,
        source_ids: List[str],
        target_title: str,
        owner_user_id: Optional[str] = None,
    ) -> MemoryEntryResponse:
        """Merges owner-authorized memory entries into a consolidated target memory.

        Fails closed when owner_user_id is missing. Archives merged sources, syncs vector
        archival & merged vector, and links 'supersedes' provenance.
        """
        if not owner_user_id or not str(owner_user_id).strip():
            raise ValueError("owner_user_id is required for merging memories")
        effective_user_id = str(owner_user_id).strip()
        contents: List[str] = []
        tags_set: List[str] = []
        merged_sources: List[str] = []
        workspace = "Nova"
        project: Optional[str] = None

        for sid in source_ids:
            e = await self.repository.get_entry_by_id(sid, user_id=effective_user_id)
            if e:
                workspace = e.workspace or workspace
                project = e.project if project is None else project
                contents.append(e.content)
                merged_sources.append(sid)
                for t in e.tags:
                    if t.tag_name not in tags_set:
                        tags_set.append(t.tag_name)
                # Archive merged source (owner-scoped) and sync vector archive flag
                await self.repository.update_entry(sid, user_id=effective_user_id, is_archived=True)
                if self.vector_store and e.user_id and e.user_id != "system_user":
                    await asyncio.to_thread(self.vector_store.set_archived, sid, e.user_id, True)

        if not merged_sources:
            raise MemoryNotFoundError("No authorized source memories found to merge.")

        merged_content = "\n\n--- Merged Memory Content ---\n\n".join(contents)
        new_entry = await self.repository.create_entry(
            title=target_title,
            content=merged_content,
            summary=f"Merged from {len(merged_sources)} source memories.",
            memory_type="long_term",
            workspace=workspace,
            project=project,
            user_id=effective_user_id,
            tags=tags_set,
            metadata_json={"merged_from": merged_sources},
        )
        for sid in merged_sources:
            await self.repository.create_relationship(
                source_id=new_entry.id,
                target_id=sid,
                relationship_type="supersedes",
            )
        await self._sync_vector(new_entry)

        logger.info("memories_merged", source_count=len(merged_sources), merged_id=new_entry.id)
        return self._to_response(new_entry)

    async def split_memory(self, memory_id: str, split_points: List[str]) -> List[MemoryEntryResponse]:
        """Splits a large memory entry into smaller memory chunks."""
        parent = await self.repository.get_entry_by_id(memory_id)
        if not parent:
            raise MemoryNotFoundError(f"Memory '{memory_id}' not found for splitting.")

        created_responses: List[MemoryEntryResponse] = []
        for idx, point_text in enumerate(split_points):
            child_title = f"{parent.title} [Part {idx + 1}]"
            c_entry = await self.repository.create_entry(
                title=child_title,
                content=point_text,
                summary=point_text[:100],
                memory_type=parent.memory_type,
                workspace=parent.workspace,
                project=parent.project,
            )
            # Create relationship link: child belongs_to parent
            await self.repository.create_relationship(
                source_id=c_entry.id,
                target_id=parent.id,
                relationship_type="belongs_to",
            )
            created_responses.append(self._to_response(c_entry))

        logger.info("memory_split_completed", parent_id=memory_id, parts=len(split_points))
        return created_responses

    def _to_response(self, entry: Any) -> MemoryEntryResponse:
        """Converts ORM model to Response DTO."""
        tags = [t.tag_name for t in entry.tags] if hasattr(entry, "tags") and entry.tags else []
        calculated_score = self.scoring_engine.calculate_priority_score(
            importance=entry.importance,
            created_at=entry.created_at,
            access_count=entry.access_count,
            confidence=entry.confidence,
        )
        return MemoryEntryResponse(
            id=entry.id,
            title=entry.title,
            content=entry.content,
            summary=entry.summary,
            memory_type=entry.memory_type,
            workspace=entry.workspace,
            project=entry.project,
            user_id=entry.user_id,
            importance=entry.importance,
            confidence=entry.confidence,
            access_count=entry.access_count,
            is_pinned=entry.is_pinned,
            is_archived=entry.is_archived,
            created_at=entry.created_at,
            updated_at=entry.updated_at,
            expires_at=entry.expires_at,
            tags=tags,
            metadata=entry.metadata_json or {},
            calculated_score=calculated_score,
        )
