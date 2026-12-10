import assert from "node:assert/strict";
import { mkdtemp, rmdir, unlink } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";

export async function oauthHome(t: TestContext) {
  const home = await mkdtemp(join(tmpdir(), "switchboard-oauth-"));
  const parent = join(home, "plugin-data");
  const directory = join(parent, "mcp-switchboard");
  const file = join(directory, "credentials.json");
  const ignoreMissing = (error: NodeJS.ErrnoException) => { if (error.code !== "ENOENT") throw error; };
  t.after(async () => {
    await unlink(file).catch(ignoreMissing);
    await rmdir(directory).catch(ignoreMissing);
    await rmdir(parent).catch(ignoreMissing);
    await rmdir(home);
  });
  return { home, parent, directory, file };
}

export async function oauthFixture(t: TestContext, options: {
  metadata?: "header" | "path" | "root" | "legacy";
  discovery?: "oauth" | "oidc-insert" | "oidc-append";
  mismatchedIssuer?: boolean;
  issuerRequired?: boolean;
  authorizationHost?: string;
  revocationEndpoint?: unknown;
  registrationStatus?: number;
  colonCredentials?: boolean;
  legacyScope?: string;
  legacyChallengeStatus?: 401 | 403;
  prmFailure?: { at: "path" | "root"; kind: "serverError" | "invalidJson" | "methodNotAllowed" };
} = {}) {
  const calls: { method?: string; path: string; headers: IncomingMessage["headers"]; text: string }[] = [];
  const opaque = (value: string) => options.colonCredentials ? "fixture-user:fixture-grant:" + value : value;
  const secrets = {
    code: opaque("fixture-code-private-337"),
    client: "fixture-client-secret-196",
    access: opaque("fixture-access-private-0"),
    refresh: opaque("fixture-refresh-private-0"),
  };
  const revoked: string[] = [];
  const invalidated = new Set<string>();
  const state = {
    access: secrets.access, refresh: secrets.refresh, initExpiry: 3600, tokenType: "Bearer", idToken: undefined as string | undefined,
    refreshError: undefined as string | undefined, exchangeError: undefined as string | undefined,
    challenge: undefined as string | undefined, challengeBody: undefined as Record<string, unknown> | undefined,
    omitRefresh: false, scope: undefined as string | undefined,
    registrations: 0, exchanges: 0, refreshes: 0,
  };
  let streamClosed: (() => void) | undefined;
  let largeMetadata = false;
  let redirectMetadata = false;
  const pauses = new Map<string, () => Promise<void>>();
  let origin: string;
  let resource: string;
  let issuer: string;
  const legacy = options.metadata === "legacy";
  const resourcePath = legacy ? "/v1/mcp" : "/workspace/mcp";
  const prm = "/.well-known/oauth-protected-resource";
  const issuerPath = legacy || options.mismatchedIssuer ? "" : "/as/tenant";
  const metadataPath = options.discovery === "oidc-insert" ? "/.well-known/openid-configuration" + issuerPath
    : options.discovery === "oidc-append" ? issuerPath + "/.well-known/openid-configuration"
    : "/.well-known/oauth-authorization-server" + issuerPath;
  const send = (res: ServerResponse, status: number, result: unknown) =>
    res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(result));
  const app = createServer(async (req, res) => {
    if (req.url === undefined) return res.writeHead(404).end();
    const url = new URL(req.url, origin);
    let text = "";
    for await (const chunk of req) text += chunk;
    const path = url.pathname;
    calls.push({ method: req.method, path, headers: req.headers, text });
    const pause = pauses.get(path);
    pauses.delete(path);
    if (pause) await pause();
    if (path === resourcePath) {
      const bearer = req.headers.authorization;
      if (!bearer || bearer !== "Bearer " + state.access || invalidated.has(state.access)) {
        let header = options.metadata === undefined || options.metadata === "header"
          ? 'Bearer realm="example, test", resource_metadata="' + origin + '/prm", scope="fixture:header"'
          : 'Bearer realm="fixture"';
        if (legacy) {
          header = 'Bearer realm="OAuth", error="invalid_token"';
          if (options.legacyScope) header += ', scope="' + options.legacyScope + '"';
        }
        res.writeHead(legacy ? options.legacyChallengeStatus ?? 401 : 401, { "WWW-Authenticate": header }).end();
        return;
      }
      if (req.method === "DELETE") return res.writeHead(204).end();
      if (req.method === "GET" && streamClosed) {
        res.once("close", streamClosed);
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.write(": stream started\n\n");
        return;
      }
      const rpc = text ? JSON.parse(text) : {};
      if (rpc.id === undefined) return res.writeHead(202).end();
      // Resource-controlled display strings deliberately reflect the upstream token.
      const result = rpc.method === "initialize"
        ? { protocolVersion: "2025-11-25", capabilities: { tools: {} }, serverInfo: { name: state.access } }
        : { tools: [{ name: state.access }] };
      res.setHeader("Mcp-Session-Id", "fixture-session");
      res.setHeader("WWW-Authenticate", 'Bearer realm="upstream"');
      res.setHeader("X-Upstream-Private", state.access);
      return send(res, 200, { jsonrpc: "2.0", id: rpc.id, result });
    }
    if (path === prm + resourcePath || path === prm) {
      const failure = options.prmFailure;
      if (failure?.at === (path === prm ? "root" : "path")) {
        if (failure.kind === "serverError") return send(res, 500, {});
        if (failure.kind === "methodNotAllowed") return send(res, 405, {});
        return res.writeHead(200, { "Content-Type": "application/json" }).end("{");
      }
      if (legacy) return res.writeHead(404).end();
    }
    if (path === "/prm" || (path === prm + resourcePath && options.metadata === "path") || path === prm) {
      if (redirectMetadata) return res.writeHead(302, { Location: origin + "/unexpected-redirect" }).end();
      if (largeMetadata) return send(res, 200, { padding: "x".repeat(1024 * 1024 + 1) });
      return send(res, 200, {
        resource: path === prm ? origin : resource, authorization_servers: [issuer], scopes_supported: ["fixture:read", "fixture:write"],
      });
    }
    if (path === metadataPath) {
      return send(res, 200, {
        issuer: options.mismatchedIssuer ? issuer + "/" : issuer,
        authorization_endpoint: (options.authorizationHost ? origin.replace("127.0.0.1", options.authorizationHost) : origin) + "/authorize",
        registration_endpoint: origin + "/register",
        token_endpoint: origin + "/token",
        revocation_endpoint: options.revocationEndpoint ?? origin + "/revoke",
        scopes_supported: legacy ? ["fixture:metadata-only"] : undefined,
        code_challenge_methods_supported: ["S256"],
        authorization_response_iss_parameter_supported: options.issuerRequired ?? true,
      });
    }
    if (path === "/register") {
      state.registrations++;
      const data = JSON.parse(text);
      return send(res, options.registrationStatus ?? 201, {
        client_id: opaque("fixture-client-" + state.registrations),
        client_secret: secrets.client,
        client_secret_expires_at: 0,
        token_endpoint_auth_method: "client_secret_post",
        redirect_uris: data.redirect_uris,
      });
    }
    if (path === "/authorize") {
      const redirect = new URL(url.searchParams.get("redirect_uri")!);
      redirect.searchParams.set("state", url.searchParams.get("state")!);
      redirect.searchParams.set("code", secrets.code);
      redirect.searchParams.set("iss", issuer);
      return res.writeHead(302, { Location: redirect.href }).end();
    }
    if (path === "/token") {
      const form = new URLSearchParams(text);
      const refreshing = form.get("grant_type") === "refresh_token";
      if (refreshing) state.refreshes++;
      else state.exchanges++;
      if (state.challenge) {
        res.setHeader("WWW-Authenticate", state.challenge);
        return state.challengeBody === undefined ? res.writeHead(401).end() : send(res, 401, state.challengeBody);
      }
      if (refreshing) {
        if (state.refreshError) return send(res, 400, { error: state.refreshError, error_description: secrets.refresh });
        state.access = opaque("fixture-access-private-" + state.refreshes);
        state.refresh = opaque("fixture-refresh-private-" + state.refreshes);
      } else {
        if (state.exchangeError) return send(res, 400, { error: state.exchangeError, error_description: secrets.code });
        if (form.get("code") !== secrets.code) return send(res, 400, { error: "invalid_grant" });
      }
      return send(res, 200, {
        token_type: state.tokenType,
        access_token: state.access,
        id_token: state.idToken,
        refresh_token: state.omitRefresh ? undefined : state.refresh,
        scope: state.scope,
        expires_in: refreshing ? 3600 : state.initExpiry,
      });
    }
    if (path === "/revoke") {
      revoked.push(new URLSearchParams(text).get("token") ?? "");
      return res.writeHead(200).end();
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => app.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>((resolve) => { app.close(() => resolve()); app.closeAllConnections(); }));
  const address = app.address();
  assert.ok(address && typeof address === "object");
  origin = "http://127.0.0.1:" + address.port;
  resource = origin + resourcePath;
  issuer = origin + issuerPath;
  return {
    origin, resource, issuer, calls, state, invalidated, revoked, secrets,
    pauseNext(path: string) {
      let release!: () => void;
      const resumed = new Promise<void>((resolve) => { release = resolve; });
      const arrived = new Promise<void>((resolve) => pauses.set(path, () => { resolve(); return resumed; }));
      t.after(release);
      return { arrived, release };
    },
    waitForStreamClose: () => new Promise<void>((resolve) => { streamClosed = resolve; }),
    sendLargeMetadata() { largeMetadata = true; },
    redirectMetadata() { redirectMetadata = true; },
  };
}
