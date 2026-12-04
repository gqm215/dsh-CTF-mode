# V2 工具底层化基线 — 规格（v2-tool-underlying-base）

状态：implemented（2026-12-05）· 分支：`v2-tool-underlying-base` · 上游：`core` 1.1.1（`bad58f2`）

本文是 2.x 底座的规格与实施记录。实现/部署说明见 [CLI-LAYER.md](CLI-LAYER.md)。

## 0. 实施状态

| 切片 | 状态 |
|---|---|
| S1 seam + manifest + objdump/strings/tshark | 完成 |
| S2 33 个 WSL 声明 + builder + PATH 探测 | 完成（33 个真实启动） |
| S3 7 个 Windows 工具（direct exec） | 完成（6 个真实启动，idat/efind 未自动探测） |
| S4 broker（stdio 帧/取消/超时/并发/回退） | 完成 |
| S5 注册代价与调用开销度量 | 完成（[REGISTRATION-COST.md](REGISTRATION-COST.md)） |
| S6 bundle 行 + profile 文档 + 测试 | 完成（本机 profile 行未部署） |
| live DSH 挂载验证 | 完成（dev bundle 2 工具，已移除）；全量/scope ctf 待做 |

本文是 2.x 底座的第一份可评审规格。它只定义“工具怎么声明、怎么执行、怎么挂载、怎么量”，
不定义披露策略（那是 `v2-tool-gradual-disclosure-beta` / `v2-key-tool-mount-beta` 的事）。

## 1. 目标与非目标

**目标**

- 把 CTF toolchain 的 CLI 工具做成 host 层的一等工具，和 `bash` 同一可见性/生命周期。
- 执行路径里**模型文本永不进入 shell 解析**：`wsl.exe -e /usr/bin/env <binary> <argv...>`。
- 一个插件行 + 一份声明清单；35+ 个工具可声明、可开关、可测。
- 提供 broker（每 root 会话树一个）作为可选加速，失败回退到一次性直执行。
- 给出注册代价的五项实测数据，作为 beta 对比的基线。

**非目标**

- 不做渐进披露/工具检索（beta）。
- 不接管 GUI（IDA/x64dbg/Burp）与 MCP（MCP 已有自己的传输）。
- 不改 core 1.x 的行为；2.x 只在 `v2-*` 分支。

## 2. 已定决策

| # | 决策 | 值 |
|---|---|---|
| D1 | 工具范围 | B：toolchain CLI + 审计用到的系统 CLI ≈40 声明（36 当前可用，4 声明待装） |
| D2 | 注册形态 | 1 个 host 插件行 + 1 份清单（每工具一条声明 + 少量 builder 代码） |
| D3 | 默认开关 | 全开；config 支持按工具/类别关 |
| D4 | 挂载层级 | bundle 侧只对 CTF 会话可见；本机 profile 侧 host 全局（两层，profile 关掉 bundle 行） |
| D5 | 零 shell | 默认 `direct`；每工具可 `fixed-shell`（常量脚本，模型文本仍只走 argv），逐工具实测 |
| D6 | 注册代价 | 五项全测：`t_register(N)`、schema 体积、`t_schemas(N)`、首轮 prompt token、`t_call` |
| D7 | broker | 每 root 树一个，stdio 帧协议，`direct` 回退，先试 `ctx.subprocess.spawn` pipe |
| D8 | Windows | 直接 spawn registry 的 `exec`，不走 `.cmd`/`.bat` |
| D9 | 路径 | 只翻译声明为 `pathFields` 的参数；`extraArgs`/`argv` 原样 |
| D10 | 工具名 | toolchain 规范名（`radare2`、`volatility3`、`pari-gp`），别名按需 |
| D11 | 验收 | `FatalFlaw` + `QualityInspection` + `mqx-broker`；先出数据，不设硬百分比 |

## 3. 工具清单（40 声明）

**纳入规则**

1. WSL `~/CTF_Lab/Toolchain/bin` 的入口（去掉运行时/元工具）。
2. Windows `registry.json` 的 `kind: cli`（去掉 `python` 运行时）。
3. 审计实际用到、但不在 shim 里的系统 CLI（`objdump`/`readelf`/`strings`/`nm`/`openssl`/`sqlite3`/`7z`/`capinfos`/`gcc`/`ROPgadget`/`java`）。
4. 缺失工具仍然声明，`probe` 失败时调用返回明确错误，不阻塞注册。

