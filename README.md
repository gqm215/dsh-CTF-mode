# DSH CTF Mode

DeepSeek Harness（DSH）的 CTF 解题模式：**可安装的 DSH bundle（agent preset `ctf`）** + 模式运行时（12 入口技能 / 按题黑板 / 快车道提交 / 独立监察审计 / 知识检索）+ 设计与验收文档。

> `main` 只负责这个**模式本身**：bundle、`mode/` 运行时、评测与文档。工具链不随仓库分发——仓库提供三层环境框架与「装配提示词」，工具与授权安装由用户本机决定（详见下面的「环境框架」）。bundle 里唯一跨模式的 host 层改动是 1.1.x/1.2.x 的**双 Shell 边界**（见下）。

## 组成

| 目录 | 内容 |
|---|---|
| `package.json` / `cordis.patch.yml` | 可安装 bundle：声明 agent preset `ctf` 及其插件行 |
| `locale/`、`icon.svg`、`docs/DETAIL.md` | 插件管理里的标题/描述/详情页/图标 |
| `mode/` | 模式运行时：SPEC / PROTOCOL / 12 入口技能 / 平台适配器 / 黑板 / 监察审计 / 预算 / 路由评测 / config.example.yaml |
| `docs/` | 设计与实施报告、内核方法论、验收记录、内核模板、远端部署说明 |
| `toolchain/` | **基础环境框架**（只搭三层骨架，不装工具）：bootstrap + registry/bin/doctor 生成器 |
| `prompts/` | 装配提示词：短版（README 内置）+ 完整版（确认环境后装配工具链） |
| `examples/` | 自然指令版实验提示词 |

## v3：协作机制 0号（默认）

v1.3（由 `v3-collab-control-plane` 收敛，现为 main）在工具可靠性与兼容性之上加入协作控制面：

- **0号机制「受控战役小队」是当前默认、唯一已实现机制**：Lead只做决策/上传下达/验收与唯一平台提交，不做题、不拉题、不派题、不操作队列；控制面/中控负责拉题、建档、派题、队列、预算、心跳与证据账本；主解用强工具循环；本地结论独立审计，平台以上游回执为准。
- **其他机制只列计划开发**：M1独立采样+oracle聚合、M2按需专家路由、M3持久工作者池、M4结构化辩论、M5分层/A2A联合。`ctfctl init --mechanism <非0>`返回`MECHANISM_NOT_AVAILABLE`，通过同质对照后才可开放。
- 详细登记、证据与晋升条件：[docs/v3/COLLABORATION-MECHANISMS.md](docs/v3/COLLABORATION-MECHANISMS.md)；可执行原型/文档/23项测试位于[`control-plane/`](control-plane/README.md)。
- 本分支同时收敛：[DSH 0.3.0-rc.5兼容与配置distro修复](docs/v3/TOOL-CALL-RELIABILITY.md)、`run_script`与结构化ToolResult契约、CTF作用域WSL bash和shell路由守卫。**CLI wrapper层（`ctf_cli`/`cli_tools`/353个per-tool wrapper）默认禁用**（`ctf-cli-full disabled: true`）：审计未发现自然采用或任务收益，实现保留供参考/测试但不加载；CTF preset使用原生文件工具、`pwsh`、`bash`和`run_script`。迁移/兼容细节见[CHANGELOG](CHANGELOG.md)。

## 安装模式（DSH 插件管理）

本仓库根目录就是可安装的 bundle 包（`package.json` 的 `dsh.bundle.patch` 指向 `cordis.patch.yml`）。

**方式 A：原生插件索引（推荐；GitHub 分发，不需要 npm 账号）**

