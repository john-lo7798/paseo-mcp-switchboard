import { useTranslation } from "@getpaseo/plugin/client";
import { Icon, Modal, SettingsCard, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { isOAuthEntry, type ServerEntry } from "../shared/switchboard.ts";
import { ActionButton, type Theme } from "./controls";
import { messages } from "./messages";
import { OAuthBadge, type OAuthStatusEntry, useOAuthEntryActions } from "./oauth-panel";
import { ProbeDetails, ProbeInlineStatus, useProbe } from "./probe-control";

function serverEndpoint({ config }: ServerEntry) {
  if (config.type === "stdio") return config.command;
  return config.url.replace(/[?#].*$/, "").replace(/(\/\/)[^/@]+@/, "$1");
}

function serverInitials(name: string) {
  const parts = name.split(/[-_]+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  const uppercase = name.match(/[A-Z]/g);
  if (uppercase && uppercase.length >= 2) return (uppercase[0] + uppercase[1]).toUpperCase();
  return name.slice(0, 2).toUpperCase();
}

function ServerAvatar({ theme, entry, oauthState }: {
  theme: Theme;
  entry: ServerEntry;
  oauthState?: OAuthStatusEntry["state"];
}) {
  const { colors } = theme;
  const accentColor = !entry.enabled ? colors.foregroundMuted
    : oauthState === "needsRelogin" ? colors.statusWarning
    : oauthState === "error" ? colors.statusDanger
    : oauthState === "connected" ? colors.statusSuccess
    : colors.foreground;
  const borderColor = !entry.enabled ? colors.border
    : oauthState === "needsRelogin" ? colors.statusWarning
    : oauthState === "error" ? colors.statusDanger
    : oauthState === "connected" ? colors.statusSuccess
    : colors.border;
  return (
    <View
      style={{
        width: 32,
        height: 32,
        borderRadius: 8,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: entry.enabled ? colors.surface2 : colors.surface0,
        borderWidth: 1,
        borderColor,
        flexShrink: 0,
      }}
    >
      {entry.config.type === "stdio" ? (
        <Icon name="Terminal" size={15} color={accentColor} />
      ) : (
        <Text style={{ color: accentColor, fontSize: 12, fontWeight: "700" }}>
          {serverInitials(entry.name)}
        </Text>
      )}
    </View>
  );
}

function MenuRow({
  theme,
  icon,
  label,
  accessibilityLabel,
  tone = "default",
  bordered = false,
  disabled = false,
  onPress,
}: {
  theme: Theme;
  icon: string;
  label: string;
  accessibilityLabel?: string;
  tone?: "default" | "danger" | "muted";
  bordered?: boolean;
  disabled?: boolean;
  onPress: () => void;
}) {
  const { colors } = theme;
  const color = tone === "danger" ? colors.statusDanger
    : tone === "muted" ? colors.foregroundMuted : colors.foreground;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({
        width: "100%",
        minHeight: 48,
        paddingHorizontal: 14,
        paddingVertical: 12,
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
        backgroundColor: pressed ? colors.surface2 : "transparent",
        borderTopWidth: bordered ? 1 : 0,
        borderTopColor: colors.border,
        opacity: disabled ? 0.5 : 1,
      })}
    >
      <Icon name={icon} size={16} color={color} />
      <Text style={{ color, fontSize: 15, fontWeight: "500", flex: 1 }}>{label}</Text>
    </Pressable>
  );
}

export function ServerCard({
  theme,
  entry,
  width,
  revision,
  busy,
  hostLabel,
  compact,
  oauthEntry,
  oauthLoading,
  oauthDisabled,
  refreshOAuth,
  onToggle,
  onEdit,
  onExport,
  onDelete,
}: {
  theme: Theme;
  entry: ServerEntry;
  width: number | "100%";
  revision?: string;
  busy: boolean;
  hostLabel: string;
  compact: boolean;
  oauthEntry?: OAuthStatusEntry;
  oauthLoading: boolean;
  oauthDisabled: boolean;
  refreshOAuth: () => void;
  onToggle: (enabled: boolean) => void;
  onEdit: () => void;
  onExport: () => void;
  onDelete: () => void;
}) {
  const { t } = useTranslation(messages);
  const [menuOpen, setMenuOpen] = useState(false);
  const { colors } = theme;
  const managed = isOAuthEntry(entry);
  const dimmed = entry.enabled ? 1 : 0.55;
  const oauth = useOAuthEntryActions({
    theme,
    status: oauthEntry,
    disabled: oauthDisabled,
    refresh: refreshOAuth,
  });
  const probe = useProbe({ entry, revision, busy, hostLabel, compact, theme });

  return (
    <View testID="server-card" style={{ width, minWidth: 0 }}>
      <SettingsCard>
        <View style={{ flexDirection: "row", alignItems: "center", paddingLeft: 14 }}>
          <View style={{ opacity: dimmed }}>
            <ServerAvatar theme={theme} entry={entry} oauthState={oauthEntry?.state} />
          </View>
          <View style={{ flex: 1, minWidth: 0 }}>
            <SettingsSwitch
              label={entry.name}
              hint={entry.config.type.toUpperCase()}
              value={entry.enabled}
              disabled={busy}
              onValueChange={onToggle}
            />
          </View>
        </View>

        <View style={{ paddingHorizontal: 14, paddingBottom: 12, gap: 10 }}>
          <View
            style={{
              backgroundColor: colors.surface0,
              borderColor: colors.border,
              borderWidth: 1,
              borderRadius: 7,
              paddingHorizontal: 9,
              paddingVertical: 6,
              opacity: dimmed,
            }}
          >
            <Text
              numberOfLines={1}
              ellipsizeMode="tail"
              style={{ color: colors.foregroundMuted, fontSize: 12, fontFamily: "monospace" }}
            >
              {serverEndpoint(entry)}
            </Text>
          </View>

          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
              minHeight: 24,
              opacity: dimmed,
            }}
          >
            <OAuthBadge theme={theme} managed={managed} status={oauthEntry} loading={oauthLoading} />
            <ProbeInlineStatus result={probe.result} running={probe.running} theme={theme} />
          </View>

          {oauth.pendingPanel}

          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
              borderTopWidth: 1,
              borderTopColor: colors.border,
              paddingTop: 10,
            }}
          >
            <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
              {oauth.primaryAction}
              {probe.running ? (
                <ActionButton theme={theme} size="compact" label={t("cancel")} onPress={probe.cancel} />
              ) : (
                <ActionButton
                  theme={theme}
                  size="compact"
                  icon="Play"
                  label={t("probeTest")}
                  accessibilityLabel={t("probeNamed", { name: entry.name })}
                  disabled={!probe.canStart}
                  onPress={probe.trigger}
                />
              )}
              <ActionButton
                theme={theme}
                size="compact"
                variant="ghost"
                icon="Pencil"
                label={t("edit")}
                accessibilityLabel={t("editNamed", { name: entry.name })}
                disabled={busy}
                onPress={onEdit}
              />
            </View>
            <ActionButton
              theme={theme}
              size="compact"
              variant="ghost"
              icon="Ellipsis"
              iconOnly
              accessibilityLabel={t("moreActionsNamed", { name: entry.name })}
              disabled={busy}
              onPress={() => setMenuOpen(true)}
            />
          </View>

          <ProbeDetails result={probe.result} theme={theme} />
        </View>
      </SettingsCard>

      <Modal title={entry.name} open={menuOpen} onOpenChange={(open) => { if (!open) setMenuOpen(false); }}>
        <Modal.Content>
          <View
            style={{
              backgroundColor: colors.surface1,
              borderColor: colors.border,
              borderWidth: 1,
              borderRadius: 10,
              overflow: "hidden",
            }}
          >
            {oauth.canDisconnect ? (
              <MenuRow
                theme={theme}
                icon="Unplug"
                label={t("oauthDisconnect")}
                disabled={busy || oauth.locked}
                onPress={() => {
                  setMenuOpen(false);
                  oauth.requestDisconnect();
                }}
              />
            ) : null}
            <MenuRow
              theme={theme}
              icon="Download"
              label={t("exportAction")}
              accessibilityLabel={t("exportNamed", { name: entry.name })}
              bordered={oauth.canDisconnect}
              disabled={busy}
              onPress={() => {
                setMenuOpen(false);
                onExport();
              }}
            />
            <MenuRow
              theme={theme}
              icon="Trash2"
              label={t("remove")}
              accessibilityLabel={t("removeNamed", { name: entry.name })}
              tone="danger"
              bordered
              disabled={busy}
              onPress={() => {
                setMenuOpen(false);
                onDelete();
              }}
            />
            <MenuRow
              theme={theme}
              icon="X"
              label={t("cancel")}
              tone="muted"
              bordered
              onPress={() => setMenuOpen(false)}
            />
          </View>
        </Modal.Content>
      </Modal>

      {oauth.disconnectModal}
      {probe.overlay}
    </View>
  );
}
