import assert from "node:assert/strict";
import { test } from "node:test";
import { createStderrTail } from "./stderr-tail.ts";

test("stderr redacts a secret split across chunks and preserves surrounding UTF-8", () => {
  const secret = "sec🔒ret-123";
  const bytes = Buffer.from("标签😀 " + secret + " 正常😀");
  const tail = createStderrTail([secret]);
  for (let i = 0; i < bytes.length; i++) tail.write(bytes.subarray(i, i + 1));
  assert.equal(tail.finish(), "标签😀 [redacted] 正常😀");
});
