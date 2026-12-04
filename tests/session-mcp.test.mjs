import assert from "node:assert/strict";
import { beforeEach, mock, test } from "node:test";
import { act, createContext, createElement, useContext } from "react";
import { create } from "react-test-renderer";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const TestComposerContext = createContext(null);

let state;
beforeEach(() => {
  state = {
    composer: {
      context: "agent",
      agent: { provider: "claude", model: "claude-sonnet", mode: null, thinking: null, options: {}, metadata: {} },
      setMetadata: async () => {},
    },
    agents: [],
    agentMap: new Map(),
    rpcCalls: [],
    rpcImpl: async () => ({
      record: null,
      preview: null,
      native: { entries: [], unreadable: [] },
      changedSinceOpen: false,
    }),
  };
});

const passthrough = ({ children }) => children;

mock.module("@getpaseo/plugin/client", {
  namedExports: {
    useComposer: () => useContext(TestComposerContext) ?? state.composer,
    useAgents: ({ hosts, where } = {}) => state.agents
      .filter((agent) => (!hosts || hosts.includes(agent.hostId)) && (!where || where(agent)))
      .map((agent) => ({ kind: "agent", key: `${agent.hostId}:${agent.id}`, hostId: agent.hostId, id: agent.id })),
    useAgent: (ref) => {
      const id = typeof ref === "string" ? ref : ref?.id;
      return id ? (state.agentMap.get(id) ?? null) : null;
    },
    useRpc: ({ name, output }) => {
      if (name !== "switchboard.session.mcp") throw new Error("Unexpected RPC: " + name);
      return async (input) => {
        state.rpcCalls.push(input);
        const result = await state.rpcImpl(input);
        return output.parse(result);
      };
    },
    defineTranslations: (definition) => ({ ...definition, message: (key) => key }),
    openExternalUrl: async () => {},
    useSettings: () => ({ status: "loading", saving: false, saveError: null }),
    useSubscription: () => ({ status: "live" }),
    usePaseo: () => ({ providers: { listAvailable: async () => ({ providers: [] }) } }),
    useTranslation: () => ({
      t: (key, params) => {
        if (!params) return key;
        const extras = Object.entries(params).map(([k, v]) => `${k}=${v}`).join(" ");
        return `${key} ${extras}`;
      },
    }),
  },
});

mock.module("@getpaseo/plugin/client/ui", {
  namedExports: {
    Icon: "Icon",
    ScrollView: "ScrollView",
    Modal: Object.assign(
      ({ open, children, ...props }) => open ? createElement("PaseoModal", { open, ...props }, children) : null,
      { Content: passthrough },
    ),
    TextInput: "TextInput",
    SettingsCard: passthrough,
    SettingsSection: passthrough,
    SettingsSelect: "SettingsSelect",
    SettingsSwitch: "SettingsSwitch",
    copyText: async () => {},
    useToast: () => ({ show: () => {} }),
  },
});

mock.module("react-native", {
  namedExports: {
    Image: "Image",
    View: "View",
    Text: "Text",
    Pressable: "Pressable",
    ActivityIndicator: "ActivityIndicator",
    useWindowDimensions: () => ({ width: 1200, height: 800 }),
  },
});

const { SessionMcpComposerItem } = await import("../client/session-mcp.tsx");
const { SessionMcpPopover } = await import("../client/session-mcp-popover.tsx");
const { messages } = await import("../client/messages.ts");
const { default: contributeClient } = await import("../index.client.tsx");

const theme = {
  colors: {
    surface0: "#141414",
    surface1: "#1c1c1e",
    surface2: "#262629",
    border: "#2e2e32",
    foreground: "#ededee",
    foregroundMuted: "#8e8e93",
    accent: "#2f9e72",
    accentForeground: "#ffffff",
    statusSuccess: "#34c77b",
    statusWarning: "#e5a93b",
    statusDanger: "#e55353",
  },
};

function setupRunningAgent({ id = "agent-1", provider = "claude", cwd = "/work/app", tag = "existing-tag", status = "idle" } = {}) {
  const snapshot = {
    id,
    hostId: "host-1",
    provider,
    cwd,
    status,
    metadata: { mcpSwitchboardTag: tag },
  };
  state.composer = {
    context: "agent",
    agent: { provider, model: "opus", mode: null, thinking: null, options: {}, metadata: { mcpSwitchboardTag: tag } },
    setMetadata: async () => {},
  };
  state.agents = [snapshot];
  state.agentMap = new Map([[id, snapshot]]);
}

