# ctf-control-plane — 可执行的 CTF 战役控制面

> 目标：把“请及时汇报、不要重复、注意超时、Lead 不要下场”这类 **prompt 纪律**，下沉为队列、预算、心跳、状态机、判定合同和验收闸门。
> 本目录是可运行 MVP（Python 3.10+ 标准库，SQLite），不是生产 DSH 核心插件。除按用户要求把 desktop profile 的 Host `subagent.maxActiveSubagents` 从8调到128（已备份、已生效）外，不修改DSH核心或安装自定义插件。

**当前协作机制 = 0号：受控战役小队（默认且唯一已实现）。** 其他机制只列为计划开发，`ctfctl init --mechanism <非0>`会返回`MECHANISM_NOT_AVAILABLE`。清单与晋升条件见[协作机制登记表](docs/COLLABORATION-MECHANISMS.md)。

基于 2026-12-26 的 96 个 CTF 会话复核结论：CTF preset 混用了出题/基准/研发/普通任务；工具 API 错误率 0.94% 只是显式异常，Shell 非零退出下界 6.32%，基准语义失败 15.0%；12 次协作错误全部是 active child limit=8；skill 与成功率没有因果证据，**暂不投入**。

## 一分钟试跑（WSL/Linux）

```bash
cd /mnt/e/CTF/ctf-control-plane
export PYTHONPATH="$PWD"
export CTF_CONTROL_DB="$PWD/.demo/campaign.db"

# 1. 为纯解题建立一个 campaign；把 ctf + author/bench/non_ctf 混用会在入口被拒绝
#    --profile lean|balanced|sprint|deep|solo 选择节奏；所有阈值仍可用 --soft-limit 等覆盖
#    --style-hint 可写一句自己的协作风格提示；不写则用 profile 默认短句
bin/ctfctl init --name demo --preset ctf --task-class solve --profile balanced

# 2. 每个任务在派单前写明判定合同、claim_key、预算
bin/ctfctl task-add --id WEB-1 --title 'demo web challenge' --category web \
  --judge platform --claim-key 'web1/xss' --priority 80 \
  --flag-regex 'flag\{[^}]+\}' --acceptance 'platform correct:true + ranked:true' \
  --wall-seconds 1500 --tool-calls 120 --output-tokens 120000

# 3. Lead 不再直接裸调 subagent，先申请槽位；返回 STARTED/QUEUED
bin/ctfctl dispatch --task WEB-1 --worker alice
# 4. 把真实 ticket 合同注入 Executor 提示词（不注入 skill 强制项）
bin/ctfctl brief --role executor --task WEB-1 --worker alice

# 5. Executor 用短报告回传用量/verified fact/失败指纹；不自行 complete/提交
bin/ctfctl report --ticket 1 --worker alice --summary 'single-quote probe' --tools-delta 3 --tokens-delta 500
#    收到 runtime 的 child 完成通知后，由控制面/Console 记账释放槽（Lead不操作派题/队列）
bin/ctfctl complete --ticket 1 --summary 'candidate confirmed locally; awaiting platform'

# 6. Lead 记录平台原始回执；accepted 需要 correct:true + ranked:true + receipt
bin/ctfctl record-platform-result --task WEB-1 --flag 'flag{...}' \
  --correct true --ranked true --receipt-id '<回执ID>' --source 'platform POST /submit'

# 7. 单会话/全战役的 result-closed 指标
bin/ctfctl metrics
```

**并行上限已调整：** 本机 Host 设置 `subagent.maxActiveSubagents` 已从默认 8 调到 **128**；`ctfctl` 默认也会对齐为 **soft 126 / hard 128**（仍可 `--soft-limit/--hard-limit` 覆盖）。预约在 `dispatch`，启动由 Lead 只对 `STARTED` 执行；槽只在 runtime 完成通知后 `complete/fail` 才释放。`tick` 的 `STOP_*` 只写停止请求、仍占槽；child 真正停止后 `ack-stop` 才释放并提升下一单。详见[并行与并发配置说明](docs/parallel_limit8.md)。

