import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { Icon, Modal, TextInput } from "@getpaseo/plugin/client/ui";
import type { ReactNode } from "react";
import { Pressable, Text, View } from "react-native";

export type Theme = PluginSurfaceProps["theme"];

export const GRID_GAP = 12;

export function gridColumns(width: number) {
  if (width >= 1200) return 3;
  if (width >= 720) return 2;
  return 1;
}

export function gridCardWidth(width: number, gap = GRID_GAP) {
  const columns = gridColumns(width);
  return columns === 1 ? ("100%" as const) : Math.floor((width - gap * (columns - 1)) / columns);
}

export function StatusBadge({ theme, label, tone = "neutral", dot = true }: {
  theme: Theme;
  label: string;
  tone?: "neutral" | "success" | "accent" | "warning" | "danger";
  dot?: boolean;
}) {
  const { colors } = theme;
  const color = tone === "success" ? colors.statusSuccess
    : tone === "accent" ? colors.accent
    : tone === "warning" ? colors.statusWarning
    : tone === "danger" ? colors.statusDanger : colors.foregroundMuted;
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
        backgroundColor: dot ? colors.surface1 : colors.surface2,
        borderWidth: 1,
        borderColor: colors.border,
      }}
    >
      {dot ? <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: color }} /> : null}
      <Text style={{ color, fontSize: 12, fontWeight: "600" }}>{label}</Text>
    </View>
  );
}

export function Callout({ theme, tone = "neutral", surface = "surface1", alert = false, children }: {
  theme: Theme;
  tone?: "neutral" | "warning" | "danger";
  surface?: "surface1" | "surface2";
  alert?: boolean;
  children: ReactNode;
}) {
  const { colors } = theme;
  const accent = tone === "danger" ? colors.statusDanger
    : tone === "warning" ? colors.statusWarning : colors.border;
  return (
    <View
      accessibilityRole={alert ? "alert" : undefined}
      style={{
        backgroundColor: colors[surface],
        borderLeftWidth: 3,
        borderLeftColor: accent,
        borderRadius: 6,
        paddingVertical: 8,
        paddingHorizontal: 10,
        gap: 4,
      }}
    >
      {children}
    </View>
  );
}

export function ActionButton({
  theme,
  label,
  accessibilityLabel,
  onPress,
  disabled,
  tone,
  size = "default",
  variant = "default",
  icon,
  iconOnly = false,
}: {
  theme: Theme;
  label?: string;
  accessibilityLabel?: string;
  onPress: () => void;
  disabled?: boolean;
  tone?: "primary" | "danger";
  size?: "default" | "compact";
  variant?: "default" | "ghost";
  icon?: string;
  iconOnly?: boolean;
}) {
  const { colors } = theme;
  const compact = size === "compact";
  const ghost = variant === "ghost" && tone !== "primary";
  const color = tone === "primary" ? colors.accentForeground
    : tone === "danger" ? colors.statusDanger
    : ghost ? colors.foregroundMuted : colors.foreground;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      disabled={disabled}
      hitSlop={compact ? 6 : undefined}
      onPress={onPress}
      style={({ pressed }) => ({
        alignSelf: "flex-start",
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: 5,
        minHeight: compact ? 32 : 44,
        minWidth: iconOnly ? (compact ? 32 : 44) : undefined,
        paddingHorizontal: iconOnly ? 0 : compact ? 10 : 12,
        borderRadius: compact ? 7 : 8,
        backgroundColor: tone === "primary" ? colors.accent : ghost ? "transparent" : colors.surface2,
        borderColor: colors.border,
        borderWidth: tone === "primary" ? 0 : ghost && !iconOnly ? 0 : 1,
        opacity: disabled ? 0.5 : pressed ? 0.75 : 1,
      })}
    >
      {icon ? <Icon name={icon} size={compact ? 13 : 14} color={color} /> : null}
      {!iconOnly && label ? <Text style={{ color, fontSize: compact ? 13 : 14, fontWeight: "600" }}>{label}</Text> : null}
    </Pressable>
  );
}

export function ConfirmModal({
  theme,
  title,
  open = true,
  body,
  bodyTone = "warning",
  error,
  confirmLabel,
  confirmAccessibilityLabel,
  confirmDisabled,
  cancelLabel,
  busy,
  onConfirm,
  onCancel,
}: {
  theme: Theme;
  title: string;
  open?: boolean;
  body: string;
  bodyTone?: "warning" | "none";
  error?: string;
  confirmLabel: string;
  confirmAccessibilityLabel?: string;
  confirmDisabled?: boolean;
  cancelLabel: string;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { colors } = theme;
  return (
    <Modal title={title} open={open} onOpenChange={(next) => { if (!next && !busy) onCancel(); }}>
      <Modal.Content>
        {bodyTone === "warning" ? (
          <Callout theme={theme} tone="warning">
            <Text style={{ color: colors.foreground }}>{body}</Text>
          </Callout>
        ) : (
          <Text style={{ color: colors.foreground }}>{body}</Text>
        )}
        {error ? <Text accessibilityRole="alert" style={{ color: colors.statusDanger }}>{error}</Text> : null}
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
            label={confirmLabel}
            accessibilityLabel={confirmAccessibilityLabel}
            tone="danger"
            disabled={busy || confirmDisabled}
            onPress={onConfirm}
          />
          <ActionButton theme={theme} label={cancelLabel} disabled={busy} onPress={onCancel} />
        </View>
      </Modal.Content>
    </Modal>
  );
}

export function Field({ theme, label, hint, placeholder, value, onChangeText, multiline = false, disabled, secureTextEntry }: {
  theme: Theme;
  label: string;
  hint?: string;
  placeholder?: string;
  value: string;
  onChangeText: (value: string) => void;
  multiline?: boolean;
  disabled?: boolean;
  secureTextEntry?: boolean;
}) {
  const { colors } = theme;
  return (
    <View style={{ gap: 4 }}>
      <Text style={{ color: colors.foreground, fontWeight: "600" }}>{label}</Text>
      {hint ? <Text style={{ color: colors.foregroundMuted }}>{hint}</Text> : null}
      <TextInput
        accessibilityLabel={label}
        autoCapitalize="none"
        autoCorrect={false}
        editable={!disabled}
        multiline={multiline}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={colors.foregroundMuted}
        secureTextEntry={secureTextEntry}
        spellCheck={false}
        style={{
          color: colors.foreground,
          backgroundColor: colors.surface1,
          borderColor: colors.border,
          borderWidth: 1,
          borderRadius: 8,
          minHeight: multiline ? 96 : 44,
          padding: 10,
          textAlignVertical: multiline ? "top" : "center",
        }}
        value={value}
      />
    </View>
  );
}
