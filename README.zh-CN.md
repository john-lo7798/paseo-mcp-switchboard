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

4. **选择注入到哪些 Provider：** Provider 是全局设置，安装后默认已勾选 `claude`、`codex`、`antigravity`、`better-paseo-antigravity`（这 4 种已实测能收到并调用注入的 MCP）。开着的服务器（包括 Composio MCP）都会注入给已勾选的 Provider。如果一个都不勾，就不会注入给任何 agent，界面也会给出警告。在「Profile 组合」下方的「Provider」区块开关注入，或添加自定义 Provider。列表会随 Paseo 的可用 Provider 更新。已勾选、绑定了默认 Profile 或手动添加的 Provider 即使不可用，也会保留为可移除的条目。
5. **OAuth 登录：** 对支持动态客户端注册的远程 Streamable HTTP MCP（如 Notion、Linear），在编辑器里打开 **OAuth 登录**（要求 HTTPS 网址；本机调试允许 `localhost`/`127.0.0.1`），保存后点 **登录**，再点 **在浏览器中授权**。
6. **连接测试：** 对已保存的 HTTP 或 stdio 服务器点 **测试**，可检查连通性并查看第一页工具数。测试 stdio 服务器前会先弹出确认窗（展示目标主机、命令、参数和环境变量键名），点“取消”不会下载或运行任何东西。暂不支持旧版 SSE 的连接测试。
7. **导出配置：** 点 **导出配置**，勾选要导出的服务器，再复制 **Claude JSON**、**Codex TOML** 或 **Antigravity JSON** 文本。默认勾选已启用的服务器，已停用的也能选。也可以从服务器卡片的「⋯」菜单点「导出」，默认只勾选这一个。导出不包含插件保存的 OAuth 凭据（OAuth 条目只导出上游 URL，需要在目标 CLI 里重新登录），但你自己填写在 URL、headers 和 env 里的内容会原样导出。导出不会向磁盘写任何文件。
8. **管理 Profile：** 在设置页的 **Profile 组合** 区块里，可以直接点 **新建 Profile** 创建开关组合（也可以在新建会话卡片中保存），并对已保存的组合进行编辑开关、改名或删除。

服务器设置保存后，会对之后新启动或重开的 agent 生效。

## 会话内 MCP 开关与 Profile

在运行中的会话、新建会话草稿和新建工作区的输入框工具栏里，空间足够时会显示 **MCP** 小标签；在手机和窄屏上（以及桌面窄窗控件溢出时），入口位于点击输入框模型按钮打开的「智能体设置」面板（或桌面模型选择面板）底部，以整行卡片形式展示。点击入口打开弹窗（桌面端居中显示，手机和窄屏使用宿主底部弹层）：

