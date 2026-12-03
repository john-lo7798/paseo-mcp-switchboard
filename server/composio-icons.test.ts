import assert from "node:assert/strict";
import { test } from "node:test";

test("Composio remembers a renderer initialization failure and logs only its category", { timeout: 5000 }, async (t) => {
  const secret = "ak_fixture-renderer-private";
  const initWasm = t.mock.fn(async () => { throw new Error(secret); });
  t.mock.module("@resvg/resvg-wasm", { namedExports: { initWasm, Resvg: class {} } });
  const { createComposioIcons } = await import("./composio-icons.ts");
  // Let Node finish emitting module-mocking warnings before capturing renderer logs.
  await new Promise<void>((resolve) => setImmediate(resolve));
  const log = t.mock.method(console, "error", () => {});
  const fetchLogo = t.mock.method(globalThis, "fetch", async () => { throw new Error(secret); });
  const getIcon = createComposioIcons();

  assert.deepEqual(await Promise.all([getIcon("gmail"), getIcon("slack")]), [undefined, undefined]);
  assert.equal(await createComposioIcons()("outlook"), undefined);
  assert.equal(initWasm.mock.callCount(), 1);
  assert.equal(fetchLogo.mock.callCount(), 0);
  assert.deepEqual(log.mock.calls.map(({ arguments: args }) => args), [["[switchboard] composio icon renderer"]]);
});
