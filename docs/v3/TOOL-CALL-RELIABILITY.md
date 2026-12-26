# CTF-mode 工具调用可靠性层（v3 分支）

分支：`feat/tool-call-reliability`（从 `v2-tool-underlying-beta@d0ed2cd` 出发）

本切片只改 **CTF-mode 工具调用层**：让退出状态/失败类型/输出证据真实可读，让多行脚本通过受控脚本文件执行，并让 `bash` 的成功退出也显式可见。不改任务范围、不加 Controller/队列/心跳/预算/skill 机制。

## 1. 审计依据

- 本机严格复核（2026-12-26 23:38 快照）：CTF 核心 API `isError` 仅 30/3,511=0.85%，加 Shell 非零/超时后 144=4.10%，再计入 exit 正常/无标记却含 traceback、本地路径缺失、本地文件权限的输出线索共239=6.81%。
- 本机CTF Shell 2,939次中仅105次结果带退出码标记（其中98次非零）；大量成功调用没有`exit_code:0`，模型无法从结果字段判断是否真的0退出。20次输出含 Python traceback。
- 另一台电脑96会话复核同样发现：API异常0.94%，已知失败下界6.32%，基准人工语义非OK15.0%；长调用/脚本引号/环境是主要执行摩擦。
- 重复同参工具调用非轮询同结果在CTF本机为0、另一台为0.06%，因此本分支**不做缓存或“不要重复”提示**。

## 2. 本分支实现

### 2.1 统一工具结果契约 — `plugins/tool-reliability/result.mjs`

`makeToolResult()` 将进程结果归一为稳定字段：

- `ok` / `status` / `error_class`：区分成功、普通非零退出、信号终止、超时、外部取消、配置/启动错误；`transport_ok`只说明工具调用本身是否跑起来。
- `exit_code`、`signal`、`timed_out`、`duration_ms`、`execution_domain`分别保存，超时/信号不伪装成普通非零。
- `stdout`、`stderr`、`output_chars`、`output_truncated`、`spill_ref`保留输出与证据引用；文本预览超长时保留head+tail并明确标记，完整内容由runner落spill。当前`output_chars`是截断前stdout+stderr的UTF-16字符总数，`spill_ref`给出每流路径；逐流字节数/SHA-256是后续兼容扩展，不在本切片虚报。
- `diagnostics`只给高置信线索（Python traceback、缺依赖、缺本地路径/命令、本地FS权限），是后续统计L3的线索字段，不冒充已确认根因。
- 渲染文本对任何实际运行的数值退出码（**包括0**）追加 `[exit code: N]`；超时附 `[timed out after Nms]`；配置错误不附伪造退出码。

### 2.2 `wsl-bash` 加固 — `plugins/wsl-bash.mjs`

- 每次实际执行的命令无论0/非零都返回 `[exit code: N]`，便于模型/日志/统计辨认成功。缺发行版、启动失败等 `[config error]` 不冒充真实退出。
- 默认在 `bash -c` 包装中开启 `set -o pipefail`，使 `失败命令 | tail/head` 不因最后一个命令成功而吞掉失败。**不开启 `errexit`**：CTF大量探测依赖显式非零，自动中止会改变语义。
- 可通过 `config.pipefail: false` 关闭（例如某些故意让上游收SIGPIPE的管道）；无信号/无退出时保留信号信息。

### 2.3 `run_script` — 多语言受控脚本执行

新 host 工具 `run_script(language, code, args?, workdir?, stdin?, timeoutMs?, env?)`：

