import assert from "node:assert/strict";
import { test } from "node:test";
import { act } from "react";
import { mountScreen } from "./helpers/settings-screen.mjs";

const sampleServers = [
  { id: "srv-github", name: "github", enabled: true, config: { type: "stdio", command: "npx" } },
  { id: "srv-notion", name: "notion", enabled: true, config: { type: "stdio", command: "npx" } },
];

const sampleProfiles = [
  { id: "prf-code", name: "Coding Light", disabled: ["srv-notion"] },
  { id: "prf-review", name: "Read-only", disabled: ["srv-github", "srv-notion"] },
];

test("auto-apply section shows guidance and skips agent-config RPC when no profiles exist", async (t) => {
  const screen = mountScreen(t);
  let agentRpcCalls = 0;
  screen.mocks.agentConfigsRead = async () => {
    agentRpcCalls++;
    return { status: "ready", agentConfigs: [] };
  };

  await screen.render(screen.ready("v1", { servers: sampleServers, profiles: [] }));
  assert.equal(Boolean(screen.find("Text", { testID: "auto-apply-no-profiles" })), true);
  assert.equal(Boolean(screen.find("View", { testID: "auto-apply-agents-empty" })), false);
  assert.equal(Boolean(screen.find("View", { testID: "auto-apply-provider-row-claude" })), false);
  assert.equal(agentRpcCalls, 0);
});

test("auto-apply section shows loading state without blocking provider defaults, handles error + retry, and empty agent configs", async (t) => {
  const screen = mountScreen(t);
  let resolveInitial;
  let calls = 0;
  screen.mocks.agentConfigsRead = () => {
    calls++;
    if (calls === 1) {
      return new Promise((resolve) => { resolveInitial = resolve; });
    }
    return Promise.resolve({ status: "ready", agentConfigs: [] });
  };

  await screen.render(screen.ready("v1", {
    servers: sampleServers,
    providers: ["claude", "codex", "custom-cli"],
    profiles: sampleProfiles,
  }));

  // Loading state for agent configs, while all enabled provider defaults (including custom IDs) are already interactive
  assert.equal(Boolean(screen.find("View", { testID: "auto-apply-agents-loading" })), true);
  assert.equal(Boolean(screen.find("View", { testID: "auto-apply-provider-row-claude" })), true);
  assert.equal(Boolean(screen.find("View", { testID: "auto-apply-provider-row-codex" })), true);
  assert.equal(Boolean(screen.find("View", { testID: "auto-apply-provider-row-custom-cli" })), true);

  // Can bind a custom provider default directly
  await act(async () => {
    screen.find("Pressable", { testID: "auto-apply-provider-select-custom-cli" }).props.onPress();
  });
  await act(async () => {
    screen.find("Pressable", { testID: "auto-apply-picker-option-prf-code" }).props.onPress();
  });
  assert.equal(screen.save.mock.callCount(), 1);
  assert.deepEqual(screen.save.mock.calls[0].arguments[0].providerProfileDefaults, { "custom-cli": "prf-code" });

  // Error response from RPC
  await act(async () => {
    resolveInitial({ status: "error", error: "agentConfigsUnavailable" });
  });
  await screen.waitFor(() => Boolean(screen.find("View", { testID: "auto-apply-agents-error" })));

  // Retry succeeds with empty agentConfigs
  await screen.press("sessionRetry");
  await screen.waitFor(() => Boolean(screen.find("View", { testID: "auto-apply-agents-empty" })));
  assert.equal(calls, 2);
});

