import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import * as oauth from "oauth4webapi";
import { oauthResourceKey, type OAuthFinish, type OAuthStatus } from "../shared/oauth-contracts.ts";
import { isOAuthEntry, isRecord, type SwitchboardValues } from "../shared/switchboard.ts";
import { nodeAbortSignal } from "./abort-signal.ts";
import { clientAuth, discoverOAuth, OAuthFailure, oauthFetch, registerOAuthClient, sameRedirect } from "./oauth-discovery.ts";
import { CredentialSchemaError, oauthToken, type CredentialStore, type OAuthRecord } from "./store.ts";

export type ReadSettings = () => Promise<SwitchboardValues | undefined>;
const PENDING_TTL = 10 * 60_000;
const REFRESH_AHEAD = 5 * 60_000;
const REFRESH_COOLDOWN = 60_000;
const oauthLogCodes = new Set([
  "invalid_request", "invalid_client", "invalid_grant", "unauthorized_client", "unsupported_grant_type", "invalid_scope",
  "access_denied", "unsupported_response_type", "server_error", "temporarily_unavailable", "invalid_token",
  "insufficient_scope", "invalid_redirect_uri", "invalid_client_metadata",
]);
const processingLogCodes = new Set<string>([
  oauth.JWT_USERINFO_EXPECTED, oauth.PARSE_ERROR, oauth.INVALID_RESPONSE, oauth.INVALID_REQUEST,
  oauth.RESPONSE_IS_NOT_JSON, oauth.RESPONSE_IS_NOT_CONFORM, oauth.HTTP_REQUEST_FORBIDDEN,
  oauth.REQUEST_PROTOCOL_FORBIDDEN, oauth.JWT_TIMESTAMP_CHECK, oauth.JWT_CLAIM_COMPARISON,
  oauth.JSON_ATTRIBUTE_COMPARISON, oauth.KEY_SELECTION, oauth.MISSING_SERVER_METADATA, oauth.INVALID_SERVER_METADATA,
]);
const jwtLogClaims = new Set(["iss", "aud", "azp", "nonce", "auth_time"]);
type Pending = {
  resource: string; url: string; authorizationOrigin: string; state: string; verifier: string; expiresAt: number; redirect: string;
  as: oauth.AuthorizationServer; client: OAuthRecord["client"]; scope?: string; reused: boolean;
};

function issuerId(issuer: string) {
  return createHash("sha256").update(issuer).digest("hex").slice(0, 16);
}

