import assert from "node:assert/strict";
import { beforeEach, mock, test } from "node:test";
import { act, createContext, createElement, useContext, useEffect, useLayoutEffect, useState } from "react";
import { create } from "react-test-renderer";
import { baseRequest } from "../server/fixtures/oauth-runtime.ts";
import { oauthHome } from "../server/fixtures/oauth.ts";
import { startPlugin } from "../server/fixtures/plugin.ts";
import { sessionMcpRpc } from "../shared/session-mcp-contracts.ts";
import { MockTextInput } from "./helpers/text-input.mjs";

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
    toasts: [],
    delayModalUnmount: false,
    pendingModalCloses: [],
    settings: { status: "loading", saving: false, saveError: null },
    rpcImpl: async () => ({
      record: null,
      preview: null,
      native: { entries: [], unreadable: [] },
      changedSinceOpen: false,
    }),
  };
});

const passthrough = ({ children }) => children;

function MockModal({ open, children, ...props }) {
  const [mounted, setMounted] = useState(open);
  useEffect(() => {
    if (open) {
      setMounted(true);
      return;
    }
    if (!state.delayModalUnmount) {
      setMounted(false);
      return;
    }
    const close = () => setMounted(false);
    state.pendingModalCloses.push(close);
    return () => {
      state.pendingModalCloses = state.pendingModalCloses.filter((fn) => fn !== close);
    };
  }, [open]);
  return mounted ? createElement("PaseoModal", { open, ...props }, children) : null;
}

async function flushModalCloses() {
  const callbacks = state.pendingModalCloses.splice(0);
  await act(async () => {
    for (const close of callbacks) close();
  });
}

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
    useSettings: () => state.settings,
    useSubscription: () => ({ status: "live" }),
    usePaseo: () => ({ providers: { listAvailable: async () => ({ providers: [] }) } }),
    useTranslation: () => ({
      t: (key, params) => {
        if (state.formatLocale) {
          const template = messages.resources[state.formatLocale]?.[key] ?? key;
          if (!params) return template;
          return template.replace(/\{\{(\w+)\}\}/g, (_, name) => String(params[name] ?? ""));
        }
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
      MockModal,
      { Content: passthrough },
    ),
    TextInput: MockTextInput,
    SettingsCard: passthrough,
    SettingsSection: passthrough,
    SettingsSelect: "SettingsSelect",
    SettingsSwitch: "SettingsSwitch",
    copyText: async () => {},
    useToast: () => ({ show: (msg) => { state.toasts.push(msg); } }),
  },
});

mock.module("react-native", {
  namedExports: {
    Image: "Image",
    View: "View",
    Text: "Text",
    Pressable: "Pressable",
    ActivityIndicator: "ActivityIndicator",
    Platform: { OS: "web" },
    useWindowDimensions: () => ({ width: 1200, height: 800 }),
  },
});

