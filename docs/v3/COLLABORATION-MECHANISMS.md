# CTF 协作机制登记表

**版本：** v3（2026-12-27）
**状态来源：** `ctf_control_plane/mechanisms.py`；命令行 `ctfctl mechanisms` 读取同一登记表。
**原则：** 当前只实现并默认启用 **0 号：受控战役小队（Controlled Campaign）**。其他机制仅列计划，`init --mechanism <非0>` 会被 `MECHANISM_NOT_AVAILABLE` 拒绝；实现并通过同质对照前不对外开放。

## 0. 编号与状态

| 编号 | 机制 | 状态 | 适用/目标 | 主要证据与边界 | 启用闸门 |
|---:|---|---|---|---|---|
| **0** | **受控战役小队 / Controlled Campaign** | **默认、已实现** | 当前 CTF 解题与实网授权任务 | 耐久状态机、预算/证据、独立验证是成熟方向；CTF强单主解为基线、Planner–Executor仅温和增益；本仓库已完成工程/单测验证，尚无真实比赛A/B提效结论 | 默认；`ctfctl init --mechanism 0`（可省略） |
| 1 | 独立多次尝试 + 可执行 Oracle 聚合 | 计划开发 | 可离散校验的候选/flag；同题多条独立尝试后由checker/平台选解 | self-consistency/MoA有正面信号，主要是算力扩展；LLM投票不能判flag | 同模型同预算对照；必须绑定可执行oracle、采样上限/早停；先不对外 |
| 2 | Planner–Specialist 按需专家路由 | 计划开发 | 多阶段/多领域题动态挂载专家与工具 | D-CIPHER小幅增益但成本不一定低；2026同预算研究报告架构主效应不显著、模型升级更关键；技能因果未证明 | 同质题A/B证明增益>额外上下文/费用；skill不急于接 |
| 3 | 持久工作者池 / 上下文复用 | 计划开发 | 同域连续短任务复用热工作者，降低冷启动 | 工程省冷启动；跨题上下文污染/旧假设残留未量化 | 测冷启动占比、污染率、内存；默认仍新鲜上下文 |
| 4 | 结构化辩论 / 同行评审 | 实验计划 | 可选反方/新证据生成，不用于flag裁决 | 多Agent辩论常不如self-consistency且更贵；正确者可能被错误同伴说服 | 只在带来新工具反馈/可执行测试时；匹配对照无增益则不启用 |
| 5 | 分层小队 / 跨运行时联合（A2A） | 计划开发 | 多主机/跨组织外部专家 | A2A是互操作接口，不提供预算/证据/持久编排；内部单队增加复杂度 | 确有异构外部Agent且认证、幂等、审计、预算可落地 |

## 1. 0号（默认）：受控战役小队

**一句话：** Lead只定方向/优先级/验收与对外上传下达；控制面+中控拉题、派题、排队、记账；主解用强工具循环做题；独立审计按风险触发；平台最终真相是 Accepted/checker，不是模型自述。

### 角色

- **Lead（主控/用户接口）**：接收用户命令、请示授权、转成策略决定、向用户汇报；负责最终验收裁决与唯一平台提交。**不做题、不执行、不拉题、不派题、不操作队列；不sleep/不轮询/不wait_agent。** 处理完就停，由中控请示或完成通知唤醒。
- **Controller + Console（控制面/中控）**：自动控制面负责确定性队列、预算、心跳、证据账本与门禁；Console负责拉题、建档、去重、排优先级、派题/brief、异常与证据对账。Console不抢平台写、不改verdict。Lead调`dispatch/complete/fail/ack-stop`会被拒绝。
- **Executor（主解，唯一执行角色）**：一个ticket一个新鲜上下文，强工具循环，按需用技能（不强制），短report，失败改法，不自行释放槽或提交。
- **Auditor（独立审计，按风险）**：本地验证/利用证明必须有独立审计；平台题以平台回执为准；可执行oracle优先于LLM评审。

### 默认控制机制

