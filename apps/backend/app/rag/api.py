"""RAG & Knowledge REST API Endpoints Module (V1.6.8).

Provides OpenAPI-compliant endpoints for:
- Authenticated, owner-scoped local document ingestion, listing, inspection, deletion, and hybrid search
- Grounded RAG queries, candidate retrieval, context assembly, statistics, and health diagnostics
Strictly separates document knowledge (data/nova_knowledge.db) from personal conversation memory.
"""

import base64
from typing import Any, Dict, List, Optional
from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field

from app.identity.infrastructure.rbac import PermissionChecker
from app.rag.context_builder import ContextBuilder
from app.rag.document_store import KnowledgeDocumentStore
from app.rag.engine import HybridRAGEngine
from app.rag.hybrid_knowledge import (
    DEFAULT_KNOWLEDGE_MIN_SIMILARITY,
    HybridKnowledgeRetriever,
    verify_and_sanitize_document_citations,
)
from app.rag.ingestion import DocumentIngestionError, ingest_document
from app.rag.retriever import HybridRAGRetriever
from app.vector_memory.runtime import get_shared_embedding_provider

router = APIRouter(prefix="/rag", tags=["Enterprise Hybrid RAG"])

_SHARED_KNOWLEDGE_STORE: Optional[KnowledgeDocumentStore] = None


def get_shared_knowledge_store() -> KnowledgeDocumentStore:
    global _SHARED_KNOWLEDGE_STORE
    if _SHARED_KNOWLEDGE_STORE is None:
        _SHARED_KNOWLEDGE_STORE = KnowledgeDocumentStore()
    return _SHARED_KNOWLEDGE_STORE


def _require_owner_user_id(claims: dict) -> str:
    user_id = claims.get("user_id")
    if not user_id or not str(user_id).strip():
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authenticated user identity missing.",
        )
    return str(user_id).strip()


def _sanitize_doc_response(doc: Dict[str, Any]) -> Dict[str, Any]:
    """Returns public document metadata without exposing internal filesystem paths."""
    return {
        "id": doc["id"],
        "source_kind": "document",
        "source_key": doc["source_key"],
        "title": doc["title"],
        "file_type": doc["file_type"],
        "workspace": doc["workspace"],
        "project": doc.get("project"),
        "content_hash": doc["content_hash"],
        "char_count": doc["char_count"],
        "chunk_count": doc["chunk_count"],
        "embedding_model": doc["embedding_model"],
        "embedding_dimension": doc["embedding_dimension"],
        "status": doc["status"],
        "created_at": doc["created_at"],
        "updated_at": doc["updated_at"],
    }


class RAGQueryRequest(BaseModel):
    query: str = Field(min_length=1, description="User query text")
    workspace: str = Field(default="Nova", description="Target workspace partition")
    project: Optional[str] = Field(default=None, description="Optional active project filter")
    conversation_id: str = Field(default="default", description="Conversation thread ID")
    conversation_history: Optional[List[Dict[str, Any]]] = Field(default_factory=list)
    user_preferences: Optional[Dict[str, Any]] = Field(default_factory=dict)


class RAGRetrieveRequest(BaseModel):
    query: str = Field(min_length=1)
    workspace: Optional[str] = Field(default="Nova")
    project: Optional[str] = Field(default=None)


class RAGContextRequest(BaseModel):
    query: str = Field(min_length=1)
    workspace: str = Field(default="Nova")
    project: Optional[str] = Field(default=None)


class DocumentIngestRequest(BaseModel):
    filename: str = Field(min_length=1, max_length=255)
    content_text: Optional[str] = Field(default=None, description="Plain text content for TXT/Markdown documents")
    content_base64: Optional[str] = Field(default=None, description="Base64-encoded bytes for DOCX/PDF/binary documents")
    title: Optional[str] = Field(default=None, max_length=255)
    source_key: Optional[str] = Field(default=None, max_length=255)
    workspace: str = Field(default="Nova", max_length=128)
    project: Optional[str] = Field(default=None, max_length=128)
    chunk_size: int = Field(default=600, ge=100, le=4000)
    chunk_overlap: int = Field(default=100, ge=0, le=1000)