export function parseOAuthCallback(raw: string): URL | undefined {
  if (Buffer.byteLength(raw) > 16 * 1024) return;
  const address = raw.trim();
  const absolute = /^https?:\/\//i.test(address) ? address : "http://" + address;
  if (!/^https?:\/\/127\.0\.0\.1(?::\d+)?\//i.test(absolute) || absolute.includes("#")) return;
  try {
    const callback = new URL(absolute);
    if (callback.hostname === "127.0.0.1" && /^\/oauth\/callback\/[^/]+$/.test(callback.pathname)) return callback;
  } catch {
    return;
  }
}

function tokenSet(response: oauth.TokenEndpointResponse, now: number, previous?: OAuthRecord["tokens"]) {
  const refresh = response.refresh_token ?? previous?.refresh_token;
  const expires_at = response.expires_in === undefined ? undefined : now + response.expires_in * 1000;
  if (response.token_type.toLowerCase() !== "bearer" || !oauthToken.safeParse(response.access_token).success
    || (refresh !== undefined && !oauthToken.safeParse(refresh).success)
    || (expires_at !== undefined && !Number.isFinite(expires_at))) throw new OAuthFailure("invalidToken");
  return {
    access_token: response.access_token,
    refresh_token: refresh,
    expires_at,
    scope: response.scope ?? previous?.scope,
  };
}

async function withoutIdToken(response: Response): Promise<Response> {
  if (!response.ok || !response.body) return response;
  // oauthFetch has already bounded the body. Switchboard only uses OAuth access and refresh tokens.
  const body: unknown = await response.clone().json().catch(() => undefined);
  if (!isRecord(body) || !Object.hasOwn(body, "id_token")) return response;
  delete body.id_token;
  return new Response(JSON.stringify(body), {
    status: response.status, statusText: response.statusText, headers: response.headers,
  });
}

async function oauthErrorCode(error: unknown) {
  if (error instanceof oauth.ResponseBodyError || error instanceof oauth.AuthorizationResponseError) {
    return error.error === "invalid_request" && /redirect[_ -]uri/i.test(error.error_description ?? "")
      ? "redirect_uri_mismatch" : error.error;
  }
  if (!(error instanceof oauth.WWWAuthenticateChallengeError) || error.status !== 401) return;
  if (error.cause.some(({ parameters }) => parameters.error === "invalid_client")) return "invalid_client";
  if (error.cause.some(({ parameters }) => parameters.error)) return;

  // Both grants use oauthFetch, which caps the response body before handing it to oauth4webapi.
  try {
    const body: unknown = await error.response.json();
    if (isRecord(body) && body.error === "invalid_client") return "invalid_client";
  } catch {
    // Empty or non-JSON challenges remain retryable.
  }
}

function logOAuthFailure(phase: "start" | "finish" | "exchange" | "refresh", category: string, resource?: string) {
  const host = resource === undefined ? "" : " (" + new URL(resource).hostname + ")";
  console.error("[switchboard] oauth " + phase + " failed: " + category + host);
}

function logCategory(error: unknown, code: string | undefined) {
  if (error instanceof OAuthFailure) return error.category;
  if (error instanceof CredentialSchemaError) return "credentialSchema";
  if (error instanceof oauth.UnsupportedOperationError) return "unsupportedOperation";
  if (error instanceof oauth.OperationProcessingError) {
    const processingCode = error.code;
    if (!processingCode || !processingLogCodes.has(processingCode)) return "other";
    if (processingCode === oauth.JWT_CLAIM_COMPARISON) {
      const cause: unknown = error.cause;
      if (isRecord(cause) && typeof cause.claim === "string" && jwtLogClaims.has(cause.claim)) {
        return processingCode + " " + cause.claim;
      }
    }
    return processingCode;
  }
  return code && oauthLogCodes.has(code) ? code : "other";
}

function callbackFailure(detail: "stateMismatch" | "expired" | "issMismatch", resource?: string): OAuthFinish {
  logOAuthFailure("finish", detail, resource);
  return { ok: false, detail };
}

export function createOAuth(store: CredentialStore, readSettings: ReadSettings, ensureOrigin: () => Promise<string>,
  abortRequests: (resource?: string) => void = () => {}) {
  const pending = new Map<string, Pending>();
  const preparations = new Map<string, object>();
  const exchanges = new Map<string, Promise<OAuthFinish>>();
  const refreshes = new Map<string, Promise<string | undefined>>();
  const disconnecting = new Map<string, Promise<void>>();
  let clearing: Promise<void> | undefined;
  let stopping = false;

  const blocked = (resource: string) => stopping || clearing || disconnecting.has(resource);
  const record = (resource: string) => store.data?.oauth[resource];
  const prune = () => {
    for (const [key, item] of pending) if (item.expiresAt <= Date.now()) pending.delete(key);
  };

  async function replace(resource: string, expected: OAuthRecord | undefined, next: OAuthRecord) {
    let changed = false;
    await store.update((data) => {
      if (data.oauth[resource] !== expected) return;
      changed = true;
      return { ...data, oauth: { ...data.oauth, [resource]: next } };
    });
    return changed;
  }

  async function prepare(resource: string, as: oauth.AuthorizationServer, scope: string | undefined,
    redirect: string, client: OAuthRecord["client"], reused: boolean): Promise<Pending> {
    const state = randomBytes(32).toString("base64url");
    const verifier = oauth.generateRandomCodeVerifier();
    const url = new URL(as.authorization_endpoint!);
    const parameters = new URLSearchParams({
      client_id: client.client_id, response_type: "code", redirect_uri: redirect, resource,
      state, code_challenge_method: "S256", code_challenge: await oauth.calculatePKCECodeChallenge(verifier),
    });
    if (scope) parameters.set("scope", scope);
    for (const [key, value] of parameters) url.searchParams.set(key, value);
    return { resource, as, scope, redirect, client, reused, url: url.href, authorizationOrigin: url.origin,
      state, verifier, expiresAt: Date.now() + PENDING_TTL };
  }

  async function start(name: string) {
    const deadline = nodeAbortSignal.timeout(25_000);
    await store.ready;
    const values = await readSettings();
    const entry = values?.servers.find((candidate) => candidate.name === name);
    if (!entry || !isOAuthEntry(entry) || !store.data) throw new Error("oauthUnavailable");
    const resource = oauthResourceKey(entry.config.url);
    if (blocked(resource) || exchanges.has(resource)) throw new Error("oauthUnavailable");
    prune();
    const generation = {};
    preparations.set(resource, generation);
    pending.delete(resource);
    try {
      const { as, scope } = await discoverOAuth(resource, deadline);
      const redirect = await ensureOrigin() + "/oauth/callback/" + issuerId(as.issuer);
      const saved = record(resource);
      const reusable = saved && !saved.clientInvalid && saved.as.issuer === as.issuer
        && sameRedirect(saved.client.redirect_uri, redirect) ? saved.client : undefined;
      const client = reusable ?? await registerOAuthClient(as, resource, redirect, deadline);
      const result = await prepare(resource, as, scope, redirect, client, Boolean(reusable));
      if (deadline.aborted || blocked(resource) || preparations.get(resource) !== generation) throw new OAuthFailure("oauthUnavailable");
      pending.set(resource, result);
      return { url: result.url, issuer: as.issuer, authorizationOrigin: result.authorizationOrigin, expiresAt: result.expiresAt };
    } catch (error) {
      logOAuthFailure("start", logCategory(error, await oauthErrorCode(error)), resource);
      throw error;
    } finally {
      if (preparations.get(resource) === generation) preparations.delete(resource);
    }
  }

  async function exchange(item: Pending, callback: URL, expected: OAuthRecord | undefined): Promise<OAuthFinish> {
    const { resource, as, client, redirect, state, verifier } = item;
    const deadline = nodeAbortSignal.timeout(24_000);
    try {
      const validated = oauth.validateAuthResponse(as, client, callback, state);
      const response = await oauth.authorizationCodeGrantRequest(
        as, client, clientAuth(client), validated, redirect, verifier,
        { ...oauthFetch(resource, deadline), additionalParameters: { resource } },
      );
      const received = await oauth.processAuthorizationCodeResponse(as, client, await withoutIdToken(response));
      const now = Date.now();
      const next = {
        as: { issuer: as.issuer, token_endpoint: as.token_endpoint!, revocation_endpoint: as.revocation_endpoint },
        client: { ...client, redirect_uri: redirect }, tokens: tokenSet(received, now), updatedAt: new Date(now).toISOString(),
      };
      if (await replace(resource, expected, next)) return { ok: true };
      throw new OAuthFailure("oauthUnavailable");
    } catch (error) {
      const code = await oauthErrorCode(error);
      logOAuthFailure("exchange", logCategory(error, code), resource);
      if (item.reused && (code === "invalid_client" || code === "redirect_uri_mismatch") && !blocked(resource)) {
        try {
          if (expected) await replace(resource, expected, { ...expected, clientInvalid: true, problem: "relogin" });
          const replacement = await registerOAuthClient(as, resource, redirect, deadline);
          const next = await prepare(resource, as, item.scope, redirect, replacement, false);
          if (!blocked(resource) && !deadline.aborted) pending.set(resource, next);
        } catch {
          // The client can retry discovery and registration.
        }
      }
      return { ok: false, detail: "exchangeFailed" };
    }
  }

  async function finish(raw: string): Promise<OAuthFinish> {
    const callback = parseOAuthCallback(raw);
    if (!callback) return callbackFailure("stateMismatch");
    const states = callback.searchParams.getAll("state");
    if (states.length !== 1 || !/^[A-Za-z0-9_-]{43}$/.test(states[0])) return callbackFailure("stateMismatch");
    prune();
    const state = Buffer.from(states[0]);
    const item = [...pending.values()].find((entry) => timingSafeEqual(state, Buffer.from(entry.state)));
    if (!item || blocked(item.resource) || exchanges.has(item.resource)) return callbackFailure("expired", item?.resource);
    if (callback.pathname !== new URL(item.redirect).pathname) return callbackFailure("stateMismatch", item.resource);
    pending.delete(item.resource);
    const issuers = callback.searchParams.getAll("iss");
    if (issuers.length > 1 || (issuers.length ? issuers[0] !== item.as.issuer
      : item.as.authorization_response_iss_parameter_supported === true)) return callbackFailure("issMismatch", item.resource);

    // Let a refresh already under way finish before replacing the record for this resource.
    const result = (async (): Promise<OAuthFinish> => {
      await refreshes.get(item.resource)?.catch(() => undefined);
      if (blocked(item.resource)) return callbackFailure("expired", item.resource);
      return exchange(item, callback, record(item.resource));
    })();
    exchanges.set(item.resource, result);
    void result.finally(() => exchanges.delete(item.resource)).catch(() => {});
    return result;
  }

  async function renew(resource: string, current: OAuthRecord, rejected: boolean) {
    const refresh = current.tokens?.refresh_token;
    if (!refresh || (rejected && current.lastRefreshAt !== undefined
      && Date.now() - current.lastRefreshAt < REFRESH_COOLDOWN)) {
      await replace(resource, current, { ...current, problem: "relogin" });
      return;
    }
    try {
      const response = await oauth.refreshTokenGrantRequest(current.as, current.client, clientAuth(current.client), refresh, {
        ...oauthFetch(resource), additionalParameters: { resource },
      });
      const received = await oauth.processRefreshTokenResponse(current.as, current.client, await withoutIdToken(response));
      const now = Date.now();
      const tokens = tokenSet(received, now, current.tokens);
      const next: OAuthRecord = {
        ...current, tokens, lastRefreshAt: now, updatedAt: new Date(now).toISOString(), problem: undefined,
      };
      if (await replace(resource, current, next)) return tokens.access_token;
      return record(resource)?.tokens?.access_token;
    } catch (error) {
      const code = await oauthErrorCode(error);
      logOAuthFailure("refresh", logCategory(error, code), resource);
      if (code === "invalid_grant") {
        await replace(resource, current, { ...current, tokens: undefined, problem: "relogin" });
        return;
      }
      if (code === "invalid_client") {
        await replace(resource, current, { ...current, clientInvalid: true, problem: "relogin" });
        return;
      }
      throw new Error("oauthRefreshFailed");
    }
  }

  async function getFreshToken(resource: string, rejected?: string): Promise<string | undefined> {
    if (blocked(resource)) return;
    const flight = refreshes.get(resource);
    if (flight) return flight;
    const current = record(resource);
    const tokens = current?.tokens;
    if (!current || !tokens || current.problem === "relogin") return;
    if (!rejected || rejected !== tokens.access_token) {
      if (tokens.expires_at === undefined) return tokens.access_token;
      const lifetime = Math.max(0, tokens.expires_at - Date.parse(current.updatedAt)) || 0;
      const ahead = !rejected && tokens.refresh_token ? Math.min(REFRESH_AHEAD, lifetime / 2) : 0;
      if (Date.now() + ahead < tokens.expires_at) return tokens.access_token;
    }
    if (exchanges.has(resource)) return;
    const result = renew(resource, current, rejected === tokens.access_token);
    refreshes.set(resource, result);
    void result.finally(() => refreshes.delete(resource)).catch(() => {});
    return result;
  }

  async function markRejected(resource: string, token: string) {
    const saved = record(resource);
    if (saved?.tokens?.access_token === token) await replace(resource, saved, { ...saved, problem: "relogin" });
  }

  async function revoke(resource: string, saved: OAuthRecord, deadline?: AbortSignal) {
    if (!saved.as.revocation_endpoint || !saved.tokens) return;
    try {
      const token = saved.tokens.refresh_token ?? saved.tokens.access_token;
      const response = await oauth.revocationRequest(saved.as, saved.client, clientAuth(saved.client), token, {
        ...oauthFetch(resource, deadline),
        additionalParameters: { token_type_hint: saved.tokens.refresh_token ? "refresh_token" : "access_token" },
      });
      await oauth.processRevocationResponse(response);
    } catch {
      // Revocation is best effort. No response details leave this scope.
    }
  }

  async function disconnect(resource: string) {
    await store.ready;
    if (stopping || clearing || !store.data) throw new Error("oauthUnavailable");
    const existing = disconnecting.get(resource);
    if (existing) return existing;
    pending.delete(resource);
    preparations.delete(resource);
    const operation = (async () => {
      await Promise.allSettled([refreshes.get(resource), exchanges.get(resource)]);
      const saved = record(resource);
      if (!saved) return;
      await revoke(resource, saved);
      await store.update((data) => {
        if (!data.oauth[resource]) throw new Error("oauthDisconnectFailed");
        const records = { ...data.oauth };
        delete records[resource];
        return { ...data, oauth: records };
      });
    })();
    disconnecting.set(resource, operation);
    try {
      abortRequests(resource);
      await operation;
    } finally {
      disconnecting.delete(resource);
    }
  }

  async function clear(port?: number, alongside?: Promise<unknown>) {
    if (stopping || clearing) throw new Error("oauthUnavailable");
    pending.clear();
    preparations.clear();
    const operation = (async () => {
      const deadline = nodeAbortSignal.timeout(24_000);
      await store.ready;
      await Promise.allSettled([...disconnecting.values(), ...refreshes.values(), ...exchanges.values()]);
      await Promise.all([alongside, ...Object.entries(store.data?.oauth ?? {}).map(([resource, saved]) => revoke(resource, saved, deadline))]);
      await store.clear(port);
    })();
    clearing = operation;
    try {
      abortRequests();
      await operation;
    } finally {
      clearing = undefined;
    }
  }

  async function status(): Promise<OAuthStatus> {
    await store.ready;
    prune();
    const storeStatus = store.data ? "ok" : "corrupt";
    const values = await readSettings().catch(() => undefined);
    if (!values) return { entries: [], orphans: [], store: storeStatus, settings: "unavailable" };
    const used = new Set<string>();
    const entries: OAuthStatus["entries"] = values.servers.filter(isOAuthEntry).map(({ name, config }) => {
      const url = oauthResourceKey(config.url);
      used.add(url);
      const saved = record(url);
      const login = pending.get(url);
      const issuer = login?.as.issuer ?? saved?.as.issuer;
      const state = !store.data ? "error" : login ? "pending"
        : saved?.problem === "relogin" || expiredWithoutRefresh(saved) ? "needsRelogin"
        : saved?.problem === "error" ? "error"
        : saved?.tokens ? "connected" : "signedOut";
      return {
        name, url, state, issuer, expiresAt: saved?.tokens?.expires_at,
        ...(login && {
          pending: { url: login.url, authorizationOrigin: login.authorizationOrigin, expiresAt: login.expiresAt },
          crossDomain: new URL(login.authorizationOrigin).hostname !== new URL(url).hostname,
        }),
      };
    });
    const orphans = Object.entries(store.data?.oauth ?? {})
      .filter(([url]) => !used.has(url)).map(([url, saved]) => ({ url, issuer: saved.as.issuer }));
    return { entries, orphans, store: storeStatus, settings: "ready" };
  }

  return {
    start, finish, disconnect, clear, status, getFreshToken, markRejected,
    canRoute(resource: string) {
      const saved = record(resource);
      return !blocked(resource) && Boolean(saved?.tokens) && saved?.problem !== "relogin" && !expiredWithoutRefresh(saved);
    },
    async stop() {
      stopping = true;
      pending.clear();
      preparations.clear();
      const settled = Promise.allSettled([
        ...refreshes.values(), ...exchanges.values(), ...disconnecting.values(), clearing,
      ]).then(() => store.idle());
      await Promise.race([settled, delay(1500, undefined, { ref: false })]);
    },
  };
}

export type OAuthManager = ReturnType<typeof createOAuth>;

function expiredWithoutRefresh(saved: OAuthRecord | undefined) {
  const tokens = saved?.tokens;
  return tokens?.expires_at !== undefined && tokens.expires_at <= Date.now() && !tokens.refresh_token;
}
