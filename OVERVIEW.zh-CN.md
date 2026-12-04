MCP 总控台让你在每台 Paseo 主机上维护一份 MCP 服务器清单，在 agent 启动时把已启用的服务器注入给它。

## 工作方式

当已勾选的 provider 启动交互式 agent 时，Paseo 会把清单中启用的服务器直接传给该 provider。已在 `claude`、`codex`、`antigravity` 和 `better-paseo-antigravity` 四种 provider 上实测能收到并调用注入的 MCP。

Provider 是全局设置：安装后默认已勾选 `claude`、`codex`、`antigravity` 和 `better-paseo-antigravity`，开着的服务器（包括 Composio MCP）都会注入给已勾选的 provider；如果一个都不勾，就不会注入给任何 agent，设置页也会显示警告。带 Bots 标签（`paseo-bots.bot`）的 agent 以及仅查看历史的打开会跳过注入。插件不会写回各 CLI 的原生配置文件。

## 设置

打开 **设置 → 插件 → MCP Switchboard**（也可以按 Cmd+K，Windows/Linux 为 Ctrl+K，搜索 “MCP” 直达），可以添加、编辑或开关 stdio、HTTP 和 SSE 服务器；也可以粘贴 JSON（含 `mcpServers` 或以服务器名为键的对象），预览有效条目并自动跳过清单中已有的同名条目。

对已保存的 HTTP 或 stdio 服务器点击 **测试**，可以验证连通性并查看第一页工具数。点击 **导出配置**，可将已保存且已启用的条目生成 Claude JSON、Codex TOML 或 Antigravity JSON 文本供复制——导出只生成文本，不会写任何文件。

对支持动态客户端注册的 Streamable HTTP 服务器（如 Notion、Linear），可在编辑器里开启 **OAuth 登录**（要求 HTTPS 网址；本机调试允许 `localhost` 和 `127.0.0.1`）。保存后先点 **登录**，再点 **在浏览器中授权**。在手机或远程浏览器上授权后页面打不开是正常的——复制浏览器地址栏里的完整网址，回到 Paseo 展开 **从别的设备登录？**，粘贴并在 10 分钟内完成登录。导出的 OAuth 条目只包含上游 URL，不含 token，需要在目标 CLI 里自己登录。

可以点服务器列表上方的 **管理 Provider** 在弹窗里开关或手动添加 provider，但请只勾选支持 MCP 的 provider，勾选不支持 MCP 的 provider 会导致对应的 agent 启动失败。需要 Paseo 0.18.2 或更高版本。

## Composio

在设置中启用 **Composio MCP**，填写服务器名称，然后通过浏览器登录，或粘贴 `ak_` 项目密钥。项目密钥来自 Composio 开发者项目，用它连接的账号和网页登录后连接的账号互不相通。应用列表可以用来查看工具和连接或断开账号。网页登录依赖 Composio 的内部 CLI 接口，项目密钥可作为备用方式。也可以把 `https://connect.composio.dev/mcp` 单独添加为普通 OAuth 服务器。导出会跳过 Composio 托管条目。

工具调用的参数和结果都会经过 Composio。Composio 保管关联应用的 OAuth token，默认的工具调用日志最长保留一年。付费方案提供零数据保留（ZDR），适用于该功能覆盖的调用内容。For You 免费个人方案标注每月 10,000 次工具调用，额度用完后会受限。网页登录与 Claude.ai、ChatGPT 里的 Composio For You 集成共享已连接账号。浏览 Composio 应用目录时，列表和图标分别加载。对每个尚未缓存的图标，Paseo 守护进程请求 `https://logos.composio.dev/api/<slug>`，只发送应用 slug，请求不带凭据。守护进程在本机把取到的 Logo 画成 PNG，缓存在内存里，再发给客户端显示。图标还在加载，或取不到、画不出来时，客户端显示首字母。[数据处理](https://docs.composio.dev/docs/security/token-custody) · [零数据保留](https://docs.composio.dev/docs/security/zero-data-retention) · [For You 价格](https://composio.dev/pricing/for-you)

网页登录链接在最长十分钟内相当于密码，其中的 `cliKey` 可能留在浏览器历史里，请勿分享。API key 和 Tool Router 会话网址保存在 daemon 主机的凭据文件中。退出 Composio 会删除本机的 Composio 凭据，并请求关闭 Tool Router 会话、请求吊销个人密钥。项目密钥仍然有效。卸载会留下本机凭据文件，卸载前可用 **清除全部凭据** 彻底移除 Composio 凭据和项目用户 ID。

## 数据、重名与限制

- **存储与数据流向：** 服务器清单以及请求头、环境变量里的 token 会以明文存在 daemon 机器的插件设置文件里（`~/.paseo/plugin-settings/mcp-switchboard/`，权限 `600`），启动 agent 时交给对应的 provider，不会写入各 CLI 的原生配置。
- **OAuth 凭据与本机网关：** OAuth 凭据保存在 daemon 主机的 `$PASEO_HOME/plugin-data/mcp-switchboard/credentials.json`（默认 `PASEO_HOME` 为 `~/.paseo`，目录权限 `700`，文件权限 `600`，明文不加密）。agent 通过 `127.0.0.1` 上的本机 HTTP 网关和本地口令访问 MCP，真正的 OAuth token 留在插件进程里并自动刷新。只有点服务器卡片「…」菜单里的 **断开** 或 **清除全部凭据** 才会通知服务方吊销授权（编辑、改名、停用或删除条目都不会自动吊销；不再使用的旧授权会列在 **OAuth 凭据** 区域）。本功能按单用户主机设计，同一系统用户下的进程可以读取凭据文件。卸载插件后该文件会留在磁盘上，卸载前请先点 **清除全部凭据**，或卸载后手动删除。
- **原生配置同名提示：** 保存时会只读检查 daemon 机器上 Claude Code、Codex 和 Antigravity 的原生配置，遇到同名条目会给出提示。同名时四种已实测的 provider 都只加载一份且不报错，但生效的版本不同：在 `claude`（`~/.claude.json`，含全局和项目级）和 `codex`（`~/.codex/config.toml`）中，插件注入的版本生效；在 `antigravity` 和 `better-paseo-antigravity`（`~/.gemini/config/mcp_config.json`）中，原生配置里的版本生效，插件清单中的同名条目会被悄悄忽略（例如在插件里换了 token，Antigravity 的 agent 仍会用旧值）。保存时的同名提示正是为了避免这种情况，建议同名服务器只留一处。
- **与 agent 存档或其他插件重名：** 插件看不到 agent 存档里自带的 MCP，也看不到其他插件注入的 MCP；如果与它们重名，Paseo 会让该 agent 启动失败，并在报错中写明双方来源。
- **连接测试与软件下载：** 测试已保存的 stdio 服务器会在 daemon 主机上运行该命令（最长 60 秒，超时后自动终止该进程及其子进程）。当命令为 `npx`、`uvx`、`bunx`、`pnpm dlx` 或 `docker` 等时，可能从 npm、PyPI 或镜像仓库下载并运行软件包。执行前始终会弹出确认窗，点“取消”不会下载或运行任何东西。
- **暂不支持：** 旧版 SSE 的 OAuth 和连接测试、写回各 CLI 的原生配置。
