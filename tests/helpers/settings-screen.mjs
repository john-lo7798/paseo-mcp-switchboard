import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { beforeEach, mock } from "node:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement, useEffect, useState } from "react";
import { create } from "react-test-renderer";
import { DEFAULT_PROVIDERS, switchboardSettings } from "../../shared/switchboard.ts";
import { MockTextInput } from "./text-input.mjs";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

export const emptyOAuthStatus = () => ({ entries: [], orphans: [], store: "ok", settings: "ready" });

let state;
beforeEach(() => {
  const mocks = {
    conflictsRead: async () => ({ conflicts: [], unreadable: [] }),
    oauthStatus: emptyOAuthStatus(),
    composioHandlers: new Map(),
    openedAuthorizationUrls: [],
    finishedCallbacks: [],
    disconnectedOAuthUrls: [],
    finishResult: { ok: true },
    exportsRead: [],
    copies: [],
    toasts: [],
    subscriptions: [],
    providerListeners: new Set(),
    providerAvailability: DEFAULT_PROVIDERS.map((provider) => ({ provider, available: true, error: null })),
    prepared: [],
    dimensions: { width: 1024, height: 900 },
    platform: "web",
    clearCalls: 0,
    dismissModal: null,
  };
  mocks.listAvailableProviders = async () => ({ providers: mocks.providerAvailability, error: null });
  mocks.oauthRead = async () => mocks.oauthStatus;
  mocks.exportConfig = async ({ format }) => ({
    text: "fixture-export-" + format, containsSecrets: true, skipped: [], notes: [],
  });
  mocks.openExternalImpl = async (url) => { mocks.openedAuthorizationUrls.push(url); };
  // 每个用例复用同一组 RPC 函数。导出弹窗的 effect 依赖函数身份。
  mocks.rpcs = {
    "switchboard.native-conflicts": (input) => mocks.conflictsRead(input),
    "switchboard.export": async (input) => {
      mocks.exportsRead.push(input);
      return mocks.exportConfig(input);
    },
    "switchboard.test.prepare": async (target) => {
      const input = { ticket: randomUUID() };
      mocks.prepared.push({ target, input });
      return input;
    },
    "switchboard.oauth.status": () => mocks.oauthRead(),
    "switchboard.oauth.start": async () => ({
      url: "https://issuer.test/authorize", authorizationOrigin: "https://issuer.test",
      issuer: "https://issuer.test", expiresAt: Date.now() + 60_000,
    }),
    "switchboard.oauth.finish": async ({ callbackUrl }) => {
      mocks.finishedCallbacks.push(callbackUrl);
      const { finishResult, oauthStatus } = mocks;
      if (finishResult.ok) {
        mocks.oauthStatus = { ...oauthStatus, entries: oauthStatus.entries.map((entry) => ({ ...entry, state: "connected", pending: undefined })) };
      } else if (finishResult.detail === "expired") {
        mocks.oauthStatus = { ...oauthStatus, entries: oauthStatus.entries.map((entry) => ({ ...entry, state: "signedOut", pending: undefined })) };
      }
      return finishResult;
    },
    "switchboard.oauth.disconnect": async ({ url }) => {
      mocks.disconnectedOAuthUrls.push(url);
      return { ok: true };
    },
    "switchboard.credentials.clear": async () => {
      mocks.clearCalls += 1;
      return { cleared: true };
    },
  };
  state = mocks;
});

const composioDefaults = {
  "switchboard.composio.status": () => ({ state: "signedOut" }),
  "switchboard.composio.login.start": () => ({
    code: "FIXTURE", url: "https://dashboard.composio.dev/?cliKey=fixture", expiresAt: Date.now() + 60_000,
  }),
  "switchboard.composio.login.key": () => ({ ok: true }),
  "switchboard.composio.logout": () => ({ ok: true, revocationRequested: false }),
  "switchboard.composio.toolkits": () => ({ items: [] }),
  "switchboard.composio.icon": () => ({}),
  "switchboard.composio.tools": () => ({ tools: [], hasMore: false }),
  "switchboard.composio.accounts": () => ({ accounts: [], incomplete: false }),
  "switchboard.composio.connected-apps": () => ({ items: [], incomplete: false }),
  "switchboard.composio.accounts.connect": () => ({ url: "https://connect.composio.dev/link/fixture" }),
  "switchboard.composio.accounts.remove": () => ({ ok: true }),
  "switchboard.composio.accounts.rename": () => ({ ok: true }),
};

