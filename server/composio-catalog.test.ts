import assert from "node:assert/strict";
import { test } from "node:test";
import {
  composioAccountsRpc, composioConnectedAppsRpc, composioConnectRpc, composioKeyRpc, composioLogoutRpc,
  composioRemoveRpc, composioRenameRpc, composioStartRpc, composioStatusRpc, composioToolkitsRpc, composioToolsRpc,
} from "../shared/composio-contracts.ts";
import { composioFixture } from "./fixtures/composio.ts";
import { oauthHome } from "./fixtures/oauth.ts";
import { gate, runtime } from "./fixtures/composio-runtime.ts";

test("Composio account RPCs discard responses parsed after logout", { timeout: 5000 }, async (t) => {
  const fixture = composioFixture(t);
  const { home } = await oauthHome(t);
  const app = runtime(t, home);
  const visible: unknown[] = [];
  for (const run of [
    () => app.rpc(composioAccountsRpc, { slug: "gmail" }),
    () => app.rpc(composioConnectedAppsRpc, {}),
    () => app.rpc(composioConnectRpc, { slug: "gmail" }),
    () => app.rpc(composioRemoveRpc, { slug: "gmail", accountId: "account-fixture" }),
    () => app.rpc(composioRenameRpc, { slug: "gmail", accountId: "account-fixture", alias: "new" }),
  ]) {
    await app.rpc(composioKeyRpc, { apiKey: fixture.secrets.project });
    const entered = gate();
    const resume = gate();
    const original = Response.prototype.json;
    const hold = t.mock.method(Response.prototype, "json", async function (this: Response) {
      const body = await original.call(this);
      if (body.items || body.redirect_url) {
        entered.resolve();
        await resume.promise;
      }
      return body;
    });
    const result = run();
    const checked = assert.rejects(result, (error: Error) => {
      visible.push(error.message);
      return error.message === "composioUnavailable";
    });
    void checked.catch(() => {});
    try {
      await entered.promise;
      await app.rpc(composioLogoutRpc, {});
      resume.resolve();
      await checked;
    } finally {
      resume.resolve();
      hold.mock.restore();
    }
  }
  assert.ok(!fixture.calls.some(({ path }) => path.startsWith("/connected_accounts/")));
  assert.ok(!JSON.stringify(visible).includes(fixture.secrets.project));
});

test("Composio compares canonical authorization and session URLs before returning a link", async (t) => {
  const fixture = composioFixture(t);
  const { home } = await oauthHome(t);
  const app = runtime(t, home);
  const log = t.mock.method(console, "error", () => {});
  fixture.state.invalidUrl = fixture.mcpUrl(1).replace("https://tool-router.composio.dev", "HTTPS://TOOL-ROUTER.COMPOSIO.DEV:443");
  await app.rpc(composioKeyRpc, { apiKey: fixture.secrets.project });
  fixture.state.authorization = fixture.authorization.replace("https://", "HTTPS://");
  assert.equal((await app.rpc(composioConnectRpc, { slug: "gmail" })).url, fixture.authorization);
  fixture.state.authorization = fixture.mcpUrl(1);
  await assert.rejects(app.rpc(composioConnectRpc, { slug: "gmail" }), /^Error: composioUnavailable$/);
  assert.ok(!JSON.stringify(log.mock.calls).includes(fixture.mcpUrl(1)));
});

test("Composio tools report a further page without exposing the cursor", async (t) => {
  const fixture = composioFixture(t);
  const { home } = await oauthHome(t);
  const app = runtime(t, home);
  await app.rpc(composioKeyRpc, { apiKey: fixture.secrets.project });
  const complete = await app.rpc(composioToolsRpc, { slug: "gmail" });
  fixture.state.toolsCursor = fixture.secrets.provider;
  const partial = await app.rpc(composioToolsRpc, { slug: "gmail" });
  assert.deepEqual(complete, { tools: [{ slug: "GMAIL_SEND", name: "Send", description: undefined }], hasMore: false });
  assert.deepEqual(partial, { ...complete, hasMore: true });
  assert.ok(!JSON.stringify(partial).includes(fixture.secrets.provider));
  assert.equal(fixture.calls.filter(({ path }) => path === "/tools").length, 2);
});

test("Composio loads the first page of a large toolkit and reports more tools", async (t) => {
  const fixture = composioFixture(t);
  const { home } = await oauthHome(t);
  const app = runtime(t, home);
  const log = t.mock.method(console, "error", () => {});
  await app.rpc(composioKeyRpc, { apiKey: fixture.secrets.project });
  const result = await app.rpc(composioToolsRpc, { slug: "github" });
  assert.equal(result.tools.length, 50);
  assert.equal(result.tools[0]?.slug, "GITHUB_TOOL_1");
  assert.equal(result.hasMore, true);
  assert.equal(fixture.calls.filter(({ path }) => path === "/tools").length, 1);
  assert.equal(log.mock.callCount(), 0);
  for (const value of Object.values(fixture.secrets)) assert.ok(!JSON.stringify(result).includes(value));
});