function mount(t, { compact = false, onOpenSettings = () => {} } = {}) {
  let rendered;
  const openSettings = t.mock.fn(onOpenSettings);
  const tree = () => createElement(SessionMcpComposerItem, {
    theme,
    host: { id: "host-1", label: "Local" },
    layout: { compact, platform: compact ? "ios" : "web" },
    onOpenSettings: openSettings,
  });

  const render = async () => {
    await act(async () => {
      if (rendered) rendered.update(tree());
      else rendered = create(tree());
    });
  };

  t.after(async () => {
    await act(async () => rendered?.unmount());
    rendered = undefined;
  });

  const allTexts = () => rendered.root.findAllByType("Text").map((node) => {
    const { children } = node.props;
    return Array.isArray(children) ? children.join("") : String(children ?? "");
  });
  const hasText = (expected) => allTexts().includes(expected);
  const findByTestId = (testID) => rendered.root.findAll((node) => node.props?.testID === testID)[0];
  const findModal = () => rendered.root.findAllByType("PaseoModal")[0];
  const press = async (testID) => {
    const node = findByTestId(testID);
    assert.equal(Boolean(node), true, `Missing testID=${testID}`);
    await act(async () => { node.props.onPress(); });
  };
  const layoutWidth = async (width) => {
    const wrap = findByTestId("session-mcp-trigger-wrap");
    assert.equal(Boolean(wrap), true);
    await act(async () => { wrap.props.onLayout({ nativeEvent: { layout: { width } } }); });
  };
  const waitFor = async (check) => {
    for (let attempt = 0; attempt < 40 && !check(); attempt++) {
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
    }
    assert.equal(Boolean(check()), true);
  };

  return { render, allTexts, hasText, findByTestId, findModal, press, layoutWidth, waitFor, openSettings };
}

test("running session exact record renders injected entries, native conflicts, and opens settings", async (t) => {
  setupRunningAgent();
  state.rpcImpl = async () => ({
    record: {
      provider: "claude",
      openedAt: 1700000000000,
      openReason: "create",
      entries: [
        { id: "srv-1", name: "github", kind: "static", status: "injected" },
        { id: "srv-2", name: "linear", kind: "oauth", status: "injected" },
        { id: "composio", name: "composio", kind: "composio", status: "injected" },
      ],
    },
    preview: {
      provider: "claude",
      entries: [
        { id: "srv-1", name: "github", kind: "static", status: "injected" },
        { id: "srv-2", name: "linear", kind: "oauth", status: "injected" },
        { id: "composio", name: "composio", kind: "composio", status: "injected" },
      ],
    },
    native: {
      entries: [
        { name: "github", sources: ["~/.claude.json"], conflict: true },
        { name: "filesystem", sources: ["~/.claude.json"], conflict: false },
      ],
      unreadable: ["~/.claude.json"],
    },
    changedSinceOpen: false,
  });

  const view = mount(t);
  await view.render();
  await view.waitFor(() => view.hasText("3"));

  assert.equal(state.rpcCalls.length, 1);
  assert.deepEqual(state.rpcCalls[0], { agentId: "agent-1", provider: "claude", cwd: "/work/app" });
  assert.equal(Boolean(view.findByTestId("session-mcp-chip-dot-warning")), false);
  assert.equal(Boolean(view.findByTestId("session-mcp-chip-dot-danger")), false);

  await view.press("session-mcp-chip");
  await view.waitFor(() => view.hasText("sessionGroupPlugin"));

  assert.equal(state.rpcCalls.length, 2);
  assert.equal(view.findModal()?.props.title, "title");
  assert.equal(view.hasText("sessionSubtitleExact provider=claude"), true);
  assert.equal(view.hasText("sessionSourceExact"), true);
  assert.equal(view.hasText("github"), true);
  assert.equal(view.hasText("linear"), true);
  assert.equal(view.hasText("composio"), true);
  assert.equal(view.hasText("sessionTypeStandard"), true);
  assert.equal(view.hasText("sessionTypeOAuth"), true);
  assert.equal(view.hasText("sessionTypeComposio"), true);
  assert.equal(view.hasText("sessionGroupNative"), true);
  assert.equal(view.hasText("sessionNativeConflictBadge"), true);
  assert.equal(view.hasText("sessionNativeUnreadable sources=~/.claude.json"), true);
  assert.equal(view.hasText("sessionScopeFootnote"), true);

  await view.press("session-mcp-open-settings");
  assert.equal(view.openSettings.mock.callCount(), 1);
  assert.equal(Boolean(view.findModal()), false);
});

