import json
import os
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from ctf_control_plane import (  # noqa: E402
    ConflictError,
    DEFAULT_MECHANISM_ID,
    MECHANISMS,
    MechanismUnavailableError,
    ModeRoutingError,
    PermissionDeniedError,
    Service,
    ValidationError,
    init_campaign,
    normalize_failure,
    recommend_topology,
)


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)
        self.db = str(self.dir / "campaign.db")

    def tearDown(self):
        self.tmp.cleanup()

    def campaign(self, preset="ctf", task_class="solve", **cfg):
        defaults = dict(
            soft_limit=6, hard_limit=8, remind_after_seconds=180, stall_after_seconds=480,
            no_fact_timeout_seconds=600, max_no_progress_rounds=3,
            default_wall_seconds=1500, default_tool_calls=120, default_output_tokens=120000,
        )
        defaults.update(cfg)
        return init_campaign(self.db, name="unit", preset=preset, task_class=task_class, config=defaults, now=100.0)

    def task(self, svc, tid, **kw):
        base = dict(
            task_id=tid, title=f"task {tid}", category="web", judge_contract="platform",
            claim_key=f"claim/{tid}", now=101.0,
        )
        base.update(kw)
        return svc.add_task(**base)


class TestModeBoundary(Base):
    def test_mechanism_zero_is_default_and_others_are_planned(self):
        self.assertEqual(DEFAULT_MECHANISM_ID, 0)
        self.assertTrue(MECHANISMS[0]["available"])
        self.assertEqual(MECHANISMS[0]["key"], "controlled_campaign")
        self.assertEqual(MECHANISMS[0]["status"], "implemented_default")
        for m in MECHANISMS[1:]:
            self.assertFalse(m["available"], m)
            self.assertTrue(m["status"].startswith("planned"), m)
        svc = self.campaign()
        meta = svc.meta()
        self.assertEqual(meta["mechanism_id"], 0)
        self.assertEqual(meta["mechanism_key"], "controlled_campaign")
        with self.assertRaises(MechanismUnavailableError) as cm:
            init_campaign(str(self.dir / "m1.db"), name="future", preset="ctf", task_class="solve", mechanism_id=1, now=1)
        self.assertEqual(cm.exception.code, "MECHANISM_NOT_AVAILABLE")
        with self.assertRaises(MechanismUnavailableError):
            init_campaign(str(self.dir / "m99.db"), name="bad", preset="ctf", task_class="solve", mechanism_id=99, now=1)

    def test_preset_task_class_contract(self):
        with self.assertRaises(ModeRoutingError) as cm:
            self.campaign(preset="ctf", task_class="author")
        self.assertIn("ctf-author", str(cm.exception))
        svc = self.campaign()
        self.assertEqual(svc.meta()["preset"], "ctf")
        # A campaign can never silently accept another class of work.
        with self.assertRaises(ModeRoutingError):
            self.task(svc, "A1", task_class="author", judge_contract="authoring")
        with self.assertRaises(ValidationError):
            self.task(svc, "A2", judge_contract="authoring")
        with self.assertRaises(ConflictError):
            init_campaign(self.db, name="dup", preset="ctf", task_class="solve")

    def test_other_presets_are_separate(self):
        p = str(self.dir / "author.db")
        s = init_campaign(p, name="author", preset="ctf-author", task_class="author", now=1)
        t = s.add_task(task_id="AUTH-1", title="write challenge", judge_contract="authoring", claim_key="author/x", now=2)
        self.assertEqual(t["task_class"], "author")
        # authoring acceptance is not a CTF solve result
        with self.assertRaises(ValidationError):
            s.record_platform_result("AUTH-1", flag="x", correct=True, ranked=True, receipt_id="r", source="s")

    def test_validation_errors(self):
        svc = self.campaign()
        with self.assertRaises(ValidationError):
            self.task(svc, "bad id with space")
        with self.assertRaises(ValidationError):
            self.task(svc, "B", flag_regex="[")
        with self.assertRaises(ValidationError):
            self.task(svc, "C", budget_wall_seconds=0)
        self.task(svc, "D")
        with self.assertRaises(ConflictError):
            self.task(svc, "D")

    def test_control_profiles_are_selectable_and_overridable(self):
        p = str(self.dir / "deep.db")
        deep = init_campaign(p, name="deep", preset="ctf", task_class="solve", profile="deep", now=1)
        self.assertEqual(deep.meta()["profile"], "deep")
        self.assertEqual((deep.config["soft_limit"], deep.config["hard_limit"]), (12, 16))
        self.assertIn("深挖", deep.meta()["style_hint"])
        p2 = str(self.dir / "lean.db")
        lean = init_campaign(p2, name="lean", preset="ctf", task_class="solve", profile="lean",
                             config={"stall_after_seconds": 1200.0, "soft_limit": 4}, now=1)
        self.assertEqual((lean.config["soft_limit"], lean.config["hard_limit"], lean.config["stall_after_seconds"]), (4, 128, 1200.0))
        p3 = str(self.dir / "custom.db")
        custom = init_campaign(p3, name="custom", preset="ctf", task_class="solve", profile="balanced",
                               style_hint="鼓励先证伪再投入；只同步可复验结论。", now=1)
        self.assertEqual(custom.meta()["style_hint"], "鼓励先证伪再投入；只同步可复验结论。")
        with self.assertRaises(ValidationError):
            init_campaign(str(self.dir / "badprofile.db"), name="x", preset="ctf", task_class="solve", profile="turbo")