const paseo = { providers: {
  listAvailable: () => state.listAvailableProviders(),
  subscribe: (listener) => {
    const listeners = state.providerListeners;
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
} };
const passthrough = ({ children }) => children;
function MockModal({ open, icon, children, onOpenChange, ...props }) {
  const [unmountedByHost, setUnmountedByHost] = useState(false);
  useEffect(() => {
    if (!open) setUnmountedByHost(false);
  }, [open]);
  useEffect(() => {
    if (!open || !state) return;
    const dismiss = async () => {
      await act(async () => { setUnmountedByHost(true); });
      await act(async () => { onOpenChange?.(false); });
    };
    state.dismissModal = dismiss;
    return () => {
      if (state.dismissModal === dismiss) state.dismissModal = null;
    };
  }, [open, onOpenChange]);
  if (!open) return null;
  return createElement("Modal", { ...props, open, icon, onOpenChange }, unmountedByHost ? null : icon, unmountedByHost ? null : children);
}
const modal = Object.assign(
  MockModal,
  { Content: "ModalContent" },
);

mock.module("@getpaseo/plugin/client", { namedExports: {
  openExternalUrl: (url) => state.openExternalImpl(url),
  useSettings: () => state.settings,
  useRpc: ({ name, output }) => {
    const mocks = state;
    if (Object.hasOwn(mocks.rpcs, name)) return mocks.rpcs[name];
    if (Object.hasOwn(composioDefaults, name)) {
      return async (input) => output.parse(await (mocks.composioHandlers.get(name) ?? composioDefaults[name])(input));
    }
    throw new Error("Unknown settings-screen RPC: " + name);
  },
  useSubscription: (contract, input, onEvent) => {
    const { subscriptions } = state;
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
      : key === "composioConnectedAccountMany" ? `${key} ${params.total}`
      : key === "probeEnvKeys" ? `${key} ${params.total} ${params.names}`
      : key === "exportSelectedCount" ? `${key} ${params.selected}/${params.total}`
      : key === "probeHttpError" ? `${key} ${params.status}`
      : key === "entryIssue" ? `${key} ${params.name} ${params.reason}`
      : params?.sources ? `${key} ${params.sources}` : key,
  }),
} });
mock.module("@getpaseo/plugin/client/ui", { namedExports: {
  Icon: "Icon",
  SettingsCard: passthrough,
  SettingsSection: passthrough,
  SettingsSelect: "SettingsSelect",
  SettingsSwitch: "SettingsSwitch",
  TextInput: MockTextInput,
  ScrollView: "ScrollView",
  Modal: modal,
  copyText: async (value) => { state.copies.push(value); throw new Error("fixture clipboard denied"); },
  useToast: () => {
    const { toasts } = state;
    return { show: (message) => { toasts.push(message); } };
  },
} });
mock.module("react-native", { namedExports: {
  ActivityIndicator: "ActivityIndicator",
  Image: "Image", View: "View", Text: "Text", Pressable: "Pressable",
  Platform: { get OS() { return state.platform; } },
  useWindowDimensions: () => state.dimensions,
} });

const { SwitchboardScreen } = await import("../../client/settings-screen.tsx");
export const { messages } = await import("../../client/messages.ts");

export function mountScreen(t, { compact = false, platform = "web", dimensions, saveImpl, theme = { colors: {} } } = {}) {
  const testState = state;
  testState.platform = platform;
  if (dimensions) testState.dimensions = dimensions;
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
    layout: { compact, platform },
    theme,
  }));
  let rendered;
  const render = async (settings, id = "first") => {
    testState.settings = settings;
    await act(async () => {
      if (rendered) rendered.update(tree(id));
      else rendered = create(tree(id));
    });
  };
  const unmount = async () => {
    await act(async () => rendered?.unmount());
    rendered = undefined;
  };
  t.after(async () => {
    await unmount();
    queryClient.clear();
  });
  const find = (type, props) => rendered.root.findAllByType(type)
    .find((node) => Object.entries(props).every(([key, value]) => node.props[key] === value));
  const findAll = (type, props = {}) => rendered.root.findAllByType(type)
    .filter((node) => Object.entries(props).every(([key, value]) => node.props[key] === value));
  const press = (label) => act(async () => find("Pressable", { accessibilityLabel: label }).props.onPress());
  const text = (value) => find("Text", { children: value });
  const waitFor = async (check) => {
    for (let attempt = 0; attempt < 50 && !check(); attempt++) {
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
    }
    assert.equal(Boolean(check()), true);
  };
  const waitForText = (value) => waitFor(() => text(value));
  const pressTestId = (testID) => act(async () => find("Pressable", { testID }).props.onPress());
  const toggleClaudeOff = () => pressTestId("provider-switch-claude");
  const refreshOAuth = () => act(async () => { await queryClient.invalidateQueries({ queryKey: ["switchboard", "first", "oauth-status"] }); });
  const dismissModal = async () => {
    assert.equal(typeof testState.dismissModal, "function", "Expected an open Modal to dismiss");
    await testState.dismissModal();
  };
  return { mocks: testState, save, reload, ready, render, unmount, find, findAll, press, pressTestId, text, waitFor, waitForText, toggleClaudeOff, refreshOAuth, dismissModal };
}

export function captureComposioPoll(t) {
  let poll;
  const timer = {};
  const schedule = setInterval;
  const cancel = clearInterval;
  t.mock.method(globalThis, "setInterval", (callback, ms, ...args) => {
    if (ms !== 4000) return schedule(callback, ms, ...args);
    poll = callback;
    return timer;
  });
  t.mock.method(globalThis, "clearInterval", (id) => {
    if (id === timer) poll = undefined;
    else cancel(id);
  });
  return () => poll;
}

export async function openComposioApp(screen) {
  const { composioHandlers } = screen.mocks;
  composioHandlers.set("switchboard.composio.status", async () => ({ state: "connected", mode: "project" }));
  composioHandlers.set("switchboard.composio.toolkits", async () => ({ items: [{ slug: "gmail", name: "Gmail" }] }));
  await screen.render(screen.ready("one"));
  await screen.waitForText("Gmail");
  await screen.press("Gmail");
}
