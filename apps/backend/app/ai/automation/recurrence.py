"""Timezone-aware recurrence calculator using Python standard library (zero dependencies)."""

from __future__ import annotations

from datetime import date, datetime, timedelta, timezone
import re
from typing import Optional, Set
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from app.database.models.schedule_model import ScheduleType


class RecurrenceError(ValueError):
    """Raised when a schedule type, expression, or timezone is invalid."""


_WEEKDAY_MAP = {
    "MON": 0,
    "TUE": 1,
    "WED": 2,
    "THU": 3,
    "FRI": 4,
    "SAT": 5,
    "SUN": 6,
}

_CRON_DOW_NAMES = {
    "SUN": 0,
    "MON": 1,
    "TUE": 2,
    "WED": 3,
    "THU": 4,
    "FRI": 5,
    "SAT": 6,
}


def validate_timezone(timezone_name: str) -> ZoneInfo:
    """Validates an IANA timezone string and returns a ZoneInfo instance."""
    tz_clean = (timezone_name or "").strip()
    if not tz_clean:
        raise RecurrenceError("Timezone must be a non-empty IANA timezone name (e.g. 'UTC', 'America/New_York').")
    try:
        return ZoneInfo(tz_clean)
    except (ZoneInfoNotFoundError, ValueError, KeyError) as exc:
        raise RecurrenceError(f"Invalid IANA timezone '{timezone_name}': {exc}") from exc


def _parse_hhmm(expr: str) -> tuple[int, int]:
    m = re.fullmatch(r"(\d{1,2}):(\d{2})", (expr or "").strip())
    if not m:
        raise RecurrenceError(f"Expected HH:MM time format, got '{expr}'.")
    hour, minute = int(m.group(1)), int(m.group(2))
    if not (0 <= hour <= 23 and 0 <= minute <= 59):
        raise RecurrenceError(f"Time out of range (00:00-23:59): '{expr}'.")
    return hour, minute


def _parse_weekly(expr: str) -> tuple[Set[int], int, int]:
    raw = (expr or "").strip()
    if "@" not in raw:
        raise RecurrenceError(f"WEEKLY schedule_expr must be '<DAYS>@<HH:MM>' (e.g. 'MON,WED@09:00'), got '{expr}'.")
    days_part, time_part = raw.split("@", 1)
    hour, minute = _parse_hhmm(time_part)
    days: Set[int] = set()
    for token in days_part.split(","):
        key = token.strip().upper()
        if key not in _WEEKDAY_MAP:
            raise RecurrenceError(f"Invalid weekday '{token}' in WEEKLY expression '{expr}'.")
        days.add(_WEEKDAY_MAP[key])
    if not days:
        raise RecurrenceError("WEEKLY schedule_expr must specify at least one weekday.")
    return days, hour, minute


def _parse_interval(expr: str) -> int:
    raw = (expr or "").strip()
    if not re.fullmatch(r"\d+", raw):
        raise RecurrenceError(f"INTERVAL schedule_expr must be a positive integer number of seconds, got '{expr}'.")
    seconds = int(raw)
    if seconds < 1:
        raise RecurrenceError("INTERVAL seconds must be >= 1.")
    return seconds


def _parse_once(expr: str, tz: ZoneInfo) -> datetime:
    raw = (expr or "").strip()
    if not raw:
        raise RecurrenceError("ONCE schedule_expr must be an ISO-8601 datetime string.")
    try:
        dt = datetime.fromisoformat(raw.replace("Z", "+00:00"))
    except ValueError as exc:
        raise RecurrenceError(f"Invalid ISO-8601 datetime '{expr}': {exc}") from exc
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=tz, fold=0)
    return dt.astimezone(timezone.utc)


def _parse_cron_field(
    field_str: str,
    min_val: int,
    max_val: int,
    *,
    is_dow: bool = False,
) -> Set[int]:
    values: Set[int] = set()
    for part in field_str.split(","):
        token = part.strip().upper()
        if not token:
            raise RecurrenceError(f"Empty token in cron field '{field_str}'.")

        step = 1
        if "/" in token:
            base, step_str = token.split("/", 1)
            if not step_str.isdigit() or int(step_str) < 1:
                raise RecurrenceError(f"Invalid step '{step_str}' in cron field '{field_str}'.")
            step = int(step_str)
        else:
            base = token

        if base == "*":
            start, end = min_val, max_val
        elif "-" in base:
            lo_s, hi_s = base.split("-", 1)
            lo = _CRON_DOW_NAMES[lo_s] if (is_dow and lo_s in _CRON_DOW_NAMES) else int(lo_s)
            hi = _CRON_DOW_NAMES[hi_s] if (is_dow and hi_s in _CRON_DOW_NAMES) else int(hi_s)
            if lo < min_val or hi > max_val or lo > hi:
                raise RecurrenceError(f"Cron range '{base}' out of bounds [{min_val}, {max_val}].")
            start, end = lo, hi
        else:
            val = _CRON_DOW_NAMES[base] if (is_dow and base in _CRON_DOW_NAMES) else int(base)
            if val < min_val or val > max_val:
                raise RecurrenceError(f"Cron value '{base}' out of bounds [{min_val}, {max_val}].")
            start, end = val, val

        for v in range(start, end + 1, step):
            if is_dow and v == 7:
                values.add(0)
            else:
                values.add(v)

    if not values:
        raise RecurrenceError(f"Cron field '{field_str}' matched no values.")
    return values


