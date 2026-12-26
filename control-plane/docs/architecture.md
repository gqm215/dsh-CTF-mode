# 科学化 CTF 协作架构：从角色纪律到运行机制

**版本：** 2026-12-26
**输入依据：** 用户提供的《主控（Lead）系统提示词·v2（DSH 可执行版）》；v1/v2 会话审计（尤其 96 个实际 CTF 会话、9,594 次去重调用复核）。
**配套实现：** [`ctf_control_plane`](../ctf_control_plane)、[`prompts`](../prompts)、[`tests`](../tests)、[`examples/demo_output.json`](../examples/demo_output.json)

**机制编号：** 本文描述的是 **0号机制（受控战役小队 / Controlled Campaign，默认且唯一已实现）**。M1–M5另列计划开发，见[协作机制登记表](COLLABORATION-MECHANISMS.md)；`profiles`是0号内的节奏变体，不是新机制。

---

## 1. 设计宣言

> 纪律不能只靠提示词。把可机械验证的约束全部下沉到控制面；让模型只负责判断与探索。

旧 Lead v2 的角色直觉（主控—中控—主解—审计）是对的，但它是“给一个模型看的行为规范”：模型可以在长上下文中忘记、误解、被工具状态干扰。96 会话复核提供了直接反例：

- 12 次协作错误全部是 active child limit=8，模型仍然继续 `subagent/send_message`；
- `wait_agent` 在 CTF preset 已禁用，仍出现 2 次 `WAIT_AGENT_DISABLED`；
- 0.94% `isError` 掩盖了 516 次 Shell 非零退出；基准语义非 OK 约 15%；
- 34 次 Web 抓取显式异常、24 次文件/编辑错误主要是可预见的路径/匹配/重定向摩擦；
- 44.5% 调用花在出题，真正平台解题只占 14.5% 调用/15.5% 输出；
- “强制先加载技能”无法由更多提醒证明有效：GZ 7/7 用 skill 且成本低，DataCon 0 次 skill 也拿到 4 Accepted；任务不同，无因果。

因此本架构把系统分成**决策面、控制面、执行面、证据面**：

```
              用户 / 人类授权（开实例、reset、放弃投入）
                              │
┌─────────────────────────────▼────────────────────────────────┐
│ 决策面（LLM，有限上下文）                                     │
│ Lead：优先级/领域判断/唯一平台写/最终裁决                       │
│ Console：状态对账/异常摘要/证据路由（不是消息中转站）           │
│ Executor：一个 ticket 一个新鲜上下文；只写自己的 scope          │
│ Auditor：独立复跑/只审证据，不修改产物                          │
└─────────────────────────────┬────────────────────────────────┘
                              │ ctfctl（结构化命令/事件）
┌─────────────────────────────▼────────────────────────────────┐
│ 控制面（确定性代码 + SQLite，无 LLM 自由裁量）                  │
│ task_class/judge_contract · 6软/8硬队列 · claim去重             │
│ heartbeat/stall · no-fact checkpoint · 50/80/100%预算止损       │
│ 失败归一化 · 独立审计前置 · 平台回执门禁 · 结果台账 · ROI指标     │
└───────────────┬───────────────────────────┬───────────────────┘
                │ ticket/brief/events       │ verdict/evidence
┌───────────────▼───────────────┐  ┌────────▼──────────────────┐
│ 执行面：沙箱/子代理/工具/平台只读│  │ 证据面：产物、命令、退出码、│
│ 严禁平台写（需host capability） │  │ 哈希、平台Accepted回执     │
└───────────────────────────────┘  └───────────────────────────┘
```

**关键区别：** 控制面不决定哪道题更有希望（这是 Lead 的领域判断），也不替 Executor 探索。它只决定“能不能开新执行槽、这个 ticket 还剩多少预算、到何时必须停、什么证据可以记成什么结果”。

---

## 2. 对旧 Lead v2 的继承、修正与删除

