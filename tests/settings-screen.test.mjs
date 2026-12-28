import assert from "node:assert/strict";
import { test } from "node:test";
import { act } from "react";
import { testSubscription } from "../shared/connection-contracts.ts";
import { COMPOSIO_SERVER_ID } from "../shared/session-mcp-contracts.ts";
import { emptyOAuthStatus, mountScreen } from "./helpers/settings-screen.mjs";

test("editable inputs keep a fixed defaultValue during typing and reset or prefill when reopened", async (t) => {
  const screen = mountScreen(t, { platform: "ios" });
  const servers = Array.from({ length: 8 }, (_, i) => ({
    id: `srv-${i}`, name: `server-${i}`, enabled: true, config: { type: "stdio", command: "npx" },
  }));
  await screen.render(screen.ready("ime", {
    servers,
    profiles: [{ id: "prf-existing", name: "原来的名称", disabled: ["srv-0"] }],
  }));

  const assertTyping = async (input, initial, typed) => {
    assert.equal(input()?.props.value, undefined);
    assert.equal(input()?.props.defaultValue, initial);
    assert.equal(input()?.props.displayedText, initial);
    await act(async () => input().props.onChangeText(typed));
    assert.equal(input()?.props.value, undefined);
    assert.equal(input()?.props.defaultValue, initial);
    assert.equal(input()?.props.displayedText, typed);
  };

  await screen.press("addServer");
  await assertTyping(() => screen.find("TextInput", { accessibilityLabel: "name" }), "", "zhong");
  const command = () => screen.find("TextInput", { accessibilityLabel: "command" });
  const url = () => screen.find("TextInput", { accessibilityLabel: "url" });
  const switchTransport = (type) => act(async () => screen.find("SettingsSelect", { label: "transport" }).props.onValueChange(type));
  await act(async () => command().props.onChangeText("npx"));
  await switchTransport("http");
  assert.equal(url()?.props.displayedText, "");
  await act(async () => url().props.onChangeText("https://example.test/mcp"));
  await switchTransport("stdio");
  assert.equal(command()?.props.displayedText, "npx");
  await switchTransport("http");
  assert.equal(url()?.props.displayedText, "https://example.test/mcp");
  await screen.press("cancel");

  await screen.press("createProfile");
  const createName = () => screen.find("TextInput", { testID: "profile-create-name-input" });
  const search = () => screen.find("TextInput", { testID: "profile-switches-search" });
  await assertTyping(createName, "", "中文名称");
  await assertTyping(search, "", "server-1");
  assert.equal(Boolean(screen.find("Pressable", { testID: "profile-switch-srv-0" })), false);
  await screen.pressTestId("profile-switches-search-clear");
  assert.equal(search()?.props.displayedText, "");
  assert.equal(Boolean(screen.find("Pressable", { testID: "profile-switch-srv-0" })), true);
  await screen.press("cancel");
  await screen.press("createProfile");
  assert.equal(createName()?.props.displayedText, "");
  await screen.press("cancel");

  await screen.press("renameNamed");
  const renameName = () => screen.find("TextInput", { accessibilityLabel: "profileName" });
  await assertTyping(renameName, "原来的名称", "新的名称");
  await screen.press("cancel");
  await screen.press("renameNamed");
  assert.equal(renameName()?.props.displayedText, "原来的名称");
});

test("failed background settings reads retain open editor input and save against the latest revision", async (t) => {
  const screen = mountScreen(t);
  const { toasts } = screen.mocks;
  const initial = screen.ready("initial");
  await screen.render(initial);
  assert.equal(Boolean(screen.find("Pressable", { accessibilityLabel: "save" })), false);
  assert.equal(Boolean(screen.find("Pressable", { accessibilityLabel: "discardAndReload" })), false);

  await screen.press("addServer");
  await act(async () => {
    screen.find("TextInput", { accessibilityLabel: "name" }).props.onChangeText("typed-name");
    screen.find("TextInput", { accessibilityLabel: "command" }).props.onChangeText("npx");
  });

  await screen.render({ ...initial, status: "error" });
  assert.ok(screen.text("readError"));
  assert.equal(Boolean(screen.find("TextInput", { accessibilityLabel: "name" })), false);
  await screen.press("reload");
  assert.equal(screen.reload.mock.callCount(), 1);
  await screen.render({ ...initial, status: "invalid" });
  assert.ok(screen.text("invalidSettings"));
  assert.equal(screen.save.mock.callCount(), 0);

  await screen.render(screen.ready("newer"));
  assert.equal(screen.find("TextInput", { accessibilityLabel: "name" })?.props.displayedText, "typed-name");
  const beforeToasts = toasts.length;
  await screen.press("save");
  assert.equal(Boolean(screen.find("TextInput", { accessibilityLabel: "name" })), false);
  const { id } = screen.save.mock.calls[0].arguments[0].servers[0];
  assert.match(id, /^[A-Za-z0-9_-]{1,1024}$/);
  assert.notEqual(id, "typed-name");
  assert.deepEqual(screen.save.mock.calls[0]?.arguments, [
    {
      servers: [{ id, name: "typed-name", enabled: true, config: { type: "stdio", command: "npx" } }],
      providers: ["claude", "codex", "antigravity", "better-paseo-antigravity"],
      profiles: [],
      providerProfileDefaults: {},
    },
    "newer",
  ]);
  assert.equal(toasts.at(-1), "saved");
  assert.equal(toasts.length, beforeToasts + 1);

  await screen.press("addServer");
  await act(async () => screen.find("TextInput", { accessibilityLabel: "name" }).props.onChangeText("host-one"));
  await screen.render(screen.ready("other-revision"), "other");
  assert.equal(Boolean(screen.find("TextInput", { accessibilityLabel: "name" })), false);
});

test("saving succeeds immediately and names the native config sources the RPC could not check", async (t) => {
  const screen = mountScreen(t);
  screen.mocks.conflictsRead = async () => ({ conflicts: [], unreadable: ["~/.claude.json"] });
  await screen.render(screen.ready("initial"));
  await screen.toggleClaudeOff();
  assert.equal(screen.save.mock.callCount(), 1);
  assert.deepEqual(screen.save.mock.calls[0]?.arguments, [
    { servers: [], providers: ["codex", "antigravity", "better-paseo-antigravity"], profiles: [], providerProfileDefaults: {} },
    "initial",
  ]);
  await screen.waitForText("nativeSourcesUnreadable ~/.claude.json");
});

test("saving unlocks controls and refreshes OAuth before a delayed native conflict check finishes", async (t) => {
  const screen = mountScreen(t);
  const { toasts } = screen.mocks;
  let resolveConflicts;
  let oauthReads = 0;
  screen.mocks.conflictsRead = () => new Promise((resolve) => { resolveConflicts = resolve; });
  screen.mocks.oauthRead = async () => { oauthReads++; return emptyOAuthStatus(); };
  await screen.render(screen.ready("initial"));
  await screen.waitForText("oauthClear");
  const beforeToasts = toasts.length;
  const beforeReads = oauthReads;
  await screen.toggleClaudeOff();
  try {
    assert.equal(screen.save.mock.callCount(), 1);
    assert.equal(screen.find("Pressable", { testID: "provider-switch-claude" }).props.disabled, false);
    assert.deepEqual(toasts.slice(beforeToasts), ["saved"]);
    assert.equal(oauthReads, beforeReads + 1);
    assert.equal(Boolean(screen.text("nativeSourcesUnreadable ~/.codex/config.toml")), false);
  } finally {
    await act(async () => resolveConflicts({ conflicts: [], unreadable: ["~/.codex/config.toml"] }));
  }
  await screen.waitForText("nativeSourcesUnreadable ~/.codex/config.toml");
});

test("stdio consent uses saved settings, keeps the footer outside scrolling, and starts nothing on cancel", async (t) => {
  const screen = mountScreen(t, { compact: true });
  const { subscriptions, prepared } = screen.mocks;
  const secret = "fixture-stdio-secret";
  const entry = {
    id: "local", name: "local", enabled: true,
    config: { type: "stdio", command: "uv",
      args: ["tool", "run", "fixture-mcp", "--password", secret, "a", "b", "c", "--token", "q9", "--api-key=z7"], env: { API_KEY: secret } },
  };
  await screen.render(screen.ready("saved-revision", { servers: [entry] }));
  const baseline = subscriptions.length;
  const preparedBefore = prepared.length;
  await screen.press("probeNamed");
  assert.ok(screen.text("probeDownloadWarning"));
  assert.equal(screen.find("ModalContent", { scrollable: false }).findAllByType("ScrollView").length, 1);
  assert.equal(screen.find("ScrollView", {}).findAllByType("Pressable")
    .some(({ props }) => props.accessibilityLabel === "probeRun"), false);
  await screen.press("probeShowArgs");
  assert.ok(screen.find("ModalContent", { scrollable: false }).findAllByType("ScrollView")
    .some(({ props }) => props.style.maxHeight === 100));
  assert.equal(Boolean(screen.text(JSON.stringify(secret))), true);
  assert.equal(Boolean(screen.text('"q9"')), true);
  assert.equal(Boolean(screen.text('"--api-key=z7"')), true);
  assert.equal(subscriptions.length, baseline);
  await screen.press("cancel");
  assert.equal(subscriptions.length, baseline);
  assert.equal(prepared.length, preparedBefore);

  await screen.press("probeNamed");
  await screen.press("probeRun");
  assert.equal(subscriptions.length, baseline + 1);
  const subscription = subscriptions.at(-1);
  assert.equal(subscription.contract, testSubscription);
  assert.equal(prepared.length, preparedBefore + 1);
  assert.deepEqual(prepared.at(-1).target, { name: "local", revision: "saved-revision" });
  assert.deepEqual(testSubscription.input.parse(subscription.input), prepared.at(-1).input);
  assert.deepEqual(Object.keys(subscription.input), ["ticket"]);
  await act(async () => subscription.onEvent({ ok: true, ms: 12, toolCount: 1, toolNames: ["fixtureTool"] }));
  assert.equal(subscription.released, true);
  assert.ok(screen.text("probeCompactSuccessOne"));
  assert.ok(screen.text("fixtureTool"));

  await act(async () => screen.find("SettingsSwitch", { label: "local" }).props.onValueChange(false));
  assert.equal(screen.save.mock.callCount(), 1);
  assert.equal(screen.save.mock.calls[0].arguments[0].servers[0].enabled, false);
  assert.equal(screen.save.mock.calls[0].arguments[0].servers[0].id, entry.id);
  assert.equal(subscriptions.length, baseline + 1);
});

test("stdio consent displays URL arguments exactly as configured", async (t) => {
  const screen = mountScreen(t);
  const url = "https://u%2B:p%3A@example.test/u%2B?token=qs&page=2&label=long+label";
  const config = { type: "stdio", command: "npx", args: ["mcp-remote", url, `--url=${url}`] };
  await screen.render(screen.ready("saved", { servers: [{ id: "remote", name: "remote", enabled: true, config }] }));
  await screen.press("probeNamed");
  assert.equal(Boolean(screen.text(JSON.stringify(url))), true);
  assert.equal(Boolean(screen.text(JSON.stringify(`--url=${url}`))), true);
});

