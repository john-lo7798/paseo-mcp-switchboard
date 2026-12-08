在每台 Paseo 主机上统一管理一份 MCP 服务器清单给多家 agent 共用，内置 OAuth 登录和 Composio 集成，全程不改任何 CLI 的原生配置文件。

## 亮点

- **不碰原生配置：** 只在 Paseo 启动 agent 时注入，也只在 Paseo 里生效。关掉某个服务器或插件后，之后启动的 agent 就不再收到它，各家原生配置文件保持干净（仅在保存时**只读**检查同名冲突）。
- **一份清单，多家共用：** 同一份清单同时注入多个 Provider（`claude`、`codex`、`antigravity`、`better-paseo-antigravity`，也支持手动添加自定义 Provider ID），全局 **Provider** 开关安装即默认勾选这 4 个。
- **完整的日常管理：** 支持 **stdio / HTTP / SSE**；支持粘贴 JSON 批量导入（自动跳过已有重名条目）、一键测试连通性（stdio 会先弹确认窗），以及将勾选的服务器导出为 **Claude JSON**、**Codex TOML** 或 **Antigravity JSON** 文本供复制（只生成文本，不写文件）。
- **更省心的 OAuth 登录：** 真正的 OAuth token 不会交给 agent，agent 只拿到本机 `127.0.0.1` 网关地址和本地口令，token 由插件自动刷新；手机或远程浏览器可通过粘贴回调网址完成登录。
- **内置 Composio 集成：** 浏览器登录即可在设置页里浏览应用目录、查看工具、连接和管理关联账号。
- **会话内 MCP 开关与 Profile：** 在运行中的会话、草稿和新建工作区提供 **MCP** 入口——宽屏显示在输入框旁，输入框放不下时在模型选择面板底部，手机和窄屏在「智能体设置」面板底部——新建会话前可直接按会话开关本插件的 MCP 并套用、保存或更新 **Profile**（也可在设置页直接新建），运行中会话保持只读，展示实际注入/跳过状态、原生配置推测、重启生效提醒，宽屏下还可直达设置。
- **三端通用、状态直观：** 服务器卡片直接展示认证状态和最近一次测试结果（工具数与耗时），「Provider」区块直接展示注入开关和默认 Profile，未勾选任何 Provider 时会直接警告；桌面、网页、手机三端通用，支持中英文界面。

## 工作方式

当已勾选的 Provider 在 Paseo 里启动交互式 agent 时，MCP 总控台会把本主机清单中已启用的服务器（包括已启用并登录的 **Composio MCP**）一起注入给它，但在该会话中关闭的条目除外。修改服务器设置后，对之后新启动或重启的 agent 生效。

