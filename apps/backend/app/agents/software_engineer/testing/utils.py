"""Helper utilities for test execution, file parsing, and subprocess workers management.
"""

import ast
import os
import subprocess
from pathlib import Path
from typing import Optional, Tuple

from app.ai.coding.code_executor import CodeExecutor
from app.security.workspace_guard import WorkspaceSecurityGuard


def safe_compile_code(code: str, file_name: str = "temp_test.py") -> Tuple[bool, Optional[str]]:
    """Compiles source code to check for syntax errors before running or saving.

    Args:
        code: Source code content.
        file_name: Name of target file.

    Returns:
        Tuple (is_success, error_message).
    """
    try:
        ast.parse(code, filename=file_name)
        return True, None
    except SyntaxError as e:
        return False, f"SyntaxError at line {e.lineno}, col {e.offset}: {e.msg}"
    except Exception as e:
        return False, str(e)


def run_subprocess_command(
    args: list[str], cwd: str, timeout: float = 30.0
) -> Tuple[int, str, str]:
    """Runs a validated subprocess command inside an authorized directory (shell=False, no shells)."""
    if not args or not isinstance(args, list):
        return 126, "", "SECURITY BLOCK: Command arguments list must be non-empty."
    exe_base = os.path.basename(str(args[0])).lower()
    exe_stem = os.path.splitext(exe_base)[0]
    if exe_base in CodeExecutor.DISALLOWED_SHELLS_AND_INTERPRETERS or exe_stem in CodeExecutor.DISALLOWED_SHELLS_AND_INTERPRETERS:
        return 126, "", f"SECURITY BLOCK: Shell or interpreter '{args[0]}' is prohibited."
    try:
        guard = WorkspaceSecurityGuard()
        safe_cwd = str(guard.resolve_workspace_path(cwd))
        res = subprocess.run(
            [str(a) for a in args],
            shell=False,
            cwd=safe_cwd,
            capture_output=True,
            text=True,
            timeout=timeout,
        )
        return res.returncode, res.stdout, res.stderr
    except subprocess.TimeoutExpired as e:
        return -1, e.stdout or "", e.stderr or f"Timeout expired after {timeout} seconds."
    except Exception as e:
        return -2, "", str(e)