def _parse_cron(expr: str) -> tuple[Set[int], Set[int], Set[int], Set[int], Set[int], bool, bool]:
    parts = (expr or "").strip().split()
    if len(parts) != 5:
        raise RecurrenceError(f"CRON expression must have exactly 5 fields, got '{expr}'.")
    try:
        minutes = _parse_cron_field(parts[0], 0, 59)
        hours = _parse_cron_field(parts[1], 0, 23)
        doms = _parse_cron_field(parts[2], 1, 31)
        months = _parse_cron_field(parts[3], 1, 12)
        dows = _parse_cron_field(parts[4], 0, 7, is_dow=True)
    except ValueError as exc:
        if isinstance(exc, RecurrenceError):
            raise
        raise RecurrenceError(f"Invalid CRON expression '{expr}': {exc}") from exc
    return minutes, hours, doms, months, dows, parts[2] == "*", parts[4] == "*"


def _local_wall_to_utc(d: date, hour: int, minute: int, tz: ZoneInfo) -> Optional[datetime]:
    """Converts a local wall-clock time to UTC, returning None if it falls in a DST spring-forward gap."""
    local_dt = datetime(d.year, d.month, d.day, hour, minute, tzinfo=tz, fold=0)
    utc_dt = local_dt.astimezone(timezone.utc)
    roundtrip = utc_dt.astimezone(tz)
    if roundtrip.date() != d or roundtrip.hour != hour or roundtrip.minute != minute:
        return None
    return utc_dt


def validate_schedule(
    schedule_type: str,
    schedule_expr: Optional[str],
    timezone_name: str,
) -> ScheduleType:
    """Validates schedule_type, schedule_expr, and timezone_name."""
    try:
        stype = ScheduleType(schedule_type)
    except ValueError as exc:
        raise RecurrenceError(f"Unsupported schedule_type '{schedule_type}'.") from exc

    tz = validate_timezone(timezone_name)
    expr = schedule_expr or ""
    if stype == ScheduleType.ONCE:
        _parse_once(expr, tz)
    elif stype == ScheduleType.DAILY:
        _parse_hhmm(expr)
    elif stype == ScheduleType.WEEKLY:
        _parse_weekly(expr)
    elif stype == ScheduleType.INTERVAL:
        _parse_interval(expr)
    elif stype == ScheduleType.CRON:
        _parse_cron(expr)
    return stype


def compute_next_run_utc(
    schedule_type: str,
    schedule_expr: Optional[str],
    timezone_name: str,
    after_utc: Optional[datetime] = None,
) -> Optional[datetime]:
    """Computes the next UTC execution timestamp strictly after after_utc (DST-safe)."""
    stype = validate_schedule(schedule_type, schedule_expr, timezone_name)
    tz = ZoneInfo(timezone_name.strip())
    ref_utc = (after_utc or datetime.now(timezone.utc)).astimezone(timezone.utc)
    expr = schedule_expr or ""

    if stype == ScheduleType.ONCE:
        target = _parse_once(expr, tz)
        return target if target > ref_utc else None

    if stype == ScheduleType.INTERVAL:
        seconds = _parse_interval(expr)
        return ref_utc + timedelta(seconds=seconds)

    if stype == ScheduleType.DAILY:
        hour, minute = _parse_hhmm(expr)
        start_date = ref_utc.astimezone(tz).date()
        for offset in range(0, 8):
            cand_date = start_date + timedelta(days=offset)
            utc_cand = _local_wall_to_utc(cand_date, hour, minute, tz)
            if utc_cand is not None and utc_cand > ref_utc:
                return utc_cand
        raise RecurrenceError(f"Could not resolve next DAILY occurrence for '{expr}' in '{timezone_name}'.")

    if stype == ScheduleType.WEEKLY:
        days, hour, minute = _parse_weekly(expr)
        start_date = ref_utc.astimezone(tz).date()
        for offset in range(0, 15):
            cand_date = start_date + timedelta(days=offset)
            if cand_date.weekday() not in days:
                continue
            utc_cand = _local_wall_to_utc(cand_date, hour, minute, tz)
            if utc_cand is not None and utc_cand > ref_utc:
                return utc_cand
        raise RecurrenceError(f"Could not resolve next WEEKLY occurrence for '{expr}' in '{timezone_name}'.")

    # CRON (5-field)
    minutes, hours, doms, months, dows, dom_star, dow_star = _parse_cron(expr)
    sorted_hours = sorted(hours)
    sorted_minutes = sorted(minutes)

    start_local = (ref_utc + timedelta(minutes=1)).astimezone(tz).replace(second=0, microsecond=0)
    cur_date = start_local.date()
    max_date = cur_date + timedelta(days=366 * 4)

    while cur_date <= max_date:
        if cur_date.month not in months:
            # Jump to first day of next month
            if cur_date.month == 12:
                cur_date = date(cur_date.year + 1, 1, 1)
            else:
                cur_date = date(cur_date.year, cur_date.month + 1, 1)
            continue

        # Standard cron: if both DOM and DOW are restricted, match either (OR); otherwise match restricted one
        cron_dow = (cur_date.weekday() + 1) % 7  # Sun=0 .. Sat=6
        dom_ok = cur_date.day in doms
        dow_ok = cron_dow in dows
        day_matches = (dom_ok or dow_ok) if (not dom_star and not dow_star) else (dom_ok and dow_ok)
        if not day_matches:
            cur_date += timedelta(days=1)
            continue

        for h in sorted_hours:
            for m in sorted_minutes:
                utc_cand = _local_wall_to_utc(cur_date, h, m, tz)
                if utc_cand is not None and utc_cand > ref_utc:
                    return utc_cand
        cur_date += timedelta(days=1)

    raise RecurrenceError(f"CRON expression '{expr}' did not match any date within 4 years.")
