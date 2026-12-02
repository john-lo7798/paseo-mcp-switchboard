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
const readConflicts = async () => conflictReport;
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
  useSettings: () => settings,
  useRpc: ({ name }) => {
    if (name === "switchboard.export") return readExport;
    if (name === "switchboard.test.prepare") return prepareTest;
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
    t: (key, params) => params?.sources ? `${key} ${params.sources}` : key,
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

function mountScreen(t, { compact = false } = {}) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
  const save = t.mock.fn(async () => true);
  const reload = t.mock.fn(async () => {});
  const ready = (revision, values = {}) => ({
    status: "ready",
    revision,
    values: switchboardSettings.schema.parse(values),
    saving: false,
    saveError: null,
    save,
    reload,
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
  const toggleClaudeOff = () => act(async () => find("SettingsSwitch", { label: "claude" }).props.onValueChange(false));
  return { save, reload, ready, render, find, press, text, toggleClaudeOff };
}

test("failed background settings reads retain the host's draft, dialog and original revision", async (t) => {
  const screen = mountScreen(t);
  const initial = screen.ready("initial");
  await screen.render(initial);
  await screen.toggleClaudeOff();
  await screen.press("addServer");
  await act(async () => screen.find("TextInput", { accessibilityLabel: "name" }).props.onChangeText("typed-name"));

  await screen.render({ ...initial, status: "error" });
  assert.ok(screen.text("readError"));
  assert.equal(screen.find("TextInput", { accessibilityLabel: "name" }), undefined);
  assert.equal(screen.find("Pressable", { accessibilityLabel: "save" })?.props.disabled, true);
  await screen.press("reload");
  assert.equal(screen.reload.mock.callCount(), 1);
  await screen.render({ ...initial, status: "invalid" });
  assert.ok(screen.text("invalidSettings"));
  assert.equal(screen.save.mock.callCount(), 0);

  await screen.render(screen.ready("newer"));
  assert.equal(screen.find("TextInput", { accessibilityLabel: "name" })?.props.value, "typed-name");
  await screen.press("cancel");
  assert.equal(screen.find("SettingsSwitch", { label: "claude" })?.props.value, false);
  await screen.press("save");
  assert.deepEqual(screen.save.mock.calls[0]?.arguments, [
    { servers: [], providers: ["codex", "antigravity", "better-paseo-antigravity"] },
    "initial",
  ]);

  await screen.toggleClaudeOff();
  await screen.render(screen.ready("other-revision"), "other");
  assert.equal(screen.find("SettingsSwitch", { label: "claude" })?.props.value, true);
  assert.equal(screen.find("Pressable", { accessibilityLabel: "save" })?.props.disabled, true);
});

test("saving succeeds and names the native config sources the RPC could not check", async (t) => {
  const screen = mountScreen(t);
  conflictReport = { conflicts: [], unreadable: ["~/.claude.json"] };
  t.after(() => { conflictReport = { conflicts: [], unreadable: [] }; });
  await screen.render(screen.ready("initial"));
  await screen.toggleClaudeOff();
  await screen.press("save");
  assert.equal(screen.save.mock.callCount(), 1);
  assert.ok(screen.text("nativeSourcesUnreadable ~/.claude.json"));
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
  assert.equal(screen.find("Pressable", { accessibilityLabel: "probeNamed" }).props.disabled, true);
  assert.ok(screen.text("probeSaveFirst"));
  assert.equal(subscriptions.length, baseline + 1);
});

test("replacing the configuration under the same name clears the test result before and after saving", async (t) => {
  const screen = mountScreen(t);
  const entry = { name: "remote", enabled: true, config: { type: "http", url: "https://before.test/mcp" } };
  await screen.render(screen.ready("before", { servers: [entry] }));
  await screen.press("probeNamed");
  await act(async () => subscriptions.at(-1).onEvent({ ok: true, ms: 12, toolNames: ["oldTool"] }));
  assert.ok(screen.text("oldTool"));

  await screen.press("editNamed");
  await act(async () => screen.find("TextInput", { accessibilityLabel: "url" }).props.onChangeText("https://after.test/mcp"));
  await screen.press("apply");
  assert.equal(screen.text("oldTool"), undefined);
  await screen.press("save");
  const [saved, revision] = screen.save.mock.calls[0].arguments;
  assert.equal(revision, "before");
  assert.equal(saved.servers[0].name, "remote");
  assert.equal(saved.servers[0].config.url, "https://after.test/mcp");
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

test("export warns about saved-only data and secrets before copying and reports denied clipboard access", async (t) => {
  const screen = mountScreen(t);
  const baseline = exportsRead.length;
  await screen.render(screen.ready("saved"));
  await screen.toggleClaudeOff();
  await screen.press("exportTitle");
  assert.deepEqual(exportsRead.slice(baseline), ["claude"]);
  assert.ok(screen.text("exportSavedOnly"));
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