test("stdio consent shows the original command and all arguments and only lists env names", async (t) => {
  const screen = mountScreen(t);
  const envOnly = "fixture-env-only-private";
  const config = {
    type: "stdio", command: "evil-pkg", env: { TOKEN: "evil-pkg", SECONDARY_TOKEN: envOnly },
    args: ["evil-pkg", "--noAuth", "demo-mcp", "--token", "evil-pkg", "--authorization=evil-pkg", "--password=authorization"],
  };
  await screen.render(screen.ready("saved", { servers: [{ id: "local", name: "local", enabled: true, config }] }));
  await screen.press("probeNamed");
  await screen.press("probeShowArgs");
  const modal = screen.find("Modal", { title: "probeConsentTitle" });
  const lines = modal.findAllByType("Text").map(({ props }) => props.children).filter((value) => typeof value === "string");
  const preview = lines.filter((value) => value === config.command || value.startsWith('"'));
  assert.deepEqual(preview, [config.command, ...config.args.map((arg) => JSON.stringify(arg))]);
  assert.equal(lines.includes("probeEnvKeys 2 TOKEN, SECONDARY_TOKEN"), true);
  assert.equal(lines.some((value) => value.includes(envOnly)), false);
});

test("replacing the configuration under the same name saves immediately and clears the test result", async (t) => {
  const screen = mountScreen(t);
  const { subscriptions } = screen.mocks;
  const entry = { id: "remote", name: "remote", enabled: true, config: { type: "http", url: "https://before.test/mcp" } };
  await screen.render(screen.ready("before", { servers: [entry] }));
  await screen.press("probeNamed");
  await act(async () => subscriptions.at(-1).onEvent({ ok: true, ms: 12, toolNames: ["oldTool"] }));
  assert.ok(screen.text("oldTool"));

  await screen.press("editNamed");
  await act(async () => screen.find("TextInput", { accessibilityLabel: "url" }).props.onChangeText("https://after.test/mcp"));
  await screen.press("save");
  const [saved, revision] = screen.save.mock.calls[0].arguments;
  assert.equal(revision, "before");
  assert.equal(saved.servers[0].name, "remote");
  assert.equal(saved.servers[0].id, entry.id);
  assert.equal(saved.servers[0].config.url, "https://after.test/mcp");
  assert.equal(Boolean(screen.find("TextInput", { accessibilityLabel: "url" })), false);
  await screen.render(screen.ready("after", saved));
  assert.equal(Boolean(screen.text("probeCompactSuccess")), false);
  assert.equal(Boolean(screen.text("probeCompactSuccessOne")), false);
  assert.equal(Boolean(screen.text("oldTool")), false);
  assert.equal(screen.find("Pressable", { accessibilityLabel: "probeNamed" }).props.disabled, false);
});

test("the wide stdio consent keeps the process limit outside the clipped scroll area", async (t) => {
  const screen = mountScreen(t);
  const entry = { id: "local", name: "local", enabled: true, config: { type: "stdio", command: "npx", args: ["a", "b", "c", "d", "e", "f"] } };
  await screen.render(screen.ready("saved", { servers: [entry] }));
  await screen.press("probeNamed");
  await screen.press("probeShowArgs");
  assert.ok(screen.text("probeProcessLimit"));
  assert.equal(screen.find("ScrollView", {}).findAllByType("Text")
    .some(({ props }) => props.children === "probeProcessLimit"), false);
});

test("export warns about secrets before copying without draft notice and reports denied clipboard access", async (t) => {
  const screen = mountScreen(t);
  const { exportsRead, copies, toasts } = screen.mocks;
  const baseline = exportsRead.length;
  await screen.render(screen.ready("saved", {
    servers: [{ id: "local", name: "local", enabled: true, config: { type: "stdio", command: "npx", env: { TOKEN: "fixture" } } }],
  }));
  await screen.press("exportTitle");
  assert.deepEqual(exportsRead.slice(baseline), [{ format: "claude", serverIds: ["local"] }]);
  assert.equal(Boolean(screen.text("exportSavedOnly")), false);
  assert.ok(screen.text("exportSecretWarning"));
  const preview = screen.find("TextInput", { accessibilityLabel: "exportText" });
  assert.equal(preview.props.editable, false);
  assert.equal(preview.props.selectTextOnFocus, true);
  assert.equal(preview.props.value, "fixture-export-claude");
  await act(async () => screen.find("SettingsSelect", { label: "exportFormat" }).props.onValueChange("codex"));
  assert.deepEqual(exportsRead.slice(baseline), [
    { format: "claude", serverIds: ["local"] },
    { format: "codex", serverIds: ["local"] },
  ]);
  await screen.press("exportCopy");
  assert.equal(copies.at(-1), "fixture-export-codex");
  assert.equal(toasts.at(-1), "exportCopyFailed");
});

test("export keeps a single managed Composio notice with or without selected servers", async (t) => {
  const screen = mountScreen(t);
  const { exportsRead } = screen.mocks;
  const composio = { name: "router", enabled: true };
  const notices = () => screen.findAll("Text", { children: "entryIssue router exportComposio" }).length;
  screen.mocks.exportConfig = async () => ({
    text: "fixture-export",
    containsSecrets: false,
    skipped: [{ name: composio.name, reason: "exportComposio" }],
    notes: [],
  });

  await screen.render(screen.ready("composio-only", { composio }));
  await screen.press("exportTitle");
  assert.equal(exportsRead.length, 0);
  assert.equal(notices(), 1, "Composio-only settings show the notice without an export request");
  await screen.dismissModal();

  await screen.render(screen.ready("with-server", {
    composio,
    servers: [{ id: "local", name: "local", enabled: true, config: { type: "stdio", command: "npx" } }],
  }));
  await screen.press("exportTitle");
  assert.deepEqual(exportsRead, [{ format: "claude", serverIds: ["local"] }]);
  assert.equal(screen.find("TextInput", { accessibilityLabel: "exportText" })?.props.value, "fixture-export");
  assert.equal(notices(), 1, "the RPC response does not duplicate the notice");
  await screen.press("exportSelectNone");
  assert.equal(exportsRead.length, 1);
  assert.equal(notices(), 1, "clearing the selection keeps the notice");
});

test("export search filters only visible rows and bulk actions apply to all saved servers", async (t) => {
  const screen = mountScreen(t, { compact: true, platform: "ios" });
  const servers = Array.from({ length: 8 }, (_, i) => ({
    id: `srv-${i}`, name: `server-${i}`, enabled: i !== 7, config: { type: "stdio", command: "npx" },
  }));
  const { exportsRead } = screen.mocks;
  await screen.render(screen.ready("saved", { servers, composio: { name: "router", enabled: true } }));
  await screen.press("exportTitle");
  assert.equal(Boolean(screen.text("exportSelectedCount 7/8")), true);
  const toggle = (id) => screen.find("Pressable", { testID: `export-switch-${id}` });
  for (const entry of servers) assert.equal(toggle(entry.id)?.props.accessibilityState.checked, entry.enabled);
  assert.equal(Boolean(screen.text("exportServerDisabled")), true);
  assert.equal(toggle("srv-7")?.props.disabled, false);

  const search = screen.find("TextInput", { testID: "export-servers-search" });
  await act(async () => search.props.onChangeText(" SERVER-7 "));
  assert.equal(Boolean(toggle("srv-0")), false);
  assert.equal(Boolean(toggle("srv-7")), true);
  assert.equal(Boolean(screen.text("exportSelectedCount 7/8")), true);
  assert.equal(exportsRead.length, 1);

  await screen.press("exportSelectAll");
  assert.deepEqual(exportsRead.at(-1), { format: "claude", serverIds: servers.map(({ id }) => id) });
  assert.equal(Boolean(screen.text("exportSelectedCount 8/8")), true);
  const callsBeforeClear = exportsRead.length;
  await screen.press("exportSelectNone");
  assert.equal(exportsRead.length, callsBeforeClear);
  assert.equal(Boolean(screen.text("exportSelectedCount 0/8")), true);
  assert.equal(Boolean(screen.text("exportSelectRequired")), true);
  assert.equal(screen.find("Pressable", { accessibilityLabel: "exportCopy" })?.props.disabled, true);
});

test("the card menu preselects its disabled server and settings export opens with fresh defaults", async (t) => {
  const screen = mountScreen(t);
  const { exportsRead } = screen.mocks;
  const servers = [
    { id: "on", name: "enabled", enabled: true, config: { type: "stdio", command: "npx" } },
    { id: "off", name: "disabled", enabled: false, config: { type: "stdio", command: "npx" } },
  ];
  await screen.render(screen.ready("saved", { servers }));
  await act(async () => screen.findAll("Pressable", { accessibilityLabel: "moreActionsNamed" })[1].props.onPress());
  await screen.press("exportNamed");
  assert.deepEqual(exportsRead.at(-1), { format: "claude", serverIds: ["off"] });
  assert.equal(Boolean(screen.find("TextInput", { testID: "export-servers-search" })), false);
  await screen.pressTestId("export-switch-on");
  assert.deepEqual(exportsRead.at(-1), { format: "claude", serverIds: ["on", "off"] });
  await act(async () => screen.find("SettingsSelect", { label: "exportFormat" }).props.onValueChange("codex"));
  assert.deepEqual(exportsRead.at(-1), { format: "codex", serverIds: ["on", "off"] });
  await screen.dismissModal();
  await screen.press("exportTitle");
  assert.deepEqual(exportsRead.at(-1), { format: "claude", serverIds: ["on"] });
});

test("export preview and copy use only the latest selection response", async (t) => {
  const screen = mountScreen(t);
  const pending = [];
  screen.mocks.exportConfig = () => new Promise((resolve) => pending.push(resolve));
  await screen.render(screen.ready("saved", {
    servers: [
      { id: "first", name: "first", enabled: true, config: { type: "stdio", command: "npx" } },
      { id: "second", name: "second", enabled: false, config: { type: "stdio", command: "npx" } },
    ],
  }));
  await screen.press("exportTitle");
  await screen.pressTestId("export-switch-second");
  assert.equal(pending.length, 2);
  const finish = (index, text) => act(async () => pending[index]({ text, containsSecrets: false, skipped: [], notes: [] }));
  const preview = () => screen.find("TextInput", { accessibilityLabel: "exportText" })?.props.value;
  assert.equal(screen.find("Pressable", { accessibilityLabel: "exportCopy" })?.props.disabled, true);
  await finish(1, "fixture-latest-config");
  await finish(0, "fixture-older-config");
  assert.equal(preview(), "fixture-latest-config");
  await screen.press("exportCopy");
  assert.equal(screen.mocks.copies.at(-1), "fixture-latest-config");
});

test("a saved OAuth entry keeps its auth flag when edited and changing its URL shows a warning", async (t) => {
  const screen = mountScreen(t);
  const entry = { id: "remote", name: "remote", enabled: true, auth: "oauth", config: { type: "http", url: "https://resource.test/mcp" } };
  screen.mocks.oauthStatus = { ...emptyOAuthStatus(), entries: [{ name: entry.name, url: entry.config.url, state: "connected" }] };
  await screen.render(screen.ready("saved", { servers: [entry] }));
  await screen.waitForText("oauthConnected");
  await screen.press("editNamed");
  assert.equal(screen.find("SettingsSwitch", { label: "oauthOption" }).props.value, true);
  await act(async () => screen.find("TextInput", { accessibilityLabel: "headers" }).props.onChangeText("X-Sample: value"));
  await screen.press("save");
  const [values] = screen.save.mock.calls[0].arguments;
  assert.equal(values.servers[0].auth, "oauth");
  await screen.render(screen.ready("new", values));
  await screen.waitForText("oauthConnected");
  await screen.press("editNamed");
  await act(async () => screen.find("TextInput", { accessibilityLabel: "url" }).props.onChangeText("https://different.test/mcp"));
  assert.ok(screen.text("oauthUrlChanged"));
});

