"""ctfctl — JSON-first command line for the CTF campaign control plane."""
from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import time
from typing import Any

from .core import (
    ControlPlaneError,
    Service,
    init_campaign,
    recommend_topology,
)
from .failures import normalize_failure
from .mechanisms import DEFAULT_MECHANISM_ID, MECHANISMS
from prompts import render_brief


def _out(obj: Any) -> None:
    print(json.dumps(obj, ensure_ascii=False, indent=2, default=str))


def _bool(s: str) -> bool:
    if s.lower() in {"true", "1", "yes", "y"}:
        return True
    if s.lower() in {"false", "0", "no", "n"}:
        return False
    raise argparse.ArgumentTypeError("expected true/false")


def build_parser() -> argparse.ArgumentParser:
    default_db = os.environ.get("CTF_CONTROL_DB", os.path.join(".ctf-control", "campaign.db"))
    p = argparse.ArgumentParser(prog="ctfctl", description="Scientific CTF campaign control plane")
    p.add_argument("--db", default=default_db, help="campaign SQLite path (or CTF_CONTROL_DB)")
    sub = p.add_subparsers(dest="cmd", required=True)

    sp = sub.add_parser("init", help="create a campaign database bound to one preset/task class")
    sp.add_argument("--name", required=True)
    sp.add_argument("--preset", required=True, choices=["ctf", "ctf-author", "ctf-bench", "standard"])
    sp.add_argument("--task-class", required=True, choices=["solve", "author", "bench", "dev", "non_ctf"])
    sp.add_argument("--mechanism", type=int, default=DEFAULT_MECHANISM_ID,
                    help="collaboration mechanism id; #0 controlled_campaign is the implemented default, others are planned")
    sp.add_argument("--profile", default="balanced", choices=["lean", "balanced", "sprint", "deep", "solo"],
                    help="starting control style; every threshold can still be overridden")
    sp.add_argument("--style-hint", default=None, help="optional short natural-language collaboration style; blank uses profile default")
    sp.add_argument("--soft-limit", type=int, default=None, help="normal-work contention threshold; default from profile")
    sp.add_argument("--hard-limit", type=int, default=None, help="controller active cap; default aligns to Host maxActiveSubagents (126/128 in balanced)")
    sp.add_argument("--remind-after", type=float, default=None)
    sp.add_argument("--stall-after", type=float, default=None)
    sp.add_argument("--no-fact-timeout", type=float, default=None)
    sp.add_argument("--max-no-progress-rounds", type=int, default=None)
    sp.add_argument("--default-wall-seconds", type=float, default=None)
    sp.add_argument("--default-tool-calls", type=int, default=None)
    sp.add_argument("--default-output-tokens", type=int, default=None)

    sub.add_parser("mechanisms", help="list collaboration mechanisms: #0 implemented default, others planned")

    sp = sub.add_parser("task-add", help="add one challenge/work item with an explicit judge contract")
    sp.add_argument("--id", required=True)
    sp.add_argument("--title", required=True)
    sp.add_argument("--category", default="misc")
    sp.add_argument("--judge", required=True, help="platform|local_verifier|local_exploit|unconfirmed_only etc.")
    sp.add_argument("--claim-key", required=True)
    sp.add_argument("--priority", type=int, default=50)
    sp.add_argument("--estimated-minutes", type=float, default=25.0)
    sp.add_argument("--flag-regex", default="")
    sp.add_argument("--acceptance", default="")
    sp.add_argument("--verify-cmd", default="")
    sp.add_argument("--write-scope", default="")
    sp.add_argument("--wall-seconds", type=float, default=None)
    sp.add_argument("--tool-calls", type=int, default=None)
    sp.add_argument("--output-tokens", type=int, default=None)
    sp.add_argument("--max-attempts", type=int, default=None)

    sp = sub.add_parser("task-get", help="show a task and its attempts")
    sp.add_argument("--task", required=True)

    sp = sub.add_parser("dispatch", help="request an executor slot; returns STARTED/QUEUED/EXISTING/DUPLICATE_CLAIM")
    sp.add_argument("--task", required=True)
    sp.add_argument("--worker", required=True)
    sp.add_argument("--lane", choices=["normal", "urgent"], default="normal")
    sp.add_argument("--actor-role", choices=["controller", "console"], default="controller",
                    help="pulling/dispatch is owned by the control plane or Console, never Lead")

    sp = sub.add_parser("report", help="executor progress/usage report (structured event, not chat)")
    sp.add_argument("--ticket", type=int, required=True)
    sp.add_argument("--worker", required=True)
    sp.add_argument("--summary", required=True)
    sp.add_argument("--verified-fact", action="store_true")
    sp.add_argument("--failure-fingerprint", default="")
    sp.add_argument("--tools-delta", type=int, default=0)
    sp.add_argument("--tokens-delta", type=int, default=0)
    sp.add_argument("--input-tokens-delta", type=int, default=0)
    sp.add_argument("--cost-usd-delta", type=float, default=0.0)

    sp = sub.add_parser("complete", help="ticket finished; task becomes verification_pending, not accepted")
    sp.add_argument("--ticket", type=int, required=True)
    sp.add_argument("--summary", default="")
    sp.add_argument("--actor-role", choices=["controller", "console"], default="controller",
                    help="called after the runtime completion notice; Lead/Executor do not operate slots")

    sp = sub.add_parser("fail", help="terminate a ticket attempt; may return task to ready if attempts remain")
    sp.add_argument("--ticket", type=int, required=True)
    sp.add_argument("--reason", required=True)
    sp.add_argument("--actor-role", choices=["controller", "console"], default="controller")

    sp = sub.add_parser("cancel", help="cancel a task and its live ticket")
    sp.add_argument("--task", required=True)
    sp.add_argument("--reason", default="")

    sp = sub.add_parser("reopen", help="Lead-only reopen of blocked/dead/rejected/unconfirmed task")
    sp.add_argument("--task", required=True)
    sp.add_argument("--reason", required=True)
    sp.add_argument("--actor-role", default="lead")

    sp = sub.add_parser("tick", help="evaluate heartbeat/stall/no-progress/budget and promote queued work")

    sp = sub.add_parser("ack-stop", help="after runtime confirms a stop-requested child settled, release slot + promote")
    sp.add_argument("--ticket", type=int, required=True)
    sp.add_argument("--actor-role", choices=["controller", "console"], default="controller")

    sp = sub.add_parser("audit", help="independent auditor verdict for a local proof")
    sp.add_argument("--task", required=True)
    sp.add_argument("--auditor", required=True)
    sp.add_argument("--verdict", required=True, choices=["pass", "needs_revision", "reject"])
    sp.add_argument("--findings", required=True)

    sp = sub.add_parser("record-candidate", help="Lead records an unverified flag candidate: zero credit")
    sp.add_argument("--task", required=True)
    sp.add_argument("--flag", required=True)
    sp.add_argument("--confidence", type=float, required=True)
    sp.add_argument("--source", required=True)
    sp.add_argument("--actor-role", default="lead")

    sp = sub.add_parser("record-platform-result", help="Lead records platform receipt; accepted requires correct+ranked")
    sp.add_argument("--task", required=True)
    sp.add_argument("--flag", default="")
    sp.add_argument("--correct", type=_bool, required=True)
    sp.add_argument("--ranked", type=_bool, required=True)
    sp.add_argument("--receipt-id", required=True)
    sp.add_argument("--source", required=True)
    sp.add_argument("--actor-role", default="lead")

    sp = sub.add_parser("record-local-result", help="Lead records audited local proof (not platform accepted)")
    sp.add_argument("--task", required=True)
    sp.add_argument("--proof-type", required=True, choices=["local_verifier", "local_exploit"])
    sp.add_argument("--command", required=True)
    sp.add_argument("--output", required=True)
    sp.add_argument("--artifact", action="append", required=True)
    sp.add_argument("--exit-code", type=int, required=True)
    sp.add_argument("--reproduced", action="store_true")
    sp.add_argument("--flag", default="")
    sp.add_argument("--actor-role", default="lead")

    sp = sub.add_parser("metrics", help="result-closed metrics; platform accepted/local proofs/unconfirmed separated")

    sp = sub.add_parser("status", help="full campaign status as JSON")

    sp = sub.add_parser("events", help="read durable event outbox")
    sp.add_argument("--undelivered", action="store_true")
    sp.add_argument("--kind", default=None)

    sp = sub.add_parser("ack-events", help="mark outbox events delivered through id")
    sp.add_argument("--through-id", type=int, required=True)

    sp = sub.add_parser("brief", help="render a role brief injected with this ticket's exact contract")
    sp.add_argument("--role", choices=["lead", "console", "auditor", "executor"], required=True)
    sp.add_argument("--task", default=None)
    sp.add_argument("--worker", default="executor")

    sp = sub.add_parser("topology", help="explainable staffing suggestion from current ready tasks")
    sp.add_argument("--remaining-seconds", type=float, default=None)
    sp.add_argument("--max-instances", type=int, default=None)
    sp.add_argument("--shape", choices=["auto", "broad", "deep"], default="auto")

    sp = sub.add_parser("failure", help="normalize a tool/command failure into category + recipe")
    fsub = sp.add_subparsers(dest="failure_cmd", required=True)
    fp = fsub.add_parser("normalize")
    fp.add_argument("--exit-code", type=int, default=None)
    fp.add_argument("--text", default="")
    fp.add_argument("--is-error", action="store_true")
    fp.add_argument("--error-code", default=None)

    sp = sub.add_parser("run", help="bounded command wrapper: capture exit/stdout/stderr then normalize failure+recipe")
    sp.add_argument("--timeout", type=float, default=120.0)
    sp.add_argument("--max-tail", type=int, default=4000)
    sp.add_argument("command", nargs=argparse.REMAINDER)
    return p


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        if args.cmd == "mechanisms":
            _out({"ok": True, "default": DEFAULT_MECHANISM_ID, "mechanisms": MECHANISMS})
            return 0
        if args.cmd == "run":
            command = list(args.command)
            if command and command[0] == "--":
                command = command[1:]
            if not command:
                parser.error("run requires a command after --")
            started = time.monotonic()
            try:
                proc = subprocess.run(command, capture_output=True, text=True, errors="replace", timeout=args.timeout)
                exit_code, stdout, stderr = proc.returncode, proc.stdout or "", proc.stderr or ""
            except subprocess.TimeoutExpired as exc:
                exit_code = 124
                def _txt(x: Any) -> str:
                    if x is None:
                        return ""
                    return x.decode("utf-8", "replace") if isinstance(x, bytes) else str(x)
                stdout, stderr = _txt(exc.stdout), _txt(exc.stderr)
                stderr = f"timed out after {int(args.timeout * 1000)}ms\n" + stderr
            except FileNotFoundError as exc:
                exit_code, stdout, stderr = 127, "", f"command not found: {exc}"
            elapsed_ms = round((time.monotonic() - started) * 1000, 1)
            tail = max(0, args.max_tail)
            norm = normalize_failure(exit_code=exit_code, text=(stdout + "\n" + stderr).strip(), is_error=False)
            _out({
                "ok": exit_code == 0, "exit_code": exit_code, "elapsed_ms": elapsed_ms,
                "category": norm["category"], "recipe": norm["recipe"],
                "stdout_tail": stdout[-tail:] if tail else "", "stderr_tail": stderr[-tail:] if tail else "",
            })
            return 0
        if args.cmd == "failure":
            if args.failure_cmd == "normalize":
                _out(normalize_failure(exit_code=args.exit_code, text=args.text, is_error=args.is_error, error_code=args.error_code))
            return 0
        if args.cmd == "init":
            cfg: dict[str, Any] = {}
            for key, value in {
                "soft_limit": args.soft_limit, "hard_limit": args.hard_limit,
                "remind_after_seconds": args.remind_after, "stall_after_seconds": args.stall_after,
                "no_fact_timeout_seconds": args.no_fact_timeout, "max_no_progress_rounds": args.max_no_progress_rounds,
                "default_wall_seconds": args.default_wall_seconds, "default_tool_calls": args.default_tool_calls,
                "default_output_tokens": args.default_output_tokens,
            }.items():
                if value is not None:
                    cfg[key] = value
            svc = init_campaign(args.db, name=args.name, preset=args.preset, task_class=args.task_class,
                                mechanism_id=args.mechanism, profile=args.profile, style_hint=args.style_hint, config=cfg)
            _out({"ok": True, "meta": svc.meta()})
            return 0

        svc = Service(args.db)
        if args.cmd == "task-add":
            t = svc.add_task(
                task_id=args.id, title=args.title, category=args.category, judge_contract=args.judge,
                claim_key=args.claim_key, priority=args.priority, estimated_minutes=args.estimated_minutes,
                flag_regex=args.flag_regex, acceptance=args.acceptance, verify_cmd=args.verify_cmd,
                write_scope=args.write_scope, budget_wall_seconds=args.wall_seconds,
                budget_tool_calls=args.tool_calls, budget_output_tokens=args.output_tokens, max_attempts=args.max_attempts,
            )
            _out({"ok": True, "task": t}); return 0
        if args.cmd == "task-get":
            _out({"ok": True, "task": svc.get_task(args.task)}); return 0
        if args.cmd == "dispatch":
            r = svc.dispatch(args.task, args.worker, lane=args.lane, actor_role=args.actor_role)
            _out({"ok": True, **r}); return 0
        if args.cmd == "report":
            r = svc.report(args.ticket, worker=args.worker, summary=args.summary, verified_fact=args.verified_fact,
                           failure_fingerprint=args.failure_fingerprint, tool_calls_delta=args.tools_delta,
                           output_tokens_delta=args.tokens_delta, input_tokens_delta=args.input_tokens_delta,
                           cost_usd_delta=args.cost_usd_delta)
            _out({"ok": True, "ticket": r, "events": r.get("events", [])}); return 0
        if args.cmd == "complete":
            _out({"ok": True, **svc.complete(args.ticket, summary=args.summary, actor_role=args.actor_role)}); return 0
        if args.cmd == "fail":
            _out({"ok": True, **svc.fail(args.ticket, reason=args.reason, actor_role=args.actor_role)}); return 0
        if args.cmd == "cancel":
            _out({"ok": True, **svc.cancel(args.task, reason=args.reason)}); return 0
        if args.cmd == "reopen":
            _out({"ok": True, **svc.reopen(args.task, actor_role=args.actor_role, reason=args.reason)}); return 0
        if args.cmd == "tick":
            _out({"ok": True, **svc.tick()}); return 0
        if args.cmd == "ack-stop":
            _out({"ok": True, **svc.ack_stop(args.ticket, actor_role=args.actor_role)}); return 0
        if args.cmd == "audit":
            _out({"ok": True, **svc.record_audit(args.task, auditor=args.auditor, verdict=args.verdict, findings=args.findings)}); return 0
        if args.cmd == "record-candidate":
            _out({"ok": True, **svc.record_candidate(args.task, flag=args.flag, confidence=args.confidence, source=args.source, actor_role=args.actor_role)}); return 0
        if args.cmd == "record-platform-result":
            _out({"ok": True, **svc.record_platform_result(args.task, flag=args.flag, correct=args.correct, ranked=args.ranked,
                                                          receipt_id=args.receipt_id, source=args.source, actor_role=args.actor_role)}); return 0
        if args.cmd == "record-local-result":
            _out({"ok": True, **svc.record_local_result(args.task, proof_type=args.proof_type, command=args.command, key_output=args.output,
                                                       artifacts=args.artifact, exit_code=args.exit_code, reproduced=args.reproduced,
                                                       actor_role=args.actor_role, flag=args.flag)}); return 0
        if args.cmd == "metrics":
            _out({"ok": True, **svc.metrics()}); return 0
        if args.cmd == "status":
            _out({"ok": True, **svc.status()}); return 0
        if args.cmd == "events":
            _out({"ok": True, "events": svc.events(undelivered_only=args.undelivered, kind=args.kind)}); return 0
        if args.cmd == "ack-events":
            _out({"ok": True, "acked": svc.ack_events(args.through_id)}); return 0
        if args.cmd == "brief":
            print(render_brief(svc, args.role, task_id=args.task, worker=args.worker)); return 0
        if args.cmd == "topology":
            st = svc.status()
            _out({"ok": True, **recommend_topology(st["tasks"], remaining_seconds=args.remaining_seconds,
                                                   max_instances=args.max_instances, shape=args.shape)}); return 0
        parser.error(f"unknown command {args.cmd}")
        return 2
    except ControlPlaneError as exc:
        _out({"ok": False, "error": exc.code, "message": str(exc)})
        return 2
    except ValueError as exc:
        _out({"ok": False, "error": "VALUE_ERROR", "message": str(exc)})
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