**排除**（附理由）

| 排除项 | 理由 |
|---|---|
| `python3`、`docker` | 运行时/非 CTF 工具 |
| `ctf-py`、`angr-py` | Python 环境入口，不是 CLI 工具；用 bash 调 |
| `ctf-doctor`、`ctf-doctor-all` | 诊断元工具，不属于解题工具面 |
| Windows `tshark` | 与 WSL `tshark` 同名重复；pcap 统一走 WSL |
| Windows `7z` | 未安装；WSL `7z` 已覆盖 |
| GUI/MCP | 不在 CLI 层 |

**WSL（33）**

| # | 工具 | 状态 | launcher | 结构化字段（builder 输入） |
|---|---|---|---|---|
| 1 | gdb | ok | direct | program, commands[], programArgs[], env |
| 2 | gdb-multiarch | ok | direct | 同 gdb |
| 3 | radare2 | ok | direct | file, commands[], analyze |
| 4 | rabin2 | ok | direct | file, mode, extraArgs |
| 5 | objdump | ok | direct | file, mode, section, extraArgs |
| 6 | readelf | ok | direct | file, mode(-h/-S/-s/-r/-d/-l) |
| 7 | strings | ok | direct | file, minLength, offset |
| 8 | nm | ok | direct | file, dynamic, definedOnly |
| 9 | ghidra-headless | ok | direct | projectDir, projectName, importFile, postScript, scriptPath, deleteProject |
| 10 | ROPgadget | ok | direct | binary, extraArgs |
| 11 | qemu-user | ok | direct | arch, binary, args[] |
| 12 | checksec | **missing** | direct | binary |
| 13 | openssl | ok | direct | command, args[] |
| 14 | pari-gp | ok | direct | expr, script, stack |
| 15 | gcc | ok | direct | source, output, flags[] |
| 16 | java | ok | direct | jar, classpath, mainClass, args[] |
| 17 | tshark | ok | direct | pcap, displayFilter, captureFilter, fields[], limit, stats |
| 18 | capinfos | ok | direct | pcap |
| 19 | binwalk | ok | direct | file, extract, grep |
| 20 | exiftool | ok | direct | file, tags[], json |
| 21 | foremost | ok | direct | file, outputDir, types |
| 22 | sleuthkit | ok | direct | command, image, inode, offset |
| 23 | volatility3 | ok | direct | plugin, image, args[] |
| 24 | 7z | ok | direct | action, archive, files[], outputDir |
| 25 | sqlite3 | ok | direct | database, sql |
| 26 | steghide | ok | direct | action, file, passphrase, output |
| 27 | stegseek | ok | direct | file, wordlist, output |
| 28 | zsteg | ok | direct | file, bits, all |
| 29 | hashcat | ok | direct | hashFile, hashMode, wordlist, rules, show |
| 30 | john | ok | direct | hashFile, format, wordlist, rules, show |
| 31 | cuobjdump | **missing** | direct | file |
| 32 | nvdisasm | **missing** | direct | file |
| 33 | ptxas | **missing** | direct | source, output |

**Windows（7）**

| # | 工具 | 状态 | launcher | 结构化字段 |
|---|---|---|---|---|
| 34 | idat | ok | direct | binary, script, batch |
| 35 | jadx | ok | direct/custom | apk, outputDir, extraArgs |
| 36 | adb | ok | direct | command, args[] |
| 37 | vmrun | ok | direct | command, vmx, extraArgs |
| 38 | es | ok | direct | query |
| 39 | efind | ok | direct | query |
| 40 | cdb | ok | direct | command |

当前 36/40 可用；`checksec`、`cuobjdump`、`nvdisasm`、`ptxas` 声明但探测失败时返回
`env: ... No such file or directory`（可据此判断未安装）。

## 4. 架构

