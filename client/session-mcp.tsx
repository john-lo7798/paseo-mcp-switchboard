import { type PluginComposerItemProps, useTranslation } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useCallback, useState } from "react";
import { type LayoutChangeEvent, Pressable, Text, View } from "react-native";
import { messages } from "./messages";
import { isAbnormalSkip, sortSessionMcpEntries } from "./session-mcp-lists";
import { SessionMcpPopover } from "./session-mcp-popover";
import { type DisplayMode, useSessionMcp } from "./use-session-mcp";

const EMPTY_NATIVE = { entries: [], unreadable: [] };
// SDK 0.18.2 没有把 surface（toolbar / sheet）暴露给 composer item，所以先按容器宽度判断；
// 以后 SDK 直接提供 surface 时，替换掉这段宽度判断。
const SHEET_WIDTH_THRESHOLD = 200;

export function SessionMcpComposerItem({
  theme,
  host,
  layout,
  onOpenSettings,
}: PluginComposerItemProps & { onOpenSettings: () => void }) {
  const { t } = useTranslation(messages);
  const { data, loading, error, refresh, provider, isRunningSession } = useSessionMcp({ hostId: host.id });

  const [open, setOpen] = useState(false);
  const [measuredWidth, setMeasuredWidth] = useState<number | null>(null);

  const closeModal = useCallback(() => {
    setOpen(false);
  }, []);

  const handlePress = () => {
    if (open) {
      setOpen(false);
      return;
    }
    setOpen(true);
    refresh();
  };

  const handleLayout = (event: LayoutChangeEvent) => {
    const next = Math.floor(event.nativeEvent.layout.width);
    if (next > 0 && next !== measuredWidth) setMeasuredWidth(next);
  };

  const inSheet = layout.compact || (measuredWidth !== null && measuredWidth >= SHEET_WIDTH_THRESHOLD);
  const { colors } = theme;
  const isInitialLoading = !data && loading && !error;
  const record = data?.record ?? null;
  const preview = data?.preview ?? null;
  const activeSnapshot = record ?? preview;
  const effectiveProvider = record?.provider ?? preview?.provider ?? provider;
  const mode: DisplayMode = record !== null
    ? "exact"
    : preview !== null
      ? (isRunningSession ? "estimated" : "draft")
      : "unknownProvider";

  const entries = activeSnapshot ? sortSessionMcpEntries(activeSnapshot.entries) : [];
  const injectedCount = entries.filter((entry) => entry.status === "injected").length;
  const skippedCount = entries.length - injectedCount;
  const abnormalSkipCount = entries.filter(isAbnormalSkip).length;
  const settingsUnavailable = activeSnapshot?.reason === "settingsUnavailable";
  const providerDisabled = activeSnapshot?.reason === "providerDisabled";
  const changedSinceOpen = mode === "exact" && Boolean(data?.changedSinceOpen);
  const showWarningDot = !error && !isInitialLoading && !settingsUnavailable && (abnormalSkipCount > 0 || changedSinceOpen);
  const showDangerDot = error || (!isInitialLoading && settingsUnavailable);

  let chipCountText = "";
  let sheetStatusText = t("sessionSheetLoading");
  let chipA11yLabel = t("composerChipA11yLoading");
  if (error) {
    chipCountText = "!";
    sheetStatusText = "!";
    chipA11yLabel = t("composerChipA11yError");
  } else if (isInitialLoading) {
    chipCountText = "···";
    sheetStatusText = t("sessionSheetLoading");
    chipA11yLabel = t("composerChipA11yLoading");
  } else if (settingsUnavailable) {
    chipCountText = "0";
    sheetStatusText = t("sessionSheetUnavailable");
    chipA11yLabel = t("composerChipA11yError");
  } else if (providerDisabled) {
    chipCountText = "0";
    sheetStatusText = t("sessionSheetProviderOff");
    chipA11yLabel = t("composerChipA11yProviderOff", { provider: effectiveProvider ?? "" });
  } else if (mode === "unknownProvider") {
    chipCountText = "";
    sheetStatusText = t("sessionSheetUnknownProvider");
    chipA11yLabel = t("composerChipA11yUnknownProvider");
  } else if (mode === "estimated") {
    chipCountText = `~${injectedCount}`;
    sheetStatusText = t("sessionSheetEstimated", { count: injectedCount });
    chipA11yLabel = t("composerChipA11yEstimated", { count: injectedCount });
  } else if (mode === "draft") {
    chipCountText = String(injectedCount);
    sheetStatusText = t("sessionCountWillInject", { count: injectedCount });
    chipA11yLabel = t("composerChipA11yDraft", { count: injectedCount });
  } else {
    chipCountText = String(injectedCount);
    sheetStatusText = t("sessionCountInjected", { count: injectedCount });
    chipA11yLabel = changedSinceOpen
      ? t("composerChipA11yDrift", { count: injectedCount })
      : skippedCount > 0
        ? t("composerChipA11ySkipped", { count: injectedCount, skipped: skippedCount })
        : t("composerChipA11yExact", { count: injectedCount });
  }

  const chipTextColor = error
    ? colors.statusDanger
    : open || showWarningDot
      ? colors.foreground
      : colors.foregroundMuted;

  const sheetValueColor = error
    ? colors.statusDanger
    : showWarningDot
      ? colors.foreground
      : colors.foregroundMuted;

  const subtitle = providerDisabled && effectiveProvider
    ? t("sessionSubtitleProviderOff", { provider: effectiveProvider })
    : mode === "unknownProvider" || !effectiveProvider
      ? t("sessionSubtitleUnknownProvider")
      : mode === "exact"
        ? t("sessionSubtitleExact", { provider: effectiveProvider })
        : mode === "estimated"
          ? t("sessionSubtitleEstimated", { provider: effectiveProvider })
          : t("sessionSubtitleDraft", { provider: effectiveProvider });

  let banner: { tone: "neutral" | "warning" | "danger"; text: string; alert?: boolean } | null = null;
  if (!error && !isInitialLoading) {
    if (settingsUnavailable) {
      banner = { tone: "danger", text: t("sessionBannerSettingsError"), alert: true };
    } else if (changedSinceOpen) {
      banner = { tone: "warning", text: t("sessionBannerDrift"), alert: true };
    } else if (providerDisabled && effectiveProvider) {
      banner = { tone: "warning", text: t("sessionBannerProviderOff", { provider: effectiveProvider }) };
    } else if (mode === "estimated") {
      banner = { tone: "neutral", text: t("sessionBannerEstimated") };
    } else if (mode === "draft") {
      banner = { tone: "neutral", text: t("sessionBannerDraft") };
    } else if (mode === "unknownProvider") {
      banner = { tone: "neutral", text: t("sessionBannerUnknownProvider") };
    }
  }

  const statusDot = showDangerDot ? (
    <View
      testID="session-mcp-chip-dot-danger"
      style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: colors.statusDanger }}
    />
  ) : showWarningDot ? (
    <View
      testID="session-mcp-chip-dot-warning"
      style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: colors.statusWarning }}
    />
  ) : null;

  return (
    <View testID="session-mcp-trigger-wrap" onLayout={handleLayout}>
      {inSheet ? (
        <Pressable
          testID="session-mcp-sheet-row"
          accessibilityRole="button"
          accessibilityLabel={chipA11yLabel}
          accessibilityState={{ expanded: open }}
          onPress={handlePress}
          style={({ pressed }) => ({
            width: "100%",
            minHeight: 46,
            paddingHorizontal: 14,
            paddingVertical: 11,
            borderRadius: 12,
            backgroundColor: pressed ? colors.surface2 : colors.surface1,
            borderWidth: 1,
            borderColor: colors.border,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 10,
          })}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 10, flex: 1, minWidth: 0 }}>
            <Icon name="Cable" size={16} color={colors.foregroundMuted} />
            <Text
              numberOfLines={1}
              ellipsizeMode="tail"
              style={{ color: colors.foreground, fontSize: 14, fontWeight: "500", flexShrink: 1 }}
            >
              {t("title")}
            </Text>
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
            {statusDot}
            <Text style={{ color: sheetValueColor, fontSize: 13.5, fontWeight: error ? "600" : "400" }}>
              {sheetStatusText}
            </Text>
            <Icon name="ChevronRight" size={15} color={colors.foregroundMuted} />
          </View>
        </Pressable>
      ) : (
        <Pressable
          testID="session-mcp-chip"
          accessibilityRole="button"
          accessibilityLabel={chipA11yLabel}
          accessibilityState={{ expanded: open }}
          hitSlop={6}
          onPress={handlePress}
          style={({ pressed }) => ({
            flexDirection: "row",
            alignItems: "center",
            gap: 5,
            height: 28,
            paddingHorizontal: 8,
            borderRadius: 6,
            backgroundColor: open || pressed ? colors.surface2 : "transparent",
            borderWidth: open ? 1 : 0,
            borderColor: colors.border,
            opacity: providerDisabled && !open ? 0.65 : 1,
          })}
        >
          <Icon name="Cable" size={14} color={chipTextColor} />
          <Text style={{ color: chipTextColor, fontSize: 12.5, fontWeight: "500" }}>
            {t("composerChipLabel")}
          </Text>
          {chipCountText ? (
            <Text style={{ color: chipTextColor, fontSize: 12.5, fontWeight: "500" }}>
              {chipCountText}
            </Text>
          ) : null}
          {statusDot}
        </Pressable>
      )}

      <SessionMcpPopover
        theme={theme}
        compact={layout.compact}
        open={open}
        mode={mode}
        subtitle={subtitle}
        isInitialLoading={isInitialLoading}
        error={error}
        banner={banner}
        entries={entries}
        injectedCount={injectedCount}
        skippedCount={skippedCount}
        settingsUnavailable={settingsUnavailable}
        native={data?.native ?? EMPTY_NATIVE}
        onClose={closeModal}
        onRetry={refresh}
        onOpenSettings={onOpenSettings}
      />
    </View>
  );
}
