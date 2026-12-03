import { readFile } from "node:fs/promises";
import { URL } from "node:url";
import { initWasm, Resvg } from "@resvg/resvg-wasm";
import { COMPOSIO_ICON_MAX_PNG_BYTES, itemSlug } from "../shared/composio-contracts.ts";
import { nodeAbortSignal } from "./abort-signal.ts";

const FETCH_TIMEOUT = 5_000;
const MAX_SVG_BYTES = 256 * 1024;
const ICON_WIDTH = 96;
const MAX_ICON_HEIGHT = 1024;
const CONCURRENCY = 8;
const CACHE_SIZE = 500;
const RETRY_DELAY = 30_000;

async function readWasm() {
  if (import.meta.url) {
    return readFile(new URL(import.meta.resolve("@resvg/resvg-wasm/index_bg.wasm")));
  }
  // Paseo evaluates a CommonJS bundle without a plugin-relative filename.
  return (await import("@resvg/resvg-wasm/index_bg.wasm", { with: { type: "bytes" } })).default;
}

let renderer: Promise<boolean> | undefined;
function rendererReady() {
  return renderer ??= readWasm().then(initWasm).then(() => true, () => {
    console.error("[switchboard] composio icon renderer");
    return false;
  });
}

function renderIcon(svg: string): string | undefined {
  const icon = new Resvg(svg, { fitTo: { mode: "width", value: ICON_WIDTH }, font: { loadSystemFonts: false } });
  try {
    // The getters round to integers, so bound the scaled height using the tallest and narrowest possible dimensions.
    if ((icon.height + 0.5) * ICON_WIDTH > (icon.width - 0.5) * MAX_ICON_HEIGHT) return;
    const image = icon.render();
    try {
      const png = image.asPng();
      if (png.byteLength <= COMPOSIO_ICON_MAX_PNG_BYTES) return Buffer.from(png).toString("base64");
    } finally {
      image.free();
    }
  } finally {
    icon.free();
  }
}

async function fetchToolkitIcon(slug: string): Promise<string | undefined> {
  try {
    if (!await rendererReady()) return;
    const signal = nodeAbortSignal.timeout(FETCH_TIMEOUT);
    const response = await fetch("https://logos.composio.dev/api/" + slug, {
      credentials: "omit", redirect: "error", signal,
    });
    if (!response.body) return;
    const contentType = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
    if (!response.ok || contentType !== "image/svg+xml" || signal.aborted) {
      void response.body.cancel().catch(() => {});
      return;
    }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_SVG_BYTES) return;
        chunks.push(value);
      }
      const svg = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, size));
      if (!signal.aborted) return renderIcon(svg);
    } finally {
      void reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  } catch {
    // The app shows an initial when its icon is unavailable.
  }
}

export function createComposioIcons() {
  const cache = new Map<string, { png: string | undefined; retryAt: number }>();
  const flights = new Map<string, Promise<string | undefined>>();

  return async function toolkitIcon(slug: string): Promise<string | undefined> {
    if (!itemSlug.safeParse(slug).success) return;
    for (;;) {
      const cached = cache.get(slug);
      if (cached) {
        cache.delete(slug);
        if (cached.retryAt > Date.now()) {
          cache.set(slug, cached);
          return cached.png;
        }
      }
      const active = flights.get(slug);
      if (active) return active;
      if (flights.size >= CONCURRENCY) {
        await Promise.race(flights.values());
        continue;
      }
      const flight = fetchToolkitIcon(slug).then((png) => {
        cache.set(slug, { png, retryAt: png === undefined ? Date.now() + RETRY_DELAY : Infinity });
        const oldest = cache.keys().next().value;
        if (cache.size > CACHE_SIZE && oldest !== undefined) cache.delete(oldest);
        return png;
      }).finally(() => { flights.delete(slug); });
      flights.set(slug, flight);
      return flight;
    }
  };
}
