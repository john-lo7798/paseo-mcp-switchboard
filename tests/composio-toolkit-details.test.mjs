import assert from "node:assert/strict";
import { test } from "node:test";
import { act } from "react";
import { captureComposioPoll, messages, mountScreen, openComposioApp } from "./helpers/settings-screen.mjs";

test("Composio account connection opens in two steps and polls every four seconds until connected or timed out", async (t) => {
  const screen = mountScreen(t);
  const { composioHandlers, openedAuthorizationUrls } = screen.mocks;
  const url = "https://connect.composio.dev/link/fixture";
  const calls = [];
  const alias = `  ${"中文".repeat(70)}`;
  const connectCalls = [];
  const account = { id: "new-account", slug: "gmail", state: "connected", alias: "Work" };
  let connected = false;
  let deadline;
  const poll = captureComposioPoll(t);
  const later = setTimeout;
  t.mock.method(globalThis, "setTimeout", (callback, ms, ...args) => {
    if (ms > 295_000 && ms <= 300_000) deadline = callback;
    return later(callback, ms, ...args);
  });
  composioHandlers.set("switchboard.composio.tools", async () => ({ tools: [{ slug: "GMAIL_SEND", name: "Send" }], hasMore: false }));
  composioHandlers.set("switchboard.composio.accounts", async (input) => {
    calls.push(input);
    return { accounts: connected ? [account] : [], incomplete: false };
  });
  composioHandlers.set("switchboard.composio.accounts.connect", async (input) => {
    assert.equal(input.slug, "gmail");
    connectCalls.push(input);
    return { url, accountId: account.id };
  });
  await openComposioApp(screen);
  await screen.waitForText("composioNoAccounts");
  const before = calls.length;
  const opened = openedAuthorizationUrls.length;
  const aliasInput = () => screen.find("TextInput", { accessibilityLabel: "composioAlias" });
  await act(async () => aliasInput().props.onChangeText(alias));
  assert.equal(aliasInput().props.displayedText, alias);
  await screen.press("composioConnect");
  await screen.waitForText("composioOpenAuth");
  assert.deepEqual(connectCalls, [{ slug: "gmail", alias: "中文".repeat(59) }]);
  assert.equal(openedAuthorizationUrls.length, opened);
  assert.equal(poll(), undefined);
  await screen.press("composioOpenAuth");
  assert.deepEqual(openedAuthorizationUrls.slice(opened), [url]);
  assert.equal(aliasInput().props.displayedText, "");
  assert.ok(poll());
  assert.ok(deadline);
  await act(async () => poll()());
  assert.equal(calls.length, before + 1);
  connected = true;
  await act(async () => poll()());
  await screen.waitForText("composioAccountConnected");
  assert.equal(poll(), undefined);
  // A second attempt that does not connect stops at its deadline.
  connected = false;
  await screen.press("composioRefresh");
  await screen.waitForText("composioNoAccounts");
  await screen.press("composioConnect");
  await screen.waitForText("composioOpenAuth");
  await screen.press("composioOpenAuth");
  assert.ok(poll());
  await act(async () => deadline());
  await screen.waitForText("composioAccountTimeout");
  assert.equal(poll(), undefined);
});

test("Composio keeps the first account poll result when a second tick arrives", async (t) => {
  const screen = mountScreen(t);
  const { composioHandlers } = screen.mocks;
  const poll = captureComposioPoll(t);
  const account = { id: "new-account", slug: "gmail", state: "connected" };
  let resolveFirst;
  const first = new Promise((resolve) => { resolveFirst = resolve; });
  const empty = { accounts: [], incomplete: false };
  const readAccounts = t.mock.fn(async () => readAccounts.mock.callCount() === 1 ? first : empty);
  composioHandlers.set("switchboard.composio.accounts", readAccounts);
  composioHandlers.set("switchboard.composio.accounts.connect", async () => ({
    url: "https://connect.composio.dev/link/fixture", accountId: account.id,
  }));
  await openComposioApp(screen);
  await screen.waitForText("composioNoAccounts");
  await screen.press("composioConnect");
  await screen.press("composioOpenAuth");
  await act(async () => poll()());
  await act(async () => poll()());
  await act(async () => { resolveFirst({ accounts: [account], incomplete: false }); });
  assert.equal(readAccounts.mock.callCount(), 2);
  await screen.waitForText("composioAccountConnected");
  assert.equal(poll(), undefined);
});

