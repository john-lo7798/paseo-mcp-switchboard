import { useTranslation } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { Text, View } from "react-native";
import type { SessionMcpEntry, SessionMcpSkipReason, SessionNativeMcp } from "../shared/session-mcp-contracts.ts";
import { Callout, EntryToggle, SearchInput, type Theme } from "./controls";
import { messages } from "./messages";
import { filterServersByQuery, SERVER_SEARCH_THRESHOLD } from "./profiles";
import type { DisplayMode } from "./use-session-mcp";

export function isAbnormalSkip(entry: SessionMcpEntry) {
  return entry.status === "skipped"
    && entry.reason !== "entryDisabled"
    && entry.reason !== "providerDisabled"
    && entry.reason !== "sessionDisabled";
}

export function sortSessionMcpEntries(entries: readonly SessionMcpEntry[]) {
  const rank = (entry: SessionMcpEntry) => entry.status === "injected" ? 0 : isAbnormalSkip(entry) ? 1 : 2;
  return [...entries].sort((left, right) => rank(left) - rank(right));
}

export function sortDraftSessionMcpEntries(
  entries: readonly SessionMcpEntry[],
  toggleableIds: ReadonlySet<string>,
) {
  const toggleable: SessionMcpEntry[] = [];
  const fixed: SessionMcpEntry[] = [];
  for (const entry of entries) {
    if (toggleableIds.has(entry.id)) toggleable.push(entry);
    else fixed.push(entry);
  }
  return [...toggleable, ...fixed];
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
    case "sessionDisabled": return "sessionSkipSessionDisabled" as const;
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
  sessionDisabledCount = 0,
  settingsUnavailable,
  editable = false,
  locked = false,
  toggleableIds,
  sessionDisabledIds,
  searchQuery = "",
  searchResetKey,
  onSearchChange,
  onToggleEntry,
}: {
  theme: Theme;
  compact: boolean;
  mode: DisplayMode;
  entries: readonly SessionMcpEntry[];
  injectedCount: number;
  skippedCount: number;
  sessionDisabledCount?: number;
  settingsUnavailable: boolean;
  editable?: boolean;
  locked?: boolean;
  toggleableIds?: ReadonlySet<string>;
  sessionDisabledIds?: ReadonlySet<string>;
  searchQuery?: string;
  searchResetKey?: number;
  onSearchChange?: (value: string) => void;
  onToggleEntry?: (id: string, enabled: boolean) => void;
}) {
  const { t } = useTranslation(messages);
  const { colors } = theme;

  const showSearch = !settingsUnavailable
    && mode !== "unknownProvider"
    && entries.length >= SERVER_SEARCH_THRESHOLD
    && Boolean(onSearchChange);
  const visibleEntries = showSearch ? filterServersByQuery(entries, searchQuery) : entries;

  const sourceTagLabel = mode === "exact"
    ? t("sessionSourceExact")
    : mode === "estimated"
      ? t("sessionSourceEstimated")
      : t("sessionSourcePreview");

  const countParts: string[] = [];
  if (entries.length > 0) {
    if (mode === "draft") {
      if (entries.every((entry) => entry.reason === "providerDisabled")) {
        countParts.push(t("sessionCountSkipped", { count: skippedCount }));
      } else {
        countParts.push(t("sessionCountWillInject", { count: injectedCount }));
        if (sessionDisabledCount > 0) countParts.push(t("sessionCountOff", { count: sessionDisabledCount }));
      }
    } else {
      countParts.push(t("sessionCountInjected", { count: injectedCount }));
      if (skippedCount > 0) countParts.push(t("sessionCountSkipped", { count: skippedCount }));
    }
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
        <View style={{ gap: 6 }}>
          {showSearch && onSearchChange ? (
            <SearchInput
              key={searchResetKey}
              theme={theme}
              compact={compact}
              testID="session-mcp-search"
              value={searchQuery}
              placeholder={t("searchServersPlaceholder")}
              accessibilityLabel={t("searchServersA11y")}
              clearLabel={t("clearSearch")}
              onChangeText={onSearchChange}
            />
          ) : null}
          {visibleEntries.length === 0 ? (
            <Text
              testID="session-mcp-search-empty"
              style={{ color: colors.foregroundMuted, fontSize: 12.5, paddingVertical: 8 }}
            >
              {t("noMatchingServers")}
            </Text>
          ) : (
            <View>
              {visibleEntries.map((entry, index) => {
            const toggleable = editable && Boolean(toggleableIds?.has(entry.id));
            const skipped = entry.status === "skipped";
            const sessionOff = toggleable
              ? Boolean(sessionDisabledIds?.has(entry.id))
              : entry.reason === "sessionDisabled";
            const pendingToggleOn = toggleable && !sessionOff && entry.reason === "sessionDisabled";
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
            const rowOpacity = toggleable
              ? (sessionOff ? 0.72 : 1)
              : (normalSkip ? (editable ? 0.56 : 0.62) : 1);

            return (
              <View
                key={`${entry.kind}:${entry.id}`}
                style={{
                  paddingVertical: compact ? 10 : 8,
                  borderTopWidth: index === 0 ? 0 : 1,
                  borderTopColor: colors.border,
                  gap: 3,
                  opacity: rowOpacity,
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
                  {toggleable ? (
                    <EntryToggle
                      theme={theme}
                      checked={!sessionOff}
                      disabled={locked}
                      compact={compact}
                      switchId={`session-mcp-switch-${entry.id}`}
                      accessibilityLabel={t("sessionSwitchA11y", { name: entry.name })}
                      onToggle={() => onToggleEntry?.(entry.id, sessionOff)}
                    />
                  ) : (
                    <Text style={{ color: statusColor, fontSize: 12, fontWeight: abnormal ? "600" : "500", flexShrink: 0 }}>
                      {statusLabel}
                    </Text>
                  )}
                </View>
                {pendingToggleOn ? (
                  <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
                    {t("sessionLoading")}
                  </Text>
                ) : skipped && entry.reason ? (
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
