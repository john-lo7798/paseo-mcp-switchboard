# Changelog

All notable changes to **MCP Switchboard** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [0.11.3] - 2026-12-27

### Fixed

- Clearer connection test errors: a 403 now points to missing token or account permissions, and errors such as 404, 429 or 500 show their status code instead of "Could not reach the server". Existing sign-in and authentication messages are unchanged.

## [0.11.2] - 2026-12-09

### Fixed

- Fixed sign-in for OAuth servers such as Hostinger that return HTTP 200 instead of 201 when registering a client.

## [0.11.1] - 2026-12-08

### Changed

- Simplified the plugin registry overview pages and moved full details to the README.

## [0.11.0] - 2026-12-07

### Added

- Choose which servers to export, including disabled servers, or start with just one server by choosing **Export** from its card menu.

## [0.10.3] - 2026-12-07

### Fixed

- The **Providers** list now follows Paseo's available providers. Providers disabled or removed in Paseo stay visible as removable rows if you previously selected them, assigned them a default Profile, or added them manually.

## [0.10.2] - 2026-12-07

### Changed

- Updated the plugin listing screenshots for the new settings layout and provider default Profiles, and reworded the plugin description. No code changes.

## [0.10.1] - 2026-12-07

### Fixed

- Fixed an issue that prevented users from selecting Chinese characters with Pinyin and other input methods in plugin fields such as Profile names, search boxes, and MCP entries in the Paseo app on iPhone.

## [0.10.0] - 2026-12-06

### Changed

- Choose which providers receive MCP servers and set their default Profiles in the same Providers section below Profiles.
- The draft MCP card previews the current provider's default Profile and follows provider changes until you make a manual selection.
- Clicking an already selected Profile or **All on** leaves the draft switches as they are.

### Removed

- Agent config bindings for Profiles. Upgrading from 0.9 discards those bindings and keeps saved Profiles and provider defaults.

## [0.9.0] - 2026-12-05

### Added

- Under **Auto-apply profiles** in settings, bind a profile to a Paseo agent config or set a default for any enabled provider, including custom providers.
- For sessions started in the Paseo app or through Paseo MCP, manual changes in the draft MCP card take priority, followed by the agent config binding, the provider default, and finally turning on all enabled servers.
- The draft MCP card shows a note when a profile may be applied automatically, and the running-session card shows **Auto-applied "X" · from …** with the source when one was applied.
- Agent configs without a system prompt cannot be bound.
- If one config's prompt starts with another's under the same provider, Switchboard blocks binding the config with the longer prompt (or both configs if the prompts are identical) and falls back to the provider default if set.
- Existing bindings for configs that can no longer be matched remain visible and can be removed.
- Switchboard reads Paseo's agent configs to list binding choices in settings and reads them during session creation only when an agent config binding exists and the session has a system prompt.
- Switchboard uses only config IDs, names, providers, and system prompts from those configs, comparing prompts in memory and keeping them out of plugin storage, logs, the client, and external services.

### Changed

- The settings format version is unchanged, and upgrading requires no manual restart of running agents.
- If you reinstall 0.8.x in place and **save settings once in 0.8.x, both kinds of auto-apply bindings are cleared**, and your saved profiles are retained.

## [0.8.2] - 2026-12-05

### Changed

- Updated the plugin listing screenshots to show per-session MCP switches and Profiles (desktop and phone) and cut the gallery to six images. No code changes.

## [0.8.1] - 2026-12-05

### Fixed

- Desktop dialogs for **Manage providers**, **New profile** / **Edit switches**, and the stdio connection test confirmation now size to their content instead of stretching to a fixed height with empty space below the buttons.

## [0.8.0] - 2026-12-04

### Added