- **入口状态含义：** 数字表示本插件注入（或将注入）的条目数。在新建会话草稿中关掉部分或全部条目时，小标签改为显示当前开着的开关数（如 `MCP 2/3`、`MCP 0/3`，而非全部打开时显示的预计注入数 `MCP 3`），整行卡片显示「开启 … · 已关 …」或「已全部关闭」。Bot 会话（`paseo-bots.bot`）显示 `–` /「Bot 会话不注入」。当已启用的条目发生异常跳过（OAuth 未登录或已失效、本机网关未启动、Composio 不可用）或已保存的设置与本会话启动时不一致时，会亮一颗琥珀色提示点；手动停用的条目（全局或本会话）、未勾选的 Provider 以及 Bot 会话不会触发提示点。无记录按当前设置推算时带 `~` 前缀，设置不可读时显示红点（小标签显示 `0`，整行显示「不可用」），拉取状态失败时显示 `!` 与红点（弹窗内可点「重试」）。入口不会显示表示「已连上」的假绿灯，因为插件无法获知 Provider 是否真的连接成功。
- **按会话开关（草稿与新建工作区）：** 没有手动改开关或自动套用 Profile 时，新会话会打开所有已启用的服务器。在新建会话草稿里（已选模型且对应 Provider 已勾选时），可以只为这一个新会话单独开关本插件的每个 MCP（含托管 Composio）；关掉的条目在任何情况下都不会注入。设置里停用的条目不能在这里拨动；未登录或已失效的 OAuth 以及暂时不可用的 Composio 只要在设置里是启用状态，仍可拨动。会话打开后（或新建工作区开始创建、metadata 锁定后），开关不可再改、卡片转为只读，被关掉的条目会标明「本会话已关闭」。
- **Profile：** 既可以在新建会话的 MCP 卡片里调整开关后「存为 Profile」，也可以直接在设置页的 **Profile 组合** 区块点「新建 Profile」（弹窗内先起名再拨开关，默认全部打开）；两种方式在开关全开或与已有 Profile 的开关组合完全相同时都不能保存。在新建会话的 MCP 卡片里，还可以一键套用已保存的 Profile（或切回「全部打开」），或在套用某个 Profile 并调整开关后点「更新「…」」覆盖它（覆盖前会弹出确认）。在设置页的 **Profile 组合** 区块可以「编辑开关」、改名或删除；「编辑开关」里，设置中停用的条目保持只读并保留原值，已删除服务器的残留记录会在保存时自动清理。每个会话只在 agent 的 `metadata` 里保存一份关闭名单副本，不引用 Profile，因此之后修改或删除 Profile 不会影响已打开的会话。
- **本插件注入：** 准确展示本会话实际注入和跳过的条目、类型（**普通** / **OAuth** / **Composio**）以及跳过原因，Bot 会话会明确提示不注入。当条目达到 8 个及以上时，列表上方会出现搜索框按名称过滤（设置页的「新建 Profile」和「编辑开关」弹窗达到 8 个及以上时同样显示搜索框）。新建会话草稿按当前开关显示预计注入的条目（未选模型时会提示先选择模型）。若运行中会话暂无注入记录（例如插件重载后尚未重开，或超过内存 50 条记录上限被淘汰），会按当前设置推算并标明「推算」。若设置改过、和本会话记录对不上，顶部会提示「重启会话后生效」。
- **原生配置：** 只读读取当前 Provider 对应 CLI 配置文件里的 MCP 名称（`claude` 读 `~/.claude.json` 含对应项目配置、`codex` 读 `~/.codex/config.toml`、`antigravity` / `better-paseo-antigravity` 读 `~/.gemini/config/mcp_config.json`），草稿未选模型时显示全部三份配置文件里的名字。该分组标明「推测 · 可能不全」，会标出与总控台条目同名的冲突项，并提示无法读取的文件。宽屏下弹窗底部提供「打开 MCP 总控台设置」按钮；当入口位于 Paseo 自己的弹层里时（手机、窄屏及部分中等宽度），底部改为一行文字说明设置在哪里。
- **这里看不到的：** Paseo 自带的、其他插件注入的、项目 `.mcp.json` 里的、CLI 插件自带的 MCP，以及 `codex_apps` 都不会在这里显示；也不显示实际连接是否成功。

### 按 Provider 设置默认 Profile

保存一个 Profile 后，在「Provider」区块里为已开启注入的 Provider 选择默认 Profile，自定义 Provider 也适用。关闭注入会保留默认设置，重新开启后恢复生效。移除自定义 Provider 或删除 Profile 时，会一起清除关联的默认设置。

在 Paseo 界面新建或通过 Paseo MCP 派出的会话中，依次采用草稿 MCP 卡片的手动选择、Provider 默认、所有已启用的服务器全部打开。默认 Profile 已被删除时，同样会全部打开。草稿卡片直接预览当前 Provider 的默认 Profile，直到你拨动开关或选了其他组合。有注入记录的运行中卡片会显示「已自动套用「X」· 来自 codex 默认」之类的来源。

## OAuth 登录与本机网关

