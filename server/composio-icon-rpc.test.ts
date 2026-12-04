import assert from "node:assert/strict";
import { test } from "node:test";
import {
  COMPOSIO_ICON_MAX_PNG_BYTES, composioConnectedAppsRpc, composioIconRpc, composioKeyRpc, composioStatusRpc, composioToolkitsRpc,
} from "../shared/composio-contracts.ts";
import { nodeAbortSignal } from "./abort-signal.ts";
import { composioExtendedLogoSamples, composioFixture, composioLogoSamples, composioRasterLogoSamples } from "./fixtures/composio.ts";
import { oauthHome } from "./fixtures/oauth.ts";
import { gate, runtime } from "./fixtures/composio-runtime.ts";

const pngSignature = "89504e470d0a1a0a";

const svgResponse = (svg: string) => new Response(svg, { headers: { "Content-Type": "image/svg+xml; charset=utf-8" } });

const svgDocument = (body: string) => '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 12 12">' +
  body + "</svg>";

const svgDrawing = '<rect width="12" height="12" fill="#c12420"/>';

function assertPng(result: { png?: string }, slug: string, secrets: string[]) {
  assert.deepEqual(Object.keys(result), ["png"], slug);
  assert.ok(result.png, slug);
  const bytes = Buffer.from(result.png, "base64");
  assert.equal(bytes.subarray(0, 8).toString("hex"), pngSignature, slug);
  assert.equal(bytes.toString("ascii", 12, 16), "IHDR", slug);
  assert.equal(bytes.readUInt32BE(16), 96, slug);
  assert.ok(bytes.readUInt32BE(20) <= 1024, slug);
  assert.ok(bytes.length <= COMPOSIO_ICON_MAX_PNG_BYTES, slug);
  const visible = JSON.stringify(result) + bytes.toString("latin1");
  assert.doesNotMatch(visible, /<svg|script|role|example\.test/i, slug);
  for (const secret of secrets) assert.equal(visible.includes(secret), false, slug);
}

test("Composio icon RPC fetches a public PNG without login or credentials and reuses its cache", { timeout: 5000 }, async (t) => {
  const fixture = composioFixture(t);
  const { home } = await oauthHome(t);
  const app = runtime(t, home);
  const log = t.mock.method(console, "error", () => {});
  assert.equal((await app.rpc(composioStatusRpc, {})).state, "signedOut");
  const icon = await app.rpc(composioIconRpc, { slug: "gmail" });
  assertPng(icon, "gmail", [...Object.values(fixture.secrets), fixture.mcpUrl(1)]);
  assert.deepEqual(await app.rpc(composioIconRpc, { slug: "gmail" }), icon);
  assert.deepEqual(fixture.logoCalls.map(({ url, headers, credentials }) => [url, [...headers], credentials]), [
    ["https://logos.composio.dev/api/gmail", [], "omit"],
  ]);
  assert.equal(fixture.calls.length, 0);
  assert.equal(log.mock.callCount(), 0);
});

test("Composio icon RPC validates slugs and the PNG Base64 contract", { timeout: 5000 }, async (t) => {
  const fixture = composioFixture(t);
  const { home } = await oauthHome(t);
  const app = runtime(t, home);
  for (const slug of ["", "../gmail", "gmail?x", "Gmail", "x".repeat(129)]) {
    assert.equal(composioIconRpc.input.safeParse({ slug }).success, false, slug);
    assert.deepEqual(await app.rpcRaw(composioIconRpc.name, { slug }), {});
  }
  assert.equal(composioIconRpc.input.safeParse({ slug: "a-b_1" }).success, true);
  for (const png of ["", "<svg/>", "a===", "AAAA".repeat(Math.ceil(COMPOSIO_ICON_MAX_PNG_BYTES / 3) + 1)]) {
    assert.equal(composioIconRpc.output.safeParse({ png }).success, false);
  }
  assert.equal(fixture.logoCalls.length, 0);
});

test("Composio bounds the rendered height of fractional SVG dimensions", { timeout: 5000 }, async (t) => {
  const fixture = composioFixture(t);
  const { home } = await oauthHome(t);
  const app = runtime(t, home);
  fixture.state.logoResponse = (slug) => {
    const dimensions = slug === "within-limit" ? 'width="96.4" height="1018.4"' : 'width="95.6" height="1023.6"';
    return svgResponse('<svg xmlns="http://www.w3.org/2000/svg" ' + dimensions +
      '><rect width="100%" height="100%"/></svg>');
  };

  const withinLimit = await app.rpc(composioIconRpc, { slug: "within-limit" });
  assertPng(withinLimit, "within-limit", Object.values(fixture.secrets));
  const overflow = await app.rpc(composioIconRpc, { slug: "over-limit" });
  assert.equal(overflow.png && Buffer.from(overflow.png, "base64").readUInt32BE(20), undefined,
    "the overflowing SVG should return no PNG");
});