- 任务先按`task_class`隔离：`ctf`只做solve；`ctf-author`、`ctf-bench`、`standard`分开建账。
- 每个任务先定`judge_contract`：platform / local_verifier / local_exploit / unconfirmed_only；只有合同匹配的证据能进终态。
- 队列：默认soft126/hard128对齐当前Host `maxActiveSubagents=128`，最后2槽保留urgent；同task幂等、同claim去重；STARTED才安排Executor。
- 释放：runtime真实完成通知后由控制器/Console`complete/fail`；STOP只写stop_requested仍占槽，子代理真正停妥后`ack-stop`再promote；Lead不参与。
- 预算/健康：报告超时/STALLED/无新事实checkpoint/连续无进展停止/预算50/80/100%/同失败指纹两次改法；事件驱动，不忙等。
- 证据：`accepted`只来自平台`correct+ranked+receipt`；`unconfirmed`零分；`local_verified`/`local_exploit_proof`与Accepted分开；模型摘要不是原始证据。
- 可调风格：`--profile lean|balanced|sprint|deep|solo`只是0号内部的节奏，不是其他协作机制；任意阈值、`--style-hint`可覆盖。
- **目录卫生（所有主会话/子会话的义务）：** 不同题型放不同目录，按 `<work-root>/<category>/<challenge>/`（多场可加 `<contest>`）归属；脚本/证据/产物放所属题目录，临时文件仅放题内 `tmp/` 并及时清理；不混分类、不往仓库/工作区根丢 scratch、不删别人产物。详见[工作目录与题目录卫生](../../control-plane/docs/WORKSPACE-HYGIENE.md)。

实现与验证：[README](../../control-plane/README.md)、[架构设计](../../control-plane/docs/architecture.md)、[协作机制调研](../../control-plane/docs/协作机制调研_20261226.md)、[交付报告](../../control-plane/docs/DELIVERY_REPORT.md)。

## 2. 其他机制：只列计划，不默认做

### M1 独立多次尝试 + 可执行 Oracle 聚合

- **做法：** 同题/同候选进行N条相互独立尝试，保留原始证据；由题内checker/平台oracle选择，不由LLM多数票。
- **为何计划但不急：** More Agents/self-consistency能改善离散答案，但token随N增长，本质是测试时算力而非协作；CTF中多数开放利用没有可聚合的离散输出。
- **开始条件：** 先测单尝试vs N尝试在同题同预算下的真实解出率、延迟、token；需在`mechanisms.py`标记可用并加oracle结果验证。

### M2 Planner–Specialist 按需专家路由

- **做法：** 只在题面/停滞证据表明需要某领域专家时动态加载专项角色/工具（如pwn调试、Web认证、取证解析），不常驻所有角色。
- **证据：** D-CIPHER Planner–Executor在NYU CTF有温和增益；2026小样本结构增强提高一致性/降步数成本但最高解出不变；同预算研究报告架构主效应不显著。Skills当前不急于做。
- **开始条件：** 同质多步任务A/B；增益必须覆盖额外上下文、费用与角色管理成本；先不默认接skill。

### M3 持久工作者池 / 上下文复用

- **做法：** 保留少量常驻工作者接收同类后续ticket，复用工具会话/缓存；跨题上下文污染需用摘要/重置边界控制。
- **开始条件：** 测冷启动占比、跨题错误率、旧假设残留、内存；未证明前仍fresh Executor。

### M4 结构化辩论 / 同行评审

- **做法：** 仅可选实验：独立评审提出可执行反证/新测试；不允许无新证据的多数表决或替代flag oracle。
- **证据：** 辩论不一定优于self-consistency且更贵；AgentVerse发现正确Agent可能被错误同伴说服。
- **开始条件：** 新证据/新工具反馈的增量价值A/B；作为实验开关，不是默认。

### M5 分层小队 / 跨运行时联合（A2A）

- **做法：** 多主机/多组织场景把外部Agent作为specialist，由外层协调器管理合同、预算、证据与幂等。
- **证据：** A2A是互操作协议，不提供内部治理；单团队内部用增加认证/webhook/对账成本。
- **开始条件：** 真有外部/跨团队资源，先完成认证、授权、重放/幂等、审计对账。

## 3. 机制晋升流程

1. 在`control_plane/ctf_control_plane/mechanisms.py`为计划机制补实现与开关，但默认`available:false`；`init`拒绝不可用编号。
2. 加单元测试、失败fixture、同题/同模型/同总预算对照，指标含真实验收解出率、重复运行一致性、步骤、token/费用、wall time、人工介入、假阳性。
3. 通过评审才把状态改`available:true`并更新本表/`ctfctl mechanisms`；是否改变默认必须单独决定，**0号保持默认直到有更强证据**。
4. 任何机制都不绕过：平台写归Lead、执行归Executor、本地独立审计、证据账本、不忙等。

## 4. 研究参考

详见[协作机制调研报告](../../control-plane/docs/协作机制调研_20261226.md)及其中一手链接：Anthropic多Agent工程报告；MAST失败分类；Nature Machine Intelligence 2026多Agent对照；D-CIPHER、EnIGMA、CTF Second Look；LangGraph/OpenAI Agents SDK/Temporal等。结论：**控制/验证基础设施成熟，多角色本身不保证增益。**
