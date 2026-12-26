# 交付报告：科学化 CTF 协作控制面 MVP

**日期：** 2026-12-26
**用户要求：** 参考“主控（Lead）+ 中控 + 主解 + …”架构但更加科学，融合 96 会话复核报告思路，尽可能设计、实现、试跑并完善；skill 暂不投入。
**交付状态：** 可运行 MVP 已实现并通过测试；未修改运行中的 DSH profile / 未安装插件；host 强隔离列为下一阶段集成边界。

> **2026-12-26 21:56 并发调整：** 用户要求多开后，已定位 Host Config `@deepseek-ai/dsh-subagent` 的 `maxActiveSubagents`（正整数，默认8），把 desktop profile 从8调到 **128**（备份 `cordis.patch.yml.bak-subagents-20261226-215622`），运行层 system reminder 已实时显示上限128；`ctfctl` 默认 `soft_limit/hard_limit` 同步改为126/128。下文的6/8仅是为验证队列算法用的小参数单元测试/演示，不是当前生产默认。

## 1. 实际交付物

| 文件 | 内容 |
|---|---|
| [README](../README.md) | 一分钟试跑、命令表、目录、验证命令、边界 |
| [架构设计](architecture.md) | 四平面设计、对旧 Lead v2 的继承/修正/删除、角色RACI、科学化原则、DSH集成路线、未做清单 |
| [core.py](../ctf_control_plane/core.py) | 任务分类/判定合同/SQLite台账/软硬槽队列/claim去重/短报告/心跳/停滞/无进展/预算/独立审计/平台回执/局部证明/指标/拓扑 |
| [mechanisms.py](../ctf_control_plane/mechanisms.py) | 协作机制登记表：0号受控战役小队为默认且唯一实现；M1–M5计划开发，未实现编号被拒绝 |
| [failures.py](../ctf_control_plane/failures.py) | 失败归一化分类+修复配方；区分 `isError`、exit code、provider/协议错误 |
| [cli.py](../ctf_control_plane/cli.py) | 24个JSON-first子命令，含实际超时包装器`ctfctl run`、ack-stop |
| [prompts/](../prompts) | 重写Lead/Console/Executor/Auditor四角色合同模板；动态注入真实ticket、预算、判定合同；无强制skill |
| [tests/test_control_plane.py](../tests/test_control_plane.py) | 23个unittest（含机制登记表默认0/计划项拒绝）：队列、紧急预留、幂等、claim去重、心跳/止损、停止请求→ack释放、控制profile、预算、失败指纹、证据门禁、权限角色、重开、CLI、失败归一化等 |
| [examples/run_demo.py](../examples/run_demo.py) / [demo_output.json](../examples/demo_output.json) | 确定性端到端演示及可复现的机器可读结果 |
| [examples/test_results.txt](../examples/test_results.txt) | 最近一次测试的原始输出（23/23 OK） |

## 2. 相对旧 Lead v2 的关键改进

