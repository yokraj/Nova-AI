"""Embedding Manager coordinates local neural text embedding generation and caching.

Uses Ollama (e.g. nomic-embed-text, 768d) as primary embedding provider with isolated
ONNX fastembed runtime (.venv-stt) fallback when a dimension-compatible locally cached
model exists. Preserves pipeline dimensionality strictly and fails closed on mismatch.
"""

from typing import List, Dict, Optional, Tuple
import asyncio
import json
import os
import subprocess
import sys
import tempfile
import time
import httpx
import structlog

from app.ai.memory.embedding_provider import IEmbeddingProvider
from app.ai.memory.exceptions import EmbeddingError

logger = structlog.get_logger("embedding_manager")

_FASTEMBED_768D_CANDIDATES: Tuple[Tuple[str, str], ...] = (
    ("nomic-ai/nomic-embed-text-v1.5-Q", "models--nomic-ai--nomic-embed-text-v1.5"),
    ("nomic-ai/nomic-embed-text-v1.5", "models--nomic-ai--nomic-embed-text-v1.5"),
    ("BAAI/bge-base-en-v1.5", "models--qdrant--bge-base-en-v1.5-onnx-q"),
    ("BAAI/bge-base-en", "models--qdrant--bge-base-en-onnx-q"),
    ("thenlper/gte-base", "models--thenlper--gte-base"),
)

_FASTEMBED_384D_CANDIDATES: Tuple[Tuple[str, str], ...] = (
    ("BAAI/bge-small-en-v1.5", "models--qdrant--bge-small-en-v1.5-onnx-q"),
    ("BAAI/bge-small-en", "models--qdrant--bge-small-en-onnx-q"),
    ("sentence-transformers/all-MiniLM-L6-v2", "models--qdrant--all-MiniLM-L6-v2-onnx"),
)


def _infer_default_dimension(model_name: str) -> int:
    lower = (model_name or "").lower()
    if "nomic" in lower or "bge-base" in lower or "e5-base" in lower or "gte-base" in lower or "768" in lower:
        return 768
    return 384


def _read_timeout_env(env_names: tuple[str, ...], default: float) -> float:
    for name in env_names:
        raw = os.getenv(name)
        if raw:
            try:
                val = float(raw)
                if val > 0:
                    return val
            except ValueError:
                continue
    return default


def _fastembed_cache_roots() -> List[str]:
    roots = []
    env_cache = os.getenv("FASTEMBED_CACHE_PATH")
    if env_cache:
        roots.append(env_cache)
    roots.append(os.path.join(tempfile.gettempdir(), "fastembed_cache"))
    roots.append(os.path.expanduser(os.path.join("~", ".cache", "fastembed")))
    roots.append(os.path.expanduser(os.path.join("~", ".cache", "huggingface", "hub")))
    return [r for r in roots if r and os.path.isdir(r)]


def _is_hf_model_cached(folder_name: str) -> bool:
    target_lower = folder_name.lower()
    for root in _fastembed_cache_roots():
        try:
            for entry in os.listdir(root):
                if entry.lower() == target_lower:
                    snap_root = os.path.join(root, entry, "snapshots")
                    if not os.path.isdir(snap_root):
                        continue
                    for rev in os.listdir(snap_root):
                        rev_dir = os.path.join(snap_root, rev)
                        if os.path.isdir(rev_dir) and any(os.scandir(rev_dir)):
                            return True
        except OSError:
            continue
    return False


