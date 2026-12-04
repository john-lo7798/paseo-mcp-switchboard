# MCP 总控台（MCP Switchboard）

[English](README.md) · [更新日志](CHANGELOG.zh-CN.md)

在每台 Paseo 主机上维护一份 MCP 服务器清单，在 agent 启动时自动把已启用的服务器注入给它。

![MCP 总控台设置界面](assets/settings-servers.png)

## 为什么需要它

Paseo 没有内置统一的 MCP 管理功能，各个 CLI（如 Claude Code、Codex、Antigravity 等）各自维护一套配置文件。这个插件让你在每台 Paseo 主机上只管一份清单：每次交互式 agent 启动时，插件把启用的 MCP 交给 Paseo，由 Paseo 转成对应 provider 的格式并注入，不会去改写任何 CLI 的原生配置文件。

## 安装

需要 Paseo 0.18.2 或更高版本，并在 daemon 上开启插件（在 Paseo 应用中打开 **设置 > 插件 > 开启插件** / **Settings > Plugins > Enable plugins**）。daemon 主机还需要能用 `npm`；安装准备步骤只会安装两个锁定版本的依赖：TOML 解析库（`smol-toml`，用于读取 Codex 配置做重名检查）和零依赖 OAuth 客户端库（`oauth4webapi`）。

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

4. **选择注入到哪些 Provider：** Provider 是全局设置，安装后默认已勾选 `claude`、`codex`、`antigravity`、`better-paseo-antigravity`（这 4 种已实测能收到并调用注入的 MCP）。开着的服务器（包括 Composio MCP）都会注入给已勾选的 Provider；如果一个都不勾，就不会注入给任何 agent，界面也会给出警告。你可以点服务器列表上方的 **管理 Provider**，在弹窗里开关或手动添加 Provider。
5. **OAuth 登录：** 对支持动态客户端注册的远程 Streamable HTTP MCP（如 Notion、Linear），在编辑器里打开 **OAuth 登录**（要求 HTTPS 网址；本机调试允许 `localhost`/`127.0.0.1`），保存后点 **登录**，再点 **在浏览器中授权**。
6. **连接测试：** 对已保存的 HTTP 或 stdio 服务器点 **测试**，可检查连通性并查看第一页工具数。测试 stdio 服务器前会先弹出确认窗（展示目标主机、命令、参数和环境变量键名），点“取消”不会下载或运行任何东西。暂不支持旧版 SSE 的连接测试。
7. **导出配置：** 点 **导出配置**，可将已保存且已启用的条目生成 **Claude JSON**、**Codex TOML** 或 **Antigravity JSON** 文本供手动复制。导出不包含插件保存的 OAuth 凭据（OAuth 条目只导出上游 URL，需要在目标 CLI 里重新登录），但你自己填写在 URL、headers 和 env 里的内容会原样导出。导出不会向磁盘写任何文件。

保存后的改动会对之后新启动或重开的 agent 生效。

## OAuth 登录与本机网关

- **登录方式（桌面与手机/远程）：** 登录分两步点击（**登录** → **在浏览器中授权**）。浏览器和 daemon 在同一台机器上时，授权后会跳回 `127.0.0.1` 自动完成。在手机或别的电脑上授权后，页面打不开是正常的——直接复制浏览器地址栏里的完整网址，回到 Paseo 展开 **从别的设备登录？**，粘贴后点 **完成登录**（需在 10 分钟内完成）。
- **本机网关是什么：** 插件进程内起了一个只监听 `127.0.0.1` 的本机 HTTP 网关。每个 agent 拿到的都是本机网关地址和一个本地口令，该口令只对这个 agent 和对应的 OAuth 服务器有效。真正的 OAuth token 留在插件进程里并自动刷新。点服务器卡片「…」菜单里的 **断开** 会立即中断该服务器已打开的连接，点 **清除全部凭据** 会立即中断所有 OAuth 连接。停用或删除条目后，网关会拒绝发往该条目的新请求。已打开的连接会继续到它自己结束。
- **凭据存在哪：** OAuth 凭据保存在 daemon 主机的 `$PASEO_HOME/plugin-data/mcp-switchboard/credentials.json`（`PASEO_HOME` 默认为 `~/.paseo`，目录权限 `700`，文件权限 `600`，不加密）。本插件按单用户主机设计，同一系统用户下的进程（包括 agent）都能读这个文件。
- **吊销与卸载清理：** 只有你主动点 **断开** 或 **清除全部凭据** 时，插件才会通知服务方吊销授权。编辑、改名、停用或删除条目都不会自动吊销；不再使用的旧授权会列在 **OAuth 凭据** 区域，方便单独断开。卸载插件不会删掉 `credentials.json`，卸载前请先点 **清除全部凭据**，或卸载后手动删除该文件。