class TestQueue(Base):
    def setUp(self):
        super().setUp()
        self.svc = self.campaign()
        for i in range(15):
            self.task(self.svc, f"T{i:02d}")
        for i in range(12):
            self.svc.dispatch(f"T{i:02d}", f"w{i:02d}", now=200 + i)

    def test_soft_and_hard_limits_reserve_urgent_slots(self):
        st = self.svc.status()
        self.assertEqual(st["active_count"], 6)
        self.assertEqual(st["queued_count"], 6)
        queued = sorted(
            [a for t in st["tasks"] for a in t["attempts"] if a["state"] == "queued"],
            key=lambda a: a["id"],
        )
        self.assertEqual([a["queue_position"] for a in queued], [1, 2, 3, 4, 5, 6])
        # Slots 7 and 8 are reserved for urgent retry/verification, not normal work.
        u1 = self.svc.dispatch("T12", "auditor-retry", lane="urgent", now=230)
        u2 = self.svc.dispatch("T13", "lead-verify", lane="urgent", now=231)
        u3 = self.svc.dispatch("T14", "urgent-overflow", lane="urgent", now=232)
        self.assertEqual((u1["disposition"], u1["state"], u1["active_total"]), ("STARTED", "active", 7))
        self.assertEqual((u2["disposition"], u2["state"], u2["active_total"]), ("STARTED", "active", 8))
        self.assertEqual((u3["disposition"], u3["state"], u3["queue_position"]), ("QUEUED", "queued", None))
        # Completion frees a slot; queued urgent goes before queued normal.
        c = self.svc.complete(1, summary="done", now=233)
        self.assertEqual(c["promoted"][0]["task_id"], "T14")
        self.assertEqual(c["promoted"][0]["payload"]["lane"], "urgent")
        # Three more completions: once active drops below 6, exactly one normal task starts.
        self.svc.complete(2, now=234)
        self.svc.complete(3, now=235)
        self.assertEqual(self.svc.status()["active_count"], 6)  # still > soft after 2 completions
        r = self.svc.complete(4, now=236)
        self.assertTrue(any(e["task_id"] == "T06" for e in r["promoted"]))
        self.assertEqual(self.svc.status()["active_count"], 6)

    def test_idempotent_dispatch_and_claim_dedup(self):
        # Use a fresh DB for a clean queue story.
        p2 = str(self.dir / "dedup.db")
        svc = init_campaign(p2, name="dedup", preset="ctf", task_class="solve", now=1)
        self.task(svc, "A", claim_key="same-hypothesis")
        self.task(svc, "B", claim_key="same-hypothesis")
        with self.assertRaises(PermissionDeniedError):
            svc.dispatch("A", "lead", actor_role="lead")
        a = svc.dispatch("A", "worker-a", now=2)
        again = svc.dispatch("A", "worker-a2", now=3)
        self.assertEqual(again["id"], a["id"])
        self.assertEqual(again["disposition"], "EXISTING")
        b = svc.dispatch("B", "worker-b", now=4)
        self.assertEqual(b["disposition"], "DUPLICATE_CLAIM")
        self.assertEqual(b["conflicting_task_id"], "A")
        self.assertEqual(svc.get_task("B")["status"], "ready")
        self.assertEqual(len([x for x in svc.get_task("B")["attempts"] if x["state"] in ("queued", "active")]), 0)