test("Composio icon RPC handles invalid responses and retries cached failures after 30 seconds", { timeout: 5000 }, async (t) => {
  const fixture = composioFixture(t);
  const { home } = await oauthHome(t);
  const app = runtime(t, home);
  const log = t.mock.method(console, "error", () => {});
  let oversizedCancelled = false;
  const noisySvg = '<svg xmlns="http://www.w3.org/2000/svg" width="96" height="300">' +
    '<defs><filter id="noise" x="0" y="0" width="1" height="1">' +
    '<feTurbulence type="fractalNoise" baseFrequency=".6" numOctaves="2"/></filter></defs>' +
    '<rect width="96" height="300" filter="url(#noise)"/></svg>';
  const responses = new Map<string, () => Response>([
    ["oversized", () => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          const chunk = new Uint8Array(128 * 1024);
          controller.enqueue(chunk);
          controller.enqueue(chunk);
          controller.enqueue(Uint8Array.of(0));
        },
        cancel() { oversizedCancelled = true; },
      });
      return new Response(body as unknown as ConstructorParameters<typeof Response>[0], { headers: { "Content-Type": "image/svg+xml" } });
    }],
    ["plain", () => new Response(fixture.logoSvg, { headers: { "Content-Type": "text/plain" } })],
    ["redirected", () => Response.redirect("https://example.test/logo.svg")],
    ["malformed", () => svgResponse("<svg><path " + fixture.secrets.provider)],
    ["nonutf8", () => new Response(Uint8Array.of(0xff), { headers: { "Content-Type": "image/svg+xml" } })],
    ["tall", () => svgResponse('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 10000"><rect width="1" height="10000"/></svg>')],
    ["oversized-png", () => svgResponse(noisySvg)],
    ["offline", () => { throw new TypeError(fixture.secrets.provider); }],
  ]);
  const failed = [...responses.keys()];
  fixture.state.logoResponse = (slug) => responses.get(slug)?.() ?? svgResponse(fixture.logoSvg);
  const before = Date.now();
  const now = t.mock.method(Date, "now", () => before);
  const getIcon = (slug: string) => app.rpc(composioIconRpc, { slug });
  const normal = await getIcon("normal");
  assertPng(normal, "normal", Object.values(fixture.secrets));
  assert.deepEqual(await Promise.all(failed.map(getIcon)), failed.map(() => ({})));
  assert.equal(oversizedCancelled, true);
  responses.clear();
  now.mock.mockImplementation(() => before + 29_999);
  assert.deepEqual(await Promise.all(failed.map(getIcon)), failed.map(() => ({})));
  assert.equal(fixture.logoCalls.length, failed.length + 1);
  now.mock.mockImplementation(() => before + 30_000);
  const recovered = await Promise.all(failed.map(getIcon));
  assert.deepEqual(recovered, failed.map(() => normal));
  assert.equal(fixture.logoCalls.length, failed.length * 2 + 1);
  assert.equal(log.mock.callCount(), 0);
});

test("Composio uses a five-second deadline for the entire logo response", { timeout: 5000 }, async (t) => {
  const fixture = composioFixture(t);
  const { home } = await oauthHome(t);
  const app = runtime(t, home);
  const log = t.mock.method(console, "error", () => {});
  const deadline = new AbortController();
  const timeout = t.mock.method(nodeAbortSignal, "timeout", () => deadline.signal);
  const reading = gate();
  fixture.state.logoResponse = (_slug, signal) => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        signal.addEventListener("abort", () => controller.error(new Error(fixture.secrets.provider)), { once: true });
      },
      pull() { reading.resolve(); },
    });
    return new Response(body as unknown as ConstructorParameters<typeof Response>[0], { headers: { "Content-Type": "image/svg+xml" } });
  };
  const loading = app.rpc(composioIconRpc, { slug: "slow" });
  await reading.promise;
  deadline.abort();
  assert.deepEqual(await loading, {});
  assert.deepEqual(timeout.mock.calls.map(({ arguments: args }) => args), [[5000]]);
  assert.equal(log.mock.callCount(), 0);
});

test("Composio rasterizes captured logos, local SVG references and common SVG variants", { timeout: 5000 }, async (t) => {
  const fixture = composioFixture(t);
  const { home } = await oauthHome(t);
  const app = runtime(t, home);
  const variants = {
    ...composioLogoSamples,
    ...composioExtendedLogoSamples,
    ...composioRasterLogoSamples,
    local: svgDocument('<defs><linearGradient id="gradient"><stop stop-color="blue"/></linearGradient></defs>' +
      '<rect width="12" height="12" fill="url(#gradient)"/>'),
  };
  const samples = new Map(Object.entries(variants));
  fixture.state.logoResponse = (slug) => svgResponse(samples.get(slug)!);
  for (const slug of samples.keys()) {
    assertPng(await app.rpc(composioIconRpc, { slug }), slug, Object.values(fixture.secrets));
  }
});

