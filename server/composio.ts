import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { customFetch } from "oauth4webapi";
import { z } from "zod";
import { accountId as accountIdSchema, itemSlug, type ComposioAccount, type ComposioConnectedApp, type ComposioStatus, type ComposioToolkit } from "../shared/composio-contracts.ts";
import { isRecord } from "../shared/switchboard.ts";
import { nodeAbortSignal } from "./abort-signal.ts";
import { isComposioUrl } from "./composio-url.ts";
import { OAuthFailure, oauthFetch } from "./oauth-discovery.ts";
import type { ComposioRecord, CredentialStore } from "./store.ts";

const API_ORIGIN = "https://backend.composio.dev";
const API = API_ORIGIN + "/api/v3.1";
const LOGIN_LIFETIME = 10 * 60_000;
const limit = () => nodeAbortSignal.timeout(25_000);
const cleanupLimit = () => nodeAbortSignal.timeout(3_000);
const wireValue = z.string().regex(/^[\x21-\x7e]+$/).max(512);
const MAX_ACCOUNT_PAGES = 20;
const MAX_ACCOUNT_ROWS = 1000;
const TOOLKIT_PAGE_SIZE = 50;
const TOOLKIT_NAME_CONCURRENCY = 8;
const TOOLKIT_NAME_CACHE_SIZE = MAX_ACCOUNT_ROWS;
type Session = NonNullable<ComposioRecord["session"]>;
type Pending = { id: string; view: NonNullable<ComposioStatus["login"]> };

class ComposioError extends Error {
  constructor(readonly category: "network" | "protocol" | "relogin" | "upstream" | "unavailable", readonly status?: number) {
    super("composioUnavailable");
  }
}
export function logComposioFailure(error: unknown) {
  const failure = error instanceof ComposioError ? error : undefined;
  const status = failure?.status;
  console.error("[switchboard] composio " + (failure?.category ?? "unavailable") + (status === undefined ? "" : " " + status));
}

function credentials(record: ComposioRecord): Record<string, string> {
  return record.mode === "project" ? { "x-api-key": record.apiKey } : {
    "x-user-api-key": record.apiKey, "x-org-id": record.orgId, "x-project-id": record.projectId,
  };
}

async function request(path: string, options: {
  method?: string; headers?: Record<string, string>; body?: object; signal: AbortSignal;
}) {
  const { method, headers, body, signal } = options;
  try {
    return await oauthFetch(API_ORIGIN, signal)[customFetch](API + path, {
      method, headers: { Accept: "application/json", ...headers, ...(body && { "Content-Type": "application/json" }) },
      body: body && JSON.stringify(body),
    });
  } catch (error) {
    throw new ComposioError(error instanceof OAuthFailure ? "protocol" : "network");
  }
}

async function json(response: Response): Promise<unknown> {
  if (!response.ok) throw new ComposioError(response.status === 401 ? "relogin" : "upstream", response.status);
  try {
    return await response.json();
  } catch {
    throw new ComposioError("protocol");
  }
}

function read<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new ComposioError("protocol");
  return parsed.data;
}

function display(record: ComposioRecord, value: unknown, max = 240): string | undefined {
  if (typeof value !== "string" || !value.trim()) return;
  if (value.includes(record.apiKey) || (record.session && value.includes(record.session.mcpUrl))
    || /(?:uak_|ak_|[?&]cliKey=)/i.test(value)) return;
  return value.trim().slice(0, max);
}

async function deleteSession(record: ComposioRecord, id: string, signal: AbortSignal) {
  try {
    const response = await request("/tool_router/session/" + encodeURIComponent(id), {
      method: "DELETE", signal, headers: credentials(record),
    });
    if (!response.ok && response.status !== 404) throw new ComposioError("upstream", response.status);
  } catch (error) { logComposioFailure(error); }
}

