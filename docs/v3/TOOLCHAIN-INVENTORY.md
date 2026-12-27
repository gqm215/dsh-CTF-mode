# 本机工具链目录与配置要求（2026-12-27 快照）

> 范围：**这台机器当前实际安装并登记的本机 CTF 工具链**（Windows 宿主 + WSL），不是仓库分发的工具，也不是 `ctf_cli`/`cli_tools`/per-tool wrapper 等已默认禁用的工具层配置。
>
> 事实源：`E:\CTF\Toolchain\registry.json`、`E:\CTF\Toolchain\TOOLS.md`、WSL kali-linux 的 `/home/godfather/CTF_Lab/Toolchain/scripts/registry.json`，以及 2026-12-26 23:36 的 `E:\CTF\CTFenv\ctf-doctor-all-2026-12-26.txt`。旧文档中的 `D:\CTF`、`D:\Tools`、`D:\SecTools`、`Ubuntu-26.04`、`Ubuntu-22.04` 是历史主机口径；本机实际以 `E:\CTF\...`、`E:\Tools`、`E:\SecTools` 和 `kali-linux` 为准。

## 0. 一览

| 侧 | 工具链根目录 | 注册表 | 入口/说明书 | 最近体检（2026-12-26） |
|---|---|---|---|---|
| Windows 宿主 | `E:\CTF\Toolchain` | `E:\CTF\Toolchain\registry.json`：49 条（CLI 32 / GUI 13 / MCP 4） | `bin\*.cmd` 33 个；`TOOLS.md` | 46 OK / 3 DOWN / 0 FAIL |
| WSL `kali-linux` | `/home/godfather/CTF_Lab/Toolchain` | `scripts/registry.json`：246 条（cmd 147 / path 79 / probe 20） | `bin/` 488 个入口名；`scripts/env.sh` | 246 OK / 0 DOWN / 0 FAIL / 0 SKIP |
| WSL `Ubuntu-24.04` | 未部署专属工具链（实测 `godfather` 下无 `CTF_Lab/Toolchain`）；当前 Stopped | 未登记、未纳入 doctor-all | — | 未审计 |
| `docker-desktop` | 无 | 无 | — | — |

`DOWN`（3 项）都是 MCP 宿主应用没有运行：`ida-mcp`（13337）、`x64dbg-mcp`（27042）、`burp-mcp`（9876）；不是 FAIL。`TOTAL FAIL: 0`。

## 1. Windows 宿主

### 目录

```
E:\CTF\Toolchain\
├─ registry.json          # 单一事实源：schema 1，49 条；字段 name/kind/side/entry/exec/call/depends/category/notes…
├─ bin\*.cmd              # 33 个生成入口 shim（adb、apktool、binwalk、burp、ctf-doctor、ctf-doctor-all、
│                         #   ffuf、gobuster、hashcat、idat、jadx、nmap、sqlmap、tshark、vmrun…；另有未登记在
│                         #   49 条中的 omp-ctf.cmd）
├─ TOOLS.md               # 自动生成（2026-12-05 22:45）；不要手改
├─ doctor.ps1             # 逐项 OK / DOWN / FAIL 探针
├─ gen_tools.ps1          # 从 registry 刷新 TOOLS.md
├─ discover.ps1           # 枚举已装工具（state/inventory.json）
├─ scripts\               # doctor-all.ps1、efind.ps1、mcp_probe.py、smoke-mcp.ps1、
│                         #   ida_mcp_start.py、burp-ctl.ps1、install-gui-pack.ps1、adapt-target.ps1
├─ docs\burp-mcp-setup.md
└─ state\
```

工具**实体**不放在契约目录里，实际根目录：

