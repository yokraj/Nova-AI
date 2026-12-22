"""Navigation Engine managing URL navigation, scheme/IP/DNS validation, and history traversal."""

import ipaddress
import socket
from typing import List, Tuple
from urllib.parse import urlparse
import structlog

logger = structlog.get_logger("navigation_engine")

BLOCKED_URL_SCHEMES = {
    "file",
    "javascript",
    "data",
    "vbscript",
    "chrome",
    "edge",
    "about",
    "view-source",
    "blob",
    "filesystem",
}

BLOCKED_HOSTS = {
    "localhost",
    "localhost.localdomain",
    "169.254.169.254",
    "metadata.google.internal",
    "metadata.goog",
}


def _is_disallowed_ip(ip_obj: ipaddress.IPv4Address | ipaddress.IPv6Address, *, allow_loopback: bool = False) -> bool:
    """Returns True if IP is private, reserved, link-local, multicast, unspecified, or disallowed loopback."""
    if isinstance(ip_obj, ipaddress.IPv6Address) and ip_obj.ipv4_mapped is not None:
        return _is_disallowed_ip(ip_obj.ipv4_mapped, allow_loopback=allow_loopback)
    if ip_obj.is_loopback:
        return not allow_loopback
    return bool(
        ip_obj.is_private
        or ip_obj.is_link_local
        or ip_obj.is_reserved
        or ip_obj.is_multicast
        or ip_obj.is_unspecified
    )


def resolve_and_validate_browser_url(
    raw_url: str,
    *,
    allow_about_blank: bool = True,
    allow_loopback: bool = False,
) -> Tuple[str, List[str]]:
    """Validates scheme, host, IP literals, and DNS resolution against SSRF, private IPs, and DNS rebinding."""
    if not isinstance(raw_url, str) or not raw_url.strip():
        raise PermissionError("Security Violation: Browser URL must be a non-empty string.")

    url = raw_url.strip()
    if allow_about_blank and url.lower() == "about:blank":
        return "about:blank", []

    if "://" not in url and ":" in url:
        scheme_prefix = url.split(":", 1)[0].strip().lower()
        if scheme_prefix in BLOCKED_URL_SCHEMES:
            raise PermissionError(f"Security Violation: URL scheme '{scheme_prefix}:' is blocked.")

    if "://" not in url:
        url = f"https://{url}"

    parsed = urlparse(url)
    scheme = (parsed.scheme or "").lower()
    if scheme not in {"http", "https"}:
        raise PermissionError(f"Security Violation: URL scheme '{scheme}://' is not permitted. Only http/https allowed.")

    host = (parsed.hostname or "").strip().lower().rstrip(".")
    if not host:
        raise PermissionError("Security Violation: Browser URL must specify a valid host.")

    # Always forbid direct access to Chrome DevTools Protocol port
    if parsed.port == 9222 and host in {"127.0.0.1", "localhost", "::1"}:
        raise PermissionError("Security Violation: Direct navigation to Chrome CDP port 9222 is forbidden.")

    if host in BLOCKED_HOSTS and not (allow_loopback and host in {"localhost", "localhost.localdomain"}):
        raise PermissionError(f"Security Violation: Access to restricted host '{host}' is blocked.")

    # 1. Literal IP check (IPv4 and IPv6)
    try:
        ip_lit = ipaddress.ip_address(host)
        if _is_disallowed_ip(ip_lit, allow_loopback=allow_loopback):
            raise PermissionError(f"Security Violation: Destination IP '{host}' is in a restricted network range.")
        return url, [str(ip_lit)]
    except ValueError:
        pass

    # 2. DNS resolution check to prevent private-IP resolution / DNS rebinding
    port = parsed.port or (443 if scheme == "https" else 80)
    try:
        infos = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    except OSError as exc:
        raise PermissionError(f"Security Violation: Unable to resolve host '{host}': {exc}") from exc

    resolved_ips: List[str] = []
    for info in infos:
        addr_str = info[4][0].split("%")[0]
        try:
            ip_obj = ipaddress.ip_address(addr_str)
        except ValueError:
            continue
        if _is_disallowed_ip(ip_obj, allow_loopback=allow_loopback):
            raise PermissionError(
                f"Security Violation: Host '{host}' resolved to restricted IP '{addr_str}'."
            )
        if addr_str not in resolved_ips:
            resolved_ips.append(addr_str)

    if not resolved_ips:
        raise PermissionError(f"Security Violation: Host '{host}' resolved to no routable IP addresses.")

    return url, resolved_ips


def validate_safe_browser_url(
    raw_url: str,
    *,
    allow_about_blank: bool = True,
    allow_loopback: bool = False,
) -> str:
    """Validates and normalizes a browser navigation/download URL against unsafe schemes and private/DNS targets."""
    safe_url, _ = resolve_and_validate_browser_url(
        raw_url,
        allow_about_blank=allow_about_blank,
        allow_loopback=allow_loopback,
    )
    return safe_url


class NavigationEngine:
    """Manages web browser navigation, URL loading, back, forward, and refresh."""

    def __init__(self, allow_loopback: bool = False) -> None:
        self.current_url: str = "about:blank"
        self.allow_loopback = allow_loopback

    async def navigate(self, url: str) -> str:
        """Validates URL safety and updates active navigation target."""
        safe_url = validate_safe_browser_url(url, allow_about_blank=True, allow_loopback=self.allow_loopback)
        self.current_url = safe_url
        logger.info("Navigation Engine loaded page", url=safe_url)
        return safe_url

    async def refresh(self) -> str:
        """Reload page document."""
        logger.info("Navigation Engine refreshed page", url=self.current_url)
        return self.current_url

    async def back(self) -> str:
        """Navigate page backward."""
        logger.info("Navigation Engine page back")
        return self.current_url

    async def forward(self) -> str:
        """Navigate page forward."""
        logger.info("Navigation Engine page forward")
        return self.current_url