test("Composio waits for the account list and ignores existing accounts when a link has no account ID", async (t) => {
  const screen = mountScreen(t);
  const { composioHandlers } = screen.mocks;
  const poll = captureComposioPoll(t);
  const account = { id: "old-account", slug: "gmail", state: "connected", alias: "Existing account" };
  const result = { accounts: [account], incomplete: false };
  let finishInitial;
  const initial = new Promise((resolve) => { finishInitial = resolve; });
  const readAccounts = t.mock.fn(async () => readAccounts.mock.callCount() === 0 ? initial : result);
  composioHandlers.set("switchboard.composio.accounts", readAccounts);
  composioHandlers.set("switchboard.composio.accounts.connect", async () => ({ url: "https://connect.composio.dev/link/fixture" }));
  await openComposioApp(screen);
  const connect = () => screen.find("Pressable", { accessibilityLabel: "composioConnect" });
  assert.equal(connect().props.disabled, true);
  await act(async () => { finishInitial(result); });
  await screen.waitForText("Existing account");
  assert.equal(connect().props.disabled, false);
  await screen.press("composioConnect");
  await screen.press("composioOpenAuth");
  await act(async () => poll()());
  assert.equal(readAccounts.mock.callCount(), 2);
  assert.ok(screen.text("composioCheckingAccount"));
  assert.ok(poll());
});

test("Composio keeps polling when a link has no account ID and the account baseline was incomplete", async (t) => {
  const screen = mountScreen(t);
  const { composioHandlers } = screen.mocks;
  captureComposioPoll(t);
  const account = { id: "old-account", slug: "gmail", state: "connected", alias: "Existing account" };
  const firstPage = { accounts: [], incomplete: true };
  const laterPage = { accounts: [account], incomplete: false };
  let current = firstPage;
  composioHandlers.set("switchboard.composio.accounts", async () => current);
  composioHandlers.set("switchboard.composio.accounts.connect", async () => ({ url: "https://connect.composio.dev/link/fixture" }));
  await openComposioApp(screen);
  await screen.waitForText("composioNoAccounts");
  await screen.press("composioConnect");
  await screen.press("composioOpenAuth");
  current = laterPage;
  await screen.press("composioRefresh");
  await screen.waitForText("Existing account");
  assert.ok(screen.text("composioCheckingAccount"));
});

test("Composio shows that the tool list contains the first page in both languages", async (t) => {
  const screen = mountScreen(t);
  const { composioHandlers } = screen.mocks;
  composioHandlers.set("switchboard.composio.tools", async () => ({
    tools: [{ slug: "GMAIL_SEND", name: "Send email" }], hasMore: true,
  }));
  await openComposioApp(screen);
  await screen.waitForText("composioShowFirstTools");
  assert.equal(Boolean(screen.text("composioShowTools")), false);
  const { en, "zh-CN": zh } = messages.resources;
  assert.match(en.composioShowFirstTools, /the first {{total}} tools/i);
  assert.match(zh.composioShowFirstTools, /前 {{total}} 个工具/);
  await screen.press("composioShowFirstTools");
  assert.ok(screen.text("Send email"));
});