class TestHealth(Base):
    def test_heartbeat_checkpoint_and_no_progress_stop(self):
        svc = self.campaign(remind_after_seconds=3, stall_after_seconds=8, no_fact_timeout_seconds=10,
                            max_no_progress_rounds=3, default_wall_seconds=1000, default_tool_calls=100,
                            default_output_tokens=100000)
        self.task(svc, "T1", judge_contract="local_verifier")
        ticket = svc.dispatch("T1", "alice", now=100)["id"]
        self.assertEqual(svc.tick(now=101)["events"], [])
        kinds = [e["kind"] for e in svc.tick(now=104)["events"]]
        self.assertEqual(kinds, ["REPORT_OVERDUE"])
        kinds = [e["kind"] for e in svc.tick(now=109)["events"]]
        self.assertEqual(kinds, ["STALLED"])
        kinds = [e["kind"] for e in svc.tick(now=111)["events"]]
        self.assertIn("CHECKPOINT_NO_FACT", kinds)
        r = svc.report(ticket, worker="alice", summary="recovered a real fact", verified_fact=True,
                       tool_calls_delta=4, output_tokens_delta=1200, now=112)
        self.assertEqual(r["stalled"], 0)
        self.assertEqual(r["checkpoint_round"], 0)
        self.assertEqual(r["verified_facts"], 1)
        self.assertEqual(svc.tick(now=113)["events"], [])
        self.assertIn("CHECKPOINT_NO_FACT", [e["kind"] for e in svc.tick(now=122)["events"]])
        self.assertEqual([e["kind"] for e in svc.tick(now=132)["events"]], ["CHECKPOINT_NO_FACT"])
        ev = svc.tick(now=142)["events"]
        self.assertEqual([e["kind"] for e in ev], ["STOP_NO_PROGRESS"])
        self.assertTrue(ev[0]["payload"]["runtime_release_required"])
        t = svc.get_task("T1")
        self.assertEqual((t["status"], t["blocking_reason"]), ("dead_end", "no_progress"))
        # Tick only requests a stop. The runtime slot stays occupied until the child has settled.
        self.assertEqual((t["attempts"][0]["state"], t["attempts"][0]["stop_requested"]), ("active", "no_progress"))
        self.assertEqual(svc.status()["active_count"], 1)
        acked = svc.ack_stop(ticket, now=143)
        self.assertEqual(acked["ticket"]["state"], "stopped_no_progress")
        self.assertEqual(acked["active_total"], 0)
        self.assertEqual(svc.status()["active_count"], 0)

    def test_budget_milestones_and_stop(self):
        svc = self.campaign(default_wall_seconds=10, default_tool_calls=100, default_output_tokens=100000)
        self.task(svc, "B1")
        ticket = svc.dispatch("B1", "alice", now=1000)["id"]
        self.assertEqual([e["kind"] for e in svc.tick(now=1004)["events"]], [])
        self.assertEqual([e["kind"] for e in svc.tick(now=1006)["events"]], ["BUDGET_HALF_NOTICE"])
        self.assertEqual([e["kind"] for e in svc.tick(now=1009)["events"]], ["CHECKPOINT_BUDGET_80"])
        ev = svc.tick(now=1010)["events"]
        self.assertEqual([e["kind"] for e in ev], ["STOP_BUDGET_EXHAUSTED"])
        self.assertTrue(ev[0]["payload"]["runtime_release_required"])
        t = svc.get_task("B1")
        self.assertEqual((t["status"], t["blocking_reason"]), ("blocked", "budget_exhausted"))
        self.assertEqual((t["attempts"][0]["state"], t["attempts"][0]["stop_requested"]), ("active", "budget_exhausted"))
        self.assertEqual(svc.status()["active_count"], 1)
        acked = svc.ack_stop(ticket, actor_role="console", now=1011)
        self.assertEqual((acked["ticket"]["state"], acked["active_total"]), ("stopped_budget", 0))
        self.assertFalse([e for e in svc.tick(now=1099)["events"] if e["ticket_id"] == ticket])

    def test_usage_report_drives_budget(self):
        svc = self.campaign(default_wall_seconds=1000, default_tool_calls=10, default_output_tokens=1000)
        self.task(svc, "B2")
        ticket = svc.dispatch("B2", "alice", now=100)["id"]
        svc.report(ticket, worker="alice", summary="spent 9 calls", tool_calls_delta=9, output_tokens_delta=200,
                   now=101)
        ev = svc.tick(now=102)["events"]
        self.assertEqual([e["kind"] for e in ev], ["CHECKPOINT_BUDGET_80"])
        svc.report(ticket, worker="alice", summary="one more", tool_calls_delta=1, now=103)
        ev = svc.tick(now=104)["events"]
        self.assertEqual([e["kind"] for e in ev], ["STOP_BUDGET_EXHAUSTED"])

    def test_repeated_failure_fingerprint_requires_method_change(self):
        svc = self.campaign()
        self.task(svc, "F1")
        ticket = svc.dispatch("F1", "alice", now=200)["id"]
        r1 = svc.report(ticket, worker="alice", summary="loader failed", failure_fingerprint="ELF:loader:0", now=201)
        self.assertEqual(r1["events"], [])
        r2 = svc.report(ticket, worker="alice", summary="loader failed again", failure_fingerprint="ELF:loader:0", now=202)
        self.assertEqual([e["kind"] for e in r2["events"]], ["MUST_CHANGE_METHOD"])
        self.assertEqual(r2["same_fail_count"], 2)
        self.assertEqual(r2["method_change_required"], 1)
        r3 = svc.report(ticket, worker="alice", summary="new verification", verified_fact=True, now=203)
        self.assertEqual(r3["method_change_required"], 0)
        # Wrong worker cannot report on this ticket.
        with self.assertRaises(PermissionDeniedError):
            svc.report(ticket, worker="mallory", summary="forged", now=204)
        with self.assertRaises(ValidationError):
            svc.report(ticket, worker="alice", summary="bad delta", tool_calls_delta=-1, now=204)


