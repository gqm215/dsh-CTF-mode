"""Failure normalization shared by executors, Console and telemetry.

The control plane does not equate "tool API isError" with task failure.
Exit codes, provider errors and common CTF execution friction are normalized
into one small vocabulary and paired with a short next-step recipe.
"""
from __future__ import annotations

import re
from typing import Any


RECIPES: dict[str, str] = {
    "ok": "No failure observed.",
    "loader_env": "Do not change the exploit yet: resolve the ELF loader/libc pair, run file/readelf/ldd, and use the challenge-provided ld-linux with --library-path; record the exact working launch command.",
    "timeout": "First classify the wait: if it is remote/IO or a batch job, move it to a managed background job and keep a bounded foreground probe; never rerun the same blocking command unchanged.",
    "quoting": "Stop inlining multi-line Python or nested PowerShell. Write a temporary script file and execute that, then report the real exit code and stderr.",
    "missing_path": "Check the path in the current shell dialect. WSL paths under /mnt/e are not Windows E:\\mnt\\e paths; resolve with ls/test -e before retrying.",
    "python_exception": "Read the first traceback frame that belongs to your code, fix that assumption, and rerun with a minimal input. Do not rerun the identical script before changing the failing line.",
    "edit_no_match": "Re-read the current file region and copy the exact old_string from disk; do not edit from memory or from another agent's summary.",
    "edit_multiple": "Include more unique surrounding context, or use replace_all only when every occurrence is intended.",
    "permission_denied": "Prove whether this is an origin permission, sandbox rule, or read-only mount. Do not retry blindly; ask the controller/Console for an approved path or change method.",
    "missing_tool": "Check which shell/environment owns the tool; use the installed equivalent or ask for environment provisioning. Do not retry the same missing name.",
    "invalid_args": "Fix the tool schema before retrying. For send_message use the runtime's exact keys (agent + message); for pwsh include description.",
    "unknown_tool": "The tool is not visible in the current preset/step. Switch to an available tool or report a visibility transition; never retry the hallucinated name.",
    "web_redirect": "Follow the target URL named by the redirect directly in a new bounded request; do not loop on the original cross-origin URL.",
    "unsupported_pdf": "Download the PDF to disk and parse it with a PDF/text tool; do not send it through the HTML fetch path again.",
    "web_provider": "Record the domain and error subcode if available, back off that domain, and try a direct HTTP client from the sandbox only if authorized.",
    "activation_limit": "Do not call subagent/send_message again. The dispatcher must queue until an active child finishes; reserve the last two slots for urgent verification/retry.",
    "wait_disabled": "This preset disables wait_agent on purpose. End the turn and let completion notifications wake the controller; do not poll.",
    "logic_failure": "Treat invalidated assumptions as evidence: write a dead-end entry with the invariant and reopen condition, then change hypothesis rather than tuning the same attempt.",
    "nonzero_other": "Read stderr/stdout and capture the first actionable error line; classify it before another attempt. A non-zero exit is not success unless the task contract says it is a negative probe.",
    "other_error": "Capture the complete tool error and report it; do not claim the step succeeded.",
}


def normalize_failure(
    *,
    exit_code: int | None = None,
    text: str = "",
    is_error: bool = False,
    error_code: str | None = None,
) -> dict[str, Any]:
    """Return {category, exit_code, is_error, recipe, semantic_hint}.

    ``semantic_hint`` is deliberately conservative: output text can suggest a
    category but cannot prove a reasoning error. L3 semantic failure remains
    an audit label, not an automatic verdict.
    """
    raw = text or ""
    low = raw.lower()
    code = (error_code or "").upper()

    def done(cat: str, hint: str = "") -> dict[str, Any]:
        return {
            "category": cat,
            "exit_code": exit_code,
            "is_error": bool(is_error),
            "recipe": RECIPES[cat],
            "semantic_hint": hint,
        }

    # Tool/provider protocol errors first: they may have no numeric exit code.
    if code in {"ACTIVATION_LIMIT_REACHED"} or re.search(
        r"activation_limit_reached|active child limit|subagent limit reached", low
    ):
        return done("activation_limit", "Concurrency capacity exhausted; queue the work.")
    if code in {"WAIT_AGENT_DISABLED"} or "wait_agent_disabled" in low:
        return done("wait_disabled", "The role tried a tool intentionally disabled by the preset.")
    if code in {"WEB_REDIRECT_BLOCKED"} or "web_redirect_blocked" in low:
        return done("web_redirect")
    if re.search(r"does not support (?:application/)?pdf|unsupported.*application/pdf|application/pdf.*not supported", low):
        return done("unsupported_pdf")
    if code in {"WEB_PROVIDER_ERROR"} or (
        is_error and ("fetch failed" in low or "web fetch failed" in low or "getaddrinfo" in low)
    ):
        return done("web_provider", "Network/provider failure; not yet evidence about the target.")
    if "unknown tool" in low or "commandnotfoundexception" in low:
        return done("unknown_tool", "Tool name/visibility mismatch.")
    if "command not found" in low or "不是内部或外部命令" in low:
        return done("missing_tool", "Executable is not present in the active shell/container.")
    if "missing required property" in low or "invalid arguments" in low:
        return done("invalid_args", "Schema contract violation.")

    # Cancellation/interruption is not a model logic failure by itself.
    if "tool call aborted" in low or "interrupted after it was recorded" in low:
        return done("timeout" if "timed out" in low else "other_error", "Execution was interrupted.")
    if "timed out after" in low or "etimedout" in low or exit_code == 124 or code in {"TIMEOUT"}:
        return done("timeout")

    # File/edit errors before generic "not found".
    if re.search(r"old_string.*(?:not found|no match|could not find)|could not find old_string", low):
        return done("edit_no_match")
    if re.search(r"multiple matches|multiple occurrences|matched multiple|found \d+ occurrences", low):
        return done("edit_multiple")
    if re.search(r"cannot read .*not found|no such file|enoent|filenotfounderror|cannot access|does not exist", low):
        return done("missing_path")
    if re.search(r"permission denied|eacces|eperm|access is denied|拒绝访问", low, re.I):
        return done("permission_denied")
    if re.search(r"error while loading shared libraries|cannot open shared object|wrong elf|exec format error|elf interpreter|invalid elf", low):
        return done("loader_env")
    if re.search(r"pars error|parsererror|syntaxerror|unexpected token|unmatched ['\"]|syntax error near", low, re.I):
        return done("quoting")
    if "traceback (most recent call last)" in low:
        return done("python_exception", "Python exception in the executed script.")
    if exit_code is not None and exit_code != 0:
        return done("nonzero_other")
    if is_error:
        return done("other_error")
    return {
        "category": "ok",
        "exit_code": exit_code,
        "is_error": False,
        "recipe": RECIPES["ok"],
        "semantic_hint": "",
    }
