import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { TextInput } from "@getpaseo/plugin/client/ui";
import type { ReactNode } from "react";
import { Pressable, Text, View } from "react-native";

export type Theme = PluginSurfaceProps["theme"];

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

export function ActionButton({ theme, label, accessibilityLabel, onPress, disabled, tone }: {
  theme: Theme;
  label: string;
  accessibilityLabel?: string;
  onPress: () => void;
  disabled?: boolean;
  tone?: "primary" | "danger";
}) {
  const { colors } = theme;
  const color = tone === "primary" ? colors.accentForeground
    : tone === "danger" ? colors.statusDanger : colors.foreground;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({
        alignSelf: "flex-start",
        justifyContent: "center",
        minHeight: 44,
        paddingHorizontal: 12,
        borderRadius: 8,
        backgroundColor: tone === "primary" ? colors.accent : colors.surface2,
        borderColor: colors.border,
        borderWidth: tone === "primary" ? 0 : 1,
        opacity: disabled ? 0.5 : pressed ? 0.75 : 1,
      })}
    >
      <Text style={{ color, fontWeight: "600" }}>{label}</Text>
    </Pressable>
  );
}

export function Field({ theme, label, hint, placeholder, value, onChangeText, multiline = false, disabled }: {
  theme: Theme;
  label: string;
  hint?: string;
  placeholder?: string;
  value: string;
  onChangeText: (value: string) => void;
  multiline?: boolean;
  disabled?: boolean;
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
