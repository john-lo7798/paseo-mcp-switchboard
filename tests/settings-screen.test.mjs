import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mock, test } from "node:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement, useEffect } from "react";
import { create } from "react-test-renderer";
import { testSubscription } from "../shared/connection-contracts.ts";
import { switchboardSettings } from "../shared/switchboard.ts";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let settings;
let conflictReport = { conflicts: [], unreadable: [] };
const exportsRead = [];
let conflictsRead = async () => conflictReport;
const readConflicts = (input) => conflictsRead(input);
const emptyOAuthStatus = { entries: [], orphans: [], store: "ok", settings: "ready" };
let oauthStatus = emptyOAuthStatus;
let oauthRead = async () => oauthStatus;
const readOAuth = () => oauthRead();
const openedAuthorizationUrls = [];
const finishedCallbacks = [];
let finishResult = { ok: true };
const finishOAuth = async ({ callbackUrl }) => {
  finishedCallbacks.push(callbackUrl);
  if (finishResult.ok) {
    oauthStatus = { ...oauthStatus, entries: oauthStatus.entries.map((entry) => ({ ...entry, state: "connected", pending: undefined })) };
  } else if (finishResult.detail === "expired") {
    oauthStatus = { ...oauthStatus, entries: oauthStatus.entries.map((entry) => ({ ...entry, state: "signedOut", pending: undefined })) };
  }
  return finishResult;
};
const readExport = async ({ format }) => {
  exportsRead.push(format);
  return { text: "fixture-export-" + format, containsSecrets: true, skipped: [], notes: [] };
};
const copies = [];
const toasts = [];
const subscriptions = [];
const prepared = [];
const prepareTest = async (target) => {
  const input = { ticket: randomUUID() };
  prepared.push({ target, input });
  return input;
};
const paseo = { providers: { listAvailable: async () => ({ providers: [] }) } };
const passthrough = ({ children }) => children;
const modal = Object.assign(({ open, children }) => open ? children : null, { Content: "ModalContent" });

mock.module("@getpaseo/plugin/client", { namedExports: {
  openExternalUrl: async (url) => { openedAuthorizationUrls.push(url); },
  useSettings: () => settings,
  useRpc: ({ name }) => {
    if (name === "switchboard.export") return readExport;
    if (name === "switchboard.test.prepare") return prepareTest;
    if (name === "switchboard.oauth.status") return readOAuth;
    if (name === "switchboard.oauth.finish") return finishOAuth;
    return readConflicts;
  },
  useSubscription: (contract, input, onEvent) => {
    useEffect(() => {
      const subscription = { contract, input, onEvent, released: false };
      subscriptions.push(subscription);
      return () => { subscription.released = true; };
    }, [contract, input]);
    return { status: "live" };
  },
  usePaseo: () => paseo,
  defineTranslations: (definition) => definition,
  useTranslation: () => ({
    t: (key, params) => key === "oauthAuthority" ? `${key} ${params.authorization ?? params.issuer} ${params.resource}`
      : params?.sources ? `${key} ${params.sources}` : key,
  }),
} });
mock.module("@getpaseo/plugin/client/ui", { namedExports: {
  SettingsCard: passthrough,
  SettingsSection: passthrough,
  SettingsSelect: "SettingsSelect",
  SettingsSwitch: "SettingsSwitch",
  TextInput: "TextInput",
  ScrollView: "ScrollView",
  Modal: modal,
  copyText: async (value) => { copies.push(value); throw new Error("fixture clipboard denied"); },
  useToast: () => ({ show: (message) => { toasts.push(message); } }),
} });
mock.module("react-native", { namedExports: { View: "View", Text: "Text", Pressable: "Pressable" } });

const { SwitchboardScreen } = await import("../client/settings-screen.tsx");