const { SessionMcpComposerItem } = await import("../client/session-mcp.tsx");
const { SessionMcpPopover } = await import("../client/session-mcp-popover.tsx");
const { messages } = await import("../client/messages.ts");
const { COMPOSIO_SERVER_ID } = await import("../shared/session-mcp-contracts.ts");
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
  let onLayoutCommit = null;
  const openSettings = t.mock.fn(onOpenSettings);
  function LayoutCommitProbe() {
    useLayoutEffect(() => {
      const fn = onLayoutCommit;
      onLayoutCommit = null;
      fn?.();
    });
    return null;
  }
  const tree = () => createElement("View", null,
    createElement(SessionMcpComposerItem, {
      theme,
      host: { id: "host-1", label: "Local" },
      layout: { compact, platform: compact ? "ios" : "web" },
      onOpenSettings: openSettings,
    }),
    createElement(LayoutCommitProbe),
  );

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
  const findByTestId = (testID) => rendered.root.findAll((node) => typeof node.type === "string" && node.props?.testID === testID)[0];
  const findModal = () => rendered.root.findAllByType("PaseoModal")[0];
  const modalCount = () => rendered.root.findAllByType("PaseoModal").length;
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

  const renderBeforeEffects = async (fn) => {
    onLayoutCommit = fn;
    await render();
  };

  return { render, renderBeforeEffects, allTexts, hasText, findByTestId, findModal, modalCount, press, layoutWidth, waitFor, openSettings };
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
        { id: COMPOSIO_SERVER_ID, name: "composio", kind: "composio", status: "injected" },
      ],
    },
    preview: {
      provider: "claude",
      entries: [
        { id: "srv-1", name: "github", kind: "static", status: "injected" },
        { id: "srv-2", name: "linear", kind: "oauth", status: "injected" },
        { id: COMPOSIO_SERVER_ID, name: "composio", kind: "composio", status: "injected" },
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
        { id: COMPOSIO_SERVER_ID, name: "composio", kind: "composio", status: "skipped", reason: "composioUnavailable" },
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
  state.settings = makeReadySettings(t, {
    servers: [{ id: "srv-1", name: "github", enabled: true, config: { type: "stdio", command: "npx" } }],
  });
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
  await view.waitFor(() => view.hasText("sessionSourcePreview"));
  assert.equal(view.hasText("sessionSubtitleDraft provider=claude"), true);
  assert.equal(Boolean(view.findByTestId("session-mcp-switch-srv-1")), true);
  assert.equal(view.findByTestId("session-mcp-switch-srv-1")?.props.accessibilityState?.checked, true);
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

  // Direct order check on SessionMcpPopover: onClose must run first, and onOpenSettings only after modal content unmounts
  const order = [];
  let popover;
  const renderPopover = (open) => createElement(SessionMcpPopover, {
    theme,
    compact: false,
    open,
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
  });
  await act(async () => {
    popover = create(renderPopover(true));
  });
  t.after(async () => { await act(async () => popover?.unmount()); });
  const settingsBtn = popover.root.findAll((node) => node.props?.testID === "session-mcp-open-settings")[0];
  await act(async () => { settingsBtn.props.onPress(); });
  // Still open -> onOpenSettings must NOT have fired yet
  assert.deepEqual(order, ["onClose"]);
  // Once open becomes false and modal unmounts its content -> onOpenSettings fires
  await act(async () => { popover.update(renderPopover(false)); });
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

function makeReadySettings(t, {
  servers = [],
  providers = ["claude", "codex"],
  composio,
  profiles = [],
  providerProfileDefaults = {},
  revision = "rev-1",
  saveImpl,
} = {}) {
  const save = t.mock.fn(saveImpl ?? (async () => true));
  const reload = t.mock.fn(async () => {});
  return {
    status: "ready",
    revision,
    values: {
      servers,
      providers,
      ...(composio ? { composio } : {}),
      profiles,
      providerProfileDefaults,
    },
    saving: false,
    saveError: null,
    save,
    reload,
  };
}

function makeDraftPreviewRpc(entries) {
  return async ({ disabled = [], provider = "claude" } = {}) => {
    const off = new Set(disabled);
    return {
      record: null,
      preview: {
        provider,
        entries: entries.map((entry) => {
          if (entry.fixedReason) {
            return { id: entry.id, name: entry.name, kind: entry.kind, status: "skipped", reason: entry.fixedReason };
          }
          if (off.has(entry.id)) {
            return { id: entry.id, name: entry.name, kind: entry.kind, status: "skipped", reason: "sessionDisabled" };
          }
          return { id: entry.id, name: entry.name, kind: entry.kind, status: "injected" };
        }),
      },
      native: { entries: [], unreadable: [] },
      changedSinceOpen: false,
    };
  };
}

test("draft toggle updates metadata with disabled array, passes disabled to RPC, keeps order, and leaves non-toggleable entries read-only", async (t) => {
  const metadataWrites = [];
  let metadata = { mcpSwitchboardTag: "draft-tag" };
  const setMetadata = t.mock.fn(async (patch) => {
    metadataWrites.push(patch);
    metadata = { ...metadata, ...patch };
    state.composer = { ...state.composer, agent: { ...state.composer.agent, metadata } };
  });
  state.composer = {
    context: "draft",
    agent: { provider: "claude", model: "opus", mode: null, thinking: null, options: {}, metadata },
    setMetadata,
  };
  state.settings = makeReadySettings(t, {
    servers: [
      { id: "srv-1", name: "github", enabled: true, config: { type: "stdio", command: "npx" } },
      { id: "srv-2", name: "linear", enabled: true, config: { type: "http", url: "https://linear.test/mcp" }, auth: "oauth" },
      { id: "srv-3", name: "notion", enabled: true, config: { type: "http", url: "https://notion.test/mcp" }, auth: "oauth" },
      { id: "srv-4", name: "jira", enabled: false, config: { type: "stdio", command: "npx" } },
      { id: "srv-5", name: "figma", enabled: true, config: { type: "http", url: "https://figma.test/mcp" }, auth: "oauth" },
    ],
  });
  state.rpcImpl = makeDraftPreviewRpc([
    { id: "srv-1", name: "github", kind: "static" },
    { id: "srv-2", name: "linear", kind: "oauth" },
    { id: "srv-3", name: "notion", kind: "oauth" },
    { id: "srv-4", name: "jira", kind: "static", fixedReason: "entryDisabled" },
    { id: "srv-5", name: "figma", kind: "oauth", fixedReason: "oauthUnavailable" },
  ]);

  const view = mount(t);
  await view.render();
  await view.waitFor(() => view.hasText("3"));

  await view.press("session-mcp-chip");
  await view.waitFor(() => Boolean(view.findByTestId("session-mcp-switch-srv-2")));
  assert.equal(Boolean(view.findByTestId("session-mcp-switch-srv-4")), false);
  // OAuth not signed in (globally enabled) is toggleable and keeps its skip reason while on
  assert.equal(Boolean(view.findByTestId("session-mcp-switch-srv-5")), true);
  assert.equal(view.findByTestId("session-mcp-switch-srv-5")?.props.accessibilityState?.checked, true);
  assert.equal(view.hasText("sessionSkipEntryDisabled"), true);
  assert.equal(view.hasText("sessionSkipOAuthUnavailable"), true);

  // Toggle linear OFF
  await view.press("session-mcp-switch-srv-2");
  await view.render();
  await view.waitFor(() => state.rpcCalls.some((call) => Array.isArray(call.disabled) && call.disabled.includes("srv-2")));

  assert.deepEqual(metadataWrites.at(-1), { mcpSwitchboardDisabled: ["srv-2"] });
  assert.equal(view.findByTestId("session-mcp-switch-srv-2")?.props.accessibilityState?.checked, false);
  assert.equal(view.hasText("sessionSkipSessionDisabled"), true);
  assert.equal(view.hasText("3/4"), true);

  // Toggleable rows stay in original order without jumping
  const texts = view.allTexts();
  assert.equal(texts.indexOf("github") < texts.indexOf("linear"), true);
  assert.equal(texts.indexOf("linear") < texts.indexOf("notion"), true);
  assert.equal(texts.indexOf("notion") < texts.indexOf("figma"), true);
  assert.equal(texts.indexOf("figma") < texts.indexOf("jira"), true);

  // Toggle linear back ON
  await view.press("session-mcp-switch-srv-2");
  await view.render();
  assert.deepEqual(metadataWrites.at(-1), { mcpSwitchboardDisabled: [] });
  assert.equal(view.findByTestId("session-mcp-switch-srv-2")?.props.accessibilityState?.checked, true);
  assert.equal(view.hasText("3"), true);
});

test("chip displays 3, 2/3, 0/3 in draft and sessionDisabled never shows amber warning dot", async (t) => {
  let metadata = { mcpSwitchboardTag: "draft-tag" };
  state.composer = {
    context: "draft",
    agent: { provider: "claude", model: "opus", mode: null, thinking: null, options: {}, metadata },
    setMetadata: async (patch) => {
      metadata = { ...metadata, ...patch };
      state.composer = { ...state.composer, agent: { ...state.composer.agent, metadata } };
    },
  };
  state.settings = makeReadySettings(t, {
    servers: [
      { id: "srv-1", name: "github", enabled: true, config: { type: "stdio", command: "npx" } },
      { id: "srv-2", name: "linear", enabled: true, config: { type: "stdio", command: "npx" } },
      { id: "srv-3", name: "notion", enabled: true, config: { type: "stdio", command: "npx" } },
    ],
  });
  state.rpcImpl = makeDraftPreviewRpc([
    { id: "srv-1", name: "github", kind: "static" },
    { id: "srv-2", name: "linear", kind: "static" },
    { id: "srv-3", name: "notion", kind: "static" },
  ]);

  const wide = mount(t, { compact: false });
  await wide.render();
  await wide.waitFor(() => wide.hasText("3"));
  assert.equal(Boolean(wide.findByTestId("session-mcp-chip-dot-warning")), false);

  await wide.press("session-mcp-chip");
  await wide.waitFor(() => Boolean(wide.findByTestId("session-mcp-switch-srv-1")));

  // Turn 1 off -> 2/3, no amber dot
  await wide.press("session-mcp-switch-srv-3");
  await wide.render();
  await wide.waitFor(() => wide.hasText("2/3"));
  assert.equal(Boolean(wide.findByTestId("session-mcp-chip-dot-warning")), false);

  // Turn remaining 2 off -> 0/3, no amber dot
  await wide.press("session-mcp-switch-srv-1");
  await wide.render();
  await wide.press("session-mcp-switch-srv-2");
  await wide.render();
  await wide.waitFor(() => wide.hasText("0/3"));
  assert.equal(Boolean(wide.findByTestId("session-mcp-chip-dot-warning")), false);

  // Compact sheet row shows All off for 0/3 and partial text for 2/3
  const compact = mount(t, { compact: true });
  await compact.render();
  await compact.waitFor(() => compact.hasText("sessionSheetDraftAllOff"));
  assert.equal(Boolean(compact.findByTestId("session-mcp-chip-dot-warning")), false);

  await wide.press("session-mcp-switch-srv-1");
  await wide.render();
  await wide.press("session-mcp-switch-srv-2");
  await wide.render();
  await compact.render();
  await compact.waitFor(() => compact.hasText("sessionSheetDraftPartial on=2 off=1"));
});

test("applying a profile ignores deleted server IDs, shows hint, and never writes settings", async (t) => {
  const metadataWrites = [];
  let metadata = { mcpSwitchboardTag: "draft-tag" };
  state.composer = {
    context: "draft",
    agent: { provider: "claude", model: "opus", mode: null, thinking: null, options: {}, metadata },
    setMetadata: async (patch) => {
      metadataWrites.push(patch);
      metadata = { ...metadata, ...patch };
      state.composer = { ...state.composer, agent: { ...state.composer.agent, metadata } };
    },
  };
  const readySettings = makeReadySettings(t, {
    servers: [
      { id: "srv-1", name: "github", enabled: true, config: { type: "stdio", command: "npx" } },
      { id: "srv-2", name: "linear", enabled: true, config: { type: "stdio", command: "npx" } },
    ],
    profiles: [
      { id: "prf-light", name: "Light", disabled: ["srv-2", "srv-deleted"] },
    ],
  });
  state.settings = readySettings;
  state.rpcImpl = makeDraftPreviewRpc([
    { id: "srv-1", name: "github", kind: "static" },
    { id: "srv-2", name: "linear", kind: "static" },
  ]);

  const view = mount(t);
  await view.render();
  await view.waitFor(() => view.hasText("2"));

  await view.press("session-mcp-chip");
  await view.waitFor(() => Boolean(view.findByTestId("session-mcp-profile-prf-light")));

  await view.press("session-mcp-profile-prf-light");
  await view.render();

  assert.deepEqual(metadataWrites.at(-1), { mcpSwitchboardDisabled: ["srv-2"] });
  assert.equal(readySettings.save.mock.callCount(), 0);
  assert.equal(view.hasText("sessionProfileMissingOne"), true);
  assert.equal(view.findByTestId("session-mcp-profile-prf-light")?.props.accessibilityState?.selected, true);
  // Save as profile is disabled while matching an existing profile
  assert.equal(view.findByTestId("session-mcp-save-profile-open")?.props.accessibilityState?.disabled, true);

  // Clicking All on clears disabled list
  await view.press("session-mcp-profile-all-on");
  await view.render();
  assert.deepEqual(metadataWrites.at(-1), { mcpSwitchboardDisabled: [] });
  assert.equal(view.findByTestId("session-mcp-profile-all-on")?.props.accessibilityState?.selected, true);
  assert.equal(view.findByTestId("session-mcp-save-profile-open")?.props.accessibilityState?.disabled, true);
});

test("save as profile validates empty/duplicate names, disables on matching combinations, and saves only profiles", async (t) => {
  let metadata = { mcpSwitchboardTag: "draft-tag" };
  state.composer = {
    context: "draft",
    agent: { provider: "claude", model: "opus", mode: null, thinking: null, options: {}, metadata },
    setMetadata: async (patch) => {
      metadata = { ...metadata, ...patch };
      state.composer = { ...state.composer, agent: { ...state.composer.agent, metadata } };
    },
  };
  const servers = [
    { id: "srv-1", name: "github", enabled: true, config: { type: "stdio", command: "npx" } },
    { id: "srv-2", name: "linear", enabled: true, config: { type: "stdio", command: "npx" } },
    { id: "srv-3", name: "notion", enabled: true, config: { type: "stdio", command: "npx" } },
  ];
  const composio = { name: "composio", enabled: true };
  const readySettings = makeReadySettings(t, {
    revision: "rev-9",
    servers,
    providers: ["claude"],
    composio,
    profiles: [{ id: "prf-existing", name: "Coding", disabled: ["srv-3"] }],
  });
  state.settings = readySettings;
  state.rpcImpl = makeDraftPreviewRpc([
    { id: "srv-1", name: "github", kind: "static" },
    { id: "srv-2", name: "linear", kind: "static" },
    { id: "srv-3", name: "notion", kind: "static" },
  ]);

  const view = mount(t);
  await view.render();
  await view.waitFor(() => view.hasText("3"));

  await view.press("session-mcp-chip");
  await view.waitFor(() => Boolean(view.findByTestId("session-mcp-save-profile-open")));

  // All on -> Save as profile disabled
  assert.equal(view.findByTestId("session-mcp-save-profile-open")?.props.accessibilityState?.disabled, true);

  // Match existing profile Coding (disable srv-3) -> still disabled
  await view.press("session-mcp-switch-srv-3");
  await view.render();
  assert.equal(view.findByTestId("session-mcp-save-profile-open")?.props.accessibilityState?.disabled, true);

  // Custom combination (disable srv-2 too) -> Save as profile enabled
  await view.press("session-mcp-switch-srv-2");
  await view.render();
  assert.equal(view.findByTestId("session-mcp-save-profile-open")?.props.accessibilityState?.disabled, false);

  await view.press("session-mcp-save-profile-open");
  await view.waitFor(() => Boolean(view.findByTestId("session-mcp-profile-name-input")));
  assert.equal(view.findByTestId("session-mcp-profile-name-input")?.props.value, undefined);
  assert.equal(view.findByTestId("session-mcp-profile-name-input")?.props.defaultValue, "");

  // Empty name blocked
  await view.press("session-mcp-profile-save-submit");
  assert.equal(view.hasText("profileNameEmpty"), true);
  assert.equal(readySettings.save.mock.callCount(), 0);

  // Case-insensitive duplicate blocked
  await act(async () => { view.findByTestId("session-mcp-profile-name-input").props.onChangeText("  coding  "); });
  await view.press("session-mcp-profile-save-submit");
  assert.equal(view.hasText("profileNameDuplicate"), true);
  assert.equal(readySettings.save.mock.callCount(), 0);

  // Over 40 characters blocked
  await act(async () => { view.findByTestId("session-mcp-profile-name-input").props.onChangeText("a".repeat(41)); });
  await view.press("session-mcp-profile-save-submit");
  assert.equal(view.hasText("profileNameTooLong"), true);
  assert.equal(readySettings.save.mock.callCount(), 0);

  // Valid name saves ONLY profiles while keeping servers, providers, composio intact
  await act(async () => { view.findByTestId("session-mcp-profile-name-input").props.onChangeText("  Backend  "); });
  assert.equal(view.findByTestId("session-mcp-profile-name-input")?.props.defaultValue, "");
  assert.equal(view.findByTestId("session-mcp-profile-name-input")?.props.displayedText, "  Backend  ");
  await view.press("session-mcp-profile-save-submit");
  assert.equal(Boolean(view.findByTestId("session-mcp-profile-name-input")), false);
  assert.equal(readySettings.save.mock.callCount(), 1);
  const [savedValues, savedRevision] = readySettings.save.mock.calls[0].arguments;
  assert.equal(savedRevision, "rev-9");
  assert.deepEqual(savedValues.servers, servers);
  assert.deepEqual(savedValues.providers, ["claude"]);
  assert.deepEqual(savedValues.composio, composio);
  assert.equal(savedValues.profiles.length, 2);
  assert.equal(savedValues.profiles[0].id, "prf-existing");
  assert.equal(savedValues.profiles[1].name, "Backend");
  assert.equal(/^[A-Za-z0-9_-]+$/.test(savedValues.profiles[1].id), true);
  assert.deepEqual(savedValues.profiles[1].disabled.sort(), ["srv-2", "srv-3"]);
  assert.equal(state.toasts.includes("sessionProfileSaved"), true);
});

test("running session is strictly read-only, shows sessionDisabled without amber dot, and passes disabled to RPC", async (t) => {
  setupRunningAgent();
  state.composer = {
    ...state.composer,
    agent: {
      ...state.composer.agent,
      metadata: { mcpSwitchboardTag: "existing-tag", mcpSwitchboardDisabled: ["srv-2"] },
    },
  };
  state.rpcImpl = async () => ({
    record: {
      provider: "claude",
      openedAt: 1700000000000,
      openReason: "create",
      entries: [
        { id: "srv-1", name: "github", kind: "static", status: "injected" },
        { id: "srv-2", name: "linear", kind: "oauth", status: "skipped", reason: "sessionDisabled" },
      ],
    },
    preview: null,
    native: { entries: [], unreadable: [] },
    changedSinceOpen: false,
  });

  const view = mount(t);
  await view.render();
  await view.waitFor(() => view.hasText("1"));

  assert.deepEqual(state.rpcCalls[0], {
    agentId: "agent-1",
    provider: "claude",
    cwd: "/work/app",
    disabled: ["srv-2"],
  });
  assert.equal(Boolean(view.findByTestId("session-mcp-chip-dot-warning")), false);

  await view.press("session-mcp-chip");
  await view.waitFor(() => view.hasText("sessionSkipSessionDisabled"));
  assert.equal(Boolean(view.findByTestId("session-mcp-profile-bar")), false);
  assert.equal(Boolean(view.findByTestId("session-mcp-switch-srv-1")), false);
  assert.equal(Boolean(view.findByTestId("session-mcp-switch-srv-2")), false);
});

test("rejected setMetadata in locked new-workspace rolls back switch and shows locked warning banner", async (t) => {
  const setMetadata = t.mock.fn(async () => { throw new Error("workspace locked"); });
  state.composer = {
    context: "new-workspace",
    agent: { provider: "claude", model: "opus", mode: null, thinking: null, options: {}, metadata: { mcpSwitchboardTag: "nw-tag" } },
    setMetadata,
  };
  state.settings = makeReadySettings(t, {
    servers: [
      { id: "srv-1", name: "github", enabled: true, config: { type: "stdio", command: "npx" } },
      { id: "srv-2", name: "linear", enabled: true, config: { type: "stdio", command: "npx" } },
    ],
    profiles: [{ id: "prf-1", name: "Coding", disabled: ["srv-2"] }],
  });
  state.rpcImpl = makeDraftPreviewRpc([
    { id: "srv-1", name: "github", kind: "static" },
    { id: "srv-2", name: "linear", kind: "static" },
  ]);

  const view = mount(t);
  await view.render();
  await view.waitFor(() => view.hasText("2"));

  await view.press("session-mcp-chip");
  await view.waitFor(() => Boolean(view.findByTestId("session-mcp-switch-srv-2")));

  await view.press("session-mcp-switch-srv-2");
  await view.waitFor(() => view.hasText("sessionBannerLocked"));

  // Rolled back to checked=true and locked
  assert.equal(view.findByTestId("session-mcp-switch-srv-2")?.props.accessibilityState?.checked, true);
  assert.equal(view.findByTestId("session-mcp-switch-srv-2")?.props.accessibilityState?.disabled, true);
  assert.equal(view.findByTestId("session-mcp-profile-prf-1")?.props.accessibilityState?.disabled, true);
  assert.equal(view.hasText("2"), true);
});

test("two mounted instances of the same draft composer stay in sync via metadata", async (t) => {
  let sharedMetadata = { mcpSwitchboardTag: "shared-draft" };
  const makeComposer = () => ({
    context: "draft",
    agent: { provider: "claude", model: "opus", mode: null, thinking: null, options: {}, metadata: sharedMetadata },
    setMetadata: async (patch) => {
      sharedMetadata = { ...sharedMetadata, ...patch };
    },
  });
  state.settings = makeReadySettings(t, {
    servers: [
      { id: "srv-1", name: "github", enabled: true, config: { type: "stdio", command: "npx" } },
      { id: "srv-2", name: "linear", enabled: true, config: { type: "stdio", command: "npx" } },
      { id: "srv-3", name: "notion", enabled: true, config: { type: "stdio", command: "npx" } },
    ],
  });
  state.rpcImpl = makeDraftPreviewRpc([
    { id: "srv-1", name: "github", kind: "static" },
    { id: "srv-2", name: "linear", kind: "static" },
    { id: "srv-3", name: "notion", kind: "static" },
  ]);

  let rendered;
  const renderPair = () => createElement("View", null,
    createElement(TestComposerContext.Provider, { value: makeComposer() },
      createElement(SessionMcpComposerItem, {
        key: "toolbar-instance",
        theme,
        host: { id: "host-1", label: "Local" },
        layout: { compact: false, platform: "web" },
        onOpenSettings: () => {},
      }),
    ),
    createElement(TestComposerContext.Provider, { value: makeComposer() },
      createElement(SessionMcpComposerItem, {
        key: "sheet-instance",
        theme,
        host: { id: "host-1", label: "Local" },
        layout: { compact: true, platform: "ios" },
        onOpenSettings: () => {},
      }),
    ),
  );

  await act(async () => { rendered = create(renderPair()); });
  t.after(async () => { await act(async () => rendered?.unmount()); });

  const textsOf = () => rendered.root.findAllByType("Text").map((n) => Array.isArray(n.props.children) ? n.props.children.join("") : String(n.props.children ?? ""));
  for (let attempt = 0; attempt < 40 && !textsOf().includes("3"); attempt++) {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
  }
  assert.equal(textsOf().includes("3"), true);
  assert.equal(textsOf().includes("sessionCountWillInject count=3"), true);

  // Open toolbar instance and turn off srv-3
  const chip = rendered.root.findAll((node) => node.props?.testID === "session-mcp-chip")[0];
  await act(async () => { chip.props.onPress(); });
  const sw = rendered.root.findAll((node) => node.props?.testID === "session-mcp-switch-srv-3")[0];
  await act(async () => { sw.props.onPress(); });

  // Propagate updated shared metadata to both instances
  await act(async () => { rendered.update(renderPair()); });
  for (let attempt = 0; attempt < 40 && !textsOf().includes("sessionSheetDraftPartial on=2 off=1"); attempt++) {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
  }
  assert.equal(textsOf().includes("2/3"), true);
  assert.equal(textsOf().includes("sessionSheetDraftPartial on=2 off=1"), true);
  assert.deepEqual(sharedMetadata.mcpSwitchboardDisabled, ["srv-3"]);
});

test("botSession renders muted dash chip, dedicated sheet label, and bot notice without estimated banner, switches, or profiles while keeping native config", async (t) => {
  setupRunningAgent({ provider: "codex" });
  state.settings = makeReadySettings(t, {
    servers: [
      { id: "srv-1", name: "github", enabled: true, config: { type: "stdio", command: "npx" } },
    ],
    profiles: [{ id: "prf-1", name: "Coding", disabled: ["srv-1"] }],
  });
  state.rpcImpl = async () => ({
    record: null,
    preview: {
      provider: "codex",
      entries: [],
      reason: "botSession",
    },
    native: {
      entries: [{ name: "playwright", sources: ["~/.codex/config.toml"], conflict: false }],
      unreadable: [],
    },
    changedSinceOpen: false,
  });

  const wide = mount(t, { compact: false });
  await wide.render();
  await wide.waitFor(() => wide.hasText("–"));
  assert.equal(wide.hasText("~0"), false);
  assert.equal(Boolean(wide.findByTestId("session-mcp-chip-dot-warning")), false);
  assert.equal(Boolean(wide.findByTestId("session-mcp-chip-dot-danger")), false);
  assert.equal(wide.findByTestId("session-mcp-chip")?.props.accessibilityLabel, "composerChipA11yBotSession");
  assert.equal(wide.findByTestId("session-mcp-chip")?.props.style({ pressed: false }).opacity, 0.65);

  await wide.press("session-mcp-chip");
  await wide.waitFor(() => wide.hasText("sessionBannerBotSession"));
  assert.equal(wide.hasText("sessionSubtitleBotSession provider=codex"), true);
  assert.equal(wide.hasText("sessionBannerEstimated"), false);
  assert.equal(wide.hasText("sessionSourceEstimated"), false);
  assert.equal(wide.hasText("sessionGroupPlugin"), false);
  assert.equal(wide.hasText("sessionEmptyTitle"), false);
  assert.equal(Boolean(wide.findByTestId("session-mcp-profile-bar")), false);
  assert.equal(Boolean(wide.findByTestId("session-mcp-switch-srv-1")), false);
  assert.equal(wide.hasText("sessionGroupNative"), true);
  assert.equal(wide.hasText("playwright"), true);

  const compact = mount(t, { compact: true });
  await compact.render();
  await compact.waitFor(() => compact.hasText("sessionSheetBotSession"));
  assert.equal(Boolean(compact.findByTestId("session-mcp-sheet-row")), true);
  assert.equal(Boolean(compact.findByTestId("session-mcp-chip-dot-warning")), false);
  assert.equal(Boolean(compact.findByTestId("session-mcp-chip-dot-danger")), false);
});

test("regression: applying a profile and toggling another entry preserve disabled IDs of temporarily unavailable entries", async (t) => {
  const metadataWrites = [];
  let metadata = { mcpSwitchboardTag: "draft-tag" };
  state.composer = {
    context: "draft",
    agent: { provider: "claude", model: "opus", mode: null, thinking: null, options: {}, metadata },
    setMetadata: async (patch) => {
      metadataWrites.push(patch);
      metadata = { ...metadata, ...patch };
      state.composer = { ...state.composer, agent: { ...state.composer.agent, metadata } };
    },
  };
  state.settings = makeReadySettings(t, {
    servers: [
      { id: "srv-1", name: "github", enabled: true, config: { type: "stdio", command: "npx" } },
      { id: "srv-2", name: "linear", enabled: true, config: { type: "stdio", command: "npx" } },
      { id: "srv-oauth-off", name: "figma", enabled: true, config: { type: "http", url: "https://figma.test/mcp" }, auth: "oauth" },
    ],
    profiles: [
      { id: "prf-keep-oauth", name: "NoFigma", disabled: ["srv-oauth-off", "srv-deleted"] },
    ],
  });
  state.rpcImpl = async ({ disabled = [] } = {}) => {
    const off = new Set(disabled);
    return {
      record: null,
      preview: {
        provider: "claude",
        entries: [
          { id: "srv-1", name: "github", kind: "static", ...(off.has("srv-1") ? { status: "skipped", reason: "sessionDisabled" } : { status: "injected" }) },
          { id: "srv-2", name: "linear", kind: "static", ...(off.has("srv-2") ? { status: "skipped", reason: "sessionDisabled" } : { status: "injected" }) },
          // Even when OAuth is currently signed out (not toggleable before applying), applying the profile must keep srv-oauth-off in metadata.
          { id: "srv-oauth-off", name: "figma", kind: "oauth", status: "skipped", reason: "oauthUnavailable" },
        ],
      },
      native: { entries: [], unreadable: [] },
      changedSinceOpen: false,
    };
  };

  const view = mount(t);
  await view.render();
  await view.waitFor(() => view.hasText("2"));

  await view.press("session-mcp-chip");
  await view.waitFor(() => Boolean(view.findByTestId("session-mcp-profile-prf-keep-oauth")));

  // Apply profile: deleted ID dropped, temporarily unavailable OAuth ID preserved!
  await view.press("session-mcp-profile-prf-keep-oauth");
  await view.render();
  assert.deepEqual(metadataWrites.at(-1), { mcpSwitchboardDisabled: ["srv-oauth-off"] });

  // Toggle an unrelated entry OFF: srv-oauth-off must still stay in metadata!
  await view.press("session-mcp-switch-srv-2");
  await view.render();
  assert.deepEqual([...metadataWrites.at(-1).mcpSwitchboardDisabled].sort(), ["srv-2", "srv-oauth-off"]);

  // Toggle srv-2 back ON: srv-oauth-off must STILL stay in metadata!
  await view.press("session-mcp-switch-srv-2");
  await view.render();
  assert.deepEqual(metadataWrites.at(-1), { mcpSwitchboardDisabled: ["srv-oauth-off"] });
});

test("regression: disabling 257+ entries and applying a 257-entry profile write the full disabled list to metadata", async (t) => {
  const existing256 = Array.from({ length: 256 }, (_, i) => `srv-old-${i}`);
  const metadataWrites = [];
  let metadata = { mcpSwitchboardTag: "draft-tag", mcpSwitchboardDisabled: existing256 };
  const setMetadata = t.mock.fn(async (patch) => {
    metadataWrites.push(patch);
    metadata = { ...metadata, ...patch };
    state.composer = { ...state.composer, agent: { ...state.composer.agent, metadata } };
  });
  state.composer = {
    context: "draft",
    agent: { provider: "claude", model: "opus", mode: null, thinking: null, options: {}, metadata },
    setMetadata,
  };
  const servers = [
    ...existing256.map((id) => ({ id, name: id, enabled: true, config: { type: "stdio", command: "npx" } })),
    { id: "srv-257", name: "extra-server", enabled: true, config: { type: "stdio", command: "npx" } },
  ];
  state.settings = makeReadySettings(t, {
    servers,
    profiles: [
      { id: "prf-257", name: "LargeSet", disabled: [...existing256, "srv-257"] },
    ],
  });
  state.rpcImpl = makeDraftPreviewRpc([
    { id: "srv-257", name: "extra-server", kind: "static" },
  ]);

  const view = mount(t);
  await view.render();
  await view.waitFor(() => view.hasText("1/257"));

  await view.press("session-mcp-chip");
  await view.waitFor(() => Boolean(view.findByTestId("session-mcp-switch-srv-257")));

  // Turning off the 257th entry writes all 257 IDs without error banner
  await view.press("session-mcp-switch-srv-257");
  await view.render();
  assert.equal(setMetadata.mock.callCount(), 1);
  assert.equal(metadata.mcpSwitchboardDisabled.length, 257);
  assert.deepEqual(metadata.mcpSwitchboardDisabled, [...existing256, "srv-257"]);
  assert.equal(view.hasText("sessionBannerLocked"), false);
  assert.equal(view.findByTestId("session-mcp-switch-srv-257")?.props.accessibilityState?.checked, false);

  // Applying a profile with 257 entries also writes the full list
  await view.press("session-mcp-profile-all-on");
  await view.render();
  assert.deepEqual(metadata.mcpSwitchboardDisabled, []);
  await view.press("session-mcp-profile-prf-257");
  await view.render();
  assert.equal(metadata.mcpSwitchboardDisabled.length, 257);
  assert.deepEqual(metadata.mcpSwitchboardDisabled, [...existing256, "srv-257"]);
});

test("regression: running agent without resolved agentId does not send preview RPC or show estimated count", async (t) => {
  // Case 1: mounted in agent context while useAgents has not matched yet
  state.composer = {
    context: "agent",
    agent: { provider: "codex", model: "gpt-5", mode: null, thinking: null, options: {}, metadata: {} },
    setMetadata: async () => {},
  };
  state.agents = [];
  state.agentMap = new Map();
  state.rpcImpl = async () => ({
    record: null,
    preview: {
      provider: "codex",
      entries: [
        { id: "srv-1", name: "github", kind: "static", status: "injected" },
        { id: "srv-2", name: "linear", kind: "static", status: "injected" },
      ],
    },
    native: { entries: [], unreadable: [] },
    changedSinceOpen: false,
  });

  const pendingView = mount(t);
  await pendingView.render();
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });

  assert.equal(state.rpcCalls.length, 0);
  assert.equal(pendingView.hasText("···"), true);
  assert.equal(pendingView.hasText("~2"), false);

  await pendingView.press("session-mcp-chip");
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
  assert.equal(state.rpcCalls.length, 0);
  assert.equal(pendingView.hasText("sessionLoading"), true);
  assert.equal(pendingView.hasText("sessionBannerEstimated"), false);

  // Case 2: tag write rejected in agent context -> does not send preview RPC, shows error instead of estimated
  state.composer = {
    context: "agent",
    agent: { provider: "codex", model: "gpt-5", mode: null, thinking: null, options: {}, metadata: {} },
    setMetadata: async () => { throw new Error("locked"); },
  };
  const rejectedView = mount(t);
  await rejectedView.render();
  await rejectedView.waitFor(() => rejectedView.hasText("!"));
  assert.equal(state.rpcCalls.length, 0);
  assert.equal(rejectedView.hasText("~2"), false);

  await rejectedView.press("session-mcp-chip");
  await rejectedView.waitFor(() => rejectedView.hasText("sessionLoadError"));
  assert.equal(rejectedView.hasText("sessionBannerEstimated"), false);
});