class TestFailures(unittest.TestCase):
    def cat(self, **kw):
        return normalize_failure(**kw)["category"]

    def test_categories_and_recipes(self):
        self.assertEqual(self.cat(exit_code=0, text="ok"), "ok")
        self.assertEqual(self.cat(is_error=True, error_code="ACTIVATION_LIMIT_REACHED",
                                  text="active child limit: 8"), "activation_limit")
        self.assertEqual(self.cat(is_error=True, error_code="WAIT_AGENT_DISABLED"), "wait_disabled")
        self.assertEqual(self.cat(is_error=True, error_code="WEB_REDIRECT_BLOCKED"), "web_redirect")
        self.assertEqual(self.cat(is_error=True, error_code="WEB_PROVIDER_ERROR", text="fetch failed"), "web_provider")
        self.assertEqual(self.cat(is_error=True, text="does not support application/pdf"), "unsupported_pdf")
        self.assertEqual(self.cat(exit_code=1, text="bash: foo: command not found"), "missing_tool")
        self.assertEqual(self.cat(exit_code=1, text="error while loading shared libraries: libc.so.6"), "loader_env")
        self.assertEqual(self.cat(exit_code=2, text="ParserError: Unexpected token"), "quoting")
        self.assertEqual(self.cat(exit_code=1, text="Traceback (most recent call last):\nValueError: x"), "python_exception")
        self.assertEqual(self.cat(exit_code=1, text="Error: old_string not found in file"), "edit_no_match")
        self.assertEqual(self.cat(exit_code=1, text="old_string matched multiple occurrences"), "edit_multiple")
        self.assertEqual(self.cat(exit_code=1, text="cat: /x: No such file or directory"), "missing_path")
        self.assertEqual(self.cat(exit_code=1, text="Permission denied"), "permission_denied")
        self.assertEqual(self.cat(is_error=True, text="[timed out after 120000ms]"), "timeout")
        self.assertEqual(self.cat(exit_code=124), "timeout")
        self.assertEqual(self.cat(exit_code=1, text="something odd"), "nonzero_other")
        r = normalize_failure(is_error=True, error_code="WEB_REDIRECT_BLOCKED")
        self.assertIn("target URL", r["recipe"])