function mountScreen(t, { compact = false, saveImpl } = {}) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, retry: false } } });
  const save = t.mock.fn(saveImpl ?? (async () => true));
  const reload = t.mock.fn(async () => {});
  const ready = (revision, values = {}, overrides = {}) => ({
    status: "ready",
    revision,
    values: switchboardSettings.schema.parse(values),
    saving: false,
    saveError: null,
    save,
    reload,
    ...overrides,
  });
  const tree = (id) => createElement(QueryClientProvider, { client: queryClient }, createElement(SwitchboardScreen, {
    host: { id, label: id },
    layout: { compact, platform: "web" },
    theme: { colors: {} },
  }));
  let rendered;
  const render = async (state, id = "first") => {
    settings = state;
    await act(async () => {
      if (rendered) rendered.update(tree(id));
      else rendered = create(tree(id));
    });
  };
  t.after(async () => {
    await act(async () => rendered?.unmount());
    queryClient.clear();
  });
  const find = (type, props) => rendered.root.findAllByType(type)
    .find((node) => Object.entries(props).every(([key, value]) => node.props[key] === value));
  const press = (label) => act(async () => find("Pressable", { accessibilityLabel: label }).props.onPress());
  const text = (value) => find("Text", { children: value });
  const waitForText = async (value) => {
    for (let attempt = 0; attempt < 50 && !text(value); attempt++) {
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
    }
    assert.ok(text(value));
  };
  const toggleClaudeOff = () => act(async () => find("SettingsSwitch", { label: "claude" }).props.onValueChange(false));
  const refreshOAuth = () => act(async () => { await queryClient.invalidateQueries({ queryKey: ["switchboard", "first", "oauth-status"] }); });
  return { save, reload, ready, render, find, press, text, waitForText, toggleClaudeOff, refreshOAuth };
}

test("failed background settings reads retain open editor input and save against the latest revision", async (t) => {
  const screen = mountScreen(t);
  const initial = screen.ready("initial");
  await screen.render(initial);
  assert.equal(screen.find("Pressable", { accessibilityLabel: "save" }), undefined);
  assert.equal(screen.find("Pressable", { accessibilityLabel: "discardAndReload" }), undefined);

  await screen.press("addServer");
  await act(async () => {
    screen.find("TextInput", { accessibilityLabel: "name" }).props.onChangeText("typed-name");
    screen.find("TextInput", { accessibilityLabel: "command" }).props.onChangeText("npx");
  });

  await screen.render({ ...initial, status: "error" });
  assert.ok(screen.text("readError"));
  assert.equal(screen.find("TextInput", { accessibilityLabel: "name" }), undefined);
  await screen.press("reload");
  assert.equal(screen.reload.mock.callCount(), 1);
  await screen.render({ ...initial, status: "invalid" });
  assert.ok(screen.text("invalidSettings"));
  assert.equal(screen.save.mock.callCount(), 0);

  await screen.render(screen.ready("newer"));
  assert.equal(screen.find("TextInput", { accessibilityLabel: "name" })?.props.value, "typed-name");
  const beforeToasts = toasts.length;
  await screen.press("save");
  assert.equal(screen.find("TextInput", { accessibilityLabel: "name" }), undefined);
  assert.deepEqual(screen.save.mock.calls[0]?.arguments, [
    {
      servers: [{ name: "typed-name", enabled: true, config: { type: "stdio", command: "npx" } }],
      providers: ["claude", "codex", "antigravity", "better-paseo-antigravity"],
    },
    "newer",
  ]);
  assert.equal(toasts.at(-1), "saved");
  assert.equal(toasts.length, beforeToasts + 1);

  await screen.press("addServer");
  await act(async () => screen.find("TextInput", { accessibilityLabel: "name" }).props.onChangeText("host-one"));
  await screen.render(screen.ready("other-revision"), "other");
  assert.equal(screen.find("TextInput", { accessibilityLabel: "name" }), undefined);
});

test("saving succeeds immediately and names the native config sources the RPC could not check", async (t) => {
  const screen = mountScreen(t);
  conflictReport = { conflicts: [], unreadable: ["~/.claude.json"] };
  t.after(() => { conflictReport = { conflicts: [], unreadable: [] }; });
  await screen.render(screen.ready("initial"));
  await screen.toggleClaudeOff();
  assert.equal(screen.save.mock.callCount(), 1);
  assert.deepEqual(screen.save.mock.calls[0]?.arguments, [
    { servers: [], providers: ["codex", "antigravity", "better-paseo-antigravity"] },
    "initial",
  ]);
  await screen.waitForText("nativeSourcesUnreadable ~/.claude.json");
});