| Lead v2 条款 | 本架构处理 | 理由/运行机制 |
|---|---|---|
| 主控/中控/主解/审计角色分工 | **保留并细化** | Lead负责任务判断与对外；Console是状态运营；Executor独立上下文；Auditor独立证据复核 |
| Lead“不是解题者，绝不下场” | **保留并明确为硬原则** | Lead只做方向、优先级原则、验收裁决与唯一平台提交；不亲自执行，也不拉题/派题/操作队列。拉题、排优先级、派给谁、发brief由控制面/中控做；即使只有1题也由中控安排一名新鲜主解（`topology`=`single_lane`） |
| “唯一平台写入口”仅靠纪律 | **保留意图，升级为 capability 原则** | `record-platform-result` 只接受 `actor_role=lead`；真实隔离需 host 屏蔽 executor 的写工具。MVP 是协作协议，不是安全边界 |
| watch 只读平台、固定轮询 | **用事件 outbox + tick；中控升级为状态运营** | 不再让模型 sleep/tail；`tick`发 `REPORT_OVERDUE/STALLED/CHECKPOINT/BUDGET`；Console按事件决策，不做消息搬运 |
| “先加载67技能，否则乱打” | **删除强制项；skill 观察、暂不投入** | 96会话GZ vs DataCon只相关非因果；用户决定先不搞；prompt不强制，无 skill 相关KPI或实现 |
| 固定重编制、宽8–16/深2–4 | **保留形状思想，具体化可计算** | Host 默认并发8已调到128；控制面默认soft126/hard128并可用参数对齐Host；`deep/solo`档主动降并发用于深题/小任务；`topology`可解释 |
| 固定prompt派单模板 | **合同式数据库 brief** | 每个task有judge_contract/claim_key/budgets/write_scope；`ctfctl brief`把真实 ticket 值注入；不依靠手写复制 |
| “出flag立刻提交、不等二次确认” | **判定合同分层** | Platform题：Lead用真实回执立即闭环；离线题：独立 audit+reproduce，避免“候选=已解”；平台错误次数/风险由合同明确 |
| G1–G4一把尺；REAL要换第二flag | **保留证据精神，按合同区分** | platform：平台 `correct+ranked` 是权威；local_verifier：命令/输出/artifact/exit0/reproduced+独立audit；local_exploit：本地证明而非flag；unconfirmed零分 |
| 经验库A/B/C、死路库、复用前最小复验 | **保留为方法；MVP记账/事件承载，知识库待扩展** | 不把单点观测写成规则；当前实现把事实、失败指纹、dead-end/blocked写进ledger/events；自动经验提炼与A/B实验留后续 |
| “不阻塞、不轮询，用wait_agent或结束回合” | **修正为运行时事实** | 96复核中CTF preset明确禁用wait_agent；事件/完成通知是主路径；tick处理停滞；不需要模型自己wait |
| 端口/路径/loader等写死事实 | **去硬编码/按合同预检** | 不同比赛/主机不同；MVP将loader_env等失败归一为配方，自动PWN bootstrap与能力预检需工具适配（见§7） |
| “认错具体、写进经验库” | **保留；量化到事件** | `MUST_CHANGE_METHOD`、失败指纹、budget/stall事件成为可审计证据 |

---

## 3. 角色重定义（RACI 与边界）

| 角色 | 主要产出 | 可以 | 不应/不能（运行层约束或协议） | 度量 |
|---|---|---|---|---|
| **Lead 主控 / 用户接口** | 方向、优先级原则、验收裁决、唯一平台提交；对用户请示汇报、接收命令并上传下达 | 读控制面简报/一次性只读status或metrics；处理策略例外（批准新预算/放弃有投入题/用户请示）；`record-platform-result`/`record-candidate`/审批本地结果；把用户变更转成给控制面的策略决定 | **不拉题、不派题、不操作槽位**：不调 `dispatch/tick/complete/fail/ack-stop`；不执行技术任务；不能凭口头把candidate记accepted；**不sleep、不轮询、不调用wait_agent等子代理** | accepted是否经平台回执、成本/verified、用户决策等待、是否忙等/越权 |
| **控制面 + Console 中控** | 拉题建档、去重、队列、派题/brief、状态与证据一致 | 控制面自动执行队列/预算/心跳/账本；Console调用 `task-add/dispatch/brief/status/events/tick/complete/fail/ack-stop/metrics`、只读核对产物、把异常提给Lead | 不调平台写、不改verdict、不碰他人产物；不把聊天当事实账本；策略例外上报Lead而不是自行决定 | 从发现题到进入队列的时延、漏报/误报、陈旧任务发现时间、重复claim数、派单/释放准确性 |
| **Executor 主解** | 一个ticket的探索、复现、短报告 | 写自己scope；用工具/技能按需；报告事实/失败 | 不触平台写；不跨scope；不把exit0/候选当验收；同指纹第二次必须换法 | verified facts、到首个可验证子步时间、语义失败、调用/token、遵守预算 |
| **Auditor 独立审计** | pass/needs_revision/reject与findings | 复跑验证、只读证据、拒收mock/陈旧产物 | 不能是最近executor；不改executor产物；不越过平台权威 | 注入假阳性拦截、误拒、复跑一致率 |