- `E:\Tools`：IDA Pro 9.3、x64dbg/x32dbg、jadx 1.5.5、Android platform-tools/adb、VMware Workstation、Everything（`es.exe`）、dnSpyEx、ImHex 等，以及本仓库所用 `Deepseek_Harness`、其他工具。
- `E:\SecTools\CLI`、`E:\SecTools\GUI`、`E:\SecTools\Debuggers\Windows Kits\10\Debuggers\x64`：安全 CLI、GUI 和 Windows 调试器。
- `E:\Python`：Python 3.13.9 及脚本/包；另有系统级 `C:\Program Files\Wireshark\tshark.exe`、`C:\Program Files\Tesseract-OCR\tesseract.exe`、`C:\Users\Geqim\AppData\Local\Programs\BurpSuiteCommunity`、`C:\Program Files\nodejs` 等。

完整路径、版本与备注见 `E:\CTF\Toolchain\TOOLS.md` 和注册表；**不要凭本文猜绝对路径**。

### 已登记工具（按 registry 的 category 归并）

- **android**：adb
- **android,reverse**：apktool
- **audio,misc**：sox
- **core**：python、es、efind
- **core,android**：jdk8
- **crypto**：hashcat、john
- **forensic,misc**：exiftool、sysinternals
- **forensic,reverse**：memprocfs、binwalk
- **forensic,windows**：eztools、hayabusa
- **misc,crypto**：cyberchef
- **misc,forensic**：tshark、tesseract
- **misc,stego**：stegsolve、zbarimg
- **network**：socat、nmap
- **pdf,misc**：mutool、qpdf
- **reverse**：ida-mcp、idat、ida-gui、x64dbg、x32dbg、x64dbg-mcp、cdb、windbg-mcp、die、pebear、scyllahide、diec
- **reverse,android**：jadx、il2cppdumper
- **reverse,dotnet**：dnspyex、de4dot
- **reverse,forensic**：symchk
- **reverse,golang**：goresym
- **reverse,hex**：imhex
- **reverse,sandbox**：vmrun
- **web**：burp、burp-mcp、ffuf、gobuster、sqlmap

### 配置要求