test("draft update profile appears only after applying a profile and changing switches, hides after All on, preserves non-toggleable entries, cleans deleted IDs, and uses inline confirmation", async (t) => {
  const metadataWrites = [];
  let metadata = { mcpSwitchboardTag: "draft-tag" };
  state.composer = {
    context: "draft",
    agent: { provider: "claude", model: "opus", mode: null, thinking: null, options: {}, metadata },
    setMetadata: async (patch) => {
      metadataWrites.push(patch);
      metadata = { ...metadata, ...patch };
      state.composer = { ...state.composer, agent: { ...state.composer.agent, metadata } };
    },
  };
  const servers = [
    { id: "srv-1", name: "github", enabled: true, config: { type: "stdio", command: "npx" } },
    { id: "srv-2", name: "linear", enabled: true, config: { type: "stdio", command: "npx" } },
    { id: "srv-global-off", name: "slack", enabled: false, config: { type: "stdio", command: "npx" } },
    { id: "srv-oauth-off", name: "figma", enabled: true, config: { type: "http", url: "https://figma.test/mcp" }, auth: "oauth" },
  ];
  const readySettings = makeReadySettings(t, {
    revision: "rev-10",
    servers,
    profiles: [
      { id: "prf-1", name: "Coding", disabled: ["srv-2", "srv-global-off", "srv-oauth-off", "srv-deleted"] },
    ],
  });
  state.settings = readySettings;
  state.rpcImpl = makeDraftPreviewRpc([
    { id: "srv-1", name: "github", kind: "static" },
    { id: "srv-2", name: "linear", kind: "static" },
    { id: "srv-global-off", name: "slack", kind: "static", fixedReason: "entryDisabled" },
    { id: "srv-oauth-off", name: "figma", kind: "oauth", fixedReason: "oauthUnavailable" },
  ]);

  const view = mount(t);
  await view.render();
  await view.waitFor(() => view.hasText("2"));

  await view.press("session-mcp-chip");
  await view.waitFor(() => Boolean(view.findByTestId("session-mcp-profile-prf-1")));

  // Initially no update button even if user toggles without having applied a profile
  assert.equal(Boolean(view.findByTestId("session-mcp-update-profile-open")), false);
  await view.press("session-mcp-switch-srv-1");
  await view.render();
  assert.equal(Boolean(view.findByTestId("session-mcp-update-profile-open")), false);

  // Apply Coding -> exact match, still no update button
  await view.press("session-mcp-profile-prf-1");
  await view.render();
  assert.equal(Boolean(view.findByTestId("session-mcp-update-profile-open")), false);

  // Toggle github OFF -> update button appears alongside Save as profile
  await view.press("session-mcp-switch-srv-1");
  await view.render();
  assert.equal(Boolean(view.findByTestId("session-mcp-update-profile-open")), true);
  assert.equal(Boolean(view.findByTestId("session-mcp-save-profile-open")), true);

  // Clicking All on clears applied source and hides update button
  await view.press("session-mcp-profile-all-on");
  await view.render();
  assert.equal(Boolean(view.findByTestId("session-mcp-update-profile-open")), false);

  // Re-apply Coding, toggle github OFF, open inline confirmation (single Modal only)
  await view.press("session-mcp-profile-prf-1");
  await view.render();
  await view.press("session-mcp-switch-srv-1");
  await view.render();
  await view.press("session-mcp-update-profile-open");
  assert.equal(Boolean(view.findByTestId("session-mcp-update-profile-confirm")), true);
  assert.equal(view.modalCount(), 1);
  assert.equal(view.hasText("sessionProfileUpdateCleanMissingOne"), true);

  // Confirm update -> preserves non-toggleable entries (srv-global-off & srv-oauth-off), applies toggleable switches (srv-1 & srv-2), drops srv-deleted
  await view.press("session-mcp-profile-update-submit");
  assert.equal(readySettings.save.mock.callCount(), 1);
  const [savedValues, savedRev] = readySettings.save.mock.calls[0].arguments;
  assert.equal(savedRev, "rev-10");
  assert.deepEqual(
    [...savedValues.profiles[0].disabled].sort(),
    ["srv-1", "srv-2", "srv-global-off", "srv-oauth-off"],
  );
  assert.equal(state.toasts.includes("profileUpdated name=Coding"), true);
  // No new metadata keys added
  for (const patch of metadataWrites) {
    assert.deepEqual(Object.keys(patch), ["mcpSwitchboardDisabled"]);
  }
});

