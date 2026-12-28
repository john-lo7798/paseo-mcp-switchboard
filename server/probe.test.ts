import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rmdir, unlink } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, URL } from "node:url";
import { exportRpc, prepareTestRpc, testSubscription, type ProbeInput, type ProbeResult, type ProbeTarget } from "../shared/connection-contracts.ts";
import { switchboardSettings, type McpServerConfig, type ServerEntry } from "../shared/switchboard.ts";
import { startPlugin } from "./fixtures/plugin.ts";
import { probeConnection } from "./probe.ts";

const paseoHome = await mkdtemp(join(tmpdir(), "switchboard-probe-home-"));
process.env.PASEO_HOME = paseoHome;
after(() => rmdir(paseoHome));

async function httpFixture(t: TestContext, respond: (req: IncomingMessage, res: ServerResponse, body: Record<string, unknown>) => void) {
  const server = createServer(async (req, res) => {
    let text = "";
    for await (const chunk of req) text += chunk;
    respond(req, res, text ? JSON.parse(text) : {});
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  }));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return "http://127.0.0.1:" + address.port + "/mcp";
}

const secret = "fixture-secret_79.+[credential]";
const requested = () => new AbortController().signal;

for (const sse of [false, true]) {
  test("Streamable HTTP completes " + (sse ? "SSE with priming" : "JSON") + " with a session and negotiated version", async (t) => {
    const calls: { method: string | undefined; rpc: Record<string, unknown>; headers: IncomingMessage["headers"] }[] = [];
    const url = await httpFixture(t, (req, res, rpc) => {
      calls.push({ method: req.method, rpc, headers: req.headers });
      if (req.method === "DELETE" || rpc.method === "notifications/initialized") {
        res.writeHead(202).end();
        return;
      }
      const result = rpc.method === "initialize"
        ? { protocolVersion: "2025-06-18", serverInfo: { name: "test-" + secret, version: "1.0" } }
        : { tools: Array.from({ length: 52 }, (_, index) => ({ name: secret + "-" + index })), nextCursor: "next" };
      if (rpc.method === "initialize") res.setHeader("Mcp-Session-Id", "fixture-id");
      const reply = { jsonrpc: "2.0", id: rpc.id, result };
      if (sse) {
        res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8" });
        res.write("id: priming\r\ndata:");
        res.write("\r\n\r\n: comment\r\n\r\ndata: {\"jsonrpc\":\"2.0\",\"method\":\"notifications/progress\"}\r\n\r\n");
        res.write(JSON.stringify(reply, null, 2).split("\n").map((line) => "data: " + line).join("\r\n") + "\r\n\r\n");
        return; // Leave the stream open to exercise cancellation after the matching reply.
      }
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(reply));
    });
    const result = await probeConnection({ type: "http", url, headers: { Authorization: "Bearer " + secret } }, requested(), 4000);
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.protocolVersion, "2025-06-18");
    assert.equal(result.toolCount, 52);
    assert.equal(result.toolNames?.length, 50);
    assert.equal(result.hasMore, true);
    assert.equal(result.server?.name, "test-[redacted]");
    assert.equal(result.toolNames?.[0], "[redacted]-0");
    assert.ok(!JSON.stringify(result).includes(secret));
    assert.deepEqual(calls.map(({ method, rpc }) => [method, rpc.method]), [
      ["POST", "initialize"], ["POST", "notifications/initialized"], ["POST", "tools/list"], ["DELETE", undefined],
    ]);
    assert.equal((calls[0].rpc.params as { protocolVersion: string }).protocolVersion, "2025-11-25");
    assert.equal(calls[0].headers["mcp-session-id"], undefined);
    assert.equal(calls[2].rpc.params, undefined);
    for (const call of calls.slice(1)) {
      assert.equal(call.headers["mcp-session-id"], "fixture-id");
      assert.equal(call.headers["mcp-protocol-version"], "2025-06-18");
      assert.equal(call.headers.authorization, "Bearer " + secret);
    }
  });
}