| **人类** | 授权实例/reset/独占/放弃有投入任务；提供外部判定 | 审批、补充候选平台结果 | —（系统不能替代同意） | 请示次数、等待时长、被打断次数 |

**为什么由控制面/Console拉题派题，而不由Lead：** Lead应保持目的与裁决视角，若卷入题单拉取、去重、排队列、选worker等运营细节，会消耗上下文并混淆“决定做什么”和“实际调度”。在96会话中，固定轮询/消息中继并不能阻止 12 次超限和无效等待；因此队列/计时/派单/证据记录由确定性控制面做，Console负责需要上下文的任务采集、分诊、派单异常与对账。核心代码已限制`dispatch/complete/fail/ack-stop`的actor为`controller|console`，Lead调用会`PERMISSION_DENIED`。

**为什么 Lead 绝不下场：** 主控的职责是决定做什么、谁做、何时停，并从证据裁决结果；一旦亲自做题，就同时失去调度与独立裁决的视角，也占用本应用于判断的上下文。即使只有一题也指定主解；验收由平台回执或独立审计负责。

**主控的通信纪律：** Lead是用户与战役之间唯一的上传下达接口：接收用户目标/变更并由中控落地、向用户请示授权、汇报验收/拒绝反馈。它是响应式的：处理完当前决策/汇报就结束回合，新的完成通知或中控请示会唤醒；不sleep、不忙轮询、不调用wait_agent等待子代理。CTF preset实际已禁用wait_agent，这里再从角色契约与测试确认。

---

## 4. 控制面规则（已实现）

### 4.1 模式/任务类别先隔离

`init_campaign` 绑定唯一`preset+task_class`；`add_task`不允许换 class：

| preset | 允许 task_class | 说明 |
|---|---|---|
| `ctf` | `solve` | 纯解题/授权渗透 |
| `ctf-author` | `author` | 出题、生成器、writeup |
| `ctf-bench` | `bench`/`dev` | 基准、验收、工具研发调优 |
| `standard` | `non_ctf` | 作业、文档、报名等 |

`ctf` + `author` 在MVP会直接返回 `MODE_ROUTE_MISMATCH`并指导去 `ctf-author`。实际修改DSH preset选择仍需 host adapter，但台账首先不再混账。

### 4.2 任务状态机

```
ready ──dispatch─> active ──complete─> verification_pending ──platform receipt──> accepted / accepted_unranked / rejected
  │                   │                                         └─independent audit pass + local result──> local_verified / local_exploit_proof
  ├─dispatch(满)─> queued ──slot free─> active
  │                   ├─stop...─> cancelled / failed
  └─fail(达max)─> dead_end
active ──tick budget 100%──> stop_requested(budget), task blocked（仍占槽）
active ──tick no-fact 3 rounds──> stop_requested(no_progress), task dead_end（仍占槽）
stop_requested ──runtime真正停妥 + ack-stop──> stopped_budget/stopped_no_progress，释放槽并promote
any unverified ──candidate──> unconfirmed (0 credit)
```

`complete`不是成功；它是“executor认为自己完成了，进入验收”。`record-local-result`必须合同匹配+独立审计pass；`record-platform-result`必须Lead+receipt。已验证终态`accepted/local_verified/local_exploit_proof`不可`reopen`。

### 4.3 队列/背压（直接消除容量型协作错误）

- 默认`soft_limit=126`、`hard_limit=128`，与已调整的本机 Host `subagent.maxActiveSubagents=128`对齐；若Host换值，用`--soft-limit/--hard-limit`同步。普通新派单仅在 active<soft 时直接`STARTED`，否则`QUEUED`并返回队列位置。
- `hard_limit`的最后2槽预留给 `lane=urgent` 的独立复核/紧急重试/人工优先核查；普通任务在active≥soft后不能占。若选择`deep/solo`档案或手动降hard，则为主动限流而非Host上限。
- 任一 active 完成/失败/取消/预算停→`promote`：先补 `urgent` 队首，再在 active<soft 时补普通队首；保持硬上限 8。
- 同 task 重复 dispatch → 返回原 ticket（`EXISTING`），不重复占槽。
- 同 `claim_key` 的另一个 task dispatch → `DUPLICATE_CLAIM`，返回已占用ticket/任务，不启动第二份重复劳动。注意这与“工具同参重复调用”不同，是**派单去重**。
- 不把“达到8”抛给模型当`ACTIVATION_LIMIT_REACHED`；没有可派槽就是不派/排队，事件驱动后续。

