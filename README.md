# MCP Switchboard

[简体中文](README.zh-CN.md) · [Changelog](CHANGELOG.md)

Maintain one MCP server list per Paseo host and inject enabled servers into your agents when they start.

![MCP Switchboard settings screen](assets/settings-servers.png)

## Why

Paseo does not have built-in global MCP management, so each CLI (Claude Code, Codex, Antigravity, and others) keeps its own separate config file. MCP Switchboard lets you maintain a single list on each Paseo host. Every time an interactive agent starts, Paseo injects the enabled servers from that list and converts them into each provider's format—without writing to any native CLI config files.

## Installation

Requires Paseo 0.18.2 or later with plugins enabled on the daemon (**Settings > Plugins > Enable plugins**). The daemon host must also have `npm` available; the install preparation step only installs two locked packages: a TOML parser (`smol-toml`, used to read Codex config for name-conflict checks) and a zero-dependency OAuth client (`oauth4webapi`).

Install from the Paseo plugin registry (available once published):

```bash
paseo plugin add john-lo7798/paseo-mcp-switchboard
```

Install directly from GitHub:

```bash
paseo plugin add git:john-lo7798/paseo-mcp-switchboard
```

You can also install the plugin in the Paseo app under **Settings > Plugins**.

## Usage

1. Open **Settings > Plugins > MCP Switchboard** (or press Cmd+K, or Ctrl+K on Windows/Linux, and search for "MCP").
2. Add, edit, enable, or disable **stdio**, **HTTP**, or **SSE** servers.
3. To bulk-import servers, paste JSON containing an `mcpServers` object (or a plain map of server names to configs). Valid entries are previewed and names already on your list are skipped automatically:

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

4. **Choose which providers receive servers:** Providers is a global setting. By default after installation, `claude`, `codex`, `antigravity`, and `better-paseo-antigravity` are selected (all four have been verified to receive and call injected MCP tools). Enabled servers (including Composio MCP) are injected into the selected providers. If no providers are selected, nothing is injected and the settings screen shows a warning. Use the **Providers** section below **Profiles** to toggle injection or add a custom provider. This list follows Paseo's available providers. Providers you selected, assigned a default Profile to, or added manually stay visible as removable rows when they become unavailable.
5. **OAuth sign-in:** For remote Streamable HTTP MCP servers that support Dynamic Client Registration (such as Notion or Linear), turn on **OAuth sign-in** in the server editor (requires an HTTPS URL; `localhost`/`127.0.0.1` is allowed for local development), save the entry, then click **Sign in** and **Authorize in browser**.
6. **Test connections:** Click **Test** on any saved HTTP or stdio server to verify connectivity and inspect the first page of tools. Testing a stdio server opens a confirmation dialog first (showing the host, command, arguments, and environment variable names); cancelling downloads and runs nothing. Legacy SSE tests are not supported.
7. **Export configuration:** Click **Export configuration** to choose saved servers and copy their configuration as **Claude JSON**, **Codex TOML**, or **Antigravity JSON**. Enabled servers are selected by default, and you can select disabled servers too. Choose **Export** from a server card’s menu to start with just that server selected. Export leaves out OAuth credentials stored by the plugin (OAuth entries export only the upstream URL, so you sign in again in the target CLI), while URLs, headers, and environment variables you entered are exported as written. Export never writes files to disk.
8. **Manage profiles:** Under **Profiles** in settings, click **New profile** to create a switch combination directly (or save one from a new-session MCP card), and edit switches, rename, or remove saved profiles.

Server settings changes apply to agents started or restarted after saving.

## In-session MCP controls and profiles

Running sessions, new-session drafts, and New workspace show an **MCP** entry in the composer toolbar when there is room. On phones and narrow screens (and when controls overflow on narrower desktop windows), the entry appears as a full-width row at the bottom of the **Agent settings** sheet opened from the model button (or the model selector dialog on desktop). Opening it shows a centered dialog on desktop and Paseo's bottom sheet on phones and narrow screens:

