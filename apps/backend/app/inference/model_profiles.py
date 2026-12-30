"""Task-specific local inference profiles and bounded runtime metrics for Nova AI V1.6.6.

Tuned for local-first Windows hardware (RTX 3050 6GB VRAM, 16GB RAM) with zero cloud calls.
"""

from collections import deque
from dataclasses import asdict, dataclass
import threading
import time
from typing import Any, Deque, Dict, List, Optional
import httpx


@dataclass(frozen=True)
class InferenceProfile:
    """Bounded generation profile for a task category on local 6GB VRAM hardware."""

    name: str
    temperature: float
    num_predict: int
    num_ctx: int
    keep_alive: str = "15m"

    def to_ollama_options(self, max_tokens_override: Optional[int] = None) -> Dict[str, Any]:
        return {
            "temperature": self.temperature,
            "num_predict": int(max_tokens_override) if max_tokens_override and max_tokens_override > 0 else self.num_predict,
            "num_ctx": self.num_ctx,
        }


TASK_PROFILES: Dict[str, InferenceProfile] = {
    "chat": InferenceProfile(name="chat", temperature=0.3, num_predict=512, num_ctx=4096),
    "code": InferenceProfile(name="code", temperature=0.1, num_predict=1024, num_ctx=4096),
    "reasoning": InferenceProfile(name="reasoning", temperature=0.2, num_predict=768, num_ctx=4096),
    "summary": InferenceProfile(name="summary", temperature=0.2, num_predict=384, num_ctx=4096),
    "extraction": InferenceProfile(name="extraction", temperature=0.0, num_predict=384, num_ctx=4096),
}


def get_inference_profile(task_category: Optional[str]) -> InferenceProfile:
    """Maps a task category name to a safe local inference profile (defaults to 'chat')."""
    key = (task_category or "").strip().lower()
    if key in TASK_PROFILES:
        return TASK_PROFILES[key]
    if any(k in key for k in ("code", "program", "debug", "sql")):
        return TASK_PROFILES["code"]
    if any(k in key for k in ("reason", "math", "logic", "plan")):
        return TASK_PROFILES["reasoning"]
    if any(k in key for k in ("summar", "brief", "digest")):
        return TASK_PROFILES["summary"]
    if any(k in key for k in ("extract", "json", "classif")):
        return TASK_PROFILES["extraction"]
    return TASK_PROFILES["chat"]


def list_inference_profiles() -> List[Dict[str, Any]]:
    return [asdict(p) for p in TASK_PROFILES.values()]


class RuntimeMetricsCollector:
    """Thread-safe bounded ring buffer capturing TTFT, tok/s, latency, VRAM, and RAM samples."""

    def __init__(self, maxlen: int = 100) -> None:
        self._lock = threading.Lock()
        self._samples: Deque[Dict[str, Any]] = deque(maxlen=max(10, maxlen))

    def record(
        self,
        model: str,
        latency_ms: float,
        ttft_ms: Optional[float] = None,
        tokens_per_sec: Optional[float] = None,
        vram_used_mb: Optional[int] = None,
        vram_free_mb: Optional[int] = None,
        ram_available_mb: Optional[int] = None,
        status: str = "ok",
    ) -> None:
        sample: Dict[str, Any] = {
            "ts": round(time.time(), 3),
            "model": model,
            "latency_ms": round(float(latency_ms), 2),
            "ttft_ms": round(float(ttft_ms), 2) if ttft_ms is not None else None,
            "tokens_per_sec": round(float(tokens_per_sec), 2) if tokens_per_sec is not None else None,
            "vram_used_mb": vram_used_mb,
            "vram_free_mb": vram_free_mb,
            "ram_available_mb": ram_available_mb,
            "status": status,
        }
        with self._lock:
            self._samples.append(sample)

    def summary(self) -> Dict[str, Any]:
        with self._lock:
            items = list(self._samples)
        if not items:
            return {
                "sample_count": 0,
                "avg_latency_ms": None,
                "avg_ttft_ms": None,
                "avg_tokens_per_sec": None,
                "latest": None,
            }
        latencies = [x["latency_ms"] for x in items if x.get("latency_ms") is not None]
        ttfts = [x["ttft_ms"] for x in items if x.get("ttft_ms") is not None]
        tps = [x["tokens_per_sec"] for x in items if x.get("tokens_per_sec") is not None]
        return {
            "sample_count": len(items),
            "avg_latency_ms": round(sum(latencies) / len(latencies), 2) if latencies else None,
            "avg_ttft_ms": round(sum(ttfts) / len(ttfts), 2) if ttfts else None,
            "avg_tokens_per_sec": round(sum(tps) / len(tps), 2) if tps else None,
            "latest": items[-1],
        }


runtime_metrics = RuntimeMetricsCollector()


async def query_ollama_installed_models(
    base_url: str = "http://127.0.0.1:11434",
    timeout_seconds: float = 3.0,
) -> Dict[str, Any]:
    """Queries live Ollama /api/tags with bounded timeout and honest offline status."""
    url = f"{base_url.rstrip('/')}/api/tags"
    try:
        async with httpx.AsyncClient(timeout=timeout_seconds) as client:
            resp = await client.get(url)
            resp.raise_for_status()
            raw = resp.json().get("models", []) or []
        models = [
            {
                "name": str(m.get("name", "")),
                "size_mb": round((m.get("size", 0) or 0) / 1e6, 1),
                "parameter_size": (m.get("details") or {}).get("parameter_size"),
                "quantization": (m.get("details") or {}).get("quantization_level"),
                "explicit_only": str(m.get("name", "")).lower().startswith("qwen3:4b"),
                "is_default": str(m.get("name", "")).lower() == "qwen3:8b",
            }
            for m in raw
            if m.get("name")
        ]
        return {"reachable": True, "models": models, "error": None}
    except Exception as exc:
        return {"reachable": False, "models": [], "error": type(exc).__name__}


async def query_ollama_resident_models(
    base_url: str = "http://127.0.0.1:11434",
    timeout_seconds: float = 3.0,
) -> Dict[str, Any]:
    """Queries live Ollama /api/ps for currently loaded VRAM/RAM models."""
    url = f"{base_url.rstrip('/')}/api/ps"
    try:
        async with httpx.AsyncClient(timeout=timeout_seconds) as client:
            resp = await client.get(url)
            resp.raise_for_status()
            raw = resp.json().get("models", []) or []
        resident = [
            {
                "name": str(m.get("name", "")),
                "size_mb": round((m.get("size", 0) or 0) / 1e6, 1),
                "size_vram_mb": round((m.get("size_vram", 0) or 0) / 1e6, 1),
                "context_length": m.get("context_length"),
                "expires_at": m.get("expires_at"),
            }
            for m in raw
            if m.get("name")
        ]
        return {"reachable": True, "models": resident, "error": None}
    except Exception as exc:
        return {"reachable": False, "models": [], "error": type(exc).__name__}