1. **角色保留，忠告改为机制**：Lead/Console/Executor/Auditor仍在；拉题派题与队列日常由控制面/Console做，Lead只保留策略例外与裁决；预算、停止、槽位、证据账本由`ctfctl`状态机执行。派单达到实际Host并发上限时返回`QUEUED`而非让模型继续撞`ACTIVATION_LIMIT_REACHED`；Host上限已从8调到128，控制面默认126/128。
2. **Lead绝不下场、也不拉题派题**：Lead只做方向、优先级原则、验收裁决、平台提交；不写/跑 exploit、不探测或调试目标、不代替主解或审计。拉题、建档、排队、派给哪位主解与brief由控制面/Console做；即使只有1题也由中控安排一名主解（topology=single_lane）。Lead同时是对用户的上传下达接口：接收用户指令/请示授权并回报平台反馈；处理完一轮就结束回合，不sleep、不轮询、不调用wait_agent。核心已限制`dispatch/complete/fail/ack-stop` actor为`controller|console`，Lead调用被拒。
3. **Console升级为状态运营**：不是轮询watch/消息搬运工；“tick事件→异常聚合→证据路由→给Lead决定”才是其价值。确定性等待由代码而非LLM做。
4. **先判定合同再派单**：`platform`仅`correct:true+ranked:true+receipt`记accepted；`local_verifier`需独立审计复跑；`local_exploit`单独记本地证明；`unconfirmed`永远0分。
5. **模式边界入台账**：`ctf`只允许solve；`ctf-author/ctf-bench/standard`各自建库；错配直接`MODE_ROUTE_MISMATCH`，避免再把44.5%出题和14.5%解题混成一个“效率”。
6. **预算/无进展是硬状态**：3分钟报告超时提醒、8分钟STALLED、10分钟无verified fact记checkpoint、连续3轮STOP_NO_PROGRESS→dead_end；预算50/80/100%→提醒/checkpoint/STOP_BUDGET→blocked；同失败指纹两次→MUST_CHANGE_METHOD。
7. **工具返回统一解释**：`ctfctl run`和`failure normalize`把非零退出、loader、quoting、路径、PDF、重定向、容量错误等变为有配方类别；不再以0.94% `isError`当可靠性。
8. **Skill明确不实现依赖**：用户要求“不急搞”已落入prompt与路线图；不自动注入、不强制加载、不以skill次数做KPI。
9. **提示词只留要点，允许多种协作风格**：`prompts/*.md`约300–850字，主线清晰、不过度防守；`--profile lean|balanced|sprint|deep|solo`给不同节奏起点并可逐项覆盖；队伍形态（单兵、配对、并行、固定worker池等）由主控根据任务选择，不写死一种。
10. **并行上限8按“真实槽位”处理**：STOP不立即释放槽；只写stop_requested保持active，等child真正停止/完成通知后`ack-stop`才释放并promote；Executor不能自complete。详见[parallel_limit8.md](parallel_limit8.md)。

## 3. 已实际试跑的结果

### 3.1 自动测试

```text
Ran 23 tests in 8.490s
OK
```

覆盖的机械保证：

- preset/task_class错配被拒；未知judge合同被拒；同任务重复创建被拒；
- 测试以小参数 soft=6/hard=8 验证算法：12个普通派单 → **6 STARTED + 6 QUEUED**，排队位置1–6；
- 第7/8 active由 urgent lane 使用（测试hard8），9th urgent超hard则排队；完成一个active后自动补urgent队首；继续完成到active<soft才补普通队首；
- 同任务再次dispatch返回EXISTING原ticket；同claim_key另一任务返回DUPLICATE_CLAIM且不启动第二attempt；
- 3分钟无报告REPORT_OVERDUE，8分钟STALLED，verified fact清除；no-fact 10/20/30分钟：两次CHECKPOINT后STOP_NO_PROGRESS/dead_end；此时attempt仍active/stop_requested占槽，`ack_stop`后才变stopped_no_progress、active=0；
- 预算50/80/100%事件准确触发；report累计用量驱动预算；同失败指纹第二次MUST_CHANGE_METHOD；verified fact清除；
- platform accepted仅Lead+正确receipt；candidate unconfirmed零credit；local proof无audit/非独立auditor/缺artifact/exit!=0均被拒；local_verifier与local_exploit分开，不计accepted；
- accepted终态不可reopen；fail达max→dead_end，Lead填写理由可重开新ordinal；非Lead不可reopen；cancel释放槽并产生事件；
- 23个测试包含CLI端到端JSON、错误退出码、role=executor写平台回执/自complete被PERMISSION_DENIED拒绝、`ctfctl run`真实exit/stdout归一化、profile选择与覆盖、机制#0默认/计划机制不可启用。

### 3.2 端到端演示（[demo_output.json](../examples/demo_output.json)）

- Queue before：active=6/queued=6，队列位置[1..6]；两个urgent后active=8；第三个urgent overflow queued；完成一个普通ticket后自动promote `Q14`，active仍8；**观察到0次activation limit错误**。
- Health：`REPORT_OVERDUE`→`STALLED`→`CHECKPOINT_NO_FACT`；verified fact后stalled=0/checkpoint_round=0；无后续事实到`STOP_NO_PROGRESS`，任务`dead_end`；
- Budget：at1004无事件→1006 `BUDGET_HALF_NOTICE`→1009 `CHECKPOINT_BUDGET_80`→1010 `STOP_BUDGET_EXHAUSTED`，任务`blocked/budget_exhausted`但attempt仍active/stop_requested占槽；`ack_stop`后stopped_budget/active0；
- Evidence demo四个任务最终状态：
  - P1 `accepted`（真实平台回执字段）
  - P2 `unconfirmed`（candidate，不计解出）
  - L1 `local_verified`（独立audit pass、exit0、reproduced、artifact）
  - E1 `local_exploit_proof`（不是flag）
  - totals：accepted=1，local_verified=1，local_exploit_proof=1，unconfirmed=1，verified_results=3；调用53/输出token11,600全部由report给出，可算每verified结果成本，而unconfirmed不混入accepted。