- **登录方式（桌面与手机/远程）：** 登录分两步点击（**登录** → **在浏览器中授权**）。浏览器和 daemon 在同一台机器上时，授权后会跳回 `127.0.0.1` 自动完成。在手机或别的电脑上授权后，页面打不开是正常的——直接复制浏览器地址栏里的完整网址，回到 Paseo 展开 **从别的设备登录？**，粘贴后点 **完成登录**（需在 10 分钟内完成）。
- **本机网关是什么：** 插件进程内起了一个只监听 `127.0.0.1` 的本机 HTTP 网关。每个 agent 拿到的都是本机网关地址和一个本地口令，该口令只对这个 agent 和对应的 OAuth 服务器有效。真正的 OAuth token 留在插件进程里并自动刷新。点服务器卡片「…」菜单里的 **断开** 会立即中断该服务器已打开的连接，点 **清除全部凭据** 会立即中断所有 OAuth 连接。停用或删除条目后，网关会拒绝发往该条目的新请求。已打开的连接会继续到它自己结束。
- **凭据存在哪：** OAuth 和 Composio 凭据保存在 daemon 主机的 `$PASEO_HOME/plugin-data/mcp-switchboard/credentials.json`（`PASEO_HOME` 默认为 `~/.paseo`，目录权限 `700`，文件权限 `600`，不加密）。本插件按单用户主机设计，同一系统用户下的进程（包括 agent）都能读这个文件。
- **吊销与卸载清理：** 只有你主动点 **断开** 或 **清除全部凭据** 时，插件才会通知服务方吊销授权。编辑、改名、停用或删除条目都不会自动吊销；不再使用的旧授权会列在 **OAuth 凭据** 区域，方便单独断开。卸载插件不会删掉 `credentials.json`，卸载前请先点 **清除全部凭据**（会一并清除 OAuth 凭据、Composio 凭据及 Composio 项目用户 ID），或卸载后手动删除该文件。

## Composio

在总控台设置中启用 **Composio MCP**，填写服务器名称，然后通过浏览器登录，或粘贴 `ak_` 项目密钥。浏览器登录依赖 Composio 的内部 CLI 接口，已连接账号与 Claude.ai、ChatGPT 里的 Composio For You 集成互通；`ak_` 项目密钥来自 Composio 开发者项目，用它连接的账号和网页登录后连接的账号互不相通。打开 **Composio 应用** 可以在顶部查看已连接的应用，也可以搜索应用、查看工具和管理账号。Paseo 守护进程从 `logos.composio.dev` 获取每个尚未缓存的 Logo，请求不带凭据。守护进程在本机把 Logo 画成 PNG，再发给客户端显示。列表独立加载，图标还在加载或取不到、画不出来时显示首字母。先点 **连接账号** 准备链接，再点 **打开授权页** 在浏览器里完成授权。账号改名通过 Composio API 完成，可用性可能随账号类型而异。

有 Composio 凭据的主机会共用一个 Tool Router 会话，每个 agent 拿到的是本机网关地址和只对自己的 Composio 连接有效的本地口令。也可以把 `https://connect.composio.dev/mcp` 单独添加为普通 OAuth 服务器。导出时会跳过 Composio 托管条目。