### 4.4 心跳、停滞、无进展与预算（`tick`）

| 条件（默认值可配置） | 事件 | 状态动作 |
|---|---|---|
| 距上次 report ≥180s | `REPORT_OVERDUE` | 提醒控制面/Console；升级Lead前先核对状态；不自动杀 |
| 距上次 report ≥480s | `STALLED` | 标stalled，供Lead决定继续/换线/换人/停；报告回来自动清除 |
| 距上次 verified fact ≥10min，每10min一窗 | `CHECKPOINT_NO_FACT` round1/2 | 强制要求事实/杀死假设/收窄范围；verified fact重置 |
| 无新 verified fact 连续3轮 | `STOP_NO_PROGRESS` | task→`dead_end`，但 attempt 仍active且`stop_requested=no_progress`占槽；等child真正停妥后`ack-stop`→`stopped_no_progress`，这时才释放槽/promote；Lead需新证据理由才能reopen |
| 同失败指纹连续2次 | `MUST_CHANGE_METHOD` | 下次必须换工具/方法；verified fact清除；不自动杀但成为验收/派单审计信号 |
| 任一预算维度≥50% | `BUDGET_HALF_NOTICE` | 提醒报告剩余假设与到下一个verified fact预计成本 |
| ≥80% | `CHECKPOINT_BUDGET_80` | 冻结范围，验证最强候选，准备止损/报告 |
| ≥100% | `STOP_BUDGET_EXHAUSTED` | task→`blocked`，attempt仍active/`stop_requested=budget_exhausted`占槽；等child真正停妥后`ack-stop`→`stopped_budget`，这时才释放槽/promote；Lead可带新预算/reason reopen |

预算三维：wall seconds、reported tool calls、output tokens（可再加cost/input）；取最大比例作为当前level。所有事件持久写入outbox，重复tick幂等（已发level不重复发）。

**诚实边界：** wall时间由控制器测量；tool_calls/output_tokens 目前来自Executor report的delta。未接入DSH host自动遥测前，这是执行方的协作数据；host adapter接入后才是强计量。

**为什么 STOP 不立即释放：** runtime 的并发上限数的是仍然活着的 child，不是控制面的任务状态。如果一发 STOP 就把账上槽位放掉并promote，实际旧child未停、新child又起，仍会撞上限。故STOP仅请求停止，attempt保持active占槽；必须真实中断/收完成通知后 `ack-stop` 才释放。`complete/fail/ack-stop` 只允许控制面/Console记账，Lead只决定是否放弃/重开或提交，Executor只报告并返回。

### 4.4.1 控制风格可选、可不拘一格

`init --profile lean|balanced|sprint|deep|solo` 给不同合作节奏的起点，`--style-hint` 可加一句自己的自然语言协作风格，且任何阈值可独立覆盖：

| profile | soft/hard | 提醒/停滞 | 无新事实 checkpoint/停止 | 无新事实轮数 | 风格提示（短句） |
|---|---:|---:|---|---:|---|
| lean | 126/128 | 5min/15min | 15min | 4 | 宽松探索，少打断 |
| balanced | 126/128 | 3min/8min | 10min | 3 | 按证据推进 |
| sprint | 126/128 | 90s/4min | 5min | 2 | 短周期收敛验证 |
| deep | 12/16 | 3min/10min | 20min | 4 | 少量强专注线程 |
| solo | 2/4 | 3min/10min | 15min | 3 | 单线小任务：中控派题、主解执行、主控只验收 |

