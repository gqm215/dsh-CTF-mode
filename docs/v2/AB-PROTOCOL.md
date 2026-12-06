# A/B protocol: does the tool layer help?

Purpose: produce evidence, not vibes. Two arms, same challenge, same model, same
prompt. One uses the 353-tool row; the other does not (bash only).

## Arms

| arm | preset/bundle state | what the model sees |
|---|---|---|
| A (tools) | `ctf-cli-full` as shipped (`scope: ctf`) | 353 tools + bash/pwsh |
| B (bash) | same preset, row config `enable: []` | bash/pwsh only |

`enable: []` registers nothing; `bash` is a separate row and stays available, so
arm B is "the same agent without the dedicated tools", not a crippled agent.

## Run steps (per challenge)

1. Fresh session, fresh challenge dir; note the challenge id and start time.
2. Set the telemetry path per arm (row config `telemetryPath`):
   `D:\AI_Lab\CTF_Agent\runs\<chal>\<arm>.jsonl`.
3. Same prompt in both arms; no hints from the other arm.
4. Record: flag found (y/n), wall-clock minutes, tokens (session usage), submit
   verdict. Do not stop the arm early because it looks slow.
5. After the run: `node tools/ab-report.mjs <A.jsonl> <B.jsonl>`.

## Metrics

| metric | source |
|---|---|
| calls, failures, failure rate | telemetry |
| p50 / p95 per call, total tool time | telemetry |
| wall time to flag | human note |
| tokens | session usage |
| solve (flag accepted) | platform |

## Acceptance

- 3 challenges: FatalFlaw, QualityInspection, mqx-broker.
- The layer stays if: arm A solves at least as many, wall time is not worse by
  more than 10%, and failure rate is lower or equal.
- If A is slower without a solve gain, the honest conclusion is "keep the layer
  for argv fidelity, do not claim speed".

## Guardrails

- Never report an arm's result from a different challenge or a resumed session.
- A crashed run is a data point: record it, do not rerun to hide it.
- The report script only aggregates; the verdict is written by a human.