test("Composio app detail opens in a modal without unmounting or refetching the catalog, accepts close while busy without reopening, and renders tools without nested ScrollView", async (t) => {
  const screen = mountScreen(t);
  const { composioHandlers } = screen.mocks;
  let toolkitReads = 0;
  let resolveConnect;
  composioHandlers.set("switchboard.composio.status", async () => ({ state: "connected", mode: "project" }));
  composioHandlers.set("switchboard.composio.toolkits", async () => {
    toolkitReads += 1;
    return { items: [{ slug: "gmail", name: "Gmail", description: "Email service" }] };
  });
  composioHandlers.set("switchboard.composio.tools", async () => ({
    tools: [{ slug: "GMAIL_SEND", name: "Send email", description: "Send a message" }],
    hasMore: false,
  }));
  composioHandlers.set("switchboard.composio.accounts", async () => ({ accounts: [], incomplete: false }));
  composioHandlers.set("switchboard.composio.accounts.connect", () => new Promise((resolve) => { resolveConnect = resolve; }));

  await screen.render(screen.ready("one"));
  await screen.waitForText("Gmail");
  const readsAfterMount = toolkitReads;

  await screen.press("Gmail");
  await screen.waitForText("composioNoAccounts");
  const detailModal = () => screen.find("Modal", { title: "Gmail" });
  assert.ok(detailModal());
  // Catalog remains mounted underneath the modal.
  assert.ok(screen.find("View", { testID: "composio-app-grid" }));
  assert.ok(screen.find("View", { testID: "composio-search-bar" }));

  // Expanding tools renders directly inside Modal.Content without a nested ScrollView.
  await screen.press("composioShowTools");
  assert.ok(screen.text("Send email"));
  assert.equal(detailModal().findAllByType("ScrollView").length, 0);

  // Closing the modal is accepted even while an RPC is in flight, and completing the RPC does not reopen it.
  await screen.press("composioConnect");
  await act(async () => detailModal().props.onOpenChange(false));
  assert.equal(detailModal()?.props.title, undefined);

  await act(async () => resolveConnect({ url: "https://connect.composio.dev/link/fixture" }));
  assert.equal(detailModal()?.props.title, undefined);

  // Clicking the same app again reopens its detail modal without refetching the catalog.
  await screen.press("Gmail");
  await screen.waitForText("composioNoAccounts");
  assert.ok(detailModal());
  await act(async () => detailModal().props.onOpenChange(false));
  assert.equal(detailModal()?.props.title, undefined);
  assert.equal(toolkitReads, readsAfterMount);
});

test("Composio inline account disconnect confirmation is mutually exclusive with rename and uses no nested modal", async (t) => {
  const screen = mountScreen(t);
  const { composioHandlers } = screen.mocks;
  const removed = [];
  composioHandlers.set("switchboard.composio.status", async () => ({ state: "connected", mode: "project" }));
  composioHandlers.set("switchboard.composio.toolkits", async () => ({ items: [{ slug: "gmail", name: "Gmail" }] }));
  composioHandlers.set("switchboard.composio.tools", async () => ({ tools: [], hasMore: false }));
  composioHandlers.set("switchboard.composio.accounts", async () => ({
    accounts: [{ id: "acc-1", slug: "gmail", state: "connected", alias: "Personal" }],
    incomplete: false,
  }));
  composioHandlers.set("switchboard.composio.accounts.remove", async (input) => {
    removed.push(input);
    return { ok: true };
  });

  await screen.render(screen.ready("one"));
  await screen.waitForText("Gmail");
  await screen.press("Gmail");
  await screen.waitForText("Personal");

  // Open inline disconnect confirm: hides rename, renders no second Modal, cancel calls nothing.
  await screen.press("composioRemove");
  assert.ok(screen.text("composioRemoveWarning"));
  assert.equal(screen.findAll("Modal").length, 1);
  assert.equal(Boolean(screen.find("Pressable", { accessibilityLabel: "composioRename" })), false);
  assert.equal(removed.length, 0);
  await screen.press("cancel");
  assert.equal(Boolean(screen.text("composioRemoveWarning")), false);
  assert.equal(removed.length, 0);
  assert.ok(screen.find("Pressable", { accessibilityLabel: "composioRename" }));

  // Open rename: hides disconnect button until cancelled.
  await screen.press("composioRename");
  assert.equal(Boolean(screen.find("Pressable", { accessibilityLabel: "composioRemove" })), false);
  await screen.press("cancel");
  assert.ok(screen.find("Pressable", { accessibilityLabel: "composioRemove" }));

  // Confirm inline disconnect calls remove RPC.
  await screen.press("composioRemove");
  await screen.press("composioRemove");
  assert.deepEqual(removed, [{ slug: "gmail", accountId: "acc-1" }]);
});

