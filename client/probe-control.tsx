import { useRpc, useSubscription, useTranslation } from "@getpaseo/plugin/client";
import { Modal, ScrollView } from "@getpaseo/plugin/client/ui";
import { type ReactNode, useEffect, useState } from "react";
import { Text, View } from "react-native";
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
  const { colors } = theme;
  const { config } = intent;
  const args = config.args ?? [];
  const envKeys = Object.keys(config.env ?? {});
  const redact = redactValues(Object.values(config.env ?? {}));
  const [expanded, setExpanded] = useState(args.length <= 5);
  return (
    <Modal title={t("probeConsentTitle")} open onOpenChange={(open) => { if (!open) onCancel(); }}>
      <Modal.Content scrollable={false}>
        <ScrollView
          style={{ maxHeight: compact ? 300 : 420, flexShrink: 1, flexGrow: 0 }}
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
        </ScrollView>
        <View style={{ gap: 6, flexShrink: 0, alignSelf: "stretch", minWidth: 0 }}>
          <Text style={{ color: colors.foregroundMuted }}>{t("probeProcessLimit")}</Text>
          <Text style={{ color: colors.foregroundMuted }}>{t("probeEnvironmentHint")}</Text>
        </View>
        <View
          style={{
            flexDirection: "row",
            flexWrap: "wrap",
            gap: 8,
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

export function ProbeControl({ entry, saved, revision, busy, hostLabel, compact, theme, actions }: {
  entry: ServerEntry;
  saved?: ServerEntry;
  revision?: string;
  busy: boolean;
  hostLabel: string;
  compact: boolean;
  theme: Theme;
  actions?: ReactNode;
}) {
  const { t } = useTranslation(messages);
  const prepare = useRpc(prepareTestRpc);
  const [consent, setConsent] = useState<Intent | null>(null);
  const [run, setRun] = useState<Run | null>(null);
  const unchanged = saved && JSON.stringify(entry) === JSON.stringify(saved);
  const currentRun = unchanged && run?.revision === revision ? run : null;
  const running = currentRun !== null && currentRun.result === undefined;
  const canStart = unchanged && revision !== undefined && !busy && !running;
  const input = currentRun?.input;

  useEffect(() => {
    if (run && !currentRun) setRun((latest) => latest === run ? null : latest);
  }, [run, currentRun]);

  function start({ name, revision }: ProbeTarget) {
    const pending: Run = { revision };
    setRun(pending);
    void prepare({ name, revision }).then(
      (input) => setRun((current) => current === pending ? { ...pending, input } : current),
      () => setRun((current) => current === pending ? { ...pending, result: interrupted } : current),
    );
  }

  return (
    <View style={{ gap: 8, paddingHorizontal: 16, paddingBottom: 12 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {actions}
        <ActionButton
          theme={theme}
          label={t("probeTest")}
          accessibilityLabel={t("probeNamed", { name: entry.name })}
          disabled={!canStart}
          onPress={() => {
            if (!canStart) return;
            const input = { name: saved.name, revision };
            if (saved.config.type === "stdio") setConsent({ ...input, config: saved.config });
            else start(input);
          }}
        />
      </View>
      {revision !== undefined && !unchanged ? (
        <Text style={{ color: theme.colors.foregroundMuted }}>{t("probeSaveFirst")}</Text>
      ) : null}
      {currentRun?.result ? <Result result={currentRun.result} theme={theme} /> : null}
      {running ? (
        <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 10 }} accessibilityLiveRegion="polite">
          {input ? (
            <PendingProbe key={input.ticket} input={input} onResult={(result) => {
              setRun((current) => current?.input?.ticket === input.ticket && !current.result
                ? { ...current, result }
                : current);
            }} />
          ) : null}
          <Text style={{ color: theme.colors.foregroundMuted }}>{t("probeRunning")}</Text>
          <ActionButton theme={theme} label={t("cancel")} onPress={() => setRun(null)} />
        </View>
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
    </View>
  );
}
