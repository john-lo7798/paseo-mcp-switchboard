import {
  type PluginSurfaceProps,
  type SettingsState,
  usePaseo,
  useRpc,
  useSettings,
  useTranslation,
} from "@getpaseo/plugin/client";
import { Icon, SettingsSection, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { Text, View } from "react-native";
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
import { ComposioPanel } from "./composio-panel";
import { ActionButton, Callout, ConfirmModal, GRID_GAP, gridCardWidth } from "./controls";
import { ExportDialog } from "./export-dialog";
import { ImportDialog } from "./import-dialog";
import { messages } from "./messages";
import { CredentialActions } from "./oauth-panel";
import { cleanProviderProfileDefaults } from "./profiles";
import { ProfilesSection } from "./profiles-section";
import { ProvidersSection } from "./providers-section";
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
  const [exportServerIds, setExportServerIds] = useState<string[] | null>(null);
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

  const availableQueryKey = useMemo(() => ["switchboard", host.id, "available-providers"], [host.id]);
  const available = useQuery({
    queryKey: availableQueryKey,
    enabled: ready,
    queryFn: async () => {
      const result = await paseo.providers.listAvailable();
      if (result.error != null) throw new Error("Failed to list available providers");
      return result.providers.filter(({ available }) => available).map(({ provider }) => provider);
    },
  });
  useEffect(() => {
    if (!ready) return;
    return paseo.providers.subscribe(() => {
      const filter = { queryKey: availableQueryKey };
      // React Query reuses the first in-flight request unless it is explicitly cancelled.
      void queryClient.cancelQueries(filter).then(() => queryClient.invalidateQueries(filter));
    });
  }, [availableQueryKey, paseo, queryClient, ready]);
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
  const known = new Set(available.data ?? DEFAULT_PROVIDERS);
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
    const cleaned = cleanProviderProfileDefaults(nextValues);
    if (options?.optimistic) setPendingValues(cleaned);
    try {
      const saved = await save.mutateAsync({ values: cleaned, revision: settings.revision });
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

  function updateProvider(provider: string, enabled: boolean) {
    const customProviders = baseValues.customProviders ?? [];
    return commit({
      ...baseValues,
      providers: enabled ? [...baseValues.providers, provider] : baseValues.providers.filter((id) => id !== provider),
      ...(!known.has(provider) && !customProviders.includes(provider)
        ? { customProviders: [...customProviders, provider] }
        : {}),
    }, { optimistic: true, toastOnError: true });
  }

  function removeCustomProvider(provider: string) {
    const nextDefaults = { ...baseValues.providerProfileDefaults };
    delete nextDefaults[provider];
    return commit({
      ...baseValues,
      providers: baseValues.providers.filter((id) => id !== provider),
      customProviders: baseValues.customProviders?.filter((id) => id !== provider),
      providerProfileDefaults: nextDefaults,
    }, { optimistic: true, toastOnError: true });
  }

  function setProviderDefault(provider: string, profileId: string | undefined) {
    const nextDefaults = { ...baseValues.providerProfileDefaults, ...(profileId === undefined ? {} : { [provider]: profileId }) };
    if (profileId === undefined) delete nextDefaults[provider];
    return commit(
      { ...baseValues, providerProfileDefaults: nextDefaults },
      { optimistic: true, toastOnError: true },
    );
  }

  function reload() {
    setFailedRevision(null);
    save.reset();
    checkNative.reset();
    void settings.reload();
  }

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
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <Icon name="TriangleAlert" size={15} color={colors.statusWarning} />
                <Text style={{ color: colors.statusWarning, fontWeight: "600", flex: 1 }}>
                  {t("noProvidersTopWarning")}
                </Text>
              </View>
            </Callout>
          </View>
        ) : null}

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
                  onExport={() => setExportServerIds([entry.id])}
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
          <ActionButton
            theme={theme}
            label={t("exportTitle")}
            disabled={busy}
            onPress={() => setExportServerIds(servers.filter(({ enabled }) => enabled).map(({ id }) => id))}
          />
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

      <ProvidersSection
        theme={theme}
        compact={layout.compact}
        values={values}
        knownProviders={known}
        busy={busy}
        onToggleProvider={updateProvider}
        onRemoveCustomProvider={removeCustomProvider}
        onAddCustomProvider={(provider) => updateProvider(provider, true)}
        onSetProviderDefault={setProviderDefault}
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
      {exportServerIds !== null && ready ? (
        <ExportDialog
          theme={theme}
          compact={layout.compact}
          servers={servers}
          initialServerIds={exportServerIds}
          composioName={values.composio?.enabled ? values.composio.name : undefined}
          onClose={() => setExportServerIds(null)}
        />
      ) : null}
    </View>
  );
}