test("Composio caps account pages and rows, and verifies ownership before mutations", async (t) => {
  const fixture = composioFixture(t);
  const { home } = await oauthHome(t);
  const app = runtime(t, home);
  const log = t.mock.method(console, "error", () => {});
  const target = { id: "account-fixture", toolkit: { slug: "gmail" }, status: "ACTIVE" };
  await app.rpc(composioKeyRpc, { apiKey: fixture.secrets.project });
  const pageCount = () => fixture.calls.filter(({ path }) => path === "/connected_accounts").length;
  fixture.state.accountsPage = (cursor) => {
    const page = Number(cursor) + 1;
    return { items: [page === 1 ? target : {}], next_cursor: page <= 20 ? String(page) : undefined };
  };
  const listed = await app.rpc(composioAccountsRpc, { slug: "gmail" });
  assert.deepEqual(listed.accounts.map(({ id }) => id), [target.id]);
  assert.equal(listed.incomplete, true);
  assert.equal(pageCount(), 20);
  assert.deepEqual(await app.rpc(composioRenameRpc, { slug: "gmail", accountId: target.id, alias: "new" }), { ok: true });
  assert.equal(pageCount(), 21);
  fixture.state.accountsPage = (cursor) => cursor
    ? { items: [target] } : { items: Array(1000).fill({ toolkit: { slug: "other" } }), next_cursor: "next" };
  await assert.rejects(app.rpc(composioRemoveRpc, { slug: "gmail", accountId: target.id }), /^Error: composioUnavailable$/);
  assert.equal(pageCount(), 22);
  assert.ok(!fixture.calls.some(({ method }) => method === "DELETE"));
  assert.ok(!JSON.stringify([listed, log.mock.calls]).includes(fixture.secrets.project));
});

test("Composio connected apps count only ACTIVE accounts, sort by name, and return only public fields", async (t) => {
  const fixture = composioFixture(t);
  const { home } = await oauthHome(t);
  const app = runtime(t, home);
  const log = t.mock.method(console, "error", () => {});
  await app.rpc(composioStartRpc, {});
  fixture.state.login = "linked";
  assert.equal((await app.rpc(composioStatusRpc, {})).state, "connected");
  fixture.state.toolkitNames.set("gmail", "A Mail");
  const active = (slug: string) => ({
    toolkit: { slug }, status: "ACTIVE", alias: fixture.secrets.cli,
    data: { access_token: fixture.secrets.provider },
    state: { val: { refresh_token: fixture.secrets.user } },
  });
  fixture.state.accountsPage = (cursor) => cursor === "second"
    ? { items: [active("gmail"), active("missing")] }
    : {
      items: [
        active("github"), active("gmail"), active("../not-a-slug"),
        { ...active("gmail"), status: "PENDING" }, { ...active("failed-app"), status: "FAILED" },
      ],
      next_cursor: "second",
    };
  const result = await app.rpcRaw("switchboard.composio.connected-apps", {});
  assert.deepEqual(result, {
    items: [
      { slug: "gmail", name: "A Mail", accounts: 2 },
      { slug: "github", name: "GitHub", accounts: 1 },
      { slug: "missing", name: "missing", accounts: 1 },
    ],
    incomplete: false,
  });
  const pages = fixture.calls.filter(({ path }) => path === "/connected_accounts");
  assert.deepEqual(pages.map(({ method, params }) => [method, Object.fromEntries(params)]), [
    ["GET", { limit: "50", user_ids: "consumer-fixture" }],
    ["GET", { limit: "50", user_ids: "consumer-fixture", cursor: "second" }],
  ]);
  assert.deepEqual(await app.rpc(composioConnectedAppsRpc, {}), result);
  const details = fixture.calls.filter(({ path }) => path.startsWith("/toolkits/"));
  assert.deepEqual(details.map(({ method, path }) => [method, path]), [
    ["GET", "/toolkits/github"], ["GET", "/toolkits/gmail"], ["GET", "/toolkits/missing"], ["GET", "/toolkits/missing"],
  ]);
  assert.equal(fixture.logoCalls.length, 0);
  assert.equal(log.mock.callCount(), 0);
  const visible = JSON.stringify([result, log.mock.calls]);
  for (const value of [...Object.values(fixture.secrets), fixture.mcpUrl(1)]) assert.ok(!visible.includes(value));
});

