import {
  type PluginSurfaceProps,
  type SettingsState,
  usePaseo,
  useRpc,
  useSettings,
  useTranslation,
} from "@getpaseo/plugin/client";
import { Modal, SettingsCard, SettingsSection, SettingsSwitch, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { Text, View } from "react-native";
import { oauthResourceKey, oauthStatusRpc } from "../shared/oauth-contracts.ts";
import {
  DEFAULT_PROVIDERS,
  isOAuthEntry,
  isRecord,
  nativeConflictsRpc,
  type ServerEntry,
  switchboardSettings,
  type SwitchboardValues,
} from "../shared/switchboard.ts";
import { ActionButton, Callout, Field } from "./controls";
import { ComposioPanel } from "./composio-panel";
import { ExportDialog } from "./export-dialog";
import { ImportDialog } from "./import-dialog";
import { messages } from "./messages";
import { CredentialActions, OAuthActions, OAuthBadge } from "./oauth-panel";
import { ProbeControl } from "./probe-control";
import { ServerEditor } from "./server-editor";

type SettingsSchema = typeof switchboardSettings.schema;
type ReadySettings = Extract<SettingsState<SettingsSchema>, { status: "ready" }>;
type Snapshot = Pick<ReadySettings, "values" | "revision">;
type Dialog =
  | { kind: "edit"; base: Snapshot; entry?: ServerEntry }
  | { kind: "import"; base: Snapshot }
  | { kind: "delete"; base: Snapshot; entry: ServerEntry; error?: "dialogSaveError" | "serverDeleteConflict" };

function entrySnapshot(entry: ServerEntry) {
  return JSON.stringify(entry, (_key, value: unknown) => isRecord(value)
    ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, value[key]]))
    : value);
}

const GRID_GAP = 12;

function gridColumns(width: number) {
  if (width >= 1200) return 3;
  if (width >= 720) return 2;
  return 1;
}

