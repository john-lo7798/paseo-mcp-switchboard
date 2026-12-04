import { useTranslation } from "@getpaseo/plugin/client";
import { Icon, Modal } from "@getpaseo/plugin/client/ui";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import type { SessionMcpEntry, SessionNativeMcp } from "../shared/session-mcp-contracts.ts";
import { ActionButton, Callout, type Theme } from "./controls";
import { messages } from "./messages";
import { NativeMcpList, PluginInjectedList } from "./session-mcp-lists";
import type { DisplayMode } from "./use-session-mcp";

export function SessionMcpPopover({
  theme,
  compact,
  open,
  mode,
  subtitle,
  isInitialLoading,
  error,
  banner,
  entries,
  injectedCount,
  skippedCount,
  settingsUnavailable,
  native,
  onClose,
  onRetry,
  onOpenSettings,
}: {
  theme: Theme;
  compact: boolean;
  open: boolean;
  mode: DisplayMode;
  subtitle: string;
  isInitialLoading: boolean;
  error: boolean;
  banner: { tone: "neutral" | "warning" | "danger"; text: string; alert?: boolean } | null;
  entries: readonly SessionMcpEntry[];
  injectedCount: number;
  skippedCount: number;
  settingsUnavailable: boolean;
  native: SessionNativeMcp;
  onClose: () => void;
  onRetry: () => void;
  onOpenSettings: () => void;
}) {
  const { t } = useTranslation(messages);
  const { colors } = theme;

  return (
    <Modal
      title={t("title")}
      icon={<Icon name="Cable" size={16} color={colors.foregroundMuted} />}
      open={open}
      onOpenChange={(next) => { if (!next) onClose(); }}
    >
      <Modal.Content contentContainerStyle={{ gap: 12, paddingHorizontal: 16, paddingVertical: 14 }}>
        <Text
          numberOfLines={1}
          ellipsizeMode="tail"
          style={{ color: colors.foregroundMuted, fontSize: 12 }}
        >
          {subtitle}
        </Text>

        {isInitialLoading ? (
          <View
            accessibilityLiveRegion="polite"
            style={{ flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 10, paddingVertical: 24 }}
          >
            <ActivityIndicator size="small" color={colors.foregroundMuted} />
            <Text style={{ color: colors.foregroundMuted, fontSize: 13 }}>{t("sessionLoading")}</Text>
          </View>
        ) : error ? (
          <View accessibilityLiveRegion="polite" style={{ gap: 10 }}>
            <Callout theme={theme} tone="danger" surface="surface2" alert>
              <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 7 }}>
                <Icon name="TriangleAlert" size={14} color={colors.statusDanger} />
                <Text style={{ color: colors.statusDanger, fontSize: 12.5, flex: 1 }}>
                  {t("sessionLoadError")}
                </Text>
              </View>
              <ActionButton
                theme={theme}
                size="compact"
                icon="RotateCw"
                label={t("sessionRetry")}
                onPress={onRetry}
              />
            </Callout>
          </View>
        ) : (
          <>
            {banner ? (
              <Callout theme={theme} tone={banner.tone} surface="surface2" alert={banner.alert}>
                <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 7 }}>
                  <Icon
                    name={banner.tone === "neutral" ? "Info" : "TriangleAlert"}
                    size={14}
                    color={
                      banner.tone === "danger"
                        ? colors.statusDanger
                        : banner.tone === "warning"
                          ? colors.statusWarning
                          : colors.foregroundMuted
                    }
                  />
                  <Text
                    style={{
                      color: banner.tone === "danger"
                        ? colors.statusDanger
                        : banner.tone === "warning"
                          ? colors.foreground
                          : colors.foregroundMuted,
                      fontSize: 12,
                      flex: 1,
                    }}
                  >
                    {banner.text}
                  </Text>
                </View>
              </Callout>
            ) : null}

            <PluginInjectedList
              theme={theme}
              compact={compact}
              mode={mode}
              entries={entries}
              injectedCount={injectedCount}
              skippedCount={skippedCount}
              settingsUnavailable={settingsUnavailable}
            />

            <View style={{ height: 1, backgroundColor: colors.border }} />

            <NativeMcpList
              theme={theme}
              compact={compact}
              mode={mode}
              native={native}
            />

            <View
              style={{
                flexDirection: "row",
                alignItems: "flex-start",
                gap: 6,
                paddingTop: 8,
                borderTopWidth: 1,
                borderTopColor: colors.border,
              }}
            >
              <Icon name="Info" size={13} color={colors.foregroundMuted} />
              <Text style={{ color: colors.foregroundMuted, fontSize: 11.5, flex: 1 }}>
                {t("sessionScopeFootnote")}
              </Text>
            </View>
          </>
        )}

        <View style={{ borderTopWidth: 1, borderTopColor: colors.border, paddingTop: 4 }}>
          <Pressable
            testID="session-mcp-open-settings"
            accessibilityRole="button"
            accessibilityLabel={t("openSettings")}
            onPress={() => {
              onClose();
              onOpenSettings();
            }}
            style={({ pressed }) => ({
              minHeight: compact ? 46 : 40,
              paddingHorizontal: 4,
              paddingVertical: 8,
              borderRadius: 8,
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
              backgroundColor: pressed ? colors.surface2 : "transparent",
            })}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: 7, flex: 1, minWidth: 0 }}>
              <Icon name="Settings" size={14} color={colors.accent} />
              <Text style={{ color: colors.accent, fontSize: compact ? 13.5 : 12.5, fontWeight: "600" }}>
                {t("openSettings")}
              </Text>
            </View>
            <Icon name="ArrowUpRight" size={14} color={colors.foregroundMuted} />
          </Pressable>
        </View>
      </Modal.Content>
    </Modal>
  );
}
