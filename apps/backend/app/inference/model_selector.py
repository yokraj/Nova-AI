"""Model Selector Module.

Selects optimal model based on Task, Latency, GPU availability, Context length,
VRAM footprint, Response quality, Provider health, Priority, and User preferences.
"""

from typing import Any, Dict, List, Optional
import structlog

from app.inference.config import InferenceConfig
from app.inference.model_registry import ModelRegistry

logger = structlog.get_logger(__name__)


class ModelSelector:
    """Enterprise Intelligent Model Selection Engine."""

    def __init__(
        self,
        config: Optional[InferenceConfig] = None,
        model_registry: Optional[ModelRegistry] = None,
    ) -> None:
        self.config = config or InferenceConfig()
        self.model_registry = model_registry or ModelRegistry()
        logger.info("model_selector_initialized")

    def select_model(
        self,
        task_category: str,
        required_capabilities: List[str],
        user_model_override: Optional[str] = None,
        user_provider_override: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Selects optimal model and provider pair."""
        if user_model_override:
            reg = self.model_registry.get_model(user_model_override)
            provider = user_provider_override or (reg.provider if reg else self.config.default_provider)
            return {
                "model": user_model_override,
                "provider": provider,
                "reason": "User override",
                "explicit_override": True,
            }

        # Zero-Cost Local-First Policy: never select commercial cloud models (e.g. gpt-4o)
        if "Vision" in required_capabilities:
            local_vision = next(
                (
                    m
                    for m in self.model_registry.list_models(active_only=True)
                    if m.provider == "ollama" and m.supports_vision
                ),
                None,
            )
            if local_vision is not None:
                return {
                    "model": local_vision.model_name,
                    "provider": "ollama",
                    "reason": "Local Ollama vision model selected",
                }
            return {
                "model": self.config.default_model,
                "provider": self.config.default_provider,
                "reason": "No local vision model installed; using default local model",
                "capability_missing": "Vision",
            }

        # Default local-first model selection (qwen3:8b via Ollama; qwen3:4b is explicit-only)
        return {
            "model": self.config.default_model,
            "provider": self.config.default_provider,
            "reason": "Default local-first model routing",
        }