test("Composio connected apps report incomplete at the account page and row limits", async (t) => {
  const fixture = composioFixture(t);
  const { home } = await oauthHome(t);
  const app = runtime(t, home);
  await app.rpc(composioKeyRpc, { apiKey: fixture.secrets.project });
  const active = { toolkit: { slug: "gmail" }, status: "ACTIVE" };
  const pages = () => fixture.calls.filter(({ path }) => path === "/connected_accounts").length;
  fixture.state.accountsPage = (cursor) => ({ items: [active], next_cursor: String(Number(cursor) + 1) });
  const pageLimited = await app.rpc(composioConnectedAppsRpc, {});
  assert.equal(pages(), 20);
  assert.deepEqual(pageLimited.items.map(({ accounts }) => accounts), [20]);
  assert.equal(pageLimited.incomplete, true);

  fixture.state.accountsPage = () => ({ items: Array(1001).fill(active) });
  const rowLimited = await app.rpc(composioConnectedAppsRpc, {});
  assert.equal(pages(), 21);
  assert.deepEqual(rowLimited.items.map(({ accounts }) => accounts), [1000]);
  assert.equal(rowLimited.incomplete, true);

  fixture.state.accountsPage = () => ({ items: Array(1000).fill(active) });
  const complete = await app.rpc(composioConnectedAppsRpc, {});
  assert.equal(pages(), 22);
  assert.deepEqual(complete, { ...rowLimited, incomplete: false });
});

test("Composio connected apps reject signed-out and invalid sessions like accounts", async (t) => {
  const fixture = composioFixture(t);
  const { home } = await oauthHome(t);
  const app = runtime(t, home);
  const log = t.mock.method(console, "error", () => {});
  const error = { message: "composioUnavailable" };
  await assert.rejects(app.rpc(composioAccountsRpc, { slug: "gmail" }), error);
  await assert.rejects(app.rpc(composioConnectedAppsRpc, {}), error);
  assert.equal(fixture.calls.length, 0);

  await app.rpc(composioKeyRpc, { apiKey: fixture.secrets.project });
  fixture.state.beforeResponse = (path) => {
    if (path === "/toolkits/gmail") fixture.state.invalidKey = true;
  };
  await assert.rejects(app.rpc(composioConnectedAppsRpc, {}), error);
  assert.equal((await app.rpc(composioStatusRpc, {})).state, "invalid");
  await assert.rejects(app.rpc(composioAccountsRpc, { slug: "gmail" }), error);
  await assert.rejects(app.rpc(composioConnectedAppsRpc, {}), error);
  assert.deepEqual(log.mock.calls.map(({ arguments: args }) => args), [
    ["[switchboard] composio relogin"], ["[switchboard] composio relogin"],
    ["[switchboard] composio relogin 401"], ["[switchboard] composio relogin"], ["[switchboard] composio relogin"],
  ]);
});

test("Composio connected apps discard toolkit details from a previous login", { timeout: 5000 }, async (t) => {
  const fixture = composioFixture(t);
  const { home } = await oauthHome(t);
  const app = runtime(t, home);
  await app.rpc(composioKeyRpc, { apiKey: fixture.secrets.project });
  const entered = gate();
  const resume = gate();
  const original = Response.prototype.json;
  const hold = t.mock.method(Response.prototype, "json", async function (this: Response) {
    const body = await original.call(this);
    if (body.name === "Before logout") {
      entered.resolve();
      await resume.promise;
    }
    return body;
  });
  fixture.state.toolkitNames.set("gmail", "Before logout");
  const checked = assert.rejects(app.rpc(composioConnectedAppsRpc, {}), { message: "composioUnavailable" });
  void checked.catch(() => {});
  try {
    await entered.promise;
    await app.rpc(composioLogoutRpc, {});
    await app.rpc(composioKeyRpc, { apiKey: fixture.secrets.project });
    resume.resolve();
    await checked;
  } finally {
    resume.resolve();
    hold.mock.restore();
  }
  fixture.state.toolkitNames.set("gmail", "After login");
  const result = await app.rpc(composioConnectedAppsRpc, {});
  assert.deepEqual(result.items.map(({ name }) => name), ["After login"]);
});

test("Composio loads the app catalog without a search term after browser sign-in", async (t) => {
  const fixture = composioFixture(t);
  const { home } = await oauthHome(t);
  const app = runtime(t, home);
  const log = t.mock.method(console, "error", () => {});
  await app.rpc(composioStartRpc, {});
  fixture.state.login = "linked";
  assert.equal((await app.rpc(composioStatusRpc, {})).state, "connected");
  for (const search of ["", " \t "]) {
    const page = await app.rpc(composioToolkitsRpc, { search });
    assert.equal(page.items[0]?.slug, "gmail");
    assert.equal(page.cursor, "page-two");
    assert.equal(fixture.calls.at(-1)?.params.has("search"), false);
    for (const value of [...Object.values(fixture.secrets), fixture.mcpUrl(1)]) {
      assert.ok(!JSON.stringify(page).includes(value));
    }
  }
  assert.equal(log.mock.callCount(), 0);
});