class TestEvidenceAndMetrics(Base):
    def test_platform_acceptance_is_lead_and_receipt_gated(self):
        svc = self.campaign()
        self.task(svc, "P1", flag_regex=r"flag\{[0-9a-f]+\}", claim_key="p1")
        ticket = svc.dispatch("P1", "executor1", now=200)["id"]
        svc.report(ticket, worker="executor1", summary="candidate only", now=201)
        with self.assertRaises(PermissionDeniedError):
            svc.record_platform_result("P1", flag="flag{aa}", correct=True, ranked=True, receipt_id="r1", source="platform", actor_role="executor1")
        # A bare claim is not acceptance: task is still active and gives zero credit.
        m = svc.metrics()["totals"]
        self.assertEqual((m["accepted"], m["verified_results"]), (0, 0))
        svc.complete(ticket, summary="candidate flag", now=202)
        with self.assertRaises(ValidationError):
            svc.record_platform_result("P1", flag="badformat", correct=True, ranked=True, receipt_id="r1", source="platform")
        res = svc.record_platform_result("P1", flag="flag{aa}", correct=True, ranked=True, receipt_id="receipt-123", source="platform POST /submit", actor_role="lead", now=203)
        self.assertEqual(res["task"]["status"], "accepted")
        self.assertEqual(res["task"]["evidence"]["receipt_id"], "receipt-123")
        self.assertEqual(svc.metrics()["totals"]["accepted"], 1)
        self.assertEqual(svc.metrics()["rows"][0]["calls_per_accepted_platform"], 0.0)
        with self.assertRaises(ConflictError):
            svc.reopen("P1", actor_role="lead", reason="do not rewrite verified outcomes")

    def test_candidate_unconfirmed_is_zero_credit(self):
        svc = self.campaign()
        self.task(svc, "P2", flag_regex=r"flag\{[^}]+\}")
        t = svc.dispatch("P2", "executor2", now=300)["id"]
        svc.report(t, worker="executor2", summary="3 candidates", tool_calls_delta=5, output_tokens_delta=900, now=301)
        r = svc.record_candidate("P2", flag="flag{candidate}", confidence=0.7, source="model hypothesis", actor_role="lead", now=302)
        self.assertEqual(r["task"]["status"], "unconfirmed")
        m = svc.metrics()
        self.assertEqual(m["totals"]["accepted"], 0)
        self.assertEqual(m["totals"]["unconfirmed"], 1)
        self.assertEqual(m["totals"]["verified_results"], 0)
        self.assertEqual(m["totals"]["tool_calls"], 5)
        self.assertIsNone(m["rows"][0]["calls_per_accepted_platform"])
        self.assertEqual(svc.status()["active_count"], 0)

    def test_local_proof_needs_independent_audit_and_stays_local(self):
        svc = self.campaign()
        self.task(svc, "L1", judge_contract="local_verifier", flag_regex=r"flag\{[^}]+\}")
        t = svc.dispatch("L1", "executor", now=400)["id"]
        svc.report(t, worker="executor", summary="claimed verified", verified_fact=True, tool_calls_delta=8, output_tokens_delta=1600, now=401)
        svc.complete(t, now=402)
        with self.assertRaises(ValidationError):
            svc.record_local_result("L1", proof_type="local_verifier", command="python verify.py", key_output="OK", artifacts=["evidence/log.txt"], exit_code=0, reproduced=True, flag="flag{ok}", now=403)
        with self.assertRaises(PermissionDeniedError):
            svc.record_audit("L1", auditor="executor", verdict="pass", findings="self review", now=404)
        svc.record_audit("L1", auditor="auditor-2", verdict="needs_revision", findings="missing artifact", now=405)
        with self.assertRaises(ValidationError):
            svc.record_local_result("L1", proof_type="local_verifier", command="python verify.py", key_output="OK", artifacts=["evidence/log.txt"], exit_code=0, reproduced=True, flag="flag{ok}", now=406)
        svc.record_audit("L1", auditor="auditor-2", verdict="pass", findings="reproduced cleanly", now=407)
        with self.assertRaises(ValidationError):
            svc.record_local_result("L1", proof_type="local_verifier", command="python verify.py", key_output="OK", artifacts=[], exit_code=0, reproduced=True, flag="flag{ok}", now=408)
        r = svc.record_local_result("L1", proof_type="local_verifier", command="python verify.py", key_output="OK", artifacts=["evidence/log.txt"], exit_code=0, reproduced=True, flag="flag{ok}", now=409)
        self.assertEqual(r["task"]["status"], "local_verified")
        self.assertEqual(r["task"]["evidence"]["auditor"], "auditor-2")
        m = svc.metrics()
        self.assertEqual(m["totals"]["accepted"], 0)
        self.assertEqual(m["totals"]["local_verified"], 1)
        self.assertEqual(m["totals"]["verified_results"], 1)
        self.assertEqual(m["rows"][0]["calls_per_verified_result"], 8.0)
        # A local proof cannot be recorded as platform accepted.
        with self.assertRaises(ValidationError):
            svc.record_platform_result("L1", flag="flag{ok}", correct=True, ranked=True, receipt_id="r", source="x")

    def test_local_exploit_is_distinct_result_type(self):
        svc = self.campaign()
        self.task(svc, "E1", judge_contract="local_exploit")
        t = svc.dispatch("E1", "ex", now=500)["id"]
        svc.complete(t, now=501)
        svc.record_audit("E1", auditor="aud2", verdict="pass", findings="local RCE proof reproduced; no server flag claimed", now=502)
        r = svc.record_local_result("E1", proof_type="local_exploit", command="python exploit.py --local", key_output="uid=0 in local sandbox", artifacts=["evidence/proof.txt"], exit_code=0, reproduced=True, now=503)
        self.assertEqual(r["task"]["status"], "local_exploit_proof")
        m = svc.metrics()["totals"]
        self.assertEqual((m["accepted"], m["local_exploit_proof"], m["verified_results"]), (0, 1, 1))


