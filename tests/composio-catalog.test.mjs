import assert from "node:assert/strict";
import { test } from "node:test";
import { act } from "react";
import { captureComposioPoll, messages, mountScreen } from "./helpers/settings-screen.mjs";

test("Composio catalog shows 12 apps initially, resets on page and search changes, and adapts grid columns", async (t) => {
  const screen = mountScreen(t);
  const { composioHandlers } = screen.mocks;
  const makeApps = (prefix, start, count) => Array.from({ length: count }, (_, index) => ({
    slug: `${prefix.toLowerCase()}-${start + index}`,
    name: `${prefix} ${start + index}`,
    description: `Description ${start + index}`,
  }));
  const pageOne = makeApps("App", 1, 15);
  const pageTwo = makeApps("App", 16, 15);
  const searchResults = makeApps("Match", 1, 15);
  composioHandlers.set("switchboard.composio.status", async () => ({ state: "connected", mode: "project" }));
  composioHandlers.set("switchboard.composio.toolkits", async ({ search, cursor }) => {
    if (search) return { items: searchResults };
    return cursor === "page-2" ? { items: pageTwo } : { items: pageOne, cursor: "page-2" };
  });

  await screen.render(screen.ready("one"));
  await screen.waitForText("App 1");

  const grid = () => screen.find("View", { testID: "composio-app-grid" });
  const cards = () => grid().findAll((node) => node.type === "Pressable" && node.props.testID === "composio-app-card");

  assert.equal(cards().length, 12);
  assert.ok(screen.text("App 12"));
  assert.equal(Boolean(screen.text("App 13")), false);
  assert.ok(screen.find("Pressable", { accessibilityLabel: "composioShowMore" }));
  assert.equal(Boolean(screen.find("Pressable", { accessibilityLabel: "composioNext" })), false);

  // Breakpoints: <720 => 1 col, 720-1199 => 2 cols, >=1200 => 3 cols.
  assert.equal(cards()[0].props.style({ pressed: false }).width, "100%");
  await act(async () => grid().props.onLayout({ nativeEvent: { layout: { width: 900 } } }));
  assert.equal(cards()[0].props.style({ pressed: false }).width, 444);
  await act(async () => grid().props.onLayout({ nativeEvent: { layout: { width: 1200 } } }));
  assert.equal(cards()[0].props.style({ pressed: false }).width, 392);

  // Expand page 1 to all 15 apps, then advance to page 2 and verify it resets to 12.
  await screen.press("composioShowMore");
  assert.equal(cards().length, 15);
  assert.ok(screen.text("App 15"));
  assert.equal(Boolean(screen.find("Pressable", { accessibilityLabel: "composioShowMore" })), false);
  assert.ok(screen.find("Pressable", { accessibilityLabel: "composioNext" }));

  await screen.press("composioNext");
  await screen.waitForText("App 16");
  assert.equal(cards().length, 12);
  assert.ok(screen.text("App 27"));
  assert.equal(Boolean(screen.text("App 28")), false);

  // Expand page 2 to 15 apps, then go back to page 1 and verify it resets to 12.
  await screen.press("composioShowMore");
  assert.equal(cards().length, 15);
  assert.ok(screen.text("App 30"));

  await screen.press("composioPrevious");
  await screen.waitForText("App 1");
  assert.equal(cards().length, 12);
  assert.equal(Boolean(screen.text("App 13")), false);

  // Expand page 1 to 15, run a new search, and verify it resets to 12.
  await screen.press("composioShowMore");
  assert.equal(cards().length, 15);
  await act(async () => screen.find("TextInput", { accessibilityLabel: "composioSearch" }).props.onChangeText("mail"));
  await screen.press("composioSearchSubmit");
  await screen.waitForText("Match 1");
  assert.equal(cards().length, 12);
  assert.equal(Boolean(screen.text("Match 13")), false);

  // Expand search results to 15, repeat the same search via Enter (onSubmitEditing), and verify it resets to 12.
  await screen.press("composioShowMore");
  assert.equal(cards().length, 15);
  assert.ok(screen.text("Match 15"));
  await act(async () => screen.find("TextInput", { accessibilityLabel: "composioSearch" }).props.onSubmitEditing());
  await screen.waitForText("Match 1");
  assert.equal(cards().length, 12);
  assert.equal(Boolean(screen.text("Match 13")), false);

  // Search bar stays on one compact row with matching input/button heights and a max width.
  const searchBar = screen.find("View", { testID: "composio-search-bar" });
  const searchInput = screen.find("TextInput", { accessibilityLabel: "composioSearch" });
  const searchButton = screen.find("Pressable", { accessibilityLabel: "composioSearchSubmit" });
  assert.equal(searchBar.props.style.flexDirection, "row");
  assert.equal(searchBar.props.style.alignItems, "center");
  assert.ok(searchBar.props.style.maxWidth <= 480);
  assert.equal(searchInput.props.style.height, searchButton.props.style({ pressed: false }).height);
});

