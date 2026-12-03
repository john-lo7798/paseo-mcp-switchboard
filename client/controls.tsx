import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { TextInput } from "@getpaseo/plugin/client/ui";
import type { ReactNode } from "react";
import { Pressable, Text, View } from "react-native";

export type Theme = PluginSurfaceProps["theme"];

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