async function revokeKey(apiKey: string, signal: AbortSignal) {
  try {
    const revoke = () => request("/api_key_revocation", { method: "POST", signal, body: { api_keys: [apiKey] } });
    let response = await revoke();
    if (response.status === 500) response = await revoke();
    if (!response.ok) throw new ComposioError("upstream", response.status);
  } catch (error) { logComposioFailure(error); }
}

async function createSession(record: ComposioRecord, signal: AbortSignal, commit: (session: Session) => Promise<void>) {
  const result = await json(await request("/tool_router/session", {
    method: "POST", signal, headers: credentials(record), body: {
      user_id: record.userId,
      manage_connections: { enable: true, enable_connection_removal: false },
      multi_account: { enable: true, max_accounts_per_toolkit: 5 },
    },
  }));
  const { session_id: id } = read(z.object({ session_id: wireValue }), result);
  try {
    const { mcp } = read(z.object({ mcp: z.object({ url: z.string().refine(isComposioUrl) }) }), result);
    await commit({ id, mcpUrl: mcp.url });
  } catch (error) {
    await deleteSession(record, id, cleanupLimit());
    throw error;
  }
}

export function createComposio(store: CredentialStore, abortRequests: () => void) {
  let pending: Pending | undefined;
  let work: Promise<unknown> | undefined;
  let poll: Promise<void> | undefined;
  let creating: Promise<void> | undefined;
  let retiring: Promise<unknown> | undefined;
  let stopped = false;
  let loginInvalid = false;
  let activeGeneration: string | undefined;
  const toolkitNames = new Map<string, string>();

  const unavailable = () => new ComposioError("unavailable");
  const generation = () => activeGeneration ??= store.data?.composio?.generation ?? randomUUID();
  const current = () => stopped || retiring ? undefined : store.data?.composio;
  const canRoute = () => { const record = current(); return Boolean(record && !record.problem); };
  // assertGeneration guards returned results; store.update's beforeCommit re-checks before replacing the file.
  // Signing in again after logout is a new generation, even with the same key.
  const assertGeneration = (expected: string) => {
    if (expected !== generation() || stopped || retiring) throw unavailable();
  };
  const readyRecord = async (expected: string) => {
    await store.ready;
    assertGeneration(expected);
    const record = current();
    if (!record || record.problem) throw new ComposioError("relogin");
    return record;
  };

  async function signIn<T>(operation: (signal: AbortSignal) => Promise<T>) {
    await store.ready;
    if (stopped || retiring || work || poll || !store.data || canRoute()) throw unavailable();
    pending = undefined;
    loginInvalid = false;
    const flight = operation(limit());
    work = flight;
    try {
      return await flight;
    } finally {
      work = undefined;
    }
  }

  async function save(record: ComposioRecord, signal: AbortSignal, expiresAt = Infinity) {
    const assertActive = () => {
      if (signal.aborted || stopped || retiring || Date.now() >= expiresAt) throw unavailable();
    };
    await createSession(record, signal, async (session) => {
      assertActive();
      const previous = store.data?.composio;
      if (previous) {
        activeGeneration = randomUUID();
        abortRequests();
        await retire(previous, record.apiKey);
        assertActive();
      }
      const nextGeneration = randomUUID();
      await store.update((data) => ({
        ...data, composio: { ...record, session, generation: nextGeneration },
        ...(record.mode === "project" && { composioUserId: record.userId }),
      }), assertActive);
      if (!stopped && !retiring) {
        activeGeneration = nextGeneration;
      toolkitNames.clear();
        abortRequests();
      }
    });
  }

  function start() {
    return signIn(async (signal) => {
      const result = read(z.object({ id: wireValue, code: z.string().min(1).max(64), expiresAt: z.iso.datetime({ offset: true }) }),
        await json(await request("/cli/create-session", { method: "POST", body: { scope: "user" }, signal })));
      const expiresAt = Math.min(Date.parse(result.expiresAt), Date.now() + LOGIN_LIFETIME);
      if (expiresAt <= Date.now() || result.code.includes(result.id) || /(?:uak_|ak_)/i.test(result.code)) {
        throw new ComposioError("protocol");
      }
      if (stopped || retiring || signal.aborted) throw unavailable();
      const url = new URL("https://dashboard.composio.dev/");
      url.searchParams.set("cliKey", result.id);
      pending = { id: result.id, view: { code: result.code, url: url.href, expiresAt } };
      return pending.view;
    });
  }

  function pasteKey(input: string) {
    return signIn(async (signal) => {
      const apiKey = read(wireValue.regex(/^ak_.+/), input.trim());
      const userId = store.data?.composioUserId ?? "switchboard_" + randomUUID();
      await save({ mode: "project", apiKey, userId }, signal);
    });
  }

  async function pollLogin(login: Pending) {
    const signal = limit();
    const expiresAt = login.view.expiresAt;
    const assertActive = () => {
      if (signal.aborted || stopped || retiring || Date.now() >= expiresAt) throw unavailable();
    };
    let issuedKey: string | undefined;
    try {
      const result = read(z.object({ status: z.string(), api_key: z.string().nullish() }), await json(await request(
        "/cli/get-session?" + new URLSearchParams({ id: login.id }), { signal },
      )));
      if (result.status === "linked") issuedKey = read(wireValue.regex(/^uak_.+/), result.api_key);
      if (pending !== login || stopped || retiring) return;
      assertActive();
      if (result.status === "pending") return;
      pending = undefined;
      if (!issuedKey) throw new ComposioError("relogin");
      const apiKey = issuedKey;
      const headers = { "x-user-api-key": apiKey };
      const info = read(z.object({
        project: z.object({ org: z.object({ id: wireValue, name: z.string() }) }),
        org_member: z.object({ email: z.string() }),
      }), await json(await request("/auth/session/info", { signal, headers })));
      assertActive();
      const { org } = info.project;
      const project = read(z.object({ project_nano_id: wireValue, consumer_user_id: wireValue }), await json(await request(
        "/org/consumer/project/resolve", { method: "POST", signal, headers: { ...headers, "x-org-id": org.id } },
      )));
      assertActive();
      const record: ComposioRecord = {
        mode: "user", apiKey, userId: project.consumer_user_id, orgId: org.id, projectId: project.project_nano_id,
        account: {},
      };
      const profile = (value: string) => value.includes(login.id) ? undefined : display(record, value);
      record.account = { email: profile(info.org_member.email), org: profile(org.name) };
      await save(record, signal, expiresAt);
      issuedKey = undefined;
    } catch (error) {
      if (stopped || retiring) return;
      logComposioFailure(error);
      if (!issuedKey && pending === login && Date.now() < expiresAt && error instanceof ComposioError
        && (error.category === "network" || (error.status !== undefined && error.status >= 500 && error.status < 600))) return;
      pending = undefined;
      loginInvalid = true;
    } finally {
      if (issuedKey && issuedKey !== store.data?.composio?.apiKey) await revokeKey(issuedKey, cleanupLimit());
    }
  }

  async function status(): Promise<ComposioStatus> {
    await store.ready;
    if (pending && pending.view.expiresAt <= Date.now()) {
      pending = undefined;
      loginInvalid = true;
    }
    // Reading status while pending drives one login poll; concurrent reads share it.
    if (pending && !poll) {
      poll = pollLogin(pending).finally(() => { poll = undefined; });
    }
    if (poll) await poll;
    if (pending) return { state: "pending", login: pending.view };
    const record = current();
    if (!record) return { state: loginInvalid || !store.data ? "invalid" : "signedOut" };
    return { state: record.problem ? "invalid" : "connected", mode: record.mode,
      ...(record.mode === "user" && { account: record.account }) };
  }

  async function markInvalid(expected: string) {
    await store.update((data) => {
      if (!retiring && !stopped && generation() === expected && data.composio && !data.composio.problem) {
        return { ...data, composio: { ...data.composio, problem: "invalid" } };
      }
    });
  }

  async function session(expected: string, rejectedId?: string, signal = limit()): Promise<(ComposioRecord & { session: Session }) | undefined> {
    await store.ready;
    assertGeneration(expected);
    const record = current();
    if (!record || record.problem) return;
    if (record.session && record.session.id !== rejectedId) return { ...record, session: record.session };
    creating ??= (async () => {
      try {
        const assertActive = () => {
          assertGeneration(expected);
          if (signal.aborted) throw unavailable();
        };
        await createSession(record, signal, async (nextSession) => {
          assertActive();
          await store.update((data) => {
            if (data.composio !== record) throw unavailable();
            return { ...data, composio: { ...record, session: nextSession } };
          }, assertActive);
        });
      } catch (error) {
        if (error instanceof ComposioError && error.status === 401) await markInvalid(expected);
        throw error;
      }
    })().finally(() => { creating = undefined; });
    await creating;
    assertGeneration(expected);
    const next = current();
    if (next?.session && !next.problem) return { ...next, session: next.session };
  }

  async function retire(record: ComposioRecord, keepKey?: string, signal?: AbortSignal) {
    if (record.session) await deleteSession(record, record.session.id, signal ?? cleanupLimit());
    if (record.mode !== "user" || record.apiKey === keepKey) return false;
    await revokeKey(record.apiKey, signal ?? cleanupLimit());
    return true;
  }

  // Switch the generation, wait for login, polling and session creation to settle, then close the remote
  // session, revoke the key only in user-key mode, and clear local credentials even if those requests fail.
  // Other in-flight requests are aborted, not awaited; the generation check rejects any late results.
  async function logout(clear?: (remote: Promise<unknown>) => Promise<void>) {
    if (retiring) throw unavailable();
    activeGeneration = randomUUID();
    toolkitNames.clear();
    pending = undefined;
    loginInvalid = false;
    const signal = limit();
    const remote = (async () => {
      await store.ready;
      await Promise.allSettled([work, poll, creating]);
      const record = store.data?.composio;
      return record ? retire(record, undefined, signal) : false;
    })();
    const flight = (async () => {
      if (clear) await clear(remote);
      const revocationRequested = await remote;
      if (!clear && store.data?.composio) await store.update(({ composio: _removed, ...data }) => data);
      return { ok: true as const, revocationRequested };
    })();
    retiring = flight;
    try {
      abortRequests();
      return await flight;
    } finally {
      retiring = undefined;
    }
  }

  async function authenticated(expected: string, record: ComposioRecord, path: string, options: {
    signal: AbortSignal; method?: string; body?: object;
  }) {
    assertGeneration(expected);
    if (!canRoute()) throw unavailable();
    const response = await request(path, { ...options, headers: credentials(record) });
    assertGeneration(expected);
    if (response.status === 401) await markInvalid(expected);
    assertGeneration(expected);
    return response;
  }

  async function toolkits(search: string, cursor?: string) {
    const expected = generation();
    const record = await readyRecord(expected);
    const term = search.trim();
    const query = new URLSearchParams({ limit: String(TOOLKIT_PAGE_SIZE), ...(term && { search: term }), ...(cursor && { cursor }) });
    const body = read(z.object({ items: z.array(z.unknown()), next_cursor: z.string().nullish() }),
      await json(await authenticated(expected, record, "/toolkits?" + query, { signal: limit() })));
    assertGeneration(expected);
    const items: ComposioToolkit[] = [];
    const seen = new Set<string>();
    for (const row of body.items) {
      if (!isRecord(row)) continue;
      const slug = itemSlug.safeParse(display(record, row.slug));
      if (!slug.success || seen.has(slug.data)) continue;
      const meta = isRecord(row.meta) ? row.meta : undefined;
      items.push({ slug: slug.data, name: display(record, row.name) ?? slug.data, description: display(record, meta?.description, 500) });
      seen.add(slug.data);
      if (items.length === TOOLKIT_PAGE_SIZE) break;
    }
    return {
      items,
      cursor: display(record, body.next_cursor, 1024),
    };
  }

  async function tools(slug: string) {
    const expected = generation();
    const record = await readyRecord(expected);
    const query = new URLSearchParams({ limit: "50", toolkit_slug: slug });
    const body = read(z.object({ items: z.array(z.unknown()), next_cursor: z.string().nullish() }),
      await json(await authenticated(expected, record, "/tools?" + query, { signal: limit() })));
    assertGeneration(expected);
    return { hasMore: Boolean(body.next_cursor), tools: body.items.flatMap((row) => {
      if (!isRecord(row)) return [];
      const slug = display(record, row.slug);
      return slug ? [{ slug, name: display(record, row.name) ?? slug, description: display(record, row.description, 500) }] : [];
    }) };
  }

  // true means the scan was truncated: a missing account must stop a change. Only a complete scan proves it is gone.
  async function scanAccounts(expected: string, record: ComposioRecord, signal: AbortSignal,
    visit: (row: Record<string, unknown>) => boolean | void,
  ): Promise<boolean> {
    const seen = new Set<string>();
    let cursor: string | undefined;
    let remaining = MAX_ACCOUNT_ROWS;
    for (let page = 0; page < MAX_ACCOUNT_PAGES && remaining > 0; page++) {
      const query = new URLSearchParams({ limit: "50", user_ids: record.userId, ...(cursor && { cursor }) });
      const body = read(z.object({ items: z.array(z.unknown()), next_cursor: z.string().nullish() }),
        await json(await authenticated(expected, record, "/connected_accounts?" + query, { signal })));
      assertGeneration(expected);
      const rows = body.items.slice(0, remaining);
      if (rows.some((row) => isRecord(row) && visit(row))) return false;
      if (body.items.length > rows.length) break;
      if (!body.next_cursor) return false;
      remaining -= rows.length;
      cursor = display(record, body.next_cursor, 1024);
      if (!cursor || seen.has(cursor)) break;
      seen.add(cursor);
    }
    return true;
  }

  async function listAccounts(expected: string, record: ComposioRecord, slug: string, signal: AbortSignal, accountId?: string) {
    const accounts: ComposioAccount[] = [];
    const incomplete = await scanAccounts(expected, record, signal, (row) => {
      if (!isRecord(row.toolkit) || row.toolkit.slug !== slug) return;
      const id = accountIdSchema.safeParse(display(record, row.id));
      if (!id.success || (accountId !== undefined && id.data !== accountId)) return;
      const details = isRecord(row.state) && isRecord(row.state.val) ? row.state.val : isRecord(row.data) ? row.data : undefined;
      const state = row.status === "ACTIVE" ? "connected"
        : ["INITIATED", "INITIALIZING", "PENDING"].some((status) => status === row.status) ? "pending" : "failed";
      accounts.push({ id: id.data, slug, state, alias: display(record, row.alias), name: display(record, details?.displayName) });
      return accountId !== undefined;
    });
    return { accounts, incomplete };
  }

  async function accounts(slug: string) {
    const expected = generation();
    const result = await listAccounts(expected, await readyRecord(expected), slug, limit());
    assertGeneration(expected);
    return result;
  }

  async function toolkitName(expected: string, record: ComposioRecord, slug: string, signal: AbortSignal) {
    const cached = display(record, toolkitNames.get(slug));
    if (cached) return cached;
    let body: unknown;
    try {
      body = await json(await authenticated(expected, record, "/toolkits/" + slug, { signal }));
    } catch (error) {
      if (!(error instanceof ComposioError) || error.category === "relogin") throw error;
    }
    assertGeneration(expected);
    const name = isRecord(body) ? display(record, body.name) : undefined;
    if (!name) return slug;
    toolkitNames.set(slug, name);
    const oldest = toolkitNames.keys().next().value;
    if (toolkitNames.size > TOOLKIT_NAME_CACHE_SIZE && oldest !== undefined) toolkitNames.delete(oldest);
    return name;
  }

  async function connectedApps() {
    const expected = generation();
    const record = await readyRecord(expected);
    const signal = limit();
    const counts = new Map<string, number>();
    const incomplete = await scanAccounts(expected, record, signal, (row) => {
      if (row.status !== "ACTIVE" || !isRecord(row.toolkit)) return;
      const slug = itemSlug.safeParse(row.toolkit.slug);
      if (!slug.success || !display(record, slug.data)) return;
      counts.set(slug.data, (counts.get(slug.data) ?? 0) + 1);
    });
    const items: ComposioConnectedApp[] = Array.from(counts, ([slug, accounts]) => ({ slug, name: slug, accounts }));
    const pending = items.values();
    const worker = async () => {
      for (const item of pending) {
        if (signal.aborted) return;
        item.name = await toolkitName(expected, record, item.slug, signal);
      }
    };
    await Promise.all(Array.from({ length: Math.min(TOOLKIT_NAME_CONCURRENCY, items.length) }, worker));
    await readyRecord(expected);
    items.sort((a, b) => a.name.localeCompare(b.name));
    return { items, incomplete };
  }

  async function connect(slug: string, alias?: string) {
    const expected = generation();
    const signal = limit();
    const send = (record: ComposioRecord & { session: Session }) => authenticated(
      expected, record, "/tool_router/session/" + encodeURIComponent(record.session.id) + "/link",
      { method: "POST", signal, body: { toolkit: slug, ...(alias && { alias }) } },
    );
    let record = await session(expected, undefined, signal);
    if (!record) throw unavailable();
    let response = await send(record);
    if (response.status === 404) {
      record = await session(expected, record.session.id, signal);
      if (!record) throw unavailable();
      response = await send(record);
    }
    const result = read(z.object({ redirect_url: z.string().refine(isComposioUrl), connected_account_id: accountIdSchema.nullish() }), await json(response));
    assertGeneration(expected);
    const url = new URL(result.redirect_url);
    const sessionUrls = [record.session, current()?.session];
    if (!display(record, url.href, 4096) || url.href.length > 4096
      || sessionUrls.some((session) => session && url.href.includes(new URL(session.mcpUrl).href))
      || ["apikey", "api_key", "token", "cliKey"].some((key) => url.searchParams.has(key))) throw new ComposioError("protocol");
    return { url: url.href, accountId: display(record, result.connected_account_id) };
  }

  async function changeAccount(slug: string, accountId: string, alias?: string) {
    const expected = generation();
    const record = await readyRecord(expected);
    const signal = limit();
    const mine = await listAccounts(expected, record, slug, signal, accountId);
    assertGeneration(expected);
    if (mine.incomplete) throw unavailable();
    if (mine.accounts.length === 0) {
      // A repeat removal is already complete. Never mutate an account outside this user.
      if (alias === undefined) return;
      throw unavailable();
    }
    const path = "/connected_accounts/" + encodeURIComponent(accountId);
    const response = await authenticated(expected, record, alias === undefined ? path + "?revoke_on_delete=true" : path,
      { signal, method: alias === undefined ? "DELETE" : "PATCH", ...(alias !== undefined && { body: { alias } }) });
    assertGeneration(expected);
    if (!response.ok && !(alias === undefined && response.status === 404)) throw new ComposioError("upstream", response.status);
  }

  return {
    start, pasteKey, logout, status, generation, canRoute, session, markInvalid, toolkits, tools, accounts, connectedApps, connect,
    remove: (slug: string, id: string) => changeAccount(slug, id),
    rename: (slug: string, id: string, alias: string) => changeAccount(slug, id, alias),
    headers: credentials,
    async stop() {
      stopped = true;
      pending = undefined;
      await Promise.race([Promise.allSettled([work, poll, creating, retiring]), delay(1500, undefined, { ref: false })]);
    },
  };
}
export type ComposioManager = ReturnType<typeof createComposio>;