- **Entry status:** Shows the number of MCP servers injected (or to be injected) by Switchboard. In a draft with some or all servers turned off, the chip instead shows how many switches are currently on (such as `MCP 2/3` or `MCP 0/3`, rather than the expected injection count shown when all are on like `MCP 3`), and the full-width row shows `on · off` or **All off**. Bot sessions (`paseo-bots.bot`) show `–` / **Skipped for bots**. An amber dot appears when an enabled server was skipped due to an error (OAuth not signed in or expired, local gateway not running, Composio unavailable) or when saved settings have changed since the session started; intentionally disabled servers (globally or per-session), unchecked providers, and Bot sessions do not trigger the dot. A `~` prefix marks an estimate when no session record is available, a red dot with `0` / **Unavailable** indicates unreadable settings, and `!` with a red dot indicates a load error (with a **Retry** button inside). The indicator never shows a green "connected" dot because the plugin cannot tell whether the provider connected to an MCP server.
- **Per-session switches (drafts & New workspace):** Without manual changes or an automatically applied profile, new sessions start with all enabled Switchboard servers on. In a draft (once a supported, enabled provider is selected), you can toggle individual Switchboard servers—including managed Composio—on or off for that new session only; entries turned off for a session are never injected under any circumstances. Entries disabled in settings cannot be toggled here, while enabled OAuth servers that are not signed in and enabled Composio entries that are temporarily unavailable can still be toggled. Once the session starts (or workspace creation locks metadata), switches can no longer be changed and the dialog becomes read-only, marking excluded entries as **Off for this session**.
- **Profiles:** You can create a profile either in a new-session dialog (adjust switches and click **Save as profile**) or directly under **Profiles** in settings via **New profile** (enter a name and toggle switches starting from all on; in both places, saving is blocked when all switches stay on or match an existing profile). In a new-session dialog, you can also apply a saved profile (or **All on**) or click **Update "<name>"** after adjusting an applied profile (asks for confirmation before overwriting). Under **Profiles** in settings, you can **Edit switches**, **Rename**, or **Remove** profiles; in **Edit switches**, globally disabled servers stay read-only with their original profile state preserved, and entries for deleted servers are cleaned up automatically on save. Each session stores only a copy of its disabled server IDs in agent metadata—not a reference to a profile—so editing or deleting a profile never affects already-opened sessions.
- **Injected by this plugin:** Lists this session's exact injected and skipped entries (type: **Standard**, **OAuth**, or **Composio**) along with skip reasons, or explains when a Bot session is skipped. When there are 8 or more entries, a search box appears above the list to filter by server name (the same search box appears in settings under **New profile** and **Edit switches**). Drafts show an estimate from the current switches (or prompt you to choose a model when no provider is selected). If no record exists for a running session (for example after a plugin reload or once more than 50 newer sessions have opened), it shows an estimate from current settings marked with `~`. When saved settings differ from what was injected at session start, a banner reminds you to restart the session to apply changes.
- **Native config:** Read-only list of MCP server names inferred from the current provider's native CLI config file (`~/.claude.json` including a matching project entry for `claude`, `~/.codex/config.toml` for `codex`, `~/.gemini/config/mcp_config.json` for `antigravity` and `better-paseo-antigravity`), or all three files when a draft has no model selected. Marked as inferred and possibly incomplete, highlighting duplicate names that match a Switchboard entry and listing any config files that could not be read. On wide screens, use **Open MCP Switchboard settings** at the bottom of the dialog to jump to settings; when the entry is inside Paseo's own sheet or panel (phones, narrow screens, and some medium widths), the bottom shows a line noting where to find settings instead.
- **Not shown here:** Paseo built-in MCPs, MCPs injected by other plugins, project `.mcp.json` files, CLI-plugin MCPs, and `codex_apps` are not visible here, and actual connection status is unknown.

### Default Profiles by provider

Save a Profile, then choose it in the **Providers** row for an enabled provider, including custom providers. Turning off injection keeps its default for when you turn it back on. Removing a custom provider or deleting a Profile also clears the affected defaults.

