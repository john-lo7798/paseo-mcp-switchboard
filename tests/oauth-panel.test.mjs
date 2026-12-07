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
  const entry = { id: "remote", name: "remote", enabled: true, auth: "oauth", config: { type: "http", url: "https://resource.test/mcp" } };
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
  const entry = { id: "remote", name: "remote", enabled: true, auth: "oauth", config: { type: "http", url: "https://resource.test/mcp" } };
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
  assert.equal(screen.find("TextInput", { accessibilityLabel: "oauthCallback" })?.props.displayedText, "");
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
  const entry = { id: "remote", name: "remote", enabled: true, auth: "oauth", config: { type: "http", url: "https://resource.test/mcp" } };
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
  const entry = { id: "remote", name: "remote", enabled: true, auth: "oauth", config: { type: "http", url: "https://resource.test/mcp" } };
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
  const { disconnectedOAuthUrls, toasts } = screen.mocks;
  const entry = { id: "remote", name: "remote", enabled: true, auth: "oauth", config: { type: "http", url: "https://resource.test/mcp" } };
  const orphanUrl = "https://orphan.test/mcp";
  screen.mocks.oauthStatus = {
    ...emptyOAuthStatus(),
    entries: [{ name: entry.name, url: entry.config.url, state: "connected", issuer: "https://issuer.test" }],
    orphans: [{ url: orphanUrl, issuer: "https://issuer.test" }],
  };

  await screen.render(screen.ready("saved", { servers: [entry] }));
  await screen.waitForText("oauthConnected");

  // Connected server disconnect lives in the card overflow menu; orphan disconnect stays in the credentials section.
  assert.equal(screen.findAll("Pressable", { accessibilityLabel: "oauthDisconnect" }).length, 1);

  // Server entry disconnect via "..." menu: cancel calls no RPC, confirm calls disconnect RPC and shows toast.
  const before = disconnectedOAuthUrls.length;
  await screen.press("moreActionsNamed");
  assert.equal(screen.findAll("Pressable", { accessibilityLabel: "oauthDisconnect" }).length, 2);
  await act(async () => screen.findAll("Pressable", { accessibilityLabel: "oauthDisconnect" })[0].props.onPress());
  assert.ok(screen.text("oauthDisconnectWarning"));
  assert.equal(disconnectedOAuthUrls.length, before);
  await screen.press("cancel");
  assert.equal(Boolean(screen.text("oauthDisconnectWarning")), false);
  assert.equal(disconnectedOAuthUrls.length, before);

  const beforeServerToast = toasts.length;
  await screen.press("moreActionsNamed");
  await act(async () => screen.findAll("Pressable", { accessibilityLabel: "oauthDisconnect" })[0].props.onPress());
  await screen.press("oauthDisconnectConfirm");
  assert.deepEqual(disconnectedOAuthUrls.slice(before), [entry.config.url]);
  assert.equal(Boolean(screen.text("oauthDisconnectWarning")), false);
  assert.deepEqual(toasts.slice(beforeServerToast), ["oauthDisconnected"]);

  // Orphan disconnect: cancel calls no RPC, confirm calls disconnect RPC with orphan URL.
  const beforeOrphan = disconnectedOAuthUrls.length;
  await screen.press("oauthDisconnect");
  assert.ok(screen.text("oauthDisconnectWarning"));
  assert.equal(disconnectedOAuthUrls.length, beforeOrphan);
  await screen.press("cancel");
  assert.equal(disconnectedOAuthUrls.length, beforeOrphan);

  await screen.press("oauthDisconnect");
  await screen.press("oauthDisconnectConfirm");
  assert.deepEqual(disconnectedOAuthUrls.slice(beforeOrphan), [orphanUrl]);
});