class DocumentSearchRequest(BaseModel):
    query: str = Field(min_length=1)
    workspace: Optional[str] = Field(default="Nova")
    project: Optional[str] = Field(default=None)
    limit: int = Field(default=5, ge=1, le=50)
    min_similarity: float = Field(default=DEFAULT_KNOWLEDGE_MIN_SIMILARITY, ge=0.0, le=1.0)


@router.post("/documents/ingest", status_code=status.HTTP_201_CREATED)
async def ingest_knowledge_document(
    request: DocumentIngestRequest,
    claims: dict = Depends(PermissionChecker("rag:query")),
) -> Any:
    """Ingests a local TXT, Markdown, DOCX (or PDF if pypdf is installed) into the owner's isolated knowledge store."""
    owner_user_id = _require_owner_user_id(claims)
    if request.content_base64 is not None:
        try:
            raw_bytes = base64.b64decode(request.content_base64, validate=True)
        except Exception:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail={"code": "INVALID_BASE64", "message": "content_base64 is not valid base64 data."},
            )
    elif request.content_text is not None:
        raw_bytes = request.content_text.encode("utf-8")
    else:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail={"code": "EMPTY_PAYLOAD", "message": "Provide either content_text or content_base64."},
        )

    store = get_shared_knowledge_store()
    provider = get_shared_embedding_provider()
    try:
        out = await ingest_document(
            store=store,
            embedding_provider=provider,
            owner_user_id=owner_user_id,
            filename=request.filename,
            raw_bytes=raw_bytes,
            title=request.title,
            source_key=request.source_key,
            workspace=request.workspace,
            project=request.project,
            chunk_size=request.chunk_size,
            chunk_overlap=request.chunk_overlap,
        )
    except DocumentIngestionError as exc:
        http_status = (
            status.HTTP_503_SERVICE_UNAVAILABLE
            if exc.code == "EMBEDDING_FAILED"
            else status.HTTP_422_UNPROCESSABLE_ENTITY
        )
        raise HTTPException(
            status_code=http_status,
            detail={"code": exc.code, "message": exc.message},
        )
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail={"code": "VALIDATION_ERROR", "message": str(exc)},
        )

    return {
        "status": out["status"],
        "chunks_indexed": out["chunks_indexed"],
        "document": _sanitize_doc_response(out["document"]),
    }


@router.get("/documents", status_code=status.HTTP_200_OK)
async def list_knowledge_documents(
    workspace: Optional[str] = Query(default=None),
    project: Optional[str] = Query(default=None),
    limit: int = Query(default=100, ge=1, le=500),
    claims: dict = Depends(PermissionChecker("rag:read")),
) -> Any:
    """Lists knowledge documents owned by the authenticated user."""
    owner_user_id = _require_owner_user_id(claims)
    store = get_shared_knowledge_store()
    docs = store.list_documents(
        owner_user_id=owner_user_id,
        workspace=workspace,
        project=project,
        limit=limit,
    )
    return {"documents": [_sanitize_doc_response(d) for d in docs], "total": len(docs)}


@router.get("/documents/{doc_id}", status_code=status.HTTP_200_OK)
async def get_knowledge_document(
    doc_id: str,
    claims: dict = Depends(PermissionChecker("rag:read")),
) -> Any:
    """Retrieves metadata and chunk provenance for a document owned by the authenticated user."""
    owner_user_id = _require_owner_user_id(claims)
    store = get_shared_knowledge_store()
    doc = store.get_document(doc_id, owner_user_id=owner_user_id)
    if not doc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Document '{doc_id}' not found.")
    chunks = store.get_document_chunks(doc_id, owner_user_id=owner_user_id)
    return {"document": _sanitize_doc_response(doc), "chunks": chunks}


@router.delete("/documents/{doc_id}", status_code=status.HTTP_200_OK)
async def delete_knowledge_document(
    doc_id: str,
    claims: dict = Depends(PermissionChecker("rag:query")),
) -> Any:
    """Safely deletes a document and cascades removal of all its chunks and vectors."""
    owner_user_id = _require_owner_user_id(claims)
    store = get_shared_knowledge_store()
    deleted = store.delete_document(doc_id, owner_user_id=owner_user_id)
    if not deleted:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Document '{doc_id}' not found.")
    return {"deleted": True, "document_id": doc_id}


