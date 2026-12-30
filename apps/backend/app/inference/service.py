"""Inference Service Layer Module for Nova AI Core Intelligence.

Provides decoupled asynchronous business service abstractions:
InferenceService, GatewayService, ModelService, StreamingService, and BenchmarkService,
with deterministic math calculation, response verification, and multi-turn chat memory.
"""

import asyncio
from typing import Any, AsyncGenerator, Awaitable, Callable, Dict, List, Optional, cast
import time
import structlog

from app.inference.repository import InferenceRepository
from app.inference.chat_memory_rag import (
    StreamingCitationFilter,
    compute_shared_query_embedding,
    format_untrusted_knowledge_context,
    format_untrusted_rag_context,
    handle_explicit_memory_command,
    retrieve_chat_knowledge_context,
    retrieve_chat_memory_context,
    sanitize_source_citations,
)
from app.memory.service import MemoryService
from app.inference.model_registry import ModelRegistry
from app.inference.provider_manager import ProviderManager
from app.inference.provider_router import ProviderRouter
from app.inference.model_router import ModelRouter
from app.inference.gpu_scheduler import GPUScheduler, query_gpu, query_ram
from app.inference.model_profiles import get_inference_profile, runtime_metrics
from app.inference.streaming import StreamingEngine
from app.inference.benchmark import InferenceBenchmarker
from app.inference.health import InferenceHealthChecker
from app.inference.statistics import InferenceStatisticsTracker
from app.intelligence.deterministic_tools import DeterministicCalculator
from app.intelligence.response_validator import ResponseValidator
from app.intelligence.document_resolver import DocumentContextResolver
from app.intelligence.agent_execution_engine import AgentExecutionEngine, TaskIntent
from app.security.secret_redactor import sanitize_and_bound_tool_output
from app.inference.schemas import (
    ChatInferenceRequest,
    ChatInferenceResponse,
    TaskClassificationRequest,
    TaskClassificationResponse,
    ModelCatalogItem,
    InferenceHealthResponse,
    InferenceStatisticsResponse,
)

logger = structlog.get_logger(__name__)


def _record_runtime_metric(
    model: str,
    latency_ms: float,
    ttft_ms: Optional[float] = None,
    completion_tokens: int = 0,
    status: str = "ok",
) -> None:
    """Safely records one bounded runtime sample without fabricating missing measurements."""
    try:
        tps: Optional[float] = None
        if completion_tokens > 0 and latency_ms > 0:
            tps = round(completion_tokens / (latency_ms / 1000.0), 2)
        gpus = query_gpu()
        gpu0 = gpus[0] if gpus else None
        ram = query_ram()
        runtime_metrics.record(
            model=model,
            latency_ms=latency_ms,
            ttft_ms=ttft_ms,
            tokens_per_sec=tps,
            vram_used_mb=gpu0.vram_used_mb if gpu0 else None,
            vram_free_mb=gpu0.vram_free_mb if gpu0 else None,
            ram_available_mb=ram.available_mb if ram else None,
            status=status,
        )
    except Exception:
        pass


_SHARED_MODEL_ROUTER: Optional[ModelRouter] = None
_SHARED_PROVIDER_ROUTER: Optional[ProviderRouter] = None
_SHARED_GPU_SCHEDULER: Optional[GPUScheduler] = None
_SHARED_STATS_TRACKER: Optional[InferenceStatisticsTracker] = None
_SHARED_CALCULATOR: Optional[DeterministicCalculator] = None
_SHARED_RESPONSE_VALIDATOR: Optional[ResponseValidator] = None
_SHARED_DOCUMENT_RESOLVER: Optional[DocumentContextResolver] = None
_SHARED_AGENT_ENGINE: Optional[AgentExecutionEngine] = None