Profile只控制**节奏与提醒**，不替你规定队伍必须长什么样。协作提示词（`prompts/*.md`）刻意保持短：Lead约855字、Console约700字、Executor约950字、Auditor约380字（中文含占位符），只写目标、判定、边界、汇报和收手，不堆长篇“防御性”禁令。自然语言用于解释方向与风格；可机械验证的并发、预算、证据字段交给控制面。默认并发已随Host放开到128；`deep/solo`仅是主动降并发选项，不是强制所有人低速。其他合作方式（固定worker池、配对审计、分层小队等）可通过派单文案/`topology`选择；**所有方式中Lead都不做题、不承担执行层工作，也不拉题派题；所有角色都不sleep/不wait_agent忙等**。控制面只保证共同的槽位和结果口径。

### 4.5 失败归一化（`failures.py`/`ctfctl run`）

输出 `{category,exit_code,is_error,recipe}`，分类包括：

`loader_env`、`timeout`、`quoting`、`missing_path`、`python_exception`、`edit_no_match`、`edit_multiple`、`permission_denied`、`missing_tool`、`invalid_args`、`unknown_tool`、`web_redirect`、`unsupported_pdf`、`web_provider`、`activation_limit`、`wait_disabled`、`logic_failure`、`nonzero_other`、`other_error`、`ok`。

`ctfctl run --timeout N -- <cmd...>`是实际包装器：执行命令、捕获exit/stdout/stderr、截断tail、超时→124、归一化给配方；`ctfctl failure normalize --exit-code ... --text ...`用于已有结果离线归一化。Web自动fallback/PWN bootstrap仅给了配方文本，自动干预需后续adapter。

### 4.6 判定合同与结果台账

| judge_contract | 成功状态 | 强制条件 |
|---|---|---|
| `platform` | `accepted`（correct=True且ranked=True）/`accepted_unranked`/`rejected` | actor=Lead；receipt_id+source+flag；flag regex；平台应答为权威 |
| `local_verifier` | `local_verified`（与平台分开） | 最近一次独立audit pass且晚于executor完成；command/key_output/artifacts/exit0/reproduced=True；flag regex；auditor≠worker |
| `local_exploit` | `local_exploit_proof` | 同上，但不要求flag；注明本地证明非平台得分 |
| `unconfirmed_only` | 永远`unconfirmed`零credit | candidate记录保留confidence/source，不计verified |
| author/bench/dev/non_ctf | 各自workflow；不写CTF accepted | 与solve账本/Preset隔离 |

`metrics` 输出按task_class×judge_contract的结果计数、调用、输出token、失败报告数、verified facts；`calls_per_accepted_platform`、`output_tokens_per_accepted_platform`只对平台Accepted计；另有`calls_per_verified_result`（包含local proof），**UNCONFIRMED不进入分母/分子**。ROI必须看**每个可验证结果**，不是总调用。

---

## 5. “科学”体现在哪里

1. **可反驳口径**：三层可靠性（API isError / 可机检非零下界 / 人工语义审计）分开；不拿API错误率冒充任务成功率。
2. **判定合同先于派单**：没有judge_contract的任务不能入solve账本；不做事后改判。
3. **可证伪指标**：accepted数、verified results、calls/token per accepted、语义非OK率、stalled/no-progress比例、重复claim派单；不以“模型说完成”或原始调用量为主KPI。
4. **因果克制**：GZ(7/7 skill,6Accepted) vs DataCon(0 skill,4Accepted)相关不等于skill作用；本MVP不做skill强制；任何机制价值需同题型/难度/预算A/B。
5. **预算/停止是决策，不是惩罚**：无进展3轮转dead_end保留证据；预算100%转blocked供Lead决定是否带新预算重开；不会自动假装成功。
6. **独立验证按风险分层**：平台Accepted由外部权威直接记；local proof必须有独立auditor；Lead始终不执行技术任务，也不自批任何结果；平台验收测试不作为生产解题。
7. **结果分型**：accepted、accepted_unranked、local_verified、local_exploit_proof、unconfirmed、rejected、blocked、dead_end严格分开。

---

## 6. 从上手到规模：建议运行节奏

