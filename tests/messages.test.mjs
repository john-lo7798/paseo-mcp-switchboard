import assert from "node:assert/strict";
import { test } from "node:test";

test("client messages pass real @getpaseo/plugin defineTranslations validation across all locales", async () => {
  const { messages } = await import("../client/messages.ts");
  const enKeys = Object.keys(messages.resources.en).sort();
  const zhKeys = Object.keys(messages.resources["zh-CN"]).sort();
  assert.equal(enKeys.length > 0, true);
  assert.deepEqual(zhKeys, enKeys);
});