Windows 可直接用 `python -m ctf_control_plane` 或 `bin\ctfctl.cmd`（把仓库根加入 `PYTHONPATH`）。在 WSL 中安装后也可直接把 `bin/ctfctl` 链接到 PATH：

```bash
ln -sf /mnt/e/CTF/ctf-control-plane/bin/ctfctl /usr/local/bin/ctfctl
```

## 常用命令

| 命令 | 作用 |
|---|---|
| `init --preset ctf --task-class solve` | 建立单类 campaign；模式/任务类别不匹配直接报 `MODE_ROUTE_MISMATCH` |
| `task-add ... --judge platform\|local_verifier\|local_exploit\|unconfirmed_only` | 把判定合同、flag regex、验收、写范围、预算写入台账 |
| `dispatch --task --worker [--lane normal\|urgent]` | **控制面/Console负责拉题派题**，`controller\|console`才可调用（Lead调用被拒）；默认126/128，相同task幂等、同claim拒绝重复 |
| `brief --role ... --task ...` | 从模板+数据库生成 Executor/Lead/Console/Auditor 合同式派单 |
| `report --ticket --worker ... --verified-fact --failure-fingerprint ...` | 短报告；累计用量；同失败指纹两次触发 `MUST_CHANGE_METHOD` |
| `tick` | 检查无报告→提醒/STALLED、无新verified fact→checkpoint/停机、预算 50/80/100% |
| `complete` / `fail` / `ack-stop` | 控制面/Console在 runtime 真实完成通知后记账释放槽；Lead只决定例外/提交，不操作队列；complete只到`verification_pending`，不是成功 |
| `cancel` / `reopen` | 明确生命周期；reopen仅Lead且有理由，已验证终态不可改 |
| `audit --task --auditor ... --verdict pass\|needs_revision\|reject` | 独立审计；审计者不能是最新 executor |
| `record-candidate` | 只记 `unconfirmed`，零 credit，不关闭失败为成功 |
| `record-platform-result` | Lead 写入平台回执；`accepted`/`accepted_unranked`/`rejected` 分开 |
| `record-local-result --proof-type local_verifier\|local_exploit` | Lead 在独立审计 pass 后记本地证明；与平台 Accepted 分开计 |
| `metrics` / `status` / `events` | 结果闭环指标、实时状态、持久事件 outbox |
| `failure normalize` / `run --timeout ... -- cmd` | 归一化工具/命令失败并给最短修复配方；`run` 是带超时的实际执行包装 |

## 目录

```
ctf-control-plane/
├─ ctf_control_plane/
│  ├─ core.py        # SQLite 台账、队列、预算/心跳/止损、证据门禁、指标
│  ├─ failures.py    # 失败归一化分类与配方（exit code / isError / provider）
│  └─ cli.py         # JSON-first ctfctl
├─ prompts/
│  ├─ lead.md        # 主控：上传下达/方向/优先级/验收/提交；不执行、不拉题派题、不sleep/wait_agent忙等
│  ├─ console.md     # 中控：拉题、建档、排队、派题、状态与证据；不是消息搬运工
│  ├─ executor.md    # 主解：合同式执行、短报告、预算/改法约束
│  └─ auditor.md     # 独立审计：只看证据与复跑，不改 executor 产物
├─ docs/architecture.md  # 设计、与旧 Lead v2 对照、集成边界
├─ docs/parallel_limit8.md # 历史上限8→已调128的设置方法、预约/释放/ack-stop方案
├─ docs/协作机制调研_20261226.md # 4路调研：成熟开源框架/研究/CTF Agent证据与采用建议
├─ docs/COLLABORATION-MECHANISMS.md # 0号默认机制 + M1..M5计划开发/启用闸门
├─ docs/WORKSPACE-HYGIENE.md # 所有主/子会话的题目录卫生：按分类分目录、临时文件清理、不越界
├─ tests/            # 21 个 unittest（纯标准库）
└─ examples/         # 端到端演示与输出
```

## 验证

