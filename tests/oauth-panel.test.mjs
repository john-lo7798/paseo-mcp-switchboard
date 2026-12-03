import assert from "node:assert/strict";
import { test } from "node:test";
import { act } from "react";
import { emptyOAuthStatus, mountScreen } from "./helpers/settings-screen.mjs";

test("saving a new OAuth entry immediately refreshes status and shows the sign-in button", async (t) => {
  const screen = mountScreen(t);
  const url = "https://resource.test/mcp";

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
  screen.mocks.oauthStatus = { ...emptyOAuthStatus(), entries: [{ name: "remote", url, state: "signedOut" }] };
  await screen.press("save");
  const [saved] = screen.save.mock.calls[0].arguments;
  await screen.render(screen.ready("saved", saved));
  await screen.waitForText("oauthSignedOut");
  assert.equal(Boolean(screen.text("oauthSaveToSignIn")), false);
  assert.equal(screen.find("Pressable", { accessibilityLabel: "oauthSignIn" })?.props.disabled, false);
});

test("a newly mounted screen resumes server-side pending OAuth and accepts pasted callbacks", async (t) => {
  const screen = mountScreen(t);
  const { openedAuthorizationUrls, finishedCallbacks } = screen.mocks;
  const entry = { name: "remote", enabled: true, auth: "oauth", config: { type: "http", url: "https://resource.test/mcp" } };
  const authorization = "https://authorization.test/authorize?state=fixture";
  screen.mocks.oauthStatus = { ...emptyOAuthStatus(), entries: [{
    name: entry.name, url: entry.config.url, state: "pending", issuer: "https://issuer.test", crossDomain: true,
    pending: { url: authorization, authorizationOrigin: "https://authorization.test", expiresAt: Date.now() + 60_000 },
  }] };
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
  screen.mocks.oauthStatus = { ...emptyOAuthStatus(), entries: [{ name: entry.name, url: entry.config.url, state: "pending", issuer: "https://issuer.test",
    pending: { url: "https://issuer.test/authorize", authorizationOrigin: "https://issuer.test", expiresAt: Date.now() + 60_000 },
  }] };
  screen.mocks.finishResult = { ok: false, detail: "stateMismatch" };
  await screen.render(screen.ready("saved", { servers: [entry] }));
  await screen.waitForText("oauthPending");
  await screen.press("oauthPasteShow");
  await act(async () => screen.find("TextInput", { accessibilityLabel: "oauthCallback" }).props.onChangeText("stale address"));
  await screen.press("oauthFinish");
  await screen.waitForText("oauthCallbackRetry");
  assert.equal(Boolean(screen.find("Pressable", { accessibilityLabel: "oauthSignIn" })), false);
  screen.mocks.oauthStatus = { ...emptyOAuthStatus(), entries: [{ name: entry.name, url: entry.config.url, state: "signedOut" }] };
  await screen.refreshOAuth();
  await screen.waitForText("oauthSignedOut");
  assert.ok(screen.find("Pressable", { accessibilityLabel: "oauthSignIn" }));
  assert.equal(Boolean(screen.text("oauthCallbackRetry")), false);
});

test("expired OAuth sign-in shows a toast after the pending panel closes", async (t) => {
  const screen = mountScreen(t);
  const { toasts } = screen.mocks;
  const entry = { name: "remote", enabled: true, auth: "oauth", config: { type: "http", url: "https://resource.test/mcp" } };
  screen.mocks.oauthStatus = { ...emptyOAuthStatus(), entries: [{ name: entry.name, url: entry.config.url, state: "pending", issuer: "https://issuer.test",
    pending: { url: "https://issuer.test/authorize", authorizationOrigin: "https://issuer.test", expiresAt: Date.now() + 60_000 },
  }] };
  screen.mocks.finishResult = { ok: false, detail: "expired" };
  await screen.render(screen.ready("saved", { servers: [entry] }));
  await screen.waitForText("oauthPending");
  await screen.press("oauthPasteShow");
  await act(async () => screen.find("TextInput", { accessibilityLabel: "oauthCallback" }).props.onChangeText("fixture callback"));
  const before = toasts.length;
  await screen.press("oauthFinish");
  await screen.waitForText("oauthSignedOut");
  assert.ok(screen.find("Pressable", { accessibilityLabel: "oauthSignIn" }));
  assert.equal(Boolean(screen.find("TextInput", { accessibilityLabel: "oauthCallback" })), false);
  assert.deepEqual(toasts.slice(before), ["oauthSignInExpired"]);
});

