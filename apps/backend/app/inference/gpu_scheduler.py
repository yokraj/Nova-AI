"""GPU Scheduler Module.

Probes actual local GPU (nvidia-smi) and host RAM (psutil), models local Ollama
footprints, classifies model placement with safety headroom, plans priority-based
eviction, and provides hardware-grounded startup diagnostics and default model choice.
"""

from dataclasses import dataclass
from enum import Enum
import logging
import subprocess
from typing import Any, Dict, Iterable, List, Optional, Tuple
import structlog

from app.inference.config import (
    DEFAULT_GPU_NAME,
    DEFAULT_MODEL,
    DEFAULT_VRAM_FREE_MB,
    DEFAULT_VRAM_TOTAL_MB,
    InferenceConfig,
)

try:
    import psutil
except ImportError:  # pragma: no cover - optional fallback when psutil unavailable
    psutil = None  # type: ignore[assignment]

logger = structlog.get_logger(__name__)
gpu_diag_logger = logging.getLogger("nova.gpu")

VRAM_HEADROOM_RATIO = 0.10
RAM_HEADROOM_RATIO = 0.15


class Placement(str, Enum):
    """Feasibility classification for a local model against host GPU and RAM."""

    VRAM = "VRAM"
    CPU = "CPU"
    SPLIT = "SPLIT"
    UNPLACEABLE = "UNPLACEABLE"


@dataclass(frozen=True)
class ModelSpec:
    """Metadata and memory footprint specification for a local model."""

    name: str
    size_mib: int
    priority: int
    requires_vram: bool = True
    chat_capable: bool = True


@dataclass(frozen=True)
class GPUInfo:
    """Observed GPU capacity snapshot in MiB."""

    gpu_id: int
    device_name: str
    vram_total_mb: int
    vram_free_mb: int

    @property
    def vram_used_mb(self) -> int:
        return max(0, self.vram_total_mb - self.vram_free_mb)


@dataclass(frozen=True)
class RAMInfo:
    """Observed host system RAM snapshot in MiB."""

    total_mb: int
    available_mb: int

    @property
    def used_mb(self) -> int:
        return max(0, self.total_mb - self.available_mb)


MODEL_REGISTRY: Tuple[ModelSpec, ...] = (
    ModelSpec(name="nomic-embed-text:latest", size_mib=274, priority=1, requires_vram=False, chat_capable=False),
    ModelSpec(name="qwen3:4b", size_mib=2500, priority=2, requires_vram=True, chat_capable=True),
    ModelSpec(name="moondream:latest", size_mib=1740, priority=3, requires_vram=True, chat_capable=False),
    ModelSpec(name="qwen3:8b", size_mib=5230, priority=4, requires_vram=False, chat_capable=True),
)


def _fallback_gpu(config: Optional[InferenceConfig] = None) -> GPUInfo:
    cfg = config or InferenceConfig()
    total = int(cfg.max_vram_reservation_mb or DEFAULT_VRAM_TOTAL_MB)
    free = min(total, int(cfg.fallback_vram_free_mb or DEFAULT_VRAM_FREE_MB))
    name = cfg.fallback_gpu_name or DEFAULT_GPU_NAME
    return GPUInfo(gpu_id=0, device_name=name, vram_total_mb=total, vram_free_mb=free)


def query_gpu(config: Optional[InferenceConfig] = None) -> List[GPUInfo]:
    """Queries local NVIDIA GPU name, total VRAM, and free VRAM via nvidia-smi."""
    try:
        proc = subprocess.run(
            [
                "nvidia-smi",
                "--query-gpu=name,memory.total,memory.free",
                "--format=csv,noheader,nounits",
            ],
            shell=False,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            text=True,
            timeout=3,
            check=False,
        )
        # Re-run cleanly with stderr suppressed as specified if anything noisy appeared, or rely on capture_output
        if proc.returncode == 0 and proc.stdout:
            gpus: List[GPUInfo] = []
            for idx, line in enumerate(proc.stdout.strip().splitlines()):
                parts = [p.strip() for p in line.split(",")]
                if len(parts) < 3:
                    continue
                name = parts[0]
                total_mb = int(float(parts[1]))
                free_mb = int(float(parts[2]))
                gpus.append(GPUInfo(gpu_id=idx, device_name=name, vram_total_mb=total_mb, vram_free_mb=free_mb))
            if gpus:
                return gpus
    except Exception:
        pass
    return [_fallback_gpu(config)]


