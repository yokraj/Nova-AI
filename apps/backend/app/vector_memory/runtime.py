"""Shared runtime factories for persistent vector memory and local embeddings.

Ensures FastAPI memory routes and InferenceService share a single
PersistentSQLiteVectorStore and OllamaNeuralEmbeddingProvider instance.
"""

import os
from typing import Optional

from app.vector_memory.embedding_models import OllamaNeuralEmbeddingProvider
from app.vector_memory.sqlite_vector_store import PersistentSQLiteVectorStore

_SHARED_VECTOR_STORE: Optional[PersistentSQLiteVectorStore] = None
_SHARED_EMBEDDING_PROVIDER: Optional[OllamaNeuralEmbeddingProvider] = None

DEFAULT_EMBEDDING_MODEL = os.getenv("NOVA_EMBEDDING_MODEL", "nomic-embed-text:latest")
DEFAULT_EMBEDDING_DIM = int(os.getenv("NOVA_EMBEDDING_DIMENSION", "768"))
DEFAULT_OLLAMA_BASE_URL = os.getenv("OLLAMA_BASE_URL", "http://127.0.0.1:11434")
DEFAULT_EMBEDDING_TIMEOUT_S = float(os.getenv("NOVA_EMBEDDING_TIMEOUT_SECONDS", "30.0"))


def get_shared_vector_store() -> PersistentSQLiteVectorStore:
    """Returns the shared persistent SQLite vector store instance."""
    global _SHARED_VECTOR_STORE
    if _SHARED_VECTOR_STORE is None:
        _SHARED_VECTOR_STORE = PersistentSQLiteVectorStore()
    return _SHARED_VECTOR_STORE


def get_shared_embedding_provider() -> OllamaNeuralEmbeddingProvider:
    """Returns the shared local Ollama neural embedding provider instance."""
    global _SHARED_EMBEDDING_PROVIDER
    if _SHARED_EMBEDDING_PROVIDER is None:
        _SHARED_EMBEDDING_PROVIDER = OllamaNeuralEmbeddingProvider(
            model_name=DEFAULT_EMBEDDING_MODEL,
            dimension=DEFAULT_EMBEDDING_DIM,
            base_url=DEFAULT_OLLAMA_BASE_URL,
            timeout_seconds=DEFAULT_EMBEDDING_TIMEOUT_S,
        )
    return _SHARED_EMBEDDING_PROVIDER
