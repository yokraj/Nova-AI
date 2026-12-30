"""Memory Intelligence 2.0 helpers (V1.6.7).

Provides pure, deterministic helpers for:
- Normalization and exact duplicate fingerprinting
- Safe timezone-aware expiration checks (handles naive SQLite timestamps)
- Contradiction/confidence update guards (never silently overwrite confirmed/pinned memories)
"""

from datetime import datetime, timezone
import hashlib
import re
from typing import Any, Iterable, Optional, Tuple


def normalize_memory_text(text: str) -> str:
    return re.sub(r"\s+", " ", (text or "").strip()).lower()


def content_fingerprint(text: str) -> str:
    return hashlib.sha256(normalize_memory_text(text).encode("utf-8")).hexdigest()


def ensure_utc(dt: Optional[datetime]) -> Optional[datetime]:
    if dt is None:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def is_memory_expired(
    expires_at: Optional[datetime],
    is_pinned: bool = False,
    now: Optional[datetime] = None,
) -> bool:
    """Returns True only when a non-pinned memory's expires_at timestamp has passed."""
    if is_pinned or expires_at is None:
        return False
    ref_now = ensure_utc(now) or datetime.now(timezone.utc)
    exp_utc = ensure_utc(expires_at)
    return exp_utc is not None and exp_utc <= ref_now


def find_exact_duplicate(
    entries: Iterable[Any],
    content: str,
    exclude_id: Optional[str] = None,
) -> Optional[Any]:
    """Finds an active (non-archived, non-expired) exact normalized duplicate."""
    target_fp = content_fingerprint(content)
    for entry in entries:
        if exclude_id and getattr(entry, "id", None) == exclude_id:
            continue
        if getattr(entry, "is_archived", False):
            continue
        if is_memory_expired(getattr(entry, "expires_at", None), bool(getattr(entry, "is_pinned", False))):
            continue
        existing_content = getattr(entry, "content", "") or ""
        if content_fingerprint(existing_content) == target_fp:
            return entry
    return None


def classify_memory_update(
    existing_content: str,
    new_content: str,
    existing_confidence: float = 1.0,
    new_confidence: float = 1.0,
    is_pinned: bool = False,
    explicit_user: bool = False,
) -> Tuple[str, str]:
    """Decides whether updating an existing memory is safe.

    Returns (decision, reason) where decision is one of:
    - "skip_duplicate": normalized content is identical
    - "allow_update": explicit user edit or confidence >= existing on unpinned memory
    - "require_confirmation": uncertain/lower-confidence update against confirmed/pinned memory
    """
    if content_fingerprint(existing_content) == content_fingerprint(new_content):
        return "skip_duplicate", "EXACT_DUPLICATE_CONTENT"
    if explicit_user:
        return "allow_update", "EXPLICIT_USER_UPDATE"
    if is_pinned and new_confidence < 1.0:
        return "require_confirmation", "PINNED_MEMORY_PROTECTED"
    if new_confidence < existing_confidence:
        return "require_confirmation", "LOWER_CONFIDENCE_CONFLICT"
    return "allow_update", "EQUAL_OR_HIGHER_CONFIDENCE"
