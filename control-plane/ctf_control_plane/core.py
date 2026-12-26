"""Deterministic control plane for a CTF campaign.

Design goals
------------
* Prompt advice is not an enforcement mechanism. Queue admission, hard child
  caps, budgets, heartbeats, stop conditions and evidence gates live here.
* One database is one campaign. Separate campaigns/presets/task classes keep
  solve, authoring, benchmark and non-CTF work out of the same KPI.
* A model can propose a verdict; only a contract-compliant receipt can move the
  ledger to a verified terminal state.

The prototype is an executable CLI/library over SQLite (stdlib only). It gates
dispatch decisions when every role uses it. True OS-level tool isolation still
needs a host adapter that issues the platform write capability only to Lead.
"""
from __future__ import annotations

import json
import os
import re
import sqlite3
import time
from contextlib import contextmanager
from typing import Any, Iterable

from .mechanisms import DEFAULT_MECHANISM_ID, MECHANISMS, mechanism_by_id


TASK_CLASSES = {"solve", "author", "bench", "dev", "non_ctf"}
PRESET_ALLOWED: dict[str, set[str]] = {
    "ctf": {"solve"},
    "ctf-author": {"author"},
    "ctf-bench": {"bench", "dev"},
    "standard": {"non_ctf"},
}
JUDGE_BY_CLASS: dict[str, set[str]] = {
    "solve": {"platform", "local_verifier", "local_exploit", "unconfirmed_only"},
    "author": {"authoring"},
    "bench": {"benchmark", "local_verifier"},
    "dev": {"qa", "dev"},
    "non_ctf": {"manual"},
}
TERMINAL_TASK_STATES = {
    "accepted", "accepted_unranked", "local_verified", "local_exploit_proof",
    "unconfirmed", "rejected", "dead_end", "blocked", "cancelled",
}
SUCCESS_TASK_STATES = {"accepted", "local_verified", "local_exploit_proof"}
LIVE_ATTEMPT_STATES = ("queued", "active")
DEFAULT_CONFIG: dict[str, Any] = {
    # Host runtime is the ceiling; keep ctfctl's default aligned with the
    # installed runtime after raising maxActiveSubagents from 8 to 128.
    "soft_limit": 126,
    "hard_limit": 128,
    "remind_after_seconds": 180.0,
    "stall_after_seconds": 480.0,
    "no_fact_timeout_seconds": 600.0,
    "max_no_progress_rounds": 3,
    "default_wall_seconds": 1500.0,
    "default_tool_calls": 120,
    "default_output_tokens": 120000,
    "default_max_attempts": 2,
}
# Starting points, not universal truths. Every value is an override-able knob.
CONTROL_PROFILES: dict[str, dict[str, Any]] = {
    "lean": {**DEFAULT_CONFIG, "remind_after_seconds": 300.0, "stall_after_seconds": 900.0,
             "no_fact_timeout_seconds": 900.0, "max_no_progress_rounds": 4,
             "default_wall_seconds": 2400.0, "default_tool_calls": 160, "default_output_tokens": 160000},
    "balanced": {**DEFAULT_CONFIG},
    "sprint": {**DEFAULT_CONFIG, "remind_after_seconds": 90.0, "stall_after_seconds": 240.0,
               "no_fact_timeout_seconds": 300.0, "max_no_progress_rounds": 2,
               "default_wall_seconds": 900.0, "default_tool_calls": 80, "default_output_tokens": 80000},
    "deep": {**DEFAULT_CONFIG, "soft_limit": 12, "hard_limit": 16, "stall_after_seconds": 600.0,
             "no_fact_timeout_seconds": 1200.0, "max_no_progress_rounds": 4,
             "default_wall_seconds": 3600.0, "default_tool_calls": 240, "default_output_tokens": 240000,
             "default_max_attempts": 3},
    "solo": {**DEFAULT_CONFIG, "soft_limit": 2, "hard_limit": 4, "stall_after_seconds": 600.0,
             "no_fact_timeout_seconds": 900.0, "default_wall_seconds": 1200.0,
             "default_tool_calls": 100, "default_output_tokens": 100000},
}
PROFILE_STYLES: dict[str, str] = {
    "lean": "宽松探索：少打断，主动汇报关键证据；主要靠 Lead 判断何时收口。",
    "balanced": "均衡：按证据推进，在关键事实、阻塞、候选和结论时更新。",
    "sprint": "冲刺：短周期收敛，优先验证最强候选并尽快交给 Lead 做结果闭环。",
    "deep": "深挖：少量强专注线程，允许更长验证周期，但每个阶段要留下可复验事实或死路证据。",
    "solo": "单线执行：由中控安排一名主解做题；主控只负责方向、优先级原则和验收裁决，不亲自执行、不拉题派题；需要时再增加独立复核。",
}


class ControlPlaneError(RuntimeError):
    code = "CONTROL_PLANE_ERROR"


class ValidationError(ControlPlaneError):
    code = "VALIDATION_ERROR"


class MechanismUnavailableError(ValidationError):
    code = "MECHANISM_NOT_AVAILABLE"


class ConflictError(ControlPlaneError):
    code = "CONFLICT"


class NotFoundError(ControlPlaneError):
    code = "NOT_FOUND"


class ModeRoutingError(ControlPlaneError):
    code = "MODE_ROUTE_MISMATCH"


class PermissionDeniedError(ControlPlaneError):
    code = "PERMISSION_DENIED"


SCHEMA = """
CREATE TABLE IF NOT EXISTS meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS tasks (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'misc',
    task_class TEXT NOT NULL,
    judge_contract TEXT NOT NULL,
    claim_key TEXT NOT NULL,
    priority INTEGER NOT NULL DEFAULT 50,
    estimated_minutes REAL NOT NULL DEFAULT 25,
    flag_regex TEXT NOT NULL DEFAULT '',
    acceptance TEXT NOT NULL DEFAULT '',
    verify_cmd TEXT NOT NULL DEFAULT '',
    write_scope TEXT NOT NULL DEFAULT '',
    budget_wall_seconds REAL NOT NULL,
    budget_tool_calls INTEGER NOT NULL,
    budget_output_tokens INTEGER NOT NULL,
    max_attempts INTEGER NOT NULL DEFAULT 2,
    status TEXT NOT NULL DEFAULT 'ready',
    blocking_reason TEXT NOT NULL DEFAULT '',
    created_at REAL NOT NULL,
    updated_at REAL NOT NULL,
    evidence_json TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS attempts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    ordinal INTEGER NOT NULL,
    worker TEXT NOT NULL,
    lane TEXT NOT NULL DEFAULT 'normal' CHECK(lane IN ('normal','urgent')),
    claim_key TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('queued','active','completed','failed','cancelled','stopped_budget','stopped_no_progress')),
    created_at REAL NOT NULL,
    started_at REAL,
    finished_at REAL,
    last_report_at REAL,
    last_verified_at REAL,
    tool_calls INTEGER NOT NULL DEFAULT 0,
    output_tokens INTEGER NOT NULL DEFAULT 0,
    input_tokens INTEGER NOT NULL DEFAULT 0,
    cost_usd REAL NOT NULL DEFAULT 0,
    failures_reported INTEGER NOT NULL DEFAULT 0,
    verified_facts INTEGER NOT NULL DEFAULT 0,
    reminder_level INTEGER NOT NULL DEFAULT 0,
    stalled INTEGER NOT NULL DEFAULT 0,
    checkpoint_round INTEGER NOT NULL DEFAULT 0,
    budget_level INTEGER NOT NULL DEFAULT 0,
    fail_fingerprint TEXT NOT NULL DEFAULT '',
    same_fail_count INTEGER NOT NULL DEFAULT 0,
    method_change_required INTEGER NOT NULL DEFAULT 0,
    stop_requested TEXT NOT NULL DEFAULT '',
    terminal_note TEXT NOT NULL DEFAULT ''
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_live_task
    ON attempts(task_id) WHERE state IN ('queued','active');
CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    created_at REAL NOT NULL,
    kind TEXT NOT NULL,
    severity TEXT NOT NULL DEFAULT 'info',
    task_id TEXT,
    ticket_id INTEGER,
    payload_json TEXT NOT NULL DEFAULT '{}',
    delivered INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS reports (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ticket_id INTEGER NOT NULL REFERENCES attempts(id) ON DELETE CASCADE,
    created_at REAL NOT NULL,
    summary TEXT NOT NULL,
    verified_fact INTEGER NOT NULL DEFAULT 0,
    failure_fingerprint TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS audits (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    created_at REAL NOT NULL,
    auditor TEXT NOT NULL,
    verdict TEXT NOT NULL CHECK(verdict IN ('pass','needs_revision','reject')),
    findings TEXT NOT NULL DEFAULT ''
);
"""


