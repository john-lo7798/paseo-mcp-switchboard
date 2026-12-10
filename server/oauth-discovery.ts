import * as oauth from "oauth4webapi";
import { isOAuthEndpoint } from "../shared/oauth-contracts.ts";
import { PLUGIN_VERSION } from "../shared/version.ts";
import { nodeAbortSignal } from "./abort-signal.ts";
import type { OAuthRecord } from "./store.ts";

const MAX_BODY = 1024 * 1024;

type OAuthFailureCategory = "invalidToken" | "oauthUnsafeEndpoint" | "oauthResponseTooLarge" | "oauthMetadataUnavailable"
  | "oauthUnsafeIssuer" | "oauthInvalidMetadata" | "oauthEndpointMissing" | "oauthUnsafeAuthorizationEndpoint"
  | "oauthRegistrationRedirect" | "oauthUnsupportedClientAuth" | "oauthClientSecretMissing" | "oauthUnavailable";

export class OAuthFailure extends Error {
  constructor(readonly category: OAuthFailureCategory) {
    super(category);
  }
}

type OAuthRequest = { method?: string; headers?: Record<string, string>; body?: string | URLSearchParams; signal?: AbortSignal };

export function oauthFetch(resource: string, deadline?: AbortSignal) {
  const loopback = new URL(resource).protocol === "http:";
  const boundedFetch = async (url: string, init?: OAuthRequest, headersOnly = false) => {
    if (!isOAuthEndpoint(url, loopback)) throw new OAuthFailure("oauthUnsafeEndpoint");
    const signal = nodeAbortSignal.any([
      nodeAbortSignal.timeout(8_000), ...(deadline ? [deadline] : []), ...(init?.signal ? [init.signal] : []),
    ]);
    const response = await fetch(url, { ...init, body: init?.body?.toString(), redirect: "error", signal });
    if (!response.body) return response;
    if (headersOnly) {
      void response.body.cancel().catch(() => {});
      return new Response(null, { status: response.status, headers: response.headers });
    }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_BODY) throw new OAuthFailure("oauthResponseTooLarge");
        chunks.push(value);
      }
    } finally {
      void reader.cancel().catch(() => {});
      reader.releaseLock();
    }
    return new Response(size ? Buffer.concat(chunks, size) : null, { status: response.status, headers: response.headers });
  };
  return { [oauth.customFetch]: boundedFetch, [oauth.allowInsecureRequests]: loopback };
}