### 3.3 真实CLI冒烟

在临时目录无`PYTHONPATH`环境通过 `/usr/local/bin/ctfctl` 符号链接完成：
`init → task-add → dispatch → report → complete → record-platform-result → metrics`。
输出 `accepted=1, tool_calls=3, output_tokens=500, calls_per_accepted_platform=3.0`。
在 `/tmp` 运行 `ctfctl run -- python3 -c '...No such file...exit1'` 得到 `category=missing_path`及配方；`failure normalize`将`bash: foo: command not found`归`missing_tool`。

## 4. 现在就能怎么用

```bash
export CTF_CONTROL_DB=/mnt/e/CTF/ctf-control-plane/.demo/campaign.db
ctfctl init --name solve-demo --preset ctf --task-class solve
ctfctl task-add --id WEB-1 --title '...' --category web --judge platform --claim-key web1 \
  --flag-regex 'flag\{[^}]+\}' --acceptance 'platform accepted only'
ctfctl dispatch --task WEB-1 --worker alice
ctfctl brief --role executor --task WEB-1 --worker alice
```

说明：`.demo`只是示例路径；当前未在真实竞赛上运行本MVP。

## 5. 诚实边界/为什么不是“已完全替代插件运行时”

- `ctfctl`是工作区中的CLI+SQLite；**没有改DSH核心或安装插件**，仅按用户要求改了desktop profile Host Config `subagent.maxActiveSubagents: 128`（有备份），因此不能从OS层阻止executor直接调平台MCP或绕过CLI。`--actor-role lead`是协作协议，不是密码学隔离。
- 并发上限已由Host设到128；但无host拦截时仍需控制面/Console遵守“STARTED才开、真实完成通知才complete、STOP后等child停妥再ack-stop”的协作流程；只靠CLI不能自动阻止裸`subagent`绕过预约，需下一步host包装。详见[parallel_limit8.md](parallel_limit8.md)。
- 对上限8：无host拦截时仍需Lead/Console遵守“STARTED才开、完成通知才complete、STOP后等child停妥再ack-stop”的协作流程；只靠CLI无法自动阻止裸`subagent`绕过预约，需下一步host包装。详见[parallel_limit8.md](parallel_limit8.md)。
- tool calls/output tokens目前由executor在`report`中申报；wall time由控制面测。自动抓取DSH使用量/退出码需要host adapter。
- `tick`是幂等函数，不是常驻调度器；需要Console定时调用或下一步接到DSH scheduler。
- Web重定向/PDF自动fallback、PWN bootstrap、GPU/Sage能力预检目前是归一化配方与设计；没有自动改外部工具行为。
- 原`ctfboard`每challenge事实仍保留；本台账是战役调度/判定层。MVP未直接集成ctfboard DB导入。
- skill按用户要求延后：没有自动加载/强制注入/技能质量实验；未来若要，必须同质题对照。

## 6. 建议下一步（按顺序）

1. 在真实比赛中做一次**影子运行**：只用`ctfctl`记录/派单，不改现有工具权限；对比原流程的queue等待、漏报、预算止损与结果。
2. 写薄DSH host插件：包装`subagent`→dispatch_ticket；executor隐藏平台写工具；tool/result自动report/tick；平台回执由适配器签名/落库。
3. 接入现有ctfboard：只把其verified fact/evidence id作为`report --verified-fact`与控制面证据引用，不复制/重写题内事实。
4. 同质题A/B验证预算/队列/心跳默认值（3/8/10分钟、6+2槽）是否真正改善首次可验证时间与accepted/成本；再调阈值。
5. 按失败数据再实现Web/PWN自动配方；skill仍不急于做。
