"""Memory Search Module.

Implements MemorySearch providing text search, workspace search, project search,
user search, tag search, relationship search, recency search, and importance search.
"""

import asyncio
from typing import Any, Dict, List, Optional, Tuple
import structlog

from app.memory.repository import MemoryRepository
from app.memory.schemas import MemoryEntryResponse
from app.memory.memory_scoring import MemoryScoringEngine
from app.memory.memory_intelligence import is_memory_expired
from app.vector_memory.embedding_models import OllamaNeuralEmbeddingProvider
from app.vector_memory.sqlite_vector_store import PersistentSQLiteVectorStore

logger = structlog.get_logger(__name__)


class MemorySearch:
    """Enterprise Memory Multi-Criteria Search Engine."""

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
        logger.info("memory_search_initialized")

    async def search_text(
        self,
        query: str,
        workspace: Optional[str] = None,
        user_id: Optional[str] = None,
        limit: int = 20,
    ) -> List[MemoryEntryResponse]:
        """Searches memory entries by text query in title, content, or summary (owner-scoped)."""
        entries = await self.repository.search_entries(
            query=query, workspace=workspace, user_id=user_id, limit=limit
        )
        return [self._to_response(e, query_text=query) for e in entries]

    async def search_semantic_with_metadata(
        self,
        concept_query: str,
        user_id: str,
        workspace: Optional[str] = None,
        project: Optional[str] = None,
        limit: int = 20,
        min_similarity: float = 0.25,
        query_vector: Optional[List[float]] = None,
    ) -> Dict[str, Any]:
        """Performs real persistent vector + keyword hybrid semantic search strictly scoped to user_id."""
        if not concept_query or not concept_query.strip() or not user_id:
            return {"mode": "keyword_fallback", "fallback_used": True, "reason": "EMPTY_QUERY_OR_USER", "results": []}

        store = self.vector_store
        provider = self.embedding_provider
        if store is None or provider is None:
            fallback_items = await self.search_text(
                query=concept_query, workspace=workspace, user_id=user_id, limit=limit
            )
            return {
                "mode": "keyword_fallback",
                "fallback_used": True,
                "reason": "VECTOR_STORE_OR_EMBEDDING_PROVIDER_NOT_CONFIGURED",
                "results": fallback_items,
            }

        try:
            query_vec = query_vector if query_vector else await provider.generate_vector(concept_query)
            vec_hits = await asyncio.to_thread(
                store.search,
                query_vec,
                user_id,
                provider.model_name,
                limit * 2,
                min_similarity,
                workspace,
                project,
                False,
            )
        except Exception as exc:
            logger.warning("semantic_search_falling_back_to_keyword", error=str(exc))
            fallback_items = await self.search_text(
                query=concept_query, workspace=workspace, user_id=user_id, limit=limit
            )
            return {
                "mode": "keyword_fallback",
                "fallback_used": True,
                "reason": f"EMBEDDING_UNAVAILABLE: {type(exc).__name__}",
                "results": fallback_items,
            }

        kw_entries = await self.repository.search_entries(
            query=concept_query, workspace=workspace, project=project, user_id=user_id, limit=limit * 2
        )
        kw_ids = {e.id for e in kw_entries}
        sim_by_id = {h["memory_id"]: float(h["similarity_score"]) for h in vec_hits}

        candidate_ids = sorted(set(sim_by_id.keys()) | kw_ids)
        ranked: List[Tuple[float, str, MemoryEntryResponse]] = []
        expired_filtered = 0

        for mid in candidate_ids:
            entry = await self.repository.get_entry_by_id(mid, user_id=user_id)
            if not entry or entry.is_archived:
                continue
            if is_memory_expired(entry.expires_at, bool(entry.is_pinned)):
                expired_filtered += 1
                continue
            sem_score = sim_by_id.get(mid, 0.0)
            kw_score = 1.0 if mid in kw_ids else 0.0
            conf = max(0.0, min(1.0, float(entry.confidence if entry.confidence is not None else 1.0)))
            base_score = (0.75 * sem_score) + (0.25 * kw_score)
            hybrid_score = round(base_score * (0.5 + 0.5 * conf), 6)
            resp = self._to_response(entry, query_text=concept_query)
            resp.calculated_score = hybrid_score
            ranked.append((hybrid_score, mid, resp))

        ranked.sort(key=lambda item: (-item[0], item[1]))
        final_results = [item[2] for item in ranked[:limit]]
        # Sanitized observability only — never log memory content, titles, or query text
        logger.info(
            "memory_retrieval_completed",
            mode="hybrid_semantic",
            candidate_count=len(candidate_ids),
            expired_filtered=expired_filtered,
            returned_count=len(final_results),
            fallback_used=False,
        )
        return {
            "mode": "hybrid_semantic",
            "fallback_used": False,
            "model_name": provider.model_name,
            "dimensions": provider.dimension,
            "expired_filtered": expired_filtered,
            "results": final_results,
        }

    async def search_semantic(
        self,
        concept_query: str,
        user_id: Optional[str] = None,
        workspace: Optional[str] = None,
        limit: int = 20,
        min_similarity: float = 0.25,
    ) -> List[MemoryEntryResponse]:
        """Performs real semantic search (honest keyword fallback if embeddings are unavailable)."""
        if not user_id:
            return []
        out = await self.search_semantic_with_metadata(
            concept_query=concept_query,
            user_id=user_id,
            workspace=workspace,
            limit=limit,
            min_similarity=min_similarity,
        )
        return out["results"]

    async def search_workspace(self, workspace: str, limit: int = 20) -> List[MemoryEntryResponse]:
        """Filters memories by workspace partition."""
        entries = await self.repository.search_entries(workspace=workspace, limit=limit)
        return [self._to_response(e) for e in entries]

    async def search_project(self, project: str, limit: int = 20) -> List[MemoryEntryResponse]:
        """Filters memories by project scope."""
        entries = await self.repository.search_entries(project=project, limit=limit)
        return [self._to_response(e) for e in entries]

    async def search_user(self, user_id: str, limit: int = 20) -> List[MemoryEntryResponse]:
        """Filters memories by owner user ID."""
        entries = await self.repository.search_entries(user_id=user_id, limit=limit)
        return [self._to_response(e) for e in entries]

    async def search_tags(self, tags: List[str], limit: int = 20) -> List[MemoryEntryResponse]:
        """Filters memories matching any of the specified tag labels."""
        all_entries = await self.repository.search_entries(limit=100)
        matched = []
        for e in all_entries:
            entry_tags = [t.tag_name for t in e.tags]
            if any(t in entry_tags for t in tags):
                matched.append(e)
        return [self._to_response(e) for e in matched[:limit]]

    async def search_relationships(self, memory_id: str) -> List[Dict[str, Any]]:
        """Retrieves relationship linkages connected to target memory ID."""
        entry = await self.repository.get_entry_by_id(memory_id)
        if not entry:
            return []

        rels = []
        for r in entry.source_relationships:
            rels.append({
                "relationship_id": r.id,
                "direction": "outgoing",
                "source_id": r.source_id,
                "target_id": r.target_id,
                "type": r.relationship_type,
                "weight": r.weight,
            })
        for r in entry.target_relationships:
            rels.append({
                "relationship_id": r.id,
                "direction": "incoming",
                "source_id": r.source_id,
                "target_id": r.target_id,
                "type": r.relationship_type,
                "weight": r.weight,
            })
        return rels

    async def search_recent(self, limit: int = 10) -> List[MemoryEntryResponse]:
        """Retrieves most recently created memory entries."""
        entries = await self.repository.search_entries(limit=limit)
        return [self._to_response(e) for e in entries]

    async def search_important(self, min_importance: float = 0.7, limit: int = 10) -> List[MemoryEntryResponse]:
        """Retrieves high-importance memory entries."""
        entries = await self.repository.search_entries(min_importance=min_importance, limit=limit)
        return [self._to_response(e) for e in entries]

    def _to_response(self, entry: Any, query_text: str = "") -> MemoryEntryResponse:
        """Converts ORM model to Pydantic Response DTO with calculated priority score."""
        tags = [t.tag_name for t in entry.tags] if hasattr(entry, "tags") and entry.tags else []
        relevance = 1.0 if not query_text or query_text.lower() in entry.title.lower() else 0.7
        calculated_score = self.scoring_engine.calculate_priority_score(
            importance=entry.importance,
            created_at=entry.created_at,
            access_count=entry.access_count,
            relevance=relevance,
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