- **Provider 全局开关：** 安装后默认已勾选 `claude`、`codex`、`antigravity` 和 `better-paseo-antigravity`。列表会跟随 Paseo 的可用 Provider。已勾选、绑定了默认 Profile 或手动添加的 Provider 即使不可用，也能在列表里手动移除。如果一个都不勾，就不会注入给任何 agent，列表顶部也会弹出警告。
- **自动跳过的场景** — 带 Bots 标签（`paseo-bots.bot`）的 agent 自行管理 MCP。自动套用可能在创建 Bot 会话时写入关闭名单，打开该会话时总控台仍会跳过所有 MCP 注入。仅查看历史记录的打开也会跳过。
- **只读重名提醒：** 保存时会只读检查 Claude Code、Codex 和 Antigravity 的原生配置，遇到同名条目会给出提示。
- **会话内 MCP 开关与 Profile：** 宽屏点击输入框旁的 **MCP** 小标签，输入框放不下时在模型选择面板底部，手机和窄屏在点击输入框模型按钮打开的「智能体设置」面板底部（后两者以整行卡片形式展示），即可打开弹窗（桌面端居中显示，手机和窄屏使用宿主底部弹层）：
  - **按会话开关与 Profile（草稿与新建工作区）：** 没有手动改开关或自动套用 Profile 时，新会话会打开所有已启用的服务器。可以只为这一个新会话单独开关本插件的每个 MCP（含托管 Composio，未登录的 OAuth 和暂时不可用的 Composio 也可拨动；设置里停用的条目不可拨），关掉的条目在任何情况下都不会注入；关掉部分或全部条目时，小标签改为显示当前开着的开关数（`MCP 2/3` 或 `MCP 0/3`，而非全部打开时显示的预计注入数 `MCP 3`）。**Profile** 既可以在新建会话卡片里通过「存为 Profile」保存，也可以直接在设置页的 **Profile 组合** 区块点「新建 Profile」（弹窗内先起名再拨开关，默认全部打开；两种方式在开关全开或与已有 Profile 的开关组合完全相同时都不能保存）。卡片内还支持一键套用已保存的 Profile（或「全部打开」），或在调整已套用的 Profile 后点「更新「…」」（覆盖前需确认）；设置页的 **Profile 组合** 区块也可「编辑开关」（设置里停用的条目保持只读并保留原值，已删除服务器的残留记录在保存时自动清理）、改名或删除。每个会话只在 agent 的 `metadata` 里存一份关闭名单副本，不引用 Profile，之后修改或删除 Profile 不影响已打开的会话。
  - **按 Provider 设置默认 Profile** — 可在「Provider」区块为已开启注入的 Provider 选择默认 Profile，自定义 Provider 也适用。关掉注入会保留默认设置，删除 Profile 或移除自定义 Provider 会清除关联的默认设置。在 Paseo 界面新建或通过 Paseo MCP 派出的会话中，依次采用草稿手动选择、Provider 默认、所有已启用的服务器全部打开。草稿卡片直接预览当前 Provider 的默认 Profile，直到你拨动开关或选择其他组合。没有默认或默认已被删除时，所有已启用的服务器都会打开。有注入记录的运行中卡片会显示套用的 Profile 和来源 Provider。
  - **运行中会话与分组展示：** 会话启动后弹窗转为只读，分「**本插件注入**」（准确列出本会话实际注入和跳过的条目及原因，含「本会话已关闭」；暂无记录时按当前设置推算并标 `~`；设置已改与会话不一致时提示重启会话后生效；条目达到 8 个及以上时自动显示搜索框，设置页「新建 Profile」和「编辑开关」弹窗同样如此）和「**原生配置**」（只读推测当前 Provider 对应 CLI 配置文件里的名字，草稿未选模型时显示全部三份配置，并提示同名冲突和无法读取的文件）两组。宽屏下底部可一键打开设置；当入口位于 Paseo 自己的弹层里时（手机、窄屏及部分中等宽度），底部改为一行文字说明设置在哪里。Paseo 自带、其他插件注入、项目 `.mcp.json`、CLI 插件自带的 MCP 以及 `codex_apps` 不会在此显示，也不显示是否实际连接成功（不画假绿灯）。

## 快速上手

1. 打开 **设置 → 插件 → MCP 总控台**（或按 `Cmd+K` / `Ctrl+K` 搜索 “MCP” 或 “总控台” 直达）。
2. 点 **添加服务器** 填写 **stdio**、**HTTP** 或 **SSE** 配置，或点 **导入 JSON** 粘贴含 `mcpServers` 的对象（或直接以服务器名为键的对象）。导入前会预览有效条目，并自动跳过清单里已有的同名条目。
3. 在服务器卡片上可直接查看认证状态和连接测试结果。对已保存的 HTTP 或 stdio 服务器点 **测试**，可检查连通性并查看第一页工具（OAuth 和 Composio 显示第一页工具数；测试 stdio 前一定会先弹确认窗）。
4. 在「Profile 组合」下方的「Provider」区块开关注入、增删自定义 Provider，或为已开启注入的 Provider 选择默认 Profile。
5. 新建会话发送首条消息前，点 **MCP** 入口可按会话开关服务器，或套用/保存 **Profile**（也可以直接在设置页的 **Profile 组合** 中新建、编辑开关、改名或删除）。
6. 想把配置带到 Paseo 外部使用，可以点 **导出配置**，勾选要导出的服务器。默认勾选已启用的服务器，已停用的也能选。从服务器卡片的「⋯」菜单点「导出」，默认只勾选这一个。生成的 **Claude JSON**、**Codex TOML** 或 **Antigravity JSON** 文本可手动复制，不会写入文件。

