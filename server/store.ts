import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { chmod, lstat, mkdir, open, rename, rmdir, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { isOAuthEndpoint } from "../shared/oauth-contracts.ts";
import { isComposioUrl } from "./composio-url.ts";

const MAX_BYTES = 1024 * 1024;
const endpoint = z.string().refine((value) => isOAuthEndpoint(value));
export const oauthToken = z.string().regex(/^[\x21-\x7e]+$/);
const record = z.object({
  as: z.object({ issuer: endpoint, token_endpoint: endpoint, revocation_endpoint: endpoint.optional() }),
  client: z.object({
    client_id: z.string().min(1), client_secret: z.string().min(1).optional(), redirect_uri: z.string(),
    auth_method: z.enum(["none", "client_secret_basic", "client_secret_post"]),
  }),
  tokens: z.object({
    access_token: oauthToken, refresh_token: oauthToken.optional(), expires_at: z.number().optional(), scope: z.string().optional(),
  }).optional(),
  problem: z.enum(["relogin", "error"]).optional(),
  clientInvalid: z.boolean().optional(),
  lastRefreshAt: z.number().optional(),
  updatedAt: z.string(),
});
const composioFields = {
  userId: oauthToken,
  generation: z.uuid().optional(),
  problem: z.literal("invalid").optional(),
  session: z.object({ id: oauthToken, mcpUrl: z.string().refine(isComposioUrl) }).optional(),
};
const composioRecord = z.discriminatedUnion("mode", [
  z.object({ ...composioFields, mode: z.literal("project"), apiKey: oauthToken.regex(/^ak_.+/).max(512) }),
  z.object({ ...composioFields, mode: z.literal("user"), apiKey: oauthToken.regex(/^uak_.+/).max(512),
    orgId: oauthToken, projectId: oauthToken, account: z.object({ email: z.string().optional(), org: z.string().optional() }) }),
]);
const schema = z.object({
  version: z.literal(1),
  secret: z.string().regex(/^[\da-f]{64}$/),
  gatewayPort: z.number().int().min(1).max(65535).optional(),
  oauth: z.record(endpoint, record),
  composioUserId: oauthToken.optional(),
  composio: composioRecord.optional(),
});
export type OAuthRecord = z.infer<typeof record>;
export type CredentialData = z.infer<typeof schema>;
export type ComposioRecord = z.infer<typeof composioRecord>;

export class CredentialSchemaError extends Error {
  constructor() { super("credentialStoreInvalid"); }
}

export const newSecret = () => randomBytes(32).toString("hex");
const empty = (): CredentialData => ({ version: 1, secret: newSecret(), oauth: {} });

function missing(error: unknown) {
  return (error as NodeJS.ErrnoException | undefined)?.code === "ENOENT";
}

export function createCredentialStore(home = process.env.PASEO_HOME ?? join(homedir(), ".paseo")) {
  const parent = join(home, "plugin-data");
  const directory = join(parent, "mcp-switchboard");
  const file = join(directory, "credentials.json");
  let data: CredentialData | undefined;
  let queue = Promise.resolve();

  async function verifyDirectories(create = false) {
    if (create) await mkdir(home, { recursive: true });
    for (const path of [parent, directory]) {
      if (create) await mkdir(path, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "EEXIST") throw error;
      });
      if (!(await lstat(path)).isDirectory()) throw new Error("unsafeCredentialsDirectory");
    }
    if (create) await chmod(directory, 0o700);
  }

  const ready = (async () => {
    try {
      await verifyDirectories();
      const stat = await lstat(file);
      if (!stat.isFile() || stat.size > MAX_BYTES) return;
      const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
      try {
        if (!(await handle.stat()).isFile()) return;
        const buffer = Buffer.alloc(MAX_BYTES + 1);
        let length = 0;
        while (length < buffer.length) {
          const { bytesRead } = await handle.read(buffer, length, buffer.length - length, null);
          if (!bytesRead) break;
          length += bytesRead;
        }
        if (length <= MAX_BYTES) {
          const next = schema.parse(JSON.parse(buffer.toString("utf8", 0, length)));
          await chmod(directory, 0o700);
          await handle.chmod(0o600);
          data = next;
        }
      } finally {
        await handle.close();
      }
    } catch (error) {
      if (missing(error)) data = empty();
    }
  })();

  function serial(work: () => Promise<void>) {
    const update = queue.then(async () => { await ready; await work(); });
    queue = update.catch(() => {});
    return update;
  }

  return {
    ready,
    async idle() { await ready; await queue; },
    get data() { return data; },
    update(change: (current: CredentialData) => CredentialData | undefined, beforeCommit?: () => void) {
      return serial(async () => {
        if (!data) throw new Error("credentialStoreCorrupt");
        const next = change(data);
        if (!next) return;
        const validated = schema.safeParse(next);
        if (!validated.success) throw new CredentialSchemaError();
        const json = JSON.stringify(validated.data);
        if (Buffer.byteLength(json) > MAX_BYTES) throw new Error("credentialStoreFull");
        await verifyDirectories(true);
        const stat = await lstat(file).catch((error: unknown) => { if (!missing(error)) throw error; });
        if (stat && !stat.isFile()) throw new Error("unsafeCredentialsFile");
        const temp = join(directory, "." + randomBytes(16).toString("hex") + ".tmp");
        const handle = await open(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
        try {
          try {
            await handle.writeFile(json);
            await handle.sync();
          } finally {
            await handle.close();
          }
          beforeCommit?.();
          await rename(temp, file);
          // Keep record identity for compare-and-swap updates on other resources.
          data = next;
        } catch (error) {
          await unlink(temp).catch(() => {});
          throw error;
        }
      });
    },
    clear(gatewayPort?: number) {
      return serial(async () => {
        try {
          await verifyDirectories();
          await unlink(file).catch((error: unknown) => { if (!missing(error)) throw error; });
          await rmdir(directory).catch((error: NodeJS.ErrnoException) => {
            if (error.code !== "ENOTEMPTY" && !missing(error)) throw error;
          });
        } catch (error) {
          if (!missing(error)) throw error;
        }
        const port = gatewayPort ?? data?.gatewayPort;
        data = { ...empty(), ...(port !== undefined && { gatewayPort: port }) };
      });
    },
  };
}

export type CredentialStore = ReturnType<typeof createCredentialStore>;