test("draft update profile blocks concurrent modification or deletion without calling save", async (t) => {
  let metadata = { mcpSwitchboardTag: "draft-tag" };
  state.composer = {
    context: "draft",
    agent: { provider: "claude", model: "opus", mode: null, thinking: null, options: {}, metadata },
    setMetadata: async (patch) => {
      metadata = { ...metadata, ...patch };
      state.composer = { ...state.composer, agent: { ...state.composer.agent, metadata } };
    },
  };
  const servers = [
    { id: "srv-1", name: "github", enabled: true, config: { type: "stdio", command: "npx" } },
    { id: "srv-2", name: "linear", enabled: true, config: { type: "stdio", command: "npx" } },
  ];
  const initialSettings = makeReadySettings(t, {
    revision: "rev-1",
    servers,
    profiles: [{ id: "prf-1", name: "Coding", disabled: ["srv-2"] }],
  });
  state.settings = initialSettings;
  state.rpcImpl = makeDraftPreviewRpc([
    { id: "srv-1", name: "github", kind: "static" },
    { id: "srv-2", name: "linear", kind: "static" },
  ]);

  const view = mount(t);
  await view.render();
  await view.waitFor(() => view.hasText("2"));

  await view.press("session-mcp-chip");
  await view.waitFor(() => Boolean(view.findByTestId("session-mcp-profile-prf-1")));
  await view.press("session-mcp-profile-prf-1");
  await view.render();
  await view.press("session-mcp-switch-srv-1");
  await view.render();
  await view.press("session-mcp-update-profile-open");
  assert.equal(Boolean(view.findByTestId("session-mcp-update-profile-confirm")), true);

  // Profile modified elsewhere before user clicks Confirm update
  const changedSettings = makeReadySettings(t, {
    revision: "rev-2",
    servers,
    profiles: [{ id: "prf-1", name: "CodingRenamed", disabled: ["srv-2"] }],
  });
  state.settings = changedSettings;
  await view.render();

  await view.press("session-mcp-profile-update-submit");
  assert.equal(initialSettings.save.mock.callCount(), 0);
  assert.equal(changedSettings.save.mock.callCount(), 0);
  assert.equal(view.hasText("sessionProfileUpdateConflict"), true);
  assert.equal(view.findByTestId("session-mcp-profile-update-submit")?.props.accessibilityState?.disabled, true);
});