test("OAuth badge stays neutral while status loads or fails and hides orphan actions on failure", async (t) => {
  const screen = mountScreen(t);
  const entry = { name: "remote", enabled: true, auth: "oauth", config: { type: "http", url: "https://resource.test/mcp" } };
  let release;
  screen.mocks.oauthRead = () => new Promise((resolve) => { release = resolve; });
  await screen.render(screen.ready("saved", { servers: [entry] }));
  const loading = screen.text("oauthStatusLoading");
  const signedOutBeforeLoad = Boolean(screen.text("oauthSignedOut"));
  screen.mocks.oauthRead = async () => screen.mocks.oauthStatus;
  screen.mocks.oauthStatus = { ...emptyOAuthStatus(), entries: [{ name: entry.name, url: entry.config.url, state: "signedOut" }],
    orphans: [{ url: "https://orphan.test/mcp", issuer: "https://issuer.test" }] };
  await act(async () => release(screen.mocks.oauthStatus));
  assert.ok(loading);
  assert.equal(signedOutBeforeLoad, false);
  await screen.waitForText("oauthSignedOut");
  assert.ok(screen.find("Pressable", { accessibilityLabel: "oauthDisconnect" }));
  screen.mocks.oauthRead = async () => { throw new Error("fixture status failure"); };
  await screen.refreshOAuth();
  await screen.waitForText("oauthStatusUnavailable");
  assert.equal(Boolean(screen.text("oauthSignedOut")), false);
  assert.equal(Boolean(screen.find("Pressable", { accessibilityLabel: "oauthDisconnect" })), false);
  screen.mocks.oauthRead = async () => ({ ...emptyOAuthStatus(), settings: "unavailable" });
  await screen.refreshOAuth();
  await screen.waitForText("oauthClear");
  await screen.waitForText("oauthStatusUnavailable");
  assert.equal(Boolean(screen.find("Pressable", { accessibilityLabel: "oauthDisconnect" })), false);
});

test("OAuth single-server and orphan disconnect require confirmation before calling RPC", async (t) => {
  const screen = mountScreen(t);
  const { disconnectedOAuthUrls } = screen.mocks;
  const entry = { name: "remote", enabled: true, auth: "oauth", config: { type: "http", url: "https://resource.test/mcp" } };
  const orphanUrl = "https://orphan.test/mcp";
  screen.mocks.oauthStatus = {
    ...emptyOAuthStatus(),
    entries: [{ name: entry.name, url: entry.config.url, state: "connected", issuer: "https://issuer.test" }],
    orphans: [{ url: orphanUrl, issuer: "https://issuer.test" }],
  };

  await screen.render(screen.ready("saved", { servers: [entry] }));
  await screen.waitForText("oauthConnected");

  const disconnectButtons = () => screen.findAll("Pressable", { accessibilityLabel: "oauthDisconnect" });
  assert.equal(disconnectButtons().length, 2);

  // Server entry disconnect: cancel calls no RPC, confirm calls disconnect RPC.
  const before = disconnectedOAuthUrls.length;
  await act(async () => disconnectButtons()[0].props.onPress());
  assert.ok(screen.text("oauthDisconnectWarning"));
  assert.equal(disconnectedOAuthUrls.length, before);
  await screen.press("cancel");
  assert.equal(Boolean(screen.text("oauthDisconnectWarning")), false);
  assert.equal(disconnectedOAuthUrls.length, before);

  await act(async () => disconnectButtons()[0].props.onPress());
  await screen.press("oauthDisconnectConfirm");
  assert.deepEqual(disconnectedOAuthUrls.slice(before), [entry.config.url]);
  assert.equal(Boolean(screen.text("oauthDisconnectWarning")), false);

  // Orphan disconnect: cancel calls no RPC, confirm calls disconnect RPC with orphan URL.
  const beforeOrphan = disconnectedOAuthUrls.length;
  await act(async () => disconnectButtons()[1].props.onPress());
  assert.ok(screen.text("oauthDisconnectWarning"));
  assert.equal(disconnectedOAuthUrls.length, beforeOrphan);
  await screen.press("cancel");
  assert.equal(disconnectedOAuthUrls.length, beforeOrphan);

  await act(async () => disconnectButtons()[1].props.onPress());
  await screen.press("oauthDisconnectConfirm");
  assert.deepEqual(disconnectedOAuthUrls.slice(beforeOrphan), [orphanUrl]);
});
