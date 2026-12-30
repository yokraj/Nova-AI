"""Hybrid Document Knowledge Retrieval, Reranking & Citation Provenance (V1.6.8).

Strictly separate from personal conversation memories (memory_entries / memory_vectors).
Reuses the shared 768-dim Ollama embedding provider and sanitize_source_citations().
"""

import math
import os
import re
from typing import Any, Dict, Iterable, List, Optional, Tuple
import structlog

from app.inference.chat_memory_rag import sanitize_source_citations
from app.rag.document_store import (
    KnowledgeDocumentStore,
    cosine_similarity,
    unpack_float32_vector,
)

logger = structlog.get_logger(__name__)

_TOKEN_RE = re.compile(r"[a-z0-9_]+")
_STOPWORDS = frozenset({
    "a", "an", "and", "are", "as", "at", "be", "but", "by", "can", "do", "does",
    "for", "from", "had", "has", "have", "how", "i", "in", "is", "it", "its",
    "me", "my", "of", "on", "or", "that", "the", "this", "to", "was", "were",
    "what", "when", "where", "which", "who", "why", "will", "with", "you", "your",
})
DEFAULT_KNOWLEDGE_MIN_SIMILARITY = max(
    0.0, min(1.0, float(os.getenv("NOVA_KNOWLEDGE_MIN_SIMILARITY", "0.35")))
)


def _tokenize(text: str) -> List[str]:
    return [tok for tok in _TOKEN_RE.findall((text or "").lower()) if tok not in _STOPWORDS]


def _bm25_scores(query_tokens: List[str], docs_tokens: List[List[str]], k1: float = 1.5, b: float = 0.75) -> List[float]:
    n_docs = len(docs_tokens)
    if n_docs == 0 or not query_tokens:
        return [0.0] * n_docs
    avg_len = sum(len(t) for t in docs_tokens) / max(1, n_docs)
    df: Dict[str, int] = {}
    unique_q = set(query_tokens)
    for toks in docs_tokens:
        seen = set(toks)
        for qt in unique_q:
            if qt in seen:
                df[qt] = df.get(qt, 0) + 1

    scores: List[float] = []
    for toks in docs_tokens:
        doc_len = len(toks)
        tf_map: Dict[str, int] = {}
        for t in toks:
            tf_map[t] = tf_map.get(t, 0) + 1
        score = 0.0
        for qt in unique_q:
            tf = tf_map.get(qt, 0)
            if tf == 0:
                continue
            doc_freq = df.get(qt, 0)
            idf = math.log(1.0 + (n_docs - doc_freq + 0.5) / (doc_freq + 0.5))
            denom = tf + k1 * (1.0 - b + b * (doc_len / max(1.0, avg_len)))
            score += idf * ((tf * (k1 + 1.0)) / max(1e-9, denom))
        scores.append(score)
    return scores