@router.post("/documents/search", status_code=status.HTTP_200_OK)
async def search_knowledge_documents(
    request: DocumentSearchRequest,
    claims: dict = Depends(PermissionChecker("rag:read")),
) -> Any:
    """Owner-scoped hybrid semantic + BM25 knowledge search with verified provenance."""
    owner_user_id = _require_owner_user_id(claims)
    store = get_shared_knowledge_store()
    retriever = HybridKnowledgeRetriever(
        store=store,
        embedding_provider=get_shared_embedding_provider(),
    )
    return await retriever.search(
        query=request.query,
        owner_user_id=owner_user_id,
        workspace=request.workspace,
        project=request.project,
        limit=request.limit,
        min_similarity=request.min_similarity,
    )


@router.post("/query", status_code=status.HTTP_200_OK)
async def execute_rag_query(
    request: RAGQueryRequest,
    claims: dict = Depends(PermissionChecker("rag:query")),
) -> Any:
    """Executes grounded Hybrid RAG query scoped strictly to the authenticated owner."""
    owner_user_id = _require_owner_user_id(claims)
    engine = HybridRAGEngine()
    out = await engine.execute_grounded_query(
        query=request.query,
        workspace=request.workspace,
        project=request.project,
        conversation_id=request.conversation_id,
        conversation_history=request.conversation_history,
        user_preferences=request.user_preferences,
    )
    # Also attach verified knowledge document provenance strictly for this owner
    store = get_shared_knowledge_store()
    k_retriever = HybridKnowledgeRetriever(store=store, embedding_provider=get_shared_embedding_provider())
    k_res = await k_retriever.search(
        query=request.query,
        owner_user_id=owner_user_id,
        workspace=request.workspace,
        project=request.project,
        limit=5,
    )
    verified = verify_and_sanitize_document_citations(out.get("response", ""), k_res["results"])
    out["response"] = verified["sanitized_text"]
    out["knowledge_sources"] = k_res["results"]
    out["verified_document_citations"] = verified["verified_citations"]
    out["knowledge_diagnostics"] = k_res["diagnostics"]
    return out


@router.post("/retrieve", status_code=status.HTTP_200_OK)
async def retrieve_candidates(
    request: RAGRetrieveRequest,
    claims: dict = Depends(PermissionChecker("rag:read")),
) -> Any:
    """Retrieves top reranked hybrid knowledge candidates strictly for the authenticated owner."""
    owner_user_id = _require_owner_user_id(claims)
    store = get_shared_knowledge_store()
    k_retriever = HybridKnowledgeRetriever(store=store, embedding_provider=get_shared_embedding_provider())
    return await k_retriever.search(
        query=request.query,
        owner_user_id=owner_user_id,
        workspace=request.workspace,
        project=request.project,
    )


@router.post("/context", status_code=status.HTTP_200_OK)
async def assemble_context(
    request: RAGContextRequest,
    claims: dict = Depends(PermissionChecker("rag:read")),
) -> Any:
    """Assembles structured LLM context package scoped strictly to the authenticated owner."""
    owner_user_id = _require_owner_user_id(claims)
    store = get_shared_knowledge_store()
    k_retriever = HybridKnowledgeRetriever(store=store, embedding_provider=get_shared_embedding_provider())
    k_res = await k_retriever.search(
        query=request.query,
        owner_user_id=owner_user_id,
        workspace=request.workspace,
        project=request.project,
    )
    builder = ContextBuilder()
    return builder.build_context_package(
        retrieved_chunks=k_res["results"],
        workspace=request.workspace,
        project=request.project,
    )


@router.get("/statistics", status_code=status.HTTP_200_OK)
async def get_rag_statistics(
    claims: dict = Depends(PermissionChecker("rag:read")),
) -> Any:
    """Returns RAG platform statistics telemetry."""
    _require_owner_user_id(claims)
    engine = HybridRAGEngine()
    return engine.stats_tracker.get_statistics()


@router.get("/health", status_code=status.HTTP_200_OK)
async def get_rag_health(
    claims: dict = Depends(PermissionChecker("rag:read")),
) -> Any:
    """Runs RAG pipeline diagnostic health checks including isolated knowledge DB integrity."""
    _require_owner_user_id(claims)
    engine = HybridRAGEngine()
    base_health = engine.health_checker.run_health_checks()
    store = get_shared_knowledge_store()
    integrity = store.check_integrity()
    return {**base_health, "knowledge_store": integrity}