test("session card search appears at 8+ plugin entries, keeps hidden states/counts, applies full-list actions, shows empty state, and clears on close", async (t) => {
  let metadata = { mcpSwitchboardTag: "draft-search-tag" };
  state.composer = {
    context: "draft",
    agent: { provider: "claude", model: "opus", mode: null, thinking: null, options: {}, metadata },
    setMetadata: async (patch) => {
      metadata = { ...metadata, ...patch };
      state.composer = { ...state.composer, agent: { ...state.composer.agent, metadata } };
    },
  };
  const makeList = (count) => Array.from({ length: count }, (_, idx) => ({
    id: `srv-${idx + 1}`,
    name: idx === 0 ? "Alpha-Git" : idx === 1 ? "Beta-Notion" : `tool-${idx + 1}`,
    kind: "static",
  }));

  // 7 entries -> no search input
  state.settings = makeReadySettings(t, {
    servers: makeList(7).map((s) => ({ id: s.id, name: s.name, enabled: true, config: { type: "stdio", command: "npx" } })),
  });
  state.rpcImpl = makeDraftPreviewRpc(makeList(7));

  const smallView = mount(t);
  await smallView.render();
  await smallView.waitFor(() => smallView.hasText("7"));
  await smallView.press("session-mcp-chip");
  await smallView.waitFor(() => Boolean(smallView.findByTestId("session-mcp-switch-srv-1")));
  assert.equal(Boolean(smallView.findByTestId("session-mcp-search")), false);

  // 8 entries -> search input shown
  const eight = makeList(8);
  const readySettings = makeReadySettings(t, {
    revision: "rev-8",
    servers: eight.map((s) => ({ id: s.id, name: s.name, enabled: true, config: { type: "stdio", command: "npx" } })),
    profiles: [{ id: "prf-1", name: "Base", disabled: ["srv-1"] }],
  });
  state.settings = readySettings;
  state.rpcImpl = makeDraftPreviewRpc(eight);

  const view = mount(t);
  await view.render();
  await view.waitFor(() => view.hasText("8"));
  await view.press("session-mcp-chip");
  await view.waitFor(() => Boolean(view.findByTestId("session-mcp-search")));

  // Apply Base (turns srv-1 off), then filter to "beta" (hides srv-1)
  await view.press("session-mcp-profile-prf-1");
  await view.render();
  await act(async () => { view.findByTestId("session-mcp-search").props.onChangeText("BETA"); });
  assert.equal(Boolean(view.findByTestId("session-mcp-switch-srv-1")), false);
  assert.equal(Boolean(view.findByTestId("session-mcp-switch-srv-2")), true);

  // Toggle Beta-Notion off while Alpha-Git is hidden -> count reflects full list (6/8)
  await view.press("session-mcp-switch-srv-2");
  await view.render();
  assert.equal(view.hasText("6/8"), true);
  assert.deepEqual([...metadata.mcpSwitchboardDisabled].sort(), ["srv-1", "srv-2"]);

  // Update Base while filtered -> writes full disabled list (both hidden srv-1 and visible srv-2)
  await view.press("session-mcp-update-profile-open");
  await view.press("session-mcp-profile-update-submit");
  assert.equal(readySettings.save.mock.callCount(), 1);
  assert.deepEqual([...readySettings.save.mock.calls[0].arguments[0].profiles[0].disabled].sort(), ["srv-1", "srv-2"]);

  // No matching servers shows empty message
  await act(async () => { view.findByTestId("session-mcp-search").props.onChangeText("no-match-xyz"); });
  assert.equal(view.hasText("noMatchingServers"), true);

  await view.press("session-mcp-search-clear");
  assert.equal(view.findByTestId("session-mcp-search")?.props.displayedText, "");
  assert.equal(view.hasText("noMatchingServers"), false);
  await act(async () => { view.findByTestId("session-mcp-search").props.onChangeText("no-match-xyz"); });

  // Clicking All on while filtered resets full list (including hidden entries)
  await view.press("session-mcp-profile-all-on");
  await view.render();
  assert.deepEqual(metadata.mcpSwitchboardDisabled, []);
  assert.equal(view.hasText("8"), true);

  // Closing and reopening clears search query
  await act(async () => { view.findModal().props.onOpenChange(false); });
  await view.press("session-mcp-chip");
  await view.waitFor(() => Boolean(view.findByTestId("session-mcp-search")));
  assert.equal(view.findByTestId("session-mcp-search")?.props.displayedText, "");
});

test("regression: reopening during the modal exit animation clears session MCP search text", async (t) => {
  state.delayModalUnmount = true;
  state.composer.context = "draft";
  const entries = Array.from({ length: 8 }, (_, i) => ({ id: `srv-${i + 1}`, name: `tool-${i + 1}`, kind: "static" }));
  state.settings = makeReadySettings(t, {
    servers: entries.map(({ id, name }) => ({ id, name, enabled: true, config: { type: "stdio", command: "npx" } })),
  });
  state.rpcImpl = makeDraftPreviewRpc(entries);

  const view = mount(t, { compact: true });
  await view.render();
  await view.waitFor(() => view.hasText("sessionCountWillInject count=8"));
  await view.press("session-mcp-sheet-row");
  const searchInput = () => view.findByTestId("session-mcp-search");
  await view.waitFor(() => Boolean(searchInput()));
  const input = searchInput();
  await act(async () => input.props.onChangeText("no-match-xyz"));
  assert.equal(searchInput() === input, true);
  assert.equal(searchInput()?.props.displayedText, "no-match-xyz");
  assert.equal(view.hasText("noMatchingServers"), true);

  await act(async () => view.findModal().props.onOpenChange(false));
  assert.equal(view.findModal()?.props.open, false);
  assert.equal(state.pendingModalCloses.length, 1);
  await view.press("session-mcp-sheet-row");
  assert.equal(view.findModal()?.props.open, true);
  assert.equal(searchInput()?.props.displayedText, "");
  assert.equal(Boolean(view.findByTestId("session-mcp-search-clear")), false);
  assert.equal(Boolean(view.findByTestId("session-mcp-switch-srv-1")), true);
});

test("regression: globally enabled oauthUnavailable entry stays toggleable in draft, keeps reason during optimistic toggle-on, and updates profile cleanly", async (t) => {
  let metadata = { mcpSwitchboardTag: "draft-oauth-toggle" };
  state.composer = {
    context: "draft",
    agent: { provider: "claude", model: "opus", mode: null, thinking: null, options: {}, metadata },
    setMetadata: async (patch) => {
      metadata = { ...metadata, ...patch };
      state.composer = { ...state.composer, agent: { ...state.composer.agent, metadata } };
    },
  };
  const servers = [
    { id: "srv-1", name: "github", enabled: true, config: { type: "stdio", command: "npx" } },
    { id: "srv-oauth", name: "figma", enabled: true, config: { type: "http", url: "https://figma.test/mcp" }, auth: "oauth" },
    { id: "srv-global-off", name: "slack", enabled: false, config: { type: "stdio", command: "npx" } },
  ];
  const readySettings = makeReadySettings(t, {
    revision: "rev-1",
    servers,
    profiles: [{ id: "prf-1", name: "NoFigma", disabled: ["srv-oauth", "srv-global-off"] }],
  });
  state.settings = readySettings;

  let holdNextRpc = false;
  let releaseRpc;
  state.rpcImpl = async ({ disabled = [] } = {}) => {
    const build = () => {
      const off = new Set(disabled);
      return {
        record: null,
        preview: {
          provider: "claude",
          entries: [
            { id: "srv-1", name: "github", kind: "static", ...(off.has("srv-1") ? { status: "skipped", reason: "sessionDisabled" } : { status: "injected" }) },
            { id: "srv-oauth", name: "figma", kind: "oauth", status: "skipped", reason: off.has("srv-oauth") ? "sessionDisabled" : "oauthUnavailable" },
            { id: "srv-global-off", name: "slack", kind: "static", status: "skipped", reason: "entryDisabled" },
          ],
        },
        native: { entries: [], unreadable: [] },
        changedSinceOpen: false,
      };
    };
    if (holdNextRpc) {
      holdNextRpc = false;
      return new Promise((resolve) => { releaseRpc = () => resolve(build()); });
    }
    return build();
  };

  const view = mount(t);
  await view.render();
  await view.waitFor(() => view.hasText("1"));

  await view.press("session-mcp-chip");
  await view.waitFor(() => Boolean(view.findByTestId("session-mcp-switch-srv-oauth")));
  assert.equal(view.findByTestId("session-mcp-switch-srv-oauth")?.props.accessibilityState?.checked, true);
  assert.equal(view.hasText("sessionSkipOAuthUnavailable"), true);
  assert.equal(Boolean(view.findByTestId("session-mcp-switch-srv-global-off")), false);

  // Apply profile (disables srv-oauth)
  await view.press("session-mcp-profile-prf-1");
  await view.render();
  await view.waitFor(() => view.hasText("sessionSkipSessionDisabled"));
  assert.equal(view.findByTestId("session-mcp-switch-srv-oauth")?.props.accessibilityState?.checked, false);

  // Toggle srv-oauth back ON while RPC is still in-flight: shows loading instead of stale/fabricated injected
  holdNextRpc = true;
  await view.press("session-mcp-switch-srv-oauth");
  await view.render();
  assert.equal(view.findByTestId("session-mcp-switch-srv-oauth")?.props.accessibilityState?.checked, true);
  assert.equal(view.hasText("sessionLoading"), true);
  assert.equal(view.hasText("sessionSkipOAuthUnavailable"), false);
  assert.equal(view.hasText("2"), false);

  await act(async () => releaseRpc());
  await view.render();
  assert.equal(view.hasText("sessionLoading"), false);
  assert.equal(view.hasText("sessionSkipOAuthUnavailable"), true);

  // Updating profile removes srv-oauth (now toggled ON) while preserving globally disabled srv-global-off
  await view.press("session-mcp-update-profile-open");
  await view.press("session-mcp-profile-update-submit");
  assert.equal(readySettings.save.mock.callCount(), 1);
  assert.deepEqual(readySettings.save.mock.calls[0].arguments[0].profiles[0].disabled, ["srv-global-off"]);
});

test("regression: server deleted while update confirmation is open is omitted when saving profile", async (t) => {
  let metadata = { mcpSwitchboardTag: "draft-del-confirm" };
  state.composer = {
    context: "draft",
    agent: { provider: "claude", model: "opus", mode: null, thinking: null, options: {}, metadata },
    setMetadata: async (patch) => {
      metadata = { ...metadata, ...patch };
      state.composer = { ...state.composer, agent: { ...state.composer.agent, metadata } };
    },
  };
  const srv1 = { id: "srv-1", name: "github", enabled: true, config: { type: "stdio", command: "npx" } };
  const srv2 = { id: "srv-2", name: "linear", enabled: true, config: { type: "stdio", command: "npx" } };
  const srv3 = { id: "srv-3", name: "notion", enabled: true, config: { type: "stdio", command: "npx" } };
  const profile = { id: "prf-1", name: "Coding", disabled: ["srv-2"] };
  state.settings = makeReadySettings(t, {
    revision: "rev-1",
    servers: [srv1, srv2, srv3],
    profiles: [profile],
  });
  state.rpcImpl = makeDraftPreviewRpc([
    { id: "srv-1", name: "github", kind: "static" },
    { id: "srv-2", name: "linear", kind: "static" },
    { id: "srv-3", name: "notion", kind: "static" },
  ]);

  const view = mount(t);
  await view.render();
  await view.waitFor(() => view.hasText("3"));

  await view.press("session-mcp-chip");
  await view.waitFor(() => Boolean(view.findByTestId("session-mcp-profile-prf-1")));
  await view.press("session-mcp-profile-prf-1");
  await view.render();
  await view.press("session-mcp-switch-srv-1");
  await view.render();
  await view.press("session-mcp-switch-srv-3");
  await view.render();
  await view.press("session-mcp-update-profile-open");
  assert.equal(Boolean(view.findByTestId("session-mcp-update-profile-confirm")), true);

  // While confirmation is open, srv-1 is deleted from settings (profile itself unchanged)
  const afterDelete = makeReadySettings(t, {
    revision: "rev-2",
    servers: [srv2, srv3],
    profiles: [profile],
  });
  state.settings = afterDelete;
  await view.render();

  await view.press("session-mcp-profile-update-submit");
  assert.equal(afterDelete.save.mock.callCount(), 1);
  assert.deepEqual([...afterDelete.save.mock.calls[0].arguments[0].profiles[0].disabled].sort(), ["srv-2", "srv-3"]);
});