const fixtureIconPng = "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEUlEQVR4nGM8qKLwnwEI4AwAK88EC/azCssAAAAASUVORK5CYII=";
const fixtureIconUri = "data:image/png;base64," + fixtureIconPng;

test("Composio refetches an empty icon after it expires on remount", { timeout: 5000 }, async (t) => {
  const screen = mountScreen(t);
  const { composioHandlers } = screen.mocks;
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  let icon = {};
  const getIcon = t.mock.fn(async () => icon);
  composioHandlers.set("switchboard.composio.status", async () => ({ state: "connected", mode: "project" }));
  composioHandlers.set("switchboard.composio.toolkits", async () => ({ items: [{ slug: "gmail", name: "Gmail" }] }));
  composioHandlers.set("switchboard.composio.connected-apps", async () => ({ items: [], incomplete: false }));
  composioHandlers.set("switchboard.composio.icon", getIcon);
  const settings = screen.ready("one");

  await screen.render(settings);
  await screen.waitForText("G");
  assert.equal(getIcon.mock.callCount(), 1);
  assert.equal(screen.findAll("Image").length, 0);

  icon = { png: fixtureIconPng };
  await screen.unmount();
  now += 29_999;
  await screen.render(settings);
  await screen.waitForText("G");
  assert.equal(getIcon.mock.callCount(), 1);

  await screen.unmount();
  now += 1;
  await screen.render(settings);
  await screen.waitForText("Gmail");
  assert.equal(getIcon.mock.callCount(), 2, "a remount at 30 seconds should refetch the icon");
  await screen.waitFor(() => screen.findAll("Image").some((node) => node.props.source.uri === fixtureIconUri));
});