```
plugins/cli-layer/
  index.mjs        # 插件入口：读 config、编译清单、注册、懒启动 broker
  manifest.mjs     # 40 条声明（纯数据 + builder 引用）
  builders/        # 少量特殊 builder（gdb/r2/binutils/tshark/ghidra/john/hashcat/7z）
  exec.mjs         # transport seam: run(argv, {side, cwd, env, timeoutMs, signal})
  broker/
    client.mjs     # 帧协议、请求表、取消、回退
    broker.py      # WSL 常驻：fork/exec、进程组、输出帧
  probe.mjs        # 可用性探测（command -v / registry exec 存在）
  schema.mjs       # 声明 → JSON Schema
```

### 4.1 声明形状

```js
{
  name: 'tshark',
  side: 'wsl',
  binary: 'tshark',
  launcher: 'direct',        // direct | fixed-shell
  params: { /* JSON Schema properties */ },
  defaults: { timeoutMs: 300000, maxOutputBytes: 131072 },
  pathFields: ['pcap'],
  build: 'tshark',           // builders/ 中的纯函数名
  category: ['forensic', 'misc'],
  enabled: true,
}
```

`build(args, spec) -> string[]` 是纯函数：只做固定映射，不拼 shell。所有工具统一追加
`extraArgs`；`argv` 非空时完整覆盖 `build` 结果（逃生口，能力上限不设限）。

### 4.2 执行 seam

```js
run({ side, argv, cwd, env, timeoutMs, signal })
```

- WSL direct：`wsl.exe --cd <posix-cwd> -e /usr/bin/env [K=V...] <binary> <argv...>`
- Windows direct：`ctx.subprocess.spawn({ argv: [exec, ...argv], cwd })`；无 shell。
- fixed-shell：`wsl.exe --cd <posix-cwd> -e /bin/sh <常量脚本> <argv...>`；脚本内容固定，
  模型文本只作为 argv。实测所有 WSL 工具 direct 均可运行，没有工具需要通用 fixed-shell；
  `efind` 的 PowerShell 启动器作为 fixed launcher 在 builder 内实现。
- 输出：stdout/stderr 合并、按 `maxOutputBytes` 截断、非零附 `[exit code: N]`、超时附
  `[timed out after Xms]`。
- 取消：`AbortSignal` → 杀进程组（broker 路径）；direct 路径 abort 子进程。

### 4.3 路径与 env

- WSL：`D:\x` → `/mnt/d/x`；只对 `pathFields` 声明的参数做翻译。
- `~`：`pathFields` 内以 `~` 开头的值，先解析 `$HOME`（一次缓存）。
- Windows：路径原样；`workdir` 用原生路径。
- `env`：仅 gdb/john 等需要 `LD_LIBRARY_PATH` 的工具开放；键名校验，值走 argv/env。

### 4.4 注册与开关

- 一个插件行；config：

```yaml
- id: cli-layer
  name: ./cli-layer/index.mjs
  config:
    defaultEnabled: true
    disable: []            # 工具名
    disableCategories: []  # category
    overrides: {}          # { tshark: { timeoutMs: 600000 } }
    broker: auto           # auto | off | on
    maxOutputBytes: 65536
```

- 同名已注册 → 跳过（不覆盖），日志记录。
- `scope: ctf` 时给每个注册加 `when: (ctx) => agentPreset(ctx) === 'ctf'`，让 bundle 行只对
  CTF 会话可见；本机 profile 行不设条件，全 preset 可见。
- 两层去重：本机 profile patch 用 `- id: ctf-cli-layer; disabled: true` 关掉 bundle 行，
  和 1.1 的 bash 双层模式一致。

## 5. broker

- **粒度**：每 root 会话树一个（root + 全部子代理共享）；从 `exec.agent.session.header` 沿
  `parentSession` 找 root，找不到退化为 host 全局单例。
- **启动**：首次 CLI 工具调用懒启动；`wsl.exe -e /usr/bin/env python3 <broker.py>`，
  stdio 三管道。实现使用 `node:child_process` 的原始 pipe，并在插件 unload 时
  `dispose()` 终止；`ctx.subprocess.spawn` 的 pipe 模式留待 live 验证后再考虑切换。
- **协议**：`[u32 big-endian len][UTF-8 JSON]`。
  - 请求：`{v:1,id,op:"exec",binary,argv[],cwd,env{},timeoutMs}`
  - 响应：`{id,op:"stdout"|"stderr",data(base64)}` / `{id,op:"exit",code}` / `{id,op:"error",message}`
  - 取消：`{id,op:"cancel"}`