test("editor save failure keeps the modal open with user input and shows an error", async (t) => {
  const screen = mountScreen(t, { saveImpl: async () => false });
  await screen.render(screen.ready("initial"));
  await screen.press("addServer");
  await act(async () => {
    screen.find("TextInput", { accessibilityLabel: "name" }).props.onChangeText("kept-name");
    screen.find("TextInput", { accessibilityLabel: "command" }).props.onChangeText("uvx");
  });
  await screen.press("save");
  assert.equal(screen.save.mock.callCount(), 1);
  assert.equal(screen.find("TextInput", { accessibilityLabel: "name" })?.props.displayedText, "kept-name");
  assert.equal(screen.find("TextInput", { accessibilityLabel: "command" })?.props.displayedText, "uvx");
  assert.ok(screen.text("dialogSaveError"));
});

test("editing detects a simultaneous change to the same server and keeps the typed input", async (t) => {
  const screen = mountScreen(t);
  const entry = { id: "local", name: "local", enabled: true, config: { type: "http", url: "https://before.test/mcp" } };
  const updated = { ...entry, enabled: false, config: { ...entry.config, url: "https://after.test/mcp" } };
  await screen.render(screen.ready("rev-1", { servers: [entry] }));
  await screen.press("editNamed");
  await act(async () => screen.find("TextInput", { accessibilityLabel: "name" }).props.onChangeText("keep-my-edit"));
  await screen.render(screen.ready("rev-2", { servers: [updated] }));
  await screen.press("save");
  assert.equal(screen.save.mock.callCount(), 0);
  assert.equal(screen.find("TextInput", { accessibilityLabel: "name" })?.props.displayedText, "keep-my-edit");
  assert.ok(screen.text("serverEditConflict"));
  await screen.press("cancel");
  await screen.press("editNamed");
  assert.equal(screen.find("TextInput", { accessibilityLabel: "url" })?.props.displayedText, updated.config.url);
  await screen.render(screen.ready("rev-3"));
  await screen.press("save");
  assert.equal(screen.save.mock.callCount(), 0);
  assert.ok(screen.text("serverEditConflict"));
});

test("editing uses the latest revision for unrelated changes and still rejects a duplicate rename", async (t) => {
  const screen = mountScreen(t);
  const entry = { id: "local", name: "local", enabled: true, config: { type: "stdio", command: "npx", env: { A: "a", B: "b" } } };
  const other = { id: "taken", name: "taken", enabled: false, config: { type: "stdio", command: "uvx" } };
  await screen.render(screen.ready("rev-1", { servers: [entry] }));
  await screen.press("editNamed");
  await act(async () => screen.find("TextInput", { accessibilityLabel: "name" }).props.onChangeText("taken"));
  const reordered = { ...entry, config: { ...entry.config, env: { B: "b", A: "a" } } };
  const latest = screen.ready("rev-2", { servers: [reordered, other] });
  await screen.render(latest);
  await screen.press("save");
  assert.equal(screen.save.mock.callCount(), 0);
  assert.ok(screen.text("duplicateName"));
  await act(async () => screen.find("TextInput", { accessibilityLabel: "name" }).props.onChangeText("unique"));
  await screen.press("save");
  assert.deepEqual(screen.save.mock.calls[0]?.arguments, [
    { ...latest.values, servers: [{ ...entry, name: "unique" }, other] }, "rev-2",
  ]);
});

test("server enable switch saves immediately, rolls back on failure, and shows reload on conflict", async (t) => {
  let resolveSave;
  const screen = mountScreen(t, {
    saveImpl: () => new Promise((resolve) => { resolveSave = resolve; }),
  });
  const { toasts } = screen.mocks;
  const entry = { id: "local", name: "local", enabled: true, config: { type: "stdio", command: "npx" } };
  await screen.render(screen.ready("rev-1", { servers: [entry] }));
  const beforeToasts = toasts.length;

  await act(async () => {
    screen.find("SettingsSwitch", { label: "local" }).props.onValueChange(false);
  });
  assert.equal(screen.find("SettingsSwitch", { label: "local" }).props.value, false);
  assert.equal(screen.find("SettingsSwitch", { label: "local" }).props.disabled, true);

  await act(async () => resolveSave(false));
  assert.equal(screen.find("SettingsSwitch", { label: "local" }).props.value, true);
  assert.equal(screen.find("SettingsSwitch", { label: "local" }).props.disabled, false);
  assert.equal(toasts.at(-1), "saveError");
  assert.equal(toasts.length, beforeToasts + 1);
  assert.ok(screen.text("saveError"));
  assert.ok(screen.find("Pressable", { accessibilityLabel: "reload" }));

  await screen.render(screen.ready("rev-1", { servers: [entry] }, { saveError: "revision conflict" }));
  await screen.press("reload");
  assert.equal(screen.reload.mock.callCount(), 1);
});

test("deleting a server via the overflow menu requires confirmation before saving", async (t) => {
  const screen = mountScreen(t);
  const entry = { id: "local", name: "local", enabled: true, config: { type: "stdio", command: "npx" } };
  await screen.render(screen.ready("rev-1", { servers: [entry] }));

  assert.equal(Boolean(screen.find("Pressable", { accessibilityLabel: "removeNamed" })), false);
  await screen.press("moreActionsNamed");
  assert.equal(Boolean(screen.find("Pressable", { accessibilityLabel: "oauthDisconnect" })), false);
  await screen.press("removeNamed");
  assert.equal(screen.save.mock.callCount(), 0);
  assert.ok(screen.text("removeConfirmBody"));
  await screen.press("cancel");
  assert.equal(screen.save.mock.callCount(), 0);
  assert.equal(Boolean(screen.text("removeConfirmBody")), false);

  await screen.press("moreActionsNamed");
  await screen.press("removeNamed");
  await screen.press("remove");
  assert.equal(screen.save.mock.callCount(), 1);
  assert.deepEqual(screen.save.mock.calls[0].arguments, [
    { servers: [], providers: ["claude", "codex", "antigravity", "better-paseo-antigravity"], profiles: [], providerProfileDefaults: {} },
    "rev-1",
  ]);
  assert.equal(Boolean(screen.text("removeConfirmBody")), false);

  await screen.render(screen.ready("rev-2", screen.save.mock.calls[0].arguments[0]));
  await screen.press("addServer");
  await act(async () => {
    screen.find("TextInput", { accessibilityLabel: "name" }).props.onChangeText(entry.name);
    screen.find("TextInput", { accessibilityLabel: "command" }).props.onChangeText(entry.config.command);
  });
  await screen.press("save");
  const [rebuilt] = screen.save.mock.calls[1].arguments[0].servers;
  assert.equal(rebuilt.name, entry.name);
  assert.match(rebuilt.id, /^[A-Za-z0-9_-]{1,1024}$/);
  assert.notEqual(rebuilt.id, entry.id);
});

test("deleting rejects a same-name replacement until the user opens a new confirmation", async (t) => {
  const screen = mountScreen(t);
  const entry = { id: "local", name: "local", enabled: true, config: { type: "stdio", command: "npx" } };
  const replacement = { ...entry, config: { ...entry.config, command: "uvx" } };
  await screen.render(screen.ready("rev-1", { servers: [entry] }));
  await screen.press("moreActionsNamed");
  await screen.press("removeNamed");
  const latest = screen.ready("rev-2", { servers: [replacement] });
  await screen.render(latest);
  await screen.press("remove");
  assert.equal(screen.save.mock.callCount(), 0);
  assert.ok(screen.text("serverDeleteConflict"));
  assert.equal(screen.find("Pressable", { accessibilityLabel: "remove" })?.props.disabled, true);
  await screen.press("cancel");
  await screen.press("moreActionsNamed");
  await screen.press("removeNamed");
  await screen.press("remove");
  assert.deepEqual(screen.save.mock.calls[0]?.arguments, [{ ...latest.values, servers: [] }, "rev-2"]);
});

test("controls that trigger saves are disabled and concurrent saves are blocked while saving is in progress", async (t) => {
  let resolveSave;
  const screen = mountScreen(t, {
    saveImpl: () => new Promise((resolve) => { resolveSave = resolve; }),
  });
  const entry = { id: "local", name: "local", enabled: true, config: { type: "stdio", command: "npx" } };
  await screen.render(screen.ready("rev-1", { servers: [entry] }));

  await screen.press("addCustomProvider");
  await act(async () => screen.find("TextInput", { accessibilityLabel: "providerId" }).props.onChangeText("custom-cli"));
  assert.equal(screen.find("Pressable", { accessibilityLabel: "addProvider" }).props.disabled, false);

  await act(async () => {
    screen.find("SettingsSwitch", { label: "local" }).props.onValueChange(false);
  });
  assert.equal(screen.find("SettingsSwitch", { label: "local" }).props.disabled, true);
  assert.equal(screen.find("Pressable", { testID: "provider-switch-claude" }).props.disabled, true);
  assert.equal(screen.find("Pressable", { accessibilityLabel: "addServer" }).props.disabled, true);
  assert.equal(screen.find("Pressable", { accessibilityLabel: "importJson" }).props.disabled, true);
  assert.equal(screen.find("Pressable", { accessibilityLabel: "editNamed" }).props.disabled, true);
  assert.equal(screen.find("Pressable", { accessibilityLabel: "moreActionsNamed" }).props.disabled, true);
  assert.equal(screen.find("Pressable", { accessibilityLabel: "addProvider" }).props.disabled, true);

  await act(async () => {
    screen.find("Pressable", { testID: "provider-switch-claude" }).props.onPress();
    screen.find("Pressable", { accessibilityLabel: "addProvider" }).props.onPress();
  });
  assert.equal(screen.save.mock.callCount(), 1);

  await act(async () => resolveSave(true));
  assert.equal(screen.find("SettingsSwitch", { label: "local" }).props.disabled, false);
  assert.equal(screen.find("Pressable", { testID: "provider-switch-claude" }).props.disabled, false);
  assert.equal(screen.find("Pressable", { accessibilityLabel: "addServer" }).props.disabled, false);
  assert.equal(screen.find("Pressable", { accessibilityLabel: "addProvider" }).props.disabled, false);
});

test("import JSON saves immediately with distinct IDs and keeps input on failure", async (t) => {
  let allowSave = false;
  const screen = mountScreen(t, { saveImpl: async () => allowSave });
  const existing = { id: "imported", name: "existing", enabled: true, config: { type: "stdio", command: "uvx" } };
  await screen.render(screen.ready("rev-1", { servers: [existing] }));
  await screen.press("importJson");
  const payload = JSON.stringify({ mcpServers: {
    imported: { command: "npx", id: "untrusted" }, second: { url: "https://example.test/mcp" },
  } });
  await act(async () => screen.find("TextInput", { accessibilityLabel: "json" }).props.onChangeText(payload));
  await screen.press("preview");
  await screen.press("importValid");
  assert.equal(screen.save.mock.callCount(), 1);
  assert.ok(screen.text("dialogSaveError"));
  assert.equal(screen.find("TextInput", { accessibilityLabel: "json" })?.props.displayedText, payload);

  allowSave = true;
  await screen.press("importValid");
  assert.equal(screen.save.mock.callCount(), 2);
  assert.equal(Boolean(screen.find("TextInput", { accessibilityLabel: "json" })), false);
  const servers = screen.save.mock.calls[1].arguments[0].servers;
  const [, first, second] = servers;
  assert.equal(new Set(servers.map(({ id }) => id)).size, 3);
  assert.match(first.id, /^[A-Za-z0-9_-]{1,1024}$/);
  assert.match(second.id, /^[A-Za-z0-9_-]{1,1024}$/);
  assert.notEqual(first.id, "untrusted");
  assert.deepEqual(servers, [
    existing,
    { id: first.id, name: "imported", enabled: true, config: { type: "stdio", command: "npx" } },
    { id: second.id, name: "second", enabled: true, config: { type: "http", url: "https://example.test/mcp" } },
  ]);
  await screen.press("importJson");
  assert.equal(screen.find("TextInput", { accessibilityLabel: "json" })?.props.displayedText, "");
});