test("partial skip shows warning dot, sorts abnormal skips before disabled, and renders all skip reasons", async (t) => {
  setupRunningAgent();
  state.rpcImpl = async () => ({
    record: {
      provider: "claude",
      openedAt: 1700000000000,
      openReason: "create",
      entries: [
        { id: "disabled-1", name: "local-db", kind: "static", status: "skipped", reason: "entryDisabled" },
        { id: "oauth-1", name: "notion", kind: "oauth", status: "skipped", reason: "oauthUnavailable" },
        { id: "oauth-2", name: "sentry", kind: "oauth", status: "skipped", reason: "gatewayUnavailable" },
        { id: "composio", name: "composio", kind: "composio", status: "skipped", reason: "composioUnavailable" },
        { id: "ok-1", name: "github", kind: "static", status: "injected" },
      ],
    },
    preview: null,
    native: { entries: [], unreadable: [] },
    changedSinceOpen: false,
  });

  const view = mount(t);
  await view.render();
  await view.waitFor(() => view.hasText("1"));
  assert.equal(Boolean(view.findByTestId("session-mcp-chip-dot-warning")), true);

  await view.press("session-mcp-chip");
  await view.waitFor(() => view.hasText("sessionSkipOAuthUnavailable"));

  const texts = view.allTexts();
  assert.equal(texts.includes("sessionSkipGatewayDown"), true);
  assert.equal(texts.includes("sessionSkipComposioUnavailable"), true);
  assert.equal(texts.includes("sessionSkipEntryDisabled"), true);
  assert.equal(texts.indexOf("github") < texts.indexOf("notion"), true);
  assert.equal(texts.indexOf("notion") < texts.indexOf("local-db"), true);
});

test("changedSinceOpen displays drift banner and warning dot without a restart button", async (t) => {
  setupRunningAgent();
  state.rpcImpl = async () => ({
    record: {
      provider: "claude",
      openedAt: 1700000000000,
      openReason: "create",
      entries: [{ id: "srv-1", name: "github", kind: "static", status: "injected" }],
    },
    preview: {
      provider: "claude",
      entries: [
        { id: "srv-1", name: "github", kind: "static", status: "injected" },
        { id: "srv-2", name: "linear", kind: "static", status: "injected" },
      ],
    },
    native: { entries: [], unreadable: [] },
    changedSinceOpen: true,
  });

  const view = mount(t);
  await view.render();
  await view.waitFor(() => view.hasText("1"));
  assert.equal(Boolean(view.findByTestId("session-mcp-chip-dot-warning")), true);

  await view.press("session-mcp-chip");
  await view.waitFor(() => view.hasText("sessionBannerDrift"));
  assert.equal(view.hasText("github"), true);
  assert.equal(view.hasText("linear"), false);
});

test("running session with no record shows estimated tilde count and estimated banner", async (t) => {
  setupRunningAgent({ provider: "codex" });
  state.rpcImpl = async () => ({
    record: null,
    preview: {
      provider: "codex",
      entries: [
        { id: "srv-1", name: "github", kind: "static", status: "injected" },
        { id: "srv-2", name: "linear", kind: "oauth", status: "injected" },
      ],
    },
    native: { entries: [{ name: "playwright", sources: ["~/.codex/config.toml"], conflict: false }], unreadable: [] },
    changedSinceOpen: false,
  });

  const view = mount(t);
  await view.render();
  await view.waitFor(() => view.hasText("~2"));

  await view.press("session-mcp-chip");
  await view.waitFor(() => view.hasText("sessionBannerEstimated"));
  assert.equal(view.hasText("sessionSourceEstimated"), true);
  assert.equal(view.hasText("sessionStatusEstimatedInjected"), true);
  assert.equal(view.hasText("playwright"), true);
});

test("draft with known provider shows preview and omits agentId in RPC", async (t) => {
  state.composer = {
    context: "draft",
    agent: { provider: "claude", model: "opus", mode: null, thinking: null, options: {}, metadata: { mcpSwitchboardTag: "draft-tag" } },
    setMetadata: async () => {},
  };
  state.rpcImpl = async () => ({
    record: null,
    preview: {
      provider: "claude",
      entries: [{ id: "srv-1", name: "github", kind: "static", status: "injected" }],
    },
    native: { entries: [], unreadable: [] },
    changedSinceOpen: false,
  });

  const view = mount(t);
  await view.render();
  await view.waitFor(() => view.hasText("1"));
  assert.deepEqual(state.rpcCalls[0], { provider: "claude" });

  await view.press("session-mcp-chip");
  await view.waitFor(() => view.hasText("sessionBannerDraft"));
  assert.equal(view.hasText("sessionSourcePreview"), true);
  assert.equal(view.hasText("sessionStatusWillInject"), true);
});