function bearerParameters(header: string) {
  const parameters = new Map<string, string>();
  let bearer = false;
  for (const part of header.match(/(?:[^",]|"(?:[^"\\]|\\.)*")+/g) ?? []) {
    const segment = part.trim();
    const challenge = /^(\w+)\s+(?!\s*=)(.+)$/.exec(segment);
    const parameter = (challenge?.[2] ?? segment).match(/^([\w-]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|(\S+))$/);
    if (challenge) bearer = challenge[1].toLowerCase() === "bearer";
    if (bearer && parameter) parameters.set(parameter[1].toLowerCase(), parameter[2]?.replace(/\\(.)/g, "$1") ?? parameter[3]);
  }
  return parameters;
}

async function firstMetadata(candidates: string[], fetchMetadata: ReturnType<typeof oauthFetch>[typeof oauth.customFetch]) {
  for (const url of candidates) {
    const response = await fetchMetadata(url, { headers: { Accept: "application/json" } });
    if (response.ok) return response;
  }
  throw new OAuthFailure("oauthMetadataUnavailable");
}

export async function discoverOAuth(resource: string, deadline: AbortSignal) {
  const resourceUrl = new URL(resource);
  const options = oauthFetch(resource, deadline);
  const boundedFetch = options[oauth.customFetch];
  const challenge = await boundedFetch(resource, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({
      jsonrpc: "2.0", id: 1, method: "initialize",
      params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "mcp-switchboard", version: PLUGIN_VERSION } },
    }),
  }, true);
  const parameters = bearerParameters(challenge.headers.get("WWW-Authenticate") ?? "");
  const fromChallenge = parameters.get("resource_metadata");
  let metadata: oauth.ResourceServer | undefined;
  if (fromChallenge !== undefined) {
    const response = await firstMetadata([fromChallenge], boundedFetch);
    metadata = await oauth.processResourceDiscoveryResponse(resourceUrl, response);
  } else {
    const root = resourceUrl.origin + "/.well-known/oauth-protected-resource";
    const path = resourceUrl.pathname === "/" ? "" : resourceUrl.pathname;
    const inserted = path ? await boundedFetch(root + path, { headers: { Accept: "application/json" } }) : undefined;
    const useInserted = inserted?.ok;
    const response = useInserted ? inserted : await boundedFetch(root, { headers: { Accept: "application/json" } });
    if (response.ok) {
      const expectedResource = useInserted ? resourceUrl : new URL(resourceUrl.origin);
      metadata = await oauth.processResourceDiscoveryResponse(expectedResource, response);
    } else if (response.status !== 404 || (inserted && inserted.status !== 404) || challenge.status !== 401) {
      throw new OAuthFailure("oauthMetadataUnavailable");
    }
  }

  // MCP 2025-03-26 discovers the authorization server directly from the resource origin.
  const issuer = metadata ? metadata.authorization_servers?.[0] : resourceUrl.origin;
  if (!issuer || !isOAuthEndpoint(issuer, options[oauth.allowInsecureRequests])) throw new OAuthFailure("oauthUnsafeIssuer");
  const issuerUrl = new URL(issuer);
  if (issuerUrl.search) throw new OAuthFailure("oauthUnsafeIssuer");
  const path = issuerUrl.pathname.replace(/\/+$/, "");
  const origin = issuerUrl.origin;
  const candidates = [origin + "/.well-known/oauth-authorization-server" + path];
  if (path) candidates.push(origin + "/.well-known/openid-configuration" + path);
  candidates.push(origin + path + "/.well-known/openid-configuration");
  const as = await oauth.processDiscoveryResponse(issuerUrl, await firstMetadata(candidates, boundedFetch));
  if (as.issuer !== issuer || !as.code_challenge_methods_supported?.includes("S256")) throw new OAuthFailure("oauthInvalidMetadata");
  for (const url of [as.authorization_endpoint, as.token_endpoint, as.registration_endpoint, as.revocation_endpoint]) {
    if (url !== undefined && (typeof url !== "string" || !isOAuthEndpoint(url, options[oauth.allowInsecureRequests]))) {
      throw new OAuthFailure("oauthUnsafeEndpoint");
    }
  }
  if (!as.authorization_endpoint || !as.token_endpoint) throw new OAuthFailure("oauthEndpointMissing");
  const authorization = new URL(as.authorization_endpoint);
  if (["access_token", "refresh_token", "client_secret", "code", "id_token"].some((key) => authorization.searchParams.has(key))) {
    throw new OAuthFailure("oauthUnsafeAuthorizationEndpoint");
  }
  return { as, scope: parameters.get("scope") ?? metadata?.scopes_supported?.join(" ") };
}

export function sameRedirect(first: string, second: string) {
  try {
    const a = new URL(first);
    const b = new URL(second);
    return a.protocol === b.protocol && a.hostname === b.hostname && a.pathname === b.pathname
      && !a.username && !a.password && !a.search && !a.hash;
  } catch {
    return false;
  }
}

export async function registerOAuthClient(
  as: oauth.AuthorizationServer, resource: string, redirect: string, deadline: AbortSignal,
): Promise<OAuthRecord["client"]> {
  const response = await oauth.dynamicClientRegistrationRequest(as, {
    application_type: "native",
    token_endpoint_auth_method: "none",
    grant_types: ["authorization_code", "refresh_token"],
    redirect_uris: [redirect],
    client_name: "Paseo MCP Switchboard",
  }, oauthFetch(resource, deadline));
  // Some registration endpoints return 200 where oauth4webapi expects 201.
  const client = await oauth.processDynamicClientRegistrationResponse(response.status === 200
    ? new Response(await response.arrayBuffer(), { status: 201, headers: response.headers }) : response);
  if (client.redirect_uris !== undefined && (!Array.isArray(client.redirect_uris)
    || !client.redirect_uris.some((uri) => typeof uri === "string" && sameRedirect(uri, redirect)))) {
    throw new OAuthFailure("oauthRegistrationRedirect");
  }
  const method = client.token_endpoint_auth_method ?? (client.client_secret ? "client_secret_basic" : "none");
  if (method === "none") return { client_id: client.client_id, redirect_uri: redirect, auth_method: method };
  if (typeof client.client_secret !== "string" || !client.client_secret
    || (method !== "client_secret_basic" && method !== "client_secret_post")) {
    throw new OAuthFailure("oauthUnsupportedClientAuth");
  }
  return { client_id: client.client_id, client_secret: client.client_secret, redirect_uri: redirect, auth_method: method };
}

export function clientAuth(client: OAuthRecord["client"]) {
  if (client.auth_method === "none") return oauth.None();
  if (!client.client_secret) throw new OAuthFailure("oauthClientSecretMissing");
  return client.auth_method === "client_secret_basic"
    ? oauth.ClientSecretBasic(client.client_secret) : oauth.ClientSecretPost(client.client_secret);
}