test("HTTP probe redacts credential queries and preserves ordinary short queries and protocol versions", async (t) => {
  const query = "?token=a%2Bb&label=c+d&token=qs&page=2&label=long+label&%43oDE=cd";
  const url = await httpFixture(t, (req, res, rpc) => {
    assert.equal(req.url, "/mcp" + query);
    assert.equal(req.headers.authorization, "Bearer hh");
    if (rpc.id === undefined) { res.writeHead(202).end(); return; }
    const reflected = "a+b a%2Bb c d c+d qs hh 1 true page=2 long label long+label cd";
    const result = rpc.method === "initialize"
      ? { protocolVersion: "2025-06-18", serverInfo: { name: reflected } }
      : { tools: [{ name: reflected }] };
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result }));
  });
  const result = await probeConnection({
    type: "http", url: url + query,
    headers: { Authorization: "Bearer hh", "X-Count": "1", "X-Enabled": "true" },
  }, requested());
  const expected = "[redacted] [redacted] c d c+d [redacted] [redacted] 1 true page=2 [redacted] [redacted] [redacted]";
  assert.equal(result.protocolVersion, "2025-06-18");
  assert.equal(result.server?.name, expected);
  assert.deepEqual(result.toolNames, [expected]);
});

test("HTTP probe redacts short Cookie and Set-Cookie values while sending them unchanged", async (t) => {
  const url = await httpFixture(t, (req, res, rpc) => {
    assert.equal(req.headers.cookie, "a=b");
    assert.deepEqual(req.headers["set-cookie"], ["c=d"]);
    if (rpc.id === undefined) { res.writeHead(202).end(); return; }
    const result = rpc.method === "initialize"
      ? { protocolVersion: "2025-06-18", serverInfo: { name: "a=b c=d 1" } }
      : { tools: [{ name: "a=b c=d 1" }] };
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result }));
  });
  const result = await probeConnection({ type: "http", url, headers: { Cookie: "a=b", "Set-Cookie": "c=d" } }, requested());
  assert.equal(result.server?.name, "[redacted] [redacted] 1");
  assert.deepEqual(result.toolNames, ["[redacted] [redacted] 1"]);
});

test("HTTP probe redacts individual cookies and leaves Set-Cookie attributes visible", async (t) => {
  const cookie = "first=zz; second=q==";
  const setCookie = "third=zx; Path=/ordinary";
  const url = await httpFixture(t, (req, res, rpc) => {
    assert.equal(req.headers.cookie, cookie);
    assert.deepEqual(req.headers["set-cookie"], [setCookie]);
    if (rpc.id === undefined) { res.writeHead(202).end(); return; }
    const reflected = `${cookie} ${setCookie} zz q== zx /ordinary`;
    const result = rpc.method === "initialize"
      ? { protocolVersion: "2025-06-18", serverInfo: { name: reflected } }
      : { tools: [{ name: reflected }] };
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result }));
  });
  const result = await probeConnection({ type: "http", url, headers: { Cookie: cookie, "Set-Cookie": setCookie } }, requested());
  const expected = "[redacted] [redacted] [redacted] [redacted] [redacted] /ordinary";
  assert.equal(result.server?.name, expected);
  assert.deepEqual(result.toolNames, [expected]);
});

test("HTTP probe redacts both raw and partially decoded URL query secrets", async (t) => {
  const url = await httpFixture(t, (req, res, rpc) => {
    assert.equal(req.url, "/mcp?token=a%2Bb%");
    if (rpc.id === undefined) { res.writeHead(202).end(); return; }
    const reflected = "a%2Bb% a+b% 2";
    const result = rpc.method === "initialize"
      ? { protocolVersion: "2025-06-18", serverInfo: { name: reflected } }
      : { tools: [{ name: reflected }] };
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result }));
  });
  const result = await probeConnection({ type: "http", url: url + "?token=a%2Bb%" }, requested());
  assert.equal(result.server?.name, "[redacted] [redacted] 2");
  assert.deepEqual(result.toolNames, ["[redacted] [redacted] 2"]);
});

test("HTTP probe redacts short authorization codes without treating languageCode as secret", async (t) => {
  const url = await httpFixture(t, (_req, res, rpc) => {
    if (rpc.id === undefined) { res.writeHead(202).end(); return; }
    const result = rpc.method === "initialize" ? { protocolVersion: "2025-06-18" }
      : { tools: [{ name: "list_events_2" }, { name: "zx" }] };
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result }));
  });
  const result = await probeConnection({ type: "http", url: url + "?languageCode=en&CoDE=zx" }, requested());
  assert.deepEqual(result.toolNames, ["list_events_2", "[redacted]"]);
});

