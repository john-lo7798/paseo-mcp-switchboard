import { openExternalUrl, useRpc, useTranslation } from "@getpaseo/plugin/client";
import { Modal, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import {
  composioAccountsRpc, composioConnectRpc, composioRemoveRpc, composioRenameRpc, composioToolsRpc,
  type ComposioAccount, type ComposioToolkit,
} from "../shared/composio-contracts.ts";
import { ToolkitIcon } from "./composio-icon";
import { accountsQueryKey, connectedAppsQueryKey } from "./composio-query-keys";
import { ActionButton, Callout, Field, StatusBadge, type Theme } from "./controls";
import { messages } from "./messages";

const row = { flexDirection: "row", flexWrap: "wrap", gap: 8 } as const;
const accountState = {
  connected: { label: "composioAccountConnected", tone: "success" },
  pending: { label: "composioAccountPending", tone: "accent" },
  failed: { label: "composioAccountFailed", tone: "danger" },
} as const;

type Connection = { url: string; accountId?: string; known?: string[] };
type AccountAction = { kind: "rename" | "remove"; accountId: string };
const POLL_MS = 4000;
const POLL_LIMIT = 5 * 60_000;
const ALIAS_MAX_LENGTH = 120;

export function ToolkitDetails({ theme, hostId, toolkit, onClose, onAuthError }: {
  theme: Theme; hostId: string; toolkit: ComposioToolkit; onClose: () => void; onAuthError: () => void;
}) {
  const { t } = useTranslation(messages);
  const toast = useToast();
  const queryClient = useQueryClient();
  const getTools = useRpc(composioToolsRpc);
  const getAccounts = useRpc(composioAccountsRpc);
  const connect = useRpc(composioConnectRpc);
  const remove = useRpc(composioRemoveRpc);
  const [alias, setAlias] = useState("");
  const [aliasInputKey, setAliasInputKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const [showTools, setShowTools] = useState(false);
  const [accountAction, setAccountAction] = useState<AccountAction>();
  const [link, setLink] = useState<Connection>();
  const [poll, setPoll] = useState<{ accountId?: string; known?: string[]; until: number }>();
  const [pollExpired, setPollExpired] = useState(false);
  // Late async results must not update this view after the details close.
  const mountedRef = useRef(true);
  const openTokenRef = useRef(0);
  const slug = toolkit.slug;
  const { colors } = theme;
  const accountsKey = accountsQueryKey(hostId, slug);
  const tools = useQuery({ queryKey: ["switchboard", hostId, "composio-tools", slug], queryFn: () => getTools({ slug }), gcTime: 0 });
  const accounts = useQuery({
    queryKey: accountsKey, queryFn: () => getAccounts({ slug }), gcTime: 0,
  });

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      openTokenRef.current += 1;
    };
  }, []);
  useEffect(() => { if (tools.isError || accounts.isError) onAuthError(); }, [tools.isError, accounts.isError, onAuthError]);
  useEffect(() => {
    if (!poll) return;
    if (accounts.data?.accounts.some(({ id, state }) =>
      (poll.accountId ? id === poll.accountId && state !== "pending" : state === "connected" && poll.known?.includes(id) === false))) {
      setPoll(undefined);
      void queryClient.invalidateQueries({ queryKey: connectedAppsQueryKey(hostId) });
    }
  }, [accounts.data, hostId, poll, queryClient]);
  useEffect(() => {
    if (!poll) return;
    const interval = setInterval(() => { if (Date.now() < poll.until) void accounts.refetch({ cancelRefetch: false }); }, POLL_MS);
    const timeout = setTimeout(() => { setPoll(undefined); setPollExpired(true); }, Math.max(0, poll.until - Date.now()));
    return () => { clearInterval(interval); clearTimeout(timeout); };
  }, [accounts.refetch, poll]);

  function run<Result>(work: () => Promise<Result>) {
    if (busy) return;
    setBusy(true);
    void work().catch(() => {
      toast.show(t("composioError"), { variant: "error" });
      onAuthError();
    }).finally(() => {
      if (mountedRef.current) setBusy(false);
    });
  }

  return (
    <Modal
      title={toolkit.name}
      icon={<ToolkitIcon theme={theme} hostId={hostId} toolkit={toolkit} size={24} />}
      open
      onOpenChange={(open) => {
        if (!open) {
          openTokenRef.current += 1;
          onClose();
        }
      }}
    >
      <Modal.Content>
        <View style={{ gap: 14 }}>
          {toolkit.description ? <Text style={{ color: colors.foregroundMuted }}>{toolkit.description}</Text> : null}

          <View
            style={{
              gap: 10,
              ...(toolkit.description ? { borderTopWidth: 1, borderTopColor: colors.border, paddingTop: 12 } : undefined),
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
              <Text style={{ color: colors.foreground, fontSize: 15, fontWeight: "600" }}>{t("composioAccounts")}</Text>
              <ActionButton
                theme={theme}
                label={t("composioRefresh")}
                disabled={accounts.isFetching}
                onPress={() => {
                  void accounts.refetch();
                  void queryClient.invalidateQueries({ queryKey: connectedAppsQueryKey(hostId) });
                }}
              />
            </View>
            {accounts.isError ? (
              <Callout theme={theme} tone="warning">
                <Text style={{ color: colors.statusWarning, fontWeight: "600" }}>{t("composioError")}</Text>
              </Callout>
            ) : null}
            {accounts.isPending ? <Text style={{ color: colors.foregroundMuted }}>{t("composioLoadingAccounts")}</Text> : null}
            {!accounts.isPending && accounts.data?.accounts.length === 0 ? (
              <Text style={{ color: colors.foregroundMuted }}>{t("composioNoAccounts")}</Text>
            ) : null}
            {accounts.data?.accounts.map((account) => {
              const status = accountState[account.state];
              const isRenaming = accountAction?.kind === "rename" && accountAction.accountId === account.id;
              const isRemoving = accountAction?.kind === "remove" && accountAction.accountId === account.id;
              return (
                <View
                  key={account.id}
                  style={{
                    backgroundColor: colors.surface1,
                    borderColor: colors.border,
                    borderWidth: 1,
                    borderRadius: 8,
                    padding: 12,
                    gap: 8,
                  }}
                >
                  <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
                    <Text style={{ color: colors.foreground, fontWeight: "600" }}>
                      {account.alias || account.name || t("composioAccountUnnamed")}
                    </Text>
                    <StatusBadge theme={theme} label={t(status.label)} tone={status.tone} />
                  </View>
                  {isRenaming ? (
                    <AccountRename
                      theme={theme}
                      account={account}
                      busy={busy}
                      run={run}
                      onClose={() => { if (mountedRef.current) setAccountAction(undefined); }}
                      refresh={() => { void queryClient.invalidateQueries({ queryKey: accountsKey }); }}
                    />
                  ) : isRemoving ? (
                    <View style={{ gap: 8 }}>
                      <Callout theme={theme} tone="warning" surface="surface2">
                        <Text style={{ color: colors.foreground }}>{t("composioRemoveWarning")}</Text>
                      </Callout>
                      <View style={row}>
                        <ActionButton
                          theme={theme}
                          label={t("composioRemove")}
                          tone="danger"
                          disabled={busy}
                          onPress={() => run(async () => {
                            await remove({ slug, accountId: account.id });
                            if (mountedRef.current) setAccountAction(undefined);
                            void queryClient.invalidateQueries({ queryKey: accountsKey });
                            void queryClient.invalidateQueries({ queryKey: connectedAppsQueryKey(hostId) });
                          })}
                        />
                        <ActionButton theme={theme} label={t("cancel")} disabled={busy} onPress={() => setAccountAction(undefined)} />
                      </View>
                    </View>
                  ) : (
                    <View style={row}>
                      <ActionButton
                        theme={theme}
                        label={t("composioRename")}
                        disabled={busy}
                        onPress={() => setAccountAction({ kind: "rename", accountId: account.id })}
                      />
                      <ActionButton
                        theme={theme}
                        label={t("composioRemove")}
                        tone="danger"
                        disabled={busy}
                        onPress={() => setAccountAction({ kind: "remove", accountId: account.id })}
                      />
                    </View>
                  )}
                </View>
              );
            })}

            <View style={{ gap: 8, borderTopWidth: 1, borderTopColor: colors.border, paddingTop: 10 }}>
              <Field
                key={aliasInputKey}
                theme={theme}
                label={t("composioAlias")}
                placeholder={t("composioAliasPlaceholder")}
                value={alias}
                disabled={busy || Boolean(link) || Boolean(poll)}
                onChangeText={setAlias}
              />
              {link ? (
                <View style={row}>
                  <ActionButton
                    theme={theme}
                    label={t("composioOpenAuth")}
                    tone="primary"
                    onPress={() => {
                      const token = ++openTokenRef.current;
                      const current = link;
                      void openExternalUrl(current.url).then(() => {
                        if (!mountedRef.current || openTokenRef.current !== token) return;
                        setLink(undefined);
                        setAlias("");
                        setAliasInputKey((key) => key + 1);
                        setPoll({ accountId: current.accountId, known: current.known, until: Date.now() + POLL_LIMIT });
                      }).catch(() => {
                        if (!mountedRef.current || openTokenRef.current !== token) return;
                        toast.show(t("oauthOpenBrowserFailed"), { variant: "error" });
                      });
                    }}
                  />
                  <ActionButton
                    theme={theme}
                    label={t("cancel")}
                    disabled={busy}
                    onPress={() => {
                      openTokenRef.current += 1;
                      setLink(undefined);
                      setPoll(undefined);
                    }}
                  />
                </View>
              ) : (
                <ActionButton
                  theme={theme}
                  label={t("composioConnect")}
                  tone="primary"
                  disabled={busy || Boolean(poll) || !accounts.isSuccess}
                  onPress={() => {
                    if (!accounts.isSuccess) return;
                    // Without an accountId, a new ID proves the connection only if the full list was known before connecting.
                    const known = accounts.data.incomplete ? undefined : accounts.data.accounts.map(({ id }) => id);
                    run(async () => {
                      setPollExpired(false);
                      const result = await connect({ slug, alias: alias.slice(0, ALIAS_MAX_LENGTH).trim() || undefined });
                      if (mountedRef.current) setLink({ ...result, known });
                    });
                  }}
                />
              )}
              {poll ? (
                <Callout theme={theme} tone="neutral">
                  <Text accessibilityLiveRegion="polite" style={{ color: colors.foregroundMuted }}>{t("composioCheckingAccount")}</Text>
                </Callout>
              ) : null}
              {pollExpired ? (
                <Callout theme={theme} tone="warning">
                  <Text accessibilityLiveRegion="polite" style={{ color: colors.statusWarning }}>{t("composioAccountTimeout")}</Text>
                </Callout>
              ) : null}
            </View>
          </View>

          <View style={{ gap: 8, borderTopWidth: 1, borderTopColor: colors.border, paddingTop: 12 }}>
            <Text style={{ color: colors.foreground, fontSize: 15, fontWeight: "600" }}>{t("composioTools")}</Text>
            {tools.isError ? (
              <Callout theme={theme} tone="warning">
                <Text style={{ color: colors.statusWarning, fontWeight: "600" }}>{t("composioError")}</Text>
              </Callout>
            ) : null}
            {tools.isPending ? <Text style={{ color: colors.foregroundMuted }}>{t("composioLoadingTools")}</Text> : null}
            {!tools.isPending && tools.data?.tools.length === 0 ? (
              <Text style={{ color: colors.foregroundMuted }}>{t("composioNoTools")}</Text>
            ) : null}
            {tools.data?.tools.length ? (
              <>
                <ActionButton
                  theme={theme}
                  label={showTools ? t("composioHideTools")
                    : t(tools.data.hasMore ? "composioShowFirstTools" : "composioShowTools", { total: tools.data.tools.length })}
                  onPress={() => setShowTools(!showTools)}
                />
                {showTools ? (
                  <View
                    style={{
                      backgroundColor: colors.surface1,
                      borderColor: colors.border,
                      borderWidth: 1,
                      borderRadius: 8,
                      padding: 10,
                      gap: 8,
                    }}
                  >
                    {tools.data.tools.map((tool) => (
                      <View key={tool.slug} style={{ gap: 2 }}>
                        <Text style={{ color: colors.foreground, fontWeight: "600" }}>{tool.name}</Text>
                        {tool.description ? (
                          <Text numberOfLines={2} ellipsizeMode="tail" style={{ color: colors.foregroundMuted, fontSize: 13 }}>
                            {tool.description}
                          </Text>
                        ) : null}
                      </View>
                    ))}
                  </View>
                ) : null}
              </>
            ) : null}
          </View>
        </View>
      </Modal.Content>
    </Modal>
  );
}

function AccountRename({ theme, account, busy, run, onClose, refresh }: {
  theme: Theme; account: ComposioAccount; busy: boolean;
  run: <Result>(work: () => Promise<Result>) => void; onClose: () => void; refresh: () => void;
}) {
  const { t } = useTranslation(messages);
  const rename = useRpc(composioRenameRpc);
  const [alias, setAlias] = useState(account.alias ?? "");
  return (
    <View style={{ gap: 8, width: "100%" }}>
      <Field
        theme={theme}
        label={t("composioAlias")}
        placeholder={t("composioAliasPlaceholder")}
        value={alias}
        disabled={busy}
        onChangeText={setAlias}
      />
      <View style={row}>
        <ActionButton
          theme={theme}
          label={t("save")}
          tone="primary"
          disabled={busy}
          onPress={() => run(async () => {
            await rename({ slug: account.slug, accountId: account.id, alias: alias.slice(0, ALIAS_MAX_LENGTH).trim() });
            onClose();
            refresh();
          })}
        />
        <ActionButton theme={theme} label={t("cancel")} disabled={busy} onPress={onClose} />
      </View>
    </View>
  );
}