```bash
cd /mnt/e/CTF/ctf-control-plane
PYTHONPATH=. python3 -m unittest discover -s tests -v
PYTHONPATH=. python3 examples/run_demo.py | tee examples/demo_output.json
```

当前结果：**23/23 unittest 通过**。端到端演示可复现：

- 单元测试为验证算法使用小参数 soft=6/hard=8：12 个普通派单 → 前 6 `STARTED`、后 6 `QUEUED`，第 7/8 个紧急核查可用预留槽；第 9 个紧急派单排队；完成一个 active 后队列自动提升；生产默认是 126/128，算法相同；
- 3 分钟无报告→`REPORT_OVERDUE`，8 分钟→`STALLED`；verified fact 清除停滞；连续无新事实 3 轮→`STOP_NO_PROGRESS`，仍是 active/stop_requested 占槽；真实停止后 `ack-stop` 变 `stopped_no_progress`并释放；
- 预算 50%→提醒，80%→checkpoint，100%→`STOP_BUDGET_EXHAUSTED`并请求停止；等 child 真正停止后 `ack-stop` 才释放并 promote；
- 平台 `accepted` 只来自 Lead+真实回执；candidate 是 `unconfirmed` 零分；本地验证/本地 exploit 有独立审计才记 `local_verified`/`local_exploit_proof`，**不冒充平台 Accepted**。

## 边界（务必读）

1. **这是协作式控制面，不是安全隔离沙箱。** CLI 的 `--actor-role lead` 是协议字段，不是密码学 capability；所有 agent 在同一 OS 用户下仍能读改 SQLite。真正“executor 不可调用平台写接口/不可伪造 Lead 回执”需要下一步 DSH host 插件做工具可见性与 capability 隔离（见 [架构说明](docs/architecture.md)）。
2. **实际用量需 executor 每次 `report --tools-delta/--tokens-delta` 诚实上报。** 自动从 DSH `tool/result` 抓取用量需要 host adapter；在接入前预算约束是协商式而非计量式。
3. **`tick` 需要被定时/事件循环调用。** 本 MVP 提供幂等 tick 与事件 outbox，不包含常驻 daemon；可由 Console 定时调用或下一步 DSH scheduler 调用。
4. **没有安装/修改当前 desktop profile**，也不修改已有 `~/.agents/ctf-mode` 黑板。每道题事实继续可写 ctfboard；本台账存战役调度/判定状态。MVP 已覆盖队列、心跳、预算、失败归一化、门禁、指标；Web 特定自动 fallback、PWN loader bootstrap、能力预检、capture 后续只在失败配方/架构中给出，需要进一步工具适配才能“自动修”。
5. **Skill 不实现为控制面依赖**：不强制加载、不自动注入、不以 skill 调用次数做 KPI；只在 prompt 中提醒按需使用。等纯解题链路稳定后再做同质题对照。

## 控制风格选择（可覆盖）

| `--profile` | 正常 soft / hard | 报告提醒 / STALLED | 无新事实 checkpoint / 熔断 | 适合 |
|---|---:|---:|---:|---|
| `lean` | 126 / 128 | 5min / 15min | 15min，4轮 | 开放探索、少打断 |
| `balanced`（默认） | 126 / 128 | 3min / 8min | 10min，3轮 | 一般比赛 |
| `sprint` | 126 / 128 | 90s / 4min | 5min，2轮 | 短时冲刺/提交窗口 |
| `deep` | 12 / 16 | 3min / 10min | 20min，4轮 | 少量强专注深题 |
| `solo` | 2 / 4 | 3min / 10min | 15min，3轮 | 单线小任务：中控派题、主解执行、主控验收 |

每个 profile 都是**起点不是铁律**：`init --soft-limit/--hard-limit/--remind-after/--stall-after/--no-fact-timeout/--max-no-progress-rounds/...`可独立覆盖，`--style-hint`可用一句自然语言换成自己的协作风格；提示词只保留要点与当前 `STYLE_HINT`，不写长篇防御性条款。其他协作机制（固定worker池、分层小队、仅Lead操作等）可在 prompt/未来适配层选择；控制面当前不强制一种队伍形态。