1. **开赛前/任务导入**：控制面/Console用`ctfctl init`建纯solve campaign，拉题/收集用户题单，建档去重，为每道题写judge contract、claim_key、priority、预算、flag regex、acceptance；`ctfctl topology`给人员建议。Lead只给优先级原则、预算边界与需请示的例外，不亲自拉题/登记。
2. **派题**：控制面/Console调`dispatch`；`STARTED`才渲染brief并安排fresh subagent；`QUEUED`留队，等真实完成通知/事件；`DUPLICATE_CLAIM`合并。Lead只处理需要改变优先级或加派独立复核的例外。
3. **执行**：Executor3分钟内首报，之后每3–5分钟；`report`带usage deltas；verified fact才加标记；失败带fingerprint。
4. **运营**：控制面/Console周期`tick`、读未确认事件、`complete/fail/ack-stop`维护槽位和证据；把STALLED/预算/no-progress汇总为决定项；不直接改verdict。
5. **收口**：收到runtime真实完成通知→控制面/Console `complete`或`fail`；Lead只验最终证据/平台提交。平台题用真实receipt记录；本地题派独立auditor→pass后Lead `record-local-result`；失败/无进展写dead_end；budget blocked让用户/Lead决定是否重开。
6. **复盘**：`metrics`分class/judge看成本；统计语义非OK与早发现；把验证过的配方回写失败recipe库。Skill只记录使用，不做KPI。

---

## 7. 与DSH/现有ctf-mode的集成路线

### 已实现（本地MVP）

- CLI/库`ctfctl`；SQLite WAL+外键；JSON-first输出；`__main__`与WSL/Windows启动器。
- 上面§4全部状态/队列/健康/预算/证据/指标/模板。
- 23个unittest + 确定性端到端demo（含控制档位、停止请求→真实ack才释放槽）。

### 下一步：真正的“硬”约束需host插件

MVP无法阻止一个恶意/失控的executor直接调用全局MCP写工具、直接改DB、不上报用量。生产化建议做**薄host适配层**（不改DSH内核）：

1. **工具能力裁剪**：在新Executorsession的工具可见性中移除/拒绝platform `start/reset/renew/submit`与`agent_teams_*`等；只把记录类能力给Auditor/Auditor只读。Lead session只保留平台写/裁决；**裸`subagent`只留给控制面/Console的dispatcher**；Lead不拿派单执行工具。
2. **派单拦截**：包装`subagent`为`dispatch_task`；在调用前读/更新控制面；返回QUEUED时**不要发起**子会话；返回STARTED时注入`ctfctl brief`并记ticket/session_id映射。runtime真正接受后active；完成通知→complete/fail释放；收到STOP→真实interrupt child→settled→`ack-stop`释放再promote。详见[parallel_limit8.md](parallel_limit8.md)。
3. **自动遥测**：监听`tool/call`/`tool/result`：`isError`、exit code、output/usage增量和时长自动`report`/tick；Exit code非零自动归一化；不再靠模型自报用量。
4. **事件推送**：定时器/后端watch调用`tick`，常规事件由控制面/Console处理；只有策略例外（新预算、放弃、改变方向、用户请示）升级Lead的待决策inbox；避免模型sleep轮询。
5. **回执验签/读取**：平台回执由适配器直接取原始响应或写`receipt_id`，Lead只做最终裁决；防止把模型文本伪造为平台Accepted。
6. **自动配方**：Web redirect/PDF已在分类；按题型加受权限控制的fallback（目标URL重取/下载解析）；PWN loader/capability预检需要环境探测脚本并记录原始证据；不要把它们做成prompt提醒。

在host层未完成前，本MVP定位为**可测试的设计参考 + 运行协议**，不是已部署的安全边界。

**关于并发上限：** 本机已安装的 `dsh-tool-subagent` 文档写明默认并发是8，且它的 Host Config 支持正整数 `maxActiveSubagents`（不是只能固定8）。当前已在 `cordis.patch.yml` 设为 **128** 并由运行层实时确认；`ctfctl` 默认同步126/128。`maxDepth` 默认1只是递归上限，与并发数无关。设置、实时验证、预约释放矩阵与更高值方案见[parallel_limit8.md](parallel_limit8.md)。

---

## 8. 明确未做/延后

- **Skill前置/自动加载/技能A/B**：用户指示暂不投入；prompt只保留“按需使用”，无强制、无控制面依赖。
- **真正进程/工具隔离**：CLI actor_role不是安全认证；等待host工具权限与回执验签。
- **自动经验库A/B/C升级**：MVP只保留失败指纹/事件/结果证据；自动把经验升级为规则需后续。
- **固定端口/隧道/平台实例管理**：不写入通用控制面，按runtime能力注入并验证新鲜度。
- **特定题型的自动fallback与PWN bootstrap**：有归一化配方与设计，但未在本MVP直接改外部工具结果；需插件层工具适配。
