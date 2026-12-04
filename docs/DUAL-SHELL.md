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

三条语义边界写死在工具层：

| 风险 | 对策 |
|---|---|
| 模型选错 shell | 工具描述写死：`bash` = WSL Ubuntu（`/mnt/...`、Linux 工具）；`pwsh` = Windows 原生（`D:\...`、PE/Windows 工具） |
| 路径方言 | session cwd 由 WSL 自动翻译（`D:\CTF\Test` → `/mnt/d/CTF/Test`）；`workdir` 支持 `D:\...`、`/mnt/<盘>/...`（转回 `X:\...` 再 spawn）、`/home/...` 与 `~/...`（用 `cd` 进入） |
| 互相嵌套 | CTF persona 一行硬规则：Linux/WSL 只用 `bash`，Windows 原生只用 `pwsh`，任何一边都不得调用 `wsl`/`powershell` 包对方 |

## 幂等与迁移

- 非 Windows：no-op，沿用内置 bash。
- 已有全局 `bash`（旧版手工部署的 profile 行、其他 shell 插件）：插件先查
  `ctx.tools.get('bash')`，已存在就不注册，因此“原来有没有部署”结果一致。
- 行 id 使用 `ctf-wsl-bash`，与旧手工部署的 `wsl-bash` 不冲突；但从 1.0.x 升级时应删掉 profile
  `cordis.patch.yml` 里旧的 `wsl-bash` insert 和 `wsl-bash.mjs`，让 bundle 独占。

## 验证

| # | 检查 | 结果 |
|---|---|---|
| 1 | `bash` 默认 cwd | `/mnt/d/CTF/Test`、`shell=bash`、`ghidra-headless` 在 PATH、`python3` 正常 |
| 2 | `bash` + `workdir=/home/...` | 进入 HOME，边缘路径正常 |
| 3 | `pwsh` 仍原生 | PowerShell 7.x |
| 4 | 子代理继承 | 子会话同样看到 `bash`，cwd 翻译正确 |

仓库内自检：`node tests/wsl-bash.selftest.mjs`（路径翻译、去重、win32 守卫、注册契约）。

## 回滚

删除 bundle 行并重装即可；如果同时恢复了 profile 层：

```powershell
# 1) 删除 bundle 的 host 行（cordis.patch.yml 中的 ctf-wsl-bash）
# 2) 重新安装 bundle / 重启 DSH
```

或恢复旧的手工部署：把 `wsl-bash.mjs` 放回 profile 目录，并在 `cordis.patch.yml` 顶部恢复
`- insert: - id: wsl-bash ...`。

## 一句话

把“跨 shell 的转义问题”从模型写命令时的语法问题，变成两个工具各自的语法问题——`bash` 只收
bash，`pwsh` 只收 PowerShell，边界在工具层，不在提示词层。