class EmbeddingManager(IEmbeddingProvider):
    """Generates local neural text embeddings via Ollama primary and dimension-safe FastEmbed fallback."""

    def __init__(
        self,
        model_name: str = "BAAI/bge-small-en-v1.5",
        host: Optional[str] = None,
        venv_python: Optional[str] = None,
        ollama_timeout_seconds: Optional[float] = None,
        worker_timeout_seconds: Optional[float] = None,
        expected_dimension: Optional[int] = None,
    ) -> None:
        self.model_name = model_name
        resolved_host = host or os.getenv("OLLAMA_HOST") or "http://127.0.0.1:11434"
        self.host = resolved_host.rstrip("/")
        self.cache: Dict[str, List[float]] = {}
        self.expected_dimension = (
            int(expected_dimension)
            if expected_dimension and expected_dimension > 0
            else _infer_default_dimension(model_name)
        )

        self.ollama_timeout_seconds = (
            float(ollama_timeout_seconds)
            if ollama_timeout_seconds and ollama_timeout_seconds > 0
            else _read_timeout_env(("NOVA_OLLAMA_EMBED_TIMEOUT", "OLLAMA_EMBED_TIMEOUT"), 10.0)
        )
        self.worker_timeout_seconds = (
            float(worker_timeout_seconds)
            if worker_timeout_seconds and worker_timeout_seconds > 0
            else _read_timeout_env(("NOVA_EMBED_WORKER_TIMEOUT",), 30.0)
        )

        base_dir = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
        if venv_python is not None:
            self.venv_python = venv_python
        else:
            rel_py = (
                os.path.join(".venv-stt", "Scripts", "python.exe")
                if sys.platform == "win32"
                else os.path.join(".venv-stt", "bin", "python")
            )
            stt_python = os.path.join(base_dir, rel_py)
            self.venv_python = stt_python if os.path.exists(stt_python) else sys.executable

        self.worker_script = os.path.join(base_dir, "app", "ai", "memory", "isolated_embedding_worker.py")

        # Retained for state visibility; never latched permanently on .venv import differences.
        self._worker_failed = False
        self._ollama_failed = False
        self._ollama_cooldown_until = 0.0
        self._ollama_cooldown_seconds = 10.0

    def _validate_vector_dimension(self, vector: List[float], provider_label: str) -> List[float]:
        """Validates returned vector length matches configured pipeline dimensionality."""
        if not isinstance(vector, list) or not vector:
            raise EmbeddingError(f"{provider_label} returned an empty embedding vector.")
        if len(vector) != self.expected_dimension:
            raise EmbeddingError(
                f"Embedding dimension mismatch from {provider_label}: received {len(vector)}d, "
                f"expected {self.expected_dimension}d for configured model '{self.model_name}'."
            )
        return [float(x) for x in vector]

    def _resolve_worker_model(self) -> str:
        """Selects a locally cached FastEmbed model matching self.expected_dimension without downloading."""
        if self.expected_dimension == 768:
            candidates = _FASTEMBED_768D_CANDIDATES
        elif self.expected_dimension == 384:
            candidates = _FASTEMBED_384D_CANDIDATES
        else:
            raise EmbeddingError(
                f"No FastEmbed fallback candidate configured for {self.expected_dimension}d pipeline '{self.model_name}'."
            )

        # Prefer an exact configured HF model match if cached
        ordered = sorted(
            candidates,
            key=lambda item: 0 if item[0].lower() == (self.model_name or "").lower() else 1,
        )
        for model_id, cache_folder in ordered:
            if _is_hf_model_cached(cache_folder):
                return model_id

        raise EmbeddingError(
            f"No locally cached {self.expected_dimension}d FastEmbed fallback model found for '{self.model_name}'. "
            f"Refusing incompatible dimension fallback."
        )

    def _embed_via_worker(self, text: str) -> List[float]:
        """Invokes isolated fastembed ONNX worker script inside .venv-stt to generate a neural vector."""
        if not self.venv_python or not os.path.exists(self.venv_python):
            raise EmbeddingError(f"Isolated embedding Python environment not found at '{self.venv_python}'.")
        if not os.path.exists(self.worker_script):
            raise EmbeddingError(f"Isolated embedding worker script not found at '{self.worker_script}'.")

        worker_model = self._resolve_worker_model()
        batch_tmp_path: Optional[str] = None
        try:
            use_batch_file = len(text) > 2000 or "\n" in text or "\r" in text
            if use_batch_file:
                with tempfile.NamedTemporaryFile("w", suffix=".json", encoding="utf-8", delete=False) as tf:
                    json.dump([text], tf)
                    batch_tmp_path = tf.name
                cmd = [
                    self.venv_python,
                    self.worker_script,
                    "--batch_file",
                    batch_tmp_path,
                    "--model",
                    worker_model,
                    "--expected_dim",
                    str(self.expected_dimension),
                    "--local_files_only",
                ]
            else:
                cmd = [
                    self.venv_python,
                    self.worker_script,
                    f"--text={text}",
                    "--model",
                    worker_model,
                    "--expected_dim",
                    str(self.expected_dimension),
                    "--local_files_only",
                ]

            try:
                proc = subprocess.run(
                    cmd,
                    shell=False,
                    capture_output=True,
                    text=True,
                    timeout=self.worker_timeout_seconds,
                )
            except subprocess.TimeoutExpired as exc:
                raise EmbeddingError(
                    f"Isolated embedding worker timed out after {self.worker_timeout_seconds}s."
                ) from exc
            except OSError as exc:
                raise EmbeddingError(
                    f"Failed to launch isolated embedding worker '{self.venv_python}': {exc}"
                ) from exc

            if proc.returncode != 0:
                err_msg = (proc.stderr or "").strip() or (proc.stdout or "").strip() or f"exit code {proc.returncode}"
                raise EmbeddingError(f"Embedding worker failed: {err_msg}")

            stdout_text = (proc.stdout or "").strip()
            json_line = None
            for line in reversed(stdout_text.splitlines()):
                candidate = line.strip()
                if candidate.startswith("{") and candidate.endswith("}"):
                    json_line = candidate
                    break

            if not json_line:
                raise EmbeddingError(f"Invalid worker stdout: {stdout_text}")

            try:
                data = json.loads(json_line)
            except json.JSONDecodeError as exc:
                raise EmbeddingError(f"Malformed JSON from embedding worker: {exc}") from exc

            if data.get("error"):
                raise EmbeddingError(f"Worker embedding generation error: {data['error']}")

            vec = data.get("embedding")
            if vec is None and isinstance(data.get("embeddings"), list) and data["embeddings"]:
                vec = data["embeddings"][0]

            return self._validate_vector_dimension(vec, f"FastEmbed({worker_model})")
        finally:
            if batch_tmp_path and os.path.exists(batch_tmp_path):
                try:
                    os.remove(batch_tmp_path)
                except OSError:
                    pass

    async def _embed_via_ollama(self, text: str) -> List[float]:
        """Generates embedding vector via local Ollama /api/embeddings endpoint."""
        now = time.monotonic()
        if now < self._ollama_cooldown_until:
            raise EmbeddingError("Ollama embedding endpoint is in brief recovery cooldown after recent connection failure.")

        connect_timeout = min(2.0, self.ollama_timeout_seconds)
        timeout = httpx.Timeout(self.ollama_timeout_seconds, connect=connect_timeout)
        try:
            async with httpx.AsyncClient(timeout=timeout) as client:
                response = await client.post(
                    f"{self.host}/api/embeddings",
                    json={"model": self.model_name, "prompt": text},
                )
            if response.status_code != 200:
                detail = response.text.strip()[:200] if response.text else response.reason_phrase
                raise EmbeddingError(
                    f"Ollama embedding request failed with HTTP {response.status_code}: {detail}"
                )
            payload = response.json()
            vector = self._validate_vector_dimension(payload.get("embedding"), f"Ollama({self.model_name})")
            self._ollama_cooldown_until = 0.0
            return vector
        except EmbeddingError:
            raise
        except (httpx.ConnectError, httpx.TimeoutException) as exc:
            self._ollama_cooldown_until = time.monotonic() + self._ollama_cooldown_seconds
            raise EmbeddingError(f"Ollama embedding endpoint unreachable or timed out: {exc}") from exc
        except Exception as exc:
            raise EmbeddingError(f"Ollama embedding request error: {exc}") from exc

    async def embed_text(self, text: str) -> List[float]:
        """Generates dimension-verified local embedding vector via Ollama or cached FastEmbed fallback."""
        if not text or not text.strip():
            raise EmbeddingError("Text input for embedding generation cannot be empty.")

        if text in self.cache:
            cached = self.cache[text]
            if self.validate_dimensions(cached):
                return cached
            self.cache.pop(text, None)

        ollama_err: Optional[Exception] = None
        try:
            vector = self._validate_vector_dimension(
                await self._embed_via_ollama(text),
                f"Ollama({self.model_name})",
            )
            self.cache[text] = vector
            return vector
        except Exception as exc:
            ollama_err = exc
            logger.debug("Primary Ollama embedding unavailable, trying isolated FastEmbed worker", error=str(exc))

        try:
            vector = self._validate_vector_dimension(
                await asyncio.to_thread(self._embed_via_worker, text),
                "FastEmbed worker",
            )
            self.cache[text] = vector
            return vector
        except Exception as worker_err:
            logger.warning(
                "All local embedding providers failed",
                ollama_error=str(ollama_err),
                worker_error=str(worker_err),
            )
            raise EmbeddingError(
                f"Local embedding generation failed. Ollama: {ollama_err}; FastEmbed worker: {worker_err}"
            ) from worker_err

    async def embed_batch(self, texts: List[str]) -> List[List[float]]:
        """Generates embedding vectors for multiple texts in batch."""
        if not texts:
            raise EmbeddingError("Batch text list cannot be empty.")
        vectors = []
        for text in texts:
            vec = await self.embed_text(text)
            vectors.append(vec)
        return vectors

    def validate_dimensions(self, vector: List[float]) -> bool:
        """Confirms embedding dimensions align with expectations."""
        return len(vector) == self.expected_dimension
