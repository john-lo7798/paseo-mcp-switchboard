import { useTranslation } from "@getpaseo/plugin/client";
import { Icon, Modal, ScrollView, SettingsCard, SettingsSection } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Platform, Pressable, Text, useWindowDimensions, View } from "react-native";
import type { SwitchboardValues } from "../shared/switchboard.ts";
import { ActionButton, Callout, EntryToggle, Field, type Theme } from "./controls";
import { messages } from "./messages";
import { describeProfileTargets } from "./profiles";

export function ProvidersSection({
  theme,
  compact,
  values,
  knownProviders,
  busy,
  onToggleProvider,
  onRemoveCustomProvider,
  onAddCustomProvider,
  onSetProviderDefault,
}: {
  theme: Theme;
  compact: boolean;
  values: SwitchboardValues;
  knownProviders: ReadonlySet<string>;
  busy: boolean;
  onToggleProvider: (provider: string, enabled: boolean) => Promise<boolean>;
  onRemoveCustomProvider: (provider: string) => Promise<boolean>;
  onAddCustomProvider: (provider: string) => Promise<boolean>;
  onSetProviderDefault: (provider: string, profileId: string | undefined) => Promise<boolean>;
}) {
  const { t } = useTranslation(messages);
  const { colors } = theme;
  const { height } = useWindowDimensions();
  const [picker, setPicker] = useState<string | null>(null);
  const [customId, setCustomId] = useState<string | null>(null);
  const { providers, profiles, providerProfileDefaults: defaults } = values;
  const rows = new Set([...knownProviders, ...(values.customProviders ?? []), ...providers, ...Object.keys(defaults)]);
  const currentId = (provider: string) => Object.hasOwn(defaults, provider) ? defaults[provider] : undefined;
  const pickerId = picker === null ? undefined : currentId(picker);
  const pickerBroken = pickerId !== undefined && !profiles.some(({ id }) => id === pickerId);
  const requestedProvider = customId?.trim();
  const row = { flexDirection: "row" as const, alignItems: "center" as const, gap: 8 };

  function selectProfile(profileId: string | undefined) {
    if (!picker || busy) return;
    setPicker(null);
    if (rows.has(picker) && profileId !== pickerId) void onSetProviderDefault(picker, profileId);
  }

  function addProvider() {
    if (busy || !requestedProvider || rows.has(requestedProvider)) return;
    void onAddCustomProvider(requestedProvider).then((ok) => {
      if (ok) setCustomId(null);
    });
  }

  return (
    <SettingsSection title={t("providers")}>
      <Text style={{ color: colors.foregroundMuted, fontSize: 12.5 }}>{t("providerHint")}</Text>
      {providers.length === 0 ? (
        <View testID="provider-section-warning">
          <Callout theme={theme} tone="warning" alert>
            <View style={row}>
              <Icon name="TriangleAlert" size={15} color={colors.statusWarning} />
              <Text style={{ color: colors.statusWarning, fontWeight: "600", flex: 1 }}>{t("noProvidersWarning")}</Text>
            </View>
          </Callout>
        </View>
      ) : null}
      <SettingsCard>
        {Array.from(rows, (provider, index) => {
          const enabled = providers.includes(provider);
          const custom = !knownProviders.has(provider);
          const defaultId = currentId(provider);
          const profile = profiles.find(({ id }) => id === defaultId);
          const broken = defaultId !== undefined && profile === undefined;
          const inactive = !enabled && !broken;
          const disabled = busy || inactive;
          const label = broken ? t("providerDefaultDeleted")
            : profile?.name ?? t(enabled ? "providerDefaultNone" : "providerInjectionOff");
          const showSelect = (profiles.length > 0 || broken) && (!compact || enabled || defaultId !== undefined);
          const hint = broken ? t("providerDefaultDeletedHint")
            : !enabled && profile ? t("providerDefaultInactiveHint")
            : !enabled && compact && profiles.length > 0 ? t("providerInjectionOff") : null;
          const select = showSelect ? (
            <Pressable
              testID={`provider-default-${provider}`}
              accessibilityRole="button"
              accessibilityLabel={t("providerDefaultSelectA11y", { provider, current: label })}
              accessibilityState={{ disabled }}
              disabled={disabled}
              onPress={() => { if (!disabled) setPicker(provider); }}
              style={({ pressed }) => ({
                ...row,
                paddingHorizontal: 10,
                width: compact ? "100%" : 184,
                minHeight: compact ? 38 : 34,
                flexShrink: 0,
                borderWidth: 1,
                borderColor: broken ? colors.statusWarning : colors.border,
                borderRadius: 7,
                backgroundColor: colors.surface2,
                opacity: disabled ? profile ? 0.5 : 0.45 : pressed ? 0.78 : 1,
              })}
            >
              {broken ? <Icon name="TriangleAlert" size={13} color={colors.statusWarning} />
                : profile ? <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: colors.accent }} /> : null}
              <Text numberOfLines={1} ellipsizeMode="tail" style={{
                flex: 1,
                color: broken ? colors.statusWarning : profile ? colors.foreground : colors.foregroundMuted,
                fontSize: 13,
                fontWeight: broken || profile ? "600" : "500",
              }}>
                {label}
              </Text>
              {!inactive ? <Icon name="ChevronDown" size={14} color={broken ? colors.statusWarning : colors.foregroundMuted} /> : null}
            </Pressable>
          ) : null;
          const hintLine = hint ? (
            <View style={{ ...row, alignItems: "flex-start", gap: 5 }}>
              {broken || profile
                ? <Icon name={broken ? "TriangleAlert" : "Info"} size={12} color={broken ? colors.statusWarning : colors.foregroundMuted} />
                : null}
              <Text style={{ flex: 1, color: broken ? colors.statusWarning : colors.foregroundMuted, fontSize: 12 }}>
                {hint}
              </Text>
            </View>
          ) : null;
          const remove = custom ? (
            <ActionButton theme={theme} size="compact" variant="ghost" tone="danger"
              label={t("remove")} accessibilityLabel={t("removeNamed", { name: provider })}
              disabled={busy} onPress={() => { void onRemoveCustomProvider(provider); }} />
          ) : null;
          return (
            <View
              key={provider}
              testID={`provider-row-${provider}`}
              style={{
                paddingHorizontal: 14,
                paddingVertical: compact ? 12 : 11,
                borderTopWidth: index === 0 ? 0 : 1,
                borderTopColor: colors.border,
                gap: 8,
              }}
            >
              <View style={{ ...row, gap: 12, justifyContent: "space-between" }}>
                <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
                  <View style={{ ...row, gap: 6 }}>
                    <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: enabled ? colors.statusSuccess : colors.border }} />
                    <Text numberOfLines={1} ellipsizeMode="tail" style={{
                      color: enabled ? colors.foreground : colors.foregroundMuted,
                      fontSize: 13.5,
                      fontFamily: "monospace",
                      fontWeight: "600",
                      flexShrink: 1,
                    }}>
                      {provider}
                    </Text>
                    {custom ? (
                      <Text style={{
                        color: colors.foregroundMuted, backgroundColor: colors.surface2,
                        borderRadius: 4, paddingHorizontal: 5, paddingVertical: 2, fontSize: 11,
                      }}>
                        {t("providerCustomBadge")}
                      </Text>
                    ) : null}
                    {!compact ? remove : null}
                  </View>
                  {!compact ? hintLine : null}
                </View>
                {!compact ? select : null}
                {compact ? remove : null}
                <EntryToggle
                  theme={theme}
                  checked={enabled}
                  disabled={busy}
                  compact={compact}
                  switchId={`provider-switch-${provider}`}
                  accessibilityLabel={t("providerToggleA11y", { provider })}
                  onToggle={() => { void onToggleProvider(provider, !enabled); }}
                />
              </View>
              {compact ? select : null}
              {compact ? hintLine : null}
            </View>
          );
        })}
      </SettingsCard>
      {profiles.length === 0 ? (
        <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{t("providerNoProfilesHint")}</Text>
      ) : null}

      {customId === null ? (
        <ActionButton theme={theme} size="compact" icon="Plus" label={t("addCustomProvider")}
          disabled={busy} onPress={() => setCustomId("")} />
      ) : (
        <View style={{ gap: 8 }}>
          <Field theme={theme} label={t("providerId")} value={customId} onChangeText={setCustomId} disabled={busy} />
          <View style={row}>
            <ActionButton theme={theme} size="compact" tone="primary" label={t("addProvider")}
              disabled={busy || !requestedProvider || rows.has(requestedProvider)} onPress={addProvider} />
            <ActionButton theme={theme} size="compact" label={t("cancel")} disabled={busy} onPress={() => setCustomId(null)} />
          </View>
        </View>
      )}

      {picker !== null ? (
        <Modal
          title={t("providerDefaultPickerTitle", { provider: picker })}
          open
          onOpenChange={(open) => { if (!open) setPicker(null); }}
        >
          <Modal.Content
            scrollable={Platform.OS === "web" && !compact}
            contentContainerStyle={compact ? { gap: 10, paddingHorizontal: 16, paddingVertical: 12 } : undefined}
          >
            <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
              {t("providerDefaultPickerSubtitle", { provider: picker })}
            </Text>
            {pickerBroken ? (
              <Callout theme={theme} tone="warning" surface="surface2">
                <View style={row}>
                  <Icon name="TriangleAlert" size={14} color={colors.statusWarning} />
                  <Text style={{ color: colors.statusWarning, fontSize: 12, flex: 1 }}>{t("providerDefaultDeletedHint")}</Text>
                </View>
              </Callout>
            ) : null}
            <ScrollView
              style={{ maxHeight: Math.min(420, Math.max(120, Math.floor(height * (compact ? 0.38 : 0.5)))) }}
              contentContainerStyle={{ borderColor: colors.border, borderWidth: 1, borderRadius: 10, overflow: "hidden" }}
            >
              {[undefined, ...profiles].map((profile, index) => {
                const selected = profile?.id === pickerId;
                const label = profile?.name ?? t("providerDefaultNone");
                const names = profile ? describeProfileTargets(profile, values).existingNames : [];
                const detail = !profile ? t("providerDefaultNoneDetail")
                  : names.length === 0 ? t("profileSummaryAllOn")
                  : names.length <= 3 ? t("profileSummaryOff", { count: names.length, names: names.join(", ") })
                  : t("profileSummaryOffMore", { count: names.length, names: names.slice(0, 3).join(", "), more: names.length - 3 });
                return (
                  <Pressable
                    key={profile ? `profile-${profile.id}` : "no-default"}
                    testID={`provider-default-option-${profile?.id ?? "none"}`}
                    accessibilityRole="radio"
                    accessibilityLabel={label}
                    accessibilityState={{ selected, disabled: busy }}
                    disabled={busy}
                    onPress={() => selectProfile(profile?.id)}
                    style={({ pressed }) => ({
                      ...row,
                      paddingHorizontal: 12,
                      paddingVertical: compact ? 12 : 10,
                      borderTopWidth: index === 0 ? 0 : 1,
                      borderTopColor: colors.border,
                      backgroundColor: selected || pressed ? colors.surface2 : colors.surface0,
                    })}
                  >
                    <View style={{ flex: 1, gap: 3 }}>
                      <Text numberOfLines={1} ellipsizeMode="tail" style={{ color: colors.foreground, fontWeight: "600" }}>{label}</Text>
                      <Text numberOfLines={1} ellipsizeMode="tail" style={{ color: colors.foregroundMuted, fontSize: 12 }}>{detail}</Text>
                    </View>
                    {selected ? <Icon name="Check" size={15} color={colors.accent} /> : null}
                  </Pressable>
                );
              })}
            </ScrollView>
            <View style={{ borderTopWidth: 1, borderTopColor: colors.border, paddingTop: 8 }}>
              <ActionButton theme={theme} size="compact" label={t("cancel")} onPress={() => setPicker(null)} />
            </View>
          </Modal.Content>
        </Modal>
      ) : null}
    </SettingsSection>
  );
}
