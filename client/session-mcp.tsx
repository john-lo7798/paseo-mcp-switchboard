import { type PluginComposerItemProps, useSettings, useTranslation } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type LayoutChangeEvent, Pressable, Text, View } from "react-native";
import { COMPOSIO_SERVER_ID, type SessionMcpEntry } from "../shared/session-mcp-contracts.ts";
import { findProviderDefaultProfile, type Profile, switchboardSettings } from "../shared/switchboard.ts";
import { messages } from "./messages";
import {
  buildProfileDisabledForDraftUpdate,
  cleanProviderProfileDefaults,
  countMissingServers,
  createProfileId,
  effectiveProfileDisabled,
  findMatchedProfile,
  profileSnapshot,
  sameIdSet,
  validateProfileName,
} from "./profiles";
import {
  isAbnormalSkip,
  sortDraftSessionMcpEntries,
  sortSessionMcpEntries,
} from "./session-mcp-lists";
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
  const toast = useToast();
  const settings = useSettings(switchboardSettings);
  const {
    data,
    loading,
    error,
    refresh,
    retry,
    provider,
    isRunningSession,
    sessionDisabled,
    hasManualDisabled,
    metadataLocked,
    setSessionDisabled,
    clearMetadataLocked,
  } = useSessionMcp({ hostId: host.id, settingsRevision: settings.status === "ready" ? settings.revision : undefined });

  const [open, setOpen] = useState(false);
  const [measuredWidth, setMeasuredWidth] = useState<number | null>(null);
  const [selectedProfileId, setSelectedProfileId] = useState<string | null>(null);
  const [appliedProfileSnapshot, setAppliedProfileSnapshot] = useState<Profile | null>(null);
  const [savingProfile, setSavingProfile] = useState(false);
  const savingProfileRef = useRef(false);

  useEffect(() => {
    if (isRunningSession) {
      setSelectedProfileId(null);
      setAppliedProfileSnapshot(null);
    }
  }, [isRunningSession]);

  const closeModal = useCallback(() => {
    setOpen(false);
  }, []);

  const handlePress = () => {
    if (open) {
      setOpen(false);
      return;
    }
    clearMetadataLocked();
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
  const mode: DisplayMode = record !== null
    ? "exact"
    : preview !== null
      ? (isRunningSession ? "estimated" : "draft")
      : "unknownProvider";
  const effectiveProvider = mode === "draft"
    ? (provider ?? preview?.provider)
    : (record?.provider ?? preview?.provider ?? provider);

  const settingsReady = settings.status === "ready";
  const profiles = settingsReady ? settings.values.profiles : [];
  const settingsUnavailable = activeSnapshot?.reason === "settingsUnavailable";
  const providerDisabled = mode === "draft" && settingsReady && effectiveProvider
    ? !settings.values.providers.includes(effectiveProvider)
    : activeSnapshot?.reason === "providerDisabled";
  const botSession = activeSnapshot?.reason === "botSession";
  const editable = mode === "draft" && settingsReady && !providerDisabled && !settingsUnavailable && !botSession;
  const defaultProfile = editable && !hasManualDisabled
    ? findProviderDefaultProfile(settings.values, effectiveProvider) : undefined;
  const runningProfileSource = mode === "exact" && !botSession && !providerDisabled ? (record?.profileSource ?? null) : null;

  const rawEntries = activeSnapshot?.entries ?? [];
  const existingServerIds = useMemo(() => {
    const ids = new Set<string>();
    if (settingsReady) {
      for (const server of settings.values.servers) ids.add(server.id);
      if (settings.values.composio) ids.add(COMPOSIO_SERVER_ID);
    }
    return ids;
  }, [settingsReady, settingsReady ? settings.values : null]);

  const toggleableIds = useMemo(() => {
    const ids = new Set<string>();
    if (!editable || !settingsReady) return ids;
    for (const server of settings.values.servers) {
      if (server.enabled) ids.add(server.id);
    }
    if (settings.values.composio?.enabled) ids.add(COMPOSIO_SERVER_ID);
    return ids;
  }, [editable, settingsReady, settingsReady ? settings.values : null]);

  const effectiveDisabled = useMemo(
    () => defaultProfile ? effectiveProfileDisabled(defaultProfile, existingServerIds) : sessionDisabled,
    [defaultProfile, existingServerIds, sessionDisabled],
  );
  const sessionDisabledSet = useMemo(() => new Set(effectiveDisabled), [effectiveDisabled]);
  const projectedEntries = useMemo(() => {
    if (mode === "draft" && providerDisabled) {
      return rawEntries.map((entry): SessionMcpEntry => ({
        id: entry.id,
        name: entry.name,
        kind: entry.kind,
        status: "skipped",
        reason: "providerDisabled",
      }));
    }
    if (!editable) return rawEntries;
    return rawEntries.map((entry): SessionMcpEntry => {
      if (!toggleableIds.has(entry.id)) {
        return existingServerIds.has(entry.id) && entry.reason === "sessionDisabled"
          ? { ...entry, status: "skipped", reason: "entryDisabled" }
          : entry;
      }
      return sessionDisabledSet.has(entry.id)
        ? { ...entry, status: "skipped", reason: "sessionDisabled" }
        : entry;
    });
  }, [mode, providerDisabled, editable, rawEntries, toggleableIds, existingServerIds, sessionDisabledSet]);

  const entries = useMemo(
    () => editable
      ? sortDraftSessionMcpEntries(projectedEntries, toggleableIds)
      : sortSessionMcpEntries(projectedEntries),
    [editable, projectedEntries, toggleableIds],
  );

  const toggleableTotal = toggleableIds.size;
  const injectedCount = entries.filter((entry) => entry.status === "injected").length;
  const skippedCount = entries.length - injectedCount;
  const currentDisabled = useMemo(
    () => effectiveDisabled.filter((id) => toggleableIds.has(id)),
    [effectiveDisabled, toggleableIds],
  );
  const sessionDisabledCount = editable
    ? currentDisabled.length
    : entries.filter((entry) => entry.reason === "sessionDisabled").length;
  const switchOnCount = Math.max(0, toggleableTotal - sessionDisabledCount);
  const abnormalSkipCount = entries.filter(isAbnormalSkip).length;
  const changedSinceOpen = mode === "exact" && !botSession && Boolean(data?.changedSinceOpen);
  const showWarningDot = !error && !isInitialLoading && !settingsUnavailable && !botSession && (abnormalSkipCount > 0 || changedSinceOpen);
  const showDangerDot = error || (!isInitialLoading && settingsUnavailable);
  const hasDraftExclusions = mode === "draft" && !providerDisabled && !settingsUnavailable && !botSession && sessionDisabledCount > 0 && toggleableTotal > 0;

  const matchedProfile = useMemo(
    () => editable ? defaultProfile ?? findMatchedProfile(currentDisabled, profiles, toggleableIds, selectedProfileId) : null,
    [editable, defaultProfile, currentDisabled, profiles, toggleableIds, selectedProfileId],
  );
  const matchedProfileMissingCount = matchedProfile ? countMissingServers(matchedProfile, existingServerIds) : 0;
  const matchedProfileAllMissing = Boolean(
    matchedProfile && matchedProfile.disabled.length > 0 && matchedProfileMissingCount === matchedProfile.disabled.length,
  );
  const currentAppliedProfile = useMemo(
    () => editable && appliedProfileSnapshot
      ? (profiles.find((profile) => profile.id === appliedProfileSnapshot.id) ?? null)
      : null,
    [editable, appliedProfileSnapshot, profiles],
  );
  const canUpdateAppliedProfile = Boolean(
    currentAppliedProfile
      && appliedProfileSnapshot
      && !sameIdSet(effectiveProfileDisabled(appliedProfileSnapshot, toggleableIds), currentDisabled),
  );
  const appliedProfileMissingCount = currentAppliedProfile
    ? countMissingServers(currentAppliedProfile, existingServerIds)
    : 0;

  const handleToggleEntry = useCallback((id: string, enabled: boolean) => {
    if (!editable || metadataLocked) return;
    setSelectedProfileId(null);
    const nextDisabled = enabled
      ? effectiveDisabled.filter((item) => item !== id)
      : [...effectiveDisabled, id];
    void setSessionDisabled(nextDisabled).then((ok) => {
      if (ok && defaultProfile) setAppliedProfileSnapshot({ ...defaultProfile, disabled: [...defaultProfile.disabled] });
    });
  }, [editable, metadataLocked, defaultProfile, effectiveDisabled, setSessionDisabled]);

  const handleApplyAllOn = useCallback(() => {
    if (!editable || metadataLocked || (currentDisabled.length === 0 && matchedProfile === null)) return;
    setSelectedProfileId(null);
    setAppliedProfileSnapshot(null);
    void setSessionDisabled([]);
  }, [editable, metadataLocked, currentDisabled.length, matchedProfile, setSessionDisabled]);

  const handleApplyProfile = useCallback((profile: Profile) => {
    if (!editable || metadataLocked || matchedProfile?.id === profile.id) return;
    const nextDisabled = effectiveProfileDisabled(profile, existingServerIds);
    const snapshot: Profile = { id: profile.id, name: profile.name, disabled: [...profile.disabled] };
    void setSessionDisabled(nextDisabled).then((ok) => {
      if (ok) {
        setSelectedProfileId(profile.id);
        setAppliedProfileSnapshot(snapshot);
      }
    });
  }, [editable, metadataLocked, matchedProfile, existingServerIds, setSessionDisabled]);

  const handleSaveProfile = useCallback(async (name: string) => {
    if (settings.status !== "ready" || savingProfileRef.current || settings.saving) {
      return "dialogSaveError" as const;
    }
    const validationError = validateProfileName(name, settings.values.profiles);
    if (validationError) return validationError;
    const latestToggleableIds = new Set<string>();
    for (const server of settings.values.servers) {
      if (server.enabled) latestToggleableIds.add(server.id);
    }
    if (settings.values.composio?.enabled) latestToggleableIds.add(COMPOSIO_SERVER_ID);
    const effectiveDisabled = sessionDisabled.filter((id) => latestToggleableIds.has(id));
    if (
      effectiveDisabled.length === 0
      || findMatchedProfile(effectiveDisabled, settings.values.profiles, latestToggleableIds) !== null
    ) {
      return "dialogSaveError" as const;
    }
    const existingIds = new Set(settings.values.profiles.map((profile) => profile.id));
    const id = createProfileId(existingIds);
    const trimmed = name.trim();
    const created: Profile = { id, name: trimmed, disabled: effectiveDisabled };
    const nextProfiles: Profile[] = [...settings.values.profiles, created];
    savingProfileRef.current = true;
    setSavingProfile(true);
    try {
      const saved = await settings.save(cleanProviderProfileDefaults({ ...settings.values, profiles: nextProfiles }), settings.revision);
      if (saved) {
        setSelectedProfileId(id);
        setAppliedProfileSnapshot(created);
        toast.show(t("sessionProfileSaved"), { variant: "success" });
        return undefined;
      }
      return "dialogSaveError" as const;
    } catch {
      return "dialogSaveError" as const;
    } finally {
      savingProfileRef.current = false;
      setSavingProfile(false);
    }
  }, [settings, sessionDisabled, toast, t]);

  const handleUpdateProfile = useCallback(async (original: Profile) => {
    if (settings.status !== "ready" || savingProfileRef.current || settings.saving) {
      return "dialogSaveError" as const;
    }
    const current = settings.values.profiles.find((profile) => profile.id === original.id);
    if (!current || profileSnapshot(current) !== profileSnapshot(original)) {
      return "sessionProfileUpdateConflict" as const;
    }
    const nextDisabled = buildProfileDisabledForDraftUpdate(
      current,
      existingServerIds,
      toggleableIds,
      currentDisabled,
    );
    const updated: Profile = { ...current, disabled: nextDisabled };
    const nextProfiles = settings.values.profiles.map((profile) =>
      profile.id === current.id ? updated : profile,
    );
    savingProfileRef.current = true;
    setSavingProfile(true);
    try {
      const saved = await settings.save(cleanProviderProfileDefaults({ ...settings.values, profiles: nextProfiles }), settings.revision);
      if (saved) {
        setSelectedProfileId(current.id);
        setAppliedProfileSnapshot(updated);
        toast.show(t("profileUpdated", { name: current.name }), { variant: "success" });
        return undefined;
      }
      return "dialogSaveError" as const;
    } catch {
      return "dialogSaveError" as const;
    } finally {
      savingProfileRef.current = false;
      setSavingProfile(false);
    }
  }, [settings, existingServerIds, toggleableIds, currentDisabled, toast, t]);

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
  } else if (botSession) {
    chipCountText = "–";
    sheetStatusText = t("sessionSheetBotSession");
    chipA11yLabel = t("composerChipA11yBotSession");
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
    if (hasDraftExclusions) {
      chipCountText = `${switchOnCount}/${toggleableTotal}`;
      sheetStatusText = switchOnCount === 0
        ? t("sessionSheetDraftAllOff")
        : t("sessionSheetDraftPartial", { on: switchOnCount, off: sessionDisabledCount });
      chipA11yLabel = switchOnCount === 0
        ? t("composerChipA11yDraftAllOff", { total: toggleableTotal })
        : t("composerChipA11yDraftPartial", { on: switchOnCount, total: toggleableTotal, off: sessionDisabledCount });
    } else {
      chipCountText = String(injectedCount);
      sheetStatusText = t("sessionCountWillInject", { count: injectedCount });
      chipA11yLabel = t("composerChipA11yDraft", { count: injectedCount });
    }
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
    : open || showWarningDot || hasDraftExclusions
      ? colors.foreground
      : colors.foregroundMuted;

  const sheetValueColor = error
    ? colors.statusDanger
    : showWarningDot || hasDraftExclusions
      ? colors.foreground
      : colors.foregroundMuted;

  const subtitle = botSession
    ? (effectiveProvider ? t("sessionSubtitleBotSession", { provider: effectiveProvider }) : t("sessionSubtitleBotSessionNoProvider"))
    : providerDisabled && effectiveProvider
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
    } else if (botSession) {
      banner = { tone: "neutral", text: t("sessionBannerBotSession") };
    } else if (metadataLocked && mode === "draft") {
      banner = { tone: "warning", text: t("sessionBannerLocked"), alert: true };
    } else if (changedSinceOpen) {
      banner = { tone: "warning", text: t("sessionBannerDrift"), alert: true };
    } else if (providerDisabled && effectiveProvider) {
      banner = { tone: "warning", text: t("sessionBannerProviderOff", { provider: effectiveProvider }) };
    } else if (mode === "estimated") {
      banner = { tone: "neutral", text: t("sessionBannerEstimated") };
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
            opacity: (providerDisabled || botSession) && !open ? 0.65 : 1,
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
        inSheet={inSheet}
        open={open}
        mode={mode}
        subtitle={subtitle}
        isInitialLoading={isInitialLoading}
        error={error}
        banner={banner}
        entries={entries}
        injectedCount={injectedCount}
        skippedCount={skippedCount}
        sessionDisabledCount={sessionDisabledCount}
        toggleableTotal={toggleableTotal}
        settingsUnavailable={settingsUnavailable}
        botSession={botSession}
        editable={editable}
        locked={metadataLocked}
        toggleableIds={toggleableIds}
        sessionDisabledIds={sessionDisabledSet}
        profiles={profiles}
        matchedProfile={matchedProfile}
        matchedProfileMissingCount={matchedProfileMissingCount}
        matchedProfileAllMissing={matchedProfileAllMissing}
        appliedProfile={appliedProfileSnapshot}
        canUpdateAppliedProfile={canUpdateAppliedProfile}
        appliedProfileMissingCount={appliedProfileMissingCount}
        canSaveProfile={settingsReady}
        savingProfile={savingProfile || settings.saving}
        draftDefaultSourceProvider={defaultProfile ? effectiveProvider : undefined}
        runningProfileSource={runningProfileSource}
        runningProvider={effectiveProvider}
        native={data?.native ?? EMPTY_NATIVE}
        onClose={closeModal}
        onRetry={retry}
        onOpenSettings={onOpenSettings}
        onToggleEntry={handleToggleEntry}
        onApplyAllOn={handleApplyAllOn}
        onApplyProfile={handleApplyProfile}
        onSaveProfile={handleSaveProfile}
        onUpdateProfile={handleUpdateProfile}
      />
    </View>
  );
}