class InferenceService:
    """Business service handling non-streaming chat inference execution."""

    def __init__(
        self,
        repository: InferenceRepository,
        memory_service: Optional[MemoryService] = None,
    ) -> None:
        global _SHARED_MODEL_ROUTER, _SHARED_PROVIDER_ROUTER, _SHARED_GPU_SCHEDULER
        global _SHARED_STATS_TRACKER, _SHARED_CALCULATOR, _SHARED_RESPONSE_VALIDATOR
        global _SHARED_DOCUMENT_RESOLVER, _SHARED_AGENT_ENGINE
        self.repository = repository
        self.memory_service = memory_service
        if _SHARED_MODEL_ROUTER is None:
            _SHARED_MODEL_ROUTER = ModelRouter()
        if _SHARED_PROVIDER_ROUTER is None:
            _SHARED_PROVIDER_ROUTER = ProviderRouter()
        if _SHARED_GPU_SCHEDULER is None:
            _SHARED_GPU_SCHEDULER = GPUScheduler()
        if _SHARED_STATS_TRACKER is None:
            _SHARED_STATS_TRACKER = InferenceStatisticsTracker()
        if _SHARED_CALCULATOR is None:
            _SHARED_CALCULATOR = DeterministicCalculator()
        if _SHARED_RESPONSE_VALIDATOR is None:
            _SHARED_RESPONSE_VALIDATOR = ResponseValidator()
        if _SHARED_DOCUMENT_RESOLVER is None:
            _SHARED_DOCUMENT_RESOLVER = DocumentContextResolver()
        if _SHARED_AGENT_ENGINE is None:
            _SHARED_AGENT_ENGINE = AgentExecutionEngine()
        self.model_router = _SHARED_MODEL_ROUTER
        self.provider_router = _SHARED_PROVIDER_ROUTER
        self.gpu_scheduler = _SHARED_GPU_SCHEDULER
        self.stats_tracker = _SHARED_STATS_TRACKER
        self.calculator = _SHARED_CALCULATOR
        self.response_validator = _SHARED_RESPONSE_VALIDATOR
        self.document_resolver = _SHARED_DOCUMENT_RESOLVER
        self.agent_engine = _SHARED_AGENT_ENGINE
        logger.info("inference_service_initialized")

    async def execute_chat(
        self, request: ChatInferenceRequest, user_id: Optional[str] = None
    ) -> ChatInferenceResponse:
        """Executes chat completion request through deterministic routing, GPU scheduling, and provider execution."""
        t0 = time.perf_counter()

        # 0. Check Unified Agent Execution Engine for operational tasks and security checks
        task_analysis = self.agent_engine.understand_task(request.prompt)
        intent = task_analysis["intent"]

        if intent == TaskIntent.SECURITY_VIOLATION:
            latency_ms = round((time.perf_counter() - t0) * 1000, 2)
            content = f"Security Error: Access Denied. {task_analysis.get('reason', 'Operation restricted by security policy.')}"
            p_tokens = int(len(request.prompt.split()) * 1.3)
            c_tokens = int(len(content.split()) * 1.3)

            log_record = await self.repository.save_request_log(
                prompt=request.prompt,
                model_name="workspace_security_guard",
                provider="local_engine",
                task_category="Security",
                prompt_tokens=p_tokens,
                completion_tokens=c_tokens,
                latency_ms=latency_ms,
            )

            self.stats_tracker.record_inference(
                prompt_tokens=p_tokens,
                completion_tokens=c_tokens,
                ttft_ms=1.0,
            )

            return ChatInferenceResponse(
                request_id=str(log_record.id),
                content=content,
                model="workspace_security_guard",
                provider="local_engine",
                task_category="Security",
                prompt_tokens=p_tokens,
                completion_tokens=c_tokens,
                total_tokens=p_tokens + c_tokens,
                latency_ms=latency_ms,
                created_at=cast(Any, log_record.created_at),
                is_deterministic=True,
                verification={
                    "valid": False,
                    "method": "workspace_security_guard",
                    "status": "BLOCKED",
                    "reason": task_analysis.get("reason", "security_violation"),
                },
            )

        # 1. Model Routing & Capability Detection
        route_res = self.model_router.route_request(
            request.prompt, user_model=request.model, user_provider=request.provider
        )

        model_name = route_res["selected_model"]
        provider_name = route_res["selected_provider"]
        task_category = route_res["task_category"]

        # 2. Check for Deterministic Arithmetic Execution Fast-Path
        if request.use_deterministic_tools and route_res.get("is_deterministic_arithmetic"):
            det_result = self.calculator.extract_and_evaluate(request.prompt)
            if det_result:
                latency_ms = round((time.perf_counter() - t0) * 1000, 2)
                content = det_result["formatted_output"]
                prompt_tokens = int(len(request.prompt.split()) * 1.3)
                completion_tokens = int(len(content.split()) * 1.3)

                log_record = await self.repository.save_request_log(
                    prompt=request.prompt,
                    model_name="deterministic_calculator",
                    provider="local_engine",
                    task_category="Mathematics",
                    prompt_tokens=prompt_tokens,
                    completion_tokens=completion_tokens,
                    latency_ms=latency_ms,
                )

                self.stats_tracker.record_inference(
                    prompt_tokens=prompt_tokens,
                    completion_tokens=completion_tokens,
                    ttft_ms=1.0,
                )

                return ChatInferenceResponse(
                    request_id=str(log_record.id),
                    content=content,
                    model="deterministic_calculator",
                    provider="local_engine",
                    task_category="Mathematics",
                    prompt_tokens=prompt_tokens,
                    completion_tokens=completion_tokens,
                    total_tokens=prompt_tokens + completion_tokens,
                    latency_ms=latency_ms,
                    created_at=cast(Any, log_record.created_at),
                    is_deterministic=True,
                    verification={"valid": True, "method": "deterministic_ast_evaluation"},
                )

        # 2.1 Explicit User-Controlled Memory Commands (V1.5.3 Phase 4)
        explicit_mem = await handle_explicit_memory_command(
            prompt=request.prompt,
            user_id=user_id,
            memory_service=self.memory_service,
        )
        if explicit_mem is not None:
            latency_ms = round((time.perf_counter() - t0) * 1000, 2)
            content = explicit_mem["content"]
            p_tokens = int(len(request.prompt.split()) * 1.3)
            c_tokens = int(len(content.split()) * 1.3)
            log_record = await self.repository.save_request_log(
                prompt=request.prompt,
                model_name="memory_control",
                provider="local_engine",
                task_category="Memory",
                prompt_tokens=p_tokens,
                completion_tokens=c_tokens,
                latency_ms=latency_ms,
            )
            self.stats_tracker.record_inference(
                prompt_tokens=p_tokens,
                completion_tokens=c_tokens,
                ttft_ms=1.0,
            )
            return ChatInferenceResponse(
                request_id=str(log_record.id),
                content=content,
                model="memory_control",
                provider="local_engine",
                task_category="Memory",
                prompt_tokens=p_tokens,
                completion_tokens=c_tokens,
                total_tokens=p_tokens + c_tokens,
                latency_ms=latency_ms,
                created_at=cast(Any, log_record.created_at),
                is_deterministic=True,
                verification=explicit_mem["verification"],
            )

        # 2.2 Compute ONE shared 768-dim Nomic query embedding for both memory & knowledge (V1.7.0)
        shared_query_vec = (
            await compute_shared_query_embedding(prompt=request.prompt)
            if (user_id and str(user_id).strip())
            else None
        )

        # 2.3 Bounded User-Scoped Semantic Memory Retrieval & Untrusted RAG Framing (V1.5.3 Phase 1-2)
        memory_ctx = await retrieve_chat_memory_context(
            prompt=request.prompt,
            user_id=user_id,
            memory_service=self.memory_service,
            query_vector=shared_query_vec,
        )
        rag_prompt, rag_system_prompt, rag_sources = format_untrusted_rag_context(
            prompt=request.prompt,
            memories=memory_ctx["memories"],
            system_prompt=request.system_prompt,
        )
        memory_rag_meta = {
            "mode": memory_ctx["mode"],
            "fallback_used": memory_ctx["fallback_used"],
            "retrieved_count": len(memory_ctx["memories"]),
            "sources": rag_sources,
        }
        if memory_ctx.get("reason"):
            memory_rag_meta["reason"] = memory_ctx["reason"]

        # 2.4 Separate Owner-Scoped Knowledge Document Retrieval (V1.6.9 / V1.7.0 shared embedding)
        knowledge_ctx = await retrieve_chat_knowledge_context(
            prompt=request.prompt,
            user_id=user_id,
            query_vector=shared_query_vec,
        )
        rag_prompt, rag_system_prompt, knowledge_sources = format_untrusted_knowledge_context(
            prompt=rag_prompt,
            passages=knowledge_ctx["passages"],
            system_prompt=rag_system_prompt,
        )
        knowledge_rag_meta = {
            "mode": knowledge_ctx["mode"],
            "fallback_used": knowledge_ctx["fallback_used"],
            "retrieved_count": len(knowledge_ctx["passages"]),
            "sources": knowledge_sources,
        }
        if knowledge_ctx.get("reason"):
            knowledge_rag_meta["reason"] = knowledge_ctx["reason"]

        # 3. Dynamic Local LLM Tool Calling Engine (F2.0.3)
        if request.tools_enabled:
            gpu_res = self.gpu_scheduler.allocate_gpu(vram_required_mb=4096)
            try:
                dynamic_res = await self.agent_engine.execute_dynamic_tool_loop(
                    prompt=rag_prompt,
                    messages=request.messages,
                    system_prompt=rag_system_prompt,
                    model=model_name,
                    provider=provider_name,
                    max_rounds=5,
                    time_budget_sec=60.0,
                    approval_token=request.approval_token,
                    user_id=user_id,
                )
            finally:
                if not gpu_res["fallback_to_cpu"]:
                    self.gpu_scheduler.release_gpu(gpu_res["gpu_id"], vram_released_mb=4096)

            latency_ms = round((time.perf_counter() - t0) * 1000, 2)
            content = dynamic_res.final_content
            p_tokens = dynamic_res.prompt_tokens or int(len(request.prompt.split()) * 1.3)
            c_tokens = dynamic_res.completion_tokens or int(len(content.split()) * 1.3)

            verification = self.response_validator.validate_response(
                request.prompt, content, task_category=task_category
            )
            verification["tool_invocations_count"] = len(dynamic_res.invocations)
            verification["all_tools_verified"] = dynamic_res.verified
            verification["summary"] = dynamic_res.verification_summary
            verification["execution_status"] = dynamic_res.status
            verification["memory_rag"] = memory_rag_meta
            verification["knowledge_rag"] = knowledge_rag_meta

            log_record = await self.repository.save_request_log(
                prompt=request.prompt,
                model_name=model_name,
                provider=provider_name,
                task_category=task_category,
                prompt_tokens=p_tokens,
                completion_tokens=c_tokens,
                latency_ms=latency_ms,
            )

            self.stats_tracker.record_inference(
                prompt_tokens=p_tokens,
                completion_tokens=c_tokens,
                ttft_ms=15.0,
            )
            _record_runtime_metric(
                model=model_name,
                latency_ms=latency_ms,
                ttft_ms=None,  # non-streaming does not measure real TTFT
                completion_tokens=c_tokens,
                status="ok",
            )

            allowed_source_ids = [
                str(m.get("memory_id", "")) for m in memory_ctx.get("memories", []) if m.get("memory_id")
            ] + [
                str(k.get("chunk_id", "")) for k in knowledge_ctx.get("passages", []) if k.get("chunk_id")
            ]
            content = sanitize_source_citations(content, allowed_source_ids)

            return ChatInferenceResponse(
                request_id=str(log_record.id),
                content=content,
                model=model_name,
                provider=provider_name,
                task_category=task_category,
                prompt_tokens=p_tokens,
                completion_tokens=c_tokens,
                total_tokens=p_tokens + c_tokens,
                latency_ms=latency_ms,
                created_at=cast(Any, log_record.created_at),
                is_deterministic=False,
                verification=verification,
                tool_calls=[
                    sanitize_and_bound_tool_output(inv.to_dict())
                    for inv in dynamic_res.invocations
                ] if dynamic_res.invocations else None,
                rounds=dynamic_res.rounds,
            )

        # 2.5 Document Intelligence & Workspace File Grounding
        effective_prompt = rag_prompt
        effective_system_prompt = rag_system_prompt
        doc_grounding = await self.document_resolver.resolve_document_grounding(request.prompt)

        if doc_grounding:
            if "security_error" in doc_grounding:
                latency_ms = round((time.perf_counter() - t0) * 1000, 2)
                sec_msg = doc_grounding["security_error"]
                log_record = await self.repository.save_request_log(
                    prompt=request.prompt,
                    model_name="workspace_security_guard",
                    provider="local_engine",
                    task_category="File operations",
                    prompt_tokens=int(len(request.prompt.split()) * 1.3),
                    completion_tokens=int(len(sec_msg.split()) * 1.3),
                    latency_ms=latency_ms,
                )
                return ChatInferenceResponse(
                    request_id=str(log_record.id),
                    content=sec_msg,
                    model="workspace_security_guard",
                    provider="local_engine",
                    task_category="File operations",
                    prompt_tokens=int(len(request.prompt.split()) * 1.3),
                    completion_tokens=int(len(sec_msg.split()) * 1.3),
                    total_tokens=int(len(request.prompt.split()) * 1.3) + int(len(sec_msg.split()) * 1.3),
                    latency_ms=latency_ms,
                    created_at=cast(Any, log_record.created_at),
                    is_deterministic=True,
                    verification={"valid": False, "method": "workspace_security_guard", "reason": "access_denied"},
                )

            elif "missing_file_error" in doc_grounding:
                latency_ms = round((time.perf_counter() - t0) * 1000, 2)
                miss_msg = doc_grounding["missing_file_error"]
                log_record = await self.repository.save_request_log(
                    prompt=request.prompt,
                    model_name="document_intelligence",
                    provider="local_engine",
                    task_category="File operations",
                    prompt_tokens=int(len(request.prompt.split()) * 1.3),
                    completion_tokens=int(len(miss_msg.split()) * 1.3),
                    latency_ms=latency_ms,
                )
                return ChatInferenceResponse(
                    request_id=str(log_record.id),
                    content=miss_msg,
                    model="document_intelligence",
                    provider="local_engine",
                    task_category="File operations",
                    prompt_tokens=int(len(request.prompt.split()) * 1.3),
                    completion_tokens=int(len(miss_msg.split()) * 1.3),
                    total_tokens=int(len(request.prompt.split()) * 1.3) + int(len(miss_msg.split()) * 1.3),
                    latency_ms=latency_ms,
                    created_at=cast(Any, log_record.created_at),
                    is_deterministic=True,
                    verification={"valid": False, "method": "workspace_file_check", "reason": "file_not_found"},
                )

            elif "grounded_prefix" in doc_grounding:
                effective_prompt = f"{doc_grounding['grounded_prefix']}\nUser Request: {request.prompt}"
                sys_inst = doc_grounding["system_instruction"]
                effective_system_prompt = f"{effective_system_prompt}\n{sys_inst}" if effective_system_prompt else sys_inst
                task_category = "File operations"

        # 3. GPU Scheduling Allocation
        gpu_res = self.gpu_scheduler.allocate_gpu(vram_required_mb=4096)

        # 4. Provider Backend Execution with Multi-Turn Context
        try:
            profile = get_inference_profile(task_category)
            effective_max_tokens = request.max_tokens if request.max_tokens else profile.num_predict
            dispatch_res = await self.provider_router.dispatch_request(
                provider=provider_name,
                model=model_name,
                prompt=effective_prompt,
                messages=request.messages,
                system_prompt=effective_system_prompt,
                max_tokens=effective_max_tokens,
                temperature=request.temperature if request.temperature is not None else profile.temperature,
            )
        finally:
            # 5. Release GPU Allocation
            if not gpu_res["fallback_to_cpu"]:
                self.gpu_scheduler.release_gpu(gpu_res["gpu_id"], vram_released_mb=4096)

        latency_ms = round((time.perf_counter() - t0) * 1000, 2)
        content = dispatch_res["content"]

        # 6. Response Validation Layer
        verification = self.response_validator.validate_response(
            request.prompt, content, task_category=task_category
        )
        verification["memory_rag"] = memory_rag_meta

        # 7. Persist Log
        log_record = await self.repository.save_request_log(
            prompt=request.prompt,
            model_name=model_name,
            provider=provider_name,
            task_category=task_category,
            prompt_tokens=dispatch_res["prompt_tokens"],
            completion_tokens=dispatch_res["completion_tokens"],
            latency_ms=latency_ms,
        )

        self.stats_tracker.record_inference(
            prompt_tokens=dispatch_res["prompt_tokens"],
            completion_tokens=dispatch_res["completion_tokens"],
            ttft_ms=15.0,
        )
        _record_runtime_metric(
            model=model_name,
            latency_ms=latency_ms,
            ttft_ms=None,  # non-streaming does not measure real TTFT
            completion_tokens=int(dispatch_res.get("completion_tokens") or 0),
            status="ok",
        )

        allowed_source_ids = [
            str(m.get("memory_id", "")) for m in memory_ctx.get("memories", []) if m.get("memory_id")
        ] + [
            str(k.get("chunk_id", "")) for k in knowledge_ctx.get("passages", []) if k.get("chunk_id")
        ]
        content = sanitize_source_citations(content, allowed_source_ids)

        return ChatInferenceResponse(
            request_id=str(log_record.id),
            content=content,
            model=model_name,
            provider=provider_name,
            task_category=task_category,
            prompt_tokens=dispatch_res["prompt_tokens"],
            completion_tokens=dispatch_res["completion_tokens"],
            total_tokens=dispatch_res["prompt_tokens"] + dispatch_res["completion_tokens"],
            latency_ms=latency_ms,
            created_at=cast(Any, log_record.created_at),
            is_deterministic=False,
            verification=verification,
        )


