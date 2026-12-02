import {
  type PluginSurfaceProps,
  type SettingsState,
  usePaseo,
  useRpc,
  useSettings,
  useTranslation,
} from "@getpaseo/plugin/client";
import { SettingsCard, SettingsSection, SettingsSwitch, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Text, View } from "react-native";
import {
  DEFAULT_PROVIDERS,
  nativeConflictsRpc,
  type NativeConflict,
  type ServerEntry,
  switchboardSettings,
  type SwitchboardValues,
} from "../shared/switchboard.ts";
import { ActionButton, Field } from "./controls";
import { ImportDialog } from "./import-dialog";
import { messages } from "./messages";
import { ServerEditor } from "./server-editor";

type SettingsSchema = typeof switchboardSettings.schema;
type ReadySettings = Extract<SettingsState<SettingsSchema>, { status: "ready" }>;
type Draft = Pick<ReadySettings, "values" | "revision">;
type Dialog = { kind: "edit"; base: Draft; entry?: ServerEntry } | { kind: "import"; base: Draft };

function serverSummary({ config }: ServerEntry) {
  if (config.type === "stdio") return `stdio · ${config.command}`;
  const url = config.url.replace(/[?#].*$/, "").replace(/(\/\/)[^/@]+@/, "$1");
  return `${config.type.toUpperCase()} · ${url}`;
}

export function SwitchboardScreen(props: PluginSurfaceProps) {
  const settings = useSettings(switchboardSettings);
  const { t } = useTranslation(messages);
  if (settings.status === "ready") return <SettingsEditor key={props.host.id} {...props} settings={settings} />;

  const loading = settings.status === "loading";
  return (
    <View style={{ gap: 12 }} accessibilityLiveRegion="polite">
      <Text style={{ color: loading ? props.theme.colors.foregroundMuted : props.theme.colors.statusDanger }}>
        {t(loading ? "loading" : settings.status === "invalid" ? "invalidSettings" : "readError")}
      </Text>
      {!loading ? <ActionButton theme={props.theme} label={t("reload")} onPress={() => void settings.reload()} /> : null}
    </View>
  );
}

function SettingsEditor({ theme, layout, host, settings }: PluginSurfaceProps & { settings: ReadySettings }) {
  const { t } = useTranslation(messages);
  const paseo = usePaseo();
  const toast = useToast();
  const checkNativeConflicts = useRpc(nativeConflictsRpc);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [providerId, setProviderId] = useState("");
  const base = draft ?? settings;
  const { servers, providers } = base.values;
  const { colors } = theme;

  const available = useQuery({
    queryKey: ["switchboard", host.id, "available-providers"],
    queryFn: async () => {
      const result = await paseo.providers.listAvailable();
      return result.providers.filter(({ available }) => available).map(({ provider }) => provider);
    },
  });
  const known = new Set([...DEFAULT_PROVIDERS, ...(available.data ?? [])]);
  const providerOptions = new Set([...known, ...providers]);

  const save = useMutation({
    mutationFn: async ({ values, revision }: Draft) => {
      let conflicts: NativeConflict[] | null = null;
      try {
        conflicts = await checkNativeConflicts({ names: values.servers.map(({ name }) => name) });
      } catch {
        // A failed lookup should not prevent saving.
      }
      const saved = await settings.save(values, revision);
      return { conflicts, saved };
    },
    onSuccess: ({ saved }) => {
      if (!saved) return;
      setDraft(null);
      toast.show(t("saved"), { variant: "success" });
    },
  });
  const busy = save.isPending || settings.saving;

  function stage(values: SwitchboardValues, revision = base.revision) {
    if (save.data) save.reset();
    setDraft({ values, revision });
  }

  function updateProviders(provider: string, enabled: boolean) {
    stage({
      ...base.values,
      providers: enabled ? [...providers, provider] : providers.filter((id) => id !== provider),
    });
  }

  function reload() {
    setDraft(null);
    setProviderId("");
    save.reset();
    void settings.reload();
  }

  const requestedProvider = providerId.trim();
  const rowActions = {
    flexDirection: "row" as const,
    flexWrap: "wrap" as const,
    gap: 8,
  };
  return (
    <View style={{ gap: layout.compact ? 16 : 24, backgroundColor: colors.surface0 }}>
      <SettingsSection title={t("servers")}>
        {servers.length ? (
          <SettingsCard>
            {servers.map((entry) => (
              <View key={entry.name}>
                <SettingsSwitch
                  label={entry.name}
                  hint={serverSummary(entry)}
                  value={entry.enabled}
                  disabled={busy}
                  onValueChange={(enabled) => stage({
                    ...base.values,
                    servers: servers.map((server) => server.name === entry.name ? { ...server, enabled } : server),
                  })}
                />
                <View style={{ ...rowActions, paddingHorizontal: 16, paddingBottom: 12 }}>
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
                    onPress={() => stage({ ...base.values, servers: servers.filter(({ name }) => name !== entry.name) })}
                    tone="danger"
                  />
                </View>
              </View>
            ))}
          </SettingsCard>
        ) : <Text style={{ color: colors.foregroundMuted }}>{t("empty")}</Text>}
        <View style={rowActions}>
          <ActionButton theme={theme} label={t("addServer")} disabled={busy} onPress={() => setDialog({ kind: "edit", base })} />
          <ActionButton theme={theme} label={t("importJson")} disabled={busy} onPress={() => setDialog({ kind: "import", base })} />
        </View>
      </SettingsSection>

      <SettingsSection title={t("providers")}>
        <Text style={{ color: colors.foregroundMuted }}>{t("providerHint")}</Text>
        <SettingsCard>
          {Array.from(providerOptions, (provider) => (
            <View key={provider}>
              <SettingsSwitch
                label={provider}
                value={providers.includes(provider)}
                disabled={busy}
                onValueChange={(enabled) => updateProviders(provider, enabled)}
              />
              {!known.has(provider) ? (
                <View style={{ paddingHorizontal: 16, paddingBottom: 12 }}>
                  <ActionButton
                    theme={theme}
                    label={t("removeProvider")}
                    accessibilityLabel={t("removeNamed", { name: provider })}
                    disabled={busy}
                    onPress={() => updateProviders(provider, false)}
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
            onPress={() => { updateProviders(requestedProvider, true); setProviderId(""); }}
          />
        </View>
      </SettingsSection>

      <View style={{ gap: 8 }} accessibilityLiveRegion="polite">
        {save.data?.conflicts?.map(({ name, sources }) => (
          <Text key={name} style={{ color: colors.statusWarning }}>
            {t("nativeConflict", { name, sources: sources.join(", ") })}
          </Text>
        ))}
        {save.data?.conflicts === null ? (
          <Text style={{ color: colors.statusWarning }}>{t("nativeCheckFailed")}</Text>
        ) : null}
        {settings.saveError ? <Text accessibilityRole="alert" style={{ color: colors.statusDanger }}>{t("saveError")}</Text> : null}
        <View style={rowActions}>
          <ActionButton
            theme={theme}
            label={t(settings.saving ? "saving" : save.isPending ? "checking" : "save")}
            disabled={busy || !draft}
            onPress={() => { if (draft) save.mutate(draft); }}
            tone="primary"
          />
          {draft || settings.saveError ? (
            <ActionButton theme={theme} label={t(draft ? "discardAndReload" : "reload")} disabled={busy} onPress={reload} />
          ) : null}
        </View>
      </View>

      {dialog?.kind === "edit" ? (
        <ServerEditor
          theme={theme}
          entry={dialog.entry}
          names={new Set(dialog.base.values.servers.map(({ name }) => name))}
          onClose={() => setDialog(null)}
          onApply={(entry) => {
            const { values, revision } = dialog.base;
            const entries = dialog.entry
              ? values.servers.map((server) => server.name === dialog.entry?.name ? entry : server)
              : [...values.servers, entry];
            stage({ ...values, servers: entries }, revision);
            setDialog(null);
          }}
        />
      ) : dialog?.kind === "import" ? (
        <ImportDialog
          theme={theme}
          names={new Set(dialog.base.values.servers.map(({ name }) => name))}
          onClose={() => setDialog(null)}
          onApply={(entries) => {
            const { values, revision } = dialog.base;
            stage({ ...values, servers: [...values.servers, ...entries] }, revision);
            setDialog(null);
          }}
        />
      ) : null}
    </View>
  );
}
