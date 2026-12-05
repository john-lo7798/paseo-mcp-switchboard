import { useRpc, useTranslation } from "@getpaseo/plugin/client";
import { Icon, Modal, ScrollView, SettingsCard, SettingsSection } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { ActivityIndicator, Platform, Pressable, Text, useWindowDimensions, View } from "react-native";
import { type AgentConfigSummary, listAgentConfigsRpc } from "../shared/agent-config-contracts.ts";
import { DEFAULT_PROVIDERS, type Profile, type SwitchboardValues } from "../shared/switchboard.ts";
import { ActionButton, Callout, SearchInput, type Theme } from "./controls";
import { messages } from "./messages";
import { describeProfileTargets, filterAgentConfigsByQuery, SERVER_SEARCH_THRESHOLD } from "./profiles";

type PickerTarget =
  | { kind: "agent"; config: AgentConfigSummary; currentId?: string; broken: boolean }
  | { kind: "provider"; provider: string; currentId?: string; broken: boolean };

function SelectTrigger({
  theme,
  compact,
  testID,
  label,
  accessibilityLabel,
  bound,
  broken,
  disabled,
  onPress,
}: {
  theme: Theme;
  compact: boolean;
  testID: string;
  label: string;
  accessibilityLabel: string;
  bound: boolean;
  broken: boolean;
  disabled: boolean;
  onPress: () => void;
}) {
  const { colors } = theme;
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 8,
        minWidth: compact ? undefined : 176,
        maxWidth: compact ? undefined : 224,
        width: compact ? "100%" : undefined,
        minHeight: compact ? 38 : 34,
        paddingHorizontal: 10,
        borderRadius: 7,
        backgroundColor: colors.surface2,
        borderWidth: 1,
        borderColor: broken ? colors.statusWarning : colors.border,
        opacity: disabled ? 0.45 : pressed ? 0.78 : 1,
        flexShrink: 0,
      })}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
        {broken ? (
          <Icon name="TriangleAlert" size={13} color={colors.statusWarning} />
        ) : bound ? (
          <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: colors.accent, flexShrink: 0 }} />
        ) : null}
        <Text
          numberOfLines={1}
          ellipsizeMode="tail"
          style={{
            color: broken ? colors.statusWarning : bound ? colors.foreground : colors.foregroundMuted,
            fontSize: 13,
            fontWeight: broken || bound ? "600" : "500",
            flexShrink: 1,
          }}
        >
          {label}
        </Text>
      </View>
      <Icon
        name="ChevronDown"
        size={14}
        color={broken ? colors.statusWarning : colors.foregroundMuted}
      />
    </Pressable>
  );
}