test("Composio cancelling a prepared authorization link unlocks alias input without polling or opening the URL", async (t) => {
  const screen = mountScreen(t);
  const { composioHandlers, openedAuthorizationUrls } = screen.mocks;
  const poll = captureComposioPoll(t);
  composioHandlers.set("switchboard.composio.accounts.connect", async () => ({
    url: "https://connect.composio.dev/link/fixture",
    accountId: "acc-cancel",
  }));
  await openComposioApp(screen);
  await screen.waitForText("composioNoAccounts");
  const aliasInput = () => screen.find("TextInput", { accessibilityLabel: "composioAlias" });
  await act(async () => aliasInput().props.onChangeText("Work"));
  const beforeOpened = openedAuthorizationUrls.length;

  await screen.press("composioConnect");
  await screen.waitForText("composioOpenAuth");
  assert.equal(aliasInput().props.editable, false);

  await screen.press("cancel");
  assert.equal(Boolean(screen.find("Pressable", { accessibilityLabel: "composioOpenAuth" })), false);
  assert.ok(screen.find("Pressable", { accessibilityLabel: "composioConnect" }));
  assert.equal(aliasInput().props.editable, true);
  assert.equal(aliasInput().props.displayedText, "Work");
  assert.equal(poll(), undefined);
  assert.equal(openedAuthorizationUrls.length, beforeOpened);
});

test("Composio ignores stale openExternalUrl resolution after cancel and rejection after closing detail modal", async (t) => {
  const screen = mountScreen(t);
  const { composioHandlers, openedAuthorizationUrls, toasts } = screen.mocks;
  const poll = captureComposioPoll(t);
  let resolveOpen;
  let rejectOpen;
  composioHandlers.set("switchboard.composio.accounts.connect", async () => ({
    url: "https://connect.composio.dev/link/fixture",
    accountId: "acc-stale",
  }));

  await openComposioApp(screen);
  await screen.waitForText("composioNoAccounts");
  const aliasInput = () => screen.find("TextInput", { accessibilityLabel: "composioAlias" });
  await act(async () => aliasInput().props.onChangeText("Work"));

  // Cancel before openExternalUrl resolves: late resolution must not lock alias or start polling.
  await screen.press("composioConnect");
  await screen.waitForText("composioOpenAuth");
  screen.mocks.openExternalImpl = (url) => {
    openedAuthorizationUrls.push(url);
    return new Promise((resolve) => { resolveOpen = resolve; });
  };
  await screen.press("composioOpenAuth");
  await screen.press("cancel");
  await act(async () => resolveOpen());
  assert.equal(aliasInput().props.editable, true);
  assert.equal(aliasInput().props.displayedText, "Work");
  assert.equal(poll(), undefined);
  assert.equal(screen.text("composioCheckingAccount")?.props.children, undefined);

  // Close modal before openExternalUrl rejects: late rejection must not show an error toast on the catalog.
  await screen.press("composioConnect");
  await screen.waitForText("composioOpenAuth");
  screen.mocks.openExternalImpl = (url) => {
    openedAuthorizationUrls.push(url);
    return new Promise((_, reject) => { rejectOpen = reject; });
  };
  await screen.press("composioOpenAuth");
  await act(async () => screen.find("Modal", { title: "Gmail" }).props.onOpenChange(false));
  const beforeToasts = toasts.length;
  await act(async () => rejectOpen(new Error("fixture open blocked")));
  assert.equal(toasts.length, beforeToasts);
  assert.equal(screen.find("Modal", { title: "Gmail" })?.props.title, undefined);
});