def _json_load(value: str | None, default: Any) -> Any:
    if not value:
        return default
    try:
        return json.loads(value)
    except (TypeError, ValueError):
        return default


def _row(row: sqlite3.Row | None) -> dict[str, Any] | None:
    if row is None:
        return None
    d = dict(row)
    for key in list(d):
        if key.endswith("_json"):
            d[key[:-5]] = _json_load(d.pop(key), {})
    return d


def _bool_param(value: Any, name: str) -> bool:
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)) and value in (0, 1):
        return bool(value)
    if isinstance(value, str) and value.strip().lower() in {"true", "false", "1", "0", "yes", "no"}:
        return value.strip().lower() in {"true", "1", "yes"}
    raise ValidationError(f"{name} must be boolean")


class Service:
    """One campaign database. All mutating operations run in BEGIN IMMEDIATE."""

    def __init__(self, db_path: str):
        self.db_path = os.path.abspath(db_path)
        if not os.path.exists(self.db_path):
            raise NotFoundError(f"campaign database not found: {self.db_path}; run init first")
        self.config = self._load_config()

    def _connect(self) -> sqlite3.Connection:
        con = sqlite3.connect(self.db_path, timeout=15.0)
        con.row_factory = sqlite3.Row
        con.execute("PRAGMA foreign_keys=ON")
        con.execute("PRAGMA busy_timeout=15000")
        return con

    @contextmanager
    def _tx(self):
        con = self._connect()
        try:
            con.execute("BEGIN IMMEDIATE")
            yield con
            con.commit()
        except Exception:
            con.rollback()
            raise
        finally:
            con.close()

    def _load_config(self) -> dict[str, Any]:
        con = self._connect()
        try:
            row = con.execute("SELECT value FROM meta WHERE key='config'").fetchone()
            cfg = dict(DEFAULT_CONFIG)
            if row:
                cfg.update(json.loads(row["value"]))
            return cfg
        finally:
            con.close()

    def meta(self) -> dict[str, Any]:
        con = self._connect()
        try:
            out = {r["key"]: _json_load(r["value"], r["value"]) for r in con.execute("SELECT key,value FROM meta")}
            out["db_path"] = self.db_path
            return out
        finally:
            con.close()

    def _emit(
        self,
        con: sqlite3.Connection,
        kind: str,
        *,
        now: float,
        severity: str = "info",
        task_id: str | None = None,
        ticket_id: int | None = None,
        payload: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        cur = con.execute(
            "INSERT INTO events(created_at,kind,severity,task_id,ticket_id,payload_json) VALUES(?,?,?,?,?,?)",
            (now, kind, severity, task_id, ticket_id, json.dumps(payload or {}, ensure_ascii=False, sort_keys=True)),
        )
        r = con.execute("SELECT * FROM events WHERE id=?", (cur.lastrowid,)).fetchone()
        return _row(r)  # type: ignore[return-value]

    def _task(self, con: sqlite3.Connection, task_id: str) -> sqlite3.Row:
        row = con.execute("SELECT * FROM tasks WHERE id=?", (task_id,)).fetchone()
        if row is None:
            raise NotFoundError(f"task not found: {task_id}")
        return row

    def _attempt(self, con: sqlite3.Connection, ticket_id: int) -> sqlite3.Row:
        row = con.execute("SELECT * FROM attempts WHERE id=?", (ticket_id,)).fetchone()
        if row is None:
            raise NotFoundError(f"ticket not found: {ticket_id}")
        return row

    # ----------------------------- tasks -----------------------------
    def add_task(
        self,
        *,
        task_id: str,
        title: str,
        category: str = "misc",
        judge_contract: str,
        claim_key: str,
        priority: int = 50,
        estimated_minutes: float = 25.0,
        flag_regex: str = "",
        acceptance: str = "",
        verify_cmd: str = "",
        write_scope: str = "",
        budget_wall_seconds: float | None = None,
        budget_tool_calls: int | None = None,
        budget_output_tokens: int | None = None,
        max_attempts: int | None = None,
        task_class: str | None = None,
        now: float | None = None,
    ) -> dict[str, Any]:
        now = time.time() if now is None else float(now)
        if not re.fullmatch(r"[A-Za-z0-9_.:-]{1,80}", task_id):
            raise ValidationError("task_id must match [A-Za-z0-9_.:-]{1,80}")
        camp_class = self.meta()["task_class"]
        task_class = task_class or camp_class
        if task_class != camp_class:
            raise ModeRoutingError(
                f"campaign is {camp_class}; refusing task class {task_class}. Use a separate campaign/preset."
            )
        if task_class not in JUDGE_BY_CLASS or judge_contract not in JUDGE_BY_CLASS[task_class]:
            raise ValidationError(
                f"judge_contract {judge_contract!r} not valid for task_class {task_class}; "
                f"allowed={sorted(JUDGE_BY_CLASS.get(task_class, []))}"
            )
        if not claim_key.strip():
            raise ValidationError("claim_key is required")
        if flag_regex:
            try:
                re.compile(flag_regex)
            except re.error as exc:
                raise ValidationError(f"invalid flag_regex: {exc}") from exc
        wall = float(budget_wall_seconds if budget_wall_seconds is not None else self.config["default_wall_seconds"])
        tools = int(budget_tool_calls if budget_tool_calls is not None else self.config["default_tool_calls"])
        toks = int(budget_output_tokens if budget_output_tokens is not None else self.config["default_output_tokens"])
        attempts = int(max_attempts if max_attempts is not None else self.config["default_max_attempts"])
        if wall <= 0 or tools <= 0 or toks <= 0 or attempts < 1:
            raise ValidationError("budgets and max_attempts must be positive")
        with self._tx() as con:
            exists = con.execute("SELECT id FROM tasks WHERE id=?", (task_id,)).fetchone()
            if exists:
                raise ConflictError(f"task already exists: {task_id}")
            con.execute(
                """INSERT INTO tasks(
                    id,title,category,task_class,judge_contract,claim_key,priority,estimated_minutes,
                    flag_regex,acceptance,verify_cmd,write_scope,budget_wall_seconds,budget_tool_calls,
                    budget_output_tokens,max_attempts,status,created_at,updated_at)
                   VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?, 'ready', ?, ?)""",
                (
                    task_id, title, category, task_class, judge_contract, claim_key, int(priority),
                    float(estimated_minutes), flag_regex, acceptance, verify_cmd, write_scope,
                    wall, tools, toks, attempts, now, now,
                ),
            )
            con.execute(
                "INSERT INTO events(created_at,kind,severity,task_id,payload_json) VALUES(?,?,?,?,?)",
                (now, "TASK_CREATED", "info", task_id, json.dumps({"judge_contract": judge_contract}, ensure_ascii=False)),
            )
            return _row(self._task(con, task_id))  # type: ignore[return-value]

    def get_task(self, task_id: str) -> dict[str, Any]:
        con = self._connect()
        try:
            d = _row(self._task(con, task_id))
            d["attempts"] = [_row(r) for r in con.execute("SELECT * FROM attempts WHERE task_id=? ORDER BY id", (task_id,))]
            return d  # type: ignore[return-value]
        finally:
            con.close()

    # ----------------------------- queue -----------------------------
    def _active_count(self, con: sqlite3.Connection) -> int:
        return int(con.execute("SELECT COUNT(*) FROM attempts WHERE state='active'").fetchone()[0])

    def _queue_position(self, con: sqlite3.Connection, attempt_id: int) -> int | None:
        row = con.execute("SELECT lane,created_at FROM attempts WHERE id=?", (attempt_id,)).fetchone()
        if not row or row["lane"] != "normal":
            return None
        n = con.execute(
            "SELECT COUNT(*) FROM attempts WHERE state='queued' AND lane='normal' AND (created_at<? OR (created_at=? AND id<=?))",
            (row["created_at"], row["created_at"], attempt_id),
        ).fetchone()[0]
        return int(n)

    def _dispatch_view(self, con: sqlite3.Connection, attempt_id: int, disposition: str) -> dict[str, Any]:
        a = _row(self._attempt(con, attempt_id))
        a["disposition"] = disposition
        a["active_total"] = self._active_count(con)
        a["queue_position"] = self._queue_position(con, attempt_id) if a["state"] == "queued" else None
        return a  # type: ignore[return-value]

    def _activate(self, con: sqlite3.Connection, attempt: sqlite3.Row, now: float) -> dict[str, Any]:
        con.execute(
            "UPDATE attempts SET state='active',started_at=?,last_report_at=?,last_verified_at=? WHERE id=?",
            (now, now, now, attempt["id"]),
        )
        con.execute("UPDATE tasks SET status='active',updated_at=? WHERE id=?", (now, attempt["task_id"]))
        return self._emit(
            con, "DISPATCH_STARTED", now=now, task_id=attempt["task_id"], ticket_id=attempt["id"],
            payload={"worker": attempt["worker"], "lane": attempt["lane"], "ordinal": attempt["ordinal"]},
        )

    def _promote(self, con: sqlite3.Connection, now: float) -> list[dict[str, Any]]:
        out: list[dict[str, Any]] = []
        soft, hard = int(self.config["soft_limit"]), int(self.config["hard_limit"])
        while True:
            active = self._active_count(con)
            if active >= hard:
                break
            urgent = con.execute(
                "SELECT * FROM attempts WHERE state='queued' AND lane='urgent' ORDER BY created_at,id LIMIT 1"
            ).fetchone()
            if urgent is not None:
                out.append(self._activate(con, urgent, now))
                continue
            normal = con.execute(
                "SELECT * FROM attempts WHERE state='queued' AND lane='normal' ORDER BY created_at,id LIMIT 1"
            ).fetchone()
            if normal is not None and active < soft:
                out.append(self._activate(con, normal, now))
                continue
            break
        return out

    def dispatch(self, task_id: str, worker: str, *, lane: str = "normal", actor_role: str = "controller",
                 now: float | None = None) -> dict[str, Any]:
        """Request a child slot. No exception when full: queue and return a ticket."""
        now = time.time() if now is None else float(now)
        if actor_role not in {"controller", "console"}:
            raise PermissionDeniedError("task pulling/dispatch belongs to the controller or Console, not Lead")
        if lane not in {"normal", "urgent"}:
            raise ValidationError("lane must be normal or urgent")
        if not worker.strip():
            raise ValidationError("worker is required")
        soft, hard = int(self.config["soft_limit"]), int(self.config["hard_limit"])
        with self._tx() as con:
            task = self._task(con, task_id)
            if task["status"] in TERMINAL_TASK_STATES:
                raise ConflictError(f"task {task_id} is terminal: {task['status']}; reopen it first")
            live = con.execute("SELECT * FROM attempts WHERE task_id=? AND state IN ('queued','active')", (task_id,)).fetchone()
            if live is not None:
                return self._dispatch_view(con, live["id"], "EXISTING")
            claim = con.execute(
                "SELECT * FROM attempts WHERE claim_key=? AND state IN ('queued','active') ORDER BY id LIMIT 1",
                (task["claim_key"],),
            ).fetchone()
            if claim is not None:
                v = self._dispatch_view(con, claim["id"], "DUPLICATE_CLAIM")
                v["conflicting_task_id"] = claim["task_id"]
                return v
            ordinal = int(con.execute("SELECT COALESCE(MAX(ordinal),0)+1 FROM attempts WHERE task_id=?", (task_id,)).fetchone()[0])
            active = self._active_count(con)
            can_start = active < (soft if lane == "normal" else hard)
            state = "active" if can_start else "queued"
            cur = con.execute(
                """INSERT INTO attempts(task_id,ordinal,worker,lane,claim_key,state,created_at,started_at,last_report_at,last_verified_at)
                   VALUES(?,?,?,?,?,?,?,?,?,?)""",
                (task_id, ordinal, worker, lane, task["claim_key"], state, now,
                 now if can_start else None, now if can_start else None, now if can_start else None),
            )
            ticket_id = int(cur.lastrowid)
            con.execute("UPDATE tasks SET status=?,updated_at=? WHERE id=?", (state, now, task_id))
            if can_start:
                self._emit(
                    con, "DISPATCH_STARTED", now=now, task_id=task_id, ticket_id=ticket_id,
                    payload={"worker": worker, "lane": lane, "ordinal": ordinal},
                )
                disposition = "STARTED"
            else:
                self._emit(
                    con, "DISPATCH_QUEUED", now=now, task_id=task_id, ticket_id=ticket_id,
                    payload={"worker": worker, "lane": lane, "ordinal": ordinal,
                             "active_total": active, "soft_limit": soft, "hard_limit": hard},
                )
                disposition = "QUEUED"
            return self._dispatch_view(con, ticket_id, disposition)

    # ----------------------------- reports / lifecycle -----------------------------
    def report(
        self,
        ticket_id: int,
        *,
        worker: str,
        summary: str,
        verified_fact: bool = False,
        failure_fingerprint: str = "",
        tool_calls_delta: int = 0,
        output_tokens_delta: int = 0,
        input_tokens_delta: int = 0,
        cost_usd_delta: float = 0.0,
        now: float | None = None,
    ) -> dict[str, Any]:
        now = time.time() if now is None else float(now)
        if tool_calls_delta < 0 or output_tokens_delta < 0 or input_tokens_delta < 0 or cost_usd_delta < 0:
            raise ValidationError("usage deltas must be non-negative")
        verified_fact = _bool_param(verified_fact, "verified_fact")
        with self._tx() as con:
            a = self._attempt(con, ticket_id)
            if a["state"] != "active":
                raise ConflictError(f"ticket {ticket_id} is {a['state']}, not active")
            if a["worker"] != worker:
                raise PermissionDeniedError(f"ticket {ticket_id} belongs to {a['worker']}, not {worker}")
            con.execute(
                """UPDATE attempts SET
                    tool_calls=tool_calls+?, output_tokens=output_tokens+?, input_tokens=input_tokens+?, cost_usd=cost_usd+?,
                    last_report_at=?, stalled=0, reminder_level=0
                   WHERE id=?""",
                (int(tool_calls_delta), int(output_tokens_delta), int(input_tokens_delta),
                 float(cost_usd_delta), now, ticket_id),
            )
            events: list[dict[str, Any]] = []
            if verified_fact:
                con.execute(
                    "UPDATE attempts SET last_verified_at=?,checkpoint_round=0,verified_facts=verified_facts+1,"
                    "fail_fingerprint='',same_fail_count=0,method_change_required=0 WHERE id=?",
                    (now, ticket_id),
                )
                events.append(self._emit(
                    con, "VERIFIED_FACT", now=now, task_id=a["task_id"], ticket_id=ticket_id,
                    payload={"summary": summary, "worker": worker},
                ))
            fp = failure_fingerprint.strip()
            if fp:
                con.execute("UPDATE attempts SET failures_reported=failures_reported+1 WHERE id=?", (ticket_id,))
                if fp == a["fail_fingerprint"]:
                    same = int(a["same_fail_count"]) + 1
                else:
                    same = 1
                need_change = 1 if same >= 2 else int(a["method_change_required"])
                con.execute(
                    "UPDATE attempts SET fail_fingerprint=?,same_fail_count=?,method_change_required=? WHERE id=?",
                    (fp, same, need_change, ticket_id),
                )
                if verified_fact:
                    # A fresh verified fact supersedes the previous failed fingerprint.
                    con.execute("UPDATE attempts SET fail_fingerprint='',same_fail_count=0,method_change_required=0 WHERE id=?", (ticket_id,))
                elif same >= 2:
                    events.append(self._emit(
                        con, "MUST_CHANGE_METHOD", now=now, severity="warning", task_id=a["task_id"], ticket_id=ticket_id,
                        payload={"failure_fingerprint": fp, "same_fail_count": same,
                                 "instruction": "Next attempt must change tool/method; identical retry is blocked by policy."},
                    ))

            con.execute(
                "INSERT INTO reports(ticket_id,created_at,summary,verified_fact,failure_fingerprint) VALUES(?,?,?,?,?)",
                (ticket_id, now, summary, int(verified_fact), fp),
            )
            con.execute("UPDATE tasks SET updated_at=? WHERE id=?", (now, a["task_id"]))
            result = _row(self._attempt(con, ticket_id))
            result["events"] = events  # type: ignore[assignment]
            return result  # type: ignore[return-value]

    def complete(self, ticket_id: int, *, summary: str = "", actor_role: str = "controller", now: float | None = None) -> dict[str, Any]:
        now = time.time() if now is None else float(now)
        if actor_role not in {"controller", "console"}:
            raise PermissionDeniedError("slot release is controller/Console bookkeeping after the runtime completion notice; Lead decides exceptions and Executor only reports")
        with self._tx() as con:
            a = self._attempt(con, ticket_id)
            if a["state"] != "active":
                raise ConflictError(f"only an active ticket can complete; got {a['state']}")
            con.execute("UPDATE attempts SET state='completed',finished_at=?,terminal_note=? WHERE id=?", (now, summary, ticket_id))
            con.execute("UPDATE tasks SET status='verification_pending',updated_at=? WHERE id=?", (now, a["task_id"]))
            ev = self._emit(
                con, "TASK_COMPLETED_PENDING_REVIEW", now=now, task_id=a["task_id"], ticket_id=ticket_id,
                payload={"summary": summary, "note": "Executor completion is not acceptance."},
            )
            promoted = self._promote(con, now)
            return {"ticket": _row(self._attempt(con, ticket_id)), "event": ev, "promoted": promoted}

    def fail(self, ticket_id: int, *, reason: str, actor_role: str = "controller", now: float | None = None) -> dict[str, Any]:
        now = time.time() if now is None else float(now)
        if actor_role not in {"controller", "console"}:
            raise PermissionDeniedError("slot release is controller/Console bookkeeping; Lead decides exceptions and Executor reports failure evidence")
        with self._tx() as con:
            a = self._attempt(con, ticket_id)
            if a["state"] != "active":
                raise ConflictError(f"only an active ticket can fail; got {a['state']}")
            con.execute("UPDATE attempts SET state='failed',finished_at=?,terminal_note=? WHERE id=?", (now, reason, ticket_id))
            t = self._task(con, a["task_id"])
            used = int(con.execute(
                "SELECT COUNT(*) FROM attempts WHERE task_id=? AND state IN ('failed','completed','stopped_budget','stopped_no_progress')",
                (a["task_id"],),
            ).fetchone()[0])
            if used < int(t["max_attempts"]):
                task_status = "ready"
                blocking = ""
            else:
                task_status = "dead_end"
                blocking = "max_attempts_reached"
            con.execute("UPDATE tasks SET status=?,blocking_reason=?,updated_at=? WHERE id=?", (task_status, blocking, now, a["task_id"]))
            ev = self._emit(
                con, "TICKET_FAILED", now=now, severity="warning", task_id=a["task_id"], ticket_id=ticket_id,
                payload={"reason": reason, "task_status": task_status, "attempts_used": used},
            )
            promoted = self._promote(con, now)
            return {"ticket": _row(self._attempt(con, ticket_id)), "event": ev, "promoted": promoted}

    def cancel(self, task_id: str, *, reason: str = "", now: float | None = None) -> dict[str, Any]:
        now = time.time() if now is None else float(now)
        with self._tx() as con:
            self._task(con, task_id)
            live = con.execute("SELECT * FROM attempts WHERE task_id=? AND state IN ('queued','active')", (task_id,)).fetchall()
            for a in live:
                con.execute("UPDATE attempts SET state='cancelled',finished_at=?,terminal_note=? WHERE id=?", (now, reason, a["id"]))
            con.execute("UPDATE tasks SET status='cancelled',blocking_reason=?,updated_at=? WHERE id=?", (reason, now, task_id))
            ev = self._emit(con, "TASK_CANCELLED", now=now, task_id=task_id, payload={"reason": reason})
            return {"task": _row(self._task(con, task_id)), "event": ev, "promoted": self._promote(con, now)}

    def reopen(self, task_id: str, *, actor_role: str = "lead", reason: str = "", now: float | None = None) -> dict[str, Any]:
        now = time.time() if now is None else float(now)
        if actor_role != "lead":
            raise PermissionDeniedError("only Lead may reopen a terminal/blocked task")
        if not reason.strip():
            raise ValidationError("reason is required")
        with self._tx() as con:
            t = self._task(con, task_id)
            if t["status"] in {"accepted", "accepted_unranked", "local_verified", "local_exploit_proof"}:
                raise ConflictError(f"verified outcome {t['status']} is immutable and cannot be reopened")
            live = con.execute("SELECT COUNT(*) FROM attempts WHERE task_id=? AND state IN ('queued','active')", (task_id,)).fetchone()[0]
            if live:
                raise ConflictError("task still has a live ticket")
            # Reopening extends the attempt allowance so the new dispatch is not rejected.
            con.execute(
                "UPDATE tasks SET status='ready',blocking_reason='',max_attempts=max(max_attempts, (SELECT COUNT(*)+1 FROM attempts WHERE task_id=?)),updated_at=? WHERE id=?",
                (task_id, now, task_id),
            )
            ev = self._emit(con, "TASK_REOPENED", now=now, task_id=task_id, payload={"reason": reason, "actor_role": actor_role})
            return {"task": _row(self._task(con, task_id)), "event": ev}

    # ----------------------------- health / budgets -----------------------------
    def tick(self, *, now: float | None = None) -> dict[str, Any]:
        now = time.time() if now is None else float(now)
        cfg = self.config
        produced: list[dict[str, Any]] = []
        with self._tx() as con:
            rows = con.execute(
                """SELECT a.*,t.budget_wall_seconds,t.budget_tool_calls,t.budget_output_tokens
                   FROM attempts a JOIN tasks t ON t.id=a.task_id WHERE a.state='active' ORDER BY a.id"""
            ).fetchall()
            for a in rows:
                tid = a["id"]
                task_id = a["task_id"]
                # A stop is a request to the runtime, not proof the child is gone.
                # Keep counting the slot until ack_stop() after the child settles.
                if a["stop_requested"]:
                    continue
                report_age = now - float(a["last_report_at"] or a["started_at"] or now)
                remind = float(cfg["remind_after_seconds"])
                stall_after = float(cfg["stall_after_seconds"])
                reminder_level = int(a["reminder_level"])
                stalled = int(a["stalled"])
                if report_age >= remind and reminder_level < 1:
                    reminder_level = 1
                    con.execute("UPDATE attempts SET reminder_level=1 WHERE id=?", (tid,))
                    produced.append(self._emit(
                        con, "REPORT_OVERDUE", now=now, severity="warning", task_id=task_id, ticket_id=tid,
                        payload={"silent_seconds": report_age, "sla_seconds": remind},
                    ))
                if report_age >= stall_after and not stalled:
                    stalled = 1
                    con.execute("UPDATE attempts SET stalled=1 WHERE id=?", (tid,))
                    produced.append(self._emit(
                        con, "STALLED", now=now, severity="error", task_id=task_id, ticket_id=tid,
                        payload={"silent_seconds": report_age, "threshold_seconds": stall_after,
                                 "decision_required": "continue / switch hypothesis / reassign / stop"},
                    ))

                # No-progress checkpoint windows since the last verified fact (or start).
                no_fact_elapsed = now - float(a["last_verified_at"] or a["started_at"] or now)
                timeout = float(cfg["no_fact_timeout_seconds"])
                windows = int(no_fact_elapsed // timeout) if timeout > 0 else 0
                cp = int(a["checkpoint_round"])
                max_rounds = int(cfg["max_no_progress_rounds"])
                if windows > cp:
                    stop = False
                    for r in range(cp + 1, windows + 1):
                        cp = r
                        if r >= max_rounds:
                            con.execute("UPDATE attempts SET checkpoint_round=? WHERE id=?", (r, tid))
                            con.execute("UPDATE attempts SET stop_requested='no_progress',terminal_note='no new verified fact' WHERE id=?", (tid,))
                            con.execute("UPDATE tasks SET status='dead_end',blocking_reason='no_progress',updated_at=? WHERE id=?", (now, task_id))
                            produced.append(self._emit(
                                con, "STOP_NO_PROGRESS", now=now, severity="error", task_id=task_id, ticket_id=tid,
                                payload={"rounds": r, "elapsed_without_fact_seconds": no_fact_elapsed,
                                         "runtime_release_required": True,
                                         "action": "interrupt child + wait/runtime completion notice, then ack-stop; preserve dead-end; Lead may reopen with new hypothesis"},
                            ))
                            stop = True
                            break
                        con.execute("UPDATE attempts SET checkpoint_round=? WHERE id=?", (r, tid))
                        produced.append(self._emit(
                            con, "CHECKPOINT_NO_FACT", now=now, severity="warning", task_id=task_id, ticket_id=tid,
                            payload={"round": r, "max_rounds": max_rounds,
                                     "instruction": "record a verified fact, kill the current hypothesis, or revise the ticket"},
                        ))
                    if stop:
                        continue

                elapsed = now - float(a["started_at"] or now)
                ratios = {
                    "wall": elapsed / float(a["budget_wall_seconds"]),
                    "tool_calls": int(a["tool_calls"]) / int(a["budget_tool_calls"]),
                    "output_tokens": int(a["output_tokens"]) / int(a["budget_output_tokens"]),
                }
                max_name, max_ratio = max(ratios.items(), key=lambda kv: kv[1])
                level = 3 if max_ratio >= 1.0 else (2 if max_ratio >= 0.8 else (1 if max_ratio >= 0.5 else 0))
                old_level = int(a["budget_level"])
                if level > old_level:
                    con.execute("UPDATE attempts SET budget_level=? WHERE id=?", (level, tid))
                    payload = {"previous_level": old_level, "level": level, "ratios": ratios, "binding_dimension": max_name}
                    if level == 3:
                        con.execute("UPDATE attempts SET stop_requested='budget_exhausted',terminal_note=? WHERE id=?", ("budget exhausted", tid))
                        con.execute("UPDATE tasks SET status='blocked',blocking_reason='budget_exhausted',updated_at=? WHERE id=?", (now, task_id))
                        produced.append(self._emit(
                            con, "STOP_BUDGET_EXHAUSTED", now=now, severity="error", task_id=task_id, ticket_id=tid,
                            payload={**payload, "runtime_release_required": True,
                                     "action": "interrupt child + wait/runtime completion notice, then ack-stop; preserve artifacts; verify/report or Lead reopens with new budget"},
                        ))
                    elif level == 2:
                        produced.append(self._emit(
                            con, "CHECKPOINT_BUDGET_80", now=now, severity="warning", task_id=task_id, ticket_id=tid,
                            payload={**payload, "instruction": "freeze scope, verify the strongest candidate, prepare stop/dead-end report"},
                        ))
                    else:
                        produced.append(self._emit(
                            con, "BUDGET_HALF_NOTICE", now=now, task_id=task_id, ticket_id=tid,
                            payload={**payload, "instruction": "report which hypotheses remain and expected cost to next verified fact"},
                        ))
            promoted = self._promote(con, now)
            active_total = self._active_count(con)
        return {"events": produced, "promoted": promoted, "active_total": active_total}

    def ack_stop(self, ticket_id: int, *, actor_role: str = "controller", now: float | None = None) -> dict[str, Any]:
        """Called after the runtime confirms a stop-requested child has actually settled.

        Only then is the concurrency slot released and the next queued ticket promoted.
        A DSH host wrapper should call this automatically from the completion notice;
        in CLI-only use controller/Console calls it after the child acknowledges/stops.
        """
        now = time.time() if now is None else float(now)
        if actor_role not in {"controller", "console"}:
            raise PermissionDeniedError("only controller/Console may confirm a runtime stop and release the slot")
        with self._tx() as con:
            a = self._attempt(con, ticket_id)
            if a["state"] != "active" or not a["stop_requested"]:
                raise ConflictError(f"ticket {ticket_id} has no active stop request")
            reason = a["stop_requested"]
            new_state = "stopped_budget" if reason == "budget_exhausted" else "stopped_no_progress"
            con.execute(
                "UPDATE attempts SET state=?,stop_requested='',finished_at=? WHERE id=?",
                (new_state, now, ticket_id),
            )
            ev = self._emit(
                con, "STOP_ACKED_SLOT_RELEASED", now=now, severity="info", task_id=a["task_id"], ticket_id=ticket_id,
                payload={"reason": reason, "final_attempt_state": new_state},
            )
            promoted = self._promote(con, now)
            active_total = self._active_count(con)
        return {"ticket": self.get_task(a["task_id"])["attempts"][-1], "event": ev, "promoted": promoted,
                "active_total": active_total}

    # ----------------------------- evidence gates -----------------------------
    def record_audit(
        self, task_id: str, *, auditor: str, verdict: str, findings: str = "", now: float | None = None
    ) -> dict[str, Any]:
        now = time.time() if now is None else float(now)
        if verdict not in {"pass", "needs_revision", "reject"}:
            raise ValidationError("audit verdict must be pass|needs_revision|reject")
        if not auditor.strip() or not findings.strip():
            raise ValidationError("auditor and findings are required")
        with self._tx() as con:
            task = self._task(con, task_id)
            if task["status"] != "verification_pending":
                raise ConflictError("audit requires verification_pending after the executor completes the ticket")
            last = con.execute(
                "SELECT worker FROM attempts WHERE task_id=? AND state != 'queued' ORDER BY id DESC LIMIT 1", (task_id,)
            ).fetchone()
            if last is not None and last["worker"] == auditor:
                raise PermissionDeniedError("auditor must be independent from the latest executor")
            cur = con.execute(
                "INSERT INTO audits(task_id,created_at,auditor,verdict,findings) VALUES(?,?,?,?,?)",
                (task_id, now, auditor, verdict, findings),
            )
            audit = con.execute("SELECT * FROM audits WHERE id=?", (cur.lastrowid,)).fetchone()
            ev = self._emit(
                con, "AUDIT_RECORDED", now=now, task_id=task_id,
                payload={"auditor": auditor, "verdict": verdict},
            )
            return {"audit": _row(audit), "event": ev}

    def _latest_audit(self, con: sqlite3.Connection, task_id: str) -> sqlite3.Row | None:
        return con.execute("SELECT * FROM audits WHERE task_id=? ORDER BY id DESC LIMIT 1", (task_id,)).fetchone()

    def _close_live(self, con: sqlite3.Connection, task_id: str, state: str, note: str, now: float) -> None:
        con.execute(
            "UPDATE attempts SET state=?,finished_at=?,terminal_note=? WHERE task_id=? AND state IN ('queued','active')",
            (state, now, note, task_id),
        )

    def record_candidate(
        self, task_id: str, *, flag: str, confidence: float, source: str, actor_role: str = "lead", now: float | None = None
    ) -> dict[str, Any]:
        now = time.time() if now is None else float(now)
        if actor_role != "lead":
            raise PermissionDeniedError("only Lead may record a candidate verdict")
        if not flag.strip() or not source.strip():
            raise ValidationError("flag and source are required")
        if not (0.0 <= float(confidence) <= 1.0):
            raise ValidationError("confidence must be in [0,1]")
        with self._tx() as con:
            t = self._task(con, task_id)
            if t["task_class"] != "solve":
                raise ValidationError("candidate records apply to solve tasks only")
            if t["flag_regex"] and not re.fullmatch(t["flag_regex"], flag):
                raise ValidationError("candidate does not match the task flag_regex")
            evidence = {
                "status": "unconfirmed", "flag": flag, "confidence": float(confidence),
                "source": source, "recorded_at": now, "note": "Not a solve: counts as 0 until Accepted/local verdict.",
            }
            self._close_live(con, task_id, "completed", "candidate awaiting external verdict", now)
            con.execute(
                "UPDATE tasks SET status='unconfirmed',evidence_json=?,updated_at=? WHERE id=?",
                (json.dumps(evidence, ensure_ascii=False), now, task_id),
            )
            ev = self._emit(con, "CANDIDATE_UNCONFIRMED", now=now, task_id=task_id, payload=evidence)
            return {"task": _row(self._task(con, task_id)), "event": ev, "promoted": self._promote(con, now)}

    def record_platform_result(
        self, task_id: str, *, flag: str, correct: bool, ranked: bool, receipt_id: str, source: str,
        actor_role: str = "lead", now: float | None = None,
    ) -> dict[str, Any]:
        now = time.time() if now is None else float(now)
        if actor_role != "lead":
            raise PermissionDeniedError("platform write/result capability belongs to Lead only")
        correct = _bool_param(correct, "correct")
        ranked = _bool_param(ranked, "ranked")
        with self._tx() as con:
            t = self._task(con, task_id)
            if t["judge_contract"] != "platform" or t["task_class"] != "solve":
                raise ValidationError("platform receipts only apply to task_class=solve with judge_contract=platform")
            if not receipt_id.strip() or not source.strip():
                raise ValidationError("receipt_id and source are required")
            if correct and not flag.strip():
                raise ValidationError("flag is required for a correct platform result")
            if correct and t["flag_regex"] and not re.fullmatch(t["flag_regex"], flag):
                raise ValidationError("accepted flag does not match task flag_regex; fix contract before recording")
            if correct and ranked:
                status = "accepted"
            elif correct:
                status = "accepted_unranked"
            else:
                status = "rejected"
            evidence = {
                "status": status, "flag": flag, "correct": correct, "ranked": ranked,
                "receipt_id": receipt_id, "source": source, "recorded_at": now, "judge": "platform",
            }
            self._close_live(con, task_id, "completed" if correct else "failed",
                             "platform receipt recorded" if correct else "platform rejected", now)
            con.execute(
                "UPDATE tasks SET status=?,evidence_json=?,updated_at=?,blocking_reason=? WHERE id=?",
                (status, json.dumps(evidence, ensure_ascii=False), now, "" if correct else "platform_rejected", task_id),
            )
            ev = self._emit(con, "RESULT_RECORDED", now=now, severity="info" if correct else "warning",
                            task_id=task_id, payload=evidence)
            return {"task": _row(self._task(con, task_id)), "event": ev, "promoted": self._promote(con, now)}

    def record_local_result(
        self, task_id: str, *, proof_type: str, command: str, key_output: str, artifacts: Iterable[str],
        exit_code: int, reproduced: bool, actor_role: str = "lead", flag: str = "", now: float | None = None,
    ) -> dict[str, Any]:
        now = time.time() if now is None else float(now)
        if actor_role != "lead":
            raise PermissionDeniedError("only Lead may record a local verification result")
        reproduced = _bool_param(reproduced, "reproduced")
        artifacts = [str(x) for x in artifacts if str(x).strip()]
        with self._tx() as con:
            t = self._task(con, task_id)
            expected = {"local_verifier": "local_verifier", "local_exploit": "local_exploit"}.get(proof_type)
            if expected is None:
                raise ValidationError("proof_type must be local_verifier or local_exploit")
            if t["task_class"] != "solve" or t["judge_contract"] != expected:
                raise ValidationError(
                    f"task contract is class={t['task_class']} judge={t['judge_contract']}; cannot record {proof_type}"
                )
            missing = []
            if not command.strip():
                missing.append("command")
            if not key_output.strip():
                missing.append("key_output")
            if not artifacts:
                missing.append("artifacts")
            if int(exit_code) != 0:
                missing.append("exit_code=0")
            if not reproduced:
                missing.append("reproduced=true")
            if flag and t["flag_regex"] and not re.fullmatch(t["flag_regex"], flag):
                missing.append("flag_regex")
            audit = self._latest_audit(con, task_id)
            last_attempt = con.execute(
                "SELECT finished_at FROM attempts WHERE task_id=? AND state != 'queued' ORDER BY id DESC LIMIT 1",
                (task_id,),
            ).fetchone()
            audit_current = bool(
                audit is not None and audit["verdict"] == "pass" and
                (last_attempt is None or last_attempt["finished_at"] is None or audit["created_at"] >= last_attempt["finished_at"])
            )
            if not audit_current:
                missing.append("independent audit pass")
            if missing:
                raise ValidationError("evidence gate failed: missing " + ", ".join(missing))
            status = "local_verified" if proof_type == "local_verifier" else "local_exploit_proof"
            evidence = {
                "status": status, "flag": flag, "command": command, "key_output": key_output,
                "artifacts": artifacts, "exit_code": int(exit_code), "reproduced": True,
                "auditor": audit["auditor"], "audit_id": audit["id"] if audit else None,
                "recorded_at": now, "judge": proof_type,
                "note": "Local proof is NOT a platform Accepted flag.",
            }
            self._close_live(con, task_id, "completed", "local proof recorded", now)
            con.execute(
                "UPDATE tasks SET status=?,evidence_json=?,updated_at=?,blocking_reason='' WHERE id=?",
                (status, json.dumps(evidence, ensure_ascii=False), now, task_id),
            )
            ev = self._emit(con, "RESULT_RECORDED", now=now, task_id=task_id, payload=evidence)
            return {"task": _row(self._task(con, task_id)), "event": ev, "promoted": self._promote(con, now)}

    # ----------------------------- views / metrics -----------------------------
    def status(self) -> dict[str, Any]:
        con = self._connect()
        try:
            tasks = [_row(r) for r in con.execute("SELECT * FROM tasks ORDER BY priority DESC,created_at,id")]
            for t in tasks:
                atts = [_row(r) for r in con.execute("SELECT * FROM attempts WHERE task_id=? ORDER BY id", (t["id"],))]
                t["attempts"] = atts
                live = next((a for a in atts if a["state"] in LIVE_ATTEMPT_STATES), None)
                if live and live["state"] == "queued":
                    live["queue_position"] = self._queue_position(con, live["id"])
            active = [a for t in tasks for a in t["attempts"] if a["state"] == "active"]
            queued = [a for t in tasks for a in t["attempts"] if a["state"] == "queued"]
            return {
                "campaign": self.meta(), "active_count": len(active), "queued_count": len(queued),
                "soft_limit": int(self.config["soft_limit"]), "hard_limit": int(self.config["hard_limit"]),
                "tasks": tasks,
            }
        finally:
            con.close()

    def metrics(self) -> dict[str, Any]:
        """Result-closed metrics. Never counts unconfirmed/local proof as Accepted."""
        con = self._connect()
        try:
            sql = """
            SELECT t.task_class,t.judge_contract,
              COUNT(*) AS tasks,
              SUM(CASE WHEN t.status='accepted' THEN 1 ELSE 0 END) AS accepted,
              SUM(CASE WHEN t.status='accepted_unranked' THEN 1 ELSE 0 END) AS accepted_unranked,
              SUM(CASE WHEN t.status='rejected' THEN 1 ELSE 0 END) AS rejected,
              SUM(CASE WHEN t.status='local_verified' THEN 1 ELSE 0 END) AS local_verified,
              SUM(CASE WHEN t.status='local_exploit_proof' THEN 1 ELSE 0 END) AS local_exploit_proof,
              SUM(CASE WHEN t.status='unconfirmed' THEN 1 ELSE 0 END) AS unconfirmed,
              SUM(CASE WHEN t.status='blocked' THEN 1 ELSE 0 END) AS blocked,
              SUM(CASE WHEN t.status='dead_end' THEN 1 ELSE 0 END) AS dead_end,
              SUM(CASE WHEN t.status IN ('ready','queued','active','verification_pending') THEN 1 ELSE 0 END) AS open,
              COALESCE(SUM(a.tool_calls),0) AS tool_calls,
              COALESCE(SUM(a.output_tokens),0) AS output_tokens,
              COALESCE(SUM(a.input_tokens),0) AS input_tokens,
              COALESCE(SUM(a.cost_usd),0) AS cost_usd,
              COALESCE(SUM(a.failures_reported),0) AS failures_reported,
              COALESCE(SUM(a.verified_facts),0) AS verified_facts
            FROM tasks t LEFT JOIN (
              SELECT task_id,SUM(tool_calls) tool_calls,SUM(output_tokens) output_tokens,
                     SUM(input_tokens) input_tokens,SUM(cost_usd) cost_usd,
                     SUM(failures_reported) failures_reported,SUM(verified_facts) verified_facts
              FROM attempts GROUP BY task_id
            ) a ON a.task_id=t.id
            GROUP BY t.task_class,t.judge_contract ORDER BY t.task_class,t.judge_contract
            """
            rows = [dict(r) for r in con.execute(sql)]
            totals = {k: sum(r[k] for r in rows) for k in (
                "tasks", "accepted", "accepted_unranked", "rejected", "local_verified", "local_exploit_proof",
                "unconfirmed", "blocked", "dead_end", "open", "tool_calls", "output_tokens", "input_tokens",
                "failures_reported", "verified_facts",
            )}
            verified_results = totals["accepted"] + totals["local_verified"] + totals["local_exploit_proof"]
            totals["verified_results"] = verified_results
            for r in rows:
                verified = r["accepted"] + r["local_verified"] + r["local_exploit_proof"]
                r["verified_results"] = verified
                r["calls_per_accepted_platform"] = round(r["tool_calls"] / r["accepted"], 2) if r["accepted"] else None
                r["output_tokens_per_accepted_platform"] = round(r["output_tokens"] / r["accepted"], 1) if r["accepted"] else None
                r["calls_per_verified_result"] = round(r["tool_calls"] / verified, 2) if verified else None
                r["output_tokens_per_verified_result"] = round(r["output_tokens"] / verified, 1) if verified else None
            return {
                "campaign": {k: v for k, v in self.meta().items() if k != "config"},
                "rows": rows, "totals": totals,
                "note": "Accepted counts only judge_contract=platform task_class=solve. Local proofs and UNCONFIRMED are separate.",
            }
        finally:
            con.close()

    def events(self, *, undelivered_only: bool = False, kind: str | None = None) -> list[dict[str, Any]]:
        con = self._connect()
        try:
            sql = "SELECT * FROM events WHERE 1=1"
            args: list[Any] = []
            if undelivered_only:
                sql += " AND delivered=0"
            if kind:
                sql += " AND kind=?"
                args.append(kind)
            sql += " ORDER BY id"
            return [_row(r) for r in con.execute(sql, args)]  # type: ignore[list-item]
        finally:
            con.close()

    def ack_events(self, through_id: int, now: float | None = None) -> int:
        with self._tx() as con:
            cur = con.execute("UPDATE events SET delivered=1 WHERE delivered=0 AND id<=?", (int(through_id),))
            return int(cur.rowcount)


def init_campaign(
    db_path: str,
    *,
    name: str,
    preset: str,
    task_class: str,
    mechanism_id: int = DEFAULT_MECHANISM_ID,
    profile: str = "balanced",
    style_hint: str | None = None,
    config: dict[str, Any] | None = None,
    now: float | None = None,
) -> Service:
    """Create one campaign DB. Reject mixed preset/task-class usage up front."""
    now = time.time() if now is None else float(now)
    mechanism = mechanism_by_id(int(mechanism_id))
    if mechanism is None or not mechanism.get("available"):
        state = "unknown" if mechanism is None else mechanism["status"]
        raise MechanismUnavailableError(
            f"collaboration mechanism #{mechanism_id} is {state}; only mechanism #0 "
            f"({MECHANISMS[0]['name']}) is currently implemented. See `ctfctl mechanisms` and docs/v3/COLLABORATION-MECHANISMS.md."
        )
    if preset not in PRESET_ALLOWED:
        raise ValidationError(f"unknown preset {preset!r}; allowed={sorted(PRESET_ALLOWED)}")
    if task_class not in TASK_CLASSES:
        raise ValidationError(f"unknown task_class {task_class!r}")
    if profile not in CONTROL_PROFILES:
        raise ValidationError(f"unknown control profile {profile!r}; choose {sorted(CONTROL_PROFILES)}")
    if task_class not in PRESET_ALLOWED[preset]:
        rec = next((p for p, allowed in PRESET_ALLOWED.items() if task_class in allowed), None)
        raise ModeRoutingError(
            f"preset {preset!r} only allows {sorted(PRESET_ALLOWED[preset])}, got task_class={task_class!r}; "
            f"route to preset {rec!r} instead"
        )
    test_cfg = dict(CONTROL_PROFILES[profile])
    if config:
        test_cfg.update(config)
    if int(test_cfg["soft_limit"]) > int(test_cfg["hard_limit"]):
        raise ValidationError("soft_limit cannot exceed hard_limit")
    db_path = os.path.abspath(db_path)
    if os.path.exists(db_path):
        raise ConflictError(f"database already exists: {db_path}")
    os.makedirs(os.path.dirname(db_path), exist_ok=True)
    con = sqlite3.connect(db_path)
    try:
        con.execute("PRAGMA journal_mode=WAL")
        con.executescript(SCHEMA)
        cfg = dict(CONTROL_PROFILES[profile])
        if config:
            cfg.update(config)

        meta = {
            "name": name, "preset": preset, "task_class": task_class, "created_at": str(now),
            "mechanism_id": str(mechanism["id"]), "mechanism_key": mechanism["key"],
            "profile": profile, "style_hint": (style_hint.strip() if style_hint and style_hint.strip() else PROFILE_STYLES[profile]),
            "config": json.dumps(cfg, ensure_ascii=False, sort_keys=True),
        }
        con.executemany("INSERT INTO meta(key,value) VALUES(?,?)", list(meta.items()))
        con.execute(
            "INSERT INTO events(created_at,kind,severity,payload_json) VALUES(?,?,?,?)",
            (now, "CAMPAIGN_INITIALIZED", "info", json.dumps({"name": name, "preset": preset, "task_class": task_class, "profile": profile, "mechanism_id": mechanism["id"], "mechanism_key": mechanism["key"]}, ensure_ascii=False)),
        )
        con.commit()
    finally:
        con.close()
    return Service(db_path)


def recommend_topology(
    tasks: Iterable[dict[str, Any]], *, remaining_seconds: float | None = None,
    max_instances: int | None = None, max_normal: int = 6, shape: str = "auto",
) -> dict[str, Any]:
    """Small, explainable staffing heuristic; it is not a performance verdict."""
    ready = [t for t in tasks if t.get("status") in {"ready", "queued", "active"}]
    n = len(ready)
    reasons: list[str] = []
    if n == 0:
        topo, roles, desired = "standby", ["lead"], 0
        reasons.append("no ready challenges; keep Lead only and inspect intake")
    elif n == 1:
        topo, roles = "single_lane", ["lead", "executor", "independent_auditor_on_local_candidate"]
        desired = 1
        reasons += ["single task: still assign one fresh executor; Lead does not perform execution work",
                    "Lead decides/verifies via evidence; local proof still requires an independent auditor"]
    elif n <= 3:
        topo, roles = "small_team", ["lead", "executor_per_task", "auditor_on_candidate"]
        desired = n
        reasons.append("2-3 ready tasks: one fresh executor per task, no standing Console unless coordination volume grows")
    else:
        topo, roles = "parallel_campaign", ["lead", "console", "executor_per_task", "auditor_pool"]
        desired = min(max_normal, n, max_instances or max_normal)
        reasons.append(">=4 ready tasks: dedicated Console and one executor per task; reserve 2 hard slots for urgent audit/retry")
    if shape == "deep":
        desired = min(desired, 3) if desired else 0
        topo = "deep_stack" if n and n <= 3 else topo
        reasons.append("deep/coupled shape: cap parallel hypotheses at 3 and require distinct claim_key")
    if max_instances is not None:
        desired = min(desired, int(max_instances))
        reasons.append(f"instance/worker cap={max_instances}")
    if remaining_seconds is not None and remaining_seconds < 1800 and desired > 2:
        desired = 2
        reasons.append("<=30 minutes remaining: reduce to 2 parallel bets and protect verification/submission time")
    return {
        "topology": topo, "ready_tasks": n, "desired_normal_concurrency": max(0, desired),
        "soft_limit": max_normal, "hard_limit": 8, "roles": roles, "reasons": reasons,
        "note": "Heuristic only; validate with matched-task outcome data before treating as causal.",
    }