- Per-session MCP switches in new-session drafts and New workspace: turn individual Switchboard servers (including managed Composio, as well as unsigned-in OAuth or temporarily unavailable Composio entries) on or off for that new session only; when any switch is turned off, the chip shows how many switches are on (`MCP 2/3` or `MCP 0/3`) rather than the expected injection count shown when all are on (`MCP 3`) (globally disabled entries cannot be toggled, and new sessions start with all enabled servers on).
- Profiles in the new-session MCP dialog to apply a saved switch combination, save the current switches as a new profile, or update the applied profile (with confirmation before overwriting); each session stores its own disabled list in agent metadata, so editing or deleting a profile never affects already-opened sessions.
- **Profiles** section in settings to create a **New profile** (enter a name and toggle switches starting from all on; saving is blocked when all switches stay on or match an existing profile, matching **Save as profile** in the session dialog), edit a profile's switches (globally disabled servers remain read-only with their original profile state preserved, and deleted server entries are cleaned up automatically on save), rename profiles, or remove them.
- Search box in the in-session **Injected by this plugin** list and the settings **New profile** / **Edit switches** dialogs whenever there are 8 or more servers, filtering displayed entries by name.

### Changed

- Settings format version is unchanged from 0.7.x, so upgrading requires no agent restarts; **downgrading in place** (reinstalling 0.7.x without uninstalling first) still reads your settings, **but saving settings once in 0.7.x clears saved profiles**, and 0.7.x ignores per-session disabled lists (so MCPs turned off for a session in 0.8.0 are injected normally if that session reopens under 0.7.x); **uninstalling first** removes the plugin's settings directory, deleting both your server list and profiles (`credentials.json` remains on disk).
- When the MCP entry is inside Paseo's own sheet or panel (phones, narrow screens, and some medium widths), the dialog now shows a line noting where to find settings instead of the **Open MCP Switchboard settings** button, because Paseo's host overlay does not close on navigation and would block the settings screen (upstream issue `getpaseo/paseo#12078`); the button will be restored once Paseo fixes this.

### Fixed

- Bot sessions (`paseo-bots.bot`) now show as not injected in the in-session MCP entry and dialog instead of misreporting servers as injected.
- Managed Composio no longer shares a switch with a legacy server whose ID is `composio`.
- Clicking **Open MCP Switchboard settings** from the in-session MCP dialog no longer leaves the settings screen unresponsive; on wide screens the dialog now closes before navigating.

## [0.7.0] - 2026-12-04

### Added

