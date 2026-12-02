MCP 总控台让你在每台 Paseo 主机上维护一份 MCP 服务器清单，在 agent 启动时把已启用的服务器注入给它。

## 工作方式

当已勾选的 provider 启动交互式 agent 时，Paseo 会把清单中启用的服务器直接传给该 provider。已在 `claude`、`codex`、`antigravity` 和 `better-paseo-antigravity` 四种 provider 上实测能收到并调用注入的 MCP。

插件只给设置中勾选的 provider 注入，带 Bots 标签（`paseo-bots.bot`）的 agent 以及仅查看历史的打开会跳过注入。插件不会写回各 CLI 的原生配置文件。

## 设置

打开 **设置 → 插件 → MCP Switchboard**，可以添加、编辑或开关 stdio、HTTP 和 SSE 服务器；也可以粘贴 JSON（含 `mcpServers` 或以服务器名为键的对象），预览有效条目并自动跳过清单中已有的同名条目。

在 **Provider** 区域请只勾选支持 MCP 的 provider，勾选不支持 MCP 的 provider 会导致对应的 agent 启动失败。需要 Paseo 0.18.2 或更高版本。

## 数据、重名与限制

- **存储与数据流向：** 服务器清单以及请求头、环境变量里的 token 会以明文存在 daemon 机器的插件设置文件里（`~/.paseo/plugin-settings/mcp-switchboard/`，权限 `600`），启动 agent 时交给对应的 provider，不会写入各 CLI 的原生配置。
- **原生配置同名提示：** 保存时会只读检查 daemon 机器上 Claude Code、Codex 和 Antigravity 的原生配置，遇到同名条目会给出提示。在 Claude Code 中实测，插件注入的版本会覆盖本地配置（如 `~/.claude.json`）里的同名 MCP，只加载一份且不报错，因此该提示只是建议只留一处。
- **与 agent 存档或其他插件重名：** 插件看不到 agent 存档里自带的 MCP，也看不到其他插件注入的 MCP；如果与它们重名，Paseo 会让该 agent 启动失败，并在报错中写明双方来源。
- **暂不支持：** OAuth 浏览器登录（计划在下一版支持）、连接测试、写回各 CLI 的原生配置。