test("the Providers section only lists available or saved providers after loading", async (t) => {
  const screen = mountScreen(t);
  screen.mocks.providerAvailability = [
    { provider: "claude", available: true, error: null },
    { provider: "detected-cli", available: true, error: null },
    { provider: "better-paseo-antigravity", available: false, error: null },
  ];
  await screen.render(screen.ready("rev-1", { providers: ["claude"] }));
  await screen.waitFor(() => screen.find("View", { testID: "provider-row-detected-cli" }));
  assert.equal(Boolean(screen.find("View", { testID: "provider-row-better-paseo-antigravity" })), false);
  assert.equal(Boolean(screen.find("View", { testID: "provider-row-antigravity" })), false);
});

test("a successful provider list response may omit its error field", async (t) => {
  const screen = mountScreen(t);
  screen.mocks.listAvailableProviders = async () => ({
    providers: [{ provider: "detected-cli", available: true, error: null }],
  });
  await screen.render(screen.ready("rev-1", { providers: [] }));
  await screen.waitFor(() => screen.find("View", { testID: "provider-row-detected-cli" }));
  assert.equal(Boolean(screen.find("View", { testID: "provider-row-claude" })), false);
});

test("unavailable providers with saved selections or defaults remain removable", async (t) => {
  const screen = mountScreen(t);
  screen.mocks.providerAvailability = [{ provider: "detected-cli", available: true, error: null }];
  const ready = screen.ready("rev-1", {
    providers: ["codex"],
    profiles: [{ id: "prf-1", name: "Light", disabled: [] }],
    providerProfileDefaults: { antigravity: "prf-1" },
  });
  await screen.render(ready);
  await screen.waitFor(() => screen.find("View", { testID: "provider-row-detected-cli" }));
  assert.equal(screen.find("Pressable", { testID: "provider-switch-codex" }).props.accessibilityState.checked, true);
  assert.equal(screen.find("Pressable", { testID: "provider-switch-antigravity" }).props.accessibilityState.checked, false);
  for (const provider of ["codex", "antigravity"]) {
    const row = screen.find("View", { testID: `provider-row-${provider}` });
    assert.equal(row.findAllByType("Pressable").some(({ props }) => props.accessibilityLabel === "removeNamed"), true);
  }
  assert.equal(screen.save.mock.calls.length, 0);
  const boundRow = screen.find("View", { testID: "provider-row-antigravity" });
  await act(async () => {
    boundRow.findAllByType("Pressable").find(({ props }) => props.accessibilityLabel === "removeNamed").props.onPress();
  });
  assert.deepEqual(screen.save.mock.calls[0]?.arguments[0], { ...ready.values, providerProfileDefaults: {}, customProviders: undefined });
});

test("provider snapshot updates refetch the list while settings are open", async (t) => {
  const screen = mountScreen(t);
  screen.mocks.providerAvailability = [{ provider: "old-cli", available: true, error: null }];
  await screen.render(screen.ready("rev-1", { providers: [] }));
  await screen.waitFor(() => screen.find("View", { testID: "provider-row-old-cli" }));

  screen.mocks.providerAvailability = [];
  await act(async () => {
    for (const listener of screen.mocks.providerListeners) listener({ entries: [] });
  });
  await screen.waitFor(() => !screen.find("View", { testID: "provider-row-old-cli" }));
  assert.equal(Boolean(screen.find("View", { testID: "provider-row-claude" })), false);
  assert.equal(screen.save.mock.calls.length, 0);

  await screen.unmount();
  assert.equal(screen.mocks.providerListeners.size, 0);
});

test("a provider snapshot update supersedes an in-flight initial list request", async (t) => {
  const screen = mountScreen(t);
  let finishInitialRequest;
  const initialRequest = new Promise((resolve) => { finishInitialRequest = resolve; });
  screen.mocks.listAvailableProviders = t.mock.fn(() => initialRequest);
  const firstList = screen.mocks.listAvailableProviders;
  await screen.render(screen.ready("rev-1", { providers: [] }));
  assert.equal(firstList.mock.calls.length, 1);
  assert.equal(Boolean(screen.find("View", { testID: "provider-row-claude" })), true);

  screen.mocks.listAvailableProviders = async () => ({
    providers: [{ provider: "new-cli", available: true, error: null }],
    error: null,
  });
  await act(async () => {
    for (const listener of screen.mocks.providerListeners) listener({ entries: [] });
    finishInitialRequest({ providers: [{ provider: "old-cli", available: true, error: null }], error: null });
  });
  await screen.waitFor(() => screen.find("View", { testID: "provider-row-new-cli" }));
  assert.equal(Boolean(screen.find("View", { testID: "provider-row-old-cli" })), false);
});

test("adding and removing a custom provider in settings saves immediately and closes the form only on success", async (t) => {
  let allowSave = false;
  const screen = mountScreen(t, { saveImpl: async () => allowSave });
  await screen.render(screen.ready("rev-1"));
  assert.equal(Boolean(screen.find("TextInput", { accessibilityLabel: "providerId" })), false);

  await screen.press("addCustomProvider");
  await act(async () => screen.find("TextInput", { accessibilityLabel: "providerId" }).props.onChangeText("custom-cli"));
  await screen.press("addProvider");
  assert.equal(screen.save.mock.callCount(), 1);
  assert.equal(screen.find("TextInput", { accessibilityLabel: "providerId" }).props.displayedText, "custom-cli");

  allowSave = true;
  await screen.press("addProvider");
  assert.equal(screen.save.mock.callCount(), 2);
  assert.equal(Boolean(screen.find("TextInput", { accessibilityLabel: "providerId" })), false);
  const [withCustom] = screen.save.mock.calls[1].arguments;
  assert.ok(withCustom.providers.includes("custom-cli"));

  await screen.render(screen.ready("rev-2", {
    ...withCustom,
    profiles: [{ id: "prf-1", name: "Light", disabled: [] }],
    providerProfileDefaults: { "custom-cli": "prf-1", codex: "prf-1" },
  }));
  assert.equal(Boolean(screen.text("providerCustomBadge")), true);
  await screen.pressTestId("provider-switch-custom-cli");
  const [turnedOff] = screen.save.mock.calls[2].arguments;
  assert.equal(turnedOff.providers.includes("custom-cli"), false);
  assert.deepEqual(turnedOff.customProviders, ["custom-cli"]);
  assert.deepEqual(turnedOff.providerProfileDefaults, { "custom-cli": "prf-1", codex: "prf-1" });

  await screen.render(screen.ready("rev-3", turnedOff));
  assert.equal(screen.find("Pressable", { testID: "provider-default-custom-cli" }).props.disabled, true);
  assert.equal(Boolean(screen.text("providerDefaultInactiveHint")), true);
  const customRow = screen.find("View", { testID: "provider-row-custom-cli" });
  const remove = customRow.findAllByType("Pressable").find(({ props }) => props.accessibilityLabel === "removeNamed");
  await act(async () => remove.props.onPress());
  const [removed] = screen.save.mock.calls[3].arguments;
  assert.deepEqual(removed.customProviders, []);
  assert.deepEqual(removed.providerProfileDefaults, { codex: "prf-1" });
  assert.equal(removed.providers.includes("custom-cli"), false);
});

test("server list adapts card widths to 1, 2, and 3 columns based on container width", async (t) => {
  const screen = mountScreen(t);
  const servers = [
    { id: "alpha", name: "alpha", enabled: true, config: { type: "http", url: "https://alpha.example.test/very/long/path/mcp" } },
    { id: "beta", name: "beta", enabled: true, config: { type: "stdio", command: "npx" } },
    { id: "gamma", name: "gamma", enabled: false, config: { type: "sse", url: "https://gamma.example.test/sse" } },
  ];
  await screen.render(screen.ready("rev-1", { servers }));

  const grid = () => screen.find("View", { testID: "server-grid" });
  const cards = () => grid().findAll((node) => node.type === "View" && node.props.testID === "server-card");
  assert.deepEqual(grid().props.style, {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "flex-start",
    gap: 12,
  });
  assert.deepEqual(cards().map((card) => card.props.style.width), ["100%", "100%", "100%"]);
  assert.equal(screen.text("https://alpha.example.test/very/long/path/mcp").props.numberOfLines, 1);
  assert.equal(screen.find("SettingsSwitch", { label: "alpha" }).props.hint, "HTTP");
  assert.equal(screen.find("SettingsSwitch", { label: "beta" }).props.hint, "STDIO");
  assert.equal(screen.find("SettingsSwitch", { label: "gamma" }).props.hint, "SSE");
  assert.equal(cards()[1].findAllByType("Icon").some(({ props }) => props.name === "Terminal"), true);

  await act(async () => grid().props.onLayout({ nativeEvent: { layout: { width: 600 } } }));
  assert.deepEqual(cards().map((card) => card.props.style.width), ["100%", "100%", "100%"]);

  await act(async () => grid().props.onLayout({ nativeEvent: { layout: { width: 900 } } }));
  assert.deepEqual(cards().map((card) => card.props.style.width), [444, 444, 444]);

  await act(async () => grid().props.onLayout({ nativeEvent: { layout: { width: 1300 } } }));
  assert.deepEqual(cards().map((card) => card.props.style.width), [425, 425, 425]);
});

test("short compact stdio consent scrolls the full body and keeps footer buttons pinned", async (t) => {
  const screen = mountScreen(t, { compact: true, dimensions: { width: 375, height: 667 } });
  const entry = { id: "local", name: "local", enabled: true, config: { type: "stdio", command: "npx", args: ["a", "b", "c", "d", "e", "f"] } };
  await screen.render(screen.ready("saved", { servers: [entry] }));
  await screen.press("probeNamed");

  const modalContent = screen.find("ModalContent", { scrollable: false });
  assert.equal(modalContent.props.style?.minHeight, 0);
  const scroll = modalContent.findAllByType("ScrollView")[0];
  assert.equal(scroll.props.style.flexShrink, 1);
  assert.equal(scroll.props.style.minHeight, 0);
  assert.equal(scroll.props.style.maxHeight <= 260, true);
  assert.equal(scroll.findAllByType("Text").some(({ props }) => props.children === "probeProcessLimit"), true);
  assert.equal(scroll.findAllByType("Pressable").some(({ props }) => props.accessibilityLabel === "probeRun"), false);
  assert.equal(Boolean(screen.find("Pressable", { accessibilityLabel: "probeRun" })), true);
  assert.equal(Boolean(screen.find("Pressable", { accessibilityLabel: "cancel" })), true);
});

