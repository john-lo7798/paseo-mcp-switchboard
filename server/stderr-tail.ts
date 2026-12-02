import { StringDecoder } from "node:string_decoder";
import { redactionPattern } from "../shared/redact.ts";

const TAIL_BYTES = 4096;

export function createStderrTail(secrets: readonly string[]) {
  const decoder = new StringDecoder("utf8");
  const pattern = redactionPattern(secrets);
  const lookahead = secrets.reduce((last, secret) => Math.max(last, secret.length - 1), 0);
  let pending = "";
  let tail: Buffer = Buffer.alloc(0);

  function redactChunk(chunk: string, final: boolean) {
    const text = pending + chunk;
    // Every match beginning before this point has enough input to finish.
    let limit = final ? text.length : Math.max(0, text.length - lookahead);
    if (limit > 0 && /[\uDC00-\uDFFF]/.test(text.charAt(limit))) limit--;
    if (limit === 0) {
      pending = text;
      return;
    }
    const parts: string[] = [];
    let end = 0;
    if (pattern) {
      for (const match of text.matchAll(pattern)) {
        if (match.index >= limit) break;
        parts.push(text.slice(end, match.index), "[redacted]");
        end = match.index + match[0].length;
      }
    }
    const boundary = Math.max(end, limit);
    parts.push(text.slice(end, boundary));
    pending = text.slice(boundary);
    const bytes = Buffer.concat([tail, Buffer.from(parts.join(""))]);
    let start = Math.max(0, bytes.length - TAIL_BYTES);
    while (start < bytes.length && (bytes[start] & 0xc0) === 0x80) start++;
    tail = Buffer.from(bytes.subarray(start));
  }

  return {
    write: (chunk: Buffer) => redactChunk(decoder.write(chunk), false),
    finish() {
      redactChunk(decoder.end(), true);
      return tail.toString("utf8");
    },
  };
}
