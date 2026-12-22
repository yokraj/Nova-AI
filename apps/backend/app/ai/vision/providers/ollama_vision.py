"""Ollama Vision Provider forwards image payloads to local multimodal LLMs."""

from __future__ import annotations

import base64
import logging
import os
import struct
import time
from pathlib import Path
from typing import TYPE_CHECKING, Any, Dict, List, Optional, Tuple

import httpx

from app.ai.vision.exceptions import ImageProcessingError, VisionEngineError
from app.ai.vision.interfaces import IVisionProvider
from app.ai.vision.models import (
    ActionPlan,
    ColorPalette,
    OCRResult,
    ScreenAnalysis,
    ScreenshotMetadata,
    VisionMetrics,
    VisionRequest,
    VisionResponse,
)
from app.ai.vision.utils import image_to_base64
from app.inference.gpu_scheduler import MODEL_REGISTRY, ModelSpec, plan_eviction, query_gpu

if TYPE_CHECKING:
    from PIL import Image as PILImageType
else:
    PILImageType = Any

logger = logging.getLogger("nova.vision.ollama")


def _probe_image_dimensions(raw_bytes: bytes) -> Tuple[int, int, str]:
    """Extracts width, height, and format from PNG/JPEG headers without requiring Pillow."""
    if len(raw_bytes) >= 24 and raw_bytes[:8] == b"\x89PNG\r\n\x1a\n":
        w, h = struct.unpack(">II", raw_bytes[16:24])
        return int(w), int(h), "png"
    if len(raw_bytes) >= 10 and raw_bytes[:2] == b"\xff\xd8":
        return 0, 0, "jpeg"
    return 0, 0, "png"


