import { openExternalUrl, useRpc, useTranslation } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import {
  credentialsClearRpc, oauthDisconnectRpc, oauthFinishRpc, oauthStartRpc, type OAuthStatus,
} from "../shared/oauth-contracts.ts";
import { ActionButton, Callout, ConfirmModal, Field, StatusBadge, type Theme } from "./controls";
import { messages } from "./messages";

const labels = {
  signedOut: "oauthSignedOut", pending: "oauthPending", connected: "oauthConnected",
  needsRelogin: "oauthRelogin", error: "oauthError",
} as const;
const tones = {
  signedOut: "neutral", pending: "accent", connected: "success",
  needsRelogin: "warning", error: "danger",
} as const;
export type OAuthStatusEntry = OAuthStatus["entries"][number];

function hostOf(value: string) {
  try {
    return new URL(value).host;
  } catch {
    return value;
  }
}

function displayUrl(value: string) {
  return value.replace(/[?#].*$/, "").replace(/(\/\/)[^/@]+@/, "$1");
}

export function OAuthBadge({ theme, managed, status, loading }: {
  theme: Theme; managed: boolean; status?: OAuthStatusEntry; loading: boolean;
}) {
  const { t } = useTranslation(messages);
  const state = status?.state;
  const label = !managed ? "oauthStatic" : state ? labels[state]
    : loading ? "oauthStatusLoading" : "oauthStatusUnavailable";
  const tone = !managed || !state ? "neutral" : tones[state];
  return <StatusBadge theme={theme} label={t(label)} tone={tone} dot={managed} />;
}

export function useOAuthEntryActions({ theme, status, disabled, refresh }: {
  theme: Theme; status?: OAuthStatusEntry; disabled: boolean; refresh: () => void;
}) {
  const { t } = useTranslation(messages);
  const toast = useToast();
  const start = useRpc(oauthStartRpc);
  const finish = useRpc(oauthFinishRpc);
  const disconnect = useRpc(oauthDisconnectRpc);
  const [busy, setBusy] = useState(false);
  const [paste, setPaste] = useState(false);
  const [callback, setCallback] = useState("");
  const [callbackInputKey, setCallbackInputKey] = useState(0);
  const [finishError, setFinishError] = useState(false);
  const [confirmDisconnectUrl, setConfirmDisconnectUrl] = useState<string | null>(null);
  const pendingKey = status?.pending?.expiresAt ?? status?.url;
  const locked = disabled || busy;
  const { colors } = theme;
  const canDisconnect = Boolean(status?.issuer && status.state !== "signedOut");
  const latestRef = useRef({ url: status?.url, canDisconnect });
  latestRef.current = { url: status?.url, canDisconnect };

  useEffect(() => {
    setPaste(false);
    setCallback("");
    setFinishError(false);
  }, [pendingKey]);

  useEffect(() => {
    setConfirmDisconnectUrl((current) => current && current === status?.url && canDisconnect ? current : null);
  }, [status?.url, canDisconnect]);

  function run<Result>(work: () => Promise<Result>) {
    setBusy(true);
    void work().catch(() => toast.show(t("oauthUnavailable"), { variant: "error" })).finally(() => {
      setBusy(false);
      refresh();
    });
  }

  function handleDisconnect(targetUrl: string) {
    if (!latestRef.current.canDisconnect || latestRef.current.url !== targetUrl) return;
    setCallback("");
    setPaste(false);
    setFinishError(false);
    run(async () => {
      await disconnect({ url: targetUrl });
      toast.show(t("oauthDisconnected"), { variant: "success" });
    });
  }

  const primaryAction = !status ? null
    : status.pending ? (
      <ActionButton
        theme={theme}
        size="compact"
        icon="ExternalLink"
        label={t("oauthOpenBrowser")}
        tone="primary"
        disabled={locked}
        onPress={() => {
          if (!status.pending) return;
          void openExternalUrl(status.pending.url).catch(() => toast.show(t("oauthOpenBrowserFailed"), { variant: "error" }));
        }}
      />
    ) : status.state !== "connected" ? (
      <ActionButton
        theme={theme}
        size="compact"
        icon="KeyRound"
        label={t(busy ? "oauthPreparing" : status.state === "needsRelogin" || status.state === "error" ? "oauthSignInAgain" : "oauthSignIn")}
        tone="primary"
        disabled={locked}
        onPress={() => run(() => start({ name: status.name }))}
      />
    ) : null;

  const pendingPanel = status?.pending ? (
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
      <Text style={{ color: colors.foreground, fontSize: 13 }}>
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
          size="compact"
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
      </View>
      {paste ? (
        <View style={{ gap: 8, borderTopWidth: 1, borderTopColor: colors.border, paddingTop: 10 }}>
          <Field
            key={callbackInputKey}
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
            size="compact"
            label={t("oauthFinish")}
            tone="primary"
            disabled={locked || !callback.trim()}
            onPress={() => {
              const callbackUrl = callback.trim();
              setCallback("");
              setCallbackInputKey((key) => key + 1);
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
    </View>
  ) : null;

  const disconnectTarget = confirmDisconnectUrl && canDisconnect && status?.url === confirmDisconnectUrl
    ? confirmDisconnectUrl
    : null;
  const disconnectModal = disconnectTarget ? (
    <ConfirmModal
      theme={theme}
      title={t("oauthDisconnect")}
      body={t("oauthDisconnectWarning")}
      confirmLabel={t("oauthDisconnect")}
      confirmAccessibilityLabel={t("oauthDisconnectConfirm")}
      cancelLabel={t("cancel")}
      busy={busy}
      confirmDisabled={locked}
      onCancel={() => setConfirmDisconnectUrl(null)}
      onConfirm={() => {
        setConfirmDisconnectUrl(null);
        handleDisconnect(disconnectTarget);
      }}
    />
  ) : null;

  return {
    locked,
    canDisconnect,
    primaryAction,
    pendingPanel,
    disconnectModal,
    requestDisconnect: () => {
      if (status && canDisconnect) setConfirmDisconnectUrl(status.url);
    },
  };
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
                <Text style={{ color: colors.foreground, fontWeight: "600" }}>{displayUrl(url)}</Text>
                <Text style={{ color: colors.foregroundMuted }}>{t("oauthOrphanIssuer", { issuer: hostOf(issuer) })}</Text>
              </View>
              <ActionButton theme={theme} label={t("oauthDisconnect")} disabled={busy} onPress={() => setConfirm({ kind: "disconnect", url })} />
            </View>
          ))}
        </View>
      ) : null}
      <ActionButton theme={theme} label={t("oauthClear")} tone="danger" disabled={busy} onPress={() => setConfirm("clear")} />
      {confirm ? (
        <ConfirmModal
          theme={theme}
          title={t(confirm === "clear" ? "oauthClear" : "oauthDisconnect")}
          body={t(confirm === "clear" ? "oauthClearWarning" : "oauthDisconnectWarning")}
          confirmLabel={t(confirm === "clear" ? "oauthClear" : "oauthDisconnect")}
          confirmAccessibilityLabel={t(confirm === "clear" ? "oauthClearConfirm" : "oauthDisconnectConfirm")}
          cancelLabel={t("cancel")}
          busy={busy}
          onCancel={() => setConfirm(null)}
          onConfirm={() => {
            const target = confirm;
            setConfirm(null);
            if (target === "clear") {
              run(async () => {
                await clear({});
                toast.show(t("oauthCleared"), { variant: "success" });
              });
            } else {
              run(async () => {
                await disconnect({ url: target.url });
                toast.show(t("oauthDisconnected"), { variant: "success" });
              });
            }
          }}
        />
      ) : null}
    </View>
  );
}
