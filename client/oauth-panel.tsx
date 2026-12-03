import { openExternalUrl, useRpc, useTranslation } from "@getpaseo/plugin/client";
import { Modal, useToast } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Text, View } from "react-native";
import {
  credentialsClearRpc, oauthDisconnectRpc, oauthFinishRpc, oauthStartRpc, type OAuthStatus,
} from "../shared/oauth-contracts.ts";
import { ActionButton, Callout, Field, type Theme } from "./controls";
import { messages } from "./messages";

const labels = {
  signedOut: "oauthSignedOut", pending: "oauthPending", connected: "oauthConnected",
  needsRelogin: "oauthRelogin", error: "oauthError",
} as const;
type StatusEntry = OAuthStatus["entries"][number];

function hostOf(value: string) {
  try {
    return new URL(value).host;
  } catch {
    return value;
  }
}

export function OAuthBadge({ theme, managed, status, loading }: {
  theme: Theme; managed: boolean; status?: StatusEntry; loading: boolean;
}) {
  const { t } = useTranslation(messages);
  const { colors } = theme;
  const state = status?.state;
  const label = !managed ? "oauthStatic" : state ? labels[state]
    : loading ? "oauthStatusLoading" : "oauthStatusUnavailable";
  const color = !managed ? colors.foregroundMuted
    : state === "connected" ? colors.statusSuccess
    : state === "pending" ? colors.accent
    : state === "needsRelogin" ? colors.statusWarning
    : state === "error" ? colors.statusDanger : colors.foregroundMuted;
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        alignSelf: "flex-start",
        gap: 6,
        paddingHorizontal: 8,
        paddingVertical: 3,
        borderRadius: 999,
        backgroundColor: managed ? colors.surface1 : colors.surface2,
        borderWidth: 1,
        borderColor: colors.border,
      }}
    >
      {managed ? <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: color }} /> : null}
      <Text style={{ color, fontSize: 12, fontWeight: "600" }}>
        {t(label)}
      </Text>
    </View>
  );
}

export function OAuthActions({ theme, status, disabled, refresh }: {
  theme: Theme; status: StatusEntry; disabled: boolean; refresh: () => void;
}) {
  const { t } = useTranslation(messages);
  const toast = useToast();
  const start = useRpc(oauthStartRpc);
  const finish = useRpc(oauthFinishRpc);
  const disconnect = useRpc(oauthDisconnectRpc);
  const [busy, setBusy] = useState(false);
  const [paste, setPaste] = useState(false);
  const [callback, setCallback] = useState("");
  const [finishError, setFinishError] = useState(false);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const locked = disabled || busy;
  const { colors } = theme;
  const showDisconnect = Boolean(status.issuer && status.state !== "signedOut");

  function run<Result>(work: () => Promise<Result>) {
    setBusy(true);
    void work().catch(() => toast.show(t("oauthUnavailable"), { variant: "error" })).finally(() => {
      setBusy(false);
      refresh();
    });
  }

  function handleDisconnect() {
    setCallback("");
    setPaste(false);
    setFinishError(false);
    run(() => disconnect({ url: status.url }));
  }

  const disconnectModal = confirmDisconnect && showDisconnect ? (
    <Modal title={t("oauthDisconnect")} open onOpenChange={(open) => { if (!open && !busy) setConfirmDisconnect(false); }}>
      <Modal.Content>
        <Callout theme={theme} tone="warning">
          <Text style={{ color: colors.foreground }}>{t("oauthDisconnectWarning")}</Text>
        </Callout>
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
            label={t("oauthDisconnect")}
            accessibilityLabel={t("oauthDisconnectConfirm")}
            tone="danger"
            disabled={locked}
            onPress={() => {
              setConfirmDisconnect(false);
              handleDisconnect();
            }}
          />
          <ActionButton theme={theme} label={t("cancel")} disabled={busy} onPress={() => setConfirmDisconnect(false)} />
        </View>
      </Modal.Content>
    </Modal>
  ) : null;

  if (status.pending) {
    return (
      <View
        style={{
          backgroundColor: colors.surface1,
          borderColor: colors.border,
          borderWidth: 1,
          borderRadius: 8,
          padding: 12,
          gap: 10,
        }}
      >
        <Text style={{ color: colors.foreground }}>
          {t("oauthAuthority", { authorization: hostOf(status.pending.authorizationOrigin), resource: hostOf(status.url) })}
        </Text>
        {status.crossDomain ? (
          <Callout theme={theme} tone="warning" surface="surface2" alert>
            <Text style={{ color: colors.statusWarning, fontWeight: "600" }}>{t("oauthCrossDomain")}</Text>
          </Callout>
        ) : null}
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          <ActionButton
            theme={theme}
            label={t("oauthOpenBrowser")}
            tone="primary"
            disabled={locked}
            onPress={() => {
              if (!status.pending) return;
              void openExternalUrl(status.pending.url).catch(() => toast.show(t("oauthOpenBrowserFailed"), { variant: "error" }));
            }}
          />
          <ActionButton
            theme={theme}
            label={t(paste ? "oauthPasteHide" : "oauthPasteShow")}
            disabled={locked}
            onPress={() => {
              if (paste) {
                setCallback("");
                setFinishError(false);
              }
              setPaste(!paste);
            }}
          />
          {showDisconnect ? (
            <ActionButton theme={theme} label={t("oauthDisconnect")} disabled={locked} onPress={() => setConfirmDisconnect(true)} />
          ) : null}
        </View>
        {paste ? (
          <View style={{ gap: 8, borderTopWidth: 1, borderTopColor: colors.border, paddingTop: 10 }}>
            <Field
              theme={theme}
              label={t("oauthCallback")}
              hint={t("oauthCallbackHint")}
              value={callback}
              onChangeText={(next) => {
                setCallback(next);
                if (finishError) setFinishError(false);
              }}
              disabled={locked}
            />
            {finishError ? (
              <Text accessibilityRole="alert" style={{ color: colors.statusDanger }}>{t("oauthCallbackRetry")}</Text>
            ) : null}
            <ActionButton
              theme={theme}
              label={t("oauthFinish")}
              tone="primary"
              disabled={locked || !callback.trim()}
              onPress={() => {
                const callbackUrl = callback.trim();
                setCallback("");
                setFinishError(false);
                run(async () => {
                  const result = await finish({ callbackUrl });
                  if (result.ok) {
                    setPaste(false);
                  } else if (result.detail === "stateMismatch" || result.detail === "expired") {
                    setFinishError(true);
                    if (result.detail === "expired") toast.show(t("oauthSignInExpired"), { variant: "error" });
                  } else {
                    toast.show(t("oauthFinishError"), { variant: "error" });
                  }
                });
              }}
            />
          </View>
        ) : null}
        {disconnectModal}
      </View>
    );
  }

  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
      {status.state !== "connected" ? (
        <ActionButton
          theme={theme}
          label={t(busy ? "oauthPreparing" : status.state === "needsRelogin" || status.state === "error" ? "oauthSignInAgain" : "oauthSignIn")}
          tone="primary"
          disabled={locked}
          onPress={() => run(() => start({ name: status.name }))}
        />
      ) : null}
      {showDisconnect ? (
        <ActionButton theme={theme} label={t("oauthDisconnect")} disabled={locked} onPress={() => setConfirmDisconnect(true)} />
      ) : null}
      {disconnectModal}
    </View>
  );
}

