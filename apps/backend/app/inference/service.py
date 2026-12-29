"""Inference Service Layer Module for Nova AI Core Intelligence.

Provides decoupled asynchronous business service abstractions:
InferenceService, GatewayService, ModelService, StreamingService, and BenchmarkService,
with deterministic math calculation, response verification, and multi-turn chat memory.
"""

import asyncio
from typing import Any, AsyncGenerator, Dict, List, Optional, cast
import time
import structlog

from app.inference.repository import InferenceRepository
from app.inference.chat_memory_rag import (
    format_untrusted_rag_context,
    handle_explicit_memory_command,
    retrieve_chat_memory_context,
)
from app.memory.service import MemoryService
from app.inference.model_registry import ModelRegistry
from app.inference.provider_manager import ProviderManager
from app.inference.provider_router import ProviderRouter
from app.inference.model_router import ModelRouter
from app.inference.gpu_scheduler import GPUScheduler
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

        # 2.2 Bounded User-Scoped Semantic Memory Retrieval & Untrusted RAG Framing (V1.5.3 Phase 1-2)
        memory_ctx = await retrieve_chat_memory_context(
            prompt=request.prompt,
            user_id=user_id,
            memory_service=self.memory_service,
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
            dispatch_res = await self.provider_router.dispatch_request(
                provider=provider_name,
                model=model_name,
                prompt=effective_prompt,
                messages=request.messages,
                system_prompt=effective_system_prompt,
                max_tokens=request.max_tokens,
                temperature=request.temperature,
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
    """Business service handling SSE token streaming."""

    def __init__(self, repository: InferenceRepository) -> None:
        self.repository = repository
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
        approval_token: Optional[str] = None,
        user_id: Optional[str] = None,
    ) -> AsyncGenerator[Dict[str, Any], None]:
        """Generates streaming tokens with deterministic shortcut for exact arithmetic and document grounding."""
        # Check Unified Agent Execution Engine for operational tasks and security checks
        task_analysis = self.agent_engine.understand_task(prompt)
        intent = task_analysis["intent"]

        if intent in (
            TaskIntent.SECURITY_VIOLATION,
            TaskIntent.MULTI_STEP_TASK,
            TaskIntent.DESKTOP_OPERATION,
            TaskIntent.FILE_OPERATION,
            TaskIntent.CODE_ANALYSIS,
        ):
            plan = self.agent_engine.create_plan(prompt, task_analysis)
            report = await self.agent_engine.execute_plan(
                plan,
                approval_token=approval_token,
                user_id=user_id,
            )
            lines = report.final_output.split("\n")
            for idx, line in enumerate(lines):
                yield {"token_index": idx, "text": line + "\n", "is_final": False}
                await asyncio.sleep(0.01)
            yield {
                "token_index": len(lines),
                "text": "",
                "is_final": True,
                "execution_status": report.status,
                "approval_ids": report.approval_ids,
                "pending_approvals": report.pending_approvals,
                "verification": {
                    "execution_status": report.status,
                    "verified": report.verified,
                    "summary": report.verification_summary,
                    "approval_ids": report.approval_ids,
                },
            }
            return

        # Check deterministic arithmetic shortcut
        if use_deterministic_tools:
            route_res = self.model_router.route_request(prompt)
            if route_res.get("is_deterministic_arithmetic"):
                det = self.calculator.extract_and_evaluate(prompt)
                if det:
                    # Stream precomputed deterministic explanation
                    lines = det["formatted_output"].split("\n")
                    idx = 0
                    for line in lines:
                        yield {"token_index": idx, "text": line + "\n", "is_final": False}
                        idx += 1
                        await asyncio.sleep(0.01)
                    yield {"token_index": idx, "text": "", "is_final": True}
                    return

        # Check document grounding & workspace security
        effective_prompt = prompt
        effective_system_prompt = system_prompt
        doc_grounding = await self.document_resolver.resolve_document_grounding(prompt)

        if doc_grounding:
            if "security_error" in doc_grounding:
                yield {"token_index": 0, "text": doc_grounding["security_error"], "is_final": True}
                return
            elif "missing_file_error" in doc_grounding:
                yield {"token_index": 0, "text": doc_grounding["missing_file_error"], "is_final": True}
                return
            elif "grounded_prefix" in doc_grounding:
                effective_prompt = f"{doc_grounding['grounded_prefix']}\nUser Request: {prompt}"
                sys_inst = doc_grounding["system_instruction"]
                effective_system_prompt = f"{effective_system_prompt}\n{sys_inst}" if effective_system_prompt else sys_inst

        async for chunk in self.streaming_engine.stream_tokens(
            effective_prompt,
            model,
            provider,
            messages=messages,
            system_prompt=effective_system_prompt,
            max_tokens=max_tokens,
        ):
            yield chunk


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