function serverSummary({ config }: ServerEntry) {
  if (config.type === "stdio") return `stdio · ${config.command}`;
  const url = config.url.replace(/[?#].*$/, "").replace(/(\/\/)[^/@]+@/, "$1");
  return `${config.type.toUpperCase()} · ${url}`;
}

export function SwitchboardScreen(props: PluginSurfaceProps) {
  return <SettingsEditor key={props.host.id} {...props} />;
}

function SettingsEditor({ theme, layout, host }: PluginSurfaceProps) {
  const settings = useSettings(switchboardSettings);
  const { t } = useTranslation(messages);
  const paseo = usePaseo();
  const toast = useToast();
  const queryClient = useQueryClient();
  const checkNativeConflicts = useRpc(nativeConflictsRpc);
  const readOAuth = useRpc(oauthStatusRpc);
  const savingRef = useRef(false);
  const [pendingValues, setPendingValues] = useState<SwitchboardValues | null>(null);
  const [failedRevision, setFailedRevision] = useState<Snapshot["revision"] | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [providerId, setProviderId] = useState("");
  const [listWidth, setListWidth] = useState(0);
  const ready = settings.status === "ready";
  const base = ready ? settings : dialog?.base;
  const { colors } = theme;
  const oauth = useQuery({
    queryKey: ["switchboard", host.id, "oauth-status"],
    enabled: ready,
    queryFn: () => readOAuth({}),
    refetchInterval: 2000,
  });
  const oauthStatus = ready && !oauth.isError ? oauth.data : undefined;
  const oauthUnavailable = oauth.isError || oauthStatus?.settings === "unavailable";
  const refreshOAuth = () => { void oauth.refetch(); };

  const available = useQuery({
    queryKey: ["switchboard", host.id, "available-providers"],
    enabled: ready,
    queryFn: async () => {
      const result = await paseo.providers.listAvailable();
      return result.providers.filter(({ available }) => available).map(({ provider }) => provider);
    },
  });
  const save = useMutation({
    mutationFn: ({ values, revision }: Snapshot) => settings.save(values, revision),
  });
  const checkNative = useMutation({
    mutationFn: (names: string[]) => checkNativeConflicts({ names }).catch(() => null),
  });
  const busy = !ready || save.isPending || settings.saving;
  const loading = settings.status === "loading";
  const readStatus = ready ? null : (
    <View style={{ gap: 12 }} accessibilityLiveRegion="polite">
      <Text style={{ color: loading ? colors.foregroundMuted : colors.statusDanger }}>
        {t(loading ? "loading" : settings.status === "invalid" ? "invalidSettings" : "readError")}
      </Text>
      {!loading ? <ActionButton theme={theme} label={t("reload")} onPress={() => void settings.reload()} /> : null}
    </View>
  );
  if (!base) return readStatus;

  const baseValues = base.values;
  const values = pendingValues ?? baseValues;
  const { servers, providers } = values;
  const staticNames = new Set(baseValues.servers.map(({ name }) => name));
  const serverNames = baseValues.composio ? new Set([...staticNames, baseValues.composio.name]) : staticNames;
  const known = new Set([...DEFAULT_PROVIDERS, ...(available.data ?? [])]);
  const providerOptions = new Set([...known, ...providers]);
  const nativeCheck = checkNative.data;
  const showSaveError = ready && (Boolean(settings.saveError) || failedRevision === settings.revision);

  function matchesSavedEntry(original: ServerEntry) {
    const current = baseValues.servers.find(({ name }) => name === original.name);
    return current !== undefined && entrySnapshot(current) === entrySnapshot(original);
  }

  async function commit(nextValues: SwitchboardValues, options?: { optimistic?: boolean; toastOnError?: boolean }) {
    if (!ready || savingRef.current || settings.saving) return false;
    savingRef.current = true;
    setFailedRevision(null);
    if (options?.optimistic) setPendingValues(nextValues);
    try {
      const saved = await save.mutateAsync({ values: nextValues, revision: settings.revision });
      if (saved) {
        toast.show(t("saved"), { variant: "success" });
        void oauth.refetch();
        checkNative.mutate([...nextValues.servers.map(({ name }) => name), ...(nextValues.composio ? [nextValues.composio.name] : [])]);
        return true;
      }
      setFailedRevision(settings.revision);
      if (options?.toastOnError) toast.show(t("saveError"), { variant: "error" });
      return false;
    } catch {
      setFailedRevision(settings.revision);
      if (options?.toastOnError) toast.show(t("saveError"), { variant: "error" });
      return false;
    } finally {
      savingRef.current = false;
      setPendingValues(null);
    }
  }

  function updateProviders(provider: string, enabled: boolean) {
    return commit({
      ...baseValues,
      providers: enabled ? [...baseValues.providers, provider] : baseValues.providers.filter((id) => id !== provider),
    }, { optimistic: true, toastOnError: true });
  }

  function reload() {
    setFailedRevision(null);
    setProviderId("");
    save.reset();
    checkNative.reset();
    void settings.reload();
  }

  const requestedProvider = providerId.trim();
  const columns = gridColumns(listWidth);
  const cardWidth = columns === 1 ? ("100%" as const) : Math.floor((listWidth - GRID_GAP * (columns - 1)) / columns);
  const rowActions = {
    flexDirection: "row" as const,
    flexWrap: "wrap" as const,
    gap: 8,
  };
  return (
    <View style={{ gap: layout.compact ? 16 : 24, backgroundColor: colors.surface0 }}>
      {readStatus}
      {showSaveError ? (
        <Callout theme={theme} tone="danger" alert>
          <Text style={{ color: colors.statusDanger, fontWeight: "600" }}>{t("saveError")}</Text>
          <ActionButton theme={theme} label={t("reload")} disabled={busy} onPress={reload} />
        </Callout>
      ) : null}
      <SettingsSection title={t("servers")}>
        {servers.length ? (
          <View
            testID="server-grid"
            onLayout={(event) => {
              const next = Math.floor(event.nativeEvent.layout.width);
              if (next > 0 && next !== listWidth) setListWidth(next);
            }}
            style={{
              flexDirection: "row",
              flexWrap: "wrap",
              alignItems: "flex-start",
              gap: GRID_GAP,
            }}
          >
            {servers.map((entry) => {
              const managed = isOAuthEntry(entry);
              const oauthEntry = managed && oauthStatus?.settings === "ready"
                ? oauthStatus.entries.find((item) => item.name === entry.name && item.url === oauthResourceKey(entry.config.url))
                : undefined;
              return (
                <View key={entry.name} testID="server-card" style={{ width: cardWidth, minWidth: 0 }}>
                  <SettingsCard>
                    <SettingsSwitch
                      label={entry.name}
                      value={entry.enabled}
                      disabled={busy}
                      onValueChange={(enabled) => {
                        void commit({
                          ...baseValues,
                          servers: baseValues.servers.map((server) => server.name === entry.name ? { ...server, enabled } : server),
                        }, { optimistic: true, toastOnError: true });
                      }}
                    />
                    <View style={{ paddingHorizontal: 16, paddingBottom: 10, gap: 8 }}>
                      <Text
                        numberOfLines={1}
                        ellipsizeMode="tail"
                        style={{ color: colors.foregroundMuted, fontSize: 13 }}
                      >
                        {serverSummary(entry)}
                      </Text>
                      <OAuthBadge theme={theme} managed={managed} status={oauthEntry} loading={ready && (oauth.isPending || oauth.isFetching)} />
                      {oauthEntry ? (
                        <OAuthActions key={oauthEntry.pending?.expiresAt ?? oauthEntry.url} theme={theme} status={oauthEntry}
                          disabled={busy || oauthStatus?.store === "corrupt"}
                          refresh={refreshOAuth} />
                      ) : null}
                    </View>
                    <ProbeControl
                      entry={entry}
                      revision={ready ? settings.revision : undefined}
                      busy={busy}
                      hostLabel={host.label}
                      compact={layout.compact}
                      theme={theme}
                      actions={(
                        <>
                          <ActionButton
                            theme={theme}
                            label={t("edit")}
                            accessibilityLabel={t("editNamed", { name: entry.name })}
                            disabled={busy}
                            onPress={() => setDialog({ kind: "edit", base, entry })}
                          />
                          <ActionButton
                            theme={theme}
                            label={t("remove")}
                            accessibilityLabel={t("removeNamed", { name: entry.name })}
                            disabled={busy}
                            onPress={() => setDialog({ kind: "delete", base, entry })}
                            tone="danger"
                          />
                        </>
                      )}
                    />
                  </SettingsCard>
                </View>
              );
            })}
          </View>
        ) : <Text style={{ color: colors.foregroundMuted }}>{t("empty")}</Text>}
        {values.composio ? (
          <Callout theme={theme} tone="neutral">
            <Text style={{ color: colors.foregroundMuted }}>
              {t(values.composio.enabled ? "composioManagedEnabled" : "composioManagedDisabled", { name: values.composio.name })}
            </Text>
          </Callout>
        ) : null}
        <View style={rowActions}>
          <ActionButton theme={theme} label={t("addServer")} disabled={busy} onPress={() => setDialog({ kind: "edit", base })} />
          <ActionButton theme={theme} label={t("importJson")} disabled={busy} onPress={() => setDialog({ kind: "import", base })} />
          <ActionButton theme={theme} label={t("exportTitle")} disabled={busy} onPress={() => setExportOpen(true)} />
        </View>
        {nativeCheck !== undefined ? (
          <View style={{ gap: 8 }} accessibilityLiveRegion="polite">
            {nativeCheck?.conflicts.map(({ name, sources }) => (
              <Text key={name} style={{ color: colors.statusWarning }}>
                {t("nativeConflict", { name, sources: sources.join(", ") })}
              </Text>
            ))}
            {nativeCheck?.unreadable.length ? (
              <Text style={{ color: colors.statusWarning }}>
                {t("nativeSourcesUnreadable", { sources: nativeCheck.unreadable.join(", ") })}
              </Text>
            ) : null}
            {nativeCheck === null ? (
              <Text style={{ color: colors.statusWarning }}>{t("nativeCheckFailed")}</Text>
            ) : null}
          </View>
        ) : null}
      </SettingsSection>

      {ready ? <ComposioPanel theme={theme} hostId={host.id} hostLabel={host.label} compact={layout.compact}
        config={values.composio} names={staticNames} revision={settings.revision} saving={busy}
        onSave={async (composio) => await commit({ ...baseValues, composio }, { optimistic: true, toastOnError: true }) ? "saved" : undefined} /> : null}

      {oauthStatus ? (
        <SettingsSection title={t("oauthCredentials")}>
          <CredentialActions theme={theme} status={oauthStatus} refresh={() => {
            refreshOAuth();
            void queryClient.invalidateQueries({ queryKey: ["switchboard", host.id, "composio-status"] });
          }} />
        </SettingsSection>
      ) : null}
      {ready && oauthUnavailable ? <Text style={{ color: colors.statusWarning }}>{t("oauthStatusUnavailable")}</Text> : null}

      <SettingsSection title={t("providers")}>
        <Text style={{ color: colors.foregroundMuted }}>{t("providerHint")}</Text>
        <SettingsCard>
          {Array.from(providerOptions, (provider) => (
            <View key={provider}>
              <SettingsSwitch
                label={provider}
                value={providers.includes(provider)}
                disabled={busy}
                onValueChange={(enabled) => { void updateProviders(provider, enabled); }}
              />
              {!known.has(provider) ? (
                <View style={{ paddingHorizontal: 16, paddingBottom: 12 }}>
                  <ActionButton
                    theme={theme}
                    label={t("removeProvider")}
                    accessibilityLabel={t("removeNamed", { name: provider })}
                    disabled={busy}
                    onPress={() => { void updateProviders(provider, false); }}
                  />
                </View>
              ) : null}
            </View>
          ))}
        </SettingsCard>
        <View style={{ gap: 8 }}>
          <Field theme={theme} label={t("providerId")} value={providerId} onChangeText={setProviderId} disabled={busy} />
          <ActionButton
            theme={theme}
            label={t("addProvider")}
            disabled={busy || !requestedProvider || providers.includes(requestedProvider)}
            onPress={() => {
              void updateProviders(requestedProvider, true).then((ok) => {
                if (ok) setProviderId("");
              });
            }}
          />
        </View>
      </SettingsSection>

      {dialog?.kind === "edit" ? (
        <ServerEditor
          theme={theme}
          open={ready}
          entry={dialog.entry}
          names={serverNames}
          saving={busy}
          onClose={() => setDialog(null)}
          onSave={async (entry) => {
            if (dialog.entry && !matchesSavedEntry(dialog.entry)) return "serverEditConflict";
            const entries = dialog.entry
              ? baseValues.servers.map((server) => server.name === dialog.entry?.name ? entry : server)
              : [...baseValues.servers, entry];
            const ok = await commit({ ...baseValues, servers: entries });
            if (ok) setDialog(null);
            else return "dialogSaveError";
          }}
        />
      ) : dialog?.kind === "import" ? (
        <ImportDialog
          theme={theme}
          open={ready}
          names={serverNames}
          saving={busy}
          onClose={() => setDialog(null)}
          onSave={async (entries) => {
            const ok = await commit({ ...baseValues, servers: [...baseValues.servers, ...entries] });
            if (ok) setDialog(null);
            else return "dialogSaveError";
          }}
        />
      ) : dialog?.kind === "delete" ? (
        <Modal
          title={t("removeNamed", { name: dialog.entry.name })}
          open={ready}
          onOpenChange={(open) => { if (!open && !busy) setDialog(null); }}
        >
          <Modal.Content>
            <Text style={{ color: colors.foreground }}>{t("removeConfirmBody", { name: dialog.entry.name })}</Text>
            {dialog.error ? <Text accessibilityRole="alert" style={{ color: colors.statusDanger }}>{t(dialog.error)}</Text> : null}
            <View
              style={{
                flexDirection: "row",
                flexWrap: "wrap",
                gap: 8,
                borderTopWidth: 1,
                borderTopColor: colors.border,
                paddingTop: 12,
              }}
            >
              <ActionButton
                theme={theme}
                label={t(busy ? "saving" : "remove")}
                tone="danger"
                disabled={busy || dialog.error === "serverDeleteConflict"}
                onPress={() => {
                  if (busy || dialog.error === "serverDeleteConflict") return;
                  if (!matchesSavedEntry(dialog.entry)) {
                    setDialog({ ...dialog, error: "serverDeleteConflict" });
                    return;
                  }
                  setDialog({ ...dialog, error: undefined });
                  void commit({
                    ...baseValues,
                    servers: baseValues.servers.filter(({ name }) => name !== dialog.entry.name),
                  }).then((ok) => {
                    if (ok) setDialog(null);
                    else setDialog((current) => current?.kind === "delete" ? { ...current, error: "dialogSaveError" } : current);
                  });
                }}
              />
              <ActionButton theme={theme} label={t("cancel")} disabled={busy} onPress={() => setDialog(null)} />
            </View>
          </Modal.Content>
        </Modal>
      ) : null}
      {exportOpen && ready ? <ExportDialog theme={theme} onClose={() => setExportOpen(false)} /> : null}
    </View>
  );
}
