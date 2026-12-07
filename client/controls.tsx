import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { Icon, Modal, TextInput } from "@getpaseo/plugin/client/ui";
import { type ComponentPropsWithoutRef, type ReactNode, useState } from "react";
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

export function UncontrolledTextInput({ defaultValue, ...props }: Omit<ComponentPropsWithoutRef<typeof TextInput>, "value">) {
  // React Native passes defaultValue to the native view as text, so keep it fixed while typing.
  const [initialValue] = useState(defaultValue);
  return <TextInput {...props} defaultValue={initialValue} />;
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
      <UncontrolledTextInput
        accessibilityLabel={label}
        autoCapitalize="none"
        autoCorrect={false}
        defaultValue={value}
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
      />
    </View>
  );
}

export function EntryToggle({
  theme,
  checked,
  disabled,
  compact,
  switchId,
  accessibilityLabel,
  onToggle,
}: {
  theme: Theme;
  checked: boolean;
  disabled: boolean;
  compact: boolean;
  switchId: string;
  accessibilityLabel: string;
  onToggle: () => void;
}) {
  const { colors } = theme;
  return (
    <Pressable
      testID={switchId}
      accessibilityRole="switch"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ checked, disabled }}
      disabled={disabled}
      hitSlop={compact ? 8 : 6}
      onPress={onToggle}
      style={({ pressed }) => ({
        width: 38,
        height: 22,
        borderRadius: 11,
        padding: 2,
        backgroundColor: checked ? colors.accent : colors.surface2,
        borderWidth: 1,
        borderColor: checked ? colors.accent : colors.border,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: checked ? "flex-end" : "flex-start",
        flexShrink: 0,
        opacity: disabled ? 0.45 : pressed ? 0.8 : 1,
      })}
    >
      <View
        style={{
          width: 16,
          height: 16,
          borderRadius: 8,
          backgroundColor: colors.accentForeground,
        }}
      />
    </Pressable>
  );
}

export function SearchInput({
  theme,
  compact,
  testID,
  value,
  placeholder,
  accessibilityLabel,
  clearLabel,
  disabled = false,
  onChangeText,
}: {
  theme: Theme;
  compact: boolean;
  testID: string;
  value: string;
  placeholder: string;
  accessibilityLabel: string;
  clearLabel: string;
  disabled?: boolean;
  onChangeText: (value: string) => void;
}) {
  const { colors } = theme;
  const [focused, setFocused] = useState(false);
  const [inputKey, setInputKey] = useState(0);
  return (
    <View
      testID={`${testID}-container`}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        backgroundColor: colors.surface1,
        borderColor: focused && !disabled ? colors.accent : colors.border,
        borderWidth: 1,
        borderRadius: 7,
        minHeight: compact ? 36 : 32,
        paddingHorizontal: 8,
      }}
    >
      <Icon name="Search" size={13} color={colors.foregroundMuted} />
      <UncontrolledTextInput
        key={inputKey}
        testID={testID}
        accessibilityLabel={accessibilityLabel}
        autoFocus={focused}
        autoCapitalize="none"
        autoCorrect={false}
        defaultValue={value}
        editable={!disabled}
        placeholder={placeholder}
        placeholderTextColor={colors.foregroundMuted}
        spellCheck={false}
        onChangeText={onChangeText}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        style={{
          flex: 1,
          minWidth: 0,
          color: colors.foreground,
          fontSize: 12.5,
          paddingVertical: 4,
          outlineWidth: 0,
          outlineColor: "transparent",
        }}
      />
      {value.length > 0 && !disabled ? (
        <Pressable
          testID={`${testID}-clear`}
          accessibilityRole="button"
          accessibilityLabel={clearLabel}
          hitSlop={6}
          onPress={() => {
            onChangeText("");
            setInputKey((key) => key + 1);
          }}
          style={({ pressed }) => ({
            padding: 2,
            opacity: pressed ? 0.6 : 1,
          })}
        >
          <Icon name="X" size={13} color={colors.foregroundMuted} />
        </Pressable>
      ) : null}
    </View>
  );
}