test("draft with unknown provider omits provider in RPC and guides user to select a model", async (t) => {
  state.composer = {
    context: "draft",
    agent: { provider: null, model: null, mode: null, thinking: null, options: {}, metadata: { mcpSwitchboardTag: "draft-tag" } },
    setMetadata: async () => {},
  };
  state.rpcImpl = async () => ({
    record: null,
    preview: null,
    native: { entries: [], unreadable: [] },
    changedSinceOpen: false,
  });

  const wide = mount(t, { compact: false });
  await wide.render();
  await wide.waitFor(() => !wide.hasText("···"));
  assert.deepEqual(state.rpcCalls[0], {});
  assert.equal(wide.hasText("composerChipLabel"), true);

  await wide.press("session-mcp-chip");
  await wide.waitFor(() => wide.hasText("sessionBannerUnknownProvider"));
  assert.equal(wide.hasText("sessionUnknownProviderBody"), true);
  assert.equal(wide.hasText("sessionNativeUnknownProvider"), true);

  const compact = mount(t, { compact: true });
  await compact.render();
  await compact.waitFor(() => compact.hasText("sessionSheetUnknownProvider"));
  assert.equal(Boolean(compact.findByTestId("session-mcp-sheet-row")), true);
  assert.equal(compact.hasText("title"), true);
});

test("providerDisabled renders muted zero without warning dot and explains provider is unchecked", async (t) => {
  setupRunningAgent({ provider: "opencode" });
  state.rpcImpl = async () => ({
    record: {
      provider: "opencode",
      openedAt: 1700000000000,
      openReason: "create",
      reason: "providerDisabled",
      entries: [
        { id: "srv-1", name: "github", kind: "static", status: "skipped", reason: "providerDisabled" },
      ],
    },
    preview: null,
    native: { entries: [], unreadable: [] },
    changedSinceOpen: false,
  });

  const view = mount(t);
  await view.render();
  await view.waitFor(() => view.hasText("0"));
  assert.equal(Boolean(view.findByTestId("session-mcp-chip-dot-warning")), false);
  assert.equal(Boolean(view.findByTestId("session-mcp-chip-dot-danger")), false);

  await view.press("session-mcp-chip");
  await view.waitFor(() => view.hasText("sessionBannerProviderOff provider=opencode"));
  assert.equal(view.hasText("sessionSkipProviderDisabled"), true);
});

test("settingsUnavailable shows danger indicator and settings error banner", async (t) => {
  setupRunningAgent();
  state.rpcImpl = async () => ({
    record: {
      provider: "claude",
      openedAt: 1700000000000,
      openReason: "create",
      reason: "settingsUnavailable",
      entries: [],
    },
    preview: null,
    native: { entries: [], unreadable: [] },
    changedSinceOpen: false,
  });

  const view = mount(t);
  await view.render();
  await view.waitFor(() => Boolean(view.findByTestId("session-mcp-chip-dot-danger")));

  await view.press("session-mcp-chip");
  await view.waitFor(() => view.hasText("sessionBannerSettingsError"));
  assert.equal(view.hasText("sessionEmptyTitle"), false);
});

test("RPC error shows exclamation chip and retries cleanly on button press", async (t) => {
  setupRunningAgent();
  let shouldFail = true;
  state.rpcImpl = async () => {
    if (shouldFail) throw new Error("network down");
    return {
      record: {
        provider: "claude",
        openedAt: 1700000000000,
        openReason: "create",
        entries: [{ id: "srv-1", name: "github", kind: "static", status: "injected" }],
      },
      preview: null,
      native: { entries: [], unreadable: [] },
      changedSinceOpen: false,
    };
  };

  const view = mount(t);
  await view.render();
  await view.waitFor(() => view.hasText("!"));
  assert.equal(Boolean(view.findByTestId("session-mcp-chip-dot-danger")), true);

  await view.press("session-mcp-chip");
  await view.waitFor(() => view.hasText("sessionLoadError"));

  shouldFail = false;
  const retryButton = view.findModal().findAllByType("Pressable")
    .find((node) => node.props.accessibilityLabel === "sessionRetry");
  assert.equal(Boolean(retryButton), true);
  await act(async () => { retryButton.props.onPress(); });
  await view.waitFor(() => view.hasText("github"));
  assert.equal(view.hasText("sessionLoadError"), false);
});

