"""Streaming Engine Module for Nova AI Enterprise Core Intelligence.

Implements asynchronous SSE token streaming generators, multi-turn chat support,
thinking token handling, cancellation tokens, and zero mock fallbacks.
"""

import json
from typing import Any, AsyncGenerator, Awaitable, Callable, Dict, List, Optional
import httpx
import structlog

from app.inference.config import InferenceConfig

logger = structlog.get_logger(__name__)


def should_enable_ollama_thinking(model_name: Optional[str]) -> bool:
    """Returns True for qwen3:4b so Ollama separates message.thinking from message.content.

    Known model limitation (M-01): installed qwen3:4b emits untagged internal monologue
    directly into message.content when think=false. qwen3:8b respects think=false cleanly.
    """
    return (model_name or "").strip().lower().startswith("qwen3:4b")


class StreamingEngine:
    """Enterprise SSE Token Streaming Engine."""

    def __init__(self, config: Optional[InferenceConfig] = None) -> None:
        self.config = config or InferenceConfig()
        logger.info("streaming_engine_initialized")

    async def stream_tokens(
        self,
        prompt: str,
        model: str,
        provider: str,
        messages: Optional[List[Dict[str, str]]] = None,
        system_prompt: Optional[str] = None,
        max_tokens: Optional[int] = None,
        is_disconnected: Optional[Callable[[], Awaitable[bool]]] = None,
    ) -> AsyncGenerator[Dict[str, Any], None]:
        """Asynchronous generator yielding streamed response tokens from target provider."""
        target_provider = (provider or self.config.default_provider).lower()
        target_model = model or self.config.default_model

        if target_provider in ("ollama", "local"):
            options: Dict[str, Any] = {}
            if max_tokens:
                options["num_predict"] = max_tokens

            # Choose endpoint based on multi-turn history presence
            enable_thinking = should_enable_ollama_thinking(target_model)
            if messages and len(messages) > 0:
                endpoint = f"{self.config.ollama_base_url.rstrip('/')}/api/chat"
                chat_messages = []
                if system_prompt:
                    chat_messages.append({"role": "system", "content": system_prompt})
                chat_messages.extend(messages)
                if not chat_messages or chat_messages[-1].get("content") != prompt:
                    chat_messages.append({"role": "user", "content": prompt})

                payload: Dict[str, Any] = {
                    "model": target_model,
                    "messages": chat_messages,
                    "stream": True,
                    "think": enable_thinking,
                    "keep_alive": "15m",
                }
                if options:
                    payload["options"] = options
                is_chat_api = True
            else:
                endpoint = f"{self.config.ollama_base_url.rstrip('/')}/api/generate"
                payload = {
                    "model": target_model,
                    "prompt": prompt,
                    "stream": True,
                    "think": enable_thinking,
                    "keep_alive": "15m",
                }
                if system_prompt:
                    payload["system"] = system_prompt
                if options:
                    payload["options"] = options
                is_chat_api = False

            timeout = httpx.Timeout(connect=15.0, read=120.0, write=15.0, pool=15.0)
            idx = 0
            saw_content = False
            try:
                async with httpx.AsyncClient(timeout=timeout) as client:
                    async with client.stream("POST", endpoint, json=payload) as response:
                        response.raise_for_status()
                        async for line in response.aiter_lines():
                            if is_disconnected is not None and await is_disconnected():
                                logger.info("streaming_ollama_client_disconnected", token_index=idx)
                                yield {
                                    "event": "cancelled",
                                    "token_index": idx,
                                    "text": "",
                                    "is_final": True,
                                }
                                return
                            if not line or not line.strip():
                                continue
                            try:
                                chunk = json.loads(line)
                                if is_chat_api:
                                    msg = chunk.get("message", {})
                                    response_tok = msg.get("content", "")
                                else:
                                    response_tok = chunk.get("response", "")
                                is_done = chunk.get("done", False)

                                # Never emit internal reasoning (thinking) tokens to UI, logs, or persistence
                                if response_tok:
                                    saw_content = True
                                    yield {"event": "token", "token_index": idx, "text": response_tok, "is_final": False}
                                    idx += 1

                                if is_done:
                                    if enable_thinking and not saw_content:
                                        yield {
                                            "event": "error",
                                            "token_index": idx,
                                            "text": "",
                                            "error": "INCOMPLETE_REASONING_RESPONSE",
                                            "message": f"Model '{target_model}' ended before producing a final answer.",
                                            "is_final": True,
                                        }
                                        return
                                    yield {"event": "done", "token_index": idx, "text": "", "is_final": True}
                                    idx += 1
                                    break
                            except Exception:
                                continue
            except httpx.TimeoutException as exc:
                logger.error("streaming_ollama_timeout", error_type=type(exc).__name__)
                yield {
                    "event": "error",
                    "token_index": idx,
                    "text": "",
                    "error": "OLLAMA_TIMEOUT",
                    "message": "Local AI engine timed out while generating the response.",
                    "is_final": True,
                }
            except Exception as exc:
                logger.error("streaming_ollama_failed", error_type=type(exc).__name__)
                yield {
                    "event": "error",
                    "token_index": idx,
                    "text": "",
                    "error": "OLLAMA_UNAVAILABLE",
                    "message": "Unable to complete stream via local AI engine (Ollama).",
                    "is_final": True,
                }
        else:
            yield {
                "event": "error",
                "token_index": 0,
                "text": "",
                "error": "PROVIDER_NOT_CONFIGURED",
                "message": f"Provider '{provider}' is not configured for streaming.",
                "is_final": True,
            }