def query_ram() -> RAMInfo:
    """Queries host physical RAM total and available capacity in MiB."""
    if psutil is not None:
        try:
            vm = psutil.virtual_memory()
            return RAMInfo(
                total_mb=max(1, int(vm.total // (1024 * 1024))),
                available_mb=max(0, int(vm.available // (1024 * 1024))),
            )
        except Exception:
            pass
    return RAMInfo(total_mb=12288, available_mb=4096)


def _usable_vram_mb(gpu: GPUInfo) -> int:
    return max(0, gpu.vram_free_mb - int(gpu.vram_total_mb * VRAM_HEADROOM_RATIO))


def _usable_ram_mb(ram: RAMInfo) -> int:
    return max(0, ram.available_mb - int(ram.total_mb * RAM_HEADROOM_RATIO))


def classify_placement(spec: ModelSpec, gpu: GPUInfo, ram: RAMInfo) -> Placement:
    """Classifies model placement using 10% VRAM and 15% RAM safety headroom."""
    usable_vram = _usable_vram_mb(gpu)
    usable_ram = _usable_ram_mb(ram)

    if spec.size_mib <= usable_vram:
        return Placement.VRAM
    if not spec.requires_vram and spec.size_mib <= usable_ram:
        return Placement.CPU
    if usable_vram > 0 and (usable_vram + usable_ram) >= spec.size_mib:
        return Placement.SPLIT
    return Placement.UNPLACEABLE


def plan_eviction(
    requested: ModelSpec,
    loaded: Iterable[ModelSpec],
    gpu: GPUInfo,
) -> List[str]:
    """Plans eviction of lowest-priority loaded models until requested fits usable VRAM."""
    usable_vram = _usable_vram_mb(gpu)
    if requested.size_mib <= usable_vram:
        return []

    candidates = sorted(
        (m for m in loaded if m.name != requested.name),
        key=lambda m: (m.priority, m.size_mib),
        reverse=True,
    )
    evicted: List[str] = []
    reclaimed = 0
    for candidate in candidates:
        evicted.append(candidate.name)
        reclaimed += candidate.size_mib
        if usable_vram + reclaimed >= requested.size_mib:
            break
    return evicted


def recommended_default_model(
    gpu: Optional[GPUInfo] = None,
    ram: Optional[RAMInfo] = None,
    models: Iterable[ModelSpec] = MODEL_REGISTRY,
) -> str:
    """Selects highest-priority chat-capable model fitting usable VRAM, or smallest chat model."""
    active_gpu = gpu or query_gpu()[0]
    active_ram = ram or query_ram()

    chat_models = [m for m in models if m.chat_capable]
    if not chat_models:
        return DEFAULT_MODEL

    vram_fitting = sorted(
        (m for m in chat_models if classify_placement(m, active_gpu, active_ram) == Placement.VRAM),
        key=lambda m: m.priority,
    )
    if vram_fitting:
        return vram_fitting[0].name

    smallest = min(chat_models, key=lambda m: (m.size_mib, m.priority))
    return smallest.name


def diagnose_startup(
    gpu: Optional[GPUInfo] = None,
    ram: Optional[RAMInfo] = None,
    models: Iterable[ModelSpec] = MODEL_REGISTRY,
) -> str:
    """Generates a hardware-accurate startup feasibility diagnostic report."""
    active_gpu = gpu or query_gpu()[0]
    active_ram = ram or query_ram()
    usable_vram = _usable_vram_mb(active_gpu)
    usable_ram = _usable_ram_mb(active_ram)
    rec = recommended_default_model(active_gpu, active_ram, models)

    lines = [
        f"GPU: {active_gpu.device_name} — {active_gpu.vram_total_mb} MiB total, "
        f"{active_gpu.vram_free_mb} MiB free ({usable_vram} MiB usable after 10% headroom)",
        f"RAM: {active_ram.total_mb} MiB total, {active_ram.available_mb} MiB free "
        f"({usable_ram} MiB usable after 15% headroom)",
    ]
    for spec in sorted(models, key=lambda m: m.priority):
        placement = classify_placement(spec, active_gpu, active_ram)
        flag = ""
        if placement in (Placement.SPLIT, Placement.CPU, Placement.UNPLACEABLE) and spec.chat_capable:
            flag = " [THRASH RISK: exceeds usable VRAM; opt-in CPU/split only]"
        lines.append(
            f"  - {spec.name}: {spec.size_mib} MiB (priority={spec.priority}, chat={spec.chat_capable}) "
            f"-> {placement.value}{flag}"
        )
    lines.append(f"Recommended default: {rec}")
    return "\n".join(lines)


class GPUScheduler:
    """Hardware-grounded GPU Scheduler tracking real VRAM/RAM availability."""

    def __init__(self, config: Optional[InferenceConfig] = None) -> None:
        self.config = config or InferenceConfig()
        self._gpu_infos = query_gpu(self.config)
        self.ram_info = query_ram()
        self.gpu_devices: List[Dict[str, Any]] = [
            {
                "gpu_id": g.gpu_id,
                "device_name": g.device_name,
                "vram_total_mb": g.vram_total_mb,
                "vram_used_mb": g.vram_used_mb,
                "vram_free_mb": g.vram_free_mb,
            }
            for g in self._gpu_infos
        ]
        logger.info(
            "gpu_scheduler_initialized",
            available_gpus=len(self.gpu_devices),
            primary_gpu=self.gpu_devices[0]["device_name"] if self.gpu_devices else "none",
            vram_total_mb=self.gpu_devices[0]["vram_total_mb"] if self.gpu_devices else 0,
            vram_free_mb=self.gpu_devices[0]["vram_free_mb"] if self.gpu_devices else 0,
        )

    def allocate_gpu(self, vram_required_mb: int) -> Dict[str, Any]:
        """Allocates GPU device for model execution or triggers CPU fallback."""
        for dev in self.gpu_devices:
            available_vram = dev["vram_total_mb"] - dev["vram_used_mb"]
            if available_vram >= vram_required_mb:
                dev["vram_used_mb"] += vram_required_mb
                dev["vram_free_mb"] = max(0, dev["vram_total_mb"] - dev["vram_used_mb"])
                logger.info("gpu_allocated", gpu_id=dev["gpu_id"], vram_allocated_mb=vram_required_mb)
                return {
                    "allocated": True,
                    "gpu_id": dev["gpu_id"],
                    "device_name": dev["device_name"],
                    "fallback_to_cpu": False,
                }

        logger.info("gpu_allocation_fallback_cpu", required_mb=vram_required_mb)
        return {
            "allocated": False,
            "gpu_id": -1,
            "device_name": "CPU Fallback",
            "fallback_to_cpu": True,
        }

    def release_gpu(self, gpu_id: int, vram_released_mb: int) -> None:
        """Releases VRAM allocation on GPU device."""
        for dev in self.gpu_devices:
            if dev["gpu_id"] == gpu_id:
                dev["vram_used_mb"] = max(0, dev["vram_used_mb"] - vram_released_mb)
                dev["vram_free_mb"] = max(0, dev["vram_total_mb"] - dev["vram_used_mb"])
                logger.info("gpu_released", gpu_id=gpu_id, vram_freed_mb=vram_released_mb)
                break


if __name__ == "__main__":
    print(diagnose_startup())
