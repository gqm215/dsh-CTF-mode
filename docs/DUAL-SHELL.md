# 双 Shell：WSL `bash` + Windows `pwsh`

> 1.2.1 · 2026-12-05 · Windows 11 + WSL（Kali 默认，Ubuntu-26.04/22.04 可选）
>
> 本机采用 profile 全局行持有；bundle 行随包分发给队友。已验证结论见 §5；它是**行为正确性**，
> 不是不可绕过的硬约束。

## 1. 背景

2026-12-02 的 CTF 基准审计（19 会话、1,847 次工具调用）暴露的是环境问题：命令类工具只有
`pwsh`，Linux 命令必须写成 `pwsh → wsl -e bash -lc "…"`，两层解析。

- WSL 包装调用 462 次，非 OK 147 次（31.8%）；
- “`bash -lc` + 内联 `python -c`/heredoc/转义引号”的 80 次失败率 46.2%；
- 典型错误：`unexpected EOF while looking for matching '`、`ParserError`、cwd 漂移。

目标：让 `bash` 和 `pwsh` 作为两个原生工具并存，每条命令只被一个解释器解析，并且全局生效。

## 2. 为什么不能直接开内置 bash

DSH 里 `dsh-tool-bash` 依赖唯一的 `ctx.shell` 执行器；Windows 上这个执行器是 PowerShell。
直接启用内置 `tool-bash` 只会注册一个“名为 bash、实际由 PowerShell 解析”的假工具；反过来把
全局 shell 换成 bash，`pwsh` 工具又会失效。

## 3. 方案（1.2.1）

`plugins/wsl-bash.mjs` 用 `ctx.subprocess.spawn` 直接启动：

```
wsl.exe -d <distro> -e bash -c <command>
```

- **发行版显式**：默认 `kali-linux`（config `defaultDistro`），每次调用可用参数 `distro` 选
  `Ubuntu-26.04`/`Ubuntu-22.04`；**从不回退到 WSL 默认发行版**；配置错误（坏 distro/无 launcher/spawn 失败）返回 `[config error] <message>`，不执行命令、不带 exit code。
- **缺失即报错**：`wsl -l -q` 列已安装（`distroPreference` 只作为默认值的候选顺序），名字不在
  列表里就直接返回错误并列出已安装的，不执行命令。
- **命令只经 bash**：没有 PowerShell 套壳；interop 保持开启，不做过滤/拦截。
- **工具名只有 `bash`/`pwsh`**：`kali`/`windows` 不注册。两个工具是**方言**，不是域。
- 路径：session cwd 的 `D:\` ↔ `/mnt/` 自动翻译；`workdir` 支持 `D:\...`、`/mnt/...`、
  `/home/...`（用 `cd` 进入）；PATH 前置 `$HOME/CTF_Lab/Toolchain/bin`。
- 结果：合并 stdout/stderr、`[exit code: N]`、超时、输出 cap。

bundle 行 id 是 `ctf-wsl-bash`，配置项：
`timeoutMs`、`maxOutputBytes`、`pathPrefix`、`wslExe`、`defaultDistro`、`distroPreference`。

## 4. 两种部署位

| 部署位 | 行 id | 谁需要 | 说明 |
|---|---|---|---|
| bundle（默认） | `ctf-wsl-bash` | 所有安装本模式的人 | 随包 host 行，零配置 |
| profile（操作者） | `wsl-bash` | 想让本机全局都有的人 | 复制插件到 profile，所有预设可见 |

两层同时存在时，用 profile patch 指定 holder：

```yaml
- id: ctf-wsl-bash
  disabled: true

- insert:
    - id: wsl-bash
      name: ./wsl-bash.mjs
      config:
        timeoutMs: 120000
        defaultDistro: kali-linux
        distroPreference: [kali-linux, Ubuntu-26.04, Ubuntu-22.04]
        maxOutputBytes: 64000
```

## 5. 验证（2026-12-05，fresh agents）

两个独立 Agent（无 Lead 上下文、只读、原始工具调用）分别验证：

| 需求 | 结果 | 原始证据（摘要） |
|---|---|---|
| R1 `bash` 存在，默认 Kali | PASS | `distro=kali-linux`、`Kali GNU/Linux 2026.1`、`bash 5.3.9` |
| R2 显式 `distro`，不回退 | PASS | `Ubuntu-26.04` → 26.04；`Ubuntu-22.04` → 22.04；`NoSuchDistro` → 报错列已安装，命令体不执行 |
| R3 原生 bash，无 PowerShell 套壳 | PASS | `/proc/$$/comm`=`bash`；ancestry 无 powershell.exe |
| R4 原生 Windows PowerShell 7 | PASS | `pwsh` 7.7.0、`PSEdition=Core`、`Windows_NT` |
| R5 无过滤/拦截 | PASS | bash 里 `command -v pwsh` 可见；pwsh 里 `Get-Command wsl` 可见 |

- 混合任务域选择：**0/6 错域**；故意错域调用立即、单次失败，不跨域回退（如 pwsh 里 `ls /mnt/...`
  → 路径按 Windows 规则解析后 `Cannot find path`，exit 1）。
- 工具面：fresh 会话只有 `bash`/`pwsh`，没有 `kali`/`windows`。
- 转义：bash 的引号/管道、pwsh 的引号内 `|` 均按各自语义执行。

**范围声明**：以上证明的是当前设计下的行为正确性（两个工具都开、interop 开、不拦截），
**不是**“不可绕过的硬约束”。语法隔离 ≠ 权限边界；工具名表示方言，正确性靠语义选择。

已知非阻断异常：

1. 1.2.3 起，配置错误返回 `[config error] <message>`，不带 `[exit code]`（命令不执行）；`[exit code: N]` 只用于真正跑过的命令，超时用 `[timed out after Nms]`。
2. WSL 在 bash 与 session leader 之间有一个 Linux `Relay` 进程负责 stdio，不是 PowerShell。
3. `bash` 在同一 `bash -c` 里加 PATH 前奏，没有额外 shell。
4. Windows `pwsh` 是 Microsoft Store 安装；WSL 里另有一个 Linux `pwsh`，不用于 Windows 侧。

## 6. 回滚

- 本机：恢复 `~/.dsh/profiles/<name>/cordis.patch.yml.bak-before-global-bash-restore-20261204`
  与旧 `wsl-bash.mjs`，重启 DSH。
- 队友：删除 bundle `cordis.patch.yml` 的 `ctf-wsl-bash` 行并重装。

## 7. 一句话

工具名 = 方言，不是域：`bash` 只被 bash 解析，`pwsh` 只被 PowerShell 解析；正确性来自语义选择，
不要把“语法隔离”说成“权限边界”。