class TestLifecycle(Base):
    def test_failure_retry_and_lead_only_reopen(self):
        svc = self.campaign(default_max_attempts=1)
        self.task(svc, "R1", max_attempts=1)
        t1 = svc.dispatch("R1", "e1", now=600)["id"]
        failed = svc.fail(t1, reason="hypothesis falsified", now=601)
        self.assertEqual(failed["ticket"]["state"], "failed")
        self.assertEqual(svc.get_task("R1")["status"], "dead_end")
        with self.assertRaises(ConflictError):
            svc.dispatch("R1", "e2", now=602)
        with self.assertRaises(PermissionDeniedError):
            svc.reopen("R1", actor_role="executor", reason="try again", now=603)
        with self.assertRaises(ValidationError):
            svc.reopen("R1", actor_role="lead", reason="", now=603)
        svc.reopen("R1", actor_role="lead", reason="new evidence: different vulnerability primitive", now=604)
        t2 = svc.dispatch("R1", "e2", now=605)
        self.assertEqual((t2["disposition"], t2["ordinal"]), ("STARTED", 2))
        self.assertNotEqual(t2["id"], t1)
        with self.assertRaises(PermissionDeniedError):
            svc.complete(t2["id"], summary="executor must not self-release", actor_role="executor")
        with self.assertRaises(PermissionDeniedError):
            svc.complete(t2["id"], summary="Lead does not operate the queue", actor_role="lead")
        svc.fail(t2["id"], reason="second hypothesis falsified", now=606)
        self.assertEqual(svc.get_task("R1")["status"], "dead_end")
        self.assertEqual(len(svc.get_task("R1")["attempts"]), 2)

    def test_cancel_and_reopen_emits_events(self):
        svc = self.campaign()
        self.task(svc, "C1")
        t = svc.dispatch("C1", "e", now=700)["id"]
        svc.cancel("C1", reason="human stop", now=701)
        self.assertEqual(svc.status()["active_count"], 0)
        self.assertEqual(svc.get_task("C1")["attempts"][0]["state"], "cancelled")
        svc.reopen("C1", actor_role="lead", reason="authorized resume with narrower scope", now=702)
        self.assertEqual(svc.dispatch("C1", "e", now=703)["disposition"], "STARTED")
        kinds = [e["kind"] for e in svc.events()]
        for k in ("TASK_CANCELLED", "TASK_REOPENED", "DISPATCH_STARTED"):
            self.assertIn(k, kinds)
        last = svc.events()[-1]["id"]
        n = svc.ack_events(last)
        self.assertEqual(n, len(svc.events()))
        self.assertEqual(svc.events(undelivered_only=True), [])

    def test_topology_heuristic(self):
        def ts(n): return [{"status": "ready"} for _ in range(n)]
        self.assertEqual(recommend_topology([])["topology"], "standby")
        self.assertEqual(recommend_topology(ts(1))["topology"], "single_lane")
        self.assertEqual(recommend_topology(ts(3))["topology"], "small_team")
        r = recommend_topology(ts(10))
        self.assertEqual((r["topology"], r["desired_normal_concurrency"]), ("parallel_campaign", 6))
        self.assertEqual(recommend_topology(ts(10), max_instances=2)["desired_normal_concurrency"], 2)
        self.assertEqual(recommend_topology(ts(6), remaining_seconds=900)["desired_normal_concurrency"], 2)
        self.assertEqual(recommend_topology(ts(2), shape="deep")["desired_normal_concurrency"], 2)


