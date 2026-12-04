import { useTranslation } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { Text, View } from "react-native";
import type { SessionMcpEntry, SessionMcpSkipReason, SessionNativeMcp } from "../shared/session-mcp-contracts.ts";
import { Callout, type Theme } from "./controls";
import { messages } from "./messages";
import type { DisplayMode } from "./use-session-mcp";

export function isAbnormalSkip(entry: SessionMcpEntry) {
  return entry.status === "skipped" && entry.reason !== "entryDisabled" && entry.reason !== "providerDisabled";
}

export function sortSessionMcpEntries(entries: readonly SessionMcpEntry[]) {
  const rank = (entry: SessionMcpEntry) => entry.status === "injected" ? 0 : isAbnormalSkip(entry) ? 1 : 2;
  return [...entries].sort((left, right) => rank(left) - rank(right));
}

function entryTypeKey(kind: SessionMcpEntry["kind"]) {
  if (kind === "oauth") return "sessionTypeOAuth" as const;
  if (kind === "composio") return "sessionTypeComposio" as const;
  return "sessionTypeStandard" as const;
}

function skipReasonKey(reason: SessionMcpSkipReason) {
  switch (reason) {
    case "providerDisabled": return "sessionSkipProviderDisabled" as const;
    case "entryDisabled": return "sessionSkipEntryDisabled" as const;
    case "oauthUnavailable": return "sessionSkipOAuthUnavailable" as const;
    case "gatewayUnavailable": return "sessionSkipGatewayDown" as const;
    case "composioUnavailable": return "sessionSkipComposioUnavailable" as const;
  }
}

function SourceTag({ theme, label, strong = false }: { theme: Theme; label: string; strong?: boolean }) {
  const { colors } = theme;
  return (
    <View
      style={{
        backgroundColor: colors.surface2,
        borderColor: colors.border,
        borderWidth: 1,
        borderRadius: 4,
        paddingHorizontal: 6,
        paddingVertical: 1,
        flexShrink: 0,
      }}
    >
      <Text style={{ color: strong ? colors.foreground : colors.foregroundMuted, fontSize: 11, fontWeight: "500" }}>
        {label}
      </Text>
    </View>
  );
}

export function PluginInjectedList({
  theme,
  compact,
  mode,
  entries,
  injectedCount,
  skippedCount,
  settingsUnavailable,
}: {
  theme: Theme;
  compact: boolean;
  mode: DisplayMode;
  entries: readonly SessionMcpEntry[];
  injectedCount: number;
  skippedCount: number;
  settingsUnavailable: boolean;
}) {
  const { t } = useTranslation(messages);
  const { colors } = theme;

  const sourceTagLabel = mode === "exact"
    ? t("sessionSourceExact")
    : mode === "estimated"
      ? t("sessionSourceEstimated")
      : t("sessionSourcePreview");

  const countParts: string[] = [];
  if (entries.length > 0) {
    countParts.push(
      mode === "draft"
        ? t("sessionCountWillInject", { count: injectedCount })
        : t("sessionCountInjected", { count: injectedCount }),
    );
    if (skippedCount > 0) countParts.push(t("sessionCountSkipped", { count: skippedCount }));
  }

  return (
    <View style={{ gap: 6 }}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1, minWidth: 0 }}>
          <Text
            accessibilityRole="header"
            style={{ color: colors.foregroundMuted, fontSize: 11, fontWeight: "600" }}
          >
            {t("sessionGroupPlugin")}
          </Text>
          {countParts.length > 0 ? (
            <Text
              numberOfLines={1}
              style={{ color: colors.foregroundMuted, fontSize: 11, flexShrink: 1 }}
            >
              {`· ${countParts.join(" · ")}`}
            </Text>
          ) : null}
        </View>
        <SourceTag theme={theme} label={sourceTagLabel} strong={mode === "exact"} />
      </View>

      {settingsUnavailable ? null : mode === "unknownProvider" ? (
        <Text style={{ color: colors.foregroundMuted, fontSize: 12.5, paddingVertical: 4 }}>
          {t("sessionUnknownProviderBody")}
        </Text>
      ) : entries.length === 0 ? (
        <View style={{ gap: 4, paddingVertical: 8 }}>
          <Text style={{ color: colors.foreground, fontSize: 13, fontWeight: "600" }}>
            {t("sessionEmptyTitle")}
          </Text>
          <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
            {t("sessionEmptyHint")}
          </Text>
        </View>
      ) : (
        <View>
          {entries.map((entry, index) => {
            const skipped = entry.status === "skipped";
            const abnormal = isAbnormalSkip(entry);
            const normalSkip = skipped && !abnormal;
            const statusLabel = skipped
              ? t("sessionStatusSkipped")
              : mode === "draft"
                ? t("sessionStatusWillInject")
                : mode === "estimated"
                  ? t("sessionStatusEstimatedInjected")
                  : t("sessionStatusInjected");
            const statusColor = abnormal
              ? colors.statusWarning
              : !skipped && mode === "exact"
                ? colors.foreground
                : colors.foregroundMuted;
            return (
              <View
                key={`${entry.kind}:${entry.id}`}
                style={{
                  paddingVertical: compact ? 10 : 8,
                  borderTopWidth: index === 0 ? 0 : 1,
                  borderTopColor: colors.border,
                  gap: 3,
                  opacity: normalSkip ? 0.62 : 1,
                }}
              >
                <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
                    <Text
                      numberOfLines={1}
                      ellipsizeMode="tail"
                      style={{ color: colors.foreground, fontSize: 13.5, fontWeight: "600", flexShrink: 1 }}
                    >
                      {entry.name}
                    </Text>
                    <View
                      style={{
                        backgroundColor: colors.surface2,
                        borderColor: colors.border,
                        borderWidth: 1,
                        borderRadius: 4,
                        paddingHorizontal: 5,
                        paddingVertical: 1,
                        flexShrink: 0,
                      }}
                    >
                      <Text style={{ color: colors.foregroundMuted, fontSize: 10.5, fontWeight: "500" }}>
                        {t(entryTypeKey(entry.kind))}
                      </Text>
                    </View>
                  </View>
                  <Text style={{ color: statusColor, fontSize: 12, fontWeight: abnormal ? "600" : "500", flexShrink: 0 }}>
                    {statusLabel}
                  </Text>
                </View>
                {skipped && entry.reason ? (
                  <Text style={{ color: abnormal ? colors.statusWarning : colors.foregroundMuted, fontSize: 12 }}>
                    {t(skipReasonKey(entry.reason))}
                  </Text>
                ) : null}
              </View>
            );
          })}
        </View>
      )}
    </View>
  );
}