- 支持 `bash`、`python`、`powershell`。代码写入每次调用独立临时目录的脚本文件，再以 argv 方式交给解释器；模型代码**不作为 shell 字符串解析**，无需拼 `python -c`/heredoc/多层引号。
- Windows上 `bash`/`python` 使用显式WSL distro（默认kali-linux，不由WSL默认决定）；`powershell` 由Windows上的PowerShell 7（`pwsh`）执行，未安装时返回结构化`config_error`。非Windows主机使用本地解释器，便于测试与移植。
- `stdin`作为数据写入；`args`逐项argv传递；`env`只补充调用环境；`timeoutMs`按调用/配置取较小值；abort信号/超时终止子进程。
- 输出分stdout/stderr；超过限制时完整输出写持久spill文件并返回逐流路径引用；模型先看有界摘要，需要时再读取完整产物，不因截断丢证据。字符总数已返回；逐流字节数/hash尚未实现，列为后续字段。
- 返回结构与`ToolResult`一致，脚本临时文件在调用结束后清理；spill保留供复核。

### 2.4 Bundle接线

- `package.json`导出`./tool-reliability`，版本标记`1.3.0-tool-reliability.1`。
- `cordis.patch.yml`在`ctf` preset内加入`ctf-tool-reliability`行；不加入任何task/class/controller行为。
- 既有`ctf-wsl-bash`与`ctf-cli-full`保持原位置/职责。

## 3. 验收

```bash
# 在仓库根目录
node --test tests/tool-reliability/*.test.mjs
/path/to/windows/node.exe tests/wsl-bash.selftest.mjs
```

必须覆盖：

1. exit0/nonzero/signal/timeout/config_error五类结果；exit0也带`[exit code: 0]`；配置错误无退出码。
2. Python traceback/缺依赖/缺路径/本地FS权限诊断线索；不能把目标返回的认证失败文本误当本地文件权限。
3. `run_script`真实Linux bash/python端到端：多行、参数、中文路径、stdin、非零退出、超时、spill；超时/取消/信号不误报成功（外部取消且provider未给真实exit/signal时状态为`cancelled`、`ok:false`）。
4. `wsl-bash`默认pipefail保留在包装命令内、可关闭、不引入errexit；旧distro/缺distro/cwd行为不回归。
5. 包export与cordis行属于`ctf` preset；不会重复注册/覆盖已有全局bash。

## 4. 不在本切片

- 不实现任务分类/“纯解题”、不调整skill、不分析或改Controller/多代理队列/心跳/预算/止损。
- 不替换DSH内置`read/write/edit/web_fetch`内核工具（它们由DSH发行版提供）；相关版本化编辑、Web fallback、路径校验方案保留在审计v4作为后续可独立集成的工具包/宿主改造项。
- 不做重复调用缓存、不因输出多自动禁止长命令。长任务异步job协议可在此`run_script`结果契约上继续扩展。

## 5. 后续可沿用同一契约的切片

1. `job_*`/长输出游标：复用`ToolResult`的exit/signal/spill字段，run_script先提供脚本执行与完整证据。
2. DSH内置文件工具：版本token、old_string多处命中片段；Web：网络子码、允许域redirect/PDF提取。
3. 以真实失败fixture做回归：本机样本里多行脚本、中文路径、缺模块、文件占用、pipe吞错、exit0 traceback。

## 6. 2026-12-27 验收记录

- Linux（WSL kali，`/usr/bin/node`）：`tests 82 / pass 81 / fail 0 / skipped 1`（跳过为可选PowerShell本机Linux无pwsh）。
- Windows Node v24.14.0：`tests 82 / pass 80 / fail 0 / skipped 2`（跳过为可选PowerShell探针在并发套件下未命中，以及仅POSIX的SIGTERM用例）；单独运行 `--test-name-pattern='e2e: powershell'` 通过（pass 1 / fail 0）。
- `tests/wsl-bash.selftest.mjs`（Windows Node，真实WSL语义另由agent端到端复核）：**23 passed / 0 failed**。
- `git diff --check` 通过；独立审查发现的高阻断“外部取消/硬停被误报ok”已修复为`cancelled`并补6项取消/优先级测试；超时丢partial输出、无退出伪exit0、远端权限/命令文本误判、可预测spill目录均已修复并加回归测试。
- 既有`cli-beta`套件在本机无`D:\CTF`工具链环境存在3项已知环境失败（两项stdin探针、一项efind PowerShell脚本路径），另有计时用例冷启动偶发；单独复跑计时通过；与本分支新增文件无关。