- **PATH**：用户级 PATH 已包含 `E:\CTF\Toolchain\bin`（本机 `[Environment]::GetEnvironmentVariable('Path','User')` 实测；当前进程 PATH 也可见）。新终端生效；脚本里不依赖 PATH 时用 `E:\CTF\Toolchain\bin\<name>.cmd` 或注册表里的 `exec`。
- **入口/体检**：`ctf-doctor`（Windows 侧）与 `ctf-doctor-all`（双侧）已在 `bin`；也可直接 `pwsh -File E:\CTF\Toolchain\doctor.ps1`、`pwsh -File E:\CTF\Toolchain\scripts\doctor-all.ps1`。
- **刷新流程**：改 `registry.json` → `pwsh -File E:\CTF\Toolchain\gen_tools.ps1` → `pwsh -File E:\CTF\Toolchain\doctor.ps1`。当前 `scripts\` **没有** `gen_bin.ps1`（旧文档里的这个脚本名在本机不适用）；`bin\*.cmd` 是既有生成物，新增/改路径时需按现有 shim 约定同步。
- **依赖要求**（来自 TOOLS.md 的实测备注）：
  - `jadx`、`apktool` 需要 Java 11+，shim 已固定使用 Android Studio 的 JBR 21；旧工具另登记了 `jdk8`（`E:\SecTools\GUI\jdk8`）。
  - `sqlmap.cmd` 用 `E:\Python` 的解释器；`efind` 依赖 Everything 的 `es.exe`（会自动拉起；Everything 未索引时会漏结果）。
  - `nmap` 实际扫描需要 Npcap；`java`/`jadx`/`apktool` 等走各自 JBR；`hashcat` 首次启动会初始化 OpenCL；`memprocfs`/`symchk` 等 doctor 只做路径/冒烟检查，不等同完整功能验证。
- **GUI 与 MCP**：GUI 只登记启动入口，不供 Agent 自动调用；MCP 需要宿主应用/插件运行。
  - `windbg-mcp`：stdio（`E:/Python/Scripts/mcp-windbg.exe --cdb-path …cdb.exe`），最近 doctor OK。
  - `ida-mcp`：IDA 必须打开样本并启动插件（`scripts/ida_mcp_start.py` 等），监听 `127.0.0.1:13337`；最近 doctor DOWN。
  - `x64dbg-mcp`：x64dbg 插件运行并监听 `127.0.0.1:27042`；最近 doctor DOWN。
  - `burp-mcp`：Burp 扩展加载后监听 `127.0.0.1:9876/mcp`；最近 doctor DOWN。启用步骤见 `docs\burp-mcp-setup.md`。
  - 状态语义：`DOWN` = 服务未监听（不算故障）；`FAIL` = 探针失败（目前 0）；`SKIP` = optional。

## 2. WSL `kali-linux`

### 目录与文件

- 工具链根：`/home/godfather/CTF_Lab/Toolchain`（属主 `godfather`）
  - `bin/`：**488 个入口名**（大量是 registry 的 cmd/path/probe 生成软链，含 `ctf-doctor`、`ctf-py`、`angr-py`、`ghidra-headless` 等）。
  - `scripts/`：`registry.json`（**246 条**，字段主要是 `name/cmd/version`、`name/path`、`name/probe`）、`doctor.py`、`gen_bin.py`、`reg_add.py`、`reg_add_master.py`、`env.sh`、备份文件。
  - `backups/`。
- 相关环境目录：
  - `/home/godfather/CTF_Lab/Environment`：`venv`、`venv313`、`pipx`、`Tools`、`gem`。
  - `/opt/ctf-tools/`：`bin`（另有 21 个独立入口包装，如 anvil/cast/forge/chisel/echidna/kerbrute/medusa-sc/proxy/pwninit/redress/solc/sourcemapper/tlsx/waybackurls/wcvs/websocat…）、`jars`、`android`、`gdb`、`gopath`、`src` 等。
  - `/opt/angr/bin/python`（angr 10.0.8）、`/usr/share/ghidra/support/analyzeHeadless`（发行版布局）。
- `kali-linux` 当前 Running，是唯一登记了工具链的 WSL 发行版；WSL 默认发行版是 `Ubuntu-24.04`（Stopped，未部署该工具链、未登记）。旧文档中的 Ubuntu-26.04/22.04 分工不是本机现状。

### 已登记工具（来自 kali registry，按 kind）

<details>
<summary><b>cmd — 147 项</b></summary>

```
python3, sqlmap, ffuf, gobuster, nmap, hydra, nikto, wpscan, mitmproxy, msfconsole, binwalk, exiftool, hashcat, john, sqlite3, radare2, gdb-multiarch, qemu-user, jadx, apktool, gdb, vol, zsteg, steghide, stegseek, foremost, pari-gp, sleuthkit, tshark, socat, 7z, ropper, scapy, rizin, cutter, jd-gui, diec, pyinstxtractor, rr, bulk_extractor, plaso, olevba, extundelete, dc3dd, sonic-visualiser, dex2jar, androguard, smali, scrcpy, pdfcrack, hashid, crunch, cewl, medusa, tcpflow, ngrep, gitleaks, nuclei, phpggc, arjun, commix, xsstrike, dalfox, feroxbuster, katana, httpx, testssl.sh, dirsearch, whatweb, amass, subfinder, dnsx, naabu, masscan, rustscan, theharvester, sherlock, gospider, hakrawler, chisel, proxychains4, sshuttle, iodine, dns2tcp, bettercap, responder, ettercap, hping3, zmap, chainsaw, usbrip, gtkwave, pulseview, sigrok-cli, afl-fuzz, searchsploit, pwninit, websocat, kerbrute, sourcemapper, redress, echidna, solc, anvil, cast, forge, wcvs, extract-vmlinux, proxy, agent, cfr, procyon, jd-cli, openstego, JNDI-Injection-Exploit, JNDIExploit-0x727, h2csmuggler, smuggler, jwt_tool, linkfinder, secretfinder, php_filter_chain_generator, sstimap-venv, RsaCtfTool, one_gadget, seccomp-tools, rip.pl, shellnoob, sploitscan, trufflehog, tor, assetfinder, dnsgen, dnstwist, emailharvester, findomain, gowitness, h8mail, httprobe, instaloader, linkedin2username, maryam, massdns, parsero, ssh-audit, sublist3r, waymore
```

</details>

<details>
<summary><b>path — 79 项</b></summary>

```
ghidra-headless, angr, pwndbg, libc-database, how2heap, jsteg, objection, pspy, ysoserial, tlsx, gau, waybackurls, holehe, codext, ligolo-agent, ligolo-proxy, pwncat-cs, peepdf, stegoveritas, nth, crytic-compile, glibc-all-in-one, pycdc, pyinstxtractor-ng, anew, gf, cariddi, droopescan, jaeles, jsluice, kxss, pdtm, nomore403, webanalyze, interactsh-client, alterx, asnmap, github-subdomains, hakcheckurl, hakrevdns, mapcidr, meg, puredns, shuffledns, subjs, subzy, uncover, unfurl, halmos, Gopherus, NoSQLMap, SSRFmap, hexyl, ropr, bbot, crosslinked, ghunt, maigret, socialscan, toutatis, x8, username-anarchy, firefox_decrypt, mimipenguin, peda, XXEinjector, brakeman, hash_extender, gost, commit-stream, apkleaks, memprocfs, heimdall-rs, wstunnel, duplicut, honggfuzz, ctf-usb-keyboard-parser, preeny, ctf-bin
```

</details>

<details>
<summary><b>probe — 20 项</b></summary>

```
pwntools, z3, ctf-venv, boofuzz, lascar, hashpumpy, miasm, randcrack, primefac, solcx, keystone, volatility3, oletools, cv2, pyshark, pytesseract, py_ecc, r2pipe, fpylll, angr-import
```

</details>

> 域覆盖：反向/PWN（radare2、rizin、gdb、gdb-multiarch、qemu-user、ghidra-headless、angr、pwndbg、ropper、one_gadget、seccomp-tools、pwninit 等）；Web（sqlmap、ffuf、gobuster、nuclei、dalfox、feroxbuster、katana、httpx、dirsearch、whatweb、jwt_tool、xsstrike、arjun、commix、phpggc 等）；Crypto（hashcat、john、pari-gp、RsaCtfTool、z3、fpylll、pwntools 等）；Forensic/Stego（binwalk、exiftool、volatility3、tshark、sleuthkit、foremost、stegseek、steghide、zsteg、olevba、bulk_extractor、plaso 等）；移动/其他（jadx、apktool、androguard、frida/objection、smali、dex2jar 等）。**完整无删减的入口名以三组展开名单和 `registry.json` 为准。**

### 配置要求

- **godfather 的交互式 bash**：
  - `/home/godfather/.bashrc:159` 有 `export PATH="$HOME/CTF_Lab/Toolchain/bin:$PATH"`；
  - `.bashrc` 与 `.profile` 都会 source `/home/godfather/CTF_Lab/Toolchain/scripts/env.sh`；`env.sh` 只设置：
    - `PIPX_HOME=/home/godfather/CTF_Lab/Environment/pipx`
    - `PIPX_BIN_DIR=/home/godfather/CTF_Lab/Toolchain/bin`
    - `GOBIN=/home/godfather/CTF_Lab/Toolchain/bin`
    - `GOCACHE=/home/godfather/CTF_Lab/Environment/.gocache`
    - `GOPROXY=https://goproxy.cn,direct`
  - 注意：当前 `.profile` **没有** PATH 行，只有 env.sh 的引用；非交互/非登录调用要显式设置 PATH 或使用绝对入口。