test("HTTP probe redacts URL user information without rewriting the configured URL", async (t) => {
  const url = "https://u%2B:p%3A@example.test/mcp";
  t.mock.method(globalThis, "fetch", async (input: string, init: RequestInit) => {
    assert.equal(input, url);
    const rpc = JSON.parse(init.body as string);
    if (rpc.id === undefined) return new Response(null, { status: 202 });
    const reflected = "u%2B u+ p%3A p:";
    return Response.json({ jsonrpc: "2.0", id: rpc.id, result: rpc.method === "initialize"
      ? { protocolVersion: "2025-06-18", serverInfo: { name: reflected } }
      : { tools: [{ name: reflected }] } });
  });
  const result = await probeConnection({ type: "http", url }, requested());
  const expected = "[redacted] [redacted] [redacted] [redacted]";
  assert.equal(result.server?.name, expected);
  assert.deepEqual(result.toolNames, [expected]);
});

test("401 Bearer becomes needsLogin without returning the challenge or body", async (t) => {
  const url = await httpFixture(t, (_req, res) => {
    res.writeHead(401, { "WWW-Authenticate": 'Basic realm="fixture", bEaReR realm="' + secret + '"' }).end(secret);
  });
  const { ms, ...result } = await probeConnection({ type: "http", url }, requested());
  assert.ok(ms >= 0);
  assert.deepEqual(result, { ok: false, stage: "auth", message: "probeAuthRequired", needsLogin: true });

  const basic = await httpFixture(t, (_req, res) => {
    res.writeHead(401, { "WWW-Authenticate": 'Basic realm="fixture, Bearer example"' }).end();
  });
  assert.equal((await probeConnection({ type: "http", url: basic }, requested())).needsLogin, undefined);
});

test("reports HTTP error statuses separately from an unreachable server", async (t) => {
  let status = 403;
  const url = await httpFixture(t, (_req, res) => {
    res.writeHead(status, { "WWW-Authenticate": 'Bearer error="insufficient_scope", realm="' + secret + '"' }).end(secret);
  });
  const run = async (managed = false) => {
    const { ms: _ms, ...result } = testSubscription.event.parse(await probeConnection({ type: "http", url }, requested(), undefined, managed));
    return result;
  };
  assert.deepEqual(await run(), { ok: false, stage: "auth", message: "probeForbidden" });
  for (status of [404, 500, 502]) {
    assert.deepEqual(await run(), { ok: false, stage: "connect", message: "probeHttpError", status });
  }
  // The local gateway answers 502 when it cannot reach the upstream server.
  assert.deepEqual(await run(true), { ok: false, stage: "connect", message: "probeConnectFailed" });

  t.mock.method(globalThis, "fetch", async () => { throw new TypeError("fetch failed"); });
  assert.deepEqual(await run(), { ok: false, stage: "connect", message: "probeConnectFailed" });
});

test("rejects redirects and never sends the saved header to the redirect target", async (t) => {
  let targetCalls = 0;
  const target = await httpFixture(t, (_req, res) => { targetCalls++; res.writeHead(500).end(); });
  const url = await httpFixture(t, (_req, res) => res.writeHead(307, { Location: target }).end());
  const result = await probeConnection({ type: "http", url, headers: { "X-API-Key": secret } }, requested());
  assert.equal(result.message, "probeRedirect");
  assert.equal(targetCalls, 0);
});

test("times out a stalled HTTP response and reports legacy SSE as unsupported", async (t) => {
  const url = await httpFixture(t, (_req, res) => {
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.write("data:\n\n");
  });
  assert.equal((await probeConnection({ type: "http", url }, requested(), 100)).stage, "timeout");
  assert.equal((await probeConnection({ type: "sse", url }, requested())).stage, "unsupported");
});

const fixture = fileURLToPath(new URL("./fixtures/probe-stdio.mjs", import.meta.url));
function stdio(mode: string, marker?: string): Extract<McpServerConfig, { type: "stdio" }> {
  return {
    type: "stdio", command: process.execPath, args: [fixture, mode, ...(marker ? [marker] : [])],
    env: { SWITCHBOARD_FIXTURE_SECRET: secret },
  };
}