test("Composio logo RPC returns only PNG for SVGs with script, external resources or interactive attributes", { timeout: 5000 }, async (t) => {
  const fixture = composioFixture(t);
  const { home } = await oauthHome(t);
  const app = runtime(t, home);
  const log = t.mock.method(console, "error", () => {});
  const external = [
    '<rect style="fill:url(https://example.test/palette.svg)"/>',
    '<rect filter="url(//example.test/filter.svg)"/>',
    '<rect fill="url(palette.svg)"/>',
    '<style>@import "theme.css";</style>',
    '<image href="https://example.test/logo.png"/>',
    '<image href="#local"/>',
    ...[
      'xlinkHref="//example.test/logo.png"', 'xlinkHref="relative.png"', 'xlink-href="relative.png"',
      'HREF="relative.png"', 'href="relative.png"', 'data-href-value="relative.png"', 'aria-label="//example.test/logo.png"',
    ].map((attribute) => "<use " + attribute + "/>"),
  ];
  const interactive = [
    'role="form"', 'type="submit"', 'action="local"', 'onclick=""', 'tabindex="0"', 'class="drawing"',
    'RoLe="img"', 'tabIndex="0"', 'formAction="local"', 'style="fill:red;position:fixed"', 'xml:base="local"',
  ].map((attribute) => '<rect width="1" height="1" ' + attribute + "/>");
  const metadata = '<title>Title</title><desc>Description</desc><metadata>https://example.test/metadata</metadata>' +
    "<!-- https://example.test/comment " + fixture.secrets.user + " -->";
  const contents = [
    ...external, ...interactive, '<script>' + fixture.secrets.provider + '</script>', metadata,
  ];
  const samples = contents.map((content) => svgDocument(svgDrawing + content));
  samples.push('<?xml version="1.0"?><!DOCTYPE svg SYSTEM "https://example.test/icon.dtd">' +
    svgDocument(svgDrawing + '<g xmlns:inkscape="https://example.test/editor" inkscape:version="1">' + metadata + '</g>'));
  fixture.state.logoResponse = (slug) => svgResponse(samples[Number(slug.slice(7))]!);
  for (const [index] of samples.entries()) {
    const slug = "sample-" + index;
    const result = await app.rpcRaw(composioIconRpc.name, { slug }) as { png?: string };
    assertPng(result, slug, [...Object.values(fixture.secrets), fixture.mcpUrl(1), "theme.css", "relative.png", "Description"]);
  }
  assert.equal(fixture.logoCalls.length, samples.length);
  assert.equal(log.mock.callCount(), 0);
});

test("Composio lists stay available while an independent icon request is pending", { timeout: 5000 }, async (t) => {
  const fixture = composioFixture(t);
  const { home } = await oauthHome(t);
  const app = runtime(t, home);
  await app.rpc(composioKeyRpc, { apiKey: fixture.secrets.project });
  const starting = gate();
  const release = gate();
  fixture.state.logoResponse = async () => {
    starting.resolve();
    await release.promise;
    return svgResponse(fixture.logoSvg);
  };
  const pending = app.rpc(composioIconRpc, { slug: "gmail" });
  try {
    await starting.promise;
    const [catalog, connected] = await Promise.all([
      app.rpc(composioToolkitsRpc, { search: "" }), app.rpc(composioConnectedAppsRpc, {}),
    ]);
    assert.equal(catalog.cursor, "page-two");
    assert.equal(catalog.items[0]?.name, "Gmail");
    assert.equal(connected.items[0]?.name, "Gmail");
    assert.equal(fixture.logoCalls.length, 1);
  } finally {
    release.resolve();
  }
  assertPng(await pending, "gmail", Object.values(fixture.secrets));
});

test("Composio icon RPC shares eight request slots and deduplicates pending slugs", { timeout: 5000 }, async (t) => {
  const fixture = composioFixture(t);
  const { home } = await oauthHome(t);
  const app = runtime(t, home);
  const firstBatch = gate();
  const release = gate();
  let active = 0;
  let peak = 0;
  fixture.state.logoResponse = async () => {
    peak = Math.max(peak, ++active);
    if (active === 8) firstBatch.resolve();
    await release.promise;
    active--;
    return svgResponse(fixture.logoSvg);
  };
  const slugs = Array.from({ length: 13 }, (_, index) => "app-" + index);
  const getIcon = (slug: string) => app.rpc(composioIconRpc, { slug });
  const requests = Promise.all([...slugs, slugs[0]!, slugs[12]!].map(getIcon));
  try {
    await firstBatch.promise;
    assert.equal(fixture.logoCalls.length, 8);
  } finally {
    release.resolve();
  }
  const results = await requests;
  assert.equal(peak, 8);
  assert.deepEqual(fixture.logoCalls.map(({ url }) => url.split("/").at(-1)).sort(), [...slugs].sort());
  for (const result of results) assertPng(result, "concurrent", Object.values(fixture.secrets));
});

test("Composio evicts the least recently used icon after 500 entries", { timeout: 5000 }, async (t) => {
  const fixture = composioFixture(t);
  const { home } = await oauthHome(t);
  const app = runtime(t, home);
  const getIcon = (index: number) => app.rpc(composioIconRpc, { slug: "cache-" + index });
  for (let index = 0; index < 500; index++) await getIcon(index);
  await getIcon(0);
  assert.equal(fixture.logoCalls.length, 500);
  await getIcon(500);
  await getIcon(0);
  assert.equal(fixture.logoCalls.length, 501);
  await getIcon(1);
  assert.equal(fixture.logoCalls.length, 502);
});
