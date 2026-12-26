"""Prompt renderer for role briefs."""
from __future__ import annotations

from pathlib import Path
from typing import Any


PROMPT_DIR = Path(__file__).resolve().parent


def _value(v: Any, default: str = "") -> str:
    if v is None:
        return default
    if isinstance(v, float) and v.is_integer():
        return str(int(v))
    return str(v)


def render_brief(service: Any, role: str, *, task_id: str | None = None, worker: str = "executor") -> str:
    if role not in {"lead", "console", "auditor", "executor"}:
        raise ValueError("role must be lead|console|auditor|executor")
    template = (PROMPT_DIR / f"{role}.md").read_text(encoding="utf-8")
    meta = service.meta()
    cfg = service.config
    values: dict[str, Any] = {
        "DATABASE_PATH": service.db_path,
        "PRESET": meta.get("preset", ""),
        "TASK_CLASS": meta.get("task_class", ""),
        "PROFILE": meta.get("profile", "balanced"),
        "STYLE_HINT": meta.get("style_hint", ""),
        "SOFT_LIMIT": cfg["soft_limit"],
        "HARD_LIMIT": cfg["hard_limit"],
        "WORKER": worker,
    }
    if task_id is not None:
        t = service.get_task(task_id)
        values.update({
            "TASK_ID": t["id"], "TITLE": t["title"], "CATEGORY": t["category"],
            "TASK_CLASS": t["task_class"], "JUDGE_CONTRACT": t["judge_contract"],
            "CLAIM_KEY": t["claim_key"], "FLAG_REGEX": t["flag_regex"],
            "ACCEPTANCE": t["acceptance"] or "specified by the judge contract",
            "VERIFY_CMD": t["verify_cmd"] or "(not supplied; auditor derives equivalence)",
            "WRITE_SCOPE": t["write_scope"] or f"campaign/challenges/{t['id']}/",
            "BUDGET_WALL_SECONDS": t["budget_wall_seconds"],
            "BUDGET_TOOL_CALLS": t["budget_tool_calls"],
            "BUDGET_OUTPUT_TOKENS": t["budget_output_tokens"],
        })
    # Replace only explicit ${TOKEN} placeholders, preserving all other braces.
    import re
    def repl(match: re.Match[str]) -> str:
        key = match.group(1)
        if key not in values:
            raise ValueError(f"missing prompt value: {key}")
        return _value(values[key])
    return re.sub(r"\$\{([A-Z_]+)\}", repl, template)