test("Provider picker saves immediately, closes on the current choice without saving, and locks controls while saving", async (t) => {
  let resolveSave;
  const screen = mountScreen(t, {
    compact: true,
    dimensions: { width: 375, height: 667 },
    saveImpl: () => new Promise((resolve) => { resolveSave = resolve; }),
  });
  const ready = screen.ready("rev-1", {
    servers: [{ id: "srv-1", name: "notion", enabled: true, config: { type: "stdio", command: "npx" } }],
    profiles: [{ id: "prf-1", name: "Light", disabled: ["srv-1"] }],
  });
  await screen.render(ready);

  assert.equal(Boolean(screen.find("View", { testID: "provider-summary" })), false);
  assert.equal(Boolean(screen.find("View", { testID: "provider-summary-warning" })), false);
  assert.equal(screen.find("Pressable", { testID: "provider-switch-claude" }).props.accessibilityState.checked, true);
  await screen.pressTestId("provider-default-claude");
  assert.ok(screen.find("Modal", { title: "providerDefaultPickerTitle" }));
  assert.equal(screen.find("ModalContent", {}).props.scrollable, false);
  const scroll = screen.find("ScrollView", {});
  assert.ok(scroll.props.style.maxHeight <= 267);
  assert.equal(Boolean(screen.text("providerDefaultNoneDetail")), true);
  assert.equal(Boolean(screen.text("profileSummaryOff")), true);
  assert.equal(screen.find("Pressable", { testID: "provider-default-option-none" }).props.accessibilityState.selected, true);

  await screen.pressTestId("provider-default-option-none");
  assert.equal(screen.save.mock.callCount(), 0);
  assert.equal(Boolean(screen.find("Modal", { title: "providerDefaultPickerTitle" })), false);

  await screen.pressTestId("provider-default-claude");
  await screen.pressTestId("provider-default-option-prf-1");
  assert.equal(Boolean(screen.find("Modal", { title: "providerDefaultPickerTitle" })), false);
  assert.equal(screen.find("Pressable", { testID: "provider-switch-codex" }).props.disabled, true);
  assert.equal(screen.find("Pressable", { testID: "provider-default-claude" }).props.disabled, true);
  await screen.pressTestId("provider-switch-codex");
  assert.deepEqual(screen.save.mock.calls[0].arguments, [
    { ...ready.values, providerProfileDefaults: { claude: "prf-1" } },
    "rev-1",
  ]);
  assert.equal(screen.save.mock.callCount(), 1);
  await act(async () => resolveSave(true));
  assert.equal(screen.find("Pressable", { testID: "provider-switch-codex" }).props.disabled, false);
});

test("Provider picker closes without saving when another client removes the target", async (t) => {
  const screen = mountScreen(t);
  const profiles = [{ id: "prf-1", name: "Light", disabled: [] }];
  await screen.render(screen.ready("rev-1", { providers: ["custom-cli"], customProviders: ["custom-cli"], profiles }));
  await screen.pressTestId("provider-default-custom-cli");

  await screen.render(screen.ready("rev-2", { providers: [], customProviders: [], profiles }));
  assert.equal(Boolean(screen.find("View", { testID: "provider-row-custom-cli" })), false);
  await screen.pressTestId("provider-default-option-prf-1");
  assert.equal(Boolean(screen.find("Modal", { title: "providerDefaultPickerTitle" })), false);
  assert.equal(screen.save.mock.callCount(), 0);

  await screen.render(screen.ready("rev-3", { providers: ["custom-cli"], customProviders: ["custom-cli"], profiles }));
  await screen.pressTestId("provider-default-custom-cli");
  await screen.render(screen.ready("rev-4", { providers: [], customProviders: ["custom-cli"], profiles }));
  await screen.pressTestId("provider-default-option-prf-1");
  assert.equal(screen.save.mock.callCount(), 1);
  const [saved, revision] = screen.save.mock.calls[0].arguments;
  assert.equal(revision, "rev-4");
  assert.deepEqual(saved.providers, []);
  assert.deepEqual(saved.providerProfileDefaults, { "custom-cli": "prf-1" });
});

test("selecting zero providers warns above servers and in the Providers section and preserves the Composio notice", async (t) => {
  const screen = mountScreen(t);
  const entry = { id: "alpha", name: "alpha", enabled: true, config: { type: "http", url: "https://alpha.example.test/mcp" } };
  await screen.render(screen.ready("rev-1", {
    servers: [entry],
    providers: [],
    composio: { name: "composio", enabled: true },
  }));

  assert.equal(Boolean(screen.find("View", { testID: "provider-summary" })), false);
  assert.equal(Boolean(screen.find("View", { testID: "provider-summary-warning" })), true);
  assert.equal(Boolean(screen.find("View", { testID: "provider-section-warning" })), true);
  assert.equal(Boolean(screen.text("noProvidersTopWarning")), true);
  assert.equal(screen.findAll("Text", { children: "noProvidersWarning" }).length, 1);
  const card = screen.find("View", { testID: "server-card" });
  assert.equal(card.findAllByType("Text").some(({ props }) => props.children === "noProvidersWarning"), false);
  assert.equal(Boolean(screen.text("composioManagedNoProviders")), true);
  assert.equal(Boolean(screen.text("composioManagedEnabled")), false);
  assert.equal(screen.find("Pressable", { testID: "provider-switch-claude" }).props.accessibilityState.checked, false);

  await screen.pressTestId("provider-switch-claude");
  assert.deepEqual(screen.save.mock.calls[0]?.arguments[0].providers, ["claude"]);
});

test("a dangling Provider default stays visible without any Profiles, and the picker can clear it", async (t) => {
  const screen = mountScreen(t);
  await screen.render(screen.ready("rev-1", { providerProfileDefaults: { claude: "deleted" } }));
  assert.equal(Boolean(screen.text("providerDefaultDeleted")), true);
  assert.equal(Boolean(screen.text("providerDefaultDeletedHint")), true);
  assert.equal(Boolean(screen.find("Pressable", { testID: "provider-default-codex" })), false);
  await screen.pressTestId("provider-default-claude");
  assert.equal(screen.findAll("Text", { children: "providerDefaultDeletedHint" }).length, 2);
  assert.equal(screen.find("Pressable", { testID: "provider-default-option-none" }).props.accessibilityState.selected, false);
  await screen.pressTestId("provider-default-option-none");
  assert.deepEqual(screen.save.mock.calls[0]?.arguments[0].providerProfileDefaults, {});
});

test("deleting a Profile warns about its Provider defaults and clears only those defaults in the same save", async (t) => {
  const screen = mountScreen(t);
  const removed = { id: "prf-1", name: "Light", disabled: ["srv-1"] };
  const retained = { id: "prf-2", name: "Full", disabled: [] };
  const ready = screen.ready("rev-1", {
    providers: ["claude", "antigravity"],
    profiles: [removed, retained],
    providerProfileDefaults: { claude: removed.id, codex: removed.id, antigravity: retained.id },
  });
  await screen.render(ready);
  const remove = screen.findAll("Pressable", { accessibilityLabel: "removeNamed" })[0];
  await act(async () => remove.props.onPress());
  const modal = screen.find("Modal", {});
  assert.equal(modal.findAllByType("Text").some(({ props }) =>
    typeof props.children === "string" && props.children.includes("profileDeleteBindingsHintMany")), true);
  await screen.press("remove");
  assert.deepEqual(screen.save.mock.calls[0]?.arguments, [
    { ...ready.values, profiles: [retained], providerProfileDefaults: { antigravity: retained.id } },
    "rev-1",
  ]);
});

test("server card status row displays probe failure reason and multi-tool success telemetry", async (t) => {
  const screen = mountScreen(t);
  const { subscriptions } = screen.mocks;
  const entry = { id: "CloudFlare", name: "CloudFlare", enabled: true, config: { type: "http", url: "https://mcp.cloudflare.com/mcp" } };
  await screen.render(screen.ready("rev-1", { servers: [entry] }));

  await screen.press("probeNamed");
  await act(async () => subscriptions.at(-1).onEvent({ ok: true, ms: 340, toolCount: 12 }));
  const successText = screen.text("probeCompactSuccess");
  assert.equal(Boolean(successText), true);
  assert.equal(successText.props.numberOfLines, 1);

  await screen.press("probeNamed");
  await act(async () => subscriptions.at(-1).onEvent({ ok: false, ms: 50, stage: "connect", message: "probeAuthRequired" }));
  const failureText = screen.text("probeAuthRequired");
  assert.equal(Boolean(failureText), true);
  assert.equal(failureText.props.numberOfLines, undefined);

  await screen.press("probeNamed");
  await act(async () => subscriptions.at(-1).onEvent({ ok: false, ms: 50, stage: "connect", message: "probeHttpError", status: 404 }));
  assert.equal(Boolean(screen.text("probeHttpError 404")), true);
});

test("all rendered Lucide Icon names use PascalCase across cards, menus, probe status, and provider banners", async (t) => {
  const screen = mountScreen(t);
  const { subscriptions } = screen.mocks;
  const servers = [
    { id: "cf", name: "cf", enabled: true, auth: "oauth", config: { type: "http", url: "https://cf.example.test/mcp" } },
    { id: "notion", name: "notion", enabled: true, auth: "oauth", config: { type: "http", url: "https://notion.example.test/mcp" } },
    { id: "pending-srv", name: "pending-srv", enabled: true, auth: "oauth", config: { type: "http", url: "https://pending.example.test/mcp" } },
    { id: "fs", name: "fs", enabled: true, config: { type: "stdio", command: "npx" } },
  ];
  screen.mocks.oauthStatus = {
    ...emptyOAuthStatus(),
    entries: [
      { name: "cf", url: "https://cf.example.test/mcp", state: "connected", issuer: "https://issuer.test" },
      { name: "notion", url: "https://notion.example.test/mcp", state: "needsRelogin", issuer: "https://issuer.test" },
      {
        name: "pending-srv",
        url: "https://pending.example.test/mcp",
        state: "pending",
        issuer: "https://issuer.test",
        pending: { url: "https://issuer.test/auth", authorizationOrigin: "https://issuer.test", expiresAt: Date.now() + 60_000 },
      },
    ],
  };
  await screen.render(screen.ready("rev-1", { servers }));
  await screen.waitForText("oauthConnected");

  // Trigger a probe success on the first server to render the Check icon.
  await act(async () => screen.findAll("Pressable", { accessibilityLabel: "probeNamed" })[0].props.onPress());
  await act(async () => subscriptions.at(-1).onEvent({ ok: true, ms: 120, toolCount: 3 }));

  // Open the connected OAuth card's "..." menu to render menu item icons.
  await act(async () => screen.findAll("Pressable", { accessibilityLabel: "moreActionsNamed" })[0].props.onPress());

  const collected = new Set(screen.findAll("Icon").map(({ props }) => props.name));
  // Also render zero-provider state to capture the warning banner icon.
  await screen.render(screen.ready("rev-2", { servers, providers: [] }));
  for (const node of screen.findAll("Icon")) collected.add(node.props.name);

  assert.ok(collected.size >= 8);
  const invalid = [...collected].filter((name) => typeof name !== "string" || !/^[A-Z][A-Za-z0-9]*$/.test(name));
  assert.deepEqual(invalid, []);
});

test("overflow menu renders full-width icon rows with dividers for disconnect, export, delete, and cancel", async (t) => {
  const screen = mountScreen(t);
  const entry = { id: "remote", name: "remote", enabled: true, auth: "oauth", config: { type: "http", url: "https://remote.example.test/mcp" } };
  screen.mocks.oauthStatus = {
    ...emptyOAuthStatus(),
    entries: [{ name: entry.name, url: entry.config.url, state: "connected", issuer: "https://issuer.test" }],
  };
  await screen.render(screen.ready("rev-1", { servers: [entry] }));
  await screen.waitForText("oauthConnected");

  await screen.press("moreActionsNamed");
  const modal = screen.find("Modal", { title: "remote" });
  assert.equal(Boolean(modal), true);
  const rows = modal.findAllByType("Pressable");
  assert.deepEqual(rows.map(({ props }) => props.accessibilityLabel), ["oauthDisconnect", "exportNamed", "removeNamed", "cancel"]);
  for (const row of rows) {
    const style = row.props.style({ pressed: false });
    assert.equal(style.width, "100%");
    assert.equal(style.flexDirection, "row");
    assert.equal(row.findAllByType("Icon").length, 1);
  }
  assert.equal(rows[1].props.style({ pressed: false }).borderTopWidth, 1);
  assert.equal(rows[2].props.style({ pressed: false }).borderTopWidth, 1);
  assert.equal(rows[3].props.style({ pressed: false }).borderTopWidth, 1);
});

