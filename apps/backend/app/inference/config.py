"""Inference Gateway Configuration Module.

Defines Pydantic settings for default local providers (Ollama, llama.cpp, vLLM, LM Studio),
hardware-accurate RTX 3050 6GB GPU bounds, retry parameters, and circuit breakers.
"""

import os
from typing import Optional
from pydantic import BaseModel, Field

# qwen3:8b is the default chat model. The installed qwen3:4b tag emits untagged
# internal reasoning directly into message.content when think=false (M-01).
DEFAULT_MODEL = "qwen3:8b"
FALLBACK_MODEL = "qwen3:8b"

DEFAULT_GPU_NAME = "NVIDIA GeForce RTX 3050 6GB Laptop GPU"
DEFAULT_VRAM_TOTAL_MB = 6144
DEFAULT_VRAM_FREE_MB = 4493


def _normalize_ollama_url(raw: Optional[str]) -> str:
    val = (raw or "").strip().rstrip("/")
    if not val:
        return "http://127.0.0.1:11434"
    if not val.startswith("http://") and not val.startswith("https://"):
        val = f"http://{val}"
    # Avoid connecting to wildcard bind address 0.0.0.0 on Windows clients
    val = val.replace("://0.0.0.0", "://127.0.0.1")
    return val


class InferenceConfig(BaseModel):
    """Configuration settings for Enterprise Inference Gateway."""

    # Default Local Provider & Model Selection (Enforced by Zero-Cost Policy)
    default_provider: str = Field(default="ollama", description="Default LLM provider (ollama only)")
    default_model: str = Field(
        default_factory=lambda: os.getenv("AI_DEFAULT_MODEL", DEFAULT_MODEL),
        description="Default interactive local LLM model",
    )
    fallback_model: str = Field(
        default=FALLBACK_MODEL,
        description="Opt-in larger fallback model (CPU/split offload on 6GB VRAM hosts)",
    )
    ollama_base_url: str = Field(
        default_factory=lambda: _normalize_ollama_url(os.getenv("OLLAMA_HOST")),
        description="Ollama API base URL",
    )
    vllm_base_url: str = Field(default="http://localhost:8000", description="vLLM API base URL (local only)")
    openai_compatible_base_url: str = Field(
        default="http://localhost:1234/v1",
        description="OpenAI-compatible local server URL (e.g. LM Studio / vLLM)",
    )

    # Legacy Cloud Provider Fields (Disabled & Inactive under Zero-Cost Policy)
    openai_api_key: Optional[str] = Field(default=None, description="Disabled under Zero-Cost Policy")
    anthropic_api_key: Optional[str] = Field(default=None, description="Disabled under Zero-Cost Policy")
    gemini_api_key: Optional[str] = Field(default=None, description="Disabled under Zero-Cost Policy")

    # GPU & Execution Settings (Real Host Defaults: RTX 3050 6GB)
    max_gpu_allocation: int = Field(default=1, description="Maximum available GPUs for scheduling")
    max_vram_reservation_mb: int = Field(
        default=DEFAULT_VRAM_TOTAL_MB,
        description="Max VRAM allocation per GPU in MiB (6GB RTX 3050 baseline)",
    )
    fallback_gpu_name: str = Field(
        default=DEFAULT_GPU_NAME,
        description="Fallback GPU label used only if nvidia-smi probe is unavailable",
    )
    fallback_vram_free_mb: int = Field(
        default=DEFAULT_VRAM_FREE_MB,
        description="Fallback free VRAM in MiB used only if nvidia-smi probe fails",
    )
    max_concurrent_requests: int = Field(default=1000, description="Max concurrent request limit")
    gateway_timeout_seconds: float = Field(default=120.0, description="Request gateway timeout threshold")

    # Circuit Breaker & Retry Settings
    max_retries: int = Field(default=3, description="Max retry attempts on failure")
    circuit_breaker_failure_threshold: int = Field(default=5, description="Consecutive failures to open circuit breaker")
    circuit_breaker_recovery_seconds: float = Field(default=30.0, description="Cooldown time before attempting half-open state")
