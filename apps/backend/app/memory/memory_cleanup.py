"""Memory Cleanup Module.

Provides automated cleanup routines for purging expired temporary memories,
archived entry lifecycle maintenance, and storage capacity enforcement.
"""

import asyncio
from datetime import datetime, timezone
from typing import Optional
import structlog

from app.memory.memory_intelligence import ensure_utc, is_memory_expired
from app.memory.repository import MemoryRepository
from app.vector_memory.sqlite_vector_store import PersistentSQLiteVectorStore

logger = structlog.get_logger(__name__)


class MemoryCleaner:
    """Enterprise Memory Purge & Storage Lifecycle Manager."""

    def __init__(
        self,
        repository: MemoryRepository,
        vector_store: Optional[PersistentSQLiteVectorStore] = None,
    ) -> None:
        self.repository = repository
        self.vector_store = vector_store
        logger.info("memory_cleaner_initialized")

    async def purge_expired_memories(self, owner_user_id: Optional[str] = None) -> int:
        """Purges expired unpinned memories strictly scoped to owner_user_id and deletes matching vectors."""
        if not owner_user_id or not str(owner_user_id).strip():
            raise ValueError("owner_user_id is required for scoped memory cleanup")
        safe_owner = str(owner_user_id).strip()
        now = datetime.now(timezone.utc)
        entries = await self.repository.search_entries(user_id=safe_owner, limit=1000)
        purged_count = 0

        for entry in entries:
            if is_memory_expired(entry.expires_at, bool(entry.is_pinned), now=now):
                deleted = await self.repository.delete_entry(entry.id, user_id=safe_owner)
                if deleted:
                    if self.vector_store and entry.user_id and entry.user_id != "system_user":
                        await asyncio.to_thread(self.vector_store.delete, entry.id, entry.user_id)
                    purged_count += 1

        logger.info("expired_memories_purged", count=purged_count, owner_scoped=True)
        return purged_count

    async def archive_old_unpinned(
        self, age_days: float = 30.0, owner_user_id: Optional[str] = None
    ) -> int:
        """Archives unpinned memories older than age_days strictly scoped to owner_user_id and syncs vectors."""
        if not owner_user_id or not str(owner_user_id).strip():
            raise ValueError("owner_user_id is required for scoped memory archival")
        safe_owner = str(owner_user_id).strip()
        now = datetime.now(timezone.utc)
        entries = await self.repository.search_entries(user_id=safe_owner, limit=1000)
        archived_count = 0

        for entry in entries:
            if not entry.is_pinned and not entry.is_archived and entry.created_at is not None:
                created_utc = ensure_utc(entry.created_at)
                if created_utc is None:
                    continue
                age = (now - created_utc).total_seconds() / 86400.0
                if age >= age_days:
                    await self.repository.update_entry(entry.id, user_id=safe_owner, is_archived=True)
                    if self.vector_store and entry.user_id and entry.user_id != "system_user":
                        await asyncio.to_thread(self.vector_store.set_archived, entry.id, entry.user_id, True)
                    archived_count += 1

        logger.info("old_memories_archived", count=archived_count, owner_scoped=True)
        return archived_count
