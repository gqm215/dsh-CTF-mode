# CLI-BETA — 四层契约的测试版实现

状态：测试版（2026-12-05）· 分支 `v2-tool-underlying-beta` · 基于 `v2-tool-underlying-base`
代码：`plugins/cli-beta/` · 测试：`tests/cli-beta/`（26 个）· 未合入 base、未打 tag

## 0. 这一版想证明什么

不证明“工具越多越好”，只证明四件事：

1. **调用契约**：模型给的参数只变成 argv；launcher 可以是 direct / fixed-pwsh / fixed-sh / python，模型文本永远不进 shell 命令串。
2. **执行契约**：sandbox 与 launcher 正交；该 confinement 的时候 confinement，不该的时候明确跳过/关闭，失败要可见。
3. **结果契约**：返回 `summary / facts / raw / artifact`，把能确定性解析的东西从模型手里拿走。
4. **时间不倒退**：同题对比旧 `pwsh → wsl → bash` 与新的 direct / fixed-pwsh，慢了就是错。

## 1. 结构

```
plugins/cli-beta/
  launcher.mjs    # direct | fixed-pwsh | fixed-sh | python -> host argv
  exec.mjs        # sandboxPolicy.resolve + sandbox.confine + spawn + timeout
  result.mjs      # summary/facts/raw/artifact; tshark/objdump/efind extractors
  spec.mjs        # objdump(direct WSL), tshark(direct WSL), efind(fixed-pwsh)
  definition.mjs  # ToolDefinition + output schema + render
  index.mjs       # host 行注册
  probe/          # argv_echo.{py,sh,ps1}
```

## 2. 三个工具，三种 launcher

| 工具 | launcher | 验证点 |
|---|---|---|
| objdump | direct WSL | 参数保真、facts(format/sections)、时间 |
| tshark | direct WSL | 高熵参数、facts(fields)、raw |
| efind | fixed-pwsh | PowerShell 作为**固定启动器**合法；模型文本只进 argv |

## 3. 严格测试（26 个，全过）

```bash
node --test --test-concurrency=1 "tests/cli-beta/*.test.mjs"
```

| 组 | 内容 |
|---|---|
| 参数保真 | 12 个对抗 payload（空格、`&&`、`;`、`$HOME`、反引号、`* ?`、双/单引号、中文、换行、`; rm -rf /`）× 4 种 launcher（direct WSL / fixed-sh / python / fixed-pwsh）→ 实测程序收到的 argv 与输入完全一致 |
| launcher | 5 个 argv 断言（direct WSL/Windows、fixed-pwsh、fixed-sh、python、env 注入） |
| sandbox | confine 被调用并替换 argv；`danger-full-access` 跳过；`sandbox: off` 不 resolve/confine；confine 失败会出现在 `sandboxError`，不静默 |
| 结果契约 | tshark fields→rows、objdump format/sections、efind `results/count/ghosts`、summary/exit/timeout |
| 真实工具 | objdump `/bin/true`、tshark `-v`、efind `ida.exe` |
| 时间 | 旧 `pwsh -Command "wsl -e bash -lc true"` vs 新 direct；旧 `pwsh -Command "& script"` vs 新 fixed-pwsh |

### 时间实测（本机，Windows 11 + WSL2）

| 路径 | 中位 | 说明 |
|---|---:|---|
| 旧 pwsh → wsl → bash | **906 ms** | 三层：PowerShell + wsl + bash |
| 新 direct WSL | **191 ms** | 只付 wsl 互操作；约 4.7× |
| 旧 pwsh `-Command` | 593 ms | PowerShell 启动 + 命令解析 |
| 新 fixed-pwsh `-File` | 618 ms | 去掉了 command 解析，但 PowerShell 启动仍在；**实测无收益，未变慢** |

结论：**direct 是实打实的时间收益；fixed-pwsh 只是“把 PowerShell 当固定启动器”的合法路径，不承诺更快**。测试里的 10% 容差是防噪声，不是给回归找借口。

## 4. live 测试发现的两个真问题

### 4.1 sandbox 与 WSL/named pipe 不兼容

第一次 dev bundle（`sandbox: auto`）在子会话里三工具全失败：

- objdump/tshark：`Wsl/Service/E_ACCESSDENIED`；
- efind：`Access to the path '\\.\pipe\LOCAL\dotnet_...' is denied`；
- 结果里 `SANDBOX partial`。

原因是 `sandboxPolicy.resolve({agent})` 在该子会话返回了受限模式，`confine` 包了 argv，而 WSL 服务和 Everything 的命名管道在受限模式下不可用。内置 `pwsh` 工具在 confined 模式下也有同样的“不能开命名管道”限制，所以这不是 CLI 层独有，而是**受限模式与这类工具的固有不兼容**。

当前处理：

- `danger-full-access` → 跳过 confine（和内置 shell 一致）；
- `sandbox: off` → 显式关闭（测试用）；
- 受限模式 → 仍然 confine，失败会显示 `SANDBOX partial`/`SANDBOX-ERROR` + 原始错误。

**结论：这类 WSL/named-pipe 工具只能在 `danger-full-access` 下使用，或显式 `sandbox: off`。** 后续应把“受限模式下拒绝 WSL”做成明确错误，而不是让 WSL 自己报 `E_ACCESSDENIED`。

### 4.2 efind facts 解析错（已修）

第一次 live 成功跑通时，efind 的 body 是 `{count:1, ghosts:1, results:[...]}`，但 facts 是 `{count:0, items:[]}`——解析器找的是 `items`，脚本给的是 `results`。已修：

```js
const items = parsed.results ?? parsed.items ?? []
const count = parsed.count ?? items.length
const ghosts = parsed.ghosts ?? 0
```

修复后 live 结果：`summary=1 live results (1 ghosts)`，`facts.count=1`，`items[0].path=...\ida.exe`。

这个 bug 是“结果契约”这一层存在的直接证据：不解析，模型就会把 body 里的 1 读成 0。

## 5. live 验证

dev bundle（host 行，`sandbox: 'off'`，只挂 `plugins/cli-beta`）装入 desktop profile，子会话通过**工具接口**调用：

| 工具 | summary | facts | artifact |
|---|---|---|---|
| objdump | `elf64-x86-64: 30 sections` | format + 30 sections | 有 |
| tshark | `TShark (Wireshark) 4.6.4. (1387 chars)` | 无（-v 不产生 facts） | 有 |
| efind | `1 live results (1 ghosts)` | count=1, ghosts=1, item path | 有 |

无 SANDBOX/SANDBOX-ERROR（因为 `sandbox: off`）；dev bundle 已移除，profile `package.json` 已恢复。

## 6. 还没解决

- 200 工具的上下文/选择：这是 disclosure 层，不在这个 beta。
- facts 是逐工具定制的，不是通用能力；`tshark -v` 这类没有 facts 是正常的。
- 受限模式下的 WSL/pipe 工具需要明确的“不支持”错误与策略，而不是依赖后端报错。
- fixed-pwsh 没有时间收益；如果某个工具用 fixed-pwsh 只是为了“合法地用 PowerShell”，可以接受，但不能把它当性能优化。

## 7. 复现

```bash
node --test --test-concurrency=1 "tests/cli-beta/*.test.mjs"
```

dev bundle 挂载方式见 `docs/v2/CLI-BETA-DEV.md`（本地临时目录 + `plugin_manager install_bundle`，验证后移除）。