export function NativeMcpList({
  theme,
  compact,
  mode,
  native,
}: {
  theme: Theme;
  compact: boolean;
  mode: DisplayMode;
  native: SessionNativeMcp;
}) {
  const { t } = useTranslation(messages);
  const { colors } = theme;
  const { entries, unreadable } = native;

  return (
    <View style={{ gap: 6 }}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1, minWidth: 0 }}>
          <Text
            accessibilityRole="header"
            style={{ color: colors.foregroundMuted, fontSize: 11, fontWeight: "600" }}
          >
            {t("sessionGroupNative")}
          </Text>
          {entries.length > 0 ? (
            <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>
              {`· ${entries.length}`}
            </Text>
          ) : null}
        </View>
        <SourceTag theme={theme} label={t("sessionSourceInferred")} />
      </View>

      {entries.length > 0 || unreadable.length > 0 ? (
        <Text style={{ color: colors.foregroundMuted, fontSize: 11.5 }}>
          {t("sessionNativeHint")}
        </Text>
      ) : null}

      {entries.length === 0 ? (
        <Text style={{ color: colors.foregroundMuted, fontSize: 12, paddingVertical: 2 }}>
          {mode === "unknownProvider" && unreadable.length === 0
            ? t("sessionNativeUnknownProvider")
            : t("sessionNativeEmpty")}
        </Text>
      ) : (
        <View>
          {entries.map((entry, index) => (
            <View
              key={`${entry.name}:${entry.sources.join(",")}`}
              style={{
                paddingVertical: compact ? 10 : 8,
                borderTopWidth: index === 0 ? 0 : 1,
                borderTopColor: colors.border,
                gap: 3,
              }}
            >
              <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                <Text
                  numberOfLines={1}
                  ellipsizeMode="tail"
                  style={{ color: colors.foreground, fontSize: 13.5, fontWeight: "500", flex: 1, minWidth: 0 }}
                >
                  {entry.name}
                </Text>
                {entry.conflict ? (
                  <View
                    style={{
                      borderColor: colors.statusWarning,
                      borderWidth: 1,
                      borderRadius: 999,
                      paddingHorizontal: 6,
                      paddingVertical: 1,
                      backgroundColor: colors.surface2,
                      flexShrink: 0,
                    }}
                  >
                    <Text style={{ color: colors.statusWarning, fontSize: 11, fontWeight: "600" }}>
                      {t("sessionNativeConflictBadge")}
                    </Text>
                  </View>
                ) : null}
              </View>
              <Text style={{ color: colors.foregroundMuted, fontSize: 11.5, fontFamily: "monospace" }}>
                {entry.sources.join(", ")}
              </Text>
              {entry.conflict ? (
                <Text style={{ color: colors.statusWarning, fontSize: 12 }}>
                  {t("sessionNativeConflictHint")}
                </Text>
              ) : null}
            </View>
          ))}
        </View>
      )}

      {unreadable.length > 0 ? (
        <Callout theme={theme} tone="warning" surface="surface2">
          <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 7 }}>
            <Icon name="TriangleAlert" size={14} color={colors.statusWarning} />
            <Text style={{ color: colors.statusWarning, fontSize: 12, flex: 1 }}>
              {t("sessionNativeUnreadable", { sources: unreadable.join(", ") })}
            </Text>
          </View>
        </Callout>
      ) : null}
    </View>
  );
}
