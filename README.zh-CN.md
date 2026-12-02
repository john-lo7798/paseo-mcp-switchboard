# MCP 总控台（MCP Switchboard）

[English](README.md)

在每台 Paseo 主机上维护一份 MCP 服务器清单，在 agent 启动时自动把已启用的服务器注入给它。

![MCP 总控台设置界面](assets/settings-servers.png)

## 为什么需要它

Paseo 没有内置统一的 MCP 管理功能，各个 CLI（如 Claude Code、Codex、Antigravity 等）各自维护一套配置文件。这个插件让你在每台 Paseo 主机上只管一份清单：每次交互式 agent 启动时，插件把启用的 MCP 交给 Paseo，由 Paseo 转成对应 provider 的格式并注入，不会去改写任何 CLI 的原生配置文件。

## 安装

需要 Paseo 0.18.2 或更高版本，并在 daemon 上开启插件（在 Paseo 应用中打开 **设置 > 插件 > 开启插件** / **Settings > Plugins > Enable plugins**）。daemon 主机还需要能用 `npm`；安装准备步骤只会安装锁定版本的 TOML 解析库（`smol-toml`），用来读取 Codex 配置做重名检查。

插件中心上架后可直接安装：

```bash
paseo plugin add john-lo7798/paseo-mcp-switchboard
```

从 GitHub 直接安装：

```bash
paseo plugin add git:john-lo7798/paseo-mcp-switchboard
```

也可以在 Paseo 应用的 **设置 > 插件**（**Settings > Plugins**）里直接安装。

## 使用

1. 打开 **设置 > 插件 > MCP Switchboard**（中文界面显示为 **MCP 总控台**），也可以按 Cmd+K（Windows/Linux 为 Ctrl+K）搜索 “MCP” 直达。
2. 新增、编辑、启用或停用 **stdio**、**HTTP**、**SSE** 类型的 MCP 服务器。
3. 支持批量导入：粘贴包含 `mcpServers` 的 JSON（或直接粘贴以服务器名为键的对象），界面会预览有效条目，并自动跳过清单里已有的同名条目：

```json
{
  "mcpServers": {
    "filesystem": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-filesystem", "/path/to/dir"]
    },
    "my-api": {
      "type": "http",
      "url": "https://api.example.com/mcp",
      "headers": {
        "Authorization": "Bearer YOUR_TOKEN"
      }
    }
  }
}
```

4. 在 **Provider** 区域勾选需要注入的 provider。默认勾选 `claude`、`codex`、`antigravity`、`better-paseo-antigravity`（这 4 种已实测能收到并调用注入的 MCP）。
5. **连接测试：** 对已保存的 HTTP 或 stdio 服务器点 **测试**，可检查连通性并查看第一页工具数。测试 stdio 服务器前会先弹出确认窗（展示目标主机、命令、参数和环境变量键名），点“取消”不会下载或运行任何东西。暂不支持旧版 SSE 的连接测试。
6. **导出配置：** 点 **导出配置**，可将已保存且已启用的条目生成 **Claude JSON**、**Codex TOML** 或 **Antigravity JSON** 文本供手动复制，不会向磁盘写任何文件。

保存后的改动会对之后新启动或重开的 agent 生效。

## 规则与限制

- **不注入的场景：** 带 Bots 标签（`paseo-bots.bot`）的 agent、只读打开历史记录，以及未勾选的 provider 都会跳过注入。
- **与 agent 存档或其他插件重名：** 本插件看不到 agent 存档里自带的 MCP，也看不到其他插件注入的 MCP。一旦重名，Paseo 会阻止该 agent 启动，并在报错中写明双方来源。
- **与各 CLI 原生配置重名：** 保存时会只读检查 Claude Code、Codex、Antigravity 的原生配置并提示同名条目。已实测的四种 provider 遇到同名时都只加载一份且不报错，但生效版本不同：
  - `claude`（`~/.claude.json`，含全局和项目级）与 `codex`（`~/.codex/config.toml`）：**插件注入的版本生效**。
  - `antigravity` 与 `better-paseo-antigravity`（`~/.gemini/config/mcp_config.json`）：**原生配置里的版本生效**，插件清单里同名的那条会被悄悄忽略（例如在插件里换了 token，Antigravity 的 agent 仍会用旧值）。
  - 保存时的同名提示就是为了避免这种情况，建议同名服务器只留一处。
- **不支持 MCP 的 provider：** 请只勾选支持 MCP 的 provider，勾选不支持 MCP 的 provider 会导致对应的 agent 启动失败。
- **数据存储：** 服务器清单以及请求头、环境变量里的 token 以明文保存在 daemon 机器的 `~/.paseo/plugin-settings/mcp-switchboard/`（权限 `600`），在 agent 启动时传给已勾选的 provider。
- **连接测试：** 仅测试已保存的配置（有草稿改动需先保存）。stdio 测试会在 daemon 主机上运行保存的命令（最长 60 秒），使用 `npx`、`uvx`、`docker` 等命令时可能下载软件包；执行前会弹窗确认，点“取消”不会下载或运行任何东西。
- **暂不支持与后续计划：** 暂不支持 OAuth 浏览器登录、Composio 集成、旧版 SSE 连接测试、写回各 CLI 的原生配置。OAuth 登录（0.3.0）与 Composio 集成（0.4.0）已在计划中。

## 开发

```bash
npm install
npm run typecheck
npm test
```

本地安装与调试：

```bash
paseo plugin install /absolute/path/to/paseo-mcp-switchboard
paseo plugin reload mcp-switchboard
paseo plugin logs mcp-switchboard
```

## License

[MIT](LICENSE)