export function CredentialActions({ theme, status, refresh }: { theme: Theme; status: OAuthStatus; refresh: () => void }) {
  const { t } = useTranslation(messages);
  const toast = useToast();
  const clear = useRpc(credentialsClearRpc);
  const disconnect = useRpc(oauthDisconnectRpc);
  const [confirm, setConfirm] = useState<"clear" | { kind: "disconnect"; url: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const { colors } = theme;

  function run<Result>(work: () => Promise<Result>) {
    setBusy(true);
    void work().catch(() => toast.show(t("oauthUnavailable"), { variant: "error" })).finally(() => {
      setBusy(false);
      refresh();
    });
  }

  return (
    <View style={{ gap: 10 }}>
      {status.store === "corrupt" ? (
        <Callout theme={theme} tone="danger" alert>
          <Text style={{ color: colors.statusDanger, fontWeight: "600" }}>{t("oauthCorrupt")}</Text>
        </Callout>
      ) : (
        <Text style={{ color: colors.foregroundMuted }}>{t("oauthCredentialsHint")}</Text>
      )}
      {status.settings === "ready" && status.orphans.length ? (
        <View style={{ gap: 8 }}>
          <Text style={{ color: colors.foreground, fontWeight: "600" }}>{t("oauthOrphanHint")}</Text>
          {status.orphans.map(({ url, issuer }) => (
            <View
              key={url}
              style={{
                backgroundColor: colors.surface1,
                borderColor: colors.border,
                borderWidth: 1,
                borderRadius: 8,
                padding: 12,
                gap: 8,
              }}
            >
              <View style={{ gap: 2 }}>
                <Text style={{ color: colors.foreground, fontWeight: "600" }}>{url}</Text>
                <Text style={{ color: colors.foregroundMuted }}>{t("oauthOrphanIssuer", { issuer: hostOf(issuer) })}</Text>
              </View>
              <ActionButton theme={theme} label={t("oauthDisconnect")} disabled={busy} onPress={() => setConfirm({ kind: "disconnect", url })} />
            </View>
          ))}
        </View>
      ) : null}
      <ActionButton theme={theme} label={t("oauthClear")} tone="danger" disabled={busy} onPress={() => setConfirm("clear")} />
      {confirm ? (
        <Modal
          title={t(confirm === "clear" ? "oauthClear" : "oauthDisconnect")}
          open
          onOpenChange={(open) => { if (!open && !busy) setConfirm(null); }}
        >
          <Modal.Content>
            <Callout theme={theme} tone="warning">
              <Text style={{ color: colors.foreground }}>{t(confirm === "clear" ? "oauthClearWarning" : "oauthDisconnectWarning")}</Text>
            </Callout>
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
                label={t(confirm === "clear" ? "oauthClear" : "oauthDisconnect")}
                accessibilityLabel={confirm === "clear" ? undefined : t("oauthDisconnectConfirm")}
                tone="danger"
                disabled={busy}
                onPress={() => {
                  const target = confirm;
                  setConfirm(null);
                  if (target === "clear") run(() => clear({}));
                  else run(() => disconnect({ url: target.url }));
                }}
              />
              <ActionButton theme={theme} label={t("cancel")} disabled={busy} onPress={() => setConfirm(null)} />
            </View>
          </Modal.Content>
        </Modal>
      ) : null}
    </View>
  );
}