test("regression: external edit to applied profile hides update button when draft is untouched and blocks submit if draft was edited", async (t) => {
  let metadata = { mcpSwitchboardTag: "draft-ext-edit" };
  state.composer = {
    context: "draft",
    agent: { provider: "claude", model: "opus", mode: null, thinking: null, options: {}, metadata },
    setMetadata: async (patch) => {
      metadata = { ...metadata, ...patch };
      state.composer = { ...state.composer, agent: { ...state.composer.agent, metadata } };
    },
  };
  const servers = [
    { id: "srv-1", name: "github", enabled: true, config: { type: "stdio", command: "npx" } },
    { id: "srv-2", name: "linear", enabled: true, config: { type: "stdio", command: "npx" } },
  ];
  state.settings = makeReadySettings(t, {
    revision: "rev-1",
    servers,
    profiles: [{ id: "prf-1", name: "Coding", disabled: ["srv-2"] }],
  });
  state.rpcImpl = makeDraftPreviewRpc([
    { id: "srv-1", name: "github", kind: "static" },
    { id: "srv-2", name: "linear", kind: "static" },
  ]);

  const view = mount(t);
  await view.render();
  await view.waitFor(() => view.hasText("2"));

  await view.press("session-mcp-chip");
  await view.waitFor(() => Boolean(view.findByTestId("session-mcp-profile-prf-1")));
  await view.press("session-mcp-profile-prf-1");
  await view.render();

  // Another client edits Coding while the draft switches remain untouched -> no Update button!
  const editedElsewhere = makeReadySettings(t, {
    revision: "rev-2",
    servers,
    profiles: [{ id: "prf-1", name: "Coding", disabled: ["srv-1"] }],
  });
  state.settings = editedElsewhere;
  await view.render();
  assert.equal(Boolean(view.findByTestId("session-mcp-update-profile-open")), false);

  // Now the user actually edits the draft (turns srv-1 off too) -> Update button appears, but submit is blocked as conflict
  await view.press("session-mcp-switch-srv-1");
  await view.render();
  assert.equal(Boolean(view.findByTestId("session-mcp-update-profile-open")), true);
  await view.press("session-mcp-update-profile-open");
  await view.press("session-mcp-profile-update-submit");
  assert.equal(editedElsewhere.save.mock.callCount(), 0);
  assert.equal(view.hasText("sessionProfileUpdateConflict"), true);
});

test("regression: switching from draft with loaded preview to agent context without agentId clears stale preview and shows loading", async (t) => {
  state.composer = {
    context: "draft",
    agent: { provider: "claude", model: "opus", mode: null, thinking: null, options: {}, metadata: { mcpSwitchboardTag: "tag-transition" } },
    setMetadata: async () => {},
  };
  state.rpcImpl = async () => ({
    record: null,
    preview: {
      provider: "claude",
      entries: [
        { id: "srv-1", name: "github", kind: "static", status: "injected" },
        { id: "srv-2", name: "linear", kind: "static", status: "injected" },
      ],
    },
    native: { entries: [], unreadable: [] },
    changedSinceOpen: false,
  });

  const view = mount(t);
  await view.render();
  await view.waitFor(() => view.hasText("2"));

  await view.press("session-mcp-chip");
  await view.waitFor(() => view.hasText("github"));

  // Transition to running agent context before agentId has been resolved
  state.composer = {
    context: "agent",
    agent: { provider: "claude", model: "opus", mode: null, thinking: null, options: {}, metadata: { mcpSwitchboardTag: "tag-transition" } },
    setMetadata: async () => {},
  };
  state.agents = [];
  state.agentMap = new Map();
  await view.render();

  assert.equal(view.hasText("···"), true);
  assert.equal(view.hasText("~2"), false);
  assert.equal(view.hasText("sessionLoading"), true);
  assert.equal(view.hasText("github"), false);
  assert.equal(view.hasText("sessionBannerEstimated"), false);
});

test("regression: one disabled static entry plus one enabled signed-out OAuth entry shows 1/2 and partial summary, never All off", async (t) => {
  let metadata = { mcpSwitchboardTag: "draft-switch-count", mcpSwitchboardDisabled: ["srv-1"] };
  state.composer = {
    context: "draft",
    agent: { provider: "claude", model: "opus", mode: null, thinking: null, options: {}, metadata },
    setMetadata: async (patch) => {
      metadata = { ...metadata, ...patch };
      state.composer = { ...state.composer, agent: { ...state.composer.agent, metadata } };
    },
  };
  state.settings = makeReadySettings(t, {
    servers: [
      { id: "srv-1", name: "github", enabled: true, config: { type: "stdio", command: "npx" } },
      { id: "srv-oauth", name: "figma", enabled: true, config: { type: "http", url: "https://figma.test/mcp" }, auth: "oauth" },
    ],
  });
  state.rpcImpl = async () => ({
    record: null,
    preview: {
      provider: "claude",
      entries: [
        { id: "srv-1", name: "github", kind: "static", status: "skipped", reason: "sessionDisabled" },
        { id: "srv-oauth", name: "figma", kind: "oauth", status: "skipped", reason: "oauthUnavailable" },
      ],
    },
    native: { entries: [], unreadable: [] },
    changedSinceOpen: false,
  });

  const wide = mount(t, { compact: false });
  await wide.render();
  await wide.waitFor(() => wide.hasText("1/2"));
  assert.equal(wide.hasText("0/2"), false);

  await wide.press("session-mcp-chip");
  await wide.waitFor(() => Boolean(wide.findByTestId("session-mcp-save-profile-open")));
  await wide.press("session-mcp-save-profile-open");
  assert.equal(wide.hasText("sessionProfileSaveSummary on=1 off=1"), true);
  assert.equal(wide.hasText("sessionProfileSaveSummaryAllOff off=1"), false);

  const compact = mount(t, { compact: true });
  await compact.render();
  await compact.waitFor(() => compact.hasText("sessionSheetDraftPartial on=1 off=1"));
  assert.equal(compact.hasText("sessionSheetDraftAllOff"), false);
});

test("regression: disabling current provider in settings immediately makes draft switches non-toggleable", async (t) => {
  const setMetadata = t.mock.fn(async () => {});
  state.composer = {
    context: "draft",
    agent: { provider: "claude", model: "opus", mode: null, thinking: null, options: {}, metadata: { mcpSwitchboardTag: "draft-prov" } },
    setMetadata,
  };
  const servers = [
    { id: "srv-1", name: "github", enabled: true, config: { type: "stdio", command: "npx" } },
  ];
  state.settings = makeReadySettings(t, {
    revision: "rev-1",
    providers: ["claude"],
    servers,
  });
  state.rpcImpl = makeDraftPreviewRpc([
    { id: "srv-1", name: "github", kind: "static" },
  ]);

  const view = mount(t);
  await view.render();
  await view.waitFor(() => view.hasText("1"));

  await view.press("session-mcp-chip");
  await view.waitFor(() => Boolean(view.findByTestId("session-mcp-switch-srv-1")));

  // Another client removes "claude" from settings.values.providers while preview is still stale
  state.settings = makeReadySettings(t, {
    revision: "rev-2",
    providers: ["codex"],
    servers,
  });
  await view.render();

  assert.equal(Boolean(view.findByTestId("session-mcp-switch-srv-1")), false);
  assert.equal(Boolean(view.findByTestId("session-mcp-profile-bar")), false);
  assert.equal(view.hasText("sessionBannerProviderOff provider=claude"), true);
  assert.equal(view.hasText("sessionSkipProviderDisabled"), true);
  assert.equal(view.allTexts().some((text) => text.includes("sessionCountWillInject")), false);
  assert.equal(view.hasText("sessionStatusWillInject"), false);
  assert.equal(view.hasText("0"), true);
  assert.equal(setMetadata.mock.callCount(), 0);
});

test("regression: draft renders preview read-only without switches or metadata writes while settings are not ready", async (t) => {
  const setMetadata = t.mock.fn(async () => {});
  state.composer = {
    context: "draft",
    agent: { provider: "claude", model: "opus", mode: null, thinking: null, options: {}, metadata: { mcpSwitchboardTag: "draft-not-ready" } },
    setMetadata,
  };
  state.settings = { status: "loading", saving: false, saveError: null };
  state.rpcImpl = async () => ({
    record: null,
    preview: {
      provider: "claude",
      entries: [
        { id: "srv-1", name: "github", kind: "static", status: "injected" },
      ],
    },
    native: { entries: [], unreadable: [] },
    changedSinceOpen: false,
  });

  const view = mount(t);
  await view.render();
  await view.waitFor(() => view.hasText("1"));

  await view.press("session-mcp-chip");
  await view.waitFor(() => view.hasText("github"));
  assert.equal(Boolean(view.findByTestId("session-mcp-switch-srv-1")), false);
  assert.equal(Boolean(view.findByTestId("session-mcp-profile-bar")), false);
  assert.equal(setMetadata.mock.callCount(), 0);
});

