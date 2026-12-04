import { useRpc, useSubscription, useTranslation } from "@getpaseo/plugin/client";
import { Icon, Modal, ScrollView } from "@getpaseo/plugin/client/ui";
import { useEffect, useState } from "react";
import { Text, useWindowDimensions, View } from "react-native";
import { prepareTestRpc, testSubscription, type ProbeInput, type ProbeResult, type ProbeTarget } from "../shared/connection-contracts.ts";
import { redactValues } from "../shared/redact.ts";
import type { McpServerConfig, ServerEntry } from "../shared/switchboard.ts";
import { ActionButton, type Theme } from "./controls";
import { messages } from "./messages";

type StdioConfig = Extract<McpServerConfig, { type: "stdio" }>;
type Intent = ProbeTarget & { config: StdioConfig };
type Run = { revision: string; input?: ProbeInput; result?: ProbeResult };
const interrupted: ProbeResult = { ok: false, ms: 0, stage: "config", message: "probeInterrupted" };

function PendingProbe({ input, onResult }: { input: ProbeInput; onResult: (result: ProbeResult) => void }) {
  const { status } = useSubscription(testSubscription, input, onResult);
  useEffect(() => {
    if (status === "closed" || status === "error") onResult(interrupted);
  }, [status, onResult]);
  return null;
}

