import { openExternalUrl, useRpc, useTranslation } from "@getpaseo/plugin/client";
import { Modal, SettingsCard, SettingsSection, SettingsSwitch, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useState } from "react";
import { Text, View } from "react-native";
import { composioKeyRpc, composioLogoutRpc, composioStartRpc, composioStatusRpc } from "../shared/composio-contracts.ts";
import { DEFAULT_COMPOSIO_NAME, serverName, type ComposioSettings } from "../shared/switchboard.ts";
import { ComposioCatalog } from "./composio-catalog";
import { ActionButton, Callout, Field, StatusBadge, type Theme } from "./controls";
import { messages } from "./messages";
import { ProbeControl } from "./probe-control";

const row = { flexDirection: "row", flexWrap: "wrap", gap: 8 } as const;

export function ComposioPanel({ theme, hostId, hostLabel, compact, config, names, revision, saving, onSave }: {
  theme: Theme; hostId: string; hostLabel: string; compact: boolean; config?: ComposioSettings;
  names: ReadonlySet<ComposioSettings["name"]>; revision: string; saving: boolean;
  onSave: (value: ComposioSettings) => Promise<"saved" | undefined>;
}) {
  const { t } = useTranslation(messages);
  const toast = useToast();
  const statusRpc = useRpc(composioStatusRpc);
  const start = useRpc(composioStartRpc);
  const pasteKey = useRpc(composioKeyRpc);
  const logout = useRpc(composioLogoutRpc);
  const [busy, setBusy] = useState(false);
  const [showKey, setShowKey] = useState(false);
  const [key, setKey] = useState("");
  const [keyFormatError, setKeyFormatError] = useState(false);
  const [confirmLogout, setConfirmLogout] = useState(false);
  const [nameEdit, setNameEdit] = useState<{ previous: string; value: string }>();
  const [nameError, setNameError] = useState<"invalidName" | "reservedName" | "duplicateName" | "composioNameConflict">();
  const status = useQuery({
    queryKey: ["switchboard", hostId, "composio-status"], queryFn: () => statusRpc({}),
    refetchInterval: (query) => query.state.data?.state === "pending" ? 2000 : false,
    gcTime: 0,
  });
  const refreshStatus = useCallback(() => { void status.refetch(); }, [status.refetch]);
  const state = status.data;
  const pending = state?.state === "pending" && state.login && state.login.expiresAt > Date.now() ? state.login : undefined;
  const name = config?.name ?? DEFAULT_COMPOSIO_NAME;
  const disabled = busy || saving;
  const { colors } = theme;

  function run<Result>(work: () => Promise<Result>) {
    if (busy) return;
    setBusy(true);
    void work().catch(() => toast.show(t("composioError"), { variant: "error" })).finally(() => {
      setBusy(false);
      void status.refetch();
    });
  }

  function saveName(value: string, enabled: boolean) {
    if (nameEdit && nameEdit.previous !== name) {
      setNameEdit(undefined);
      setNameError("composioNameConflict");
      return;
    }
    const parsed = serverName.safeParse(value.trim());
    if (!parsed.success) {
      setNameError(parsed.error.issues[0].message === "reservedName" ? "reservedName" : "invalidName");
      return;
    }
    if (names.has(parsed.data)) return setNameError("duplicateName");
    setNameError(undefined);
    void onSave({ name: parsed.data, enabled }).then((saved) => { if (saved) setNameEdit(undefined); });
  }

  const identity = [state?.account?.email, state?.account?.org].filter(Boolean).join(" / ");
  const badge = !state ? { label: t("oauthStatusLoading"), tone: "neutral" as const }
    : state.state === "connected" ? { label: t("composioConnected"), tone: "success" as const }
    : state.state === "pending" ? { label: t("composioPending"), tone: "accent" as const }
    : state.state === "invalid" ? { label: t("composioInvalidBadge"), tone: "warning" as const }
    : { label: t("composioSignedOut"), tone: "neutral" as const };

  return (
    <SettingsSection title={t("composioTitle")}>
      <View style={{ gap: 12 }}>
        <Text style={{ color: colors.foregroundMuted }}>{t("composioDataNotice")}</Text>
        <SettingsCard>
          <SettingsSwitch
            label={t("composioEnable")}
            hint={t("composioManagedHint", { name })}
            value={config?.enabled ?? false}
            disabled={disabled}
            onValueChange={(enabled) => {
              if (names.has(name)) return setNameError("duplicateName");
              void onSave({ name, enabled });
            }}
          />
          <View style={{ paddingHorizontal: 16, paddingBottom: 14, gap: 12 }}>
            {status.isError ? (
              <Callout theme={theme} tone="warning">
                <Text style={{ color: colors.statusWarning, fontWeight: "600" }}>{t("composioStatusError")}</Text>
              </Callout>
            ) : (
              <StatusBadge theme={theme} label={badge.label} tone={badge.tone} />
            )}

            {!status.isError && state?.state === "connected" ? (
              <View
                style={{
                  backgroundColor: colors.surface2,
                  borderColor: colors.border,
                  borderWidth: 1,
                  borderRadius: 8,
                  padding: 12,
                  gap: 4,
                }}
              >
                <Text style={{ color: colors.foreground, fontSize: 15, fontWeight: "700" }}>
                  {identity ? t("composioProfile", { identity })
                    : t(state.mode === "project" ? "composioProjectMode" : "composioConnected")}
                </Text>
                {identity ? (
                  <Text style={{ color: colors.foregroundMuted, fontSize: 13 }}>{t("composioProfileConfirm")}</Text>
                ) : null}
              </View>
            ) : null}

            {!status.isError && state?.state === "invalid" ? (
              <Callout theme={theme} tone="warning" alert>
                <Text style={{ color: colors.statusWarning, fontWeight: "600" }}>{t("composioInvalid")}</Text>
              </Callout>
            ) : null}

            {!status.isError && state?.state !== "connected" ? (
              <View style={{ gap: 10 }}>
                {pending ? (
                  <View
                    style={{
                      backgroundColor: colors.surface2,
                      borderColor: colors.border,
                      borderWidth: 1,
                      borderRadius: 8,
                      padding: 12,
                      gap: 8,
                    }}
                  >
                    <Text selectable style={{ color: colors.foreground, fontSize: 18, fontWeight: "700", fontFamily: "monospace" }}>
                      {t("composioCode", { code: pending.code })}
                    </Text>
                    <Text style={{ color: colors.foregroundMuted }}>{t("composioLoginPrivate")}</Text>
                    <ActionButton
                      theme={theme}
                      label={t("composioOpen")}
                      tone="primary"
                      disabled={disabled}
                      onPress={() => {
                        if (pending.expiresAt <= Date.now()) { void status.refetch(); return; }
                        void openExternalUrl(pending.url).catch(() => toast.show(t("oauthOpenBrowserFailed"), { variant: "error" }));
                      }}
                    />
                  </View>
                ) : null}
                <View style={row}>
                  <ActionButton
                    theme={theme}
                    label={t("composioStart")}
                    tone={pending ? undefined : "primary"}
                    disabled={disabled || !state}
                    onPress={() => run(async () => { await start({}); })}
                  />
                  <ActionButton
                    theme={theme}
                    label={t(showKey ? "composioHideKey" : "composioShowKey")}
                    disabled={disabled}
                    onPress={() => { setKey(""); setKeyFormatError(false); setShowKey(!showKey); }}
                  />
                </View>
                {showKey ? (
                  <View style={{ gap: 8, borderTopWidth: 1, borderTopColor: colors.border, paddingTop: 10 }}>
                    <Field
                      theme={theme}
                      label={t("composioKey")}
                      placeholder="ak_…"
                      value={key}
                      onChangeText={(value) => { setKey(value); setKeyFormatError(false); }}
                      disabled={disabled}
                      secureTextEntry
                    />
                    {keyFormatError ? <Text accessibilityRole="alert" style={{ color: colors.statusDanger }}>{t("composioKeyFormat")}</Text> : null}
                    <Text style={{ color: colors.foregroundMuted }}>{t("composioKeyHint")}</Text>
                    <ActionButton
                      theme={theme}
                      label={t("composioSaveKey")}
                      tone="primary"
                      disabled={disabled || !key.trim()}
                      onPress={() => {
                        const apiKey = key.trim();
                        setKey("");
                        if (!apiKey.startsWith("ak_")) {
                          setKeyFormatError(true);
                          return;
                        }
                        run(async () => { await pasteKey({ apiKey }); setShowKey(false); });
                      }}
                    />
                  </View>
                ) : null}
              </View>
            ) : null}

            {!status.isError && state?.mode ? (
              <View style={row}>
                <ActionButton
                  theme={theme}
                  label={t("composioLogout")}
                  tone="danger"
                  disabled={disabled}
                  onPress={() => setConfirmLogout(true)}
                />
              </View>
            ) : null}

            <View style={{ gap: 8, borderTopWidth: 1, borderTopColor: colors.border, paddingTop: 12 }}>
              <Field
                theme={theme}
                label={t("composioServerName")}
                placeholder={DEFAULT_COMPOSIO_NAME}
                value={nameEdit?.value ?? name}
                disabled={disabled}
                onChangeText={(value) => {
                  setNameEdit((edit) => ({ previous: edit?.previous ?? name, value }));
                  setNameError(undefined);
                }}
              />
              {nameError ? <Text accessibilityRole="alert" style={{ color: colors.statusDanger }}>{t(nameError)}</Text> : null}
              <ActionButton
                theme={theme}
                label={t("composioApplyName")}
                disabled={disabled || !nameEdit || nameEdit.value.trim() === name}
                onPress={() => saveName(nameEdit?.value ?? name, config?.enabled ?? false)}
              />
            </View>
          </View>
          {config ? <ProbeControl entry={config} revision={revision} busy={disabled} hostLabel={hostLabel} compact={compact} theme={theme} /> : null}
        </SettingsCard>

        {!status.isError && state?.state === "connected" ? (
          <ComposioCatalog theme={theme} hostId={hostId} onAuthError={refreshStatus} />
        ) : null}

        {confirmLogout && state?.mode ? (
          <Modal title={t("composioLogout")} open onOpenChange={(open) => { if (!open && !busy) setConfirmLogout(false); }}>
            <Modal.Content>
              <Callout theme={theme} tone="warning">
                <Text style={{ color: colors.foreground }}>
                  {t(state.mode === "user" ? "composioLogoutUserWarning" : "composioLogoutProjectWarning")}
                </Text>
              </Callout>
              <View
                style={{
                  ...row,
                  borderTopWidth: 1,
                  borderTopColor: colors.border,
                  paddingTop: 12,
                }}
              >
                <ActionButton
                  theme={theme}
                  label={t("composioLogout")}
                  accessibilityLabel={t("composioLogoutConfirm")}
                  tone="danger"
                  disabled={busy}
                  onPress={() => {
                    setConfirmLogout(false);
                    run(async () => {
                      const result = await logout({});
                      toast.show(t(result.revocationRequested ? "composioRevocationRequested" : "composioLoggedOut"), { variant: "success" });
                    });
                  }}
                />
                <ActionButton theme={theme} label={t("cancel")} disabled={busy} onPress={() => setConfirmLogout(false)} />
              </View>
            </Modal.Content>
          </Modal>
        ) : null}
      </View>
    </SettingsSection>
  );
}