class HybridKnowledgeRetriever:
    """Owner-scoped hybrid semantic + BM25 knowledge retriever with phrase/heading reranking."""

    def __init__(
        self,
        store: KnowledgeDocumentStore,
        embedding_provider: Optional[Any] = None,
        rrf_k: int = 60,
        semantic_weight: float = 0.65,
        keyword_weight: float = 0.35,
    ) -> None:
        self.store = store
        self.embedding_provider = embedding_provider
        self.rrf_k = rrf_k
        self.semantic_weight = semantic_weight
        self.keyword_weight = keyword_weight

    async def search(
        self,
        *,
        query: str,
        owner_user_id: str,
        workspace: Optional[str] = "Nova",
        project: Optional[str] = None,
        limit: int = 5,
        min_similarity: float = DEFAULT_KNOWLEDGE_MIN_SIMILARITY,
        query_vector: Optional[List[float]] = None,
    ) -> Dict[str, Any]:
        clean_query = (query or "").strip()
        if not clean_query:
            return {"mode": "empty_query", "results": [], "diagnostics": {"candidate_count": 0, "returned_count": 0}}

        rows = self.store.fetch_owner_chunks(
            owner_user_id=owner_user_id,
            workspace=workspace,
            project=project,
        )
        if not rows:
            return {
                "mode": "hybrid_knowledge",
                "fallback_used": False,
                "results": [],
                "diagnostics": {"candidate_count": 0, "returned_count": 0, "min_similarity": min_similarity},
            }

        # 1. BM25 keyword scores
        q_tokens = _tokenize(clean_query)
        docs_tokens = [
            _tokenize(f"{r.get('title', '')} {r.get('section', '')} {r.get('content', '')}")
            for r in rows
        ]
        bm25_list = _bm25_scores(q_tokens, docs_tokens)

        # 2. Semantic cosine similarity (using real 768-dim local embeddings)
        sem_scores: List[float] = [0.0] * len(rows)
        fallback_used = False
        mode = "hybrid_knowledge"
        if query_vector is not None or self.embedding_provider is not None:
            try:
                q_vec = query_vector if query_vector is not None else await self.embedding_provider.generate_vector(clean_query)
                for idx, r in enumerate(rows):
                    blob = r.get("vector_blob")
                    dim = r.get("dimension") or self.store.expected_dimension
                    if blob:
                        vec = unpack_float32_vector(blob, expected_dim=dim)
                        if len(vec) == len(q_vec):
                            sem_scores[idx] = cosine_similarity(q_vec, vec)
            except Exception as exc:
                logger.warning("knowledge_semantic_fallback_to_bm25", error_type=type(exc).__name__)
                fallback_used = True
                mode = "bm25_fallback"
        else:
            fallback_used = True
            mode = "bm25_only"

        # 3. Filter candidates passing either semantic threshold or positive BM25 hit
        kw_rank_order = sorted(
            [i for i, s in enumerate(bm25_list) if s > 0.0],
            key=lambda i: (-bm25_list[i], rows[i]["chunk_id"]),
        )
        sem_rank_order = sorted(
            [i for i, s in enumerate(sem_scores) if s >= min_similarity],
            key=lambda i: (-sem_scores[i], rows[i]["chunk_id"]),
        )

        rrf_scores: Dict[int, float] = {}
        for rank, idx in enumerate(kw_rank_order, 1):
            rrf_scores[idx] = rrf_scores.get(idx, 0.0) + self.keyword_weight * (1.0 / (self.rrf_k + rank))
        for rank, idx in enumerate(sem_rank_order, 1):
            rrf_scores[idx] = rrf_scores.get(idx, 0.0) + self.semantic_weight * (1.0 / (self.rrf_k + rank))

        if not rrf_scores:
            return {
                "mode": mode,
                "fallback_used": fallback_used,
                "results": [],
                "diagnostics": {
                    "candidate_count": len(rows),
                    "semantic_hits": len(sem_rank_order),
                    "keyword_hits": len(kw_rank_order),
                    "returned_count": 0,
                    "min_similarity": min_similarity,
                },
            }

        # 4. Phrase-, heading-, and overlap-aware reranking
        q_lower = clean_query.lower()
        q_term_set = set(q_tokens)
        ranked: List[Tuple[float, str, Dict[str, Any]]] = []
        for idx, rrf in rrf_scores.items():
            r = rows[idx]
            content = r["content"]
            content_lower = content.lower()
            heading_lower = (r.get("section") or "").lower()
            title_lower = (r.get("title") or "").lower()

            doc_term_set = set(docs_tokens[idx])
            overlap = len(q_term_set & doc_term_set) / max(1, len(q_term_set))
            phrase_bonus = 0.20 if (len(q_lower) >= 4 and q_lower in content_lower) else 0.0
            heading_bonus = 0.15 if (q_term_set and any(t in heading_lower or t in title_lower for t in q_term_set)) else 0.0

            rerank_score = round(
                (rrf * 10.0) * 0.45 + sem_scores[idx] * 0.30 + overlap * 0.25 + phrase_bonus + heading_bonus,
                6,
            )
            snippet = content[:360] + ("..." if len(content) > 360 else "")
            item = {
                "source_kind": "document",
                "document_id": r["document_id"],
                "title": r["title"],
                "file_type": r["file_type"],
                "chunk_id": r["chunk_id"],
                "chunk_index": r["chunk_index"],
                "section": r.get("section"),
                "char_start": r["char_start"],
                "char_end": r["char_end"],
                "snippet": snippet,
                "content": content,
                "semantic_score": round(sem_scores[idx], 6),
                "keyword_score": round(bm25_list[idx], 6),
                "rrf_score": round(rrf, 6),
                "rerank_score": rerank_score,
            }
            ranked.append((rerank_score, r["chunk_id"], item))

        ranked.sort(key=lambda t: (-t[0], t[1]))
        final_results = [t[2] for t in ranked[: max(1, min(50, int(limit)))]]

        # Sanitized observability — never log document text or query content
        logger.info(
            "knowledge_retrieval_completed",
            mode=mode,
            candidate_count=len(rows),
            semantic_hits=len(sem_rank_order),
            keyword_hits=len(kw_rank_order),
            returned_count=len(final_results),
            fallback_used=fallback_used,
        )
        return {
            "mode": mode,
            "fallback_used": fallback_used,
            "results": final_results,
            "diagnostics": {
                "candidate_count": len(rows),
                "semantic_hits": len(sem_rank_order),
                "keyword_hits": len(kw_rank_order),
                "returned_count": len(final_results),
                "min_similarity": min_similarity,
            },
        }


def verify_and_sanitize_document_citations(
    answer_text: str,
    retrieved_chunks: Iterable[Dict[str, Any]],
) -> Dict[str, Any]:
    """Sanitizes [source:<id>] tags strictly against verified retrieved document chunk IDs.

    Never fabricates citations for passages that were not actually retrieved.
    """
    by_chunk_id: Dict[str, Dict[str, Any]] = {}
    for ch in retrieved_chunks:
        cid = str(ch.get("chunk_id") or "").strip()
        if cid:
            by_chunk_id[cid] = ch

    sanitized_text = sanitize_source_citations(answer_text, by_chunk_id.keys())
    cited_ids = re.findall(r"\[source:([^\]]+)\]", sanitized_text, flags=re.IGNORECASE)
    verified_citations: List[Dict[str, Any]] = []
    seen = set()
    for cid in cited_ids:
        clean_id = cid.strip()
        if clean_id in by_chunk_id and clean_id not in seen:
            seen.add(clean_id)
            ch = by_chunk_id[clean_id]
            verified_citations.append(
                {
                    "source_kind": "document",
                    "chunk_id": clean_id,
                    "document_id": ch.get("document_id"),
                    "title": ch.get("title"),
                    "section": ch.get("section"),
                    "chunk_index": ch.get("chunk_index"),
                    "char_start": ch.get("char_start"),
                    "char_end": ch.get("char_end"),
                    "snippet": ch.get("snippet"),
                }
            )

    return {
        "sanitized_text": sanitized_text,
        "verified_citations": verified_citations,
        "citation_count": len(verified_citations),
    }