test("saving unlocks controls and refreshes OAuth before a delayed native conflict check finishes", async (t) => {
  const screen = mountScreen(t);
  let resolveConflicts;
  let oauthReads = 0;
  conflictsRead = () => new Promise((resolve) => { resolveConflicts = resolve; });
  oauthRead = async () => { oauthReads++; return emptyOAuthStatus; };
  t.after(() => {
    conflictsRead = async () => conflictReport;
    oauthRead = async () => oauthStatus;
  });
  await screen.render(screen.ready("initial"));
  await screen.waitForText("oauthClear");
  const beforeToasts = toasts.length;
  const beforeReads = oauthReads;
  await screen.toggleClaudeOff();
  try {
    assert.equal(screen.save.mock.callCount(), 1);
    assert.equal(screen.find("SettingsSwitch", { label: "claude" }).props.disabled, false);
    assert.deepEqual(toasts.slice(beforeToasts), ["saved"]);
    assert.equal(oauthReads, beforeReads + 1);
    assert.equal(screen.text("nativeSourcesUnreadable ~/.codex/config.toml"), undefined);
  } finally {
    await act(async () => resolveConflicts({ conflicts: [], unreadable: ["~/.codex/config.toml"] }));
  }
  await screen.waitForText("nativeSourcesUnreadable ~/.codex/config.toml");
});