test("auto-apply section renders matchable/unmatchable agent configs, saves bindings via Modal, and respects scrollable on web vs compact", async (t) => {
  const screen = mountScreen(t, { compact: false, platform: "web" });
  screen.mocks.agentConfigsRead = async () => ({
    status: "ready",
    agentConfigs: [
      { id: "ag-dev", name: "Developer Agent", provider: "claude", matchable: true },
      { id: "ag-noprompt", name: "Quick Chat", provider: "claude", matchable: false, reason: "noSystemPrompt" },
      { id: "ag-ambig", name: "DevOps Helper", provider: "codex", matchable: false, reason: "ambiguous" },
    ],
  });

  await screen.render(screen.ready("v1", {
    servers: sampleServers,
    providers: ["claude", "codex"],
    profiles: sampleProfiles,
    agentConfigBindings: {},
    providerProfileDefaults: {},
  }));

  await screen.waitFor(() => Boolean(screen.find("View", { testID: "auto-apply-agent-row-ag-dev" })));

  // Unmatchable configs show plain reasons and disabled triggers
  assert.equal(Boolean(screen.text("autoApplyReasonNoPrompt")), true);
  assert.equal(Boolean(screen.text("autoApplyReasonAmbiguous")), true);
  assert.equal(screen.find("Pressable", { testID: "auto-apply-agent-select-ag-noprompt" })?.props.disabled, true);
  assert.equal(screen.find("Pressable", { testID: "auto-apply-agent-select-ag-ambig" })?.props.disabled, true);

  // Open picker Modal for Developer Agent (web desktop -> scrollable=true)
  await act(async () => {
    screen.find("Pressable", { testID: "auto-apply-agent-select-ag-dev" }).props.onPress();
  });
  assert.equal(Boolean(screen.find("Modal", { open: true })), true);
  assert.equal(screen.find("ModalContent", {})?.props.scrollable, true);

  // Select Coding Light -> immediate save
  await act(async () => {
    screen.find("Pressable", { testID: "auto-apply-picker-option-prf-code" }).props.onPress();
  });
  assert.equal(Boolean(screen.find("Modal", { open: true })), false);
  assert.equal(screen.save.mock.callCount(), 1);
  assert.deepEqual(screen.save.mock.calls[0].arguments[0].agentConfigBindings, { "ag-dev": "prf-code" });

  // Open provider default picker for claude and select Read-only
  await act(async () => {
    screen.find("Pressable", { testID: "auto-apply-provider-select-claude" }).props.onPress();
  });
  await act(async () => {
    screen.find("Pressable", { testID: "auto-apply-picker-option-prf-review" }).props.onPress();
  });
  assert.equal(screen.save.mock.callCount(), 2);
  assert.deepEqual(screen.save.mock.calls[1].arguments[0].providerProfileDefaults, { claude: "prf-review" });

  // Compact layout disables Modal.Content scrollable
  const compactScreen = mountScreen(t, { compact: true, platform: "web" });
  compactScreen.mocks.agentConfigsRead = async () => ({
    status: "ready",
    agentConfigs: [{ id: "ag-dev", name: "Developer Agent", provider: "claude", matchable: true }],
  });
  await compactScreen.render(compactScreen.ready("v1", {
    servers: sampleServers,
    providers: ["claude"],
    profiles: sampleProfiles,
  }));
  await compactScreen.waitFor(() => Boolean(compactScreen.find("Pressable", { testID: "auto-apply-agent-select-ag-dev" })));
  await act(async () => {
    compactScreen.find("Pressable", { testID: "auto-apply-agent-select-ag-dev" }).props.onPress();
  });
  assert.equal(compactScreen.find("ModalContent", {})?.props.scrollable, false);
});

test("auto-apply section shows search input when 8+ agent configs exist and filters by name or provider", async (t) => {
  const screen = mountScreen(t);
  const eightConfigs = Array.from({ length: 8 }, (_, idx) => ({
    id: `ag-${idx}`,
    name: idx === 7 ? "Special Reviewer" : `Agent ${idx}`,
    provider: idx === 7 ? "codex" : "claude",
    matchable: true,
  }));
  screen.mocks.agentConfigsRead = async () => ({ status: "ready", agentConfigs: eightConfigs });

  await screen.render(screen.ready("v1", {
    servers: sampleServers,
    providers: ["claude", "codex"],
    profiles: sampleProfiles,
  }));

  await screen.waitFor(() => Boolean(screen.find("TextInput", { testID: "auto-apply-agent-search" })));

  // Filter by provider
  await act(async () => {
    screen.find("TextInput", { testID: "auto-apply-agent-search" }).props.onChangeText("codex");
  });
  assert.equal(Boolean(screen.find("View", { testID: "auto-apply-agent-row-ag-7" })), true);
  assert.equal(Boolean(screen.find("View", { testID: "auto-apply-agent-row-ag-0" })), false);

  // Filter with no match
  await act(async () => {
    screen.find("TextInput", { testID: "auto-apply-agent-search" }).props.onChangeText("nonexistent");
  });
  assert.equal(Boolean(screen.find("View", { testID: "auto-apply-agents-search-empty" })), true);
});