## OAuth 登录

适用于支持动态客户端注册的 Streamable HTTP 服务器（例如 Notion、Linear）：

1. 在服务器编辑器里开启 **OAuth 登录**（要求 HTTPS 网址；本机调试允许 `localhost` 和 `127.0.0.1`）并保存。
2. 在卡片上先点 **登录**，再点 **在浏览器中授权**。
3. 如果浏览器和 Paseo daemon 在同一台电脑上，授权后会自动完成；如果在手机或另一台设备上，授权后页面打不开是正常的——复制浏览器地址栏里的完整网址，回到 Paseo 展开 **从别的设备登录？**，粘贴并在 10 分钟内点 **完成登录**。

每个 agent 拿到的都是本机 `127.0.0.1` 网关地址和只对它自己及该 OAuth 服务器有效的本地口令，真正的 OAuth token 留在插件进程里并自动刷新。导出的配置不包含插件保存的 OAuth 凭据（OAuth 条目只导出上游 URL，需要在目标 CLI 里重新登录），但你自己填写在 URL、headers 和 env 里的内容会原样导出。

## Composio

在设置页开启 **Composio MCP**、填好服务器名称，然后通过浏览器登录即可；也可以粘贴 `ak_` 开发者项目密钥作为备用方式。

- **应用目录与账号管理：** 登录后可在 **Composio 应用** 里看到置顶的已连接应用，搜索全部目录、查看工具列表，并直接连接、改名或断开关联账号。
- **浏览器登录与项目密钥的区别：** 浏览器登录依赖 Composio 的内部 CLI 接口，已连接账号与 Claude.ai、ChatGPT 里的 Composio For You 集成互通；`ak_` 项目密钥来自 Composio 开发者项目，用它连接的账号和浏览器登录连接的账号互不相通。你也可以把 `https://connect.composio.dev/mcp` 单独添加为普通 OAuth 服务器。导出配置会跳过托管的 Composio 条目。
- **数据流向与额度说明：** 工具调用的参数和结果都会经过 Composio 服务器。Composio 保管关联应用的 OAuth token，默认工具调用日志最长保留一年；付费方案对覆盖的内容提供零数据保留（ZDR）。For You 免费个人方案标注每月 10,000 次工具调用，额度用完后会受限。[数据处理](https://docs.composio.dev/docs/security/token-custody) · [零数据保留](https://docs.composio.dev/docs/security/zero-data-retention) · [For You 价格](https://composio.dev/pricing/for-you)
- **应用图标加载：** 应用列表和图标分开加载。对尚未缓存的图标，Paseo daemon 会不带任何凭据请求 `https://logos.composio.dev/api/<slug>`（只发应用 slug），在本机画成 PNG 并缓存在内存里再发给客户端；加载中或取不到、画不出来时显示首字母。
- **登录链接与退出：** 浏览器登录链接在最长 10 分钟内相当于密码，其中的 `cliKey` 可能留在浏览器历史记录里，请勿分享。API key 和 Tool Router 会话网址保存在 daemon 主机的本机凭据文件中。退出 Composio 会删除本机 Composio 凭据，并请求关闭 Tool Router 会话、请求吊销个人密钥（项目密钥在其他地方仍有效）。

## 数据与限制

- **设置文件明文存储** — 服务器清单、已保存的 **Profile**、Provider 默认设置以及请求头、环境变量里填写的 token，都会以明文存在 daemon 主机的 `$PASEO_HOME/plugin-settings/mcp-switchboard/`（`PASEO_HOME` 默认为 `~/.paseo`，权限 `600`）。Agent 启动时，启用的条目会传给已勾选的 Provider。
- **默认 Profile 的数据流向** — 创建会话时，总控台用当前 Provider ID 和已保存的设置解析默认 Profile，把关闭的服务器 ID 复制到新会话。这项功能不读取 Paseo 的智能体配置或系统提示词。
- **凭据文件、单用户假设与卸载残留：** OAuth 和 Composio 凭据以明文 JSON 保存在 daemon 主机的 `$PASEO_HOME/plugin-data/mcp-switchboard/credentials.json`（`PASEO_HOME` 默认为 `~/.paseo`，目录权限 `700`，文件权限 `600`）。本插件按单用户主机设计，同一系统用户下的其他进程都可以读取该文件。卸载插件后该文件会留在磁盘上，卸载前请先点 **清除全部凭据**（会一并清除 OAuth 凭据、Composio 凭据及 Composio 项目用户 ID），或卸载后手动删除。此外，插件会在 agent 的 `metadata` 里写入不含密钥的随机标识 `mcpSwitchboardTag`（用于对应会话）及按会话关闭名单 `mcpSwitchboardDisabled`（只存服务器 ID），卸载后这两个键会留在已有 agent 的 metadata 中。
- **从 0.9 升级** — 设置格式仍为版本 `2`。读取时会丢弃 Agent 配置绑定，下次保存后该字段从文件中移除。已保存的 Profile 和 Provider 默认设置会保留。
- **降级**
  - **原地装回 0.8.x** — 在 0.8.x 里保存一次设置会清除 Provider 默认设置，已保存的 Profile 本身会保留。
  - **原地装回 0.7.x** — 在 0.7.x 里保存一次设置会清除已保存的 Profile 和 Provider 默认设置。在 0.7.x 里重开会话时也会忽略按会话关闭的名单。
  - **先卸载再安装** — 卸载插件会删除插件的设置目录，服务器清单、Profile 和 Provider 默认设置都会丢失（`credentials.json` 会保留）。
- **会话内展示的数据与隐私** — 每个会话的注入记录及其显示的自动套用来源名称只存在 daemon 内存中（最多保留 50 条，插件重载后清空）。弹窗不显示 URL、headers、env 值或 token，从原生配置文件里只读取服务器名称。
- **授权吊销时机：** 只有点服务器卡片 `…` 菜单（或 **OAuth 凭据** 区域）里的 **断开**，或点 **清除全部凭据**，插件才会通知服务方吊销 token。编辑、改名、停用或删除服务器条目都不会自动吊销远端授权；不再使用的旧授权会列在 **OAuth 凭据** 区域方便你手动断开。
- **原生配置重名冲突（只读检查）：** 保存时会只读检查 Claude Code、Codex 和 Antigravity 的原生配置并提示重名。重名时 4 个实测 Provider 都只加载一份且不报错，但生效的版本不同：在 `claude`（`~/.claude.json`，含全局和项目级）和 `codex`（`~/.codex/config.toml`）中，插件注入的版本生效；在 `antigravity` 和 `better-paseo-antigravity`（`~/.gemini/config/mcp_config.json`）中，原生配置里的版本生效，插件里的同名条目会被静默忽略（例如在总控台里换了 token 也不会生效）。建议同名服务器只留一处。
- **与 agent 存档或其他插件重名：** 总控台看不到单个 agent 存档自带或其他插件注入的 MCP；如果重名，Paseo 会让该 agent 启动失败，并在报错中写明双方来源。
- **连接测试与软件下载：** 测试已保存的 stdio 服务器会在 daemon 主机上运行该命令（最长 60 秒，超时后自动终止该进程及其子进程）。当命令是 `npx`、`uvx`、`bunx`、`pnpm dlx` 或 `docker` 等时，可能从 npm、PyPI 或镜像仓库下载并运行软件。运行前一定会弹出确认窗，点「取消」不会下载或运行任何东西。
- **版本与 Provider 要求：** 需要 Paseo 0.18.2 或更高版本。请只勾选支持 MCP 的 Provider，勾选不支持 MCP 的 Provider 会导致对应的 agent 启动失败。
- **暂不支持：** 旧版 SSE 的 OAuth 登录和连接测试、写回各 CLI 的原生配置文件。