- **非登录 shell / 其他用户（含 DSH 当前 WSL bash）**：本机 `wsl.exe -d kali-linux -e bash -c ...` 当前以 `root` 运行（`HOME=/root`），`/home/godfather/.bashrc` 不执行；实测 `command -v ctf-doctor` 找不到，`/usr/bin/ffuf`、`/usr/bin/sqlmap` 等系统包仍在 PATH。要用完整登记入口，先 `export PATH="/home/godfather/CTF_Lab/Toolchain/bin:$PATH"` 或直接调用 `/home/godfather/CTF_Lab/Toolchain/bin/<tool>`。当前 DSH `bash` 的 PATH 前缀是 `/opt/ctf-tools/bin:$HOME/.local/bin`（`HOME=/root`），只覆盖 `/opt/ctf-tools/bin` 的 21 个入口，不覆盖 `/home/godfather/CTF_Lab/Toolchain/bin` 的 488 个入口。
- **Python 环境**：root 与 `godfather` 的 Python 包不互通；`ctf-venv` 的探针使用 `/home/godfather/CTF_Lab/Environment/venv/bin/python`（pwntools、Crypto、zstandard、fpylll、cypari2、volatility3 等）。angr 在 `/opt/angr/bin/python`。不要用裸 `python3` 推断这些包存在。
- **维护命令**（以 godfather 身份在 WSL）：
  - 改 `/home/godfather/CTF_Lab/Toolchain/scripts/registry.json` → `python3 /home/godfather/CTF_Lab/Toolchain/scripts/gen_bin.py` → `python3 /home/godfather/CTF_Lab/Toolchain/scripts/doctor.py`。
  - 验证入口：`ls /home/godfather/CTF_Lab/Toolchain/bin | wc -l`（当前 488）。