test("auto-apply section flags deleted profile bindings in amber and clears them when re-selected, and profile delete warns about active bindings", async (t) => {
  const screen = mountScreen(t);
  screen.mocks.agentConfigsRead = async () => ({
    status: "ready",
    agentConfigs: [{ id: "ag-dev", name: "Developer Agent", provider: "claude", matchable: true }],
  });

  const baseReady = screen.ready("v1", {
    servers: sampleServers,
    providers: ["claude", "codex"],
    profiles: sampleProfiles,
  });
  // Simulate stale bindings pointing to a deleted profile before the next save cleans them
  const rawWithStale = {
    ...baseReady,
    values: {
      ...baseReady.values,
      agentConfigBindings: { "ag-dev": "prf-deleted" },
      providerProfileDefaults: { claude: "prf-code", codex: "prf-deleted" },
    },
  };

  await screen.render(rawWithStale);
  await screen.waitFor(() => Boolean(screen.find("View", { testID: "auto-apply-agent-row-ag-dev" })));

  assert.equal(screen.findAll("Text", { children: "autoApplyDeletedProfile" }).length, 2);
  assert.equal(screen.findAll("Text", { children: "autoApplyDeletedProfileHint" }).length, 2);

  // Selecting "Not bound" on a broken binding immediately triggers save to clear it
  await act(async () => {
    screen.find("Pressable", { testID: "auto-apply-agent-select-ag-dev" }).props.onPress();
  });
  await act(async () => {
    screen.find("Pressable", { testID: "auto-apply-picker-option-none" }).props.onPress();
  });
  assert.equal(screen.save.mock.callCount(), 1);
  assert.deepEqual(screen.save.mock.calls[0].arguments[0].agentConfigBindings, {});

  // Deleting a profile that is currently bound warns about clearing auto-apply bindings
  await act(async () => {
    screen.find("Pressable", { accessibilityLabel: "removeNamed" }).props.onPress();
  });
  const confirmTexts = screen.findAll("Text", {}).map((node) => String(node.props.children ?? ""));
  assert.equal(confirmTexts.some((value) => value.includes("profileDeleteBindingsHintOne")), true);
});

test("auto-apply provider defaults shows empty hint when no providers are enabled", async (t) => {
  const screen = mountScreen(t);
  screen.mocks.agentConfigsRead = async () => ({ status: "ready", agentConfigs: [] });

  await screen.render(screen.ready("v1", {
    servers: sampleServers,
    providers: [],
    profiles: sampleProfiles,
  }));

  await screen.waitFor(() => Boolean(screen.find("Text", { testID: "auto-apply-providers-empty" })));
});

test("unmatchable agent config with an existing binding shows the bound profile name, explains fallback, blocks rebinding, and allows unbinding", async (t) => {
  const screen = mountScreen(t);
  screen.mocks.agentConfigsRead = async () => ({
    status: "ready",
    agentConfigs: [
      { id: "ag-ambig", name: "DevOps Helper", provider: "codex", matchable: false, reason: "ambiguous" },
      { id: "ag-keep", name: "Developer Agent", provider: "claude", matchable: true },
    ],
  });

  await screen.render(screen.ready("v1", {
    servers: sampleServers,
    providers: ["claude", "codex"],
    profiles: sampleProfiles,
    agentConfigBindings: { "ag-ambig": "prf-code", "ag-keep": "prf-review" },
  }));

  await screen.waitFor(() => Boolean(screen.find("View", { testID: "auto-apply-agent-stale-bound-ag-ambig" })));

  // Original bound profile name and fallback warning are visible; picker trigger is absent (cannot bind a new profile)
  assert.equal(Boolean(screen.text("Coding Light")), true);
  assert.equal(Boolean(screen.text("autoApplyReasonAmbiguous")), true);
  assert.equal(Boolean(screen.text("autoApplyUnmatchableBoundHint")), true);
  assert.equal(Boolean(screen.find("Pressable", { testID: "auto-apply-agent-select-ag-ambig" })), false);

  // Clicking Unbind removes only this config's binding and saves immediately
  await screen.press("autoApplyUnbindA11y");
  assert.equal(screen.save.mock.callCount(), 1);
  assert.deepEqual(screen.save.mock.calls[0].arguments[0].agentConfigBindings, { "ag-keep": "prf-review" });
});