test("Composio lists apps without requesting any logos", { timeout: 5000 }, async (t) => {
  const fixture = composioFixture(t);
  const { home } = await oauthHome(t);
  const app = runtime(t, home);
  await app.rpc(composioKeyRpc, { apiKey: fixture.secrets.project });

  const catalog = await app.rpcRaw(composioToolkitsRpc.name, { search: "" }) as { items: object[] };
  const connected = await app.rpcRaw(composioConnectedAppsRpc.name, {}) as { items: object[] };
  assert.ok(catalog.items.length > 0 && connected.items.length > 0);
  assert.ok([...catalog.items, ...connected.items].every((item) => !("icon" in item)));
  assert.equal(fixture.logoCalls.length, 0);
});

for (const [label, slugs, expected] of [
  ["limits a page to 50 toolkits", Array.from({ length: 51 }, (_, index) => "toolkit-" + index),
    Array.from({ length: 50 }, (_, index) => "toolkit-" + index)],
  ["deduplicates a page by slug", ["gmail", "slack", "gmail"], ["gmail", "slack"]],
] as const) {
  test("Composio " + label, async (t) => {
    const fixture = composioFixture(t);
    const { home } = await oauthHome(t);
    const app = runtime(t, home);
    fixture.state.toolkitSlugs = [...slugs];
    await app.rpc(composioKeyRpc, { apiKey: fixture.secrets.project });
    const { items, cursor } = await app.rpc(composioToolkitsRpc, { search: "" });
    assert.deepEqual(items.map(({ slug }) => slug), expected);
    assert.equal(cursor, "page-two");
    assert.equal(fixture.logoCalls.length, 0);
    for (const value of Object.values(fixture.secrets)) assert.ok(!JSON.stringify(items).includes(value));
  });
}

test("Composio catalog paginates search, filters upstream fields, retries links, and supports rename and idempotent remove", async (t) => {
  const fixture = composioFixture(t);
  const { home } = await oauthHome(t);
  const app = runtime(t, home);
  const log = t.mock.method(console, "error", () => {});
  await app.rpc(composioKeyRpc, { apiKey: fixture.secrets.project });
  const page = await app.rpc(composioToolkitsRpc, { search: "mail" });
  assert.equal(page.items[0]?.name, "Gmail");
  assert.equal(page.items[0]?.description, undefined);
  assert.equal(page.cursor, "page-two");
  const more = await app.rpc(composioToolkitsRpc, { search: " mail ", cursor: page.cursor });
  assert.equal(more.items[0]?.slug, "github");
  assert.equal(fixture.calls.at(-1)?.params.get("search"), "mail");
  assert.equal(fixture.calls.at(-1)?.params.get("limit"), "50");
  const tools = await app.rpc(composioToolsRpc, { slug: "gmail" });
  assert.equal(tools.tools[0]?.name, "Send");
  assert.equal(fixture.calls.at(-1)?.params.get("toolkit_slug"), "gmail");
  assert.equal(fixture.calls.at(-1)?.params.get("limit"), "50");
  fixture.state.missing.add(1);
  const link = await app.rpc(composioConnectRpc, { slug: "gmail", alias: "work" });
  assert.deepEqual(link, { url: fixture.authorization, accountId: "account-fixture" });
  assert.equal(fixture.state.sessions, 2);
  assert.deepEqual(fixture.calls.at(-1)?.body, { toolkit: "gmail", alias: "work" });
  assert.deepEqual(await app.rpc(composioRenameRpc, { slug: "gmail", accountId: link.accountId, alias: "new" }), { ok: true });
  const list = await app.rpc(composioAccountsRpc, { slug: "gmail" });
  assert.deepEqual(list.accounts, [{ id: "account-fixture", slug: "gmail", alias: "new", name: "Test account", state: "connected" }]);
  fixture.state.removeStatus = 404;
  assert.deepEqual(await app.rpc(composioRemoveRpc, { slug: "gmail", accountId: link.accountId }), { ok: true });
  assert.equal(fixture.calls.at(-1)?.params.get("revoke_on_delete"), "true");
  fixture.state.invalidKey = true;
  await assert.rejects(app.rpc(composioToolkitsRpc, { search: "mail" }), /^Error: composioUnavailable$/);
  const state = await app.rpc(composioStatusRpc, {});
  assert.equal(state.state, "invalid");
  const visible = JSON.stringify([page, more, tools, link, list, state, log.mock.calls]);
  for (const value of [...Object.values(fixture.secrets), fixture.mcpUrl(1), fixture.mcpUrl(2)]) assert.ok(!visible.includes(value));
});