- **文件/系统依赖**：`kali-linux` 由 apt 安装的系统工具在 `/usr/bin`、`/usr/local/bin`；GUI 如 cutter/sonic-visualiser/gtkwave/pulseview 只在桌面会话可用；`pwndbg`、`libc-database`、`how2heap` 等是 path/probe 型条目，需要对应的调试器/仓库存在。

## 3. MCP 与运行时前提

- 本清单里的 MCP 只在 Windows registry 登记 4 个；WSL 的 `angr 8765`、`Ghidra 8766` 等在旧版 `CTFenv/AGENTS.md` 中提到，但**本轮 2026-12-26 doctor-all 只校验了 Windows 注册表和 kali registry（246 项）**；若通过 DSH 的 MCP 连接使用 8765/8766，仍需宿主服务/端口可用（DSH 侧当前另配 angr/ghidra/ida MCP）。
- 从 Windows 直连不到 WSL 的 `127.0.0.1` 服务；需要 `wsl -d kali-linux` 或 stdio 桥。
- 所有 MCP/GUI 的 `DOWN` 只表示当前未运行/未监听，不能据此判为工具损坏。

## 4. 复验与更新

```powershell
# Windows：当前终端（PATH 已含 E:\CTF\Toolchain\bin）
pwsh -File E:\CTF\Toolchain\doctor.ps1
pwsh -File E:\CTF\Toolchain\gen_tools.ps1

# 双侧汇总（Windows + 已登记 WSL）；最近一次输出在 CTFenv
ctf-doctor-all
```

```bash
# WSL kali-linux，以 godfather 身份（否则显式加 PATH）
python3 /home/godfather/CTF_Lab/Toolchain/scripts/doctor.py
python3 /home/godfather/CTF_Lab/Toolchain/scripts/gen_bin.py
```

最近一次记录（`E:\CTF\CTFenv\ctf-doctor-all-2026-12-26.txt`）：

```
Windows:     46 OK / 3 DOWN / 0 FAIL
kali-linux:  246 OK / 0 DOWN / 0 FAIL / 0 SKIP
TOTAL FAIL: 0
```

更新本文件时请同步刷新日期/计数，并保持“目录/配置要求”与 `registry.json`、`TOOLS.md`、doctor 输出一致；不要把工具实体提交进仓库，也不要写入凭据。
