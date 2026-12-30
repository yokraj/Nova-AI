"""Fallback Engine Module.

Implements multi-tier failover: Retry -> Switch provider -> Switch model -> Reduce context -> CPU fallback.
"""

from typing import Any, Dict, List, Optional, Sequence
import structlog

from app.inference.config import InferenceConfig
from app.inference.retry_manager import RetryManager

logger = structlog.get_logger(__name__)

# Models excluded from silent automatic fallback (M-01: qwen3:4b leaks untagged reasoning with think=false)
_EXPLICIT_ONLY_PREFIXES = ("qwen3:4b",)


class FallbackEngine:
    """Enterprise Multi-Tier Failover Engine."""

    def __init__(
        self,
        config: Optional[InferenceConfig] = None,
        retry_manager: Optional[RetryManager] = None,
    ) -> None:
        self.config = config or InferenceConfig()
        self.retry_manager = retry_manager or RetryManager(config=self.config)
        logger.info("fallback_engine_initialized")

    def execute_fallback_strategy(
        self,
        failed_provider: str,
        failed_model: str,
        prompt: str,
        installed_models: Optional[Sequence[str]] = None,
    ) -> Dict[str, Any]:
        """Selects a safe, actually installed local fallback model.

        Enforces:
        - Zero-Cost Local-First Policy (never falls back to commercial cloud providers).
        - Never silently selects qwen3:4b for normal chat (explicit-only until verified).
        - Never falls back to an uninstalled model when installed_models is provided.
        """
        self.retry_manager.record_failure(failed_provider)

        default_model = self.config.default_model
        available = [m for m in (installed_models or []) if m]
        safe_candidates = [
            m
            for m in available
            if m != failed_model
            and not m.lower().startswith(_EXPLICIT_ONLY_PREFIXES)
            and "embed" not in m.lower()
        ]

        fallback_provider = "ollama"
        if installed_models is not None:
            if default_model in safe_candidates:
                fallback_model: Optional[str] = default_model
            elif safe_candidates:
                fallback_model = safe_candidates[0]
            else:
                logger.warning(
                    "local_fallback_unavailable",
                    original_provider=failed_provider,
                    original_model=failed_model,
                    installed_count=len(available),
                )
                return {
                    "fallback_available": False,
                    "fallback_provider": None,
                    "fallback_model": None,
                    "reduce_context": True,
                    "cpu_fallback": True,
                    "reason": "NO_SAFE_INSTALLED_FALLBACK",
                }
        else:
            # Without a live installed-model list, stay on the reliable default (never qwen3:4b or uninstalled llama3.2)
            fallback_model = default_model if failed_model != default_model else None
            if fallback_model is None:
                return {
                    "fallback_available": False,
                    "fallback_provider": None,
                    "fallback_model": None,
                    "reduce_context": True,
                    "cpu_fallback": True,
                    "reason": "DEFAULT_MODEL_FAILED_NO_ALTERNATIVE",
                }

        logger.info(
            "local_fallback_strategy_triggered",
            original_provider=failed_provider,
            original_model=failed_model,
            fallback_provider=fallback_provider,
            fallback_model=fallback_model,
        )
        return {
            "fallback_available": True,
            "fallback_provider": fallback_provider,
            "fallback_model": fallback_model,
            "reduce_context": True,
            "cpu_fallback": True,
            "reason": "SAFE_LOCAL_FALLBACK",
        }