export function AutoApplySection({
  theme,
  compact,
  hostId,
  values,
  busy,
  onSaveAgentConfigBindings,
  onSaveProviderProfileDefaults,
}: {
  theme: Theme;
  compact: boolean;
  hostId: string;
  values: SwitchboardValues;
  busy: boolean;
  onSaveAgentConfigBindings: (next: SwitchboardValues["agentConfigBindings"]) => Promise<boolean>;
  onSaveProviderProfileDefaults: (next: SwitchboardValues["providerProfileDefaults"]) => Promise<boolean>;
}) {
  const { t } = useTranslation(messages);
  const { colors } = theme;
  const { height: windowHeight } = useWindowDimensions();
  const listAgentConfigs = useRpc(listAgentConfigsRpc);
  const [search, setSearch] = useState("");
  const [picker, setPicker] = useState<PickerTarget | null>(null);

  const { profiles } = values;
  const hasProfiles = profiles.length > 0;
  const profileById = new Map(profiles.map((profile) => [profile.id, profile]));
  const agentConfigBindings = values.agentConfigBindings ?? {};
  const providerProfileDefaults = values.providerProfileDefaults ?? {};
  const enabledProviderSet = new Set(values.providers);
  const activeProviders = [
    ...DEFAULT_PROVIDERS.filter((provider) => enabledProviderSet.has(provider)),
    ...Array.from(enabledProviderSet).filter((provider) => !(DEFAULT_PROVIDERS as readonly string[]).includes(provider)),
  ];

  const agentConfigsQuery = useQuery({
    queryKey: ["switchboard", hostId, "agent-configs"],
    enabled: hasProfiles,
    queryFn: () => listAgentConfigs({}),
  });

  const agentConfigsData = agentConfigsQuery.data;
  const agentConfigsReady = agentConfigsData?.status === "ready";
  const agentConfigs: readonly AgentConfigSummary[] = agentConfigsData?.status === "ready" ? agentConfigsData.agentConfigs : [];
  const agentConfigsFailed = !agentConfigsQuery.isPending && (agentConfigsQuery.isError || agentConfigsData?.status === "error");
  const showSearch = agentConfigsReady && agentConfigs.length >= SERVER_SEARCH_THRESHOLD;
  const visibleConfigs = showSearch ? filterAgentConfigsByQuery(agentConfigs, search) : agentConfigs;

  function formatProfileSummary(profile: Profile): string {
    const { existingNames } = describeProfileTargets(profile, values);
    if (existingNames.length === 0) return t("profileSummaryAllOn");
    if (existingNames.length <= 3) {
      return t("profileSummaryOff", { count: existingNames.length, names: existingNames.join(", ") });
    }
    return t("profileSummaryOffMore", {
      count: existingNames.length,
      names: existingNames.slice(0, 3).join(", "),
      more: existingNames.length - 3,
    });
  }

  const pickerMaxHeight = Math.max(160, Math.min(340, Math.floor(windowHeight * (compact ? 0.42 : 0.48))));

  function handleUnbindAgentConfig(configId: string) {
    if (busy || !Object.hasOwn(agentConfigBindings, configId)) return;
    const next = { ...agentConfigBindings };
    delete next[configId];
    void onSaveAgentConfigBindings(next);
  }

  function handleSelectProfile(nextProfileId: string | null) {
    if (!picker || busy) return;
    const target = picker;
    setPicker(null);

    if (target.kind === "agent") {
      const currentRaw = agentConfigBindings[target.config.id];
      if (!target.broken && (currentRaw ?? null) === nextProfileId) return;
      const next = { ...agentConfigBindings };
      if (nextProfileId) next[target.config.id] = nextProfileId;
      else delete next[target.config.id];
      void onSaveAgentConfigBindings(next);
      return;
    }

    const currentRaw = providerProfileDefaults[target.provider];
    if (!target.broken && (currentRaw ?? null) === nextProfileId) return;
    const next = { ...providerProfileDefaults };
    if (nextProfileId) next[target.provider] = nextProfileId;
    else delete next[target.provider];
    void onSaveProviderProfileDefaults(next);
  }

  return (
    <SettingsSection title={t("autoApplySectionTitle")}>
      {!hasProfiles ? (
        <Text testID="auto-apply-no-profiles" style={{ color: colors.foregroundMuted }}>
          {t("autoApplyNoProfilesHint")}
        </Text>
      ) : (
        <View style={{ gap: 12 }}>
          <Text style={{ color: colors.foregroundMuted, fontSize: 12.5 }}>
            {t("autoApplyPriorityHint")}
          </Text>

          <View style={{ gap: 8 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <Text
                accessibilityRole="header"
                style={{ color: colors.foregroundMuted, fontSize: 11.5, fontWeight: "600" }}
              >
                {t("autoApplyAgentConfigsTitle")}
              </Text>
              {agentConfigsReady && agentConfigs.length > 0 ? (
                <Text style={{ color: colors.foregroundMuted, fontSize: 11.5 }}>
                  {`· ${t(agentConfigs.length === 1 ? "autoApplyAgentConfigsCountOne" : "autoApplyAgentConfigsCount", { count: agentConfigs.length })}`}
                </Text>
              ) : null}
            </View>

            {agentConfigsQuery.isPending ? (
              <SettingsCard>
                <View
                  testID="auto-apply-agents-loading"
                  accessibilityLiveRegion="polite"
                  style={{ flexDirection: "row", alignItems: "center", gap: 9, paddingHorizontal: 14, paddingVertical: 14 }}
                >
                  <ActivityIndicator size="small" color={colors.foregroundMuted} />
                  <Text style={{ color: colors.foregroundMuted, fontSize: 13 }}>
                    {t("autoApplyAgentConfigsLoading")}
                  </Text>
                </View>
              </SettingsCard>
            ) : agentConfigsFailed ? (
              <View testID="auto-apply-agents-error">
                <Callout theme={theme} tone="warning" alert>
                  <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 7 }}>
                    <Icon name="TriangleAlert" size={14} color={colors.statusWarning} />
                    <Text style={{ color: colors.statusWarning, fontWeight: "600", fontSize: 12.5, flex: 1 }}>
                      {t("autoApplyAgentConfigsError")}
                    </Text>
                  </View>
                  <ActionButton
                    theme={theme}
                    size="compact"
                    icon="RotateCw"
                    label={t("sessionRetry")}
                    disabled={agentConfigsQuery.isFetching}
                    onPress={() => { void agentConfigsQuery.refetch(); }}
                  />
                </Callout>
              </View>
            ) : agentConfigs.length === 0 ? (
              <SettingsCard>
                <View testID="auto-apply-agents-empty" style={{ paddingHorizontal: 14, paddingVertical: 12 }}>
                  <Text style={{ color: colors.foregroundMuted, fontSize: 12.5 }}>
                    {t("autoApplyAgentConfigsEmpty")}
                  </Text>
                </View>
              </SettingsCard>
            ) : (
              <>
                {showSearch ? (
                  <SearchInput
                    theme={theme}
                    compact={compact}
                    testID="auto-apply-agent-search"
                    value={search}
                    placeholder={t("autoApplySearchPlaceholder")}
                    accessibilityLabel={t("autoApplySearchA11y")}
                    clearLabel={t("clearSearch")}
                    disabled={busy}
                    onChangeText={setSearch}
                  />
                ) : null}

                <SettingsCard>
                  {visibleConfigs.length === 0 ? (
                    <View testID="auto-apply-agents-search-empty" style={{ paddingHorizontal: 14, paddingVertical: 12 }}>
                      <Text style={{ color: colors.foregroundMuted, fontSize: 12.5 }}>
                        {t("autoApplyNoMatchingConfigs")}
                      </Text>
                    </View>
                  ) : (
                    visibleConfigs.map((config, index) => {
                      const boundId = agentConfigBindings[config.id];
                      const boundProfile = boundId ? profileById.get(boundId) : undefined;
                      const broken = Boolean(boundId && !boundProfile);
                      const unmatchableWithBinding = !config.matchable && Boolean(boundId);
                      const providerOff = !values.providers.includes(config.provider);
                      const triggerLabel = !config.matchable
                        ? t("autoApplyUnavailable")
                        : broken
                          ? t("autoApplyDeletedProfile")
                          : boundProfile
                            ? boundProfile.name
                            : t("autoApplyNone");
                      const reasonText = !config.matchable
                        ? t(config.reason === "noSystemPrompt" ? "autoApplyReasonNoPrompt" : "autoApplyReasonAmbiguous")
                        : null;

                      return (
                        <View
                          key={config.id}
                          testID={`auto-apply-agent-row-${config.id}`}
                          style={{
                            paddingHorizontal: 14,
                            paddingVertical: 12,
                            borderTopWidth: index === 0 ? 0 : 1,
                            borderTopColor: colors.border,
                            flexDirection: compact ? "column" : "row",
                            alignItems: compact ? "stretch" : "center",
                            justifyContent: "space-between",
                            gap: compact ? 8 : 12,
                          }}
                        >
                          <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
                            <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6, minWidth: 0 }}>
                              <Text
                                numberOfLines={1}
                                ellipsizeMode="tail"
                                style={{ color: colors.foreground, fontSize: 14, fontWeight: "600", flexShrink: 1 }}
                              >
                                {config.name}
                              </Text>
                              <View
                                style={{
                                  backgroundColor: colors.surface2,
                                  borderColor: colors.border,
                                  borderWidth: 1,
                                  borderRadius: 5,
                                  paddingHorizontal: 6,
                                  paddingVertical: 1,
                                  flexShrink: 0,
                                }}
                              >
                                <Text style={{ color: colors.foregroundMuted, fontSize: 11.5, fontFamily: "monospace" }}>
                                  {config.provider}
                                </Text>
                              </View>
                            </View>
                            {reasonText ? (
                              <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 5 }}>
                                <Icon name="Info" size={12} color={colors.foregroundMuted} />
                                <Text style={{ color: colors.foregroundMuted, fontSize: 12, flex: 1 }}>
                                  {reasonText}
                                </Text>
                              </View>
                            ) : null}
                            {unmatchableWithBinding ? (
                              <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 5 }}>
                                <Icon name="TriangleAlert" size={12} color={colors.statusWarning} />
                                <Text style={{ color: colors.statusWarning, fontSize: 12, flex: 1 }}>
                                  {t(broken ? "autoApplyDeletedProfileHint" : "autoApplyUnmatchableBoundHint")}
                                </Text>
                              </View>
                            ) : !reasonText && broken ? (
                              <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 5 }}>
                                <Icon name="TriangleAlert" size={12} color={colors.statusWarning} />
                                <Text style={{ color: colors.statusWarning, fontSize: 12, flex: 1 }}>
                                  {t("autoApplyDeletedProfileHint")}
                                </Text>
                              </View>
                            ) : !reasonText && providerOff ? (
                              <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 5 }}>
                                <Icon name="Info" size={12} color={colors.foregroundMuted} />
                                <Text style={{ color: colors.foregroundMuted, fontSize: 12, flex: 1 }}>
                                  {t("autoApplyProviderDisabledHint")}
                                </Text>
                              </View>
                            ) : null}
                          </View>

                          {unmatchableWithBinding ? (
                            <View
                              style={{
                                flexDirection: "row",
                                flexWrap: "wrap",
                                alignItems: "center",
                                gap: 8,
                                flexShrink: 0,
                              }}
                            >
                              <View
                                testID={`auto-apply-agent-stale-bound-${config.id}`}
                                style={{
                                  flexDirection: "row",
                                  alignItems: "center",
                                  gap: 5,
                                  minHeight: compact ? 34 : 32,
                                  maxWidth: compact ? undefined : 168,
                                  paddingHorizontal: 9,
                                  borderRadius: 7,
                                  backgroundColor: colors.surface2,
                                  borderWidth: 1,
                                  borderColor: broken ? colors.statusWarning : colors.border,
                                  opacity: 0.72,
                                }}
                              >
                                {broken ? (
                                  <Icon name="TriangleAlert" size={12} color={colors.statusWarning} />
                                ) : null}
                                <Text
                                  numberOfLines={1}
                                  ellipsizeMode="tail"
                                  style={{
                                    color: broken ? colors.statusWarning : colors.foregroundMuted,
                                    fontSize: 12.5,
                                    fontWeight: "600",
                                    flexShrink: 1,
                                  }}
                                >
                                  {boundProfile ? boundProfile.name : t("autoApplyDeletedProfile")}
                                </Text>
                              </View>
                              <ActionButton
                                theme={theme}
                                size="compact"
                                icon="X"
                                label={t("autoApplyUnbind")}
                                accessibilityLabel={t("autoApplyUnbindA11y", { name: config.name })}
                                disabled={busy}
                                onPress={() => handleUnbindAgentConfig(config.id)}
                              />
                            </View>
                          ) : (
                            <SelectTrigger
                              theme={theme}
                              compact={compact}
                              testID={`auto-apply-agent-select-${config.id}`}
                              label={triggerLabel}
                              accessibilityLabel={t("autoApplySelectA11y", { name: config.name, current: triggerLabel })}
                              bound={Boolean(config.matchable && boundProfile)}
                              broken={Boolean(config.matchable && broken)}
                              disabled={busy || !config.matchable}
                              onPress={() => setPicker({
                                kind: "agent",
                                config,
                                currentId: broken ? undefined : boundId,
                                broken,
                              })}
                            />
                          )}
                        </View>
                      );
                    })
                  )}
                </SettingsCard>
              </>
            )}
          </View>

          <View style={{ gap: 8, marginTop: 4 }}>
            <Text
              accessibilityRole="header"
              style={{ color: colors.foregroundMuted, fontSize: 11.5, fontWeight: "600" }}
            >
              {t("autoApplyProvidersTitle")}
            </Text>

            {activeProviders.length === 0 ? (
              <Text testID="auto-apply-providers-empty" style={{ color: colors.foregroundMuted, fontSize: 12.5 }}>
                {t("autoApplyProvidersEmpty")}
              </Text>
            ) : (
              <SettingsCard>
                {activeProviders.map((provider, index) => {
                  const boundId = providerProfileDefaults[provider];
                  const boundProfile = boundId ? profileById.get(boundId) : undefined;
                  const broken = Boolean(boundId && !boundProfile);
                  const triggerLabel = broken
                    ? t("autoApplyDeletedProfile")
                    : boundProfile
                      ? boundProfile.name
                      : t("autoApplyNoDefault");

                  return (
                    <View
                      key={provider}
                      testID={`auto-apply-provider-row-${provider}`}
                      style={{
                        paddingHorizontal: 14,
                        paddingVertical: 12,
                        borderTopWidth: index === 0 ? 0 : 1,
                        borderTopColor: colors.border,
                        flexDirection: compact ? "column" : "row",
                        alignItems: compact ? "stretch" : "center",
                        justifyContent: "space-between",
                        gap: compact ? 8 : 12,
                      }}
                    >
                      <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, minWidth: 0 }}>
                          <View
                            style={{
                              width: 6,
                              height: 6,
                              borderRadius: 3,
                              backgroundColor: colors.statusSuccess,
                              flexShrink: 0,
                            }}
                          />
                          <Text
                            numberOfLines={1}
                            ellipsizeMode="tail"
                            style={{
                              color: colors.foreground,
                              fontSize: 13.5,
                              fontWeight: "600",
                              fontFamily: "monospace",
                              flexShrink: 1,
                            }}
                          >
                            {provider}
                          </Text>
                        </View>
                        {broken ? (
                          <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 5 }}>
                            <Icon name="TriangleAlert" size={12} color={colors.statusWarning} />
                            <Text style={{ color: colors.statusWarning, fontSize: 12, flex: 1 }}>
                              {t("autoApplyDeletedProfileHint")}
                            </Text>
                          </View>
                        ) : null}
                      </View>

                      <SelectTrigger
                        theme={theme}
                        compact={compact}
                        testID={`auto-apply-provider-select-${provider}`}
                        label={triggerLabel}
                        accessibilityLabel={t("autoApplySelectA11y", { name: provider, current: triggerLabel })}
                        bound={Boolean(boundProfile)}
                        broken={broken}
                        disabled={busy}
                        onPress={() => setPicker({
                          kind: "provider",
                          provider,
                          currentId: broken ? undefined : boundId,
                          broken,
                        })}
                      />
                    </View>
                  );
                })}
              </SettingsCard>
            )}
          </View>
        </View>
      )}

      {picker ? (
        <Modal
          title={
            picker.kind === "agent"
              ? t("autoApplyPickerAgentTitle", { name: picker.config.name })
              : t("autoApplyPickerProviderTitle", { provider: picker.provider })
          }
          open
          onOpenChange={(next) => { if (!next && !busy) setPicker(null); }}
        >
          <Modal.Content
            scrollable={Platform.OS === "web" && !compact}
            contentContainerStyle={compact ? { gap: 10, paddingHorizontal: 16, paddingVertical: 12 } : undefined}
          >
            <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
              {picker.kind === "agent"
                ? t("autoApplyPickerAgentSubtitle", { provider: picker.config.provider })
                : t("autoApplyPickerProviderSubtitle", { provider: picker.provider })}
            </Text>

            {picker.broken ? (
              <Callout theme={theme} tone="warning" surface="surface2">
                <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 7 }}>
                  <Icon name="TriangleAlert" size={14} color={colors.statusWarning} />
                  <Text style={{ color: colors.statusWarning, fontSize: 12, flex: 1 }}>
                    {t("autoApplyDeletedProfileHint")}
                  </Text>
                </View>
              </Callout>
            ) : null}

            <ScrollView
              style={{ maxHeight: pickerMaxHeight }}
              contentContainerStyle={{
                backgroundColor: colors.surface0,
                borderColor: colors.border,
                borderWidth: 1,
                borderRadius: 10,
                overflow: "hidden",
              }}
            >
              <Pressable
                testID="auto-apply-picker-option-none"
                accessibilityRole="radio"
                accessibilityLabel={t(picker.kind === "agent" ? "autoApplyNone" : "autoApplyNoDefault")}
                accessibilityState={{ selected: !picker.broken && picker.currentId === undefined, disabled: busy }}
                disabled={busy}
                onPress={() => handleSelectProfile(null)}
                style={({ pressed }) => ({
                  paddingHorizontal: 12,
                  paddingVertical: compact ? 12 : 10,
                  backgroundColor: (!picker.broken && picker.currentId === undefined) || pressed ? colors.surface2 : "transparent",
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 10,
                })}
              >
                <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                  <Text style={{ color: colors.foreground, fontSize: 13.5, fontWeight: "600" }}>
                    {t(picker.kind === "agent" ? "autoApplyNone" : "autoApplyNoDefault")}
                  </Text>
                  <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
                    {t(picker.kind === "agent" ? "autoApplyNoneDetail" : "autoApplyNoDefaultDetail")}
                  </Text>
                </View>
                {!picker.broken && picker.currentId === undefined ? (
                  <Icon name="Check" size={16} color={colors.accent} />
                ) : null}
              </Pressable>

              {profiles.map((profile) => {
                const selected = !picker.broken && picker.currentId === profile.id;
                return (
                  <Pressable
                    key={profile.id}
                    testID={`auto-apply-picker-option-${profile.id}`}
                    accessibilityRole="radio"
                    accessibilityLabel={profile.name}
                    accessibilityState={{ selected, disabled: busy }}
                    disabled={busy}
                    onPress={() => handleSelectProfile(profile.id)}
                    style={({ pressed }) => ({
                      paddingHorizontal: 12,
                      paddingVertical: compact ? 12 : 10,
                      borderTopWidth: 1,
                      borderTopColor: colors.border,
                      backgroundColor: selected || pressed ? colors.surface2 : "transparent",
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 10,
                    })}
                  >
                    <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                      <Text
                        numberOfLines={1}
                        ellipsizeMode="tail"
                        style={{ color: colors.foreground, fontSize: 13.5, fontWeight: "600" }}
                      >
                        {profile.name}
                      </Text>
                      <Text
                        numberOfLines={1}
                        ellipsizeMode="tail"
                        style={{ color: colors.foregroundMuted, fontSize: 12 }}
                      >
                        {formatProfileSummary(profile)}
                      </Text>
                    </View>
                    {selected ? <Icon name="Check" size={16} color={colors.accent} /> : null}
                  </Pressable>
                );
              })}
            </ScrollView>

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
                label={t("cancel")}
                disabled={busy}
                onPress={() => setPicker(null)}
              />
            </View>
          </Modal.Content>
        </Modal>
      ) : null}
    </SettingsSection>
  );
}