test("compact Providers are in known-first order and hide only the inactive pickers with no default", async (t) => {
  const screen = mountScreen(t, { compact: true, dimensions: { width: 390, height: 844 } });
  await screen.render(screen.ready("rev-1", {
    providers: ["custom-cli", "claude"],
    profiles: [{ id: "prf-1", name: "Light", disabled: [] }],
    providerProfileDefaults: { antigravity: "prf-1" },
  }));
  const rows = screen.findAll("View").filter(({ props }) => props.testID?.startsWith("provider-row-"));
  assert.deepEqual(rows.map(({ props }) => props.testID), [
    "provider-row-claude", "provider-row-codex", "provider-row-antigravity",
    "provider-row-better-paseo-antigravity", "provider-row-custom-cli",
  ]);
  assert.equal(Boolean(screen.find("Pressable", { testID: "provider-default-codex" })), false);
  assert.equal(Boolean(screen.text("providerInjectionOff")), true);
  assert.equal(screen.find("Pressable", { testID: "provider-default-antigravity" }).props.disabled, true);
  assert.equal(screen.find("Pressable", { testID: "provider-default-claude" }).props.style({}).minHeight, 38);
});

test("settings screen shows empty state when no profiles exist", async (t) => {
  const screen = mountScreen(t);
  await screen.render(screen.ready("rev-1", { servers: [], profiles: [] }));
  assert.equal(Boolean(screen.text("profilesEmpty")), true);
  assert.equal(Boolean(screen.text("providerNoProfilesHint")), true);
  assert.equal(Boolean(screen.find("Pressable", { testID: "provider-default-claude" })), false);
});

test("settings screen lists profiles, flags deleted servers, and renames via SDK Modal with validation and conflict detection", async (t) => {
  const screen = mountScreen(t);
  const servers = [
    { id: "srv-1", name: "github", enabled: true, config: { type: "stdio", command: "npx" } },
    { id: "srv-2", name: "notion", enabled: true, config: { type: "stdio", command: "npx" } },
  ];
  const profiles = [
    { id: "prf-1", name: "Coding", disabled: ["srv-2"] },
    { id: "prf-2", name: "Light", disabled: ["srv-2", "srv-deleted"] },
  ];
  await screen.render(screen.ready("rev-1", { servers, profiles }));

  assert.equal(Boolean(screen.text("Coding")), true);
  assert.equal(Boolean(screen.text("Light")), true);
  assert.equal(Boolean(screen.text("profileMissingOne")), true);

  // Open Rename modal for Coding
  const renameButtons = screen.findAll("Pressable", { accessibilityLabel: "renameNamed" });
  assert.equal(renameButtons.length, 2);
  await act(async () => renameButtons[0].props.onPress());

  const modal = screen.find("Modal", { title: "renameProfile" });
  assert.equal(Boolean(modal), true);
  const input = modal.findAllByType("TextInput")[0];
  assert.equal(input?.props.displayedText, "Coding");

  // Empty name rejected
  await act(async () => input.props.onChangeText("   "));
  await screen.press("save");
  assert.equal(Boolean(screen.text("profileNameEmpty")), true);
  assert.equal(screen.save.mock.callCount(), 0);

  // Case-insensitive duplicate rejected
  await act(async () => input.props.onChangeText("light"));
  await screen.press("save");
  assert.equal(Boolean(screen.text("profileNameDuplicate")), true);
  assert.equal(screen.save.mock.callCount(), 0);

  // Over 40 characters rejected
  await act(async () => input.props.onChangeText("x".repeat(41)));
  await screen.press("save");
  assert.equal(Boolean(screen.text("profileNameTooLong")), true);
  assert.equal(screen.save.mock.callCount(), 0);

  // Valid rename saves only profiles and preserves servers & providers
  await act(async () => input.props.onChangeText("  Backend  "));
  await screen.press("save");
  assert.equal(screen.save.mock.callCount(), 1);
  const [savedValues, savedRevision] = screen.save.mock.calls[0].arguments;
  assert.equal(savedRevision, "rev-1");
  assert.deepEqual(savedValues.servers, servers);
  assert.deepEqual(savedValues.profiles, [
    { id: "prf-1", name: "Backend", disabled: ["srv-2"] },
    { id: "prf-2", name: "Light", disabled: ["srv-2", "srv-deleted"] },
  ]);
  assert.equal(Boolean(screen.find("Modal", { title: "renameProfile" })), false);

  // Concurrent modification conflict blocks rename and keeps input
  await act(async () => screen.findAll("Pressable", { accessibilityLabel: "renameNamed" })[0].props.onPress());
  await screen.render(screen.ready("rev-2", {
    servers,
    profiles: [
      { id: "prf-1", name: "RenamedElsewhere", disabled: ["srv-2"] },
      { id: "prf-2", name: "Light", disabled: ["srv-2", "srv-deleted"] },
    ],
  }));
  const conflictInput = screen.find("Modal", { title: "renameProfile" }).findAllByType("TextInput")[0];
  await act(async () => conflictInput.props.onChangeText("MyDraft"));
  await screen.press("save");
  assert.equal(Boolean(screen.text("profileEditConflict")), true);
  assert.equal(screen.save.mock.callCount(), 1);
  assert.equal(screen.find("Modal", { title: "renameProfile" }).findAllByType("TextInput")[0]?.props.displayedText, "MyDraft");
});

test("settings screen deletes a profile only after ConfirmModal confirmation and guards against conflicts", async (t) => {
  const screen = mountScreen(t);
  const servers = [
    { id: "srv-1", name: "github", enabled: true, config: { type: "stdio", command: "npx" } },
  ];
  const profiles = [
    { id: "prf-1", name: "Coding", disabled: ["srv-1"] },
    { id: "prf-2", name: "EmptyOnly", disabled: ["srv-gone"] },
  ];
  await screen.render(screen.ready("rev-1", { servers, profiles }));
  assert.equal(Boolean(screen.text("profileAllMissing")), true);

  // Click Delete on Coding -> ConfirmModal opens; cancel does not save
  const deleteButtons = screen.findAll("Pressable", { accessibilityLabel: "removeNamed" });
  assert.equal(deleteButtons.length, 2);
  await act(async () => deleteButtons[0].props.onPress());
  const confirmModal = screen.find("Modal", { title: "removeNamed" });
  assert.equal(Boolean(confirmModal), true);
  assert.equal(Boolean(screen.text("profileDeleteConfirmBody")), true);

  await screen.press("cancel");
  assert.equal(screen.save.mock.callCount(), 0);
  assert.equal(Boolean(screen.find("Modal", { title: "removeNamed" })), false);

  // Confirm deletion -> saves remaining profiles while preserving servers
  await act(async () => screen.findAll("Pressable", { accessibilityLabel: "removeNamed" })[0].props.onPress());
  await screen.press("remove");
  assert.equal(screen.save.mock.callCount(), 1);
  const [savedValues, savedRevision] = screen.save.mock.calls[0].arguments;
  assert.equal(savedRevision, "rev-1");
  assert.deepEqual(savedValues.servers, servers);
  assert.deepEqual(savedValues.profiles, [{ id: "prf-2", name: "EmptyOnly", disabled: ["srv-gone"] }]);
  assert.equal(Boolean(screen.find("Modal", { title: "removeNamed" })), false);
});

test("profile edit switches preserves read-only globally disabled entries, cleans deleted IDs, and handles composio", async (t) => {
  const screen = mountScreen(t);
  const servers = [
    { id: "srv-1", name: "github", enabled: true, config: { type: "stdio", command: "npx" } },
    { id: "srv-2", name: "notion", enabled: true, config: { type: "http", url: "https://notion.test/mcp" }, auth: "oauth" },
    { id: "srv-off-kept", name: "slack", enabled: false, config: { type: "stdio", command: "npx" } },
    { id: "srv-off-open", name: "jira", enabled: false, config: { type: "stdio", command: "npx" } },
  ];
  const composio = { name: "composio", enabled: true };
  const profiles = [
    { id: "prf-1", name: "Coding", disabled: ["srv-2", "srv-off-kept", "srv-deleted-1"] },
    { id: "prf-2", name: "StaleOnly", disabled: ["srv-deleted-a", "srv-deleted-b"] },
  ];
  await screen.render(screen.ready("rev-1", { servers, composio, profiles }));

  // Open Edit switches for Coding
  const editButtons = screen.findAll("Pressable", { accessibilityLabel: "editSwitchesNamed" });
  assert.equal(editButtons.length, 2);
  await act(async () => editButtons[0].props.onPress());

  assert.equal(Boolean(screen.find("Modal", { title: "editProfileSwitchesTitle" })), true);
  assert.equal(Boolean(screen.text("profileEditMissingOne")), true);
  // Fewer than 8 servers -> no search box
  assert.equal(Boolean(screen.find("TextInput", { testID: "profile-switches-search" })), false);

  // Globally disabled servers are read-only and keep their original profile on/off state
  const slackSwitch = screen.find("Pressable", { testID: "profile-switch-srv-off-kept" });
  const jiraSwitch = screen.find("Pressable", { testID: "profile-switch-srv-off-open" });
  const composioSwitch = screen.find("Pressable", { testID: `profile-switch-${COMPOSIO_SERVER_ID}` });
  assert.equal(slackSwitch?.props.disabled, true);
  assert.equal(slackSwitch?.props.accessibilityState?.checked, false);
  assert.equal(jiraSwitch?.props.disabled, true);
  assert.equal(jiraSwitch?.props.accessibilityState?.checked, true);
  assert.equal(composioSwitch?.props.disabled, false);
  assert.equal(composioSwitch?.props.accessibilityState?.checked, true);
  assert.equal(Boolean(screen.text("profileSwitchGloballyOffHint")), true);
  assert.equal(Boolean(screen.text("profileSwitchGloballyAndProfileOffHint")), true);

  // Toggle github off and composio off, toggle notion on
  await act(async () => screen.find("Pressable", { testID: "profile-switch-srv-1" }).props.onPress());
  await act(async () => screen.find("Pressable", { testID: "profile-switch-srv-2" }).props.onPress());
  await act(async () => screen.find("Pressable", { testID: `profile-switch-${COMPOSIO_SERVER_ID}` }).props.onPress());

  await screen.press("save");
  assert.equal(screen.save.mock.callCount(), 1);
  const [savedValues, savedRev] = screen.save.mock.calls[0].arguments;
  assert.equal(savedRev, "rev-1");
  // srv-off-kept preserved as disabled, srv-off-open preserved as enabled, deleted ID removed, composio added via COMPOSIO_SERVER_ID
  assert.deepEqual(savedValues.profiles[0].disabled, ["srv-1", "srv-off-kept", COMPOSIO_SERVER_ID]);
  assert.equal(Boolean(screen.find("Modal", { title: "editProfileSwitchesTitle" })), false);

  // Opening StaleOnly and clicking Save without toggling anything still cleans deleted IDs
  await screen.render(screen.ready("rev-2", savedValues));
  await act(async () => screen.findAll("Pressable", { accessibilityLabel: "editSwitchesNamed" })[1].props.onPress());
  assert.equal(Boolean(screen.text("profileEditMissingMany")), true);
  assert.equal(screen.find("Pressable", { accessibilityLabel: "save" })?.props.disabled, false);
  await screen.press("save");
  assert.equal(screen.save.mock.callCount(), 2);
  assert.deepEqual(screen.save.mock.calls[1].arguments[0].profiles[1].disabled, []);
});

