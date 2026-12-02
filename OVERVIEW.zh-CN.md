MCP 总控台让你在每台 Paseo 主机上维护一份 MCP 服务器清单，在 agent 启动时把已启用的服务器注入给它。

## 工作方式

当已勾选的 provider 启动交互式 agent 时，Paseo 会把清单中启用的服务器直接传给该 provider。已在 `claude`、`codex`、`antigravity` 和 `better-paseo-antigravity` 四种 provider 上实测能收到并调用注入的 MCP。

插件只给设置中勾选的 provider 注入，带 Bots 标签（`paseo-bots.bot`）的 agent 以及仅查看历史的打开会跳过注入。插件不会写回各 CLI 的原生配置文件。

## 设置

打开 **设置 → 插件 → MCP Switchboard**（也可以按 Cmd+K，Windows/Linux 为 Ctrl+K，搜索 “MCP” 直达），可以添加、编辑或开关 stdio、HTTP 和 SSE 服务器；也可以粘贴 JSON（含 `mcpServers` 或以服务器名为键的对象），预览有效条目并自动跳过清单中已有的同名条目。

对已保存的 HTTP 或 stdio 服务器点击 **测试**，可以验证连通性并查看第一页工具数。点击 **导出配置**，可将已保存且已启用的条目生成 Claude JSON、Codex TOML 或 Antigravity JSON 文本供复制——导出只生成文本，不会写任何文件。

对支持动态客户端注册的 Streamable HTTP 服务器（如 Notion、Linear），可在编辑器里开启 **OAuth 登录**（要求 HTTPS 网址；本机调试允许 `localhost` 和 `127.0.0.1`）。保存后先点 **登录**，再点 **在浏览器中授权**。在手机或远程浏览器上授权后页面打不开是正常的——复制浏览器地址栏里的完整网址，回到 Paseo 展开 **从别的设备登录？**，粘贴并在 10 分钟内完成登录。导出的 OAuth 条目只包含上游 URL，不含 token，需要在目标 CLI 里自己登录。

在 **Provider** 区域请只勾选支持 MCP 的 provider，勾选不支持 MCP 的 provider 会导致对应的 agent 启动失败。需要 Paseo 0.18.2 或更高版本。

## 数据、重名与限制

- **存储与数据流向：** 服务器清单以及请求头、环境变量里的 token 会以明文存在 daemon 机器的插件设置文件里（`~/.paseo/plugin-settings/mcp-switchboard/`，权限 `600`），启动 agent 时交给对应的 provider，不会写入各 CLI 的原生配置。
- **OAuth 凭据与本机网关：** OAuth 凭据保存在 daemon 主机的 `$PASEO_HOME/plugin-data/mcp-switchboard/credentials.json`（默认 `PASEO_HOME` 为 `~/.paseo`，目录权限 `700`，文件权限 `600`，明文不加密）。agent 通过 `127.0.0.1` 上的本机 HTTP 网关和本地口令访问 MCP，真正的 OAuth token 留在插件进程里并自动刷新。只有点 **断开** 或 **清除全部凭据** 才会通知服务方吊销授权（编辑、改名、停用或删除条目都不会自动吊销；不再使用的旧授权会列在 **OAuth 凭据** 区域）。本功能按单用户主机设计，同一系统用户下的进程可以读取凭据文件。卸载插件后该文件会留在磁盘上，卸载前请先点 **清除全部凭据**，或卸载后手动删除。
- **原生配置同名提示：** 保存时会只读检查 daemon 机器上 Claude Code、Codex 和 Antigravity 的原生配置，遇到同名条目会给出提示。同名时四种已实测的 provider 都只加载一份且不报错，但生效的版本不同：在 `claude`（`~/.claude.json`，含全局和项目级）和 `codex`（`~/.codex/config.toml`）中，插件注入的版本生效；在 `antigravity` 和 `better-paseo-antigravity`（`~/.gemini/config/mcp_config.json`）中，原生配置里的版本生效，插件清单中的同名条目会被悄悄忽略（例如在插件里换了 token，Antigravity 的 agent 仍会用旧值）。保存时的同名提示正是为了避免这种情况，建议同名服务器只留一处。
- **与 agent 存档或其他插件重名：** 插件看不到 agent 存档里自带的 MCP，也看不到其他插件注入的 MCP；如果与它们重名，Paseo 会让该 agent 启动失败，并在报错中写明双方来源。
- **连接测试与软件下载：** 测试已保存的 stdio 服务器会在 daemon 主机上运行该命令（最长 60 秒，超时后自动终止该进程及其子进程）。当命令为 `npx`、`uvx`、`bunx`、`pnpm dlx` 或 `docker` 等时，可能从 npm、PyPI 或镜像仓库下载并运行软件包。执行前始终会弹出确认窗，点“取消”不会下载或运行任何东西。
- **暂不支持：** Composio 集成（尚未实现，计划在 0.4.0）、旧版 SSE 的 OAuth 和连接测试、写回各 CLI 的原生配置。
