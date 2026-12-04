# 双 Shell 边界：WSL `bash` + 原生 `pwsh`

> 1.1.0 起随 bundle 发布。用户侧实测：2026-12-04，Windows 11 + WSL Ubuntu，DSH desktop profile。

## 背景

2026-12-02 的 CTF 基准审计（19 会话、1,847 次工具调用）暴露的是纯环境问题：命令类工具只有
`pwsh` 一个，所有 Linux 命令都必须写成 `pwsh → wsl -e bash -lc "…"`，两层解析。

- WSL 包装调用 462 次，非 OK 147 次（31.8%）；
- 其中 “`bash -lc` + 内联 `python -c`/heredoc/转义引号” 的 80 次调用失败率 46.2%；
- 单条 `bash -lc` 27.1%，Windows 原生命令约 15%；
- 典型错误：`unexpected EOF while looking for matching '`、`ParserError: 重定向运算符后缺少文件规范`、
  `/mnt/d` 与 `D:\` cwd 漂移。

目标：让 `bash`（WSL）和 `pwsh`（Windows）作为两个原生工具并存，每条命令只被一个解释器解析，
并且全局生效而不是只改 CTF 模式。

## 为什么不能直接开内置 bash

DSH 里 `dsh-tool-bash` 依赖唯一的 `ctx.shell` 执行器；Windows 上这个执行器是 PowerShell。
直接启用内置 `tool-bash` 只会注册一个“名为 bash、实际由 PowerShell 解析”的假工具；反过来把
全局 shell 换成 bash，`pwsh` 工具又会失效。

## 方案

`plugins/wsl-bash.mjs` 用 `ctx.subprocess.spawn` 直接启动
`C:\Windows\System32\wsl.exe -e bash -c <command>`，与内置 `pwsh` 不共享执行器，因此可以并存。

bundle 在 `cordis.patch.yml` 顶部插入一行 host 层插件：

```yaml
- insert:
    - id: ctf-wsl-bash
      name: ./plugins/wsl-bash.mjs
      config:
        timeoutMs: 120000
        pathPrefix: 'export PATH="$HOME/CTF_Lab/Toolchain/bin:$HOME/.local/bin:$HOME/bin:$PATH"; '
```

可选配置：`wslExe`、`bashExe`、`maxOutputBytes`、`pathPrefix`（空串 = 不注入 PATH）。

## 两种部署位

同一插件有两种放法，可以并存：

| 部署位 | 行 id | 谁需要 | 生效范围 |
|---|---|---|---|
| bundle（默认） | `ctf-wsl-bash` | 所有安装本模式的人（队友、干净机器） | 该 profile 的所有预设（host 层） |
| profile（操作者可选） | `wsl-bash` | 想让本机全局都有 shell、不只 CTF 的人 | 该 profile 的所有预设 |

profile 行：把 `plugins/wsl-bash.mjs` 复制到 `~/.dsh/profiles/<name>/wsl-bash.mjs`，在 profile
`cordis.patch.yml` 顶部加：

```yaml
- id: ctf-wsl-bash
  disabled: true

- insert:
    - id: wsl-bash
      name: ./wsl-bash.mjs
      config:
        timeoutMs: 120000
```

`- id: ctf-wsl-bash` + `disabled: true` 把 bundle 行关掉，让 profile 行成为唯一持有者；队友的
profile 没有这段，仍然由 bundle 行提供。实测（2026-12-04）：profile 行注册后，禁用再启用 bundle
两次，`bash` 始终可用，`ctf-wsl-bash` 显示 `enabled:false`。

三条语义边界写死在工具层：

| 风险 | 对策 |
|---|---|
| 模型选错 shell | 工具描述写死：`bash` = WSL Ubuntu（`/mnt/...`、Linux 工具）；`pwsh` = Windows 原生（`D:\...`、PE/Windows 工具） |
| 路径方言 | session cwd 由 WSL 自动翻译（`D:\CTF\Test` → `/mnt/d/CTF/Test`）；`workdir` 支持 `D:\...`、`/mnt/<盘>/...`（转回 `X:\...` 再 spawn）、`/home/...` 与 `~/...`（用 `cd` 进入） |
| 互相嵌套 | CTF persona 一行硬规则：Linux/WSL 只用 `bash`，Windows 原生只用 `pwsh`，任何一边都不得调用 `wsl`/`powershell` 包对方 |

## 幂等与迁移

- 非 Windows：no-op，沿用内置 bash。
- 任一插件实例发现已有全局 `bash`（另一层、其他 shell 插件）就不注册。但“先注册者持有”意味着：
  两层都启用且没有显式 disable 时，热禁用 bundle 后 profile 行不会自动补位，需要重启。要热切就用
  上面的 `disabled: true` 指定 holder。
- 从 1.0.x 手工部署升级：profile 的 `wsl-bash.mjs` 必须换成 1.1 版（带去重），否则旧文件会和
  bundle 行重复注册而报错；或者删掉旧 profile 行，只留 bundle 行。
- 行 id：bundle 用 `ctf-wsl-bash`，profile 用 `wsl-bash`，互不覆盖。

## 验证

| # | 检查 | 结果 |
|---|---|---|
| 1 | `bash` 默认 cwd | `/mnt/d/CTF/Test`、`shell=bash`、`ghidra-headless` 在 PATH、`python3` 正常 |
| 2 | `bash` + `workdir=/home/...` | 进入 HOME，边缘路径正常 |
| 3 | `pwsh` 仍原生 | PowerShell 7.x |
| 4 | 子代理继承 | 子会话同样看到 `bash`，cwd 翻译正确 |
| 5 | 两层并存 + 热切 | profile 行持有（`wsl-bash` active），`ctf-wsl-bash` 为 `enabled:false`；禁用/启用 bundle 后 `bash` 仍可用 |

仓库内自检：`node tests/wsl-bash.selftest.mjs`（路径翻译、去重、win32 守卫、注册契约）。

## 回滚

- 本机（profile 行持有）：恢复 `~/.dsh/profiles/<name>/cordis.patch.yml.bak-before-global-bash-restore-20261204`
  与旧 `wsl-bash.mjs`，重启 DSH。
- 队友（bundle 行持有）：删除 bundle `cordis.patch.yml` 中的 `ctf-wsl-bash` 行并重装。

## 一句话

把“跨 shell 的转义问题”从模型写命令时的语法问题，变成两个工具各自的语法问题——`bash` 只收
bash，`pwsh` 只收 PowerShell，边界在工具层，不在提示词层。
