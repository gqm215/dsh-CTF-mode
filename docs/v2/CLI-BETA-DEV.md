# CLI-BETA 本地 dev bundle 挂载（验证用，非发布）

用于在真实 DSH 里验证 `plugins/cli-beta`，测完必须移除。

```powershell
# 1) 建临时包（放在工作区，不提交）
#    tmp/cli-beta-dev/package.json:
#      { "name": "cli-beta-dev", "version": "0.0.1", "private": true, "type": "module",
#        "dsh": { "bundle": { "patch": "./cordis.patch.yml" } } }
#    tmp/cli-beta-dev/cordis.patch.yml:
#      - insert:
#          - id: cli-beta-dev
#            name: ./plugins/cli-beta/index.mjs
#            config:
#              sandbox: 'off'
# 2) 拷插件（beta 依赖 base 的 lib.mjs）
#    plugins/cli-beta/  +  plugins/cli-layer/lib.mjs
# 3) 安装
#    plugin_manager install_bundle target = <abs tmp/cli-beta-dev>
# 4) 新会话/子会话调用 objdump/tshark/efind；确认 summary/facts/artifact
# 5) 移除
#    plugin_manager remove_bundle target = cli-beta-dev
#    删除 node_modules/cli-beta-dev 残留 junction 与 tmp 目录
```

注意：

- 不要在同一个 profile 同时挂 base 的 `cli-layer` 与 beta（工具同名）。
- `sandbox: 'off'` 是验证 launcher/结果契约用的；真实受限模式下 WSL/named-pipe 会被 sandbox 拒绝（见 `CLI-BETA-CONTRACT.md` §4.1）。
- 挂载会改 profile 的 `package.json` 与 node_modules；操作前备份 `package.json`、`cordis.patch.yml`，移除后核对。
