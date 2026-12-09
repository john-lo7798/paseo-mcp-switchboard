Manage one MCP server list per Paseo host for all your agents—with profiles, OAuth sign-in, and Composio—without touching native CLI configs.

## Highlights

- **Zero native config edits:** Injects enabled servers only when Paseo starts an agent; native CLI files are only read to warn about duplicate names.
- **One list, multiple providers:** Defaults to `claude`, `codex`, `antigravity`, and `better-paseo-antigravity`, and supports adding custom providers.
- **Per-session switches & Profiles:** Toggle servers before starting a session, save reusable **Profiles**, set a default Profile per provider, and inspect active sessions (read-only).
- **Safer OAuth sign-in:** Agents connect through a local `127.0.0.1` gateway with a local passcode; real tokens stay in the plugin and refresh automatically, with callback URL paste for phones.
- **Built-in Composio:** Sign in via browser (or an `ak_` project key) to browse apps, inspect tools, and manage connected accounts in settings.
- **Import, test, and export:** Supports **stdio**, **HTTP**, and **SSE**; bulk-import JSON, test connections, and export selected servers as Claude JSON, Codex TOML, or Antigravity JSON.

## Quick start

1. Open **Settings → Plugins → MCP Switchboard** (or press `Cmd+K` / `Ctrl+K` and search `"MCP"`).
2. Click **Add server** or **Import JSON** to add your **stdio**, **HTTP**, or **SSE** servers.
3. Click **Test** on a saved HTTP or stdio server to check connectivity and preview its first page of tools.
4. For OAuth servers, enable **OAuth sign-in**, save, and authorize in your browser; for Composio, enable **Composio MCP** and sign in.
5. In **Providers**, toggle which providers receive servers or choose a default **Profile** for each.
6. Before sending the first message in a new session, open the **MCP** entry to toggle servers or apply/save a **Profile**; use **Export configuration** when you want to copy configs outside Paseo.

## Data & security

- **Local plain-text storage:** Settings, Profiles, headers, and env vars are stored in plain text on the daemon host at `$PASEO_HOME/plugin-settings/mcp-switchboard/` (`PASEO_HOME` defaults to `~/.paseo`, mode `600`). OAuth and Composio credentials live at `$PASEO_HOME/plugin-data/mcp-switchboard/credentials.json` (`700`/`600`, unencrypted; assumes a single-user host).
- **Uninstall cleanup:** Uninstalling leaves `credentials.json` on disk—click **Clear all credentials** first, or delete the file manually.
- **OAuth isolation:** Real OAuth tokens are never given to agents; they stay in the plugin process behind the local `127.0.0.1` gateway.
- **Composio traffic:** Tool arguments and results pass through Composio servers, which also store connected-app tokens.
- **Stdio test confirmation:** Testing a stdio server runs that command on the daemon host (up to 60s) and always asks for confirmation first.

## Limitations

- Requires **Paseo 0.18.2** or later. Select only providers that support MCP.
- Not supported yet: OAuth sign-in and connection testing for legacy SSE, and writing back to native CLI config files.

For full details—conflict rules, downgrade notes, Composio limits, and metadata keys—see the [README](https://github.com/john-lo7798/paseo-mcp-switchboard#readme).
