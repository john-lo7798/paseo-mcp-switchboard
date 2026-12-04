Manage all your MCP servers for Paseo agents in one place per host—with built-in OAuth sign-in and Composio integration, without modifying any native CLI config files.

## Highlights

- **Clean native configs:** Servers are injected only when Paseo starts an agent and take effect only inside Paseo. Turn off a server or the plugin and new agents stop receiving it; native CLI files are never edited (only read to warn about duplicate names).
- **One list, multiple agents:** Inject the same server list into multiple providers (`claude`, `codex`, `antigravity`, `better-paseo-antigravity`, plus any custom provider IDs you add). All four come pre-selected under the global **Providers** setting on install.
- **Broad server workflow:** Add **stdio**, **HTTP**, or **SSE** servers, bulk-import JSON with duplicate skipping, run connection tests (with a safety confirmation before running stdio commands), and export **Claude JSON**, **Codex TOML**, or **Antigravity JSON** as copyable text.
- **Safer OAuth sign-in:** Agents never see your OAuth tokens—they connect through a local `127.0.0.1` gateway with a local passcode while tokens refresh automatically. Includes callback URL paste for phones and remote browsers.
- **Built-in Composio integration:** Sign in through your browser to browse the Composio app catalog, inspect tools, and connect or manage app accounts right inside settings.
- **In-session MCP indicator:** A read-only **MCP** entry in running sessions, drafts, and New workspace—shown as a chip beside the composer on wide screens, at the bottom of the model selector panel when the composer overflows, and as a full-width row at the bottom of the **Agent settings** sheet on phones and narrow screens—shows what Switchboard injected or skipped, inferred native CLI configs, pending restart notices, and a shortcut to settings.
- **Clear status on every screen:** Server cards show auth status and the latest test result (tool count and latency), with a **Manage providers** dialog and an inline warning if no providers are selected. Built for desktop, web, and mobile, in English and Simplified Chinese.

## How it works

When Paseo opens an interactive agent for a selected provider, MCP Switchboard injects all enabled servers from this host's list (including **Composio MCP** when enabled and signed in). Changes apply to agents started or restarted afterward.

