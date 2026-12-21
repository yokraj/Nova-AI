"""Local Code Execution & Git Safety Engine for Nova-AI's Autonomous Coding Agent.

Executes local development validation commands (python, node, pytest, npm, git status, git diff),
enforces Git safety rules, secret redaction, and security gating.
"""

import os
import re
import shlex
import shutil
import time
import subprocess
from typing import Any, Dict, List, Optional, Set, Tuple
import structlog

from app.ai.desktop_automation.security_engine import SecurityEngine
from app.security.approval_manager import approval_manager

logger = structlog.get_logger("code_executor")


class CodeExecutor:
    """Safe local command and toolchain execution engine (shell=False, allowlist-enforced)."""

    DISALLOWED_SHELLS_AND_INTERPRETERS: Set[str] = {
        "cmd", "cmd.exe",
        "powershell", "powershell.exe", "pwsh", "pwsh.exe", "powershell_ise", "powershell_ise.exe",
        "bash", "bash.exe", "sh", "sh.exe", "zsh", "fish", "wsl", "wsl.exe",
        "wt", "wt.exe", "conhost", "conhost.exe",
        "wscript", "wscript.exe", "cscript", "cscript.exe",
        "mshta", "mshta.exe", "rundll32", "rundll32.exe", "regsvr32", "regsvr32.exe",
        "certutil", "certutil.exe", "bitsadmin", "bitsadmin.exe", "pcalua", "forfiles",
        "python", "python.exe", "python3", "python3.exe", "py", "py.exe",
        "node", "node.exe", "deno", "deno.exe", "bun", "bun.exe",
        "perl", "ruby", "php", "npx", "npx.cmd",
    }

    READ_ONLY_GIT_SUBCOMMANDS: Set[str] = {
        "status", "diff", "log", "show", "rev-parse", "ls-files",
    }

    MUTATING_GIT_SUBCOMMANDS: Set[str] = {
        "add", "commit", "checkout", "switch", "restore", "reset", "clean",
        "merge", "rebase", "stash", "cherry-pick", "tag", "push", "pull", "fetch", "branch",
    }

    SAFE_READ_ONLY_TOOLS: Set[str] = {"pytest", "mypy", "eslint", "tsc", "vitest", "jest", "ruff"}
    MUTATING_NPM_SUBCOMMANDS: Set[str] = {"build", "format"}
    READ_ONLY_NPM_SUBCOMMANDS: Set[str] = {"test", "lint", "typecheck"}

    SHELL_METACHAR_PATTERNS = (
        "&&", "||", ";", "|", ">", "<", "`", "$(", "${", "\n", "\r", "&",
    )

    DISALLOWED_ARG_FLAGS: Set[str] = {
        "-c", "-e", "--eval", "/c", "/k", "-encodedcommand", "-enc", "--exec", "--upload-pack",
        "--plugin", "-p", "--rule", "--rulesdir", "-f", "--format", "--config", "--pastebin",
    }

    OUTPUT_WRITING_FLAGS: Set[str] = {
        "--output", "-o", "--output-file", "--out", "--outfile",
        "--junitxml", "--junit-xml", "--cov-report", "--html", "--self-contained-html",
        "--json-report", "--json-report-file", "--write", "-w",
        "--fix", "--fix-only", "--unsafe-fixes", "--add-noqa",
        "--log-file", "--result-log", "--resultlog", "--cache-dir", "--cache", "--cache-location",
        "--basetemp", "--coverage", "--coverage-directory",
        "--tsbuildinfofile", "--incremental", "--declaration", "--emitdeclarationonly", "--sourcemap", "--inlinesourcemap",
        "--cobertura-xml-report", "--html-report", "--xslt-html-report",
        "--txt-report", "--xslt-txt-report", "--linecount-report",
        "--lineprecision-report", "--any-exprs-report", "--sqlite-cache", "--dump-type-stats",
        "--outdir", "--patch",
    }

    DESTRUCTIVE_GIT_PATTERNS = [
        r"git\s+reset\s+--hard",
        r"git\s+clean\s+-f",
        r"git\s+push\s+.*--force",
        r"git\s+commit",
        r"git\s+branch\s+-D",
        r"git\s+checkout\s+--\s+\.",
    ]

    SECRET_PATTERNS = [
        (r"(?i)(api_key|apikey|secret|password|passwd|auth_token|access_token|private_key)\s*=\s*['\"]?[^\s'\"]+['\"]?", r"\1=[REDACTED_API_KEY]"),
        (r"(?i)bearer\s+[a-zA-Z0-9\-\._~\+\/]+=*", r"Bearer [REDACTED_TOKEN]"),
        (r"ghp_[a-zA-Z0-9]{36}", r"[REDACTED_GITHUB_TOKEN]"),
        (r"sk-[a-zA-Z0-9_\-]{16,}", r"[REDACTED_API_KEY]"),
    ]

    def __init__(self, root_dir: str = ".") -> None:
        self.root_dir = os.path.abspath(root_dir)
        self.security = SecurityEngine()

    def redact_secrets(self, text: str) -> str:
        """Redacts sensitive credentials, passwords, and tokens from command output."""
        sanitized = text
        for pattern, replacement in self.SECRET_PATTERNS:
            sanitized = re.sub(pattern, replacement, sanitized)
        return sanitized

    def is_destructive_git_command(self, cmd_str: str) -> bool:
        """Checks if Git command attempts destructive changes or automated commits."""
        for pattern in self.DESTRUCTIVE_GIT_PATTERNS:
            if re.search(pattern, cmd_str, re.IGNORECASE):
                return True
        return False

    def _resolve_workspace_cwd(self, cwd: Optional[str]) -> str:
        """Resolves working directory and enforces strict case-insensitive containment inside root_dir."""
        resolved_root = os.path.normcase(os.path.realpath(self.root_dir))
        resolved_cwd_raw = os.path.realpath(cwd or self.root_dir)
        resolved_cwd = os.path.normcase(resolved_cwd_raw)
        try:
            if os.path.commonpath([resolved_root, resolved_cwd]) != resolved_root:
                raise PermissionError(
                    f"Working directory '{cwd}' escapes authorized workspace '{self.root_dir}'."
                )
        except ValueError as e:
            raise PermissionError(
                f"Working directory '{cwd}' escapes authorized workspace '{self.root_dir}'."
            ) from e
        return resolved_cwd_raw

    def _assert_arg_path_within_workspace(self, arg: str, target_dir: str) -> None:
        """Ensures any file/path-like CLI argument remains strictly within self.root_dir."""
        if not arg or arg.startswith("-") and "=" not in arg:
            return
        candidate = arg.split("=", 1)[1] if (arg.startswith("-") and "=" in arg) else arg
        if not candidate:
            return
        # Check path-like tokens (drive letters, slashes/backslashes, or existing relative paths)
        looks_like_path = (
            ":" in candidate
            or "/" in candidate
            or "\\" in candidate
            or os.path.exists(os.path.join(target_dir, candidate))
        )
        if not looks_like_path:
            return
        # Skip git revision ranges like HEAD~1..HEAD unless containing slashes or drive prefix
        if ":" in candidate and not re.match(r"^[a-zA-Z]:[\\/]", candidate) and "\\" not in candidate and "/" not in candidate:
            return
        norm_root = os.path.normcase(os.path.realpath(self.root_dir))
        joined = candidate if os.path.isabs(candidate) else os.path.join(target_dir, candidate)
        norm_target = os.path.normcase(os.path.realpath(joined))
        try:
            if os.path.commonpath([norm_root, norm_target]) != norm_root:
                raise PermissionError(
                    f"Argument path '{arg}' escapes authorized workspace '{self.root_dir}'."
                )
        except ValueError as e:
            raise PermissionError(
                f"Argument path '{arg}' escapes authorized workspace '{self.root_dir}'."
            ) from e

    def _is_trusted_tool_executable(self, resolved_exe: str) -> bool:
        """Ensures resolved toolchain binary does not reside inside workspace or OS temp directories."""
        import tempfile
        norm_exe = os.path.normcase(os.path.realpath(resolved_exe))
        norm_root = os.path.normcase(os.path.realpath(self.root_dir))
        norm_tmp = os.path.normcase(os.path.realpath(tempfile.gettempdir()))
        for untrusted_dir in (norm_root, norm_tmp):
            try:
                if os.path.commonpath([untrusted_dir, norm_exe]) == untrusted_dir:
                    return False
            except ValueError:
                continue
        return True

    def _parse_and_validate_command(self, command: str, target_dir: str) -> Tuple[List[str], bool]:
        """Parses command into argv, enforces allowlist, and returns (argv, requires_approval)."""
        raw = (command or "").strip()
        if not raw:
            raise PermissionError("Empty command is prohibited.")

        for token in self.SHELL_METACHAR_PATTERNS:
            if token in raw:
                raise PermissionError(
                    f"Shell operator or control sequence '{token}' is strictly prohibited."
                )

        try:
            tokens = shlex.split(raw, posix=False)
        except ValueError as e:
            raise PermissionError(f"Malformed command syntax: {e}") from e

        tokens = [
            t[1:-1] if len(t) >= 2 and ((t[0] == '"' and t[-1] == '"') or (t[0] == "'" and t[-1] == "'")) else t
            for t in tokens
        ]
        if not tokens:
            raise PermissionError("Empty command tokens.")

        exe_raw = tokens[0]
        args = tokens[1:]
        if "/" in exe_raw or "\\" in exe_raw:
            raise PermissionError("Direct path execution is not permitted; use approved command names only.")

        base_exe = os.path.basename(exe_raw).lower()
        stem = os.path.splitext(base_exe)[0]

        if base_exe in self.DISALLOWED_SHELLS_AND_INTERPRETERS or stem in self.DISALLOWED_SHELLS_AND_INTERPRETERS:
            raise PermissionError(
                f"Security Violation: Shell or command interpreter '{exe_raw}' is strictly prohibited."
            )

        has_output_write_flag = False
        for idx, arg in enumerate(args):
            arg_low = arg.lower().strip()
            flag_head = arg_low.split("=", 1)[0]
            if arg_low in self.DISALLOWED_ARG_FLAGS or flag_head in self.DISALLOWED_ARG_FLAGS:
                raise PermissionError(f"Prohibited execution flag '{arg}'.")
            if ".." in arg.replace("\\", "/").split("/"):
                raise PermissionError(f"Path traversal in argument '{arg}' is prohibited.")
            self._assert_arg_path_within_workspace(arg, target_dir)

            # Detect any output-writing or file-mutating flags (both separated and combined forms)
            is_output_flag = (
                flag_head in self.OUTPUT_WRITING_FLAGS
                or arg_low.startswith("--output")
                or arg_low.startswith("--cov-report")
                or arg_low.startswith("--junit")
                or arg_low.startswith("--html-report")
                or arg_low.startswith("--cobertura-xml-report")
                or arg_low.startswith("--txt-report")
                or arg_low.startswith("--xslt-")
                or arg_low.startswith("--linecount-report")
                or arg_low.startswith("--lineprecision-report")
                or arg_low.startswith("--any-exprs-report")
                or arg_low.startswith("--basetemp")
                or arg_low.startswith("--cache-location")
                or arg_low.startswith("--coverage")
                or (arg_low.startswith("-o") and len(arg_low) > 2)
                or flag_head.startswith("--fix")
                or "unsafe-fixes" in arg_low
            )
            if is_output_flag:
                has_output_write_flag = True
                if "=" in arg:
                    dest_val = arg.split("=", 1)[1].strip()
                    if dest_val:
                        self._assert_arg_path_within_workspace(dest_val, target_dir)
                elif arg_low.startswith("-o") and len(arg_low) > 2:
                    self._assert_arg_path_within_workspace(arg[2:].strip(), target_dir)
                elif idx + 1 < len(args) and not args[idx + 1].startswith("-"):
                    self._assert_arg_path_within_workspace(args[idx + 1].strip(), target_dir)

        # 1. Git validation
        if stem == "git":
            if not args:
                raise PermissionError("Git subcommand required.")
            sub = args[0].lower()
            if sub in self.READ_ONLY_GIT_SUBCOMMANDS:
                if sub == "git" or any(
                    a.lower().startswith("alias.") or "fsmonitor" in a.lower() or "ext-diff" in a.lower()
                    for a in args
                ):
                    raise PermissionError("Prohibited git argument.")
                if has_output_write_flag or (sub == "branch" and any(a in {"-d", "-D", "-m", "-M"} for a in args[1:])):
                    return tokens, True
                return tokens, False
            if sub in self.MUTATING_GIT_SUBCOMMANDS:
                return tokens, True
            raise PermissionError(f"Git subcommand '{sub}' is not on the approved command allowlist.")

        # 2. Safe read-only developer validation tools (any mutating or output-writing flag requires approval)
        if stem in self.SAFE_READ_ONLY_TOOLS:
            lowered_args = [a.lower().strip() for a in args]
            if stem == "ruff":
                if not args:
                    raise PermissionError("ruff subcommand required.")
                sub = args[0].lower()
                if sub not in {"check", "format"}:
                    raise PermissionError(f"ruff subcommand '{sub}' is not allowed.")
                has_mutating_flag = sub == "format" or has_output_write_flag
                return tokens, has_mutating_flag
            if stem == "eslint" and has_output_write_flag:
                return tokens, True
            if stem in {"jest", "vitest"} and (has_output_write_flag or any(a in {"-u", "--updatesnapshot"} for a in lowered_args)):
                return tokens, True
            if stem == "tsc" and (has_output_write_flag or "--noemit" not in {a.lower() for a in args}):
                return tokens, True
            if stem == "vitest" and (not args or args[0].lower() != "run"):
                raise PermissionError("vitest is restricted to 'vitest run'.")
            return tokens, has_output_write_flag

        # 3. Node package managers (strict subcommands only)
        if stem in {"npm", "pnpm"}:
            if not args:
                raise PermissionError(f"{stem} subcommand required.")
            sub = args[0].lower()
            if sub == "test":
                return tokens, has_output_write_flag
            if sub == "run" and len(args) >= 2:
                script_name = args[1].lower()
                if script_name in self.READ_ONLY_NPM_SUBCOMMANDS:
                    return tokens, has_output_write_flag
                if script_name in self.MUTATING_NPM_SUBCOMMANDS:
                    return tokens, True
            if sub in self.MUTATING_NPM_SUBCOMMANDS:
                return tokens, True
            raise PermissionError(f"{stem} subcommand '{' '.join(args[:2])}' is not allowlisted.")

        raise PermissionError(
            f"Security Violation: Command '{exe_raw}' is not in the approved safe command allowlist."
        )

    def execute_command(
        self,
        command: str,
        cwd: Optional[str] = None,
        timeout_sec: float = 30.0,
        approval_token: Optional[str] = None,
        user_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Executes an allowlisted local command without shell invocation and with secret redaction."""
        try:
            target_dir = self._resolve_workspace_cwd(cwd)
            argv, requires_approval = self._parse_and_validate_command(command, target_dir)
        except PermissionError as sec_err:
            logger.warning("Blocked disallowed command", command=command, reason=str(sec_err))
            return {
                "command": command,
                "returncode": 126,
                "stdout": "",
                "stderr": f"SECURITY BLOCK: {sec_err}",
                "duration_sec": 0.0,
                "success": False,
                "requires_human": False,
            }

        # Server-managed approval check for all mutating operations
        if requires_approval or self.is_destructive_git_command(command):
            valid, val_msg = approval_manager.validate_and_consume_approval(
                approval_token=approval_token,
                tool_name="code_executor",
                arguments={"command": command, "cwd": target_dir},
                user_id=user_id,
            )
            if not valid:
                pending = approval_manager.create_pending_approval(
                    tool_name="code_executor",
                    arguments={"command": command, "cwd": target_dir},
                    action_description=f"Mutating command '{command}' requires explicit human approval.",
                    user_id=user_id,
                )
                logger.warning("Blocked mutating command requiring explicit approval", command=command, reason=val_msg)
                return {
                    "command": command,
                    "returncode": 126,
                    "stdout": "",
                    "stderr": f"SECURITY BLOCK: Command '{command}' requires explicit human approval. Approval ID: {pending.approval_id}",
                    "duration_sec": 0.0,
                    "success": False,
                    "requires_human": True,
                    "approval_id": pending.approval_id,
                }

        resolved_exe = shutil.which(argv[0])
        if not resolved_exe:
            return {
                "command": command,
                "returncode": 127,
                "stdout": "",
                "stderr": f"Approved executable '{argv[0]}' not found in PATH.",
                "duration_sec": 0.0,
                "success": False,
                "requires_human": False,
            }
        if not self._is_trusted_tool_executable(resolved_exe):
            return {
                "command": command,
                "returncode": 126,
                "stdout": "",
                "stderr": f"SECURITY BLOCK: Resolved executable '{resolved_exe}' resides in an untrusted workspace or temporary directory.",
                "duration_sec": 0.0,
                "success": False,
                "requires_human": False,
            }

        exec_argv = [resolved_exe] + argv[1:]
        start_t = time.time()
        try:
            res = subprocess.run(
                exec_argv,
                shell=False,
                cwd=target_dir,
                capture_output=True,
                text=True,
                timeout=timeout_sec,
            )
            duration = round(time.time() - start_t, 2)
            stdout = self.redact_secrets(res.stdout or "")
            stderr = self.redact_secrets(res.stderr or "")

            success = res.returncode == 0
            logger.info("Executed code command", command=command, returncode=res.returncode, duration=duration)
            return {
                "command": command,
                "returncode": res.returncode,
                "stdout": stdout,
                "stderr": stderr,
                "duration_sec": duration,
                "success": success,
                "requires_human": False,
            }
        except subprocess.TimeoutExpired:
            duration = round(time.time() - start_t, 2)
            return {
                "command": command,
                "returncode": 124,
                "stdout": "",
                "stderr": f"Command '{command}' timed out after {timeout_sec} seconds.",
                "duration_sec": duration,
                "success": False,
                "requires_human": False,
            }
        except Exception as e:
            duration = round(time.time() - start_t, 2)
            return {
                "command": command,
                "returncode": 1,
                "stdout": "",
                "stderr": str(e),
                "duration_sec": duration,
                "success": False,
                "requires_human": False,
            }