function Consent({ intent, hostLabel, theme, compact, onConfirm, onCancel }: {
  intent: Intent;
  hostLabel: string;
  theme: Theme;
  compact: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation(messages);
  const { height } = useWindowDimensions();
  const { colors } = theme;
  const { config } = intent;
  const args = config.args ?? [];
  const envKeys = Object.keys(config.env ?? {});
  const redact = redactValues(Object.values(config.env ?? {}));
  const [expanded, setExpanded] = useState(args.length <= 5);
  const scrollMaxHeight = compact
    ? Math.min(260, Math.max(140, Math.floor(height * 0.42)))
    : Math.min(420, Math.max(180, Math.floor(height * 0.5)));
  const processNotes = (
    <View style={{ gap: 6, flexShrink: 0, alignSelf: "stretch", minWidth: 0 }}>
      <Text style={{ color: colors.foregroundMuted }}>{t("probeProcessLimit")}</Text>
      <Text style={{ color: colors.foregroundMuted }}>{t("probeEnvironmentHint")}</Text>
    </View>
  );
  return (
    <Modal title={t("probeConsentTitle")} open onOpenChange={(open) => { if (!open) onCancel(); }}>
      <Modal.Content scrollable={false} style={{ flexShrink: 1, minHeight: 0 }}>
        <ScrollView
          style={{ maxHeight: scrollMaxHeight, flexShrink: 1, flexGrow: 0, minHeight: 0 }}
          contentContainerStyle={{ gap: 10, paddingBottom: 4 }}
        >
          <View
            style={{
              backgroundColor: colors.surface1,
              borderLeftWidth: 3,
              borderLeftColor: colors.statusWarning,
              borderRadius: 6,
              paddingVertical: 8,
              paddingHorizontal: 10,
            }}
          >
            <Text style={{ color: colors.statusWarning, fontWeight: "600" }}>{t("probeDownloadWarning")}</Text>
          </View>
          <View style={{ gap: 6 }}>
            <Text style={{ color: colors.foreground, fontWeight: "600" }}>{t("probeOnHost", { host: hostLabel })}</Text>
            <View
              style={{
                backgroundColor: colors.surface1,
                borderColor: colors.border,
                borderWidth: 1,
                borderRadius: 8,
                paddingVertical: 8,
                paddingHorizontal: 10,
              }}
            >
              <Text selectable style={{ color: colors.foreground, fontFamily: "monospace" }}>{redact(config.command)}</Text>
            </View>
          </View>
          {args.length ? (
            <View style={{ gap: 6 }}>
              {args.length > 5 ? (
                <ActionButton
                  theme={theme}
                  label={expanded ? t("probeHideArgs") : t("probeShowArgs", { total: args.length })}
                  onPress={() => setExpanded(!expanded)}
                />
              ) : <Text style={{ color: colors.foregroundMuted, fontWeight: "600" }}>{t("args")}</Text>}
              {expanded ? (
                <ScrollView
                  nestedScrollEnabled
                  style={{
                    maxHeight: compact ? 100 : 150,
                    backgroundColor: colors.surface1,
                    borderColor: colors.border,
                    borderWidth: 1,
                    borderRadius: 8,
                  }}
                  contentContainerStyle={{ padding: 10, gap: 4 }}
                >
                  {args.map((arg, index) => (
                    <Text key={index} selectable style={{ color: colors.foreground, fontFamily: "monospace" }}>{JSON.stringify(redact(arg))}</Text>
                  ))}
                </ScrollView>
              ) : null}
            </View>
          ) : null}
          <View style={{ gap: 6 }}>
            <Text style={{ color: colors.foregroundMuted }}>
              {envKeys.length ? t("probeEnvKeys", { total: envKeys.length, names: envKeys.join(", ") }) : t("probeNoEnv")}
            </Text>
            <Text style={{ color: colors.foregroundMuted }}>{t("probeHome")}</Text>
          </View>
          {compact ? processNotes : null}
        </ScrollView>
        {!compact ? processNotes : null}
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
          <ActionButton theme={theme} label={t("probeRun")} onPress={onConfirm} tone="primary" />
          <ActionButton theme={theme} label={t("cancel")} onPress={onCancel} />
        </View>
      </Modal.Content>
    </Modal>
  );
}

function Result({ result, theme }: { result: ProbeResult; theme: Theme }) {
  const { t } = useTranslation(messages);
  const { colors } = theme;
  const server = [result.server?.name, result.server?.version].filter(Boolean).join(" ");
  return (
    <View
      style={{
        gap: 4,
        backgroundColor: colors.surface1,
        borderColor: colors.border,
        borderWidth: 1,
        borderRadius: 8,
        padding: 10,
      }}
      accessibilityLiveRegion="polite"
    >
      <Text style={{ color: result.ok ? colors.statusSuccess : colors.statusDanger, fontWeight: "600" }}>
        {result.ok ? t("probeSucceeded", { total: result.toolCount ?? 0, ms: result.ms })
          : t(result.message ?? "probeConnectFailed")}
      </Text>
      {server ? <Text style={{ color: colors.foregroundMuted }}>{server}</Text> : null}
      {result.protocolVersion ? (
        <Text style={{ color: colors.foregroundMuted }}>{t("probeProtocol", { version: result.protocolVersion })}</Text>
      ) : null}
      {result.toolNames?.length ? <Text style={{ color: colors.foreground }}>{result.toolNames.join(", ")}</Text> : null}
      {result.hasMore ? <Text style={{ color: colors.foregroundMuted }}>{t("probeFirstPage")}</Text> : null}
      {result.stderrTail ? (
        <ScrollView nestedScrollEnabled style={{ maxHeight: 112, marginTop: 4 }}>
          <Text selectable style={{ color: colors.foregroundMuted, fontFamily: "monospace" }}>{result.stderrTail}</Text>
        </ScrollView>
      ) : null}
    </View>
  );
}

export function ProbeInlineStatus({ result, running, theme }: {
  result?: ProbeResult;
  running: boolean;
  theme: Theme;
}) {
  const { t } = useTranslation(messages);
  const { colors } = theme;
  if (running) {
    return (
      <Text
        numberOfLines={1}
        ellipsizeMode="tail"
        accessibilityLiveRegion="polite"
        style={{ color: colors.foregroundMuted, fontSize: 12, flexShrink: 1 }}
      >
        {t("probeRunning")}
      </Text>
    );
  }
  if (!result || !result.ok) return null;
  const total = result.toolCount ?? result.toolNames?.length ?? 0;
  return (
    <View
      accessibilityLiveRegion="polite"
      style={{ flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 1 }}
    >
      <Icon name="Check" size={12} color={colors.statusSuccess} />
      <Text
        numberOfLines={1}
        ellipsizeMode="tail"
        style={{ color: colors.statusSuccess, fontSize: 12, fontWeight: "600", flexShrink: 1 }}
      >
        {t(total === 1 ? "probeCompactSuccessOne" : "probeCompactSuccess", { total, ms: result.ms })}
      </Text>
    </View>
  );
}

export function ProbeDetails({ result, theme }: { result?: ProbeResult; theme: Theme }) {
  const { t } = useTranslation(messages);
  const { colors } = theme;
  if (!result) return null;
  const server = [result.server?.name, result.server?.version].filter(Boolean).join(" ");
  const hasExtras = Boolean(!result.ok || server || result.protocolVersion || result.toolNames?.length || result.hasMore || result.stderrTail);
  if (!hasExtras) return null;
  return (
    <View
      style={{
        gap: 4,
        backgroundColor: colors.surface0,
        borderColor: result.ok ? colors.border : colors.statusDanger,
        borderWidth: 1,
        borderRadius: 7,
        paddingHorizontal: 10,
        paddingVertical: 8,
      }}
      accessibilityLiveRegion="polite"
    >
      {!result.ok ? (
        <Text style={{ color: colors.statusDanger, fontSize: 12, fontWeight: "600" }}>
          {t(result.message ?? "probeConnectFailed")}
        </Text>
      ) : null}
      {server ? <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{server}</Text> : null}
      {result.protocolVersion ? (
        <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{t("probeProtocol", { version: result.protocolVersion })}</Text>
      ) : null}
      {result.toolNames?.length ? (
        <Text style={{ color: colors.foreground, fontSize: 12 }}>{result.toolNames.join(", ")}</Text>
      ) : null}
      {result.hasMore ? <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{t("probeFirstPage")}</Text> : null}
      {result.stderrTail ? (
        <ScrollView nestedScrollEnabled style={{ maxHeight: 112, marginTop: 4 }}>
          <Text selectable style={{ color: colors.foregroundMuted, fontSize: 12, fontFamily: "monospace" }}>{result.stderrTail}</Text>
        </ScrollView>
      ) : null}
    </View>
  );
}

export function useProbe({ entry, revision, busy, hostLabel, compact, theme }: {
  entry: Pick<ServerEntry, "name"> & { config?: ServerEntry["config"] };
  revision?: string;
  busy: boolean;
  hostLabel: string;
  compact: boolean;
  theme: Theme;
}) {
  const prepare = useRpc(prepareTestRpc);
  const [consent, setConsent] = useState<Intent | null>(null);
  const [run, setRun] = useState<Run | null>(null);
  const currentRun = run?.revision === revision ? run : null;
  const running = currentRun !== null && currentRun.result === undefined;
  const canStart = revision !== undefined && !busy && !running;
  const input = currentRun?.input;

  useEffect(() => {
    if (run && !currentRun) setRun((latest) => latest === run ? null : latest);
  }, [run, currentRun]);

  function start({ name, revision }: ProbeTarget) {
    const pending: Run = { revision };
    setRun(pending);
    void prepare({ name, revision }).then(
      (nextInput) => setRun((current) => current === pending ? { ...pending, input: nextInput } : current),
      () => setRun((current) => current === pending ? { ...pending, result: interrupted } : current),
    );
  }

  function trigger() {
    if (!canStart) return;
    const target = { name: entry.name, revision };
    if (entry.config?.type === "stdio") setConsent({ ...target, config: entry.config });
    else start(target);
  }

  const overlay = (
    <>
      {running && input ? (
        <PendingProbe key={input.ticket} input={input} onResult={(result) => {
          setRun((current) => current?.input?.ticket === input.ticket && !current.result
            ? { ...current, result }
            : current);
        }} />
      ) : null}
      {consent && canStart && consent.revision === revision ? (
        <Consent
          intent={consent}
          theme={theme}
          hostLabel={hostLabel}
          compact={compact}
          onCancel={() => setConsent(null)}
          onConfirm={() => { setConsent(null); start(consent); }}
        />
      ) : null}
    </>
  );

  return {
    canStart,
    running,
    result: currentRun?.result,
    trigger,
    cancel: () => setRun(null),
    overlay,
  };
}

export function ProbeControl({ entry, revision, busy, hostLabel, compact, theme }: {
  entry: Pick<ServerEntry, "name"> & { config?: ServerEntry["config"] };
  revision?: string;
  busy: boolean;
  hostLabel: string;
  compact: boolean;
  theme: Theme;
}) {
  const { t } = useTranslation(messages);
  const probe = useProbe({ entry, revision, busy, hostLabel, compact, theme });

  return (
    <View style={{ gap: 8, paddingHorizontal: 16, paddingBottom: 12 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        <ActionButton
          theme={theme}
          label={t("probeTest")}
          accessibilityLabel={t("probeNamed", { name: entry.name })}
          disabled={!probe.canStart}
          onPress={probe.trigger}
        />
      </View>
      {probe.result ? <Result result={probe.result} theme={theme} /> : null}
      {probe.running ? (
        <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 10 }} accessibilityLiveRegion="polite">
          <Text style={{ color: theme.colors.foregroundMuted }}>{t("probeRunning")}</Text>
          <ActionButton theme={theme} label={t("cancel")} onPress={probe.cancel} />
        </View>
      ) : null}
      {probe.overlay}
    </View>
  );
}
