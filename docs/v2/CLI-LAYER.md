# CLI-LAYER — 2.x 工具底层化基线（使用与部署）

状态：S1–S6 实现完成（2026-12-05）· 分支 `v2-tool-underlying-base`
规格：[TOOL-UNDERLYING-BASE.md](TOOL-UNDERLYING-BASE.md) · 度量：[REGISTRATION-COST.md](REGISTRATION-COST.md)

## 它是什么

一个 host 层插件（`plugins/cli-layer/`）+ 一份清单，把 CTF toolchain 的 CLI 工具注册成
和 `bash` 同一层的一等工具。执行链里**模型文本永不进入 shell 解析**：

```
WSL:     wsl.exe --cd <posix> -e /usr/bin/env [ENV=VAL...] <binary> <argv...>
Windows: <exec> <argv...>          # 直接 spawn，不走 .cmd/.bat
```

每个工具都是“结构化参数 → 固定 argv”的纯函数；逃生口是 `extraArgs`（追加 flags）和
`argv`（binary 之后的完整覆盖）。`argv` 优先级最高。

## 工具清单（40 声明 / 36 当前可用）

- **WSL 33**：gdb, gdb-multiarch, radare2, rabin2, objdump, readelf, strings, nm,
  ghidra-headless, ROPgadget, qemu-user, checksec*, openssl, pari-gp, gcc, java,
  tshark, capinfos, binwalk, exiftool, foremost, sleuthkit, volatility3, 7z, sqlite3,
  steghide, stegseek, zsteg, hashcat, john, cuobjdump*, nvdisasm*, ptxas*
- **Windows 7**：idat, jadx, adb, vmrun, es, efind, cdb
- `*` = 当前未安装；声明仍在，调用返回 `env: ... No such file or directory`，不阻塞注册。
- 排除：`python3`/`docker`（运行时）、`ctf-py`/`angr-py`（Python 环境）、`ctf-doctor`
  （诊断元工具）、Windows `tshark`（与 WSL 重名）、GUI/MCP。

## 配置

```yaml
- id: cli-layer
  name: ./cli-layer/index.mjs
  config:
    scope: all            # all | ctf（ctf 用 when 条件只对 CTF 会话披露）
    broker: auto          # auto | off
    maxOutputBytes: 65536
    enable: []            # 非空时作为 allowlist
    disable: []           # 按工具名关
    wslExe: 'C:\Windows\System32\wsl.exe'
    python: python3
    win:                  # Windows 工具路径，默认值见 manifest-win.mjs
      idat: 'D:\Major_CompuTech_Suite\IDA Pro 9.3\idat.exe'
      java: 'D:\Major_CompuTech_Suite\Android_Studio\jbr\bin\java.exe'
      jadxJar: 'D:\Tools\jadx-1.5.5\lib\jadx-1.5.5-all.jar'
```

WSL 侧 PATH 由 `env.mjs` 在首次调用时解析 `HOME` 得到，注入
`$HOME/CTF_Lab/Toolchain/bin:...`，不硬编码用户名。

## 部署位

**A. 队友（bundle，默认）**：仓库根 `cordis.patch.yml` 的 host 行

```yaml
- insert:
    - id: ctf-cli-layer
      name: ./plugins/cli-layer/index.mjs
      config: { scope: ctf, broker: auto, maxOutputBytes: 65536 }
```

`scope: ctf` 让工具只出现在 CTF 会话（`when` 条件），不污染 standard/minimal。

**B. 本机（profile，全局）**：把 `plugins/cli-layer/` 整个目录复制到
`~/.dsh/profiles/<name>/cli-layer/`，在 profile patch 顶部：

```yaml
- id: ctf-cli-layer
  disabled: true

- insert:
    - id: cli-layer
      name: ./cli-layer/index.mjs
      config:
        broker: auto
        maxOutputBytes: 65536
```

`ctf-cli-layer` 是 host 行 id，可被 profile patch 直接关掉（和 bash 的双层模式一致）。
同一台机器同时存在 bundle 行和 profile 行时，preset 层先注册、profile 层后注册；用
`disabled: true` 指定 holder，避免双份注册与双份 broker。

## broker

- 每 root 会话树一个：key = `header.parentSession ?? header.id`；子代理共享。
- 懒启动：`wsl.exe -e /usr/bin/env python3 <plugin>/broker/broker.py`，stdio 三管道。
- 协议：`[u32 big-endian len][JSON]`；`exec`/`cancel` 请求，`stdout`/`stderr`(base64)/
  `exit`/`error` 响应。
- 每请求独立进程组（`start_new_session`）；取消/超时 kill 组；并发上限 8；输出 cap。
- 任何传输失败（启动失败、崩溃、超时）→ 本次调用回退 `direct`；后台下次再试。
- `broker: off` 可完全关闭。
- 传输实现用 `node:child_process` 的原始 pipe（保证双向流）；`ctx.subprocess.spawn`
  的 pipe 模式尚未在 live DSH 中验证，暂不依赖。

## 测试与度量

```bash
node --test "tests/cli-layer/*.test.mjs"   # 80 tests：builder/launch/registration/
                                           # 33 WSL + 5 Windows 真实启动/broker
node tools/cli-layer-bench.mjs             # 写 docs/v2/REGISTRATION-COST.md
```

已测：40 spec apply 0.15 ms；schema 37.4k chars ≈10.7k tokens；200 spec ≈53.5k tokens；
no-op 调用 direct 412 ms vs broker 4.3 ms（30 样本）。

## live 验证（2026-12-05）

用临时 dev bundle（host 行，`enable: ['objdump','tshark']`）装入 desktop profile，子会话通过
**工具接口**（非 bash/pwsh）调用：

- `objdump {file: "/bin/true", mode: "headers"}` → `file format elf64-x86-64`；
- `tshark {argv: ["-v"]}` → `TShark (Wireshark) 4.6.4.`。

两次均成功；dev bundle 已移除，profile `package.json` 已恢复，工具列表不再包含它们。

## 已知缺口

- 全量 40 工具的 live 挂载未做；dev bundle 只装了 2 个工具。
- `scope: ctf` 的 live 验证未做：`when` 依赖
  `activation.agent.session.header.agentPreset`，会话 header 中已验证该字段，tool activation
  上下文中的可达性待装 CTF preset 验证。
- 首轮 prompt token 目前是 schema 字符估算，未做真实 usage 前后对比。
- `idat`/`efind` 未自动探测（IDA 许可证/脚本入口），`cdb` 已实测存在。
- 所有 WSL 工具 direct 均可运行；唯一 fixed launcher 是 `efind`（`pwsh -File` 常量脚本），
  在 builder 内实现；通用 `fixed-shell` 字段未启用（实测没有 WSL 工具需要它）。
- Windows 工具路径是机器相关默认值，换机器用 `config.win` 覆盖。