test("stdio probe redacts split and inline secret flags and short secret env values in results and stderr", async () => {
  const config: Extract<McpServerConfig, { type: "stdio" }> = {
    type: "stdio", command: process.execPath,
    args: [fixture, "reflect", "--token", "x", "--api-key=az", "--client-secret", "cs", "--count", "1", "--enabled=true"],
    env: { SWITCHBOARD_FIXTURE_PASSWORD: "pw" },
  };
  const expected = "[redacted] [redacted] [redacted] [redacted] 1 true";
  const success = testSubscription.event.parse(await probeConnection(config, requested()));
  assert.equal(success.server?.name, expected);
  assert.deepEqual(success.toolNames, [expected]);
  const failureConfig = { ...config, args: [fixture, "reflect-fail", ...config.args!.slice(2)] };
  const failure = testSubscription.event.parse(await probeConnection(failureConfig, requested()));
  assert.equal(failure.message, "probeListFailed");
  assert.equal(failure.stderrTail, expected);
});

test("stdio probe redacts credentials in padded URL arguments while passing the original URL to the process", async () => {
  const url = " https://u%2B:p%3A@example.test/u%2B?Sig=qs&page=2 ";
  const run = (mode: string) => probeConnection({ type: "stdio", command: process.execPath, args: [fixture, mode, url] }, requested());
  const expected = "[redacted] [redacted] [redacted] page=2 padded";
  const success = testSubscription.event.parse(await run("reflect-url"));
  assert.equal(success.protocolVersion, "2025-06-18");
  assert.equal(success.server?.name, expected);
  assert.deepEqual(success.toolNames, [expected]);
  const failure = testSubscription.event.parse(await run("reflect-url-fail"));
  assert.equal(failure.message, "probeListFailed");
  assert.equal(failure.stderrTail, expected);
});

test("stdio probe redacts secret flag values that start with two dashes", async () => {
  const run = (mode: string) => probeConnection({
    type: "stdio", command: process.execPath, args: [fixture, mode, "--token", "--fixture-value", "visible"],
  }, requested());
  const success = testSubscription.event.parse(await run("reflect-value"));
  assert.equal(success.server?.name, "[redacted] visible");
  assert.deepEqual(success.toolNames, ["[redacted] visible"]);
  const failure = testSubscription.event.parse(await run("reflect-value-fail"));
  assert.equal(failure.message, "probeListFailed");
  assert.equal(failure.stderrTail, "[redacted] visible");
});

test("stdio probe recognizes alternate credential flag names and extracts bare Bearer and Basic values", async () => {
  const config: Extract<McpServerConfig, { type: "stdio" }> = {
    type: "stdio", command: process.execPath,
    args: [fixture, "reflect-flags", "--apiKey", "Bearer bk", "--api_key=Basic ak", "--api-key", "kp",
      "--accessToken=ct", "--client-secret", "cs", "--authorization=Bearer az", "--count=1"],
  };
  const expected = "[redacted] [redacted] [redacted] [redacted] [redacted] [redacted] [redacted] [redacted] [redacted] 1";
  const result = testSubscription.event.parse(await probeConnection(config, requested()));
  assert.equal(result.server?.name, expected);
  assert.deepEqual(result.toolNames, [expected]);
});

test("stdio skips startup noise and redacts configured and inherited env values", async (t) => {
  const success = testSubscription.event.parse(await probeConnection(stdio("ok"), requested()));
  assert.equal(success.ok, true);
  assert.equal(success.server?.name, "stdio-[redacted]");
  assert.deepEqual(success.toolNames, ["tool-[redacted]"]);
  assert.equal(success.hasMore, true);
  const previous = process.env.SWITCHBOARD_FIXTURE_SECRET;
  process.env.SWITCHBOARD_FIXTURE_SECRET = secret;
  t.after(() => {
    if (previous === undefined) delete process.env.SWITCHBOARD_FIXTURE_SECRET;
    else process.env.SWITCHBOARD_FIXTURE_SECRET = previous;
  });
  const { env, ...inherited } = stdio("fail");
  const failure = testSubscription.event.parse(await probeConnection(inherited, requested()));
  assert.equal(failure.stage, "list");
  assert.equal(failure.message, "probeListFailed");
  assert.ok(failure.stderrTail);
  assert.ok(failure.stderrTail.endsWith("[redacted] end"));
  assert.ok(Buffer.byteLength(failure.stderrTail) <= 4096);
  assert.ok(!failure.stderrTail.includes(secret));
});