- **隔离**：每请求独立子进程 + 独立进程组；broker 从不 `chdir`；cwd/env 随请求。
- **限制**：并发上限 8；每请求输出 cap；取消先 SIGTERM 再 SIGKILL。
- **回退**：broker 不可用/超时/崩溃 → 本次调用走 direct；后台重启；不改变工具语义。
- **安全**：纯 stdio，不监听端口；以当前用户运行。

## 6. 注册代价度量

新增 `tools/cli-layer-bench.mjs`，输出 `docs/v2/REGISTRATION-COST.md`：

| 指标 | 方法 |
|---|---|
| `t_register(N)` | 合成 N 个定义，测 `apply`/register 的总耗时；N=1/10/40/100/200 |
| schema 体积 | 每个工具的 `JSON.stringify(definition)` 字符数；token 估算按字符/3.5 |
| `t_schemas(N)` | 用 `ctx.tools.schemas()`（或等价投影）测 N 个定义的投影耗时 |
| 首轮 prompt token | 同一 prompt，N=0 vs N=40/200 的实际 usage 增量 |
| `t_call` | `true` 空命令 30 次：direct vs broker，取中位数 |

先出数据，不在设计期设阈值；数据决定默认开关（D3）是否需要调整。

## 7. 验收

- 单元：builder argv 快照、pathFields 翻译、escape hatch、probe、帧协议、取消。
- 集成：40 个工具各一次 `--help`/`--version`（缺失工具验证明确错误）；gdb `/bin/true`；
  tshark 小 pcap；objdump/readelf/strings 一个真实 ELF；ghidra `-help`。
- 真实验收：3 题（`FatalFlaw`、`QualityInspection`、`mqx-broker`），对比 1.x 同题：
  wrapped 调用失败率、墙钟、`t_register`、schema token、`t_call`。
- 回归：`bash`/`pwsh` 不受影响；子代理继承；bundle/profile 双层开关。

## 8. 风险与回滚

| 风险 | 处理 |
|---|---|
| 40 个 schema 的 token 成本 | 第 6 节实测；config 可按工具关 |
| broker 单点故障 | direct 回退 + 后台重启；每 root 树隔离 |
| Windows `.cmd` 解析 | 直接 spawn registry `exec`；jadx 用 java 主类 |
| 缺失工具（5 个） | 声明 + probe，调用返回明确错误 |
| 工具名冲突 | 注册前 `ctx.tools.get(name)` 判重跳过 |
| `ctx.subprocess` pipe 不可行 | 退回裸 `child_process` + disposer |

回滚：删插件目录 + 还原 profile/bundle patch + 重启；分支级回滚到 `bad58f2`。

## 9. 实施切片

| 切片 | 内容 | 完成标志 |
|---|---|---|
| S1 | seam + manifest + builder + 3 工具（objdump/strings/tshark）+ 单测 | `node --test` 绿；3 个真实调用 OK |
| S2 | 40 个 WSL 声明 + builders + probe | 35 个 `--help`；5 个 missing 错误清晰 |
| S3 | Windows 7 个（direct exec） | idat/jadx/adb/es/efind 真实调用 OK |
| S4 | broker（client + broker.py + 回退/取消/并发测试） | 500 次 no-op 基准；kill broker 后回退成功 |
| S5 | 度量 harness + 报告 | 五项数据；3 题 A/B |
| S6 | bundle/profile 双层 + 文档 + tag | 队友装 bundle 得 CTF 会话工具；本机全 preset |

## 10. 待核实（实现后）

- `scope: ctf` 的 `when` 依赖 `activation.agent.session.header.agentPreset`；会话 header 中
  已确认该字段，tool activation 上下文中的可达性待 live 验证（失败则退回 preset 内嵌行）。
- `ctx.subprocess.spawn` 的 pipe 模式仍未在 live DSH 验证；当前 broker 用 `child_process`，
  插件 unload 时 `dispose()` 清理。
- jadx 已解决：JBR `java -cp jadx-1.5.5-all.jar jadx.cli.JadxCLI`，不经过 `.bat`。
- 顶层 patch 按 id 关嵌套行的问题已绕开：bundle 的 CLI 行是 host 层 + `scope: ctf`。
