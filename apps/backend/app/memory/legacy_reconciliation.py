"""Safe, idempotent, non-destructive reconciliation helper for legacy `memories` -> `memory_entries`.

Invariants:
- Never guesses ownership or assigns records to an arbitrary user.
- Only migrates rows whose metadata_json carries a verified owner ID matching an existing `users.id`.
- Idempotent via `metadata_json["legacy_memory_id"]` deduplication.
- Never deletes or mutates rows in the legacy `memories` table.
"""

import json
import sqlite3
import uuid
from datetime import datetime, timezone
from typing import Any, Dict


OWNER_KEYS = ("user_id", "owner_id", "created_by", "sub")


def reconcile_legacy_memories(db_path: str, dry_run: bool = False) -> Dict[str, Any]:
    con = sqlite3.connect(db_path)
    try:
        valid_users = {r[0] for r in con.execute("SELECT id FROM users").fetchall()}
        existing_legacy_ids = set()
        for (meta_raw,) in con.execute("SELECT metadata_json FROM memory_entries").fetchall():
            if not meta_raw:
                continue
            try:
                m = json.loads(meta_raw) if isinstance(meta_raw, str) else meta_raw
                if isinstance(m, dict) and m.get("legacy_memory_id"):
                    existing_legacy_ids.add(str(m["legacy_memory_id"]))
            except Exception:
                continue

        rows = con.execute(
            "SELECT id, content, memory_type, metadata_json, importance_score, created_at, updated_at FROM memories"
        ).fetchall()

        reconciled = 0
        skipped_duplicates = 0
        unresolved = 0

        for row_id, content, memory_type, meta_raw, importance, created_at, updated_at in rows:
            legacy_id = str(row_id)
            if legacy_id in existing_legacy_ids:
                skipped_duplicates += 1
                continue

            meta: Dict[str, Any] = {}
            if meta_raw:
                try:
                    parsed = json.loads(meta_raw) if isinstance(meta_raw, str) else meta_raw
                    if isinstance(parsed, dict):
                        meta = dict(parsed)
                except Exception:
                    meta = {}

            owner_id = None
            for k in OWNER_KEYS:
                candidate = meta.get(k)
                if candidate and str(candidate) in valid_users:
                    owner_id = str(candidate)
                    break

            if not owner_id:
                unresolved += 1
                continue

            now_iso = datetime.now(timezone.utc).isoformat()
            meta["legacy_memory_id"] = legacy_id
            meta["reconciled_from"] = "memories"

            title = (content or "").strip().splitlines()[0][:80] if content else "Legacy Memory"
            if not dry_run:
                con.execute(
                    """
                    INSERT INTO memory_entries (
                        id, title, content, summary, memory_type, workspace, project,
                        user_id, importance, confidence, access_count, is_pinned,
                        is_archived, created_at, updated_at, metadata_json
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        str(uuid.uuid4()),
                        title,
                        content or "",
                        (content or "")[:120],
                        memory_type or "long_term",
                        str(meta.get("workspace") or "Nova"),
                        str(meta["project"]) if meta.get("project") else None,
                        owner_id,
                        float(importance if importance is not None else 0.5),
                        1.0,
                        0,
                        0,
                        0,
                        created_at or now_iso,
                        updated_at or now_iso,
                        json.dumps(meta),
                    ),
                )
            existing_legacy_ids.add(legacy_id)
            reconciled += 1

        if not dry_run:
            con.commit()

        return {
            "total_legacy": len(rows),
            "reconciled": reconciled,
            "skipped_duplicates": skipped_duplicates,
            "unresolved": unresolved,
            "dry_run": dry_run,
        }
    finally:
        con.close()