class OllamaVisionProvider(IVisionProvider):
    """Integrates local multimodal models (default ``moondream:latest``) via Ollama REST API."""

    def __init__(
        self,
        model_name: str = "moondream:latest",
        base_url: Optional[str] = None,
        timeout_seconds: float = 30.0,
    ) -> None:
        self.model_name = model_name
        resolved_base = base_url or os.getenv("OLLAMA_HOST", "http://127.0.0.1:11434")
        self.base_url = resolved_base.rstrip("/")
        self.timeout_seconds = timeout_seconds

    @staticmethod
    def _prepare_base64_from_image(image: PILImageType, max_edge: int = 1024) -> str:
        """Downscales oversized PIL images before encoding for low-latency RTX 3050 inference."""
        try:
            from PIL import Image as PILImage

            img = image
            w, h = getattr(img, "size", (0, 0))
            if w > max_edge or h > max_edge:
                scale = max_edge / float(max(w, h))
                new_size = (max(1, int(w * scale)), max(1, int(h * scale)))
                resample = getattr(getattr(PILImage, "Resampling", PILImage), "LANCZOS", 1)
                img = img.resize(new_size, resample=resample)
            if getattr(img, "mode", "RGB") not in ("RGB", "L"):
                img = img.convert("RGB")
            return image_to_base64(img, format="PNG")
        except Exception as exc:
            raise VisionEngineError(f"Failed to encode image payload for Ollama vision: {exc}") from exc

    async def _ensure_vram_capacity(self) -> None:
        """Evicts lower-priority loaded Ollama models when VRAM headroom is tight."""
        target_spec = next(
            (m for m in MODEL_REGISTRY if m.name == self.model_name or m.name.split(":")[0] == self.model_name.split(":")[0]),
            ModelSpec(name=self.model_name, size_mib=1740, priority=3, requires_vram=True, chat_capable=False),
        )
        try:
            async with httpx.AsyncClient(timeout=2.0) as client:
                ps_res = await client.get(f"{self.base_url}/api/ps")
                if ps_res.status_code != 200:
                    return
                running = ps_res.json().get("models", [])
                if not running:
                    return

                loaded_specs: List[ModelSpec] = []
                registry_by_name = {m.name: m for m in MODEL_REGISTRY}
                for entry in running:
                    name = entry.get("name", "")
                    if not name:
                        continue
                    if name == target_spec.name or name == self.model_name:
                        return
                    if name in registry_by_name:
                        loaded_specs.append(registry_by_name[name])
                    else:
                        vram_mib = max(256, int(entry.get("size_vram", 0) // (1024 * 1024)))
                        loaded_specs.append(
                            ModelSpec(name=name, size_mib=vram_mib, priority=99, requires_vram=False, chat_capable=False)
                        )

                gpu = query_gpu()
                evict_list = plan_eviction(target_spec, loaded_specs, gpu)
                for evict_name in evict_list:
                    logger.info("Evicting Ollama model %s from VRAM before running %s", evict_name, self.model_name)
                    await client.post(
                        f"{self.base_url}/api/generate",
                        json={"model": evict_name, "prompt": "", "keep_alive": 0},
                    )
        except Exception as exc:
            logger.debug("Skipping pre-vision VRAM eviction check: %s", exc)

    async def _generate_from_base64(self, b64_img: str, prompt: str) -> str:
        """Executes a multimodal /api/generate request against local Ollama."""
        if not b64_img:
            raise VisionEngineError("Empty base64 image payload supplied to OllamaVisionProvider.")

        await self._ensure_vram_capacity()

        payload: Dict[str, Any] = {
            "model": self.model_name,
            "prompt": prompt,
            "images": [b64_img],
            "stream": False,
        }
        try:
            async with httpx.AsyncClient(timeout=self.timeout_seconds) as client:
                res = await client.post(f"{self.base_url}/api/generate", json=payload)
        except httpx.HTTPError as exc:
            raise VisionEngineError(f"Ollama vision request failed ({self.model_name}): {exc}") from exc

        if res.status_code != 200:
            raise VisionEngineError(
                f"Ollama vision returned HTTP {res.status_code} for model {self.model_name}: {res.text[:200]}"
            )

        data = res.json()
        text = str(data.get("response", "")).strip()
        if not text:
            raise VisionEngineError(f"Ollama vision returned an empty response for model {self.model_name}.")
        return text

    async def analyze_image(self, request: VisionRequest) -> VisionResponse:
        """Loads/captures the image and runs real multimodal analysis via Ollama moondream."""
        started = time.perf_counter()
        raw_bytes: Optional[bytes] = None
        w, h, fmt = 0, 0, "png"
        colors = ColorPalette(dominant_colors=[], theme="dark", brightness=0.0, contrast=0.0)

        if request.image_bytes is not None:
            raw_bytes = request.image_bytes
            w, h, fmt = _probe_image_dimensions(raw_bytes)
        elif request.image_path is not None:
            p = Path(request.image_path)
            if not p.exists():
                raise ImageProcessingError(f"Target image path does not exist: {request.image_path}")
            raw_bytes = p.read_bytes()
            w, h, fmt = _probe_image_dimensions(raw_bytes)
        else:
            from app.ai.vision.image_loader import ImageLoader
            from app.ai.vision.screenshot_manager import ScreenshotManager

            mgr = ScreenshotManager()
            img = mgr.capture_region(request.region) if request.region is not None else mgr.capture_screen()
            w, h = getattr(img, "size", (0, 0))
            fmt = (getattr(img, "format", None) or "png").lower()
            b64_img = self._prepare_base64_from_image(img)
            raw_bytes = base64.b64decode(b64_img) if b64_img else b""

        load_ms = round((time.perf_counter() - started) * 1000.0, 2)

        b64_img = base64.b64encode(raw_bytes).decode("utf-8") if raw_bytes else ""
        try:
            from app.ai.vision.color_analyzer import ColorAnalyzer
            from app.ai.vision.image_loader import ImageLoader

            pil_img = ImageLoader().load(image_bytes=raw_bytes)
            if getattr(pil_img, "size", (0, 0)) != (0, 0) and (w == 0 or h == 0):
                w, h = pil_img.size
            scaled_b64 = self._prepare_base64_from_image(pil_img)
            if scaled_b64:
                b64_img = scaled_b64
            colors = ColorAnalyzer().analyze_colors(pil_img)
        except Exception:
            # Continue using verified raw image bytes when Pillow is unavailable or mocked without encode
            pass

        prompt = str(
            request.options.get("prompt")
            or request.options.get("question")
            or "Describe what is visible on this image concisely, including key UI elements, windows, and readable text."
        )

        det_start = time.perf_counter()
        description = await self._generate_from_base64(b64_img, prompt)
        det_ms = round((time.perf_counter() - det_start) * 1000.0, 2)
        total_ms = round((time.perf_counter() - started) * 1000.0, 2)

        return VisionResponse(
            status="success",
            metadata=ScreenshotMetadata(width=w, height=h, format=fmt),
            analysis=ScreenAnalysis(elements=[], objects=[], layout_root=None),
            ocr=OCRResult(blocks=[], full_text=description, confidence=1.0),
            colors=colors,
            action_plan=ActionPlan(steps=[], confidence=1.0),
            metrics=VisionMetrics(
                load_time=load_ms,
                detection_time=det_ms,
                pipeline_time=total_ms,
            ),
        )

    async def describe_screen(self, image: PILImageType) -> str:
        """Asynchronously describes screen contents using local Ollama moondream."""
        b64_img = self._prepare_base64_from_image(image)
        return await self._generate_from_base64(
            b64_img,
            "Describe what is visible on this screen cleanly and concisely, noting active applications, dialogs, buttons, and any readable text.",
        )

    async def answer_visual_question(self, image: PILImageType, question: str) -> str:
        """Queries local Ollama moondream to answer a specific question about the image."""
        b64_img = self._prepare_base64_from_image(image)
        return await self._generate_from_base64(b64_img, question)