test("regression: rendered zh-CN and en switch-count copy describes switch state, not injection count", async (t) => {
  state.composer = {
    context: "draft",
    agent: {
      provider: "claude",
      model: "opus",
      mode: null,
      thinking: null,
      options: {},
      metadata: { mcpSwitchboardTag: "draft-copy", mcpSwitchboardDisabled: ["srv-1"] },
    },
    setMetadata: async () => {},
  };
  state.settings = makeReadySettings(t, {
    servers: [
      { id: "srv-1", name: "github", enabled: true, config: { type: "stdio", command: "npx" } },
      { id: "srv-oauth", name: "figma", enabled: true, config: { type: "http", url: "https://figma.test/mcp" }, auth: "oauth" },
    ],
  });
  state.rpcImpl = async () => ({
    record: null,
    preview: {
      provider: "claude",
      entries: [
        { id: "srv-1", name: "github", kind: "static", status: "skipped", reason: "sessionDisabled" },
        { id: "srv-oauth", name: "figma", kind: "oauth", status: "skipped", reason: "oauthUnavailable" },
      ],
    },
    native: { entries: [], unreadable: [] },
    changedSinceOpen: false,
  });

  // zh-CN rendered copy
  state.formatLocale = "zh-CN";
  const compactZh = mount(t, { compact: true });
  await compactZh.render();
  await compactZh.waitFor(() => compactZh.allTexts().some((text) => text.includes("已关 1 个")));
  assert.equal(compactZh.allTexts().some((text) => text.includes("将注入 1 个")), false);
  assert.equal(compactZh.hasText("开启 1 个 · 已关 1 个"), true);

  const wideZh = mount(t, { compact: false });
  await wideZh.render();
  await wideZh.waitFor(() => wideZh.hasText("1/2"));
  const chipLabelZh = wideZh.findByTestId("session-mcp-chip")?.props.accessibilityLabel ?? "";
  assert.equal(chipLabelZh.includes("将注入"), false);
  assert.equal(chipLabelZh.includes("开启 1 / 2 个"), true);

  // en rendered copy
  state.formatLocale = "en";
  const wideEn = mount(t, { compact: false });
  await wideEn.render();
  await wideEn.waitFor(() => wideEn.hasText("1/2"));
  const chipLabelEn = wideEn.findByTestId("session-mcp-chip")?.props.accessibilityLabel ?? "";
  assert.equal(chipLabelEn.includes("will be injected"), false);
  assert.equal(chipLabelEn.includes("1 of 2 switches on"), true);
});

test("regression: switching draft from enabled claude to disabled codex disables switches while stale preview is in-flight", async (t) => {
  const setMetadata = t.mock.fn(async () => {});
  state.composer = {
    context: "draft",
    agent: { provider: "claude", model: "opus", mode: null, thinking: null, options: {}, metadata: { mcpSwitchboardTag: "draft-switch-provider" } },
    setMetadata,
  };
  state.settings = makeReadySettings(t, {
    providers: ["claude"],
    servers: [
      { id: "srv-1", name: "github", enabled: true, config: { type: "stdio", command: "npx" } },
    ],
  });

  let releaseCodexRpc;
  state.rpcImpl = async ({ provider } = {}) => {
    if (provider === "codex") {
      return new Promise((resolve) => {
        releaseCodexRpc = () => resolve({
          record: null,
          preview: {
            provider: "codex",
            reason: "providerDisabled",
            entries: [{ id: "srv-1", name: "github", kind: "static", status: "skipped", reason: "providerDisabled" }],
          },
          native: { entries: [], unreadable: [] },
          changedSinceOpen: false,
        });
      });
    }
    return {
      record: null,
      preview: {
        provider: "claude",
        entries: [{ id: "srv-1", name: "github", kind: "static", status: "injected" }],
      },
      native: { entries: [], unreadable: [] },
      changedSinceOpen: false,
    };
  };

  const view = mount(t);
  await view.render();
  await view.waitFor(() => view.hasText("1"));

  // Switch draft composer provider to disabled "codex" while RPC is held in-flight
  state.composer = {
    ...state.composer,
    agent: { ...state.composer.agent, provider: "codex", model: "gpt-5" },
  };
  await view.render();
  await view.press("session-mcp-chip");

  assert.equal(Boolean(view.findByTestId("session-mcp-switch-srv-1")), false);
  assert.equal(Boolean(view.findByTestId("session-mcp-profile-bar")), false);
  assert.equal(view.hasText("sessionLoading"), true);
  assert.equal(view.hasText("sessionBannerProviderOff provider=codex"), false);
  assert.equal(setMetadata.mock.callCount(), 0);

  // Release RPC -> still cleanly renders providerDisabled for codex
  await act(async () => releaseCodexRpc());
  await view.render();
  assert.equal(Boolean(view.findByTestId("session-mcp-switch-srv-1")), false);
  assert.equal(view.hasText("sessionBannerProviderOff provider=codex"), true);
  assert.equal(view.hasText("sessionSkipProviderDisabled"), true);
});

test("regression: wide-screen Open settings waits until modal content unmounts before calling onOpenSettings", async (t) => {
  state.delayModalUnmount = true;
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

  const view = mount(t, { compact: false });
  await view.render();
  await view.waitFor(() => view.hasText("1"));

  await view.press("session-mcp-chip");
  await view.waitFor(() => Boolean(view.findModal()));
  assert.equal(view.findModal()?.props.open, true);

  // Clicking Open settings starts closing the modal, but MUST NOT call onOpenSettings while modal content is still mounted
  await view.press("session-mcp-open-settings");
  assert.equal(view.findModal()?.props.open, false);
  assert.equal(view.openSettings.mock.callCount(), 0);

  // Once the exit animation finishes and modal content actually unmounts, onOpenSettings fires
  await flushModalCloses();
  assert.equal(Boolean(view.findModal()), false);
  assert.equal(view.openSettings.mock.callCount(), 1);

  // Normal close via onOpenChange(false) does NOT trigger onOpenSettings on unmount
  await view.press("session-mcp-chip");
  await view.waitFor(() => Boolean(view.findModal()));
  await act(async () => { view.findModal().props.onOpenChange(false); });
  await flushModalCloses();
  assert.equal(Boolean(view.findModal()), false);
  assert.equal(view.openSettings.mock.callCount(), 1);
});

test("inSheet mode hides Open settings button and displays settings path hint instead", async (t) => {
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

  // Mobile compact sheet
  const compact = mount(t, { compact: true });
  await compact.render();
  await compact.waitFor(() => Boolean(compact.findByTestId("session-mcp-sheet-row")));
  await compact.press("session-mcp-sheet-row");
  await compact.waitFor(() => Boolean(compact.findModal()));
  assert.equal(Boolean(compact.findByTestId("session-mcp-open-settings")), false);
  assert.equal(Boolean(compact.findByTestId("session-mcp-settings-path-hint")), true);
  assert.equal(compact.hasText("sessionSettingsPathHint"), true);

  // Desktop ~800px overflow sheet (compact=false, measured width >= 200)
  const overflow = mount(t, { compact: false });
  await overflow.render();
  await overflow.waitFor(() => overflow.hasText("1"));
  await overflow.layoutWidth(460);
  await overflow.press("session-mcp-sheet-row");
  await overflow.waitFor(() => Boolean(overflow.findModal()));
  assert.equal(Boolean(overflow.findByTestId("session-mcp-open-settings")), false);
  assert.equal(Boolean(overflow.findByTestId("session-mcp-settings-path-hint")), true);
  assert.equal(overflow.hasText("sessionSettingsPathHint"), true);
});

test("session card SearchInput suppresses inner focus outline and highlights outer rounded border on focus", async (t) => {
  setupRunningAgent();
  const entries = Array.from({ length: 8 }, (_, idx) => ({
    id: `srv-${idx + 1}`,
    name: `server-${idx + 1}`,
    kind: "static",
    status: "injected",
  }));
  state.rpcImpl = async () => ({
    record: { provider: "claude", openedAt: 1700000000000, openReason: "create", entries },
    preview: null,
    native: { entries: [], unreadable: [] },
    changedSinceOpen: false,
  });

  const view = mount(t);
  await view.render();
  await view.waitFor(() => view.hasText("8"));
  await view.press("session-mcp-chip");
  await view.waitFor(() => Boolean(view.findByTestId("session-mcp-search")));

  const findSearchInput = () => view.findModal().findAllByType("TextInput").find((node) => node.props.testID === "session-mcp-search");
  const container = () => view.findByTestId("session-mcp-search-container");
  assert.equal(findSearchInput()?.props.style.outlineWidth, 0);
  assert.equal(findSearchInput()?.props.style.outlineColor, "transparent");
  assert.equal(container()?.props.style.borderColor, theme.colors.border);

  await act(async () => { findSearchInput().props.onFocus(); });
  assert.equal(container()?.props.style.borderColor, theme.colors.accent);

  await act(async () => { findSearchInput().props.onBlur(); });
  assert.equal(container()?.props.style.borderColor, theme.colors.border);
});

test("regression: settings changes prevent saving a stale draft Profile that becomes a duplicate or all-on", async (t) => {
  state.composer = {
    context: "draft",
    agent: {
      provider: "claude",
      model: "opus",
      mode: null,
      thinking: null,
      options: {},
      metadata: { mcpSwitchboardTag: "draft-save-race", mcpSwitchboardDisabled: ["srv-1"] },
    },
    setMetadata: async () => {},
  };
  const servers = [
    { id: "srv-1", name: "github", enabled: true, config: { type: "stdio", command: "npx" } },
    { id: "srv-2", name: "notion", enabled: true, config: { type: "stdio", command: "npx" } },
  ];
  const saveSpy = t.mock.fn(async () => true);
  state.settings = makeReadySettings(t, { revision: "rev-1", servers, profiles: [], saveImpl: saveSpy });
  state.rpcImpl = makeDraftPreviewRpc([
    { id: "srv-1", name: "github", kind: "static" },
    { id: "srv-2", name: "notion", kind: "static" },
  ]);

  const view = mount(t);
  await view.render();
  await view.waitFor(() => view.hasText("1/2"));

  await view.press("session-mcp-chip");
  await view.waitFor(() => Boolean(view.findByTestId("session-mcp-save-profile-open")));
  await view.press("session-mcp-save-profile-open");

  const nameInput = view.findModal().findAllByType("TextInput")
    .find((node) => node.props.testID === "session-mcp-profile-name-input");
  await act(async () => { nameInput.props.onChangeText("RaceCopy"); });

  // The settings revision adds a profile matching the draft. Block submission even before effects run.
  state.settings = makeReadySettings(t, {
    revision: "rev-2",
    servers,
    profiles: [{ id: "prf-remote", name: "RemoteSame", disabled: ["srv-1"] }],
    saveImpl: saveSpy,
  });
  await view.renderBeforeEffects(() => {
    assert.equal(view.hasText("sessionLoading"), true);
    assert.equal(Boolean(view.findByTestId("session-mcp-profile-save-submit")), false);
  });
  await view.waitFor(() => view.findByTestId("session-mcp-profile-prf-remote")?.props.accessibilityState.selected === true);
  assert.equal(saveSpy.mock.callCount(), 0);
  assert.equal(Boolean(view.findByTestId("session-mcp-save-profile-form")), false);
  assert.equal(view.findByTestId("session-mcp-save-profile-open")?.props.accessibilityState.disabled, true);

  // Reopen the form, then a settings revision disables srv-1 globally, leaving all draft switches on.
  state.settings = makeReadySettings(t, { revision: "rev-3", servers, profiles: [], saveImpl: saveSpy });
  await view.render();
  await view.press("session-mcp-save-profile-open");
  const nameInput2 = view.findModal().findAllByType("TextInput")
    .find((node) => node.props.testID === "session-mcp-profile-name-input");
  await act(async () => { nameInput2.props.onChangeText("AllOnRace"); });

  state.settings = makeReadySettings(t, {
    revision: "rev-4",
    servers: [
      { id: "srv-1", name: "github", enabled: false, config: { type: "stdio", command: "npx" } },
      { id: "srv-2", name: "notion", enabled: true, config: { type: "stdio", command: "npx" } },
    ],
    profiles: [],
    saveImpl: saveSpy,
  });
  await view.renderBeforeEffects(() => {
    assert.equal(view.hasText("sessionLoading"), true);
    assert.equal(Boolean(view.findByTestId("session-mcp-profile-save-submit")), false);
  });
  await view.waitFor(() => Boolean(view.findByTestId("session-mcp-switch-srv-2")));
  assert.equal(view.hasText("sessionProfileAllOn"), true);
  assert.equal(saveSpy.mock.callCount(), 0);
  assert.equal(Boolean(view.findByTestId("session-mcp-save-profile-form")), false);
  assert.equal(view.findByTestId("session-mcp-save-profile-open")?.props.accessibilityState.disabled, true);
});