class GatewayService:
    """Business service handling task classification and gateway metadata."""

    def __init__(self, repository: InferenceRepository) -> None:
        self.repository = repository
        self.model_router = ModelRouter()
        logger.info("gateway_service_initialized")

    def classify_task(self, request: TaskClassificationRequest) -> TaskClassificationResponse:
        """Classifies task intent category."""
        res = self.model_router.route_request(request.prompt)
        return TaskClassificationResponse(
            task_category=res["task_category"],
            detected_capabilities=res["detected_capabilities"],
            recommended_model=res["selected_model"],
            confidence=0.95,
            is_deterministic_arithmetic=res.get("is_deterministic_arithmetic", False),
        )


class ModelService:
    """Business service handling model catalog and provider management."""

    def __init__(self, repository: InferenceRepository) -> None:
        self.repository = repository
        self.model_registry = ModelRegistry()
        self.provider_manager = ProviderManager()
        logger.info("model_service_initialized")

    def list_models(self) -> List[ModelCatalogItem]:
        """Lists registered models."""
        return self.model_registry.list_models()

    def list_providers(self) -> List[Dict[str, Any]]:
        """Lists registered providers."""
        return self.provider_manager.list_providers()


class StreamingService:
    """Business service handling SSE token streaming with Memory/RAG and tool parity."""

    def __init__(
        self,
        repository: InferenceRepository,
        memory_service: Optional[MemoryService] = None,
    ) -> None:
        self.repository = repository
        self.memory_service = memory_service
        self.streaming_engine = StreamingEngine()
        self.calculator = DeterministicCalculator()
        self.model_router = ModelRouter()
        self.document_resolver = DocumentContextResolver()
        self.agent_engine = AgentExecutionEngine()
        logger.info("streaming_service_initialized")

    async def stream_chat(
        self,
        prompt: str,
        model: str = "qwen3:8b",
        provider: str = "ollama",
        messages: Optional[List[Dict[str, str]]] = None,
        system_prompt: Optional[str] = None,
        max_tokens: Optional[int] = None,
        use_deterministic_tools: bool = True,
        tools_enabled: bool = True,
        approval_token: Optional[str] = None,
        user_id: Optional[str] = None,
        is_disconnected: Optional[Callable[[], Awaitable[bool]]] = None,
    ) -> AsyncGenerator[Dict[str, Any], None]:
        """Generates structured streaming events with Memory/RAG, tools, and disconnect handling."""
        t0 = time.perf_counter()

        yield {
            "event": "activity",
            "stage": "understanding",
            "status": "active",
            "is_final": False,
            "text": "",
        }

        # 0. Operational tasks and security checks via Unified Agent Execution Engine
        task_analysis = self.agent_engine.understand_task(prompt)
        intent = task_analysis["intent"]

        if intent == TaskIntent.SECURITY_VIOLATION:
            yield {
                "event": "activity",
                "stage": "understanding",
                "status": "done",
                "is_final": False,
                "text": "",
            }
            content = f"Security Error: Access Denied. {task_analysis.get('reason', 'Operation restricted by security policy.')}"
            yield {"event": "token", "token_index": 0, "text": content, "is_final": False}
            yield {
                "event": "done",
                "token_index": 1,
                "text": "",
                "is_final": True,
                "execution_status": "BLOCKED",
                "verification": {
                    "valid": False,
                    "method": "workspace_security_guard",
                    "execution_status": "BLOCKED",
                    "reason": task_analysis.get("reason", "security_violation"),
                },
            }
            return

        # 1. Explicit user-controlled memory commands (Remember / Recall / Forget)
        # Checked before deterministic math so UUIDs like `Forget c7a8b21d-...` aren't parsed as subtraction
        explicit_mem = await handle_explicit_memory_command(
            prompt=prompt,
            user_id=user_id,
            memory_service=self.memory_service,
        )
        if explicit_mem is not None:
            yield {
                "event": "activity",
                "stage": "understanding",
                "status": "done",
                "is_final": False,
                "text": "",
            }
            yield {
                "event": "activity",
                "stage": "recalling_context",
                "status": "done",
                "detail": f"Memory {explicit_mem.get('action', 'updated')}",
                "is_final": False,
                "text": "",
            }
            content = explicit_mem["content"]
            yield {"event": "token", "token_index": 0, "text": content, "is_final": False}
            yield {
                "event": "done",
                "token_index": 1,
                "text": "",
                "is_final": True,
                "is_deterministic": True,
                "verification": explicit_mem["verification"],
            }
            return

        # 2. Deterministic arithmetic shortcut
        if use_deterministic_tools:
            route_res = self.model_router.route_request(prompt)
            if route_res.get("is_deterministic_arithmetic"):
                det = self.calculator.extract_and_evaluate(prompt)
                if det:
                    yield {
                        "event": "activity",
                        "stage": "understanding",
                        "status": "done",
                        "is_final": False,
                        "text": "",
                    }
                    yield {
                        "event": "activity",
                        "stage": "analyzing_results",
                        "status": "done",
                        "is_final": False,
                        "text": "",
                    }
                    lines = det["formatted_output"].split("\n")
                    idx = 0
                    for line in lines:
                        if is_disconnected is not None and await is_disconnected():
                            yield {"event": "cancelled", "token_index": idx, "text": "", "is_final": True}
                            return
                        yield {"event": "token", "token_index": idx, "text": line + "\n", "is_final": False}
                        idx += 1
                        await asyncio.sleep(0.01)
                    yield {
                        "event": "done",
                        "token_index": idx,
                        "text": "",
                        "is_final": True,
                        "is_deterministic": True,
                        "verification": {"valid": True, "method": "deterministic_ast_evaluation", "execution_status": "COMPLETE"},
                    }
                    return

        yield {
            "event": "activity",
            "stage": "understanding",
            "status": "done",
            "is_final": False,
            "text": "",
        }

        # 3. Compute ONE shared 768-dim Nomic query embedding for both memory & knowledge (V1.7.0)
        shared_query_vec = (
            await compute_shared_query_embedding(prompt=prompt)
            if (user_id and str(user_id).strip())
            else None
        )

        # 3.1 Bounded owner-scoped semantic memory retrieval & untrusted RAG framing
        memory_ctx = await retrieve_chat_memory_context(
            prompt=prompt,
            user_id=user_id,
            memory_service=self.memory_service,
            query_vector=shared_query_vec,
        )
        rag_prompt, rag_system_prompt, rag_sources = format_untrusted_rag_context(
            prompt=prompt,
            memories=memory_ctx["memories"],
            system_prompt=system_prompt,
        )
        retrieved_count = len(memory_ctx["memories"])
        memory_rag_meta: Dict[str, Any] = {
            "mode": memory_ctx["mode"],
            "fallback_used": memory_ctx["fallback_used"],
            "retrieved_count": retrieved_count,
            "sources": rag_sources,
        }
        if memory_ctx.get("reason"):
            memory_rag_meta["reason"] = memory_ctx["reason"]

        if retrieved_count > 0:
            yield {
                "event": "activity",
                "stage": "recalling_context",
                "status": "done",
                "detail": "1 saved memory referenced" if retrieved_count == 1 else f"{retrieved_count} saved memories referenced",
                "retrieved_count": retrieved_count,
                "is_final": False,
                "text": "",
            }

        # 3.2 Separate owner-scoped Knowledge document retrieval (V1.6.9 / V1.7.0 shared embedding)
        knowledge_ctx = await retrieve_chat_knowledge_context(
            prompt=prompt,
            user_id=user_id,
            query_vector=shared_query_vec,
        )
        rag_prompt, rag_system_prompt, knowledge_sources = format_untrusted_knowledge_context(
            prompt=rag_prompt,
            passages=knowledge_ctx["passages"],
            system_prompt=rag_system_prompt,
        )
        k_count = len(knowledge_ctx["passages"])
        knowledge_rag_meta: Dict[str, Any] = {
            "mode": knowledge_ctx["mode"],
            "fallback_used": knowledge_ctx["fallback_used"],
            "retrieved_count": k_count,
            "sources": knowledge_sources,
        }
        if knowledge_ctx.get("reason"):
            knowledge_rag_meta["reason"] = knowledge_ctx["reason"]
        if k_count > 0:
            yield {
                "event": "activity",
                "stage": "searching_info",
                "status": "done",
                "detail": "1 document passage referenced" if k_count == 1 else f"{k_count} document passages referenced",
                "retrieved_count": k_count,
                "is_final": False,
                "text": "",
            }

        if is_disconnected is not None and await is_disconnected():
            yield {"event": "cancelled", "token_index": 0, "text": "", "is_final": True}
            return

        # 3b. Adaptive Browser Agent (V2.0-B): route general browser goals through BrowserWorkflowExecutor.start_adaptive()
        # Direct single-tool prompts (e.g. "Call only browser_observe") still flow to dynamic_tool_engine below (V2.0-A parity).
        _p_low = (prompt or "").lower()
        _explicit_single_browser_tool = any(
            t in _p_low
            for t in ("browser_observe", "browser_click", "browser_type", "browser_scroll", "browser_press_key", "browser_wait")
        )
        if (
            tools_enabled
            and intent == TaskIntent.BROWSER_WORKFLOW
            and not _explicit_single_browser_tool
            and user_id
        ):
            from app.ai.automation.browser_workflow import BrowserWorkflowExecutor, BrowserWorkflowState

            yield {
                "event": "activity",
                "stage": "performing_action",
                "status": "active",
                "is_final": False,
                "text": "",
            }
            bw_exec = BrowserWorkflowExecutor.get_instance(tool_registry=self.agent_engine.tools)
            wf = await bw_exec.start_adaptive(
                goal=prompt,
                user_id=user_id,
                approval_tokens={"browser_navigate": approval_token} if approval_token else None,
            )
            if is_disconnected is not None and await is_disconnected():
                bw_exec.cancel(wf.workflow_id, user_id)
                yield {"event": "cancelled", "token_index": 0, "text": "", "is_final": True}
                return

            yield {
                "event": "activity",
                "stage": "performing_action",
                "status": "done",
                "is_final": False,
                "text": "",
            }

            if wf.state == BrowserWorkflowState.AWAITING_APPROVAL and wf.pending_approval_id:
                blocked = wf.steps[-1] if wf.steps else None
                pending_call = {
                    "call_id": blocked.step_id if blocked else "astep_1",
                    "tool_name": blocked.tool_name if blocked else "browser_navigate",
                    "arguments": blocked.arguments if blocked else {},
                    "requires_approval": True,
                    "approval_id": wf.pending_approval_id,
                    "workflow_id": wf.workflow_id,
                    "mode": wf.mode,
                    "action_description": wf.pending_action_preview or wf.goal,
                }
                yield {
                    "event": "approval",
                    "approval": pending_call,
                    "tool_calls": [pending_call],
                    "execution_status": "NEEDS_APPROVAL",
                    "is_final": False,
                    "text": "",
                }
                yield {
                    "event": "done",
                    "token_index": 0,
                    "text": "",
                    "is_final": True,
                    "execution_status": "NEEDS_APPROVAL",
                    "tool_calls": [pending_call],
                    "verification": {
                        "execution_status": "NEEDS_APPROVAL",
                        "workflow_id": wf.workflow_id,
                        "mode": wf.mode,
                        "all_tools_verified": False,
                        "summary": f"Adaptive workflow {wf.workflow_id} paused awaiting approval for {pending_call['tool_name']}.",
                        "memory_rag": memory_rag_meta,
                    },
                }
                return

            if wf.state == BrowserWorkflowState.COMPLETED:
                last_summary = (
                    wf.extracted_results[-1].get("summary", "")
                    if wf.extracted_results and isinstance(wf.extracted_results[-1], dict)
                    else ""
                )
                reply_text = last_summary or f"Completed adaptive browser workflow ({wf.workflow_id}) in {len(wf.steps)} step(s)."
                exec_status = "COMPLETE"
            elif wf.state == BrowserWorkflowState.AWAITING_AUTH:
                reply_text = wf.auth_prompt or "Authentication or verification required in Chrome before continuing."
                exec_status = "AWAITING_AUTH"
            elif wf.state == BrowserWorkflowState.CANCELLED:
                reply_text = wf.recovery_explanation or "Adaptive browser workflow cancelled."
                exec_status = "CANCELLED"
            else:
                reply_text = wf.recovery_explanation or f"Adaptive browser workflow stopped ({wf.state.value})."
                exec_status = "FAILED"

            yield {"event": "token", "token_index": 0, "text": reply_text, "is_final": False}
            yield {
                "event": "done",
                "token_index": 1,
                "text": "",
                "is_final": True,
                "execution_status": exec_status,
                "tool_calls": [s.to_dict() for s in wf.steps],
                "verification": {
                    "execution_status": exec_status,
                    "workflow_id": wf.workflow_id,
                    "mode": wf.mode,
                    "all_tools_verified": wf.state == BrowserWorkflowState.COMPLETED,
                    "summary": reply_text[:300],
                    "memory_rag": memory_rag_meta,
                },
            }
            return

        # 4. Operational tasks preserve full dynamic tool calling + approval parity
        if tools_enabled and intent in (
            TaskIntent.MULTI_STEP_TASK,
            TaskIntent.DESKTOP_OPERATION,
            TaskIntent.FILE_OPERATION,
            TaskIntent.CODE_ANALYSIS,
            TaskIntent.BROWSER_WORKFLOW,
        ):
            stage_for_intent = (
                "examining_code"
                if intent == TaskIntent.CODE_ANALYSIS
                else "reading_files"
                if intent == TaskIntent.FILE_OPERATION
                else "performing_action"
            )
            yield {
                "event": "activity",
                "stage": stage_for_intent,
                "status": "active",
                "is_final": False,
                "text": "",
            }
            dynamic_res = await self.agent_engine.execute_dynamic_tool_loop(
                prompt=rag_prompt,
                messages=messages,
                system_prompt=rag_system_prompt,
                model=model,
                provider=provider,
                max_rounds=5,
                time_budget_sec=60.0,
                approval_token=approval_token,
                user_id=user_id,
            )
            if is_disconnected is not None and await is_disconnected():
                yield {"event": "cancelled", "token_index": 0, "text": "", "is_final": True}
                return

            sanitized_calls = [
                sanitize_and_bound_tool_output(inv.to_dict())
                for inv in dynamic_res.invocations
            ] if dynamic_res.invocations else []

            pending_call = next(
                (tc for tc in sanitized_calls if tc.get("requires_approval") and tc.get("approval_id")),
                None,
            )
            if dynamic_res.status == "NEEDS_APPROVAL" and pending_call is not None:
                yield {
                    "event": "activity",
                    "stage": stage_for_intent,
                    "status": "done",
                    "is_final": False,
                    "text": "",
                }
                yield {
                    "event": "approval",
                    "approval": pending_call,
                    "tool_calls": sanitized_calls,
                    "execution_status": "NEEDS_APPROVAL",
                    "is_final": False,
                    "text": "",
                }
                yield {
                    "event": "done",
                    "token_index": 0,
                    "text": "",
                    "is_final": True,
                    "execution_status": "NEEDS_APPROVAL",
                    "tool_calls": sanitized_calls,
                    "verification": {
                        "execution_status": "NEEDS_APPROVAL",
                        "all_tools_verified": dynamic_res.verified,
                        "summary": dynamic_res.verification_summary,
                        "memory_rag": memory_rag_meta,
                    },
                }
                return

            yield {
                "event": "activity",
                "stage": stage_for_intent,
                "status": "done" if dynamic_res.verified else "error",
                "is_final": False,
                "text": "",
            }
            if dynamic_res.verified:
                yield {
                    "event": "activity",
                    "stage": "verifying",
                    "status": "done",
                    "is_final": False,
                    "text": "",
                }
            content = dynamic_res.final_content or ""
            if content:
                yield {"event": "token", "token_index": 0, "text": content, "is_final": False}

            latency_ms = round((time.perf_counter() - t0) * 1000, 2)
            p_tokens = dynamic_res.prompt_tokens or int(len(prompt.split()) * 1.3)
            c_tokens = dynamic_res.completion_tokens or int(len(content.split()) * 1.3)
            await self.repository.save_request_log(
                prompt=prompt,
                model_name=model,
                provider=provider,
                task_category=str(intent),
                prompt_tokens=p_tokens,
                completion_tokens=c_tokens,
                latency_ms=latency_ms,
            )
            yield {
                "event": "done",
                "token_index": 1,
                "text": "",
                "is_final": True,
                "execution_status": dynamic_res.status,
                "tool_calls": sanitized_calls or None,
                "verification": {
                    "execution_status": dynamic_res.status,
                    "all_tools_verified": dynamic_res.verified,
                    "tool_invocations_count": len(sanitized_calls),
                    "summary": dynamic_res.verification_summary,
                    "memory_rag": memory_rag_meta,
                },
            }
            return

        # 5. Document grounding & workspace security
        effective_prompt = rag_prompt
        effective_system_prompt = rag_system_prompt
        doc_grounding = await self.document_resolver.resolve_document_grounding(prompt)

        if doc_grounding:
            if "security_error" in doc_grounding:
                yield {"event": "token", "token_index": 0, "text": doc_grounding["security_error"], "is_final": False}
                yield {
                    "event": "done",
                    "token_index": 1,
                    "text": "",
                    "is_final": True,
                    "execution_status": "BLOCKED",
                    "verification": {"valid": False, "method": "workspace_security_guard", "memory_rag": memory_rag_meta},
                }
                return
            elif "missing_file_error" in doc_grounding:
                yield {"event": "token", "token_index": 0, "text": doc_grounding["missing_file_error"], "is_final": False}
                yield {
                    "event": "done",
                    "token_index": 1,
                    "text": "",
                    "is_final": True,
                    "execution_status": "NOT_FOUND",
                    "verification": {"valid": False, "method": "workspace_file_check", "memory_rag": memory_rag_meta},
                }
                return
            elif "grounded_prefix" in doc_grounding:
                yield {
                    "event": "activity",
                    "stage": "reading_files",
                    "status": "done",
                    "is_final": False,
                    "text": "",
                }
                effective_prompt = f"{doc_grounding['grounded_prefix']}\nUser Request: {prompt}"
                sys_inst = doc_grounding["system_instruction"]
                effective_system_prompt = f"{effective_system_prompt}\n{sys_inst}" if effective_system_prompt else sys_inst

        # 6. Genuine incremental token streaming via Ollama
        yield {
            "event": "activity",
            "stage": "thinking",
            "status": "active",
            "is_final": False,
            "text": "",
        }

        allowed_source_ids = [
            str(m.get("memory_id", "")) for m in memory_ctx.get("memories", []) if m.get("memory_id")
        ] + [
            str(k.get("chunk_id", "")) for k in knowledge_ctx.get("passages", []) if k.get("chunk_id")
        ]
        citation_filter = StreamingCitationFilter(allowed_source_ids)
        stream_profile = get_inference_profile("chat")
        effective_max_tokens = max_tokens if max_tokens else stream_profile.num_predict
        accumulated: List[str] = []
        stream_errored = False
        stream_cancelled = False
        ttft_ms: Optional[float] = None
        last_idx = 0

        async for chunk in self.streaming_engine.stream_tokens(
            effective_prompt,
            model,
            provider,
            messages=messages,
            system_prompt=effective_system_prompt,
            max_tokens=effective_max_tokens,
            is_disconnected=is_disconnected,
        ):
            ev_type = chunk.get("event", "token")
            last_idx = int(chunk.get("token_index", last_idx))
            if ev_type == "cancelled":
                stream_cancelled = True
                flushed = citation_filter.flush()
                if flushed:
                    if ttft_ms is None:
                        ttft_ms = round((time.perf_counter() - t0) * 1000, 2)
                    accumulated.append(flushed)
                    yield {"event": "token", "token_index": last_idx, "text": flushed, "is_final": False}
                yield chunk
                break
            if ev_type == "error":
                stream_errored = True
                flushed = citation_filter.flush()
                if flushed:
                    if ttft_ms is None:
                        ttft_ms = round((time.perf_counter() - t0) * 1000, 2)
                    accumulated.append(flushed)
                    yield {"event": "token", "token_index": last_idx, "text": flushed, "is_final": False}
                yield {
                    "event": "activity",
                    "stage": "thinking",
                    "status": "error",
                    "is_final": False,
                    "text": "",
                }
                yield chunk
                break
            if ev_type == "token" and chunk.get("text"):
                safe_text = citation_filter.push(str(chunk["text"]))
                if safe_text:
                    if ttft_ms is None:
                        ttft_ms = round((time.perf_counter() - t0) * 1000, 2)
                    accumulated.append(safe_text)
                    yield {**chunk, "text": safe_text}

        if stream_cancelled or stream_errored:
            _record_runtime_metric(
                model=model,
                latency_ms=round((time.perf_counter() - t0) * 1000, 2),
                ttft_ms=ttft_ms,
                completion_tokens=int(len("".join(accumulated).split()) * 1.3),
                status="cancelled" if stream_cancelled else "error",
            )
            return

        flushed = citation_filter.flush()
        if flushed:
            if ttft_ms is None:
                ttft_ms = round((time.perf_counter() - t0) * 1000, 2)
            accumulated.append(flushed)
            last_idx += 1
            yield {"event": "token", "token_index": last_idx, "text": flushed, "is_final": False}

        full_text = "".join(accumulated)
        latency_ms = round((time.perf_counter() - t0) * 1000, 2)
        p_tokens = int(len(prompt.split()) * 1.3)
        c_tokens = int(len(full_text.split()) * 1.3)
        _record_runtime_metric(
            model=model,
            latency_ms=latency_ms,
            ttft_ms=ttft_ms,
            completion_tokens=c_tokens,
            status="ok",
        )
        try:
            await self.repository.save_request_log(
                prompt=prompt,
                model_name=model,
                provider=provider,
                task_category="Conversation",
                prompt_tokens=p_tokens,
                completion_tokens=c_tokens,
                latency_ms=latency_ms,
            )
        except Exception as log_exc:
            logger.warning("streaming_log_persist_failed", error_type=type(log_exc).__name__)

        yield {
            "event": "activity",
            "stage": "thinking",
            "status": "done",
            "is_final": False,
            "text": "",
        }
        yield {
            "event": "activity",
            "stage": "preparing_answer",
            "status": "done",
            "is_final": False,
            "text": "",
        }
        yield {
            "event": "done",
            "token_index": last_idx + 1,
            "text": "",
            "is_final": True,
            "execution_status": "COMPLETE",
            "verification": {
                "execution_status": "COMPLETE",
                "memory_rag": memory_rag_meta,
            },
        }


class BenchmarkService:
    """Business service handling gateway benchmarking, health, and statistics."""

    def __init__(self, repository: InferenceRepository) -> None:
        self.repository = repository
        self.benchmarker = InferenceBenchmarker()
        self.health_checker = InferenceHealthChecker()
        self.stats_tracker = InferenceStatisticsTracker()
        logger.info("benchmark_service_initialized")

    async def get_statistics(self) -> InferenceStatisticsResponse:
        """Returns gateway telemetry statistics."""
        count = await self.repository.count_requests()
        self.stats_tracker.total_requests = count
        return self.stats_tracker.get_statistics()

    async def check_health(self) -> InferenceHealthResponse:
        """Runs gateway diagnostic health checks."""
        return await self.health_checker.run_health_checks_async()
