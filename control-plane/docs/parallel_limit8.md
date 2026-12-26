# 并发上限：从默认 8 调到 128，以及为什么仍需预约释放

## 1. 最新状态（2026-12-26 21:56，已实际修改并验证）

用户要求多开后，查明这不是不可配置的硬限制。运行层 `cordis_inspect` 显示的 Host Config 为：

- 插件：`@deepseek-ai/dsh-subagent`，Loader patch id：`subagent`
- 配置项：`maxActiveSubagents`
- 类型：正整数，默认 **8**，范围 `1 .. 9007199254740991`
- 语义：每个 subagent tree 的 live/materializing children；它是树内共享容量，根 parent 不占槽（与旧报告“总量8”一致但更准确说是一棵树）。
- `maxDepth`（默认1）是**递归深度**，与并发数无关，不要混用。

**已做的修改：** 在 `C:\Users\Geqim\.dsh\profiles\desktop\cordis.patch.yml` 末尾加入：

```yaml
- id: subagent
  name: "@deepseek-ai/dsh-subagent"
  config:
    maxActiveSubagents: 128
```

- 备份：`cordis.patch.yml.bak-subagents-20261226-215622`
- 修改后运行层已实时生效：本轮 system reminder 已显示 **The concurrency limit of all the subagents is 128**；无需猜配。
- 本项目的 `ctfctl` 默认也已从 soft6/hard8 改成 **soft126/hard128**（`--soft-limit/--hard-limit`可覆盖），不会再在8处人为排队。
- `deep`档12/16、`solo`档2/4是主动降并发策略，**不是全局限制**；默认`balanced`和`lean/sprint`放宽到126/128。

### 还能不能更大/真正“无限”？

- 不能设 `infinity` 或 0；必须是正整数。`null` 表示未覆盖，不是无限，运行时仍回退默认/上层设置。
- 目前128是8的16倍，普通比赛同时开几十个已足够。若确实需要更大，可直接改这个整数；比如512/1024也可以写进同一配置。
- 不建议设到理论最大值9007199254740991，等同于取消保护，可能一次性发起海量模型调用、配额/费用/本地资源瞬间失控；128/256/512是可操作范围，按实际配额选。
- 这是Host层设置，不是CTF preset；只改 `dsh-ctf-mode` 的prompt改不了它。

## 2. 为什么放宽到128后仍保留预约/回收协议

放宽的是**上限**，不是建议“把所有任务都一次性开满”。仍需队列有两个理由：

1. **突发/重复派单保护。** 一次误循环可能连续开几百个child；即便128也会撞。预约让控制面带预算/claim去重，只打开真正有价值的任务。
2. **释放准确性。** DSH的完成通知可能晚于子代理最后一次report；如果Executor report完就自认为释放，或tick一发STOP就放槽，账上active可能低于实际runtime children，哪怕上限128也会累积撞限。因此仍以runtime真实settled为准。

### 正确的槽位生命周期（已实现）

```
ctfctl dispatch ── STARTED/QUEUED ──▶ STARTED 才真正 subagent
       ▲                                        │
       │                                        │ runtime completion notice
       └── complete / fail (controller/Console) ◀──────┘
            释放槽，promote 下一个 QUEUED
```

- `STARTED` 才启动；`QUEUED`/`DUPLICATE_CLAIM` 不启动。
- `complete/fail/ack-stop` 仅控制面/Console在**真实运行完成通知**后记账释放；Executor只 `report`并结束回合，不能自complete抢先放槽。
- `tick` 发 `STOP_BUDGET_EXHAUSTED`/`STOP_NO_PROGRESS` 时只写 `stop_requested`，attempt仍 `active`占槽；真正interrupt child、拿completion notice后才 `ctfctl ack-stop`，随后promote。
- `dispatch` 仍幂等对待同task，重复claim_key拒绝重复派单，避免放宽后反而放大重复劳动。

### 想完全不用队列、直接多开时

可以设 `ctfctl init --soft-limit <N> --hard-limit <N>`，甚至 hard 接近128；控制面就不会因软限额阻碍。但这只是**去掉人为排队阈值**，仍需每个实际child最终有完成通知才能释放真实槽。想真正跳过控制面直接开，那只能靠 Host maxActiveSubagents 数值；一旦超过仍会收到 runtime `ACTIVATION_LIMIT_REACHED`，且没有账本去重/预算。本项目的默认推荐是“上限放开到128 + 保留轻量预约与去重”，不是继续卡8。

## 3. 无宿主wrapper时的操作要点

- 只有控制面/Console进行拉题后的`dispatch`；Lead不拉题、不派题。
- `STARTED` → 由控制面/中控发起对应fresh `subagent`；`QUEUED` → 留队等已有child结束，不启动。
- 收到child最终答复/完成通知 → 控制面/Console `complete`或`fail`，若有`promoted`再安排下一单；Lead不操作这些。
- 收到`STOP_*` → 真正中断/等待child停下 → `ack-stop` → 再启动返回的下一单。
- 若看到`ACTIVATION_LIMIT_REACHED`，说明仍有绕过控制面的裸`subagent`或真实活跃>Host128；应先看`ctfctl status`/运行层活跃数，不要继续重试。

彻底自动化仍是下一步薄Host插件：把裸`subagent`包装为唯一`dispatch_task`，在调用前预约、完成通知自动释放、STOP自动interrupt+ack。当前超128后仍可能出现无账本的runtime错误；Host配置与预约层一起才最稳。

## 4. 附：历史问题为何出现

96会话复核中的12次`ACTIVATION_LIMIT_REACHED`都发生在默认Host上限8时。当时只加prompt提醒而没有控制面预约，所以continue spawn必然报错。现在两层都改了：
- Host maxActiveSubagents 8→128，瓶颈解除；
- `ctfctl`默认126/128、真实释放/ack-stop、幂等与去重，不再是人为8的卡口。