test("Composio catalog loads PNG icons independently and reuses them in the detail header", { timeout: 5000 }, async (t) => {
  const screen = mountScreen(t);
  const { composioHandlers } = screen.mocks;
  const google = Promise.withResolvers();
  const slack = Promise.withResolvers();
  const getIcon = t.mock.fn(async ({ slug }) => {
    if (slug === "gmail") return { png: fixtureIconPng };
    if (slug === "google") return google.promise;
    return slack.promise;
  });
  composioHandlers.set("switchboard.composio.status", async () => ({ state: "connected", mode: "project" }));
  composioHandlers.set("switchboard.composio.toolkits", async () => ({
    items: [
      { slug: "gmail", name: "Gmail", description: "Email service" },
      { slug: "google", name: "Google" },
      { slug: "slack", name: "slack", description: "Team chat" },
    ],
  }));
  composioHandlers.set("switchboard.composio.icon", getIcon);
  composioHandlers.set("switchboard.composio.tools", async () => ({ tools: [], hasMore: false }));
  composioHandlers.set("switchboard.composio.accounts", async () => ({ accounts: [], incomplete: false }));
  t.after(() => {
    google.resolve({});
    slack.resolve({});
  });

  await screen.render(screen.ready("one"));
  await screen.waitFor(() => screen.findAll("Image").some((node) => node.props.source.uri === fixtureIconUri));

  const gmailCard = screen.find("Pressable", { accessibilityLabel: "Gmail" });
  const googleCard = screen.find("Pressable", { accessibilityLabel: "Google" });
  const slackCard = screen.find("Pressable", { accessibilityLabel: "slack" });
  const gmailIconBox = gmailCard.find((node) => node.type === "View" && node.props.testID === "composio-app-icon");
  assert.equal(gmailIconBox.props.style.width, 36);
  assert.equal(gmailIconBox.props.style.height, 36);
  assert.equal(gmailIconBox.props.style.borderRadius, 8);
  assert.equal(gmailIconBox.props.style.backgroundColor, "#F8FAFC");
  const [gmailImage] = gmailCard.findAllByType("Image");
  assert.equal(gmailImage?.props.source.uri, fixtureIconUri);
  assert.equal(gmailImage.props.resizeMode, "contain");
  assert.equal(gmailImage.props.style.width, 22);
  assert.equal(gmailImage.props.style.height, 22);
  assert.equal(googleCard.findAllByType("Image").length, 0);
  assert.equal(slackCard.findAllByType("Image").length, 0);

  const googlePng = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9WlI4bAAAAAASUVORK5CYII=";
  const googleUri = "data:image/png;base64," + googlePng;
  await act(async () => {
    google.resolve({ png: googlePng });
    slack.resolve({});
  });
  await screen.waitFor(() => googleCard.findAllByType("Image").some((node) => node.props.source.uri === googleUri));
  assert.equal(gmailCard.findAllByType("Image")[0]?.props.source.uri, fixtureIconUri);
  assert.deepEqual(getIcon.mock.calls.map(({ arguments: args }) => args[0].slug).sort(), ["gmail", "google", "slack"]);

  const slackInitialBox = slackCard.find((node) => node.type === "View" && node.props.testID === "composio-app-initial");
  assert.equal(slackInitialBox.props.style.borderRadius, 18);
  assert.equal(slackCard.findAllByType("Image").length, 0);
  assert.equal(slackCard.findAllByType("Text").some((node) => node.props.children === "S"), true);

  await screen.press("Gmail");
  await screen.waitForText("composioNoAccounts");
  const gmailModal = screen.find("Modal", { title: "Gmail" });
  const [detailImage] = gmailModal.findAllByType("Image");
  assert.equal(detailImage?.props.source.uri, fixtureIconUri);
  assert.equal(detailImage.props.style.width, 15);
  assert.equal(getIcon.mock.callCount(), 3);

  await act(async () => gmailModal.props.onOpenChange(false));
  assert.equal(Boolean(screen.find("Modal", { title: "Gmail" })), false);
  await screen.press("slack");
  await screen.waitForText("composioNoAccounts");
  const slackModal = screen.find("Modal", { title: "slack" });
  assert.equal(slackModal.findAllByType("Image").length, 0);
  assert.equal(slackModal.findAllByType("Text").some((node) => node.props.children === "S"), true);
  assert.equal(getIcon.mock.callCount(), 3);
});

test("Composio connected apps section hides when empty and shows a brief error without blocking the catalog", async (t) => {
  const screen = mountScreen(t);
  const { composioHandlers } = screen.mocks;
  composioHandlers.set("switchboard.composio.status", async () => ({ state: "connected", mode: "project" }));
  composioHandlers.set("switchboard.composio.toolkits", async () => ({ items: [{ slug: "gmail", name: "Gmail" }] }));
  composioHandlers.set("switchboard.composio.connected-apps", async () => ({ items: [], incomplete: false }));

  await screen.render(screen.ready("one"));
  await screen.waitForText("Gmail");
  assert.equal(Boolean(screen.find("View", { testID: "composio-connected-apps" })), false);
  assert.equal(Boolean(screen.text("composioConnectedApps")), false);
  assert.equal(Boolean(screen.find("Text", { testID: "composio-connected-error" })), false);

  const errorScreen = mountScreen(t);
  composioHandlers.set("switchboard.composio.connected-apps", async () => { throw new Error("fixture connected apps failure"); });
  await errorScreen.render(errorScreen.ready("one"));
  await errorScreen.waitForText("composioConnectedAppsError");
  await errorScreen.waitForText("Gmail");
  assert.ok(errorScreen.find("Text", { testID: "composio-connected-error" }));
  assert.equal(Boolean(errorScreen.find("View", { testID: "composio-connected-apps" })), false);
});