test("empty state guides user to settings while still showing native entries", async (t) => {
  setupRunningAgent();
  state.rpcImpl = async () => ({
    record: { provider: "claude", openedAt: 1700000000000, openReason: "create", entries: [] },
    preview: null,
    native: { entries: [{ name: "filesystem", sources: ["~/.claude.json"], conflict: false }], unreadable: [] },
    changedSinceOpen: false,
  });

  const view = mount(t);
  await view.render();
  await view.waitFor(() => view.hasText("0"));

  await view.press("session-mcp-chip");
  await view.waitFor(() => view.hasText("sessionEmptyTitle"));
  assert.equal(view.hasText("sessionEmptyHint"), true);
  assert.equal(view.hasText("filesystem"), true);
});

test("stale RPC response does not overwrite newer response", async (t) => {
  setupRunningAgent();
  const pending = [];
  state.rpcImpl = () => new Promise((resolve) => { pending.push(resolve); });

  const view = mount(t);
  await view.render();
  assert.equal(pending.length, 1);

  await view.press("session-mcp-chip");
  assert.equal(pending.length, 2);

  await act(async () => {
    pending[1]({
      record: { provider: "claude", openedAt: 1700000000000, openReason: "create", entries: [{ id: "new", name: "newer-srv", kind: "static", status: "injected" }] },
      preview: null,
      native: { entries: [], unreadable: [] },
      changedSinceOpen: false,
    });
  });
  await view.waitFor(() => view.hasText("newer-srv"));

  await act(async () => {
    pending[0]({
      record: { provider: "claude", openedAt: 1700000000000, openReason: "create", entries: [{ id: "old", name: "stale-srv", kind: "static", status: "injected" }] },
      preview: null,
      native: { entries: [], unreadable: [] },
      changedSinceOpen: false,
    });
  });
  assert.equal(view.hasText("newer-srv"), true);
  assert.equal(view.hasText("stale-srv"), false);
});

test("writes mcpSwitchboardTag once per instance and tolerates rejected setMetadata", async (t) => {
  const setMetadata = t.mock.fn(async () => { throw new Error("composer locked"); });
  state.composer = {
    context: "new-workspace",
    agent: { provider: "claude", model: null, mode: null, thinking: null, options: {}, metadata: {} },
    setMetadata,
  };

  const view = mount(t);
  await view.render();
  await view.render();
  assert.equal(setMetadata.mock.callCount(), 1);
  const writtenPatch = setMetadata.mock.calls[0].arguments[0];
  assert.equal(typeof writtenPatch.mcpSwitchboardTag, "string");
  assert.equal(writtenPatch.mcpSwitchboardTag.length > 0, true);

  const existingWriter = t.mock.fn(async () => {});
  state.composer = {
    context: "agent",
    agent: { provider: "claude", model: null, mode: null, thinking: null, options: {}, metadata: { mcpSwitchboardTag: "keep-me" } },
    setMetadata: existingWriter,
  };
  const second = mount(t);
  await second.render();
  assert.equal(existingWriter.mock.callCount(), 0);
});

