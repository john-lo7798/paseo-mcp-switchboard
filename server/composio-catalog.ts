import { z } from "zod";
import { accountId as accountIdSchema, itemSlug, type ComposioAccount, type ComposioConnectedApp, type ComposioToolkit } from "../shared/composio-contracts.ts";
import { isRecord } from "../shared/switchboard.ts";
import { ComposioError, display, json, limit, read, unavailable } from "./composio-api.ts";
import type { createComposioSession } from "./composio-session.ts";
import { isComposioUrl } from "./composio-url.ts";
import type { ComposioRecord } from "./store.ts";

const MAX_ACCOUNT_PAGES = 20;
const MAX_ACCOUNT_ROWS = 1000;
const TOOLKIT_PAGE_SIZE = 50;
const TOOLKIT_NAME_CONCURRENCY = 8;
const TOOLKIT_NAME_CACHE_SIZE = MAX_ACCOUNT_ROWS;
type Session = NonNullable<ComposioRecord["session"]>;

type CatalogSession = ReturnType<typeof createComposioSession>["catalogSession"];

export function createComposioCatalog(
  { generation, assertGeneration, readyRecord, authenticated, session, current }: CatalogSession,
  toolkitNames: Map<string, string>,
) {
  async function toolkits(search: string, cursor?: string) {
    const expected = generation();
    const record = await readyRecord(expected);
    const term = search.trim();
    const query = new URLSearchParams({ limit: String(TOOLKIT_PAGE_SIZE), ...(term && { search: term }), ...(cursor && { cursor }) });
    const body = read(z.object({ items: z.array(z.unknown()), next_cursor: z.string().nullish() }),
      await json(await authenticated(expected, record, "/toolkits?" + query, { signal: limit() })));
    assertGeneration(expected);
    const items: ComposioToolkit[] = [];
    const seen = new Set<string>();
    for (const row of body.items) {
      if (!isRecord(row)) continue;
      const slug = itemSlug.safeParse(display(record, row.slug));
      if (!slug.success || seen.has(slug.data)) continue;
      const meta = isRecord(row.meta) ? row.meta : undefined;
      items.push({ slug: slug.data, name: display(record, row.name) ?? slug.data, description: display(record, meta?.description, 500) });
      seen.add(slug.data);
      if (items.length === TOOLKIT_PAGE_SIZE) break;
    }
    return {
      items,
      cursor: display(record, body.next_cursor, 1024),
    };
  }

  async function tools(slug: string) {
    const expected = generation();
    const record = await readyRecord(expected);
    const query = new URLSearchParams({ limit: "50", toolkit_slug: slug });
    const body = read(z.object({ items: z.array(z.unknown()), next_cursor: z.string().nullish() }),
      await json(await authenticated(expected, record, "/tools?" + query, { signal: limit() })));
    assertGeneration(expected);
    return { hasMore: Boolean(body.next_cursor), tools: body.items.flatMap((row) => {
      if (!isRecord(row)) return [];
      const slug = display(record, row.slug);
      return slug ? [{ slug, name: display(record, row.name) ?? slug, description: display(record, row.description, 500) }] : [];
    }) };
  }

  // true means the scan was truncated: a missing account must stop a change. Only a complete scan proves it is gone.
  async function scanAccounts(expected: string, record: ComposioRecord, signal: AbortSignal,
    visit: (row: Record<string, unknown>) => boolean | void,
  ): Promise<boolean> {
    const seen = new Set<string>();
    let cursor: string | undefined;
    let remaining = MAX_ACCOUNT_ROWS;
    for (let page = 0; page < MAX_ACCOUNT_PAGES && remaining > 0; page++) {
      const query = new URLSearchParams({ limit: "50", user_ids: record.userId, ...(cursor && { cursor }) });
      const body = read(z.object({ items: z.array(z.unknown()), next_cursor: z.string().nullish() }),
        await json(await authenticated(expected, record, "/connected_accounts?" + query, { signal })));
      assertGeneration(expected);
      const rows = body.items.slice(0, remaining);
      if (rows.some((row) => isRecord(row) && visit(row))) return false;
      if (body.items.length > rows.length) break;
      if (!body.next_cursor) return false;
      remaining -= rows.length;
      cursor = display(record, body.next_cursor, 1024);
      if (!cursor || seen.has(cursor)) break;
      seen.add(cursor);
    }
    return true;
  }

  async function listAccounts(expected: string, record: ComposioRecord, slug: string, signal: AbortSignal, accountId?: string) {
    const accounts: ComposioAccount[] = [];
    const incomplete = await scanAccounts(expected, record, signal, (row) => {
      if (!isRecord(row.toolkit) || row.toolkit.slug !== slug) return;
      const id = accountIdSchema.safeParse(display(record, row.id));
      if (!id.success || (accountId !== undefined && id.data !== accountId)) return;
      const details = isRecord(row.state) && isRecord(row.state.val) ? row.state.val : isRecord(row.data) ? row.data : undefined;
      const state = row.status === "ACTIVE" ? "connected"
        : ["INITIATED", "INITIALIZING", "PENDING"].some((status) => status === row.status) ? "pending" : "failed";
      accounts.push({ id: id.data, slug, state, alias: display(record, row.alias), name: display(record, details?.displayName) });
      return accountId !== undefined;
    });
    return { accounts, incomplete };
  }

  async function accounts(slug: string) {
    const expected = generation();
    const result = await listAccounts(expected, await readyRecord(expected), slug, limit());
    assertGeneration(expected);
    return result;
  }

  async function toolkitName(expected: string, record: ComposioRecord, slug: string, signal: AbortSignal) {
    const cached = display(record, toolkitNames.get(slug));
    if (cached) return cached;
    let body: unknown;
    try {
      body = await json(await authenticated(expected, record, "/toolkits/" + slug, { signal }));
    } catch (error) {
      if (!(error instanceof ComposioError) || error.category === "relogin") throw error;
    }
    assertGeneration(expected);
    const name = isRecord(body) ? display(record, body.name) : undefined;
    if (!name) return slug;
    toolkitNames.set(slug, name);
    const oldest = toolkitNames.keys().next().value;
    if (toolkitNames.size > TOOLKIT_NAME_CACHE_SIZE && oldest !== undefined) toolkitNames.delete(oldest);
    return name;
  }

  async function connectedApps() {
    const expected = generation();
    const record = await readyRecord(expected);
    const signal = limit();
    const counts = new Map<string, number>();
    const incomplete = await scanAccounts(expected, record, signal, (row) => {
      if (row.status !== "ACTIVE" || !isRecord(row.toolkit)) return;
      const slug = itemSlug.safeParse(row.toolkit.slug);
      if (!slug.success || !display(record, slug.data)) return;
      counts.set(slug.data, (counts.get(slug.data) ?? 0) + 1);
    });
    const items: ComposioConnectedApp[] = Array.from(counts, ([slug, accounts]) => ({ slug, name: slug, accounts }));
    const pending = items.values();
    const worker = async () => {
      for (const item of pending) {
        if (signal.aborted) return;
        item.name = await toolkitName(expected, record, item.slug, signal);
      }
    };
    await Promise.all(Array.from({ length: Math.min(TOOLKIT_NAME_CONCURRENCY, items.length) }, worker));
    await readyRecord(expected);
    items.sort((a, b) => a.name.localeCompare(b.name));
    return { items, incomplete };
  }

  async function connect(slug: string, alias?: string) {
    const expected = generation();
    const signal = limit();
    const send = (record: ComposioRecord & { session: Session }) => authenticated(
      expected, record, "/tool_router/session/" + encodeURIComponent(record.session.id) + "/link",
      { method: "POST", signal, body: { toolkit: slug, ...(alias && { alias }) } },
    );
    let record = await session(expected, undefined, signal);
    if (!record) throw unavailable();
    let response = await send(record);
    if (response.status === 404) {
      record = await session(expected, record.session.id, signal);
      if (!record) throw unavailable();
      response = await send(record);
    }
    const result = read(z.object({ redirect_url: z.string().refine(isComposioUrl), connected_account_id: accountIdSchema.nullish() }), await json(response));
    assertGeneration(expected);
    const url = new URL(result.redirect_url);
    const sessionUrls = [record.session, current()?.session];
    if (!display(record, url.href, 4096) || url.href.length > 4096
      || sessionUrls.some((session) => session && url.href.includes(new URL(session.mcpUrl).href))
      || ["apikey", "api_key", "token", "cliKey"].some((key) => url.searchParams.has(key))) throw new ComposioError("protocol");
    return { url: url.href, accountId: display(record, result.connected_account_id) };
  }

  async function changeAccount(slug: string, accountId: string, alias?: string) {
    const expected = generation();
    const record = await readyRecord(expected);
    const signal = limit();
    const mine = await listAccounts(expected, record, slug, signal, accountId);
    assertGeneration(expected);
    if (mine.incomplete) throw unavailable();
    if (mine.accounts.length === 0) {
      // A repeat removal is already complete. Never mutate an account outside this user.
      if (alias === undefined) return;
      throw unavailable();
    }
    const path = "/connected_accounts/" + encodeURIComponent(accountId);
    const response = await authenticated(expected, record, alias === undefined ? path + "?revoke_on_delete=true" : path,
      { signal, method: alias === undefined ? "DELETE" : "PATCH", ...(alias !== undefined && { body: { alias } }) });
    assertGeneration(expected);
    if (!response.ok && !(alias === undefined && response.status === 404)) throw new ComposioError("upstream", response.status);
  }

  return {
    toolkits, tools, accounts, connectedApps, connect,
    remove: (slug: string, id: string) => changeAccount(slug, id),
    rename: (slug: string, id: string, alias: string) => changeAccount(slug, id, alias),
  };
}
