import {
  type PluginSurfaceProps,
  type SettingsState,
  usePaseo,
  useRpc,
  useSettings,
  useTranslation,
} from "@getpaseo/plugin/client";
import { Icon, Modal, ScrollView, SettingsCard, SettingsSection, SettingsSwitch, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { Platform, Text, useWindowDimensions, View } from "react-native";
import { oauthResourceKey, oauthStatusRpc } from "../shared/oauth-contracts.ts";
import {
  DEFAULT_PROVIDERS,
  isOAuthEntry,
  isRecord,
  nativeConflictsRpc,
  type ServerDraft,
  type ServerEntry,
  switchboardSettings,
  type SwitchboardValues,
} from "../shared/switchboard.ts";
import { AutoApplySection } from "./auto-apply-section";
import { ComposioPanel } from "./composio-panel";
import { ActionButton, Callout, ConfirmModal, Field, GRID_GAP, gridCardWidth } from "./controls";
import { ExportDialog } from "./export-dialog";
import { ImportDialog } from "./import-dialog";
import { messages } from "./messages";
import { CredentialActions } from "./oauth-panel";
import { ProfilesSection } from "./profiles-section";
import { ServerCard } from "./server-card";
import { ServerEditor } from "./server-editor";

type SettingsSchema = typeof switchboardSettings.schema;
type ReadySettings = Extract<SettingsState<SettingsSchema>, { status: "ready" }>;
type Snapshot = Pick<ReadySettings, "values" | "revision">;
type Dialog =
  | { kind: "edit"; base: Snapshot; entry?: ServerEntry }
  | { kind: "import"; base: Snapshot }
  | { kind: "delete"; base: Snapshot; entry: ServerEntry; error?: "dialogSaveError" | "serverDeleteConflict" };

let nextServerId = 0;

function entrySnapshot(entry: ServerEntry) {
  return JSON.stringify(entry, (_key, value: unknown) => isRecord(value)
    ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, value[key]]))
    : value);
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
  const [providersOpen, setProvidersOpen] = useState(false);
  const [providerId, setProviderId] = useState("");
  const [listWidth, setListWidth] = useState(0);
  const { height: windowHeight } = useWindowDimensions();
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
  const noProviders = providers.length === 0;
  const staticNames = new Set(baseValues.servers.map(({ name }) => name));
  const serverNames = baseValues.composio ? new Set([...staticNames, baseValues.composio.name]) : staticNames;
  const known = new Set([...DEFAULT_PROVIDERS, ...(available.data ?? [])]);
  const providerOptions = new Set([...known, ...providers]);
  const activeProviders = Array.from(providerOptions).filter((provider) => providers.includes(provider));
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

  function addServers(drafts: ServerDraft[]) {
    const ids = new Set(baseValues.servers.map(({ id }) => id));
    const prefix = `srv-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
    const added = drafts.map((draft) => {
      let id: string;
      do { id = `${prefix}-${nextServerId++}`; } while (ids.has(id));
      return { ...draft, id };
    });
    return commit({ ...baseValues, servers: [...baseValues.servers, ...added] });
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
  const providersScrollMaxHeight = layout.compact
    ? Math.min(360, Math.max(180, Math.floor(windowHeight * 0.55)))
    : Math.min(520, Math.max(240, Math.floor(windowHeight * 0.6)));
  const cardWidth = gridCardWidth(listWidth);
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
        {noProviders ? (
          <View testID="provider-summary-warning">
            <Callout theme={theme} tone="warning" alert>
              <View
                style={{
                  flexDirection: layout.compact ? "column" : "row",
                  alignItems: layout.compact ? "flex-start" : "center",
                  justifyContent: "space-between",
                  gap: 10,
                }}
              >
                <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexShrink: 1, minWidth: 0 }}>
                  <Icon name="TriangleAlert" size={15} color={colors.statusWarning} />
                  <Text style={{ color: colors.statusWarning, fontWeight: "600", flexShrink: 1 }}>
                    {t("noProvidersWarning")}
                  </Text>
                </View>
                <ActionButton
                  theme={theme}
                  size="compact"
                  label={t("manageProviders")}
                  disabled={busy}
                  onPress={() => setProvidersOpen(true)}
                />
              </View>
            </Callout>
          </View>
        ) : (
          <View
            testID="provider-summary"
            style={{
              backgroundColor: colors.surface1,
              borderColor: colors.border,
              borderWidth: 1,
              borderRadius: 10,
              paddingHorizontal: 12,
              paddingVertical: 10,
              flexDirection: "column",
              gap: 10,
              width: "100%",
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1, minWidth: 0 }}>
                <Icon name="Layers" size={14} color={colors.foregroundMuted} />
                <Text style={{ color: colors.foregroundMuted, fontSize: 13, flexShrink: 1 }}>
                  {t(activeProviders.length === 1 ? "providerSummaryOne" : "providerSummaryMany", { total: activeProviders.length })}
                </Text>
              </View>
              {!layout.compact ? (
                <ActionButton
                  theme={theme}
                  size="compact"
                  label={t("manageProviders")}
                  disabled={busy}
                  onPress={() => setProvidersOpen(true)}
                />
              ) : null}
            </View>
            <View testID="provider-summary-chips" style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, width: "100%" }}>
              {activeProviders.map((provider) => (
                <View
                  key={provider}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 5,
                    maxWidth: "100%",
                    paddingHorizontal: 8,
                    paddingVertical: 2,
                    borderRadius: 6,
                    backgroundColor: colors.surface2,
                    borderWidth: 1,
                    borderColor: colors.border,
                  }}
                >
                  <View style={{ width: 5, height: 5, borderRadius: 3, backgroundColor: colors.statusSuccess, flexShrink: 0 }} />
                  <Text
                    numberOfLines={1}
                    ellipsizeMode="tail"
                    style={{ color: colors.foreground, fontSize: 12, fontFamily: "monospace", flexShrink: 1 }}
                  >
                    {provider}
                  </Text>
                </View>
              ))}
            </View>
            {layout.compact ? (
              <ActionButton
                theme={theme}
                size="compact"
                label={t("manageProviders")}
                disabled={busy}
                onPress={() => setProvidersOpen(true)}
              />
            ) : null}
          </View>
        )}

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
                <ServerCard
                  key={entry.name}
                  theme={theme}
                  entry={entry}
                  width={cardWidth}
                  revision={ready ? settings.revision : undefined}
                  busy={busy}
                  hostLabel={host.label}
                  compact={layout.compact}
                  oauthEntry={oauthEntry}
                  oauthLoading={ready && (oauth.isPending || oauth.isFetching)}
                  oauthDisabled={busy || oauthStatus?.store === "corrupt"}
                  refreshOAuth={refreshOAuth}
                  onToggle={(enabled) => {
                    void commit({
                      ...baseValues,
                      servers: baseValues.servers.map((server) => server.name === entry.name ? { ...server, enabled } : server),
                    }, { optimistic: true, toastOnError: true });
                  }}
                  onEdit={() => setDialog({ kind: "edit", base, entry })}
                  onDelete={() => setDialog({ kind: "delete", base, entry })}
                />
              );
            })}
          </View>
        ) : <Text style={{ color: colors.foregroundMuted }}>{t("empty")}</Text>}
        {values.composio ? (
          <Callout theme={theme} tone={values.composio.enabled && noProviders ? "warning" : "neutral"}>
            <Text style={{ color: values.composio.enabled && noProviders ? colors.statusWarning : colors.foregroundMuted }}>
              {t(
                !values.composio.enabled ? "composioManagedDisabled"
                  : noProviders ? "composioManagedNoProviders"
                  : "composioManagedEnabled",
                { name: values.composio.name },
              )}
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

      <ProfilesSection
        theme={theme}
        compact={layout.compact}
        values={values}
        busy={busy}
        onSaveProfiles={(nextProfiles) => commit({ ...baseValues, profiles: nextProfiles })}
      />

      <AutoApplySection
        theme={theme}
        compact={layout.compact}
        hostId={host.id}
        values={values}
        busy={busy}
        onSaveAgentConfigBindings={(nextBindings) => commit(
          { ...baseValues, agentConfigBindings: nextBindings },
          { optimistic: true, toastOnError: true },
        )}
        onSaveProviderProfileDefaults={(nextDefaults) => commit(
          { ...baseValues, providerProfileDefaults: nextDefaults },
          { optimistic: true, toastOnError: true },
        )}
      />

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

      {providersOpen && ready ? (
        <Modal
          title={t("providers")}
          open
          onOpenChange={(open) => { if (!open && !busy) setProvidersOpen(false); }}
        >
          <Modal.Content scrollable={Platform.OS === "web" && !layout.compact} style={{ flexShrink: 1, minHeight: 0 }}>
            <ScrollView
              keyboardShouldPersistTaps="handled"
              style={{ maxHeight: providersScrollMaxHeight, flexShrink: 1, flexGrow: 0, minHeight: 0 }}
              contentContainerStyle={{ gap: 12, paddingBottom: 4 }}
            >
              {noProviders ? (
                <Callout theme={theme} tone="warning" alert>
                  <Text style={{ color: colors.statusWarning, fontWeight: "600" }}>{t("noProvidersWarning")}</Text>
                </Callout>
              ) : null}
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
            </ScrollView>
            <View
              style={{
                flexDirection: "row",
                flexWrap: "wrap",
                gap: 8,
                flexShrink: 0,
                borderTopWidth: 1,
                borderTopColor: colors.border,
                paddingTop: 12,
                marginTop: 8,
              }}
            >
              <ActionButton theme={theme} label={t("close")} disabled={busy} onPress={() => setProvidersOpen(false)} />
            </View>
          </Modal.Content>
        </Modal>
      ) : null}

      {dialog?.kind === "edit" ? (
        <ServerEditor
          theme={theme}
          open={ready}
          entry={dialog.entry}
          names={serverNames}
          saving={busy}
          onClose={() => setDialog(null)}
          onSave={async (entry) => {
            const original = dialog.entry;
            if (original && !matchesSavedEntry(original)) return "serverEditConflict";
            const ok = original
              ? await commit({ ...baseValues, servers: baseValues.servers.map((server) =>
                server.id === original.id ? { ...entry, id: original.id } : server) })
              : await addServers([entry]);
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
            const ok = await addServers(entries);
            if (ok) setDialog(null);
            else return "dialogSaveError";
          }}
        />
      ) : dialog?.kind === "delete" ? (
        <ConfirmModal
          theme={theme}
          title={t("removeNamed", { name: dialog.entry.name })}
          open={ready}
          body={t("removeConfirmBody", { name: dialog.entry.name })}
          bodyTone="none"
          error={dialog.error ? t(dialog.error) : undefined}
          confirmLabel={t(busy ? "saving" : "remove")}
          confirmDisabled={dialog.error === "serverDeleteConflict"}
          cancelLabel={t("cancel")}
          busy={busy}
          onCancel={() => setDialog(null)}
          onConfirm={() => {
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
      ) : null}
      {exportOpen && ready ? <ExportDialog theme={theme} onClose={() => setExportOpen(false)} /> : null}
    </View>
  );
}