test("SDK Modal opens with plugin title, closes via onOpenChange(false), and closes before calling openSettings", async (t) => {
  setupRunningAgent();
  state.rpcImpl = async () => ({
    record: {
      provider: "claude",
      openedAt: 1700000000000,
      openReason: "create",
      entries: [{ id: "srv-1", name: "github", kind: "static", status: "injected" }],
    },
    preview: null,
    native: { entries: [], unreadable: [] },
    changedSinceOpen: false,
  });

  const events = [];
  const view = mount(t, {
    onOpenSettings: () => { events.push("openSettings"); },
  });
  await view.render();
  await view.waitFor(() => view.hasText("1"));
  assert.equal(Boolean(view.findModal()), false);

  await view.press("session-mcp-chip");
  await view.waitFor(() => Boolean(view.findModal()));
  assert.equal(view.findModal().props.title, "title");
  assert.equal(view.findModal().props.open, true);

  // Closing via SDK Modal onOpenChange(false)
  await act(async () => { view.findModal().props.onOpenChange(false); });
  assert.equal(Boolean(view.findModal()), false);

  // Reopen and click Open settings -> modal closes and openSettings fires
  await view.press("session-mcp-chip");
  await view.waitFor(() => Boolean(view.findModal()));
  await view.press("session-mcp-open-settings");
  assert.equal(Boolean(view.findModal()), false);
  assert.deepEqual(events, ["openSettings"]);

  // Direct order check on SessionMcpPopover: onClose must run strictly before onOpenSettings
  const order = [];
  let popover;
  await act(async () => {
    popover = create(createElement(SessionMcpPopover, {
      theme,
      compact: false,
      open: true,
      mode: "exact",
      subtitle: "claude · exact",
      isInitialLoading: false,
      error: false,
      banner: null,
      entries: [],
      injectedCount: 0,
      skippedCount: 0,
      settingsUnavailable: false,
      native: { entries: [], unreadable: [] },
      onClose: () => { order.push("onClose"); },
      onRetry: () => {},
      onOpenSettings: () => { order.push("onOpenSettings"); },
    }));
  });
  t.after(async () => { await act(async () => popover?.unmount()); });
  const settingsBtn = popover.root.findAll((node) => node.props?.testID === "session-mcp-open-settings")[0];
  await act(async () => { settingsBtn.props.onPress(); });
  assert.deepEqual(order, ["onClose", "onOpenSettings"]);
});

test("messages has matching en and zh-CN keys for session MCP copy", () => {
  const enKeys = Object.keys(messages.resources.en).sort();
  const zhKeys = Object.keys(messages.resources["zh-CN"]).sort();
  assert.deepEqual(zhKeys, enKeys);
});

test("compact mode renders full-width sheet row card with status and opens SDK Modal", async (t) => {
  setupRunningAgent();
  state.rpcImpl = async () => ({
    record: {
      provider: "claude",
      openedAt: 1700000000000,
      openReason: "create",
      entries: [{ id: "srv-1", name: "github", kind: "static", status: "injected" }],
    },
    preview: null,
    native: { entries: [], unreadable: [] },
    changedSinceOpen: false,
  });

  const view = mount(t, { compact: true });
  await view.render();
  await view.waitFor(() => view.hasText("sessionCountInjected count=1"));

  assert.equal(Boolean(view.findByTestId("session-mcp-sheet-row")), true);
  assert.equal(Boolean(view.findByTestId("session-mcp-chip")), false);
  assert.equal(view.hasText("title"), true);
  const icons = view.findByTestId("session-mcp-sheet-row").findAllByType("Icon").map((n) => n.props.name);
  assert.equal(icons.includes("Cable"), true);
  assert.equal(icons.includes("ChevronRight"), true);

  await view.press("session-mcp-sheet-row");
  await view.waitFor(() => Boolean(view.findModal()));
  assert.equal(view.findModal().props.title, "title");
});

test("measured width >= 200 renders sheet row card while narrow width stays inline chip", async (t) => {
  setupRunningAgent({ provider: "codex" });
  state.rpcImpl = async () => ({
    record: null,
    preview: {
      provider: "codex",
      entries: [
        { id: "srv-1", name: "github", kind: "static", status: "injected" },
        { id: "srv-2", name: "linear", kind: "oauth", status: "injected" },
      ],
    },
    native: { entries: [], unreadable: [] },
    changedSinceOpen: false,
  });

  const view = mount(t, { compact: false });
  await view.render();
  await view.waitFor(() => view.hasText("~2"));

  // Narrow measured width (toolbar inline) stays compact chip
  await view.layoutWidth(82);
  assert.equal(Boolean(view.findByTestId("session-mcp-chip")), true);
  assert.equal(Boolean(view.findByTestId("session-mcp-sheet-row")), false);

  // Wide measured width (overflow sheet at 800px where compact=false) renders full-width row card
  await view.layoutWidth(460);
  assert.equal(Boolean(view.findByTestId("session-mcp-sheet-row")), true);
  assert.equal(Boolean(view.findByTestId("session-mcp-chip")), false);
  assert.equal(view.hasText("title"), true);
  assert.equal(view.hasText("sessionSheetEstimated count=2"), true);
});