test("Composio connected apps show icon cards, singular/plural account counts, incomplete notice, and open detail view", { timeout: 5000 }, async (t) => {
  const screen = mountScreen(t);
  const { composioHandlers } = screen.mocks;
  composioHandlers.set("switchboard.composio.status", async () => ({ state: "connected", mode: "project" }));
  composioHandlers.set("switchboard.composio.toolkits", async () => ({ items: [{ slug: "notion", name: "Notion" }] }));
  composioHandlers.set("switchboard.composio.connected-apps", async () => ({
    items: [
      { slug: "gmail", name: "Gmail", accounts: 1 },
      { slug: "slack", name: "slack", accounts: 2 },
    ],
    incomplete: true,
  }));
  composioHandlers.set("switchboard.composio.icon", async ({ slug }) => slug === "gmail" ? { png: fixtureIconPng } : {});
  composioHandlers.set("switchboard.composio.tools", async () => ({ tools: [], hasMore: false }));
  composioHandlers.set("switchboard.composio.accounts", async () => ({ accounts: [], incomplete: false }));

  await screen.render(screen.ready("one"));
  await screen.waitForText("composioConnectedApps");
  await screen.waitForText("Notion");
  await screen.waitFor(() => screen.find("View", { testID: "composio-app-icon" }));

  const connectedGrid = () => screen.find("View", { testID: "composio-connected-grid" });
  const connectedCards = () => connectedGrid().findAll((node) => node.type === "Pressable" && node.props.testID === "composio-connected-app-card");
  assert.equal(connectedCards().length, 2);

  const [gmailCard, slackCard] = connectedCards();
  assert.equal(gmailCard.findAllByType("Image")[0]?.props.source.uri, fixtureIconUri);
  assert.ok(gmailCard.findAllByType("Text").some((node) => node.props.children === "composioConnectedAccountOne"));
  assert.equal(slackCard.findAll((node) => node.type === "View" && node.props.testID === "composio-app-initial").length, 1);
  assert.ok(slackCard.findAllByType("Text").some((node) => node.props.children === "S"));
  assert.ok(slackCard.findAllByType("Text").some((node) => node.props.children === "composioConnectedAccountMany 2"));
  assert.ok(screen.find("Text", { testID: "composio-connected-incomplete" }));
  assert.ok(screen.text("composioConnectedAppsIncomplete"));

  const { en, "zh-CN": zh } = messages.resources;
  assert.equal(en.composioConnectedAccountOne, "1 account");
  assert.equal(en.composioConnectedAccountMany, "{{total}} accounts");
  assert.equal(zh.composioConnectedAccountOne, "1 个账号");
  assert.equal(zh.composioConnectedAccountMany, "{{total}} 个账号");

  // Connected apps grid uses the same responsive breakpoints as the catalog grid.
  assert.equal(connectedCards()[0].props.style({ pressed: false }).width, "100%");
  await act(async () => connectedGrid().props.onLayout({ nativeEvent: { layout: { width: 900 } } }));
  assert.equal(connectedCards()[0].props.style({ pressed: false }).width, 444);
  await act(async () => connectedGrid().props.onLayout({ nativeEvent: { layout: { width: 1200 } } }));
  assert.equal(connectedCards()[0].props.style({ pressed: false }).width, 392);

  // Clicking a connected app card opens the same app detail modal.
  await act(async () => gmailCard.props.onPress());
  await screen.waitForText("composioNoAccounts");
  const detailModal = screen.find("Modal", { title: "Gmail" });
  assert.equal(detailModal?.findAllByType("Image")[0]?.props.source.uri, fixtureIconUri);
});