## Composio

在总控台设置中启用 **Composio MCP**，填写服务器名称，然后通过浏览器登录，或粘贴 `ak_` 项目密钥。项目密钥来自 Composio 开发者项目，用它连接的账号和网页登录后连接的账号互不相通。打开 **Composio 应用** 可以在顶部查看已连接的应用，也可以搜索应用、查看工具和管理账号。Paseo 守护进程从 `logos.composio.dev` 获取每个尚未缓存的 Logo，请求不带凭据。守护进程在本机把 Logo 画成 PNG，再发给客户端显示。列表独立加载，图标还在加载或取不到、画不出来时显示首字母。先点 **连接账号** 准备链接，再点 **打开授权页** 在浏览器里完成授权。账号改名通过 Composio API 完成，可用性可能随账号类型而异。

有 Composio 凭据的主机会共用一个 Tool Router 会话，每个 agent 拿到的是本机网关地址和只对自己的 Composio 连接有效的本地口令。也可以把 `https://connect.composio.dev/mcp` 单独添加为普通 OAuth 服务器。导出时会跳过 Composio 托管条目。关于工具数据和卸载前如何清理凭据，请参阅概览。

## 规则与限制

- **不注入的场景：** 带 Bots 标签（`paseo-bots.bot`）的 agent、只读打开历史记录，以及未勾选的 provider 都会跳过注入。
- **与 agent 存档或其他插件重名：** 本插件看不到 agent 存档里自带的 MCP，也看不到其他插件注入的 MCP。一旦重名，Paseo 会阻止该 agent 启动，并在报错中写明双方来源。
- **与各 CLI 原生配置重名：** 保存时会只读检查 Claude Code、Codex、Antigravity 的原生配置并提示同名条目。已实测的四种 provider 遇到同名时都只加载一份且不报错，但生效版本不同：
  - `claude`（`~/.claude.json`，含全局和项目级）与 `codex`（`~/.codex/config.toml`）：**插件注入的版本生效**。
  - `antigravity` 与 `better-paseo-antigravity`（`~/.gemini/config/mcp_config.json`）：**原生配置里的版本生效**，插件清单里同名的那条会被悄悄忽略（例如在插件里换了 token，Antigravity 的 agent 仍会用旧值）。
  - 保存时的同名提示就是为了避免这种情况，建议同名服务器只留一处。
- **不支持 MCP 的 provider：** 请只勾选支持 MCP 的 provider，勾选不支持 MCP 的 provider 会导致对应的 agent 启动失败。
- **数据存储：** 服务器清单以及请求头、环境变量里的 token 以明文保存在 daemon 机器的 `~/.paseo/plugin-settings/mcp-switchboard/`（权限 `600`），在 agent 启动时传给已勾选的 provider。
- **连接测试：** 仅测试已保存的配置。stdio 测试会在 daemon 主机上运行保存的命令（最长 60 秒），使用 `npx`、`uvx`、`docker` 等命令时可能下载软件包；执行前会弹窗确认，点“取消”不会下载或运行任何东西。
- **暂不支持与后续计划：** 暂不支持旧版 SSE 的 OAuth 和连接测试、写回各 CLI 的原生配置。

## 开发

```bash
npm install
npm run typecheck
npm test
```

CI 在 Node 22 和 Node 26 上运行类型检查、测试和客户端审计。

本地安装与调试：

```bash
paseo plugin install /absolute/path/to/paseo-mcp-switchboard
paseo plugin reload mcp-switchboard
paseo plugin logs mcp-switchboard
```

## License

[MIT](LICENSE)