test("two different composers without tags write distinct tags and resolve their own agents", async (t) => {
  const tagsA = [];
  const tagsB = [];
  const composerA = {
    context: "agent",
    agent: { provider: "claude", model: "opus", mode: null, thinking: null, options: {}, metadata: {} },
    setMetadata: t.mock.fn(async (patch) => { tagsA.push(patch.mcpSwitchboardTag); }),
  };
  const composerB = {
    context: "agent",
    agent: { provider: "claude", model: "opus", mode: null, thinking: null, options: {}, metadata: {} },
    setMetadata: t.mock.fn(async (patch) => { tagsB.push(patch.mcpSwitchboardTag); }),
  };
  state.rpcImpl = async ({ agentId }) => ({
    record: {
      provider: "claude",
      openedAt: 1700000000000,
      openReason: "create",
      entries: agentId === "agent-a"
        ? [{ id: "a", name: "mcp-a", kind: "static", status: "injected" }]
        : agentId === "agent-b"
          ? [
              { id: "b1", name: "mcp-b1", kind: "static", status: "injected" },
              { id: "b2", name: "mcp-b2", kind: "static", status: "injected" },
            ]
          : [],
    },
    preview: null,
    native: { entries: [], unreadable: [] },
    changedSinceOpen: false,
  });

  let rendered;
  const renderBoth = (cA, cB) => createElement("View", null,
    createElement(TestComposerContext.Provider, { value: cA },
      createElement(SessionMcpComposerItem, {
        key: "agent-a-pane",
        theme,
        host: { id: "host-1", label: "Local" },
        layout: { compact: false, platform: "web" },
        onOpenSettings: () => {},
      }),
    ),
    createElement(TestComposerContext.Provider, { value: cB },
      createElement(SessionMcpComposerItem, {
        key: "agent-b-pane",
        theme,
        host: { id: "host-1", label: "Local" },
        layout: { compact: false, platform: "web" },
        onOpenSettings: () => {},
      }),
    ),
  );

  await act(async () => { rendered = create(renderBoth(composerA, composerB)); });
  t.after(async () => { await act(async () => rendered?.unmount()); });

  assert.equal(composerA.setMetadata.mock.callCount(), 1);
  assert.equal(composerB.setMetadata.mock.callCount(), 1);
  assert.equal(tagsA.length, 1);
  assert.equal(tagsB.length, 1);
  assert.notEqual(tagsA[0], tagsB[0]);

  const snapA = { id: "agent-a", hostId: "host-1", provider: "claude", cwd: "/work/a", status: "idle", metadata: { mcpSwitchboardTag: tagsA[0] } };
  const snapB = { id: "agent-b", hostId: "host-1", provider: "claude", cwd: "/work/b", status: "idle", metadata: { mcpSwitchboardTag: tagsB[0] } };
  state.agents = [snapA, snapB];
  state.agentMap = new Map([["agent-a", snapA], ["agent-b", snapB]]);
  state.rpcCalls = [];

  await act(async () => { rendered.update(renderBoth(composerA, composerB)); });
  for (let attempt = 0; attempt < 40 && state.rpcCalls.length < 2; attempt++) {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
  }
  const resolvedIds = state.rpcCalls.map((call) => call.agentId).sort();
  assert.deepEqual(resolvedIds, ["agent-a", "agent-b"]);
});

test("two instances of the same composer converge on the winning metadata tag after concurrent writes", async (t) => {
  const writtenTags = [];
  const makeComposer = (metadata) => ({
    context: "agent",
    agent: { provider: "claude", model: "opus", mode: null, thinking: null, options: {}, metadata },
    setMetadata: async (patch) => { writtenTags.push(patch.mcpSwitchboardTag); },
  });
  state.rpcImpl = async () => ({
    record: {
      provider: "claude",
      openedAt: 1700000000000,
      openReason: "create",
      entries: [{ id: "srv-1", name: "github", kind: "static", status: "injected" }],
    },
    preview: null,
    native: { entries: [], unreadable: [] },
    changedSinceOpen: false,
  });

  let rendered;
  const renderPair = (metadata) => createElement("View", null,
    createElement(TestComposerContext.Provider, { value: makeComposer(metadata) },
      createElement(SessionMcpComposerItem, {
        key: "toolbar",
        theme,
        host: { id: "host-1", label: "Local" },
        layout: { compact: false, platform: "web" },
        onOpenSettings: () => {},
      }),
    ),
    createElement(TestComposerContext.Provider, { value: makeComposer(metadata) },
      createElement(SessionMcpComposerItem, {
        key: "sheet",
        theme,
        host: { id: "host-1", label: "Local" },
        layout: { compact: false, platform: "web" },
        onOpenSettings: () => {},
      }),
    ),
  );

  // Both instances mount concurrently before metadata propagates
  await act(async () => { rendered = create(renderPair({})); });
  t.after(async () => { await act(async () => rendered?.unmount()); });

  assert.equal(writtenTags.length, 2);
  const winningTag = writtenTags[1];
  assert.notEqual(writtenTags[0], winningTag);

  // Metadata settles to the last-written tag -> both instances converge on winningTag and resolve agent-1
  const snapshot = {
    id: "agent-1",
    hostId: "host-1",
    provider: "claude",
    cwd: "/work/app",
    status: "idle",
    metadata: { mcpSwitchboardTag: winningTag },
  };
  state.agents = [snapshot];
  state.agentMap = new Map([["agent-1", snapshot]]);
  state.rpcCalls = [];

  await act(async () => { rendered.update(renderPair({ mcpSwitchboardTag: winningTag })); });
  for (let attempt = 0; attempt < 40 && state.rpcCalls.length < 2; attempt++) {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
  }
  assert.equal(writtenTags.length, 2);
  assert.equal(state.rpcCalls.length, 2);
  assert.equal(state.rpcCalls[0].agentId, "agent-1");
  assert.equal(state.rpcCalls[1].agentId, "agent-1");
});

