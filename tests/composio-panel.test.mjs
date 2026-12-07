import assert from "node:assert/strict";
import { test } from "node:test";
import { act } from "react";
import { messages, mountScreen } from "./helpers/settings-screen.mjs";

test("Composio settings save immediately and reserve the managed name in the editor and importer", async (t) => {
  const screen = mountScreen(t);
  await screen.render(screen.ready("one"));
  await act(async () => screen.find("SettingsSwitch", { label: "composioEnable" }).props.onValueChange(true));
  const [enabled, revision] = screen.save.mock.calls.at(-1).arguments;
  assert.equal(revision, "one");
  assert.deepEqual(enabled.composio, { name: "composio", enabled: true });
  await screen.render(screen.ready("two", enabled));
  await act(async () => screen.find("TextInput", { accessibilityLabel: "composioServerName" }).props.onChangeText("router"));
  await screen.press("composioApplyName");
  const [renamed] = screen.save.mock.calls.at(-1).arguments;
  assert.deepEqual(renamed.composio, { name: "router", enabled: true });
  assert.equal(screen.find("TextInput", { accessibilityLabel: "composioServerName" })?.props.displayedText, "composio");
  await screen.render(screen.ready("three", renamed));
  assert.equal(screen.find("TextInput", { accessibilityLabel: "composioServerName" })?.props.displayedText, "router");
  await screen.press("addServer");
  await act(async () => {
    screen.find("TextInput", { accessibilityLabel: "name" }).props.onChangeText("router");
    screen.find("TextInput", { accessibilityLabel: "command" }).props.onChangeText("npx");
  });
  await screen.press("save");
  assert.ok(screen.text("duplicateName"));
  assert.equal(screen.save.mock.callCount(), 2);
  await screen.press("cancel");
  await screen.press("importJson");
  await act(async () => screen.find("TextInput", { accessibilityLabel: "json" }).props.onChangeText('{"router":{"command":"npx"}}'));
  await screen.press("preview");
  assert.ok(screen.text("nothingToImport"));
});

for (const draft of ["next-router", "invalid name"]) {
  test(`Composio switches off without saving the name draft "${draft}"`, async (t) => {
    const screen = mountScreen(t);
    const input = () => screen.find("TextInput", { accessibilityLabel: "composioServerName" });
    await screen.render(screen.ready("one", { composio: { name: "router", enabled: true } }));
    await act(async () => input().props.onChangeText(draft));
    await act(async () => screen.find("SettingsSwitch", { label: "composioEnable" }).props.onValueChange(false));
    const [values, revision] = screen.save.mock.calls[0]?.arguments ?? [];
    assert.deepEqual(values?.composio, { name: "router", enabled: false });
    assert.equal(revision, "one");
    assert.equal(input().props.displayedText, draft);
    await screen.render(screen.ready("two", values));
    assert.equal(input().props.displayedText, draft);
    await screen.press("composioApplyName");
    if (draft === "next-router") {
      assert.deepEqual(screen.save.mock.calls[1]?.arguments[0].composio, { name: draft, enabled: false });
    } else {
      assert.ok(screen.text("invalidName"));
      assert.equal(screen.save.mock.callCount(), 1);
    }
  });
}

test("Composio blocks enabling a duplicate default name and preserves the name draft", async (t) => {
  const screen = mountScreen(t);
  const input = () => screen.find("TextInput", { accessibilityLabel: "composioServerName" });
  const toggle = () => screen.find("SettingsSwitch", { label: "composioEnable" });
  await screen.render(screen.ready("one", {
    servers: [{ id: "composio", name: "composio", enabled: true, config: { type: "stdio", command: "npx" } }],
  }));
  await act(async () => input().props.onChangeText("my-router"));
  await act(async () => toggle().props.onValueChange(true));
  assert.equal(screen.save.mock.callCount(), 0);
  assert.equal(toggle().props.value, false);
  assert.equal(input().props.displayedText, "my-router");
  assert.ok(screen.text("duplicateName"));

  await screen.press("composioApplyName");
  const [saved] = screen.save.mock.calls[0].arguments;
  assert.deepEqual(saved.composio, { name: "my-router", enabled: false });
  await screen.render(screen.ready("two", saved));
  await act(async () => toggle().props.onValueChange(true));
  assert.deepEqual(screen.save.mock.calls[1].arguments[0].composio, { name: "my-router", enabled: true });
});