For new sessions started in the Paseo app or through Paseo MCP, manual choices in the draft MCP card take priority, followed by the provider default and then all enabled servers on. If a default points to a deleted Profile, all enabled servers start on. The draft card previews the default for the current provider and follows provider changes until you adjust a switch or pick a different Profile. While the running session's injection record is available, the card shows **Auto-applied "X" · from codex default** (for Codex).

## OAuth sign-in and local gateway

- **How sign-in works (desktop vs. phone/remote):** Sign-in takes two clicks (**Sign in** → **Authorize in browser**). On the same machine as the daemon, approving in your browser redirects to `127.0.0.1` and completes automatically. On a phone or another computer, the page after approving will fail to load—that is expected. Copy the full URL from your browser's address bar, return to Paseo, expand **Signing in on another device?**, paste it, and click **Finish sign-in** (within 10 minutes).
- **Local gateway:** Switchboard runs an HTTP gateway bound only to `127.0.0.1` inside the plugin process. Each agent receives a local gateway URL and a local passcode scoped to that agent and that OAuth server. Real access and refresh tokens stay in the plugin process and refresh automatically. **Disconnect** (in the server card's `…` menu) immediately stops that server's open connections. **Clear all credentials** immediately stops all open OAuth connections. After you disable or delete an entry, the gateway rejects new requests to it. Open connections continue until they end.
- **Credential storage:** OAuth and Composio credentials are stored on the daemon host at `$PASEO_HOME/plugin-data/mcp-switchboard/credentials.json` (`PASEO_HOME` defaults to `~/.paseo`; directory mode `700`, file mode `600`, unencrypted JSON). Switchboard assumes a single-user host: any process running as the same OS user (including agents) can read this file.
- **Revocation and uninstall cleanup:** Switchboard only asks the authorization server to revoke tokens when you explicitly click **Disconnect** or **Clear all credentials**. Editing, renaming, disabling, or deleting an entry does not revoke remote access; unused authorizations appear under **OAuth credentials** so you can disconnect them manually. Uninstalling the plugin leaves `credentials.json` on disk—click **Clear all credentials** before uninstalling (this removes OAuth credentials, Composio credentials, and the saved Composio project user ID), or delete the file manually afterward.

## Composio

In Switchboard settings, enable **Composio MCP**, choose its server name, and sign in in your browser or paste an `ak_` project key. Browser sign-in relies on Composio's internal CLI endpoints and shares connected accounts with Composio For You integrations in Claude.ai and ChatGPT. An `ak_` key comes from a Composio developer project, and accounts connected with it are separate from those connected through browser sign-in. Use **Composio apps** to see connected apps at the top, search for a toolkit, browse tools, and manage accounts. The Paseo daemon fetches each uncached logo from `logos.composio.dev` without credentials, renders it locally as a PNG, and sends the PNG to the app. The list loads independently of its icons. An initial appears while an icon loads or if the daemon cannot fetch or render it. **Connect account** prepares a link. Select **Open authorization page** to finish in your browser. Account renaming uses the Composio API and may depend on your account type.

The gateway uses one Tool Router session per host with Composio credentials. Each agent receives a local gateway address and a local passcode scoped to its own Composio connection. You can also add `https://connect.composio.dev/mcp` as a separate OAuth server. Managed Composio entries are skipped on export.

- **Data handling and limits:** Tool arguments and results pass through Composio servers. Composio holds OAuth tokens for connected apps and normally keeps tool execution logs for up to one year; paid plans offer Zero Data Retention for covered payloads. The free personal For You plan lists 10,000 tool calls per month, with use limited once the allowance is exhausted. [Data handling](https://docs.composio.dev/docs/security/token-custody) · [Zero Data Retention](https://docs.composio.dev/docs/security/zero-data-retention) · [For You pricing](https://composio.dev/pricing/for-you)
- **Sign-in links and sign-out:** Treat the browser sign-in URL as a password for up to 10 minutes—its `cliKey` may stay in browser history, so do not share the link. The daemon saves the Composio API key and Tool Router URL in `$PASEO_HOME/plugin-data/mcp-switchboard/credentials.json`. Signing out removes local Composio credentials, requests closure of the Tool Router session, and requests revocation of personal keys (project keys remain valid). Before uninstalling, click **Clear all credentials** or delete `credentials.json` manually.

## Rules and limitations

- **Skipped agents:** Agents with the Bots label (`paseo-bots.bot`), history-only opens, and unselected providers are skipped. Auto-apply may set a disabled list when a Bot session is created, and Switchboard skips all MCP injection when that session opens.
- **Name collisions with agents or other plugins:** Switchboard cannot see MCP servers saved on an individual agent or injected by other plugins. If a name collides with either, Paseo prevents that agent from starting and names both sources in the error.
- **Name collisions with native CLI configs:** Saving reads Claude Code, Codex, and Antigravity native config files (read-only) and warns about matching names. All four verified providers load only one copy without error, but which copy takes effect differs:
  - `claude` (`~/.claude.json`, global and project-level) and `codex` (`~/.codex/config.toml`): the **plugin-injected version** takes effect.
  - `antigravity` and `better-paseo-antigravity` (`~/.gemini/config/mcp_config.json`): the **native config version** takes effect, and the matching plugin entry is silently ignored (for example, updating a token in Switchboard will not take effect for those agents).
  - The save-time warning is there to help you avoid this; keep each server in one place.
- **Unsupported providers:** Select only providers that support MCP. Selecting an unsupported provider causes its agents to fail to start.
- **Data storage** — The server list, saved **Profiles**, provider defaults, and any tokens in headers or environment variables are stored in plain text on the daemon machine under `$PASEO_HOME/plugin-settings/mcp-switchboard/` (`PASEO_HOME` defaults to `~/.paseo`, mode `600`). Enabled servers are passed to selected providers when an agent starts.
- **In-session status privacy and uninstall residue** — The plugin writes a random identifier (`mcpSwitchboardTag`) to match the composer to its session and a list of disabled server IDs (`mcpSwitchboardDisabled`) when you change the draft switches or a profile applies automatically. Both keys stay in existing agents' metadata after uninstalling. Per-session injection records and the names shown for an auto-applied profile stay in daemon memory (up to 50 sessions, cleared on plugin reload). The session dialog keeps URLs, headers, env values, and tokens private and reads only server names from native CLI config files.
- **How a default is applied** — Switchboard uses the selected provider ID and saved settings at session creation. It saves a copy of the disabled server IDs in the new session. This feature does not read Paseo agent configs or system prompts.
- **Upgrading from 0.9** — The settings format stays at version `2`. Agent config bindings are dropped on read and disappear from disk on the next save. Profiles and provider defaults carry over.
- **Downgrading**
  - **Reinstall 0.8.x in place** — Saving settings once in 0.8.x clears provider defaults and keeps your saved Profiles.
  - **Reinstall 0.7.x in place** — Saving settings once in 0.7.x clears saved Profiles and provider defaults. Reopening a session under 0.7.x also ignores its per-session disabled list.
  - **Uninstall then reinstall** — Uninstalling deletes the plugin's settings directory, including your server list, Profiles, and provider defaults (`credentials.json` stays on disk).
- **In-session settings shortcut on sheets and narrow layouts:** When the MCP entry is inside Paseo's own sheet or panel (phones, narrow screens, and some medium widths), the dialog shows a line noting where to find settings instead of the **Open MCP Switchboard settings** button, because Paseo's host overlay does not close on navigation and would block the settings screen (upstream issue `getpaseo/paseo#12078`).
- **Connection testing:** Runs against saved settings only. Stdio tests run the saved command on the daemon host (up to 60 seconds) and may download packages when using tools like `npx`, `uvx`, or `docker`; a confirmation dialog is always shown first, and cancelling downloads and runs nothing.
- **Not supported yet:** OAuth and connection testing for legacy SSE, and writing back to native CLI config files.

## Development

```bash
npm install
npm run typecheck
npm test
```

CI runs the type check, tests, and client audit on Node 22 and Node 26.

Install and test your local checkout with Paseo:

```bash
paseo plugin install /absolute/path/to/paseo-mcp-switchboard
paseo plugin reload mcp-switchboard
paseo plugin logs mcp-switchboard
```

## License

[MIT](LICENSE)