test("Composio connected apps refresh after connecting or disconnecting an account in the detail view", async (t) => {
  const screen = mountScreen(t);
  const { composioHandlers } = screen.mocks;
  const poll = captureComposioPoll(t);
  let accountList = [{ id: "acc-1", slug: "gmail", state: "connected", alias: "Personal" }];
  let connectedReads = 0;
  composioHandlers.set("switchboard.composio.status", async () => ({ state: "connected", mode: "project" }));
  composioHandlers.set("switchboard.composio.toolkits", async () => ({ items: [{ slug: "gmail", name: "Gmail" }] }));
  composioHandlers.set("switchboard.composio.connected-apps", async () => {
    connectedReads += 1;
    return {
      items: accountList.length ? [{ slug: "gmail", name: "Gmail", accounts: accountList.length }] : [],
      incomplete: false,
    };
  });
  composioHandlers.set("switchboard.composio.tools", async () => ({ tools: [], hasMore: false }));
  composioHandlers.set("switchboard.composio.accounts", async () => ({ accounts: accountList, incomplete: false }));
  composioHandlers.set("switchboard.composio.accounts.connect", async () => ({
    url: "https://connect.composio.dev/link/fixture",
    accountId: "acc-2",
  }));
  composioHandlers.set("switchboard.composio.accounts.remove", async ({ accountId }) => {
    accountList = accountList.filter((item) => item.id !== accountId);
    return { ok: true };
  });

  await screen.render(screen.ready("one"));
  await screen.waitForText("composioConnectedAccountOne");
  const initialReads = connectedReads;

  // Open detail modal via the connected app card and connect a second account.
  await act(async () => screen.find("Pressable", { testID: "composio-connected-app-card" }).props.onPress());
  await screen.waitForText("Personal");
  await screen.press("composioConnect");
  await screen.waitForText("composioOpenAuth");
  await screen.press("composioOpenAuth");
  accountList = [...accountList, { id: "acc-2", slug: "gmail", state: "connected", alias: "Work" }];
  await act(async () => poll()());
  await screen.waitForText("Work");
  assert.ok(connectedReads > initialReads);

  await act(async () => screen.find("Modal", { title: "Gmail" }).props.onOpenChange(false));
  await screen.waitForText("composioConnectedAccountMany 2");

  // Reopen detail modal and disconnect an account inline; connected apps should refresh back to 1 account.
  const readsBeforeRemove = connectedReads;
  await act(async () => screen.find("Pressable", { testID: "composio-connected-app-card" }).props.onPress());
  await screen.waitForText("Personal");
  await screen.press("composioRemove");
  await screen.waitForText("composioRemoveWarning");
  assert.equal(screen.findAll("Modal").length, 1);
  await screen.press("composioRemove");
  assert.ok(connectedReads > readsBeforeRemove);

  await act(async () => screen.find("Modal", { title: "Gmail" }).props.onOpenChange(false));
  await screen.waitForText("composioConnectedAccountOne");
});

test("Composio connected apps refresh when returning from detail view before the next poll tick", async (t) => {
  const screen = mountScreen(t);
  const { composioHandlers } = screen.mocks;
  captureComposioPoll(t);
  let connected = false;
  let connectedReads = 0;
  composioHandlers.set("switchboard.composio.status", async () => ({ state: "connected", mode: "project" }));
  composioHandlers.set("switchboard.composio.toolkits", async () => ({ items: [{ slug: "gmail", name: "Gmail" }] }));
  composioHandlers.set("switchboard.composio.connected-apps", async () => {
    connectedReads += 1;
    return { items: connected ? [{ slug: "gmail", name: "Gmail", accounts: 1 }] : [], incomplete: false };
  });
  composioHandlers.set("switchboard.composio.tools", async () => ({ tools: [], hasMore: false }));
  composioHandlers.set("switchboard.composio.accounts", async () => ({ accounts: [], incomplete: false }));
  composioHandlers.set("switchboard.composio.accounts.connect", async () => ({
    url: "https://connect.composio.dev/link/fixture",
    accountId: "acc-new",
  }));

  await screen.render(screen.ready("one"));
  await screen.waitForText("Gmail");
  await screen.press("Gmail");
  await screen.waitForText("composioNoAccounts");
  await screen.press("composioConnect");
  await screen.waitForText("composioOpenAuth");
  await screen.press("composioOpenAuth");

  // Upstream finishes authorization before the next 4s poll tick, and the user closes the modal immediately.
  connected = true;
  const readsBeforeBack = connectedReads;
  await act(async () => screen.find("Modal", { title: "Gmail" }).props.onOpenChange(false));
  await screen.waitForText("composioConnectedAccountOne");
  assert.ok(connectedReads > readsBeforeBack);
});

test("Composio connected apps show the incomplete notice even when items is empty", async (t) => {
  const screen = mountScreen(t);
  const { composioHandlers } = screen.mocks;
  composioHandlers.set("switchboard.composio.status", async () => ({ state: "connected", mode: "project" }));
  composioHandlers.set("switchboard.composio.toolkits", async () => ({ items: [{ slug: "gmail", name: "Gmail" }] }));
  composioHandlers.set("switchboard.composio.connected-apps", async () => ({ items: [], incomplete: true }));

  await screen.render(screen.ready("one"));
  await screen.waitForText("Gmail");
  await screen.waitForText("composioConnectedAppsIncomplete");
  assert.ok(screen.find("Text", { testID: "composio-connected-incomplete" }));
  assert.equal(Boolean(screen.find("View", { testID: "composio-connected-grid" })), false);
  assert.equal(Boolean(screen.find("Pressable", { testID: "composio-connected-app-card" })), false);
});