test("Composio name drafts keep the original conflict baseline after further typing", async (t) => {
  const screen = mountScreen(t);
  const input = () => screen.find("TextInput", { accessibilityLabel: "composioServerName" });
  await screen.render(screen.ready("one", { composio: { name: "router", enabled: true } }));
  await act(async () => input().props.onChangeText("my-router"));
  await screen.render(screen.ready("two", { composio: { name: "other-router", enabled: true } }));
  await act(async () => input().props.onChangeText("my-router2"));
  await screen.press("composioApplyName");
  assert.equal(screen.save.mock.callCount(), 0);
  assert.equal(input().props.displayedText, "other-router");
  assert.ok(screen.text("composioNameConflict"));
});

test("Composio resets a conflicting name draft and lets the user save a new edit", async (t) => {
  const screen = mountScreen(t);
  const input = () => screen.find("TextInput", { accessibilityLabel: "composioServerName" });
  await screen.render(screen.ready("one", { composio: { name: "router", enabled: true } }));
  await act(async () => input().props.onChangeText("my-router"));
  await screen.render(screen.ready("two", { composio: { name: "latest-router", enabled: true } }));
  await screen.press("composioApplyName");
  assert.equal(input().props.displayedText, "latest-router");
  assert.ok(screen.text("composioNameConflict"));
  assert.equal(screen.save.mock.callCount(), 0);

  await act(async () => input().props.onChangeText("renamed-router"));
  assert.equal(Boolean(screen.text("composioNameConflict")), false);
  await screen.press("composioApplyName");
  const [saved, revision] = screen.save.mock.calls[0].arguments;
  assert.deepEqual(saved.composio, { name: "renamed-router", enabled: true });
  assert.equal(revision, "two");
});

test("Composio enabled hint explains sign-in and provider selection in both languages", async (t) => {
  const screen = mountScreen(t);
  await screen.render(screen.ready("one", { composio: { name: "composio", enabled: true } }));
  await screen.waitForText("composioSignedOut");
  assert.ok(screen.text("composioManagedEnabled"));
  assert.match(messages.resources.en.composioManagedEnabled, /after you sign in.*selected providers/i);
  assert.match(messages.resources["zh-CN"].composioManagedEnabled, /登录后.*注入.*已勾选/);
});

test("Composio sign-out prompts describe the session closure request and key handling", () => {
  const { en, "zh-CN": zh } = messages.resources;
  assert.match(en.composioLogoutUserWarning, /removes .*here.*requests closure.*requests revocation of your personal key/i);
  assert.match(en.composioLogoutProjectWarning, /removes .*here.*requests closure.*project key stays valid/i);
  assert.match(zh.composioLogoutUserWarning, /删除本机.*请求关闭 Tool Router 会话.*请求吊销个人密钥/);
  assert.match(zh.composioLogoutProjectWarning, /删除本机.*请求关闭 Tool Router 会话.*项目密钥.*仍然有效/);
});

