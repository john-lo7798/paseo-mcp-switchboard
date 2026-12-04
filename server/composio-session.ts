import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import type { ComposioStatus } from "../shared/composio-contracts.ts";
import { nodeAbortSignal } from "./abort-signal.ts";
import { ComposioError, credentials, display, json, limit, logComposioFailure, read, request, unavailable, wireValue } from "./composio-api.ts";
import { isComposioUrl } from "./composio-url.ts";
import type { ComposioRecord, CredentialStore } from "./store.ts";

const LOGIN_LIFETIME = 10 * 60_000;
const cleanupLimit = () => nodeAbortSignal.timeout(3_000);
type Session = NonNullable<ComposioRecord["session"]>;
type Pending = { id: string; view: NonNullable<ComposioStatus["login"]> };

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

export function createComposioSession(store: CredentialStore, abortRequests: () => void, clearToolkitNames: () => void) {
  let pending: Pending | undefined;
  let work: Promise<unknown> | undefined;
  let poll: Promise<void> | undefined;
  let creating: Promise<void> | undefined;
  let retiring: Promise<unknown> | undefined;
  let stopped = false;
  let loginInvalid = false;
  let activeGeneration: string | undefined;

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
        clearToolkitNames();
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
    clearToolkitNames();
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

  return {
    manager: {
      start, pasteKey, logout, status, generation, canRoute, session, markInvalid,
      headers: credentials,
      async stop() {
        stopped = true;
        pending = undefined;
        await Promise.race([Promise.allSettled([work, poll, creating, retiring]), delay(1500, undefined, { ref: false })]);
      },
    },
    catalogSession: { generation, assertGeneration, readyRecord, authenticated, session, current },
  };
}