- Read-only **MCP** entry in running sessions, new-session drafts, and New workspace—shown as a compact chip beside the composer on wide screens, as a full-width row at the bottom of the model selector panel when the composer overflows, and at the bottom of the **Agent settings** sheet (opened from the model button) on phones and narrow screens—showing how many MCP servers Switchboard injected (or will inject), with an amber dot for skipped enabled servers or pending settings changes, `~` when estimated, `0` with a red dot if settings cannot be read, and `!` on load errors.
- In-session MCP modal (centered dialog on desktop, host bottom sheet on phones and narrow screens) with two read-only groups: **Injected by this plugin** (exact injected/skipped entries and skip reasons, draft preview before the first message, or an estimate when no session record is available) and **Native config** (names inferred read-only from the current provider's CLI config file, or all three CLI config files in a draft before a model is selected, with duplicate-name and unreadable-file warnings), plus a button at the bottom to open MCP Switchboard settings.
- Notice banner in the dialog whenever saved settings differ from what was injected when the session started, reminding you to restart the session for changes to take effect.

### Changed

- Settings format is unchanged from 0.6.x—upgrading does not require restarting running agents, and you can downgrade directly back to 0.6.x (already-running agents show an estimated MCP list until reopened).

## [0.6.0] - 2026-12-04

### Changed

- **After upgrading, restart any running agent that uses OAuth or Composio once** (new agents are unaffected); your existing sign-ins are preserved.
- This version upgrades the settings format; **you cannot reinstall 0.5.x directly after upgrading**.
- Local gateway passcodes for OAuth and Composio entries are now isolated per server and cannot be used to access other servers.
- Renaming a server no longer drops its active connection.
- The stdio connection test confirmation now shows the command and all arguments as configured (instead of hiding parts that match environment variable values), while still listing environment variable names only.

### Fixed

- Connection test results and error output now hide more credentials—including tokens and sign-in details in URLs, command-line flags like `--token` and `--api-key`, and secret-named environment variables or headers (including `Cookie`), even for short values—without affecting actual requests.

## [0.5.0] - 2026-12-03

### Added

- Provider summary bar above the server list showing which providers receive enabled servers, with a **Manage providers** dialog to toggle or add them directly and a warning at the top of the list when none are selected.
- Confirmation toast notifications after **Disconnect** and **Clear all credentials** succeed.

### Changed

- Moved Provider settings (including adding and removing custom providers) from the bottom of the page into the **Manage providers** dialog above the server list.
- Redesigned server cards with an initial avatar (or terminal icon for stdio), transport label, single-line URL or command, status row (auth state and latest connection test result with tool count and latency), and a compact action bar with **Delete** and OAuth **Disconnect** moved into the `…` menu (still requiring confirmation).
- Updated the Composio notice in the server list to clarify that it injects into the same selected providers as other servers, and warns when no providers are selected.
- Server URLs in the **OAuth credentials** list no longer show query parameters or fragments after `?` or `#`.

### Fixed

- Fixed the stdio connection test confirmation dialog so its action buttons are no longer pushed off-screen on short phone viewports.

## [0.4.0] - 2026-12-02

### Added

- Managed Composio MCP support in settings: enable **Composio MCP**, customize its server name, sign in through your browser (or paste an `ak_` project key as a fallback), and test the connection directly.
- Composio app catalog with connected apps at the top, multi-column cards, and app search and tool browsing directly in settings.
- Composio app icons load independently of the list. The daemon fetches logos from `logos.composio.dev` without credentials and renders them locally as PNGs. The app shows an initial until a PNG is available.
- Composio account management for each app in an app details dialog, including connecting accounts in the browser (with an optional alias, and a way to cancel a prepared link), renaming, and removing connected accounts.
- A plugin icon.
- GitHub Actions CI workflow running type checks, tests, and client audits on Node 22 and Node 26.

### Changed

- Config export now skips the managed Composio entry, and **Clear all credentials** removes both OAuth and Composio credentials.
- Disconnecting a single OAuth server now asks for confirmation first.

## [0.3.0] - 2026-12-02

### Added

- OAuth browser sign-in for remote Streamable HTTP MCP servers, with automatic discovery fallback for servers using the legacy 2025-03-26 authorization layout (such as Atlassian).
- Local gateway (`127.0.0.1`) that forwards MCP traffic and refreshes tokens automatically, so agents get a local gateway address and passcode instead of OAuth tokens, along with **Disconnect** and **Clear all credentials** controls to revoke access.
- Cross-device OAuth sign-in by pasting the browser callback URL back into settings, automatically prepending `http://` when omitted (such as on iOS Safari).

### Changed

- Settings now save immediately on each action instead of using a draft step and bottom Save bar, and block overwriting entries modified elsewhere.
- Wide screens now display the server list in a multi-column card layout.
- Exported OAuth entries include only the upstream server URL without tokens, so you sign in again in the target CLI.

## [0.2.0] - 2026-12-02

### Added

- **Test** button for each saved HTTP (Streamable HTTP) and stdio server to verify connectivity, report tool count and server version, and inspect the first page of tools.
- Safety confirmation dialog before running stdio connection tests, showing the host, command, arguments, and environment variable names, with a 60-second timeout and redacted error output.
- **Export configuration** dialog to generate Claude JSON, Codex TOML, or Antigravity JSON from saved, enabled servers for manual copying without writing to any CLI config files.
- Warning banner in the export dialog whenever the generated configuration text contains secrets.

## [0.1.0] - 2026-12-02

### Added

- Settings screen (in English and Simplified Chinese) to add, edit, enable, disable, and delete stdio, HTTP, and SSE MCP servers in one place.
- Automatic injection of enabled MCP servers when opening agents for selected providers (`claude`, `codex`, `antigravity`, and `better-paseo-antigravity`), skipping history-only opens and Bots agents without touching native CLI configs.
- Paste JSON import (`mcpServers` object or server map) with a preview that automatically skips server names already in your list.
- Advisory warnings on save when a server name collides with Claude Code, Codex, or Antigravity native configs, or when a native config file cannot be read.
- Command Center shortcut (`Cmd+K` / `Ctrl+K`, search "MCP") to jump directly to MCP Switchboard settings.
