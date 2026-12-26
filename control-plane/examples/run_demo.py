#!/usr/bin/env python3
"""Deterministic end-to-end demo of the control plane's mechanical guarantees."""
import json, sys, tempfile
from pathlib import Path
ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from ctf_control_plane import init_campaign, normalize_failure

out = {}
with tempfile.TemporaryDirectory(prefix="ctfctl-demo-") as td:
    td = Path(td)
    # A. queue: first 6 normal active, next 6 queued; urgent uses reserved slots 7-8.
    q = init_campaign(str(td / "queue.db"), name="queue-demo", preset="ctf", task_class="solve",
                      config={"default_wall_seconds": 3600, "default_tool_calls": 200, "default_output_tokens": 200000}, now=100)
    for i in range(15):
        q.add_task(task_id=f"Q{i:02d}", title=f"Queue task {i}", judge_contract="platform", claim_key=f"q/{i}", now=101)
    normal = [q.dispatch(f"Q{i:02d}", f"executor-{i:02d}", now=200 + i) for i in range(12)]
    before = q.status()
    u1 = q.dispatch("Q12", "auditor-fast", lane="urgent", now=300)
    u2 = q.dispatch("Q13", "retry-candidate", lane="urgent", now=301)
    u3 = q.dispatch("Q14", "urgent-overflow", lane="urgent", now=302)
    complete = q.complete(normal[0]["id"], summary="first task done", now=400)
    after = q.status()
    out["queue"] = {
        "normal_dispositions": [x["disposition"] for x in normal],
        "before": {"active": before["active_count"], "queued": before["queued_count"],
                   "queue_positions": sorted(a["queue_position"] for t in before["tasks"] for a in t["attempts"] if a.get("queue_position"))},
        "urgent_1": {k: u1[k] for k in ("disposition", "state", "active_total")},
        "urgent_2": {k: u2[k] for k in ("disposition", "state", "active_total")},
        "urgent_3_overflow": {k: u3[k] for k in ("disposition", "state", "queue_position")},
        "after_one_completion": {"active": after["active_count"], "queued": after["queued_count"],
                                  "promoted_task": complete["promoted"][0]["task_id"] if complete["promoted"] else None},
        "activation_limit_errors_observed": 0,
    }

    # B. health: heartbeat/stall, no-fact checkpoints and enforced budget stop.
    h = init_campaign(str(td / "health.db"), name="health-demo", preset="ctf", task_class="solve",
                      config={"remind_after_seconds": 3, "stall_after_seconds": 8, "no_fact_timeout_seconds": 10,
                              "max_no_progress_rounds": 3, "default_wall_seconds": 1000,
                              "default_tool_calls": 100, "default_output_tokens": 100000}, now=1)
    h.add_task(task_id="HEART", title="heartbeat demo", judge_contract="local_verifier", claim_key="h/heart", now=2)
    ht = h.dispatch("HEART", "alice", now=100)["id"]
    ev104 = [e["kind"] for e in h.tick(now=104)["events"]]
    ev109 = [e["kind"] for e in h.tick(now=109)["events"]]
    ev111 = [e["kind"] for e in h.tick(now=111)["events"]]
    hr = h.report(ht, worker="alice", summary="verified fact resets timers", verified_fact=True, tool_calls_delta=3, output_tokens_delta=500, now=112)
    h.tick(now=122); h.tick(now=132)
    ev142 = [e["kind"] for e in h.tick(now=142)["events"]]
    ha = h.ack_stop(ht, actor_role="controller", now=143)
    h_out = {"at_104": ev104, "at_109": ev109, "at_111": ev111,
             "after_verified_fact": {"stalled": hr["stalled"], "checkpoint_round": hr["checkpoint_round"]},
             "at_142": ev142, "after_runtime_stop_ack": {"attempt_state": ha["ticket"]["state"], "active_total": ha["active_total"]},
             "final_task_status": h.get_task("HEART")["status"]}
    h2 = init_campaign(str(td / "budget.db"), name="budget-demo", preset="ctf", task_class="solve",
                       config={"default_wall_seconds": 10, "default_tool_calls": 100, "default_output_tokens": 100000}, now=1)
    h2.add_task(task_id="BUDGET", title="budget demo", judge_contract="platform", claim_key="h/budget", now=2)
    budget_ticket = h2.dispatch("BUDGET", "bob", now=1000)["id"]
    h_out["budget_events"] = {
        "at_1004": [e["kind"] for e in h2.tick(now=1004)["events"]],
        "at_1006": [e["kind"] for e in h2.tick(now=1006)["events"]],
        "at_1009": [e["kind"] for e in h2.tick(now=1009)["events"]],
        "at_1010": [e["kind"] for e in h2.tick(now=1010)["events"]],
    }
    budget_ack = h2.ack_stop(budget_ticket, actor_role="console", now=1011)
    h_out["budget_final"] = {"task_status": h2.get_task("BUDGET")["status"], "reason": h2.get_task("BUDGET")["blocking_reason"],
                             "attempt_state": budget_ack["ticket"]["state"], "active_total": budget_ack["active_total"]}
    out["health"] = h_out

    # C. evidence gates and result-closed ROI.
    e = init_campaign(str(td / "evidence.db"), name="evidence-demo", preset="ctf", task_class="solve", now=1)
    e.add_task(task_id="P1", title="accepted platform challenge", judge_contract="platform", claim_key="e/p1", flag_regex=r"flag\{[^}]+\}", now=2)
    t = e.dispatch("P1", "exec-p1", now=100)["id"]
    e.report(t, worker="exec-p1", summary="platform confirmation", tool_calls_delta=10, output_tokens_delta=2000, now=101)
    e.complete(t, now=102)
    e.record_platform_result("P1", flag="flag{accepted}", correct=True, ranked=True, receipt_id="platform-receipt-1", source="POST submit", now=103)

    e.add_task(task_id="P2", title="candidate only", judge_contract="platform", claim_key="e/p2", flag_regex=r"flag\{[^}]+\}", now=2)
    t = e.dispatch("P2", "exec-p2", now=110)["id"]
    e.report(t, worker="exec-p2", summary="candidate generated", tool_calls_delta=20, output_tokens_delta=5000, now=111)
    e.record_candidate("P2", flag="flag{candidate}", confidence=0.6, source="hypothesis", now=112)

    e.add_task(task_id="L1", title="offline verified challenge", judge_contract="local_verifier", claim_key="e/l1", flag_regex=r"flag\{[^}]+\}", now=2)
    t = e.dispatch("L1", "exec-l1", now=120)["id"]
    e.report(t, worker="exec-l1", summary="reproduced", verified_fact=True, tool_calls_delta=8, output_tokens_delta=1600, now=121)
    e.complete(t, now=122)
    e.record_audit("L1", auditor="auditor-independent", verdict="pass", findings="clean rerun, expected validator output", now=123)
    e.record_local_result("L1", proof_type="local_verifier", command="python3 verify.py", key_output="validator: OK", artifacts=["evidence/verify.log"], exit_code=0, reproduced=True, flag="flag{local}", now=124)

    e.add_task(task_id="E1", title="local exploit proof, no server flag", judge_contract="local_exploit", claim_key="e/e1", now=2)
    t = e.dispatch("E1", "exec-e1", now=130)["id"]
    e.report(t, worker="exec-e1", summary="local exploit chain works", verified_fact=True, tool_calls_delta=15, output_tokens_delta=3000, now=131)
    e.complete(t, now=132)
    e.record_audit("E1", auditor="auditor-independent", verdict="pass", findings="reproduced local uid=0; no server flag claimed", now=133)
    e.record_local_result("E1", proof_type="local_exploit", command="python3 exploit.py --local", key_output="local sandbox uid=0", artifacts=["evidence/local.txt"], exit_code=0, reproduced=True, now=134)
    m = e.metrics()
    out["evidence_metrics"] = {"totals": m["totals"], "rows": m["rows"],
                               "statuses": {t["id"]: t["status"] for t in e.status()["tasks"]}}

out["failure_normalization_examples"] = {
    "nonzero_shell": normalize_failure(exit_code=1, text="old_string not found in file"),
    "activation_limit": normalize_failure(is_error=True, error_code="ACTIVATION_LIMIT_REACHED"),
    "web_redirect": normalize_failure(is_error=True, error_code="WEB_REDIRECT_BLOCKED"),
}
Path(__file__).with_name("demo_output.json").write_text(json.dumps(out, ensure_ascii=False, indent=2), encoding="utf-8")
print(json.dumps(out, ensure_ascii=False, indent=2))