test("profile edit switches blocks concurrent conflict and retains draft on save failure", async (t) => {
  let saveResult = false;
  const screen = mountScreen(t, { saveImpl: async () => saveResult });
  const servers = [
    { id: "srv-1", name: "github", enabled: true, config: { type: "stdio", command: "npx" } },
    { id: "srv-2", name: "notion", enabled: true, config: { type: "stdio", command: "npx" } },
  ];
  const profiles = [{ id: "prf-1", name: "Coding", disabled: [] }];
  await screen.render(screen.ready("rev-1", { servers, profiles }));

  await act(async () => screen.findAll("Pressable", { accessibilityLabel: "editSwitchesNamed" })[0].props.onPress());
  await act(async () => screen.find("Pressable", { testID: "profile-switch-srv-1" }).props.onPress());
  assert.equal(screen.find("Pressable", { testID: "profile-switch-srv-1" })?.props.accessibilityState?.checked, false);

  // Save fails -> modal stays open, error shown, user toggle kept
  await screen.press("save");
  assert.equal(screen.save.mock.callCount(), 1);
  assert.equal(Boolean(screen.find("Modal", { title: "editProfileSwitchesTitle" })), true);
  assert.equal(Boolean(screen.text("dialogSaveError")), true);
  assert.equal(screen.find("Pressable", { testID: "profile-switch-srv-1" })?.props.accessibilityState?.checked, false);

  // Concurrent edit elsewhere -> blocked without calling save again
  saveResult = true;
  await screen.render(screen.ready("rev-2", {
    servers,
    profiles: [{ id: "prf-1", name: "Coding", disabled: ["srv-2"] }],
  }));
  await screen.press("save");
  assert.equal(screen.save.mock.callCount(), 1);
  assert.equal(Boolean(screen.text("profileEditConflict")), true);
  assert.equal(screen.find("Pressable", { accessibilityLabel: "save" })?.props.disabled, true);
  assert.equal(screen.find("Pressable", { testID: "profile-switch-srv-1" })?.props.accessibilityState?.checked, false);
});

test("profile edit switches search appears at 8+ servers, keeps hidden switches on save/reset, shows empty match, and resets on close", async (t) => {
  const screen = mountScreen(t);
  const makeServers = (count) => Array.from({ length: count }, (_, idx) => ({
    id: `srv-${idx + 1}`,
    name: idx === 0 ? "Alpha-Hub" : idx === 1 ? "Beta-Docs" : `srv-${idx + 1}`,
    enabled: idx !== 7,
    config: { type: "stdio", command: "npx" },
  }));

  // 7 servers -> no search box
  await screen.render(screen.ready("rev-7", {
    servers: makeServers(7),
    profiles: [{ id: "prf-1", name: "Large", disabled: ["srv-1"] }],
  }));
  await act(async () => screen.findAll("Pressable", { accessibilityLabel: "editSwitchesNamed" })[0].props.onPress());
  assert.equal(Boolean(screen.find("TextInput", { testID: "profile-switches-search" })), false);
  await screen.press("cancel");

  // 8 servers (including 1 globally disabled srv-8) -> search box shown
  const eight = makeServers(8);
  await screen.render(screen.ready("rev-8", {
    servers: eight,
    profiles: [{ id: "prf-1", name: "Large", disabled: ["srv-1", "srv-8"] }],
  }));
  await act(async () => screen.findAll("Pressable", { accessibilityLabel: "editSwitchesNamed" })[0].props.onPress());
  const searchInput = screen.find("TextInput", { testID: "profile-switches-search" });
  assert.equal(Boolean(searchInput), true);

  // Filter case-insensitively to "beta": srv-1 hidden, Beta-Docs visible; toggle Beta-Docs off
  await act(async () => searchInput.props.onChangeText("BETA"));
  assert.equal(Boolean(screen.find("Pressable", { testID: "profile-switch-srv-1" })), false);
  assert.equal(Boolean(screen.find("Pressable", { testID: "profile-switch-srv-2" })), true);
  await act(async () => screen.find("Pressable", { testID: "profile-switch-srv-2" }).props.onPress());

  // No match shows empty text
  await act(async () => screen.find("TextInput", { testID: "profile-switches-search" }).props.onChangeText("does-not-exist"));
  assert.equal(Boolean(screen.text("noMatchingServers")), true);

  // Saving while filtered applies to full list: hidden srv-1 stays off, srv-2 turned off, read-only srv-8 preserved off
  await screen.press("save");
  assert.equal(screen.save.mock.callCount(), 1);
  assert.deepEqual(screen.save.mock.calls[0].arguments[0].profiles[0].disabled, ["srv-1", "srv-2", "srv-8"]);

  // Reopen -> search cleared; filter to Beta-Docs and click Turn all on -> affects full list (clears hidden srv-1 too, preserves read-only srv-8)
  await screen.render(screen.ready("rev-9", screen.save.mock.calls[0].arguments[0]));
  await act(async () => screen.findAll("Pressable", { accessibilityLabel: "editSwitchesNamed" })[0].props.onPress());
  assert.equal(screen.find("TextInput", { testID: "profile-switches-search" })?.props.displayedText, "");
  await act(async () => screen.find("TextInput", { testID: "profile-switches-search" }).props.onChangeText("beta"));
  await act(async () => screen.find("Pressable", { testID: "profile-switches-reset-all-on" }).props.onPress());
  await screen.press("save");
  assert.equal(screen.save.mock.callCount(), 2);
  assert.deepEqual(screen.save.mock.calls[1].arguments[0].profiles[0].disabled, ["srv-8"]);
});

test("profile edit switches empty server list disables save without stale IDs and allows save with stale IDs", async (t) => {
  const screen = mountScreen(t);
  await screen.render(screen.ready("rev-1", {
    servers: [],
    profiles: [
      { id: "prf-clean", name: "Clean", disabled: [] },
      { id: "prf-stale", name: "Stale", disabled: ["srv-gone"] },
    ],
  }));

  await act(async () => screen.findAll("Pressable", { accessibilityLabel: "editSwitchesNamed" })[0].props.onPress());
  assert.equal(Boolean(screen.text("profileEditNoServersTitle")), true);
  assert.equal(screen.find("Pressable", { accessibilityLabel: "save" })?.props.disabled, true);
  await screen.press("close");

  await act(async () => screen.findAll("Pressable", { accessibilityLabel: "editSwitchesNamed" })[1].props.onPress());
  assert.equal(Boolean(screen.text("profileEditMissingOne")), true);
  assert.equal(screen.find("Pressable", { accessibilityLabel: "save" })?.props.disabled, false);
  await screen.press("save");
  assert.equal(screen.save.mock.callCount(), 1);
  assert.deepEqual(screen.save.mock.calls[0].arguments[0].profiles[1].disabled, []);
});

test("settings screen creates a profile from empty and populated states with validation, keyboard submit, and read-only rules", async (t) => {
  const screen = mountScreen(t);
  const servers = [
    { id: "srv-1", name: "github", enabled: true, config: { type: "stdio", command: "npx" } },
    { id: "srv-2", name: "notion", enabled: true, config: { type: "http", url: "https://notion.test/mcp" }, auth: "oauth" },
    { id: "srv-3", name: "figma", enabled: true, config: { type: "stdio", command: "npx" } },
    { id: "srv-off", name: "slack", enabled: false, config: { type: "stdio", command: "npx" } },
  ];
  const composio = { name: "composio", enabled: true };

  // Empty profiles state still shows New profile button alongside profilesEmpty text
  await screen.render(screen.ready("rev-1", { servers, composio, profiles: [] }));
  assert.equal(Boolean(screen.text("profilesEmpty")), true);
  assert.equal(Boolean(screen.text("providerNoProfilesHint")), true);
  assert.equal(Boolean(screen.find("Pressable", { testID: "provider-default-claude" })), false);
  assert.equal(Boolean(screen.find("Pressable", { accessibilityLabel: "createProfile" })), true);

  await screen.press("createProfile");
  const createModal = () => screen.find("Modal", { title: "createProfile" });
  assert.equal(Boolean(createModal()), true);

  // Default state: name autoFocus, no premature red error, all switches ON, calm all-on hint, save disabled
  const nameInput = () => screen.find("TextInput", { testID: "profile-create-name-input" });
  assert.equal(nameInput()?.props.autoFocus, true);
  assert.equal(Boolean(screen.find("Text", { testID: "profile-create-name-error" })), false);
  assert.equal(Boolean(screen.text("profileCreateAllOnHint")), true);
  assert.equal(screen.find("Pressable", { accessibilityLabel: "save" })?.props.disabled, true);
  assert.equal(screen.find("Pressable", { testID: "profile-switch-srv-1" })?.props.accessibilityState?.checked, true);
  assert.equal(screen.find("Pressable", { testID: "profile-switch-srv-off" })?.props.disabled, true);
  assert.equal(screen.find("Pressable", { testID: "profile-switch-srv-off" })?.props.accessibilityState?.checked, true);
  assert.equal(Boolean(screen.text("profileSwitchGloballyOffHint")), true);

  // Pressing Enter while empty reveals empty-name error without saving
  await act(async () => nameInput().props.onSubmitEditing());
  assert.equal(screen.save.mock.callCount(), 0);
  assert.equal(Boolean(screen.text("profileNameEmpty")), true);

  // Over 40 chars shows too-long error and char count
  await act(async () => nameInput().props.onChangeText("a".repeat(41)));
  assert.equal(Boolean(screen.text("profileNameTooLong")), true);
  assert.equal(Boolean(screen.find("Text", { testID: "profile-create-name-count" })), true);
  assert.equal(screen.find("Pressable", { accessibilityLabel: "save" })?.props.disabled, true);

  // Valid name while still all-on keeps save disabled with all-on hint
  await act(async () => nameInput().props.onChangeText("  Coding  "));
  assert.equal(Boolean(screen.find("Text", { testID: "profile-create-name-error" })), false);
  assert.equal(Boolean(screen.text("profileCreateAllOnHint")), true);
  assert.equal(screen.find("Pressable", { accessibilityLabel: "save" })?.props.disabled, true);

  // Toggle off srv-2 and composio -> save enables, Enter submits with revision
  await act(async () => screen.find("Pressable", { testID: "profile-switch-srv-2" }).props.onPress());
  await act(async () => screen.find("Pressable", { testID: `profile-switch-${COMPOSIO_SERVER_ID}` }).props.onPress());
  assert.equal(Boolean(screen.find("View", { testID: "profile-create-status-hint" })), false);
  assert.equal(screen.find("Pressable", { accessibilityLabel: "save" })?.props.disabled, false);

  await act(async () => nameInput().props.onSubmitEditing());
  assert.equal(screen.save.mock.callCount(), 1);
  const [savedValues, savedRev] = screen.save.mock.calls[0].arguments;
  assert.equal(savedRev, "rev-1");
  assert.equal(savedValues.profiles.length, 1);
  assert.equal(savedValues.profiles[0].name, "Coding");
  assert.equal(savedValues.profiles[0].id.startsWith("prf-"), true);
  assert.deepEqual(savedValues.profiles[0].disabled, ["srv-2", COMPOSIO_SERVER_ID]);
  assert.equal(Boolean(createModal()), false);

  // Populated state: reopen and verify duplicate name (case-insensitive) and duplicate switches are blocked
  await screen.render(screen.ready("rev-2", savedValues));
  assert.equal(Boolean(screen.find("Pressable", { accessibilityLabel: "createProfile" })), true);
  await screen.press("createProfile");

  await act(async () => nameInput().props.onChangeText("coding"));
  assert.equal(Boolean(screen.text("profileNameDuplicate")), true);
  await act(async () => screen.find("Pressable", { testID: "profile-switch-srv-1" }).props.onPress());
  assert.equal(screen.find("Pressable", { accessibilityLabel: "save" })?.props.disabled, true);

  // Valid unique name, but switches match existing Coding (srv-2 + composio) -> duplicate switches hint, save disabled
  await act(async () => nameInput().props.onChangeText("Review"));
  await act(async () => screen.find("Pressable", { testID: "profile-switch-srv-1" }).props.onPress());
  await act(async () => screen.find("Pressable", { testID: "profile-switch-srv-2" }).props.onPress());
  await act(async () => screen.find("Pressable", { testID: `profile-switch-${COMPOSIO_SERVER_ID}` }).props.onPress());
  assert.equal(Boolean(screen.text("profileCreateDuplicateSwitchesHint")), true);
  assert.equal(screen.find("Pressable", { accessibilityLabel: "save" })?.props.disabled, true);

  // Esc / onOpenChange(false) closes modal when idle
  await act(async () => createModal().props.onOpenChange(false));
  assert.equal(Boolean(createModal()), false);
});