test("index.client registers composer item, wires openSettings, and cleans up on dispose", async (t) => {
  setupRunningAgent();
  const removed = [];
  const openSettings = t.mock.fn();
  let registeredComposer;
  const cleanup = contributeClient({
    addSettingsScreen: () => () => removed.push("settings"),
    addCommandCenterItem: () => () => removed.push("command"),
    addComposerItem: (contribution) => {
      registeredComposer = contribution;
      return () => removed.push("composer");
    },
    openSettings,
  });

  assert.equal(registeredComposer?.id, "session-mcp");
  let rendered;
  await act(async () => {
    rendered = create(createElement(registeredComposer.Component, {
      theme,
      host: { id: "host-1", label: "Local" },
      layout: { compact: false, platform: "web" },
    }));
  });
  t.after(async () => {
    await act(async () => rendered?.unmount());
  });

  const chip = rendered.root.findAll((node) => node.props?.testID === "session-mcp-chip")[0];
  await act(async () => { chip.props.onPress(); });
  const settingsBtn = rendered.root.findAll((node) => node.props?.testID === "session-mcp-open-settings")[0];
  await act(async () => { settingsBtn.props.onPress(); });
  assert.equal(openSettings.mock.callCount(), 1);
  assert.deepEqual(openSettings.mock.calls[0].arguments, ["switchboard"]);

  cleanup();
  assert.deepEqual(removed, ["composer", "command", "settings"]);
});

test("restarting the same session refetches once without polling on idle/running turns", async (t) => {
  setupRunningAgent({ status: "idle" });
  let phase = "before-restart";
  state.rpcImpl = async () => ({
    record: {
      provider: "claude",
      openedAt: 1700000000000,
      openReason: phase === "before-restart" ? "create" : "refresh",
      entries: phase === "before-restart"
        ? [{ id: "srv-1", name: "github", kind: "static", status: "injected" }]
        : [
            { id: "srv-1", name: "github", kind: "static", status: "injected" },
            { id: "srv-2", name: "linear", kind: "oauth", status: "injected" },
          ],
    },
    preview: null,
    native: { entries: [], unreadable: [] },
    changedSinceOpen: phase === "before-restart",
  });

  const view = mount(t);
  await view.render();
  await view.waitFor(() => view.hasText("1"));
  assert.equal(state.rpcCalls.length, 1);
  assert.equal(Boolean(view.findByTestId("session-mcp-chip-dot-warning")), true);

  setupRunningAgent({ status: "running" });
  await view.render();
  setupRunningAgent({ status: "idle" });
  await view.render();
  assert.equal(state.rpcCalls.length, 1);

  setupRunningAgent({ status: "initializing" });
  await view.render();
  assert.equal(state.rpcCalls.length, 1);

  phase = "after-restart";
  setupRunningAgent({ status: "idle" });
  await view.render();
  await view.waitFor(() => view.hasText("2"));
  assert.equal(state.rpcCalls.length, 2);
  assert.equal(Boolean(view.findByTestId("session-mcp-chip-dot-warning")), false);

  setupRunningAgent({ status: "closed" });
  await view.render();
  assert.equal(state.rpcCalls.length, 2);
  setupRunningAgent({ status: "idle" });
  await view.render();
  await view.waitFor(() => state.rpcCalls.length === 3);
});