for (const revisionChanges of [false, true]) {
  test(`draft waits for a matching preview after ${revisionChanges ? "a settings revision change" : "switching Provider"}`, async (t) => {
    const firstProvider = "fixture-first";
    const nextProvider = "fixture-next";
    const servers = [{ id: "srv-1", name: "github", enabled: true, config: { type: "stdio", command: "npx" } }];
    const profiles = [{ id: "prf-1", name: "Empty", disabled: ["srv-1"] }];
    const defaults = { [nextProvider]: "prf-1" };
    state.settings = makeReadySettings(t, { servers, profiles, providers: [firstProvider, ...(revisionChanges ? [] : [nextProvider])],
      providerProfileDefaults: revisionChanges ? {} : defaults });
    state.composer.context = "draft";
    state.composer.agent.provider = revisionChanges ? nextProvider : firstProvider;
    state.composer.agent.metadata = { mcpSwitchboardTag: "draft-preview-refresh" };

    const { home } = await oauthHome(t);
    const app = startPlugin(home, async () => state.settings);
    t.after(app.cleanup);
    let releasePreview;
    let heldPreview;
    state.rpcImpl = (input) => heldPreview ? heldPreview.then(() => app.rpc(sessionMcpRpc, input)) : app.rpc(sessionMcpRpc, input);

    const view = mount(t, { compact: revisionChanges });
    const trigger = revisionChanges ? "session-mcp-sheet-row" : "session-mcp-chip";
    const beforeLabel = revisionChanges ? "sessionSheetProviderOff" : "1";
    await view.render();
    await view.waitFor(() => view.hasText(beforeLabel));
    await view.press(trigger);
    await view.waitFor(() => view.hasText(revisionChanges ? `sessionBannerProviderOff provider=${nextProvider}` : "· sessionCountWillInject count=1"));

    const beforeRequests = state.rpcCalls.length;
    heldPreview = new Promise((resolve) => { releasePreview = resolve; });
    if (revisionChanges) {
      state.settings = makeReadySettings(t, { revision: "rev-2", servers, profiles, providers: [firstProvider, nextProvider] });
    } else {
      state.composer.agent.provider = nextProvider;
    }

    function assertWaitingForPreview() {
      assert.equal(view.hasText("sessionLoading"), true, `Rendered: ${view.allTexts().join(" | ")}`);
      assert.equal(view.hasText(beforeLabel), false);
      assert.equal(view.allTexts().some((text) => text.includes("sessionCountWillInject")), false);
      assert.equal(Boolean(view.findByTestId("session-mcp-switch-srv-1")), false);
    }
    await view.renderBeforeEffects(assertWaitingForPreview);
    assertWaitingForPreview();
    assert.equal(state.rpcCalls.length, beforeRequests + 1);
    assert.equal(state.rpcCalls.at(-1).provider, nextProvider);

    const metadata = state.composer.agent.metadata;
    const created = await app.create({ request: { config: { cwd: "/tmp", provider: nextProvider }, workspaceId: null, metadata } });
    const opened = await app.hook({ request: { ...baseRequest, provider: nextProvider, reason: "create", metadata: created?.metadata ?? metadata } });
    const injected = Object.keys(opened?.mcpServers ?? {});
    assert.deepEqual(injected, revisionChanges ? ["github"] : []);

    await act(async () => releasePreview());
    await view.waitFor(() => Boolean(view.findByTestId("session-mcp-switch-srv-1")));
    assert.equal(view.findByTestId("session-mcp-switch-srv-1").props.accessibilityState.checked, injected.includes("github"));
    assert.equal(view.hasText(revisionChanges ? "sessionCountWillInject count=1" : "0/1"), true);
    assert.equal(view.hasText("sessionLoading"), false);
  });
}

test("draft preview follows Provider defaults, matches actual injection and preserves the baseline when edited", async (t) => {
  const light = { id: "prf-light", name: "Coding Light", disabled: ["srv-2", "srv-2", "srv-deleted"] };
  const readOnly = { id: "prf-read", name: "Read-only", disabled: ["srv-1"] };
  const servers = [
    { id: "srv-1", name: "github", enabled: true, config: { type: "stdio", command: "npx" } },
    { id: "srv-2", name: "notion", enabled: true, config: { type: "stdio", command: "npx" } },
    { id: "srv-3", name: "linear", enabled: true, config: { type: "stdio", command: "npx" } },
  ];
  state.settings = makeReadySettings(t, {
    servers, profiles: [light, readOnly], providers: ["basic", "coding", "review"],
    providerProfileDefaults: { basic: "deleted", coding: light.id, review: readOnly.id },
  });
  const { home } = await oauthHome(t);
  const app = startPlugin(home, async () => state.settings);
  t.after(app.cleanup);
  state.rpcImpl = (input) => app.rpc(sessionMcpRpc, input);
  state.formatLocale = "zh-CN";
  state.composer.context = "draft";
  state.composer.agent.provider = "basic";
  state.composer.agent.metadata = { mcpSwitchboardTag: "draft-default-tag" };
  const setMetadata = t.mock.fn(async (patch) => {
    state.composer.agent.metadata = { ...state.composer.agent.metadata, ...patch };
  });
  state.composer.setMetadata = setMetadata;

  const view = mount(t);
  await view.render();
  await view.waitFor(() => view.hasText("3"));
  await view.press("session-mcp-chip");
  await view.waitFor(() => Boolean(view.findByTestId("session-mcp-profile-bar")));
  assert.equal(view.findByTestId("session-mcp-profile-all-on")?.props.accessibilityState.selected, true);
  assert.equal(Boolean(view.findByTestId("session-mcp-draft-default-source")), false);
  await view.press("session-mcp-profile-all-on");
  assert.equal(setMetadata.mock.callCount(), 0);

  async function assertInjectionMatchesDraft(expected) {
    const provider = state.composer.agent.provider;
    const metadata = state.composer.agent.metadata;
    const created = await app.create({ request: { config: { cwd: "/tmp", provider }, workspaceId: null, metadata } });
    const opened = await app.hook({ request: { ...baseRequest, provider, reason: "create", metadata: created?.metadata ?? metadata } });
    const on = servers.filter(({ id }) => view.findByTestId("session-mcp-switch-" + id)?.props.accessibilityState.checked)
      .map(({ name }) => name);
    assert.deepEqual(on, expected);
    assert.deepEqual(Object.keys(opened?.mcpServers ?? {}), on);
  }
  await assertInjectionMatchesDraft(["github", "notion", "linear"]);

  state.composer.agent.provider = "coding";
  await view.render();
  await view.waitFor(() => view.hasText("按 coding 默认套用"));
  assert.equal(view.findByTestId("session-mcp-profile-prf-light")?.props.accessibilityState.selected, true);
  assert.equal(view.hasText("2/3"), true);
  const texts = view.allTexts();
  const missingPosition = texts.indexOf("此 Profile 包含 1 个已删除的服务器，已自动忽略。");
  assert.ok(missingPosition > texts.indexOf("按 coding 默认套用"));
  await view.press("session-mcp-profile-prf-light");
  assert.equal(setMetadata.mock.callCount(), 0);
  await assertInjectionMatchesDraft(["github", "linear"]);

  state.composer.agent.provider = "review";
  state.formatLocale = "en";
  await view.render();
  await view.waitFor(() => view.hasText("Using review default"));
  assert.equal(view.findByTestId("session-mcp-profile-prf-read")?.props.accessibilityState.selected, true);
  await assertInjectionMatchesDraft(["notion", "linear"]);

  state.composer.agent.provider = "coding";
  state.formatLocale = "zh-CN";
  await view.render();
  await view.waitFor(() => view.hasText("按 coding 默认套用"));
  await view.press("session-mcp-switch-srv-3");
  assert.deepEqual(setMetadata.mock.calls[0].arguments, [{ mcpSwitchboardDisabled: ["srv-2", "srv-3"] }]);
  assert.equal(view.hasText("更新「Coding Light」"), true);
  assert.equal(Boolean(view.findByTestId("session-mcp-draft-default-source")), false);
  await assertInjectionMatchesDraft(["github"]);

  state.composer.agent.provider = "review";
  await view.render();
  await view.waitFor(() => view.findByTestId("session-mcp-switch-srv-1")?.props.accessibilityState.checked === true);
  assert.equal(Boolean(view.findByTestId("session-mcp-draft-default-source")), false);
  await assertInjectionMatchesDraft(["github"]);

  await view.press("session-mcp-profile-all-on");
  assert.deepEqual(setMetadata.mock.calls[1].arguments, [{ mcpSwitchboardDisabled: [] }]);
  await view.press("session-mcp-profile-all-on");
  assert.equal(setMetadata.mock.callCount(), 2);
  assert.equal(Boolean(view.findByTestId("session-mcp-draft-default-source")), false);
  await assertInjectionMatchesDraft(["github", "notion", "linear"]);

  await view.press("session-mcp-profile-prf-light");
  assert.deepEqual(setMetadata.mock.calls[2].arguments, [{ mcpSwitchboardDisabled: ["srv-2"] }]);
  await view.press("session-mcp-profile-prf-light");
  assert.equal(setMetadata.mock.callCount(), 3);
  assert.equal(Boolean(view.findByTestId("session-mcp-draft-default-source")), false);
  await assertInjectionMatchesDraft(["github", "linear"]);
});

test("running session card shows the Provider default source in both languages and hides it when absent or disabled", async (t) => {
  setupRunningAgent({ id: "agent-auto-1", provider: "codex", cwd: "/repo", tag: "tag-auto-1" });
  const source = { kind: "providerDefault", profileName: "Coding Light" };
  const makeRecord = (profileSource, reason) => ({
    record: {
      provider: "codex",
      openedAt: 1000,
      openReason: "create",
      entries: [
        { id: "srv-1", name: "github", kind: "static", status: "injected" },
        { id: "srv-2", name: "notion", kind: "static", status: "skipped", reason: "sessionDisabled" },
      ],
      ...(profileSource ? { profileSource } : {}),
      ...(reason ? { reason } : {}),
    },
    preview: null,
    native: { entries: [], unreadable: [] },
    changedSinceOpen: false,
  });

  state.formatLocale = "en";
  state.rpcImpl = async () => makeRecord(source);
  const view = mount(t);
  await view.render();
  await view.waitFor(() => view.hasText("1"));
  await view.press("session-mcp-chip");
  await view.waitFor(() => view.hasText('Auto-applied "Coding Light" · from codex default'));

  state.formatLocale = "zh-CN";
  await view.render();
  assert.equal(view.hasText("已自动套用「Coding Light」· 来自 codex 默认"), true);

  for (const args of [[undefined], [source, "providerDisabled"]]) {
    state.rpcImpl = async () => makeRecord(...args);
    await view.press("session-mcp-chip");
    await view.press("session-mcp-chip");
    await view.waitFor(() => !view.findByTestId("session-mcp-running-profile-source"));
  }
});
