"""Download Manager managing safe workspace-contained browser downloads."""

from pathlib import Path
from typing import Any, Dict, List
from urllib.parse import urljoin
import httpx
import structlog

from app.ai.automation.navigation_engine import resolve_and_validate_browser_url
from app.security.workspace_guard import WorkspaceSecurityGuard

logger = structlog.get_logger("download_manager")

MAX_DOWNLOAD_BYTES = 50 * 1024 * 1024  # 50 MiB cap
MAX_REDIRECTS = 5


class DownloadManager:
    """Executes HTTP/HTTPS file downloads strictly within authorized workspace boundaries."""

    def __init__(self, download_dir: str = "data/downloads", allow_loopback: bool = False) -> None:
        self._guard = WorkspaceSecurityGuard()
        self.download_dir = str(self._guard.resolve_workspace_path(download_dir))
        self.allow_loopback = allow_loopback
        self._downloads: List[Dict[str, Any]] = []

    async def handle_download(self, url: str, filename: str) -> str:
        """Validates URL, DNS resolution, manual redirect hops, and workspace destination, then streams bytes."""
        candidate = Path(filename)
        if not candidate.is_absolute() and "/" not in filename and "\\" not in filename:
            resolved_target = self._guard.resolve_workspace_path(str(Path(self.download_dir) / filename))
        else:
            resolved_target = self._guard.resolve_workspace_path(filename)

        resolved_target.parent.mkdir(parents=True, exist_ok=True)

        current_url, _ = resolve_and_validate_browser_url(
            url, allow_about_blank=False, allow_loopback=self.allow_loopback
        )

        total_bytes = 0
        chunks: List[bytes] = []
        # Disable automatic redirects and validate every hop before connecting
        async with httpx.AsyncClient(follow_redirects=False, timeout=30.0) as client:
            for _hop in range(MAX_REDIRECTS + 1):
                current_url, _ = resolve_and_validate_browser_url(
                    current_url, allow_about_blank=False, allow_loopback=self.allow_loopback
                )
                async with client.stream("GET", current_url) as resp:
                    if resp.status_code in {301, 302, 303, 307, 308}:
                        location = resp.headers.get("location")
                        if not location:
                            raise ValueError(f"Redirect response ({resp.status_code}) missing Location header.")
                        next_url = urljoin(current_url, location)
                        resolve_and_validate_browser_url(
                            next_url, allow_about_blank=False, allow_loopback=self.allow_loopback
                        )
                        current_url = next_url
                        continue

                    resp.raise_for_status()
                    async for chunk in resp.aiter_bytes(chunk_size=65536):
                        total_bytes += len(chunk)
                        if total_bytes > MAX_DOWNLOAD_BYTES:
                            raise ValueError(f"Download exceeds maximum allowed size ({MAX_DOWNLOAD_BYTES} bytes).")
                        chunks.append(chunk)
                    break
            else:
                raise ValueError(f"Download exceeded maximum redirect hops ({MAX_REDIRECTS}).")

        resolved_target.write_bytes(b"".join(chunks))

        record = {
            "url": current_url,
            "filename": resolved_target.name,
            "path": str(resolved_target),
            "size_bytes": total_bytes,
            "status": "completed",
        }
        self._downloads.append(record)
        logger.info("Saved verified workspace download", url=current_url, path=str(resolved_target), size_bytes=total_bytes)
        return str(resolved_target)

    async def list_downloads(self) -> List[Dict[str, Any]]:
        """List tracked downloads."""
        return list(self._downloads)