test("stdio consent uses saved settings, keeps the footer outside scrolling, and starts nothing on cancel", async (t) => {
  const screen = mountScreen(t, { compact: true });
  const secret = "fixture-stdio-secret";
  const entry = {
    name: "local", enabled: true,
    config: { type: "stdio", command: "uv", args: ["tool", "run", "fixture-mcp", secret, "a", "b", "c"], env: { API_KEY: secret } },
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
  assert.ok(screen.text('"[redacted]"'));
  assert.equal(screen.text('"' + secret + '"'), undefined);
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
  assert.ok(screen.text("probeSucceeded"));
  assert.ok(screen.text("fixtureTool"));

  await act(async () => screen.find("SettingsSwitch", { label: "local" }).props.onValueChange(false));
  assert.equal(screen.save.mock.callCount(), 1);
  assert.equal(screen.save.mock.calls[0].arguments[0].servers[0].enabled, false);
  assert.equal(subscriptions.length, baseline + 1);
});

test("replacing the configuration under the same name saves immediately and clears the test result", async (t) => {
  const screen = mountScreen(t);
  const entry = { name: "remote", enabled: true, config: { type: "http", url: "https://before.test/mcp" } };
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
  assert.equal(saved.servers[0].config.url, "https://after.test/mcp");
  assert.equal(screen.find("TextInput", { accessibilityLabel: "url" }), undefined);
  await screen.render(screen.ready("after", saved));
  assert.equal(screen.text("probeSucceeded"), undefined);
  assert.equal(screen.text("oldTool"), undefined);
  assert.equal(screen.find("Pressable", { accessibilityLabel: "probeNamed" }).props.disabled, false);
});

test("the wide stdio consent keeps the process limit outside the clipped scroll area", async (t) => {
  const screen = mountScreen(t);
  const entry = { name: "local", enabled: true, config: { type: "stdio", command: "npx", args: ["a", "b", "c", "d", "e", "f"] } };
  await screen.render(screen.ready("saved", { servers: [entry] }));
  await screen.press("probeNamed");
  await screen.press("probeShowArgs");
  assert.ok(screen.text("probeProcessLimit"));
  assert.equal(screen.find("ScrollView", {}).findAllByType("Text")
    .some(({ props }) => props.children === "probeProcessLimit"), false);
});

test("export warns about secrets before copying without draft notice and reports denied clipboard access", async (t) => {
  const screen = mountScreen(t);
  const baseline = exportsRead.length;
  await screen.render(screen.ready("saved"));
  await screen.press("exportTitle");
  assert.deepEqual(exportsRead.slice(baseline), ["claude"]);
  assert.equal(screen.text("exportSavedOnly"), undefined);
  assert.ok(screen.text("exportSecretWarning"));
  const preview = screen.find("TextInput", { accessibilityLabel: "exportText" });
  assert.equal(preview.props.editable, false);
  assert.equal(preview.props.selectTextOnFocus, true);
  assert.equal(preview.props.value, "fixture-export-claude");
  await act(async () => screen.find("SettingsSelect", { label: "exportFormat" }).props.onValueChange("codex"));
  assert.deepEqual(exportsRead.slice(baseline), ["claude", "codex"]);
  await screen.press("exportCopy");
  assert.equal(copies.at(-1), "fixture-export-codex");
  assert.equal(toasts.at(-1), "exportCopyFailed");
});

test("a saved OAuth entry keeps its auth flag when edited and changing its URL shows a warning", async (t) => {
  const screen = mountScreen(t);
  const entry = { name: "remote", enabled: true, auth: "oauth", config: { type: "http", url: "https://resource.test/mcp" } };
  oauthStatus = { ...emptyOAuthStatus, entries: [{ name: entry.name, url: entry.config.url, state: "connected" }] };
  t.after(() => { oauthStatus = emptyOAuthStatus; });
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

test("saving a new OAuth entry immediately refreshes status and shows the sign-in button", async (t) => {
  const screen = mountScreen(t);
  const url = "https://resource.test/mcp";
  oauthStatus = emptyOAuthStatus;
  t.after(() => { oauthStatus = emptyOAuthStatus; });

  await screen.render(screen.ready("initial"));
  await screen.waitForText("oauthClear");
  await screen.press("addServer");
  await act(async () => {
    screen.find("TextInput", { accessibilityLabel: "name" }).props.onChangeText("remote");
    screen.find("SettingsSelect", { label: "transport" }).props.onValueChange("http");
  });
  await act(async () => {
    screen.find("TextInput", { accessibilityLabel: "url" }).props.onChangeText(url);
    screen.find("SettingsSwitch", { label: "oauthOption" }).props.onValueChange(true);
  });
  oauthStatus = { ...emptyOAuthStatus, entries: [{ name: "remote", url, state: "signedOut" }] };
  await screen.press("save");
  const [saved] = screen.save.mock.calls[0].arguments;
  await screen.render(screen.ready("saved", saved));
  await screen.waitForText("oauthSignedOut");
  assert.equal(screen.text("oauthSaveToSignIn"), undefined);
  assert.equal(screen.find("Pressable", { accessibilityLabel: "oauthSignIn" })?.props.disabled, false);
});

test("a newly mounted screen resumes server-side pending OAuth and accepts pasted callbacks", async (t) => {
  const screen = mountScreen(t);
  const entry = { name: "remote", enabled: true, auth: "oauth", config: { type: "http", url: "https://resource.test/mcp" } };
  const authorization = "https://authorization.test/authorize?state=fixture";
  oauthStatus = { ...emptyOAuthStatus, entries: [{
    name: entry.name, url: entry.config.url, state: "pending", issuer: "https://issuer.test", crossDomain: true,
    pending: { url: authorization, authorizationOrigin: "https://authorization.test", expiresAt: Date.now() + 60_000 },
  }] };
  t.after(() => { oauthStatus = emptyOAuthStatus; });
  await screen.render(screen.ready("saved", { servers: [entry] }));
  await screen.waitForText("oauthCrossDomain");
  assert.ok(screen.text("oauthAuthority authorization.test resource.test"));
  const before = openedAuthorizationUrls.length;
  await screen.press("oauthOpenBrowser");
  assert.deepEqual(openedAuthorizationUrls.slice(before), [authorization]);
  await screen.press("oauthPasteShow");
  const callbackUrl = "http://127.0.0.1:5000/oauth/callback/1234567890abcdef?code=fixture&state=fixture";
  await act(async () => screen.find("TextInput", { accessibilityLabel: "oauthCallback" }).props.onChangeText(callbackUrl));
  await screen.press("oauthFinish");
  assert.equal(finishedCallbacks.at(-1), callbackUrl);
  await screen.waitForText("oauthConnected");
});

test("a callback mismatch while sign-in is pending prompts recopying the address", async (t) => {
  const screen = mountScreen(t);
  const entry = { name: "remote", enabled: true, auth: "oauth", config: { type: "http", url: "https://resource.test/mcp" } };
  oauthStatus = { ...emptyOAuthStatus, entries: [{ name: entry.name, url: entry.config.url, state: "pending", issuer: "https://issuer.test",
    pending: { url: "https://issuer.test/authorize", authorizationOrigin: "https://issuer.test", expiresAt: Date.now() + 60_000 },
  }] };
  finishResult = { ok: false, detail: "stateMismatch" };
  t.after(() => { oauthStatus = emptyOAuthStatus; finishResult = { ok: true }; });
  await screen.render(screen.ready("saved", { servers: [entry] }));
  await screen.waitForText("oauthPending");
  await screen.press("oauthPasteShow");
  await act(async () => screen.find("TextInput", { accessibilityLabel: "oauthCallback" }).props.onChangeText("stale address"));
  await screen.press("oauthFinish");
  await screen.waitForText("oauthCallbackRetry");
  assert.equal(screen.find("Pressable", { accessibilityLabel: "oauthSignIn" }), undefined);
  oauthStatus = { ...emptyOAuthStatus, entries: [{ name: entry.name, url: entry.config.url, state: "signedOut" }] };
  await screen.refreshOAuth();
  await screen.waitForText("oauthSignedOut");
  assert.ok(screen.find("Pressable", { accessibilityLabel: "oauthSignIn" }));
  assert.equal(screen.text("oauthCallbackRetry"), undefined);
});

test("expired OAuth sign-in shows a toast after the pending panel closes", async (t) => {
  const screen = mountScreen(t);
  const entry = { name: "remote", enabled: true, auth: "oauth", config: { type: "http", url: "https://resource.test/mcp" } };
  oauthStatus = { ...emptyOAuthStatus, entries: [{ name: entry.name, url: entry.config.url, state: "pending", issuer: "https://issuer.test",
    pending: { url: "https://issuer.test/authorize", authorizationOrigin: "https://issuer.test", expiresAt: Date.now() + 60_000 },
  }] };
  finishResult = { ok: false, detail: "expired" };
  t.after(() => { oauthStatus = emptyOAuthStatus; finishResult = { ok: true }; });
  await screen.render(screen.ready("saved", { servers: [entry] }));
  await screen.waitForText("oauthPending");
  await screen.press("oauthPasteShow");
  await act(async () => screen.find("TextInput", { accessibilityLabel: "oauthCallback" }).props.onChangeText("fixture callback"));
  const before = toasts.length;
  await screen.press("oauthFinish");
  await screen.waitForText("oauthSignedOut");
  assert.ok(screen.find("Pressable", { accessibilityLabel: "oauthSignIn" }));
  assert.equal(screen.find("TextInput", { accessibilityLabel: "oauthCallback" }), undefined);
  assert.deepEqual(toasts.slice(before), ["oauthSignInExpired"]);
});

test("OAuth badge stays neutral while status loads or fails and hides orphan actions on failure", async (t) => {
  const screen = mountScreen(t);
  const entry = { name: "remote", enabled: true, auth: "oauth", config: { type: "http", url: "https://resource.test/mcp" } };
  let release;
  oauthRead = () => new Promise((resolve) => { release = resolve; });
  t.after(() => { oauthRead = async () => oauthStatus; oauthStatus = emptyOAuthStatus; });
  await screen.render(screen.ready("saved", { servers: [entry] }));
  const loading = screen.text("oauthStatusLoading");
  const signedOutBeforeLoad = screen.text("oauthSignedOut");
  oauthRead = async () => oauthStatus;
  oauthStatus = { ...emptyOAuthStatus, entries: [{ name: entry.name, url: entry.config.url, state: "signedOut" }],
    orphans: [{ url: "https://orphan.test/mcp", issuer: "https://issuer.test" }] };
  await act(async () => release(oauthStatus));
  assert.ok(loading);
  assert.equal(signedOutBeforeLoad, undefined);
  await screen.waitForText("oauthSignedOut");
  assert.ok(screen.find("Pressable", { accessibilityLabel: "oauthDisconnect" }));
  oauthRead = async () => { throw new Error("fixture status failure"); };
  await screen.refreshOAuth();
  await screen.waitForText("oauthStatusUnavailable");
  assert.equal(screen.text("oauthSignedOut"), undefined);
  assert.equal(screen.find("Pressable", { accessibilityLabel: "oauthDisconnect" }), undefined);
  oauthRead = async () => ({ ...emptyOAuthStatus, settings: "unavailable" });
  await screen.refreshOAuth();
  await screen.waitForText("oauthClear");
  await screen.waitForText("oauthStatusUnavailable");
  assert.equal(screen.find("Pressable", { accessibilityLabel: "oauthDisconnect" }), undefined);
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
  assert.equal(screen.find("TextInput", { accessibilityLabel: "name" })?.props.value, "kept-name");
  assert.equal(screen.find("TextInput", { accessibilityLabel: "command" })?.props.value, "uvx");
  assert.ok(screen.text("dialogSaveError"));
});

test("editing detects a simultaneous change to the same server and keeps the typed input", async (t) => {
  const screen = mountScreen(t);
  const entry = { name: "local", enabled: true, config: { type: "http", url: "https://before.test/mcp" } };
  const updated = { ...entry, enabled: false, config: { ...entry.config, url: "https://after.test/mcp" } };
  await screen.render(screen.ready("rev-1", { servers: [entry] }));
  await screen.press("editNamed");
  await act(async () => screen.find("TextInput", { accessibilityLabel: "name" }).props.onChangeText("keep-my-edit"));
  await screen.render(screen.ready("rev-2", { servers: [updated] }));
  await screen.press("save");
  assert.equal(screen.save.mock.callCount(), 0);
  assert.equal(screen.find("TextInput", { accessibilityLabel: "name" })?.props.value, "keep-my-edit");
  assert.ok(screen.text("serverEditConflict"));
  await screen.press("cancel");
  await screen.press("editNamed");
  assert.equal(screen.find("TextInput", { accessibilityLabel: "url" })?.props.value, updated.config.url);
  await screen.render(screen.ready("rev-3"));
  await screen.press("save");
  assert.equal(screen.save.mock.callCount(), 0);
  assert.ok(screen.text("serverEditConflict"));
});

test("editing uses the latest revision for unrelated changes and still rejects a duplicate rename", async (t) => {
  const screen = mountScreen(t);
  const entry = { name: "local", enabled: true, config: { type: "stdio", command: "npx", env: { A: "a", B: "b" } } };
  const other = { name: "taken", enabled: false, config: { type: "stdio", command: "uvx" } };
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
  const entry = { name: "local", enabled: true, config: { type: "stdio", command: "npx" } };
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

test("deleting a server requires confirmation before saving", async (t) => {
  const screen = mountScreen(t);
  const entry = { name: "local", enabled: true, config: { type: "stdio", command: "npx" } };
  await screen.render(screen.ready("rev-1", { servers: [entry] }));

  await screen.press("removeNamed");
  assert.equal(screen.save.mock.callCount(), 0);
  assert.ok(screen.text("removeConfirmBody"));
  await screen.press("cancel");
  assert.equal(screen.save.mock.callCount(), 0);
  assert.equal(screen.text("removeConfirmBody"), undefined);

  await screen.press("removeNamed");
  await screen.press("remove");
  assert.equal(screen.save.mock.callCount(), 1);
  assert.deepEqual(screen.save.mock.calls[0].arguments, [
    { servers: [], providers: ["claude", "codex", "antigravity", "better-paseo-antigravity"] },
    "rev-1",
  ]);
  assert.equal(screen.text("removeConfirmBody"), undefined);
});

test("deleting rejects a same-name replacement until the user opens a new confirmation", async (t) => {
  const screen = mountScreen(t);
  const entry = { name: "local", enabled: true, config: { type: "stdio", command: "npx" } };
  const replacement = { ...entry, config: { ...entry.config, command: "uvx" } };
  await screen.render(screen.ready("rev-1", { servers: [entry] }));
  await screen.press("removeNamed");
  const latest = screen.ready("rev-2", { servers: [replacement] });
  await screen.render(latest);
  await screen.press("remove");
  assert.equal(screen.save.mock.callCount(), 0);
  assert.ok(screen.text("serverDeleteConflict"));
  assert.equal(screen.find("Pressable", { accessibilityLabel: "remove" })?.props.disabled, true);
  await screen.press("cancel");
  await screen.press("removeNamed");
  await screen.press("remove");
  assert.deepEqual(screen.save.mock.calls[0]?.arguments, [{ ...latest.values, servers: [] }, "rev-2"]);
});

test("controls that trigger saves are disabled and concurrent saves are blocked while saving is in progress", async (t) => {
  let resolveSave;
  const screen = mountScreen(t, {
    saveImpl: () => new Promise((resolve) => { resolveSave = resolve; }),
  });
  const entry = { name: "local", enabled: true, config: { type: "stdio", command: "npx" } };
  await screen.render(screen.ready("rev-1", { servers: [entry] }));

  await act(async () => {
    screen.find("SettingsSwitch", { label: "local" }).props.onValueChange(false);
  });
  assert.equal(screen.find("SettingsSwitch", { label: "local" }).props.disabled, true);
  assert.equal(screen.find("SettingsSwitch", { label: "claude" }).props.disabled, true);
  assert.equal(screen.find("Pressable", { accessibilityLabel: "addServer" }).props.disabled, true);
  assert.equal(screen.find("Pressable", { accessibilityLabel: "importJson" }).props.disabled, true);
  assert.equal(screen.find("Pressable", { accessibilityLabel: "editNamed" }).props.disabled, true);
  assert.equal(screen.find("Pressable", { accessibilityLabel: "removeNamed" }).props.disabled, true);
  assert.equal(screen.find("Pressable", { accessibilityLabel: "addProvider" }).props.disabled, true);

  await act(async () => {
    screen.find("SettingsSwitch", { label: "claude" }).props.onValueChange(false);
  });
  assert.equal(screen.save.mock.callCount(), 1);

  await act(async () => resolveSave(true));
  assert.equal(screen.find("SettingsSwitch", { label: "local" }).props.disabled, false);
  assert.equal(screen.find("Pressable", { accessibilityLabel: "addServer" }).props.disabled, false);
});

test("import JSON saves immediately and keeps input on failure", async (t) => {
  let allowSave = false;
  const screen = mountScreen(t, { saveImpl: async () => allowSave });
  await screen.render(screen.ready("rev-1"));
  await screen.press("importJson");
  const payload = JSON.stringify({ mcpServers: { imported: { command: "npx" } } });
  await act(async () => screen.find("TextInput", { accessibilityLabel: "json" }).props.onChangeText(payload));
  await screen.press("preview");
  await screen.press("importValid");
  assert.equal(screen.save.mock.callCount(), 1);
  assert.ok(screen.text("dialogSaveError"));
  assert.equal(screen.find("TextInput", { accessibilityLabel: "json" })?.props.value, payload);

  allowSave = true;
  await screen.press("importValid");
  assert.equal(screen.save.mock.callCount(), 2);
  assert.equal(screen.find("TextInput", { accessibilityLabel: "json" }), undefined);
  assert.deepEqual(screen.save.mock.calls[1].arguments[0].servers, [
    { name: "imported", enabled: true, config: { type: "stdio", command: "npx" } },
  ]);
});

test("adding a custom provider saves immediately and clears input only on success", async (t) => {
  let allowSave = false;
  const screen = mountScreen(t, { saveImpl: async () => allowSave });
  await screen.render(screen.ready("rev-1"));
  await act(async () => screen.find("TextInput", { accessibilityLabel: "providerId" }).props.onChangeText("custom-cli"));
  await screen.press("addProvider");
  assert.equal(screen.save.mock.callCount(), 1);
  assert.equal(screen.find("TextInput", { accessibilityLabel: "providerId" }).props.value, "custom-cli");

  allowSave = true;
  await screen.press("addProvider");
  assert.equal(screen.save.mock.callCount(), 2);
  assert.equal(screen.find("TextInput", { accessibilityLabel: "providerId" }).props.value, "");
  assert.ok(screen.save.mock.calls[1].arguments[0].providers.includes("custom-cli"));
});

test("server list adapts card widths to 1, 2, and 3 columns based on container width", async (t) => {
  const screen = mountScreen(t);
  const servers = [
    { name: "alpha", enabled: true, config: { type: "http", url: "https://alpha.example.test/very/long/path/mcp" } },
    { name: "beta", enabled: true, config: { type: "stdio", command: "npx" } },
    { name: "gamma", enabled: false, config: { type: "sse", url: "https://gamma.example.test/sse" } },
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
  assert.equal(screen.text("HTTP · https://alpha.example.test/very/long/path/mcp").props.numberOfLines, 1);

  await act(async () => grid().props.onLayout({ nativeEvent: { layout: { width: 600 } } }));
  assert.deepEqual(cards().map((card) => card.props.style.width), ["100%", "100%", "100%"]);

  await act(async () => grid().props.onLayout({ nativeEvent: { layout: { width: 900 } } }));
  assert.deepEqual(cards().map((card) => card.props.style.width), [444, 444, 444]);

  await act(async () => grid().props.onLayout({ nativeEvent: { layout: { width: 1300 } } }));
  assert.deepEqual(cards().map((card) => card.props.style.width), [425, 425, 425]);
});