test("Composio refreshes reopened detail accounts when an in-flight rename or remove succeeds after closing", async (t) => {
  const screen = mountScreen(t);
  const { composioHandlers } = screen.mocks;
  let accounts = [{ id: "acc-1", slug: "gmail", state: "connected", alias: "Personal" }];
  const savedAlias = "新的别名".repeat(30);
  const replacement = `${savedAlias}继续输入`;
  let connectedReads = 0;
  let resolveRename;
  let resolveRemove;
  composioHandlers.set("switchboard.composio.status", async () => ({ state: "connected", mode: "project" }));
  composioHandlers.set("switchboard.composio.toolkits", async () => ({ items: [{ slug: "gmail", name: "Gmail" }] }));
  composioHandlers.set("switchboard.composio.tools", async () => ({ tools: [], hasMore: false }));
  composioHandlers.set("switchboard.composio.accounts", async () => ({
    accounts: accounts.map((account) => ({ ...account })),
    incomplete: false,
  }));
  composioHandlers.set("switchboard.composio.connected-apps", async () => {
    connectedReads += 1;
    return {
      items: accounts.length ? [{ slug: "gmail", name: "Gmail", accounts: accounts.length }] : [],
      incomplete: false,
    };
  });
  const rename = t.mock.fn(() => new Promise((resolve) => { resolveRename = resolve; }));
  composioHandlers.set("switchboard.composio.accounts.rename", rename);
  composioHandlers.set("switchboard.composio.accounts.remove", () => new Promise((resolve) => { resolveRemove = resolve; }));

  await screen.render(screen.ready("one"));
  await screen.waitForText("Gmail");
  await screen.waitForText("composioConnectedAccountOne");
  await screen.press("Gmail");
  await screen.waitForText("Personal");

  // Start rename, close modal, reopen immediately (reads stale alias), then finish rename.
  await screen.press("composioRename");
  const renameInput = screen.findAll("TextInput", { accessibilityLabel: "composioAlias" })[0];
  assert.equal(renameInput.props.displayedText, "Personal");
  await act(async () => renameInput.props.onChangeText(replacement));
  assert.equal(renameInput.props.displayedText, replacement);
  await screen.press("save");
  assert.deepEqual(rename.mock.calls[0]?.arguments, [{ slug: "gmail", accountId: "acc-1", alias: savedAlias }]);
  await act(async () => screen.find("Modal", { title: "Gmail" }).props.onOpenChange(false));
  assert.equal(Boolean(screen.find("Modal", { title: "Gmail" })), false);

  await screen.press("Gmail");
  await screen.waitForText("Personal");
  accounts = [{ id: "acc-1", slug: "gmail", state: "connected", alias: savedAlias }];
  await act(async () => resolveRename({ ok: true }));
  await screen.waitForText(savedAlias);
  assert.equal(Boolean(screen.text("Personal")), false);

  // Start remove, close modal, reopen immediately (reads stale account), then finish remove.
  await screen.press("composioRemove");
  await screen.press("composioRemove");
  await act(async () => screen.find("Modal", { title: "Gmail" }).props.onOpenChange(false));
  assert.equal(Boolean(screen.find("Modal", { title: "Gmail" })), false);

  await screen.press("Gmail");
  await screen.waitForText(savedAlias);
  const readsBeforeRemove = connectedReads;
  accounts = [];
  await act(async () => resolveRemove({ ok: true }));
  await screen.waitForText("composioNoAccounts");
  assert.equal(Boolean(screen.text(savedAlias)), false);
  assert.ok(connectedReads > readsBeforeRemove);
});
