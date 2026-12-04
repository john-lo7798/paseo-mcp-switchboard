import { customFetch } from "oauth4webapi";
import { z } from "zod";
import { nodeAbortSignal } from "./abort-signal.ts";
import { OAuthFailure, oauthFetch } from "./oauth-discovery.ts";
import type { ComposioRecord } from "./store.ts";

const API_ORIGIN = "https://backend.composio.dev";
const API = API_ORIGIN + "/api/v3.1";
export const limit = () => nodeAbortSignal.timeout(25_000);
export const wireValue = z.string().regex(/^[\x21-\x7e]+$/).max(512);

export class ComposioError extends Error {
  constructor(readonly category: "network" | "protocol" | "relogin" | "upstream" | "unavailable", readonly status?: number) {
    super("composioUnavailable");
  }
}

export function logComposioFailure(error: unknown) {
  const failure = error instanceof ComposioError ? error : undefined;
  const status = failure?.status;
  console.error("[switchboard] composio " + (failure?.category ?? "unavailable") + (status === undefined ? "" : " " + status));
}

export function credentials(record: ComposioRecord): Record<string, string> {
  return record.mode === "project" ? { "x-api-key": record.apiKey } : {
    "x-user-api-key": record.apiKey, "x-org-id": record.orgId, "x-project-id": record.projectId,
  };
}

export async function request(path: string, options: {
  method?: string; headers?: Record<string, string>; body?: object; signal: AbortSignal;
}) {
  const { method, headers, body, signal } = options;
  try {
    return await oauthFetch(API_ORIGIN, signal)[customFetch](API + path, {
      method, headers: { Accept: "application/json", ...headers, ...(body && { "Content-Type": "application/json" }) },
      body: body && JSON.stringify(body),
    });
  } catch (error) {
    throw new ComposioError(error instanceof OAuthFailure ? "protocol" : "network");
  }
}

export async function json(response: Response): Promise<unknown> {
  if (!response.ok) throw new ComposioError(response.status === 401 ? "relogin" : "upstream", response.status);
  try {
    return await response.json();
  } catch {
    throw new ComposioError("protocol");
  }
}

export function read<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new ComposioError("protocol");
  return parsed.data;
}

export function display(record: ComposioRecord, value: unknown, max = 240): string | undefined {
  if (typeof value !== "string" || !value.trim()) return;
  if (value.includes(record.apiKey) || (record.session && value.includes(record.session.mcpUrl))
    || /(?:uak_|ak_|[?&]cliKey=)/i.test(value)) return;
  return value.trim().slice(0, max);
}

export const unavailable = () => new ComposioError("unavailable");
