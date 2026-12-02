import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { create } from "react-test-renderer";
import { switchboardSettings } from "../shared/switchboard.ts";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let settings;
let conflictReport = { conflicts: [], unreadable: [] };
const paseo = { providers: { listAvailable: async () => ({ providers: [] }) } };
const passthrough = ({ children }) => children;
const modal = Object.assign(({ open, children }) => open ? children : null, { Content: passthrough });

mock.module("@getpaseo/plugin/client", { namedExports: {
  useSettings: () => settings,
  useRpc: () => async () => conflictReport,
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
  Modal: modal,
  useToast: () => ({ show() {} }),
} });
mock.module("react-native", { namedExports: { View: "View", Text: "Text", Pressable: "Pressable" } });

const { SwitchboardScreen } = await import("../client/settings-screen.tsx");

function mountScreen(t) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
  const save = t.mock.fn(async () => true);
  const reload = t.mock.fn(async () => {});
  const ready = (revision) => ({
    status: "ready",
    revision,
    values: switchboardSettings.schema.parse({}),
    saving: false,
    saveError: null,
    save,
    reload,
  });
  const tree = (id) => createElement(QueryClientProvider, { client: queryClient }, createElement(SwitchboardScreen, {
    host: { id, label: id },
    layout: { compact: false, platform: "web" },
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
