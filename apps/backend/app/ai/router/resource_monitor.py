"""Resource Monitor validates system resource boundaries using live hardware telemetry."""

from typing import Dict
from app.ai.router.exceptions import ResourceLimitError
from app.inference.gpu_scheduler import (
    MODEL_REGISTRY,
    Placement,
    classify_placement,
    query_gpu,
    query_ram,
)

try:
    import psutil
except ImportError:  # pragma: no cover - optional fallback
    psutil = None  # type: ignore[assignment]


class ResourceMonitor:
    """Tracks live CPU, RAM, and GPU memory metrics, enforcing real hardware bounds."""

    def __init__(self, available_ram_gb: float | None = None) -> None:
        if available_ram_gb is not None:
            self.available_ram_gb = float(available_ram_gb)
        else:
            ram = query_ram()
            self.available_ram_gb = round(ram.total_mb / 1024.0, 2)

    def check_resource_limits(self, model_name: str) -> None:
        """Raises ResourceLimitError if the model cannot be placed on real GPU/RAM."""
        ram = query_ram()
        gpu_list = query_gpu()
        gpu = gpu_list[0]

        spec = next((m for m in MODEL_REGISTRY if m.name == model_name), None)
        if spec is not None:
            placement = classify_placement(spec, gpu, ram)
            if placement == Placement.UNPLACEABLE:
                raise ResourceLimitError(
                    f"Resource Limit Exceeded: Model '{model_name}' ({spec.size_mib} MiB) cannot fit "
                    f"usable VRAM ({gpu.vram_free_mb} MiB free on {gpu.device_name}) or RAM ({ram.available_mb} MiB free)."
                )
            return

        # Fallback estimate for unregistered model tags
        model_size_gb = {
            "qwen3:4b": 2.5,
            "moondream": 1.74,
            "moondream:latest": 1.74,
            "nomic-embed-text": 0.27,
            "nomic-embed-text:latest": 0.27,
            "qwen2.5-coder": 6.0,
            "deepseek-r1-distill-qwen": 8.0,
            "llama3": 6.0,
            "qwen2.5-vl": 8.0,
        }
        required_gb = model_size_gb.get(model_name, 5.2)
        total_budget_gb = (gpu.vram_free_mb + ram.available_mb) / 1024.0
        if required_gb > total_budget_gb and required_gb > self.available_ram_gb:
            raise ResourceLimitError(
                f"Resource Limit Exceeded: Model '{model_name}' requires ~{required_gb:.1f}GB, "
                f"exceeding available memory ({total_budget_gb:.1f}GB)."
            )

    def get_system_usage(self) -> Dict[str, float]:
        """Returns live host CPU, RAM, and GPU VRAM usage stats."""
        ram = query_ram()
        gpu = query_gpu()[0]
        cpu_pct = float(psutil.cpu_percent(interval=None)) if psutil is not None else 0.0
        return {
            "cpu_usage_pct": round(cpu_pct, 2),
            "ram_usage_gb": round(ram.used_mb / 1024.0, 2),
            "ram_total_gb": round(ram.total_mb / 1024.0, 2),
            "gpu_vram_usage_gb": round(gpu.vram_used_mb / 1024.0, 2),
            "gpu_vram_total_gb": round(gpu.vram_total_mb / 1024.0, 2),
        }