test("short environment values do not alter versions and long values are still redacted", async () => {
  const config = stdio("ok");
  const result = await probeConnection({ ...config, env: { ...config.env, SHLVL: "1" } }, requested());
  assert.equal(result.protocolVersion, "2025-06-18");
  assert.equal(result.server?.version, "1.0");
  assert.equal(result.server?.name, "stdio-[redacted]");
  assert.deepEqual(result.toolNames, ["tool-[redacted]"]);
});

test("truncating stderr never exposes fragments of repeated credentials", async () => {
  const longInheritedValues = Object.entries(process.env)
    .filter(([, value]) => Buffer.byteLength(value ?? "") > 4096)
    .map(([name]) => [name, ""] as const);
  const env = { ...Object.fromEntries(longInheritedValues), SWITCHBOARD_FIXTURE_SECRET: secret };
  const maxValueBytes = Object.values({ ...process.env, ...env })
    .reduce((max, value) => Math.max(max, Buffer.byteLength(value ?? "")), 0);
  // Position the old raw tail boundary halfway into a credential.
  const padding = (4096 + maxValueBytes - Math.floor(secret.length / 2) - " end".length) % secret.length;
  const failure = await probeConnection({ ...stdio("repeat-secret", String(padding)), env }, requested());
  assert.equal(failure.stage, "list");
  assert.ok(failure.stderrTail);
  assert.ok(failure.stderrTail.endsWith(" end"));
  assert.ok(failure.stderrTail.includes("[redacted]"));
  assert.ok(Buffer.byteLength(failure.stderrTail) <= 4096);
  for (let start = 0; start <= secret.length - 6; start++) {
    assert.equal(failure.stderrTail.includes(secret.slice(start, start + 6)), false, "stderr contains a credential fragment");
  }
});

type TestHandler = (input: ProbeInput, context: { signal: AbortSignal; push(event: ProbeResult): Promise<void> }) => Promise<void>;
type PrepareHandler = (target: ProbeTarget) => ProbeInput;
type ExportHandler = (input: { format: "claude"; serverIds: string[] }) => Promise<unknown>;

function installHandlers(entries: ServerEntry[]) {
  const saved = { status: "ready" as const, revision: "saved", values: switchboardSettings.schema.parse({ servers: entries }) };
  const { cleanup, handlers } = startPlugin(paseoHome, async () => saved);
  const probe = handlers.get(testSubscription.name) as TestHandler | undefined;
  const prepare = handlers.get(prepareTestRpc.name) as PrepareHandler | undefined;
  const exportSaved = handlers.get(exportRpc.name) as ExportHandler | undefined;
  assert.ok(probe && prepare && exportSaved);
  return { probe, prepare, cleanup, exportSaved };
}

test("the registered subscription validates revisions and never replays a ticket after a long disconnect", async (t) => {
  let now = 1_000_000;
  t.mock.method(performance, "now", () => now);
  const marker = await fixtureMarker(t);
  const { probe, prepare, cleanup } = installHandlers([{ id: "stdio", name: "stdio", enabled: false, config: stdio("ok", marker) }]);
  t.after(cleanup);
  const events: ProbeResult[] = [];
  const context = { signal: requested(), push: async (event: ProbeResult) => { events.push(testSubscription.event.parse(event)); } };
  const input = { name: "stdio", revision: "saved" };
  await probe(prepare({ ...input, revision: "stale" }), context);
  assert.equal(events[0].message, "probeRevisionChanged");
  assert.equal(await readOptional(marker), "");
  const accepted = prepareTestRpc.output.parse(prepare(input));
  await probe(accepted, context);
  now += 11 * 60_000;
  await probe(accepted, context);
  assert.deepEqual(events.map(({ ok, message }) => [ok, message]), [
    [false, "probeRevisionChanged"], [true, undefined], [false, "probeInterrupted"],
  ]);
  assert.equal(await readFile(marker, "utf8"), "spawn\n");
  assert.ok(!JSON.stringify(events).includes(secret));
});