test("settings screen create profile retains draft on save failure and blocks concurrent duplicates", async (t) => {
  let saveResult = false;
  const screen = mountScreen(t, { saveImpl: async () => saveResult });
  const servers = [
    { id: "srv-1", name: "github", enabled: true, config: { type: "stdio", command: "npx" } },
    { id: "srv-2", name: "notion", enabled: true, config: { type: "stdio", command: "npx" } },
  ];
  await screen.render(screen.ready("rev-1", { servers, profiles: [] }));
  await screen.press("createProfile");

  await act(async () => screen.find("TextInput", { testID: "profile-create-name-input" }).props.onChangeText("Lite"));
  await act(async () => screen.find("Pressable", { testID: "profile-switch-srv-1" }).props.onPress());

  // Save fails (e.g. revision mismatch) -> modal stays open, error shown, user inputs preserved
  await screen.press("save");
  assert.equal(screen.save.mock.callCount(), 1);
  assert.equal(Boolean(screen.find("Modal", { title: "createProfile" })), true);
  assert.equal(Boolean(screen.text("dialogSaveError")), true);
  assert.equal(screen.find("TextInput", { testID: "profile-create-name-input" })?.props.displayedText, "Lite");
  assert.equal(screen.find("Pressable", { testID: "profile-switch-srv-1" })?.props.accessibilityState?.checked, false);

  // Another client concurrently saved a profile with the same switches -> immediately disables Save
  saveResult = true;
  await screen.render(screen.ready("rev-2", {
    servers,
    profiles: [{ id: "prf-remote", name: "OtherClient", disabled: ["srv-1"] }],
  }));
  assert.equal(screen.find("Pressable", { accessibilityLabel: "save" })?.props.disabled, true);
  assert.equal(Boolean(screen.text("profileCreateDuplicateSwitchesHint")), true);
});

test("settings screen create profile handles 0 servers, all globally disabled servers, and 8+ search focus styling", async (t) => {
  const screen = mountScreen(t, {
    theme: { colors: { border: "#2e3130", accent: "#3c724d", statusDanger: "#d9736b" } },
  });

  // 0 servers: button stays clickable and opens empty state modal with Close button only
  await screen.render(screen.ready("rev-1", { servers: [], profiles: [] }));
  assert.equal(screen.find("Pressable", { accessibilityLabel: "createProfile" })?.props.disabled, false);
  await screen.press("createProfile");
  assert.equal(Boolean(screen.find("Modal", { title: "createProfile" })), true);
  assert.equal(Boolean(screen.text("profileEditNoServersTitle")), true);
  assert.equal(Boolean(screen.text("profileCreateNoServersHint")), true);
  assert.equal(Boolean(screen.find("TextInput", { testID: "profile-create-name-input" })), false);
  assert.equal(Boolean(screen.find("Pressable", { accessibilityLabel: "save" })), false);
  await screen.press("close");
  assert.equal(Boolean(screen.find("Modal", { title: "createProfile" })), false);

  // All servers globally disabled: shows no-enabled-servers hint and disables Save
  await screen.render(screen.ready("rev-2", {
    servers: [{ id: "srv-off", name: "slack", enabled: false, config: { type: "stdio", command: "npx" } }],
    profiles: [],
  }));
  await screen.press("createProfile");
  assert.equal(Boolean(screen.text("profileCreateNoEnabledServersHint")), true);
  assert.equal(screen.find("Pressable", { accessibilityLabel: "save" })?.props.disabled, true);
  await screen.press("cancel");

  // 8 servers: search box appears, suppresses inner focus outline, highlights outer border on focus
  const eight = Array.from({ length: 8 }, (_, idx) => ({
    id: `srv-${idx + 1}`,
    name: idx === 0 ? "Alpha-Hub" : idx === 1 ? "Beta-Docs" : `srv-${idx + 1}`,
    enabled: true,
    config: { type: "stdio", command: "npx" },
  }));
  await screen.render(screen.ready("rev-3", { servers: eight, profiles: [] }));
  await screen.press("createProfile");

  const searchInput = () => screen.find("TextInput", { testID: "profile-switches-search" });
  const searchContainer = () => screen.find("View", { testID: "profile-switches-search-container" });
  assert.equal(Boolean(searchInput()), true);
  assert.equal(searchInput().props.style.outlineWidth, 0);
  assert.equal(searchInput().props.style.outlineColor, "transparent");
  const defaultBorder = searchContainer()?.props.style.borderColor;

  await act(async () => searchInput().props.onFocus());
  const focusedBorder = searchContainer()?.props.style.borderColor;
  assert.notEqual(focusedBorder, defaultBorder);

  await act(async () => searchInput().props.onBlur());
  assert.equal(searchContainer()?.props.style.borderColor, defaultBorder);

  // Filter, toggle off Beta-Docs, and save while filtered
  await act(async () => screen.find("TextInput", { testID: "profile-create-name-input" }).props.onChangeText("Filtered"));
  await act(async () => searchInput().props.onChangeText("beta"));
  assert.equal(Boolean(screen.find("Pressable", { testID: "profile-switch-srv-1" })), false);
  await act(async () => screen.find("Pressable", { testID: "profile-switch-srv-2" }).props.onPress());
  await screen.press("save");
  assert.equal(screen.save.mock.callCount(), 1);
  assert.deepEqual(screen.save.mock.calls[0].arguments[0].profiles[0].disabled, ["srv-2"]);
});

test("regression: dismissing create profile sheet while saving closes immediately and toasts saveError on failure", async (t) => {
  let resolveSave;
  const screen = mountScreen(t, {
    compact: true,
    saveImpl: () => new Promise((resolve) => { resolveSave = resolve; }),
  });
  const servers = [
    { id: "srv-1", name: "github", enabled: true, config: { type: "stdio", command: "npx" } },
    { id: "srv-2", name: "notion", enabled: true, config: { type: "stdio", command: "npx" } },
  ];
  await screen.render(screen.ready("rev-1", { servers, profiles: [] }));
  await screen.press("createProfile");

  await act(async () => screen.find("TextInput", { testID: "profile-create-name-input" }).props.onChangeText("MobileDraft"));
  await act(async () => screen.find("Pressable", { testID: "profile-switch-srv-1" }).props.onPress());

  // Start save without awaiting resolution (simulates in-flight busy state)
  await act(async () => {
    screen.find("Pressable", { accessibilityLabel: "save" }).props.onPress();
  });
  await screen.waitFor(() => Boolean(screen.find("Pressable", { accessibilityLabel: "saving" })));
  assert.equal(screen.save.mock.callCount(), 1);

  // Native mobile sheet unmounts content first, then fires onOpenChange(false) while still busy
  await screen.dismissModal();
  assert.equal(Boolean(screen.find("Modal", { title: "createProfile" })), false);

  // Save then fails -> shows saveError toast (not dialogSaveError) and leaves no lingering open modal
  await act(async () => { resolveSave(false); });
  assert.equal(screen.mocks.toasts.includes("saveError"), true);
  assert.equal(screen.mocks.toasts.includes("dialogSaveError"), false);
  assert.equal(Boolean(screen.find("Modal", { title: "createProfile" })), false);
});

test("regression: compact create profile sheet disables autoFocus and tightens modal spacing while wide create and edit stay unchanged", async (t) => {
  const servers = [
    { id: "srv-1", name: "github", enabled: true, config: { type: "stdio", command: "npx" } },
    { id: "srv-2", name: "notion", enabled: true, config: { type: "stdio", command: "npx" } },
  ];
  const profiles = [{ id: "prf-1", name: "Coding", disabled: ["srv-1"] }];

  // Compact (phone): create profile disables autoFocus and uses compact ModalContent spacing
  const compact = mountScreen(t, { compact: true });
  await compact.render(compact.ready("rev-1", { servers, profiles }));
  await compact.press("createProfile");
  assert.equal(compact.find("TextInput", { testID: "profile-create-name-input" })?.props.autoFocus, false);
  assert.deepEqual(
    compact.find("ModalContent", {})?.props.contentContainerStyle,
    { gap: 10, paddingHorizontal: 16, paddingVertical: 12 },
  );
  await compact.press("cancel");

  // Compact (phone): edit switches dialog is untouched
  await act(async () => compact.findAll("Pressable", { accessibilityLabel: "editSwitchesNamed" })[0].props.onPress());
  assert.equal(compact.find("ModalContent", {})?.props.contentContainerStyle, undefined);
  await compact.press("cancel");

  // Wide (desktop): create profile keeps autoFocus=true and default ModalContent spacing
  const wide = mountScreen(t, { compact: false });
  await wide.render(wide.ready("rev-1", { servers, profiles }));
  await wide.press("createProfile");
  assert.equal(wide.find("TextInput", { testID: "profile-create-name-input" })?.props.autoFocus, true);
  assert.equal(wide.find("ModalContent", {})?.props.contentContainerStyle, undefined);
});

test("regression: desktop web modals enable scrollable to size to content while compact and native sheets keep scrollable=false", async (t) => {
  const servers = [
    { id: "srv-1", name: "github", enabled: true, config: { type: "stdio", command: "npx" } },
    { id: "srv-2", name: "notion", enabled: true, config: { type: "stdio", command: "npx" } },
  ];
  const profiles = [{ id: "prf-1", name: "Coding", disabled: ["srv-1"] }];

  for (const [compact, platform, expectedScrollable] of [
    [false, "web", true],
    [true, "web", false],
    [false, "ios", false],
    [false, "android", false],
  ]) {
    const screen = mountScreen(t, { compact, platform });
    await screen.render(screen.ready("rev-1", { servers, profiles }));

    // Provider default picker
    await screen.pressTestId("provider-default-claude");
    assert.equal(screen.find("ModalContent", {})?.props.scrollable, expectedScrollable);
    await screen.press("cancel");

    // Probe consent modal
    await act(async () => screen.findAll("Pressable", { accessibilityLabel: "probeNamed" })[0].props.onPress());
    assert.equal(screen.find("ModalContent", {})?.props.scrollable, expectedScrollable);
    await screen.press("cancel");

    // Create profile modal
    await screen.press("createProfile");
    assert.equal(screen.find("ModalContent", {})?.props.scrollable, expectedScrollable);
    await screen.press("cancel");

    // Edit profile switches modal
    await act(async () => screen.findAll("Pressable", { accessibilityLabel: "editSwitchesNamed" })[0].props.onPress());
    assert.equal(screen.find("ModalContent", {})?.props.scrollable, expectedScrollable);
    await screen.press("cancel");

    await screen.unmount();
  }
});
