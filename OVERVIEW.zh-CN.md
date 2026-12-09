在每台 Paseo 主机上统一管一份 MCP 清单给多家 agent 共用，自带 Profile、OAuth 登录和 Composio 集成，不改任何 CLI 的原生配置文件。

## 亮点

- **不碰原生配置：** 只在 Paseo 启动 agent 时注入已启用的服务器；各家原生配置文件只在保存时只读检查重名，绝不改写。
- **一份清单，多家共用：** 安装即默认勾选 `claude`、`codex`、`antigravity`、`better-paseo-antigravity`，也支持手动添加自定义 Provider。
- **会话内开关与 Profile：** 新建会话前可单独开关每个 MCP、保存和复用 **Profile**、按 Provider 设默认 Profile；运行中的会话可只读查看注入状态。
- **更安全的 OAuth 登录：** 真正的 token 留在插件里自动刷新，不交给 agent，agent 只连本机 `127.0.0.1` 网关并拿本地口令；手机端支持粘贴回调网址完成登录。
- **内置 Composio：** 浏览器登录（或填 `ak_` 项目密钥）就能在设置页里逛应用目录、看工具列表、管理关联账号。
- **导入、测试、导出一步到位：** 支持 **stdio / HTTP / SSE**；支持 JSON 批量导入、一键测连通性，也能勾选服务器导出为 Claude JSON、Codex TOML 或 Antigravity JSON 文本。

## 快速上手

1. 打开 **设置 → 插件 → MCP 总控台**（或按 `Cmd+K` / `Ctrl+K` 搜索 “MCP” 直达）。
2. 点 **添加服务器** 或 **导入 JSON**，录入你的 **stdio**、**HTTP** 或 **SSE** 服务器。
3. 对已保存的 HTTP 或 stdio 服务器点 **测试**，检查连通性并看第一页工具。
4. 需要 OAuth 的服务器，在编辑器里开启 **OAuth 登录**、保存后去浏览器授权；要用 Composio，打开 **Composio MCP** 并登录。
5. 在 **Provider** 区块决定注入给哪些 Provider，或给它们选一个默认 **Profile**。
6. 新建会话发消息前，点 **MCP** 入口就能按会话开关服务器或套用/保存 **Profile**；想把配置带出 Paseo，点 **导出配置** 复制即可。

## 数据与安全

- **本机明文存储：** 设置、Profile、请求头和环境变量明文存在 daemon 主机的 `$PASEO_HOME/plugin-settings/mcp-switchboard/`（`PASEO_HOME` 默认 `~/.paseo`，权限 `600`）；OAuth 与 Composio 凭据明文存在 `$PASEO_HOME/plugin-data/mcp-switchboard/credentials.json`（目录 `700`、文件 `600`，按单用户主机设计）。
- **卸载前先清凭据：** 卸载插件不会删掉 `credentials.json`，卸载前请先点 **清除全部凭据**，或之后手动删除该文件。
- **OAuth token 不交给 agent：** 真正的 OAuth token 只留在插件进程内，agent 只通过本机 `127.0.0.1` 网关访问。
- **Composio 数据流向：** 通过 Composio 调用工具时，参数和结果都会经过 Composio 服务器，关联应用的授权 token 也由 Composio 保管。
- **stdio 测试先确认：** 测试 stdio 服务器会在 daemon 主机上运行该命令（最长 60 秒），执行前一定会先弹窗确认。

## 限制

- 需要 **Paseo 0.18.2** 及以上版本；请只勾选支持 MCP 的 Provider。
- 暂不支持：旧版 SSE 的 OAuth 登录与连接测试、写回各 CLI 的原生配置文件。

详细说明（重名冲突规则、降级说明、Composio 额度与日志策略、metadata 残留键名等）见 [README](https://github.com/john-lo7798/paseo-mcp-switchboard/blob/main/README.zh-CN.md)。