- **数据流向与额度说明：** 工具调用的参数和结果都会经过 Composio 服务器。Composio 保管关联应用的 OAuth token，默认工具调用日志最长保留一年；付费方案对覆盖的内容提供零数据保留（ZDR）。For You 免费个人方案标注每月 10,000 次工具调用，额度用完后会受限。[数据处理](https://docs.composio.dev/docs/security/token-custody) · [零数据保留](https://docs.composio.dev/docs/security/zero-data-retention) · [For You 价格](https://composio.dev/pricing/for-you)
- **登录链接与退出：** 浏览器登录链接在最长 10 分钟内相当于密码，其中的 `cliKey` 可能留在浏览器历史记录里，请勿分享。API key 和 Tool Router 会话网址保存在 `$PASEO_HOME/plugin-data/mcp-switchboard/credentials.json` 中。退出 Composio 会删除本机 Composio 凭据，并请求关闭 Tool Router 会话、请求吊销个人密钥（项目密钥在其他地方仍有效）。卸载插件前请先点 **清除全部凭据**，或卸载后手动删除 `credentials.json`。

## 规则与限制

- **不注入的场景：** 带 Bots 标签（`paseo-bots.bot`）的 agent、只读打开历史记录，以及未勾选的 provider 都会跳过注入。自动套用可能在创建 Bot 会话时写入关闭名单，打开该会话时总控台仍会跳过所有 MCP 注入。
- **与 agent 存档或其他插件重名：** 本插件看不到 agent 存档里自带的 MCP，也看不到其他插件注入的 MCP。一旦重名，Paseo 会阻止该 agent 启动，并在报错中写明双方来源。
- **与各 CLI 原生配置重名：** 保存时会只读检查 Claude Code、Codex、Antigravity 的原生配置并提示同名条目。已实测的四种 provider 遇到同名时都只加载一份且不报错，但生效版本不同：
  - `claude`（`~/.claude.json`，含全局和项目级）与 `codex`（`~/.codex/config.toml`）：**插件注入的版本生效**。
  - `antigravity` 与 `better-paseo-antigravity`（`~/.gemini/config/mcp_config.json`）：**原生配置里的版本生效**，插件清单里同名的那条会被悄悄忽略（例如在插件里换了 token，Antigravity 的 agent 仍会用旧值）。
  - 保存时的同名提示就是为了避免这种情况，建议同名服务器只留一处。
- **不支持 MCP 的 provider：** 请只勾选支持 MCP 的 provider，勾选不支持 MCP 的 provider 会导致对应的 agent 启动失败。
- **数据存储** — 服务器清单、已保存的 **Profile**、Provider 默认设置以及请求头、环境变量里的 token 以明文保存在 daemon 机器的 `$PASEO_HOME/plugin-settings/mcp-switchboard/`（`PASEO_HOME` 默认为 `~/.paseo`，权限 `600`）。Agent 启动时，启用的条目会传给已勾选的 Provider。
- **会话状态隐私与卸载残留** — 插件会在 agent 的 `metadata` 里写入随机标识 `mcpSwitchboardTag` 来对应会话，并在草稿中手动改开关或自动套用 Profile 时写入关闭名单 `mcpSwitchboardDisabled`（只存服务器 ID）。卸载插件后，这两个键会留在已有 agent 的 metadata 里。每个会话的注入记录及其显示的自动套用来源名称只存在 daemon 内存中（最多保留 50 条，插件重载后清空）。弹窗不显示 URL、headers、env 值或 token，从原生配置文件里只读取服务器名称。
- **默认 Profile 的数据流向** — 创建会话时，总控台用当前 Provider ID 和已保存的设置解析默认 Profile，把关闭的服务器 ID 复制到新会话。这项功能不读取 Paseo 的智能体配置或系统提示词。
- **从 0.9 升级** — 设置格式仍为版本 `2`。读取时会丢弃 Agent 配置绑定，下次保存后该字段从文件中移除。已保存的 Profile 和 Provider 默认设置会保留。
- **降级**
  - **原地装回 0.8.x** — 在 0.8.x 里保存一次设置会清除 Provider 默认设置，已保存的 Profile 本身会保留。
  - **原地装回 0.7.x** — 在 0.7.x 里保存一次设置会清除已保存的 Profile 和 Provider 默认设置。在 0.7.x 里重开会话时也会忽略按会话关闭的名单。
  - **先卸载再安装** — 卸载插件会删除插件的设置目录，服务器清单、Profile 和 Provider 默认设置都会丢失（`credentials.json` 会保留）。
- **弹层与窄屏下的设置跳转限制：** 当 MCP 入口位于 Paseo 自己的弹层里时（手机、窄屏及部分中等宽度），卡片底部不再提供「打开 MCP 总控台设置」跳转按钮，改为一行文字说明设置在哪里，原因是 Paseo 宿主的弹层不会随页面跳转关闭、会挡住设置页（上游 issue：`getpaseo/paseo#12078`）。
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