test("Composio opens the prepared browser sign-in only after the second click", async (t) => {
  const screen = mountScreen(t);
  const { composioHandlers, openedAuthorizationUrls } = screen.mocks;
  const url = "https://dashboard.composio.dev/?cliKey=fixture";
  let state = { state: "signedOut" };
  composioHandlers.set("switchboard.composio.status", async () => state);
  composioHandlers.set("switchboard.composio.login.start", async () => {
    state = { state: "pending", login: { url, code: "SAFE42", expiresAt: Date.now() + 60_000 } };
    return state.login;
  });
  const before = openedAuthorizationUrls.length;
  await screen.render(screen.ready("one"));
  await screen.waitForText("composioSignedOut");
  await screen.press("composioStart");
  await screen.waitForText("composioCode");
  assert.equal(openedAuthorizationUrls.length, before);
  await screen.press("composioOpen");
  assert.deepEqual(openedAuthorizationUrls.slice(before), [url]);
});

test("Composio clears a rejected MCP client key and submits a trimmed project key", { timeout: 5000 }, async (t) => {
  const screen = mountScreen(t);
  const submitKey = t.mock.fn(async () => ({ ok: true }));
  screen.mocks.composioHandlers.set("switchboard.composio.login.key", submitKey);
  const input = () => screen.find("TextInput", { accessibilityLabel: "composioKey" });
  await screen.render(screen.ready("one"));
  await screen.waitForText("composioSignedOut");
  await screen.press("composioShowKey");

  await act(async () => input().props.onChangeText("  ck_fixture  "));
  await screen.press("composioSaveKey");
  assert.equal(submitKey.mock.callCount(), 0, "an MCP client key must not reach the key RPC");
  assert.equal(input()?.props.displayedText, "");
  assert.equal(screen.text("composioKeyFormat")?.props.accessibilityRole, "alert");
  assert.equal(Boolean(screen.text("composioKeyHint")), true);
  assert.equal(screen.mocks.toasts.length, 0);

  await act(async () => input().props.onChangeText("  ak_fixture  "));
  assert.equal(Boolean(screen.text("composioKeyFormat")), false);
  await screen.press("composioSaveKey");
  assert.equal(submitKey.mock.callCount(), 1);
  assert.equal(submitKey.mock.calls[0].arguments[0].apiKey, "ak_fixture");
});

test("Composio logout requires confirmation and app detail collapses tools by default", async (t) => {
  const screen = mountScreen(t);
  const { composioHandlers, toasts } = screen.mocks;
  let loggedOut = 0;
  composioHandlers.set("switchboard.composio.status", async () => ({
    state: "connected",
    mode: "user",
    account: { email: "user@example.test", org: "Acme" },
  }));
  composioHandlers.set("switchboard.composio.logout", async () => {
    loggedOut += 1;
    return { ok: true, revocationRequested: true };
  });
  composioHandlers.set("switchboard.composio.toolkits", async () => ({ items: [{ slug: "gmail", name: "Gmail" }] }));
  composioHandlers.set("switchboard.composio.tools", async () => ({
    tools: [{ slug: "GMAIL_SEND", name: "Send email", description: "Send a message" }],
    hasMore: false,
  }));
  composioHandlers.set("switchboard.composio.accounts", async () => ({ accounts: [], incomplete: false }));

  await screen.render(screen.ready("one", { composio: { name: "composio", enabled: true } }));
  await screen.waitForText("composioProfile");
  assert.ok(screen.text("composioManagedEnabled"));
  assert.ok(screen.text("composioDataNotice"));

  await screen.waitForText("Gmail");
  await screen.press("Gmail");
  await screen.waitForText("composioShowTools");
  assert.equal(Boolean(screen.text("Send email")), false);
  await screen.press("composioShowTools");
  assert.ok(screen.text("Send email"));

  await screen.press("composioLogout");
  assert.equal(loggedOut, 0);
  assert.ok(screen.text("composioLogoutUserWarning"));
  await screen.press("cancel");
  assert.equal(loggedOut, 0);

  const beforeToasts = toasts.length;
  await screen.press("composioLogout");
  await screen.press("composioLogoutConfirm");
  assert.equal(loggedOut, 1);
  assert.equal(toasts.at(-1), "composioRevocationRequested");
  assert.equal(toasts.length, beforeToasts + 1);
});