test("expired, unknown, and pre-restart tickets never start the saved command", async (t) => {
  let now = 1_000_000;
  t.mock.method(performance, "now", () => now);
  const marker = await fixtureMarker(t);
  const entries = [{ id: "stdio", name: "stdio", enabled: true, config: stdio("ok", marker) }];
  const original = installHandlers(entries);
  t.after(original.cleanup);
  const target = { name: "stdio", revision: "saved" };
  const events: ProbeResult[] = [];
  const context = { signal: requested(), push: async (event: ProbeResult) => { events.push(event); } };
  const expired = original.prepare(target);
  now += 120_000;
  await original.probe(expired, context);
  await original.probe({ ticket: randomUUID() }, context);
  const issuedBeforeRestart = original.prepare(target);
  await original.cleanup();
  const restarted = installHandlers(entries);
  t.after(restarted.cleanup);
  await restarted.probe(issuedBeforeRestart, context);
  assert.deepEqual(events.map(({ message }) => message), [
    "probeInterrupted", "probeInterrupted", "probeInterrupted",
  ]);
  assert.equal(await readOptional(marker), "");
});

test("export RPC uses only selected entries from saved settings", async () => {
  const { exportSaved, cleanup } = installHandlers([
    { id: "omitted", name: "omitted", enabled: false, config: stdio("ok") },
    { id: "saved", name: "saved", enabled: true, config: { type: "http", url: "https://example.test/mcp" } },
  ]);
  try {
    const result = exportRpc.output.parse(await exportSaved({ format: "claude", serverIds: ["saved", "unknown"] }));
    assert.deepEqual(JSON.parse(result.text), { mcpServers: { saved: { type: "http", url: "https://example.test/mcp" } } });
    assert.equal(result.containsSecrets, false);
  } finally {
    await cleanup();
  }
});

async function fixtureMarker(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "switchboard-probe-"));
  const marker = join(dir, "fixture");
  t.after(async () => {
    for (const file of [marker, marker + ".child"]) {
      if (await readOptional(file)) await unlink(file);
    }
    await rmdir(dir);
  });
  return marker;
}

async function readOptional(file: string) {
  try {
    return await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw error;
  }
}

async function eventually<T>(poll: () => Promise<T>) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const result = await poll();
    if (result) return result;
    await delay(20);
  }
  assert.fail("fixture did not reach the expected state");
}

async function pids(marker: string) {
  return eventually(async () => {
    const root = Number(await readOptional(marker));
    const child = Number(await readOptional(marker + ".child"));
    return root > 0 && child > 0 ? [root, child] : undefined;
  });
}

async function alive(pid: number) {
  try {
    process.kill(pid, 0);
    if (process.platform === "linux") {
      const stat = await readOptional("/proc/" + pid + "/stat");
      return Boolean(stat) && stat.slice(stat.lastIndexOf(")") + 2, stat.lastIndexOf(")") + 3) !== "Z";
    }
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
    throw error;
  }
}

test("stdio timeout kills a POSIX process group even when the parent and grandchild ignore SIGTERM", {
  skip: process.platform === "win32",
}, async (t) => {
  const marker = await fixtureMarker(t);
  const outcome = probeConnection(stdio("hang", marker), requested(), 800);
  const group = await pids(marker);
  assert.deepEqual(await Promise.all(group.map(alive)), [true, true]);
  assert.equal((await outcome).stage, "timeout");
  await eventually(async () => !(await Promise.all(group.map(alive))).some(Boolean));
});

test("subscription disconnect and plugin cleanup terminate stdio groups without emitting results", {
  skip: process.platform === "win32",
}, async (t) => {
  const markers = await Promise.all([fixtureMarker(t), fixtureMarker(t)]);
  const entries = markers.map((marker, index) => ({ id: String(index), name: String(index), enabled: true, config: stdio("hang", marker) }));
  const { probe, prepare, cleanup } = installHandlers(entries);
  t.after(cleanup);
  const events: ProbeResult[] = [];
  const controllers = [new AbortController(), new AbortController()];
  const inputs = entries.map(({ name }) => prepare({ name, revision: "saved" }));
  const push = async (event: ProbeResult) => { events.push(event); };
  const outcomes = inputs.map((input, index) => probe(input, { signal: controllers[index].signal, push }));
  const groups = await Promise.all(markers.map(pids));
  controllers[0].abort();
  await outcomes[0];
  await probe(inputs[0], { signal: requested(), push });
  assert.deepEqual(events.map(({ message }) => message), ["probeInterrupted"]);
  assert.equal((await readFile(markers[0], "utf8")).trim().split("\n").length, 1);
  await cleanup();
  await outcomes[1];
  assert.equal(events.length, 1);
  await eventually(async () => !(await Promise.all(groups.flat().map(alive))).some(Boolean));
});