- **Global provider control:** `claude`, `codex`, `antigravity`, and `better-paseo-antigravity` are selected by default after install. If no providers are selected, nothing is injected and a warning banner appears above the server list.
- **Skipped opens:** Agents with the Bots label (`paseo-bots.bot`) are skipped because Paseo Bots manages and signs in to its own MCP servers—skipping avoids conflicting with its configuration. History-only opens are skipped too.
- **Read-only conflict check:** Saving checks Claude Code, Codex, and Antigravity native configs (read-only) and warns if a server name already exists there.
- **In-session MCP status:** Click the **MCP** chip beside the composer on wide screens—or the **MCP Switchboard** row at the bottom of the model selector panel when the composer overflows, or at the bottom of the **Agent settings** sheet opened from the model button on phones and narrow screens—to open a read-only dialog (centered on desktop, bottom sheet on phones and narrow screens) with two groups: **Injected by this plugin** (exact injected/skipped entries and skip reasons for running sessions, a preview for drafts, or an estimate marked with `~` when no in-memory record exists; banners warn when saved settings differ and need a session restart) and **Native config** (names inferred read-only from the current provider's CLI config file, or all three files when a draft has no model selected, highlighting duplicate names and unreadable files). Use the button at the bottom to jump to settings. Paseo built-in, other-plugin, project `.mcp.json`, CLI-plugin, and `codex_apps` MCPs are not shown here, and live connection status is unknown (no fake green status dots).

## Quick start

1. Open **Settings → Plugins → MCP Switchboard** (or press `Cmd+K` / `Ctrl+K` and search for `"MCP"`).
2. Click **Add server** to configure a **stdio**, **HTTP**, or **SSE** entry, or click **Import JSON** to paste an `mcpServers` object (or a plain name-to-config map). Import previews valid entries and automatically skips names already on your list.
3. Review auth status and test results right on each server card. Click **Test** on any saved HTTP or stdio server to verify connectivity and inspect the first page of tools (OAuth and Composio show the first-page tool count; stdio tests always ask for confirmation first).
4. Click **Manage providers** above the server list to toggle providers or add custom provider IDs.
5. Need the same setup outside Paseo? Click **Export configuration** to generate **Claude JSON**, **Codex TOML**, or **Antigravity JSON** text to copy—export never writes files to disk.

## OAuth sign-in

For Streamable HTTP servers that support dynamic client registration (such as Notion or Linear):

1. Turn on **OAuth sign-in** in the server editor (HTTPS URL required; `localhost` and `127.0.0.1` are allowed for local development) and save.
2. Click **Sign in**, then **Authorize in browser**.
3. On the same machine as the Paseo daemon, sign-in completes automatically. On a phone or remote browser, the callback page will not load—that is expected. Copy the full URL from your browser's address bar, open **Signing in on another device?** in Paseo, paste it, and click **Finish sign-in** within 10 minutes.

Each agent receives a `127.0.0.1` gateway URL and a local passcode scoped to that agent and that OAuth server; real OAuth tokens stay in the plugin process and refresh automatically. Exported configurations leave out OAuth credentials stored by the plugin (OAuth entries export only the upstream URL, so you sign in again in the target CLI), while URLs, headers, and environment variables you entered are exported as written.

## Composio

Enable **Composio MCP**, choose a server name, and sign in through your browser—or paste an `ak_` project key as a fallback.

- **App catalog and accounts:** Once connected, open **Composio apps** to view connected apps at the top, search the catalog, inspect tools, and connect, rename, or disconnect accounts.
- **Browser sign-in vs. project key:** Browser sign-in relies on Composio's internal CLI endpoints and shares connected accounts with Composio For You integrations in Claude.ai and ChatGPT. An `ak_` key comes from a Composio developer project, and accounts connected with it are separate from browser sign-in. You can also add Composio Connect as a regular OAuth server at `https://connect.composio.dev/mcp`. Exports skip the managed Composio entry.
- **Data handling and limits:** Tool arguments and results pass through Composio servers. Composio holds OAuth tokens for connected apps and normally keeps tool execution logs for up to one year; paid plans offer Zero Data Retention for covered payloads. The free personal For You plan lists 10,000 tool calls per month, with use limited once the allowance is exhausted. [Data handling](https://docs.composio.dev/docs/security/token-custody) · [Zero Data Retention](https://docs.composio.dev/docs/security/zero-data-retention) · [For You pricing](https://composio.dev/pricing/for-you)
- **App icons:** The app list loads independently of its icons. For each uncached icon, the daemon fetches `https://logos.composio.dev/api/<slug>` with only the app slug and no credentials, renders it locally as a PNG, caches it in memory, and sends the PNG to the client. An initial is shown while loading or if an icon cannot be fetched or rendered.
- **Sign-in links and sign-out:** Treat the browser sign-in URL as a password for up to 10 minutes—its `cliKey` may stay in browser history, so do not share the link. The daemon saves the Composio API key and Tool Router URL in its local credential file. Signing out removes local Composio credentials, requests closure of the Tool Router session, and requests revocation of personal keys (project keys remain valid).

## Data, conflicts, and limitations

- **Settings storage:** Your server list and any tokens entered in headers or environment variables are stored in plain text on the daemon host at `~/.paseo/plugin-settings/mcp-switchboard/` (mode `600`) and passed to selected providers when an agent starts.
- **Credential file, single-user host, and uninstall cleanup:** OAuth tokens and Composio credentials are stored on the daemon host at `$PASEO_HOME/plugin-data/mcp-switchboard/credentials.json` (`PASEO_HOME` defaults to `~/.paseo`; directory mode `700`, file mode `600`, unencrypted JSON). Switchboard assumes a single-user host: other processes running as the same OS user can read this file. Uninstalling the plugin leaves `credentials.json` on disk—click **Clear all credentials** before uninstalling (this removes OAuth credentials, Composio credentials, and the saved Composio project user ID) or delete the file manually. Uninstalling also leaves the random `mcpSwitchboardTag` session-lookup identifier (containing no secrets) in existing agents' `metadata`.
- **In-session status data handling:** Per-session injection records are stored in memory only (capped at 50 sessions, cleared on plugin reload, never written to disk). The session dialog displays only server names, types, status, and skip reasons—never URLs, headers, env values, or tokens—and reads native CLI config files read-only for server names only.
- **Token revocation:** Switchboard only asks the authorization server to revoke tokens when you click **Disconnect** (in a server card's `…` menu or under **OAuth credentials**) or **Clear all credentials**. Editing, renaming, disabling, or deleting a server does not revoke remote access; unused authorizations stay listed under **OAuth credentials** so you can disconnect them manually.
- **Native config name conflicts (read-only check):** Saving reads native configs for Claude Code, Codex, and Antigravity and warns about matching names. All four verified providers load only one copy without error, but which copy wins differs: in `claude` (`~/.claude.json`, global and project-level) and `codex` (`~/.codex/config.toml`), the plugin-injected version takes effect; in `antigravity` and `better-paseo-antigravity` (`~/.gemini/config/mcp_config.json`), the native config version takes effect and the matching plugin entry is silently ignored (for example, a token updated in Switchboard will not apply). Keep each server in one place.
- **Agent and other-plugin name conflicts:** Switchboard cannot see MCP servers saved on an individual agent or injected by other plugins. If a name collides with either, Paseo stops that agent from starting and names both sources in the error.
- **Connection testing and software downloads:** Testing a saved stdio server runs that command on the daemon host for up to 60 seconds, after which Paseo stops the process and its children. Commands such as `npx`, `uvx`, `bunx`, `pnpm dlx`, or `docker` may download and execute packages from npm, PyPI, or a container registry. Switchboard always asks for confirmation first; cancelling downloads and runs nothing.
- **Requirements and providers:** Requires Paseo 0.18.2 or later. Select only providers that support MCP—selecting an unsupported provider causes its agents to fail to start.
- **Not supported yet:** OAuth sign-in and connection testing for legacy SSE, and writing back to native CLI config files.