test("OAuth disconnect and clear credentials show success toasts and report RPC failures", async (t) => {
  const screen = mountScreen(t);
  const { toasts } = screen.mocks;
  const orphanUrl = "https://orphan.test/mcp";
  screen.mocks.oauthStatus = {
    ...emptyOAuthStatus(),
    orphans: [{ url: orphanUrl, issuer: "https://issuer.test" }],
  };
  await screen.render(screen.ready("saved"));
  await screen.waitForText("oauthClear");

  const beforeDisconnect = toasts.length;
  await screen.press("oauthDisconnect");
  await screen.press("oauthDisconnectConfirm");
  assert.deepEqual(toasts.slice(beforeDisconnect), ["oauthDisconnected"]);

  const beforeClear = toasts.length;
  await screen.press("oauthClear");
  await screen.press("oauthClearConfirm");
  assert.equal(screen.mocks.clearCalls, 1);
  assert.deepEqual(toasts.slice(beforeClear), ["oauthCleared"]);

  screen.mocks.rpcs["switchboard.credentials.clear"] = async () => { throw new Error("clear failed"); };
  const beforeError = toasts.length;
  await screen.press("oauthClear");
  await screen.press("oauthClearConfirm");
  assert.deepEqual(toasts.slice(beforeError), ["oauthUnavailable"]);
});

test("stale OAuth disconnect confirmation invalidates when the server URL changes and does not disconnect the new URL", async (t) => {
  const screen = mountScreen(t);
  const { disconnectedOAuthUrls } = screen.mocks;
  const oldUrl = "https://old.test/mcp";
  const newUrl = "https://new.test/mcp";
  const oldEntry = { id: "remote", name: "remote", enabled: true, auth: "oauth", config: { type: "http", url: oldUrl } };
  const newEntry = { id: "remote", name: "remote", enabled: true, auth: "oauth", config: { type: "http", url: newUrl } };
  let oauthReads = 0;
  screen.mocks.oauthRead = async () => { oauthReads += 1; return screen.mocks.oauthStatus; };
  screen.mocks.oauthStatus = {
    ...emptyOAuthStatus(),
    entries: [{ name: "remote", url: oldUrl, state: "connected", issuer: "https://issuer.test" }],
  };

  await screen.render(screen.ready("rev-1", { servers: [oldEntry] }));
  await screen.waitForText("oauthConnected");

  await screen.press("moreActionsNamed");
  await screen.press("oauthDisconnect");
  assert.equal(Boolean(screen.text("oauthDisconnectWarning")), true);
  const staleConfirm = screen.find("Pressable", { accessibilityLabel: "oauthDisconnectConfirm" }).props.onPress;

  // Same-name server now points to a new URL with its own connected credential.
  const readsBefore = oauthReads;
  screen.mocks.oauthStatus = {
    ...emptyOAuthStatus(),
    entries: [{ name: "remote", url: newUrl, state: "connected", issuer: "https://issuer.test" }],
  };
  await screen.render(screen.ready("rev-2", { servers: [newEntry] }));
  await screen.refreshOAuth();
  await screen.waitFor(() => oauthReads > readsBefore && Boolean(screen.text("oauthConnected")));

  assert.equal(Boolean(screen.text("oauthDisconnectWarning")), false);
  const before = disconnectedOAuthUrls.length;
  await act(async () => staleConfirm());
  assert.deepEqual(disconnectedOAuthUrls.slice(before), []);
});

test("orphan OAuth entries strip query and fragment for display while passing the original URL to disconnect RPC", async (t) => {
  const screen = mountScreen(t);
  const { disconnectedOAuthUrls } = screen.mocks;
  const rawOrphanUrl = "https://orphan.test/mcp?secret=fixture#frag";
  screen.mocks.oauthStatus = {
    ...emptyOAuthStatus(),
    orphans: [{ url: rawOrphanUrl, issuer: "https://issuer.test" }],
  };

  await screen.render(screen.ready("saved"));
  await screen.waitForText("oauthOrphanHint");

  assert.equal(Boolean(screen.text("https://orphan.test/mcp")), true);
  assert.equal(Boolean(screen.text(rawOrphanUrl)), false);

  const before = disconnectedOAuthUrls.length;
  await screen.press("oauthDisconnect");
  await screen.press("oauthDisconnectConfirm");
  assert.deepEqual(disconnectedOAuthUrls.slice(before), [rawOrphanUrl]);
});