class TestCLI(Base):
    def run_cli(self, *args, env_extra=None):
        env = os.environ.copy()
        env.update({"PYTHONPATH": str(ROOT), **(env_extra or {})})
        return subprocess.run([str(ROOT / "bin" / "ctfctl"), "--db", self.db, *args], text=True, capture_output=True, env=env, timeout=30)

    def test_json_end_to_end_and_brief(self):
        r = self.run_cli("init", "--name", "cli", "--preset", "ctf", "--task-class", "solve")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertTrue(json.loads(r.stdout)["ok"])
        r = self.run_cli("task-add", "--id", "WEB-1", "--title", "demo challenge", "--judge", "platform",
                         "--claim-key", "web1", "--flag-regex", r"flag\{[^}]+\}", "--acceptance", "server accepted only")
        self.assertEqual(r.returncode, 0, r.stderr)
        r = self.run_cli("dispatch", "--task", "WEB-1", "--worker", "alice")
        disp = json.loads(r.stdout); ticket = disp["id"]
        self.assertEqual(disp["disposition"], "STARTED")
        r = self.run_cli("report", "--ticket", str(ticket), "--worker", "alice", "--summary", "10 requests tested",
                         "--tools-delta", "3", "--tokens-delta", "500")
        self.assertEqual(r.returncode, 0, r.stderr)
        r = self.run_cli("complete", "--ticket", str(ticket), "--summary", "flag candidate ready")
        self.assertEqual(r.returncode, 0, r.stderr)
        r = self.run_cli("brief", "--role", "executor", "--task", "WEB-1", "--worker", "alice")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("server accepted only", r.stdout)
        self.assertIn(r"flag\{[^}]+\}", r.stdout)
        self.assertIn("platform", r.stdout)
        self.assertIn("技能按需使用", r.stdout)
        r = self.run_cli("record-platform-result", "--task", "WEB-1", "--flag", "flag{ok}", "--correct", "true",
                         "--ranked", "true", "--receipt-id", "rcpt-1", "--source", "platform")
        self.assertEqual(r.returncode, 0, r.stderr)
        r = self.run_cli("metrics")
        m = json.loads(r.stdout)
        self.assertEqual(m["totals"]["accepted"], 1)
        self.assertEqual(m["rows"][0]["tool_calls"], 3)
        self.assertEqual(m["rows"][0]["output_tokens"], 500)
        # Non-lead write is rejected with a machine-readable error and exit 2.
        r = self.run_cli("record-platform-result", "--task", "WEB-1", "--flag", "flag{ok2}", "--correct", "true",
                         "--ranked", "true", "--receipt-id", "rcpt-2", "--source", "x", "--actor-role", "executor")
        self.assertEqual(r.returncode, 2)
        self.assertEqual(json.loads(r.stdout)["error"], "PERMISSION_DENIED")
        r = self.run_cli("failure", "normalize", "--exit-code", "1", "--text", "bash: foo: command not found")
        self.assertEqual(json.loads(r.stdout)["category"], "missing_tool")
        r = self.run_cli("run", "--timeout", "5", "--", sys.executable, "-c", "import sys; print('cat: /no/such: No such file or directory'); sys.exit(1)")
        out = json.loads(r.stdout)
        self.assertEqual((out["exit_code"], out["category"]), (1, "missing_path"))
        self.assertIn("missing_path", out["category"])
        self.assertFalse(out["ok"])
        r = self.run_cli("run", "--timeout", "5", "--", sys.executable, "-c", "print('ONLY_OK')")
        out = json.loads(r.stdout)
        self.assertEqual((out["exit_code"], out["category"], out["ok"]), (0, "ok", True))

    def test_cli_refuses_mismatched_mode(self):
        r = self.run_cli("init", "--name", "bad", "--preset", "ctf", "--task-class", "author")
        self.assertEqual(r.returncode, 2)
        self.assertEqual(json.loads(r.stdout)["error"], "MODE_ROUTE_MISMATCH")

    def test_cli_lists_mechanisms_and_rejects_planned(self):
        r = self.run_cli("mechanisms")
        self.assertEqual(r.returncode, 0, r.stderr)
        payload = json.loads(r.stdout)
        self.assertEqual(payload["default"], 0)
        self.assertEqual([m["id"] for m in payload["mechanisms"]], [0, 1, 2, 3, 4, 5])
        self.assertEqual(payload["mechanisms"][0]["status"], "implemented_default")
        r = self.run_cli("init", "--name", "future", "--preset", "ctf", "--task-class", "solve", "--mechanism", "1")
        self.assertEqual(r.returncode, 2)
        self.assertEqual(json.loads(r.stdout)["error"], "MECHANISM_NOT_AVAILABLE")

    def test_prompt_contract_tokens_resolve(self):
        svc = self.campaign()
        self.task(svc, "P")
        from prompts import render_brief
        for role in ("lead", "console", "auditor", "executor"):
            text = render_brief(svc, role, task_id="P", worker="alice")
            self.assertNotIn("${", text)
        ex = render_brief(svc, "executor", task_id="P", worker="alice")
        self.assertIn("`P`", ex)
        self.assertIn("技能按需使用", ex)
        self.assertIn("不要自行提交平台", ex)
        lead = render_brief(svc, "lead")
        self.assertIn("不亲自做题", lead)
        self.assertIn("不拉题或派题", lead)
        self.assertIn("即使只有一题也由中控安排一名新鲜主解", lead)
        self.assertIn("不调用 `dispatch/tick/complete/fail/ack-stop`", lead)
        self.assertIn("上传下达", lead)
        self.assertIn("不 sleep", lead)
        self.assertIn("不调用 `wait_agent` 等子代理", lead)
        self.assertIn("完成当前决策或汇报就停", lead)
        self.assertNotIn("你可以直接做", lead)
        console = render_brief(svc, "console")
        self.assertIn("**拉题与入账。**", console)
        self.assertIn("调用 `ctfctl dispatch`", console)
        self.assertIn("事件驱动，不忙等", console)
        for role, brief in (("lead", lead), ("console", console),
                            ("executor", ex), ("auditor", render_brief(svc, "auditor", task_id="P", worker="alice"))):
            self.assertIn("目录卫生", brief, role)
        self.assertIn("<category>/<challenge>", lead)
        self.assertIn("<work-root>/<category>/<challenge>", ex)
        self.assertIn("audit/", render_brief(svc, "auditor", task_id="P", worker="alice"))


if __name__ == "__main__":
    unittest.main(verbosity=2)