在 **插件 → 发现 → 管理索引源** 添加本仓库维护的[原生索引](https://raw.githubusercontent.com/gqm215/dsh-CTF-mode/main/index.json)：

```text
https://raw.githubusercontent.com/gqm215/dsh-CTF-mode/main/index.json
```

在 **发现** 中搜索 **CTF 模式** 并安装。DSH 会按索引里的完整提交安装固定 Git
副本；索引列出更高版本和同仓库的新提交后，发现页卡片会由原生的更新流程显示
**更新**，不需要额外安装更新插件。`v1.3.2` 起，Git 安装的“我的”详情页也由
包内自带的轻量 Client 桥接显示同一原生更新目标（Host 只读取
`pluginMarket` 已判定的 `update: true`，执行仍调用 `pluginManager.updateBundle`）。
索引格式为 DSH format 1，源文件是仓库根部的 [index.json](index.json)。

维护流程：推送新版本提交和 `vX.Y.Z` 标签后运行 `node tools/build-plugin-index.mjs`，
提交并推送根部的 `index.json`。索引同时列出当前 DSH 兼容范围和各版本固定提交；
旧版本可以显示在列表中，但只有与当前 DSH 兼容的版本会成为默认更新目标。

**方式 B：npm registry（已登录并有发布凭据时可用）**

```text
dsh-ctf-mode
```

从 npm registry 安装后，发布新版本即可由原生“版本信息 / 更新”自动发现，
**“我的”已安装详情页会直接显示更新按钮**。npm 与 GitHub 以同一个
`v1.3.2` 标签为发布版本，npm registry 的 `latest` 也指向 `1.3.2`；
这只是可选发布渠道，不需要为 GitHub 原生索引方式注册 npm。

**方式 C：跟随 main（不会出现在原生版本列表，需要时手动重装）**

```text
github:gqm215/dsh-CTF-mode
```

**方式 D：钉住完整 commit（仅手动指定新的完整提交）**

```text
github:gqm215/dsh-CTF-mode#01b31e1e85636d91b109527d603a0789a0fff4f2
```

未经索引的裸 Git 安装不会自动比较仓库标签：原生管理器只能在调用方给出新的完整
提交规格时执行 Git 更新。想跟随新版本标签，请使用方式 A 的原生索引。

**方式 E：本地目录**：把仓库根目录绝对路径填进「添加插件」。这只适合开发，原生
管理器不会自动更新本地链接。

- 兼容性：`engines.dsh = "^0.3.0-rc.5 || ^0.4.0-rc.1"`；更旧的 DSH 及其他版本线仍需实测后更新该字段。

安装后新建会话选择 **CTF** 预设。bundle 只安装预设；模式运行时仍需部署到 `~/.agents/ctf-mode/`：

```text
mkdir %USERPROFILE%\.agents\ctf-mode
copy mode\* 到 %USERPROFILE%\.agents\ctf-mode\
copy mode\config.example.yaml 为 config.yaml
```

## 双 Shell 边界（bash + pwsh，Windows）

从 1.2.x 起 bundle 自带一条 host 层插件行 `ctf-wsl-bash`（`plugins/wsl-bash.mjs`），在 Windows 上于内置 `pwsh` 之外注册一个真正的 `bash`：

- `bash` = WSL 原生 bash，**发行版显式**：默认 `kali-linux`，每次调用可用 `distro` 选 `Ubuntu-26.04`/`Ubuntu-22.04`；命令只经 bash 解析（`wsl.exe -d <distro> -e bash -c`），不回退到 WSL 默认发行版；缺失的发行版立即报错并列出已安装的。
- `pwsh` = Windows 原生 PowerShell 7：`D:\...` 路径、PE 与 Windows 工具。
- 工具名只有 `bash`/`pwsh`（`kali`/`windows` 不注册）。两个工具是**方言**，不是域；正确性靠语义选择，不是硬约束；interop 保持全开，不做过滤/拦截。

行为边界（两种部署位，按需选择，可并存）：

- **bundle 行（默认，随包）**：`ctf-wsl-bash`。任何安装本模式的人无需额外配置就有 `bash`；host 层生效。
- **profile 行（本机操作者，可选）**：同一插件放进 `~/.dsh/profiles/<name>/wsl-bash.mjs`，在 profile patch 里插入 `wsl-bash`，则**所有预设、所有模式**（不只 CTF）都有这个 shell。
- 非 Windows 主机上该行 no-op，沿用内置 bash；已有全局 `bash`（旧版手工部署、其他 shell 插件）时插件不注册、不覆盖。

两层同时存在时，用 profile patch 指定由 profile 行持有（bundle 行在队友侧仍然生效）：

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

这样热切/禁用 bundle 时，profile 行始终是持有者；插件自身的“检测到已有 `bash` 就跳过”只是第二道保险。

**从 1.1.x 升级**：profile 里的 `wsl-bash.mjs` 换成 1.2 版（distro 解析），config 加 `defaultDistro`/`distroPreference`；bundle 行 id 仍是 `ctf-wsl-bash`。

**验证（2026-12-05，fresh agent）**：R1–R5 PASS；混合任务域选择 **0/6 错域**；故意错域调用立即失败（不跨域回退）。坏 `distro` 返回 `[config error] …`（1.2.3 起，无 exit code，命令不会执行）。这是**行为正确性**，不是不可绕过的硬约束。

依据与测量见 [`docs/DUAL-SHELL.md`](docs/DUAL-SHELL.md)。

### 工具调用可靠性层（v1.3）

本版本新增 `ctf-tool-reliability` preset 行与 `run_script` 工具（[设计说明](docs/v3/TOOL-CALL-RELIABILITY.md)）：

- `bash` 在真实执行后即使退出0也明确返回 `[exit code: 0]`；默认启用 `pipefail`（不启用 `errexit`，可用 `pipefail: false` 关闭）。
- `run_script` 支持 bash/Python/PowerShell，代码落受控临时脚本文件后按 argv 执行，避免内联引号/heredoc；返回退出码、信号、超时、分离stdout/stderr、可恢复spill引用与保守诊断线索。
- `plugins/tool-reliability/result.mjs` 统一结果契约，为后续失败统计/长任务/输出游标提供稳定字段；仅工具层，不含任务分类、skill、Controller或队列策略。

## 环境框架（三层，按需）

模式要真正做题，需要一个与本机工具对接的三层结构。**仓库只搭骨架，不安装、不分发工具**：

1. **工具实体层**：你本机已有的工具（IDA / Ghidra / angr / pwntools / jadx / sqlmap / tshark / exiftool …）。授权类 GUI（IDA Pro、Burp Pro、010 Editor、VMware、Android Studio）由你自行安装。
2. **契约层**：`registry.json`（单一事实源）→ `bin/` 入口 shim → `doctor` 体检 → `TOOLS.md`。
3. **认知层**：`AGENTS.md`、技能顶部「环境入口」块、`TOOLS.md` 指针；让 Agent「只走入口、不猜路径」。

本机当前（2026-12-27 快照）已有的工具、工具链目录和配置要求见
[docs/v3/TOOLCHAIN-INVENTORY.md](docs/v3/TOOLCHAIN-INVENTORY.md)：Windows 宿主 `E:\CTF\Toolchain`
（49 条注册表、33 个入口）与 WSL `kali-linux` `/home/godfather/CTF_Lab/Toolchain`
（246 条注册表、488 个入口），以及在非登录/其他用户 WSL 中的 PATH 前置条件。

### 步骤 1：部署基础框架（约 10 秒，只搭骨架）

Linux / WSL：

```bash
git clone --depth 1 https://github.com/gqm215/dsh-CTF-mode
bash dsh-CTF-mode/toolchain/bootstrap.sh
source ~/.profile          # 或新开 shell
ctf-doctor
```

Windows（PowerShell 7）：

```powershell
git clone --depth 1 https://github.com/gqm215/dsh-CTF-mode
pwsh -File .\dsh-CTF-mode\toolchain\bootstrap.ps1
# 新终端后
ctf-doctor
```

bootstrap 只做：建 prefix → 拷贝 doctor/gen_bin/registry_init 脚本 → 扫描 PATH 生成 `registry.json` → 生成 `bin/` 入口 → 写 PATH 标记 → 跑一次 doctor。**不安装任何重型/授权工具。**

### 步骤 2：把本机已有工具接进 registry

```powershell
# Windows：编辑 <prefix>\registry.json 后
pwsh -File <prefix>\scripts\gen_bin.ps1      # 生成 bin\*.cmd 入口
pwsh -File <prefix>\gen_tools.ps1            # 刷新 TOOLS.md
pwsh -File <prefix>\doctor.ps1               # 验收：OK/DOWN/FAIL/SKIP
```

```bash
# Linux / WSL：编辑 <prefix>/scripts/registry.json 后
python3 <prefix>/scripts/gen_bin.py          # 生成 bin/ 入口
python3 <prefix>/scripts/doctor.py           # 验收
```

条目字段与示例见 `toolchain/README.md` 与 `toolchain/examples/registry.*.example.json`。路径不确定就先 `efind`/`es`，再登记；**不要猜绝对路径**。

### 步骤 3（可选）：交给 Agent 自动装配

- **短版提示词**（适合已有基本环境、只想接线）：

```text
按本仓库的三层结构（工具实体 / registry 契约 / 认知层）帮我接好本机工具链：
1) 先列出你计划使用的目录与该机已有工具，向我确认；
2) 用仓库 toolchain/ 的 bootstrap 搭框架，不安装任何重型或授权工具；
3) 扫描 PATH 与常见安装位置，把已有工具写进 registry.json；
4) 生成 bin 入口与 TOOLS.md，运行 doctor 并给我 OK/DOWN/FAIL/SKIP 汇总；
5) 只在约定目录内写文件，不改我已有技能内容，不读取任何凭据。
```

- **完整版提示词**：[prompts/toolchain-assembly.md](prompts/toolchain-assembly.md)。
  它会先与你确认主机环境、WSL 发行版、目录前缀、权限、网络与已有工具清单，再装配工具链、
  连接 registry/bin/doctor/TOOLS.md/技能入口，最后按 doctor 验收并出报告；适合换机、远端部署、
  或工具链大改。

## 验证（本机 2026-11-25/26 验收，非平台承诺）

- 入口技能 lint **12/12**；路由评测 10 例，accuracy 9/10、forbidden 0；
- 黑板 e2e **66/66**；CTFy 适配器契约 **23/23**；监察审计 **7/7**；
- 工具链框架 bootstrap：Windows 临时 prefix 5 OK/0 FAIL，Ubuntu-26.04 prefix 34 OK/0 FAIL/4 SKIP；
- 真实平台用例：CTFy SAMPLE-005 Accepted（1 次提交 0 错误）、SAMPLE-020 三问全对；DataCon 训练营 CTF 142 / 22 两题 Accepted。

## 平台注意事项（实测）

- DataCon 训练营有并发/速率限制：客户端应单飞（同时 1 个请求）、间隔 0.5–1s、5xx 指数退避；
  `500 获取附件失败` / `提交flag失败,操作异常` 多为限流外壳，单发可复现才算真实错误。
- gzctf / CTFy / DataCon 的登录态或 Token 需定期刷新；凭据只存本机指定文件，不出仓库。

## 安全边界

- 仓库不包含凭据、flag、cookie、session、浏览器 profile 与 `runs/`、`traces/`、`pools/`。
- 适配器只读本机凭据；日志与黑板只存 flag 的 sha256（flag 只写入运行目录的 `final/`）。
- 监察审计（`mode/bin/ctf-audit.py`）只做行为纪律复核，不判定 flag 对错。
- 装配提示词默认只读+约定目录写；安装任何软件前必须先征求你的同意。

## 状态

实验性研究项目；接口与实现可能变化。
