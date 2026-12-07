import { useTranslation } from "@getpaseo/plugin/client";
import { Icon, Modal } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import type { SessionMcpEntry, SessionNativeMcp, SessionProfileSource } from "../shared/session-mcp-contracts.ts";
import type { Profile } from "../shared/switchboard.ts";
import { ActionButton, Callout, UncontrolledTextInput, type Theme } from "./controls";
import { messages } from "./messages";
import { type ProfileNameError, sameIdSet, validateProfileName } from "./profiles";
import { NativeMcpList, PluginInjectedList } from "./session-mcp-lists";
import type { DisplayMode } from "./use-session-mcp";

type SaveProfileError = ProfileNameError | "dialogSaveError";
type UpdateProfileError = "sessionProfileUpdateConflict" | "dialogSaveError";

function ModalUnmountObserver({ onUnmount }: { onUnmount: () => void }) {
  const onUnmountRef = useRef(onUnmount);
  onUnmountRef.current = onUnmount;
  useEffect(() => () => {
    onUnmountRef.current();
  }, []);
  return null;
}

function ProfileChip({
  theme,
  compact,
  label,
  active,
  modifiedSource = false,
  disabled,
  chipId,
  onPress,
}: {
  theme: Theme;
  compact: boolean;
  label: string;
  active: boolean;
  modifiedSource?: boolean;
  disabled: boolean;
  chipId: string;
  onPress: () => void;
}) {
  const { colors } = theme;
  return (
    <Pressable
      testID={chipId}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: active, disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 5,
        minHeight: compact ? 34 : 28,
        paddingHorizontal: compact ? 11 : 9,
        paddingVertical: 4,
        borderRadius: 7,
        backgroundColor: active || modifiedSource || pressed ? colors.surface2 : colors.surface1,
        borderWidth: 1,
        borderColor: active ? colors.accent : colors.border,
        opacity: disabled ? 0.45 : 1,
      })}
    >
      {active ? (
        <Icon name="Check" size={12} color={colors.accent} />
      ) : modifiedSource ? (
        <Icon name="Pencil" size={11} color={colors.accent} />
      ) : null}
      <Text
        numberOfLines={1}
        ellipsizeMode="tail"
        style={{
          color: active || modifiedSource ? colors.foreground : colors.foregroundMuted,
          fontSize: compact ? 12.5 : 12,
          fontWeight: active ? "600" : "500",
          maxWidth: 160,
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}

export function SessionMcpPopover({
  theme,
  compact,
  inSheet = false,
  open,
  mode,
  subtitle,
  isInitialLoading,
  error,
  banner,
  entries,
  injectedCount,
  skippedCount,
  sessionDisabledCount = 0,
  toggleableTotal = 0,
  settingsUnavailable,
  botSession = false,
  editable = false,
  locked = false,
  toggleableIds,
  sessionDisabledIds,
  profiles = [],
  matchedProfile = null,
  matchedProfileMissingCount = 0,
  matchedProfileAllMissing = false,
  appliedProfile = null,
  canUpdateAppliedProfile = false,
  appliedProfileMissingCount = 0,
  canSaveProfile = false,
  savingProfile = false,
  draftDefaultSourceProvider,
  runningProfileSource = null,
  runningProvider,
  native,
  onClose,
  onRetry,
  onOpenSettings,
  onToggleEntry,
  onApplyAllOn,
  onApplyProfile,
  onSaveProfile,
  onUpdateProfile,
}: {
  theme: Theme;
  compact: boolean;
  inSheet?: boolean;
  open: boolean;
  mode: DisplayMode;
  subtitle: string;
  isInitialLoading: boolean;
  error: boolean;
  banner: { tone: "neutral" | "warning" | "danger"; text: string; alert?: boolean } | null;
  entries: readonly SessionMcpEntry[];
  injectedCount: number;
  skippedCount: number;
  sessionDisabledCount?: number;
  toggleableTotal?: number;
  settingsUnavailable: boolean;
  botSession?: boolean;
  editable?: boolean;
  locked?: boolean;
  toggleableIds?: ReadonlySet<string>;
  sessionDisabledIds?: ReadonlySet<string>;
  profiles?: readonly Profile[];
  matchedProfile?: Profile | null;
  matchedProfileMissingCount?: number;
  matchedProfileAllMissing?: boolean;
  appliedProfile?: Profile | null;
  canUpdateAppliedProfile?: boolean;
  appliedProfileMissingCount?: number;
  canSaveProfile?: boolean;
  savingProfile?: boolean;
  draftDefaultSourceProvider?: string;
  runningProfileSource?: SessionProfileSource | null;
  runningProvider?: string;
  native: SessionNativeMcp;
  onClose: () => void;
  onRetry: () => void;
  onOpenSettings: () => void;
  onToggleEntry?: (id: string, enabled: boolean) => void;
  onApplyAllOn?: () => void;
  onApplyProfile?: (profile: Profile) => void;
  onSaveProfile?: (name: string) => Promise<SaveProfileError | undefined>;
  onUpdateProfile?: (original: Profile) => Promise<UpdateProfileError | undefined>;
}) {
  const { t } = useTranslation(messages);
  const { colors } = theme;
  const [saveOpen, setSaveOpen] = useState(false);
  const [profileName, setProfileName] = useState("");
  const [saveError, setSaveError] = useState<SaveProfileError | undefined>(undefined);
  const [updateConfirm, setUpdateConfirm] = useState<{ original: Profile; error?: UpdateProfileError } | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResetKey, setSearchResetKey] = useState(0);
  const pendingOpenSettingsRef = useRef(false);
  const onOpenSettingsRef = useRef(onOpenSettings);
  onOpenSettingsRef.current = onOpenSettings;

  useEffect(() => {
    if (open) pendingOpenSettingsRef.current = false;
  }, [open]);

  const handleModalContentUnmount = useCallback(() => {
    if (!pendingOpenSettingsRef.current) return;
    pendingOpenSettingsRef.current = false;
    onOpenSettingsRef.current();
  }, []);

  const isAllOn = sessionDisabledCount === 0 && matchedProfile === null;
  const saveDisabled = locked || !canSaveProfile || savingProfile || matchedProfile !== null || isAllOn;
  const updateTarget = updateConfirm?.original ?? (canUpdateAppliedProfile ? appliedProfile : null);
  const showUpdateButton = Boolean(updateTarget && onUpdateProfile);
  const updateDisabled = locked || !canSaveProfile || savingProfile;
  const showProfileBar = editable && !botSession && (toggleableTotal > 0 || draftDefaultSourceProvider !== undefined);
  const showProfileChips = profiles.length > 0 || !isAllOn;

  useEffect(() => {
    if (!open) {
      setSearchQuery("");
      // The modal can keep its content mounted during the exit animation.
      setSearchResetKey((key) => key + 1);
      setUpdateConfirm(null);
    }
  }, [open]);

  useEffect(() => {
    if (!open || locked || matchedProfile !== null || isAllOn) {
      setSaveOpen(false);
      setSaveError(undefined);
    }
  }, [open, locked, matchedProfile, isAllOn]);

  useEffect(() => {
    if (locked) setUpdateConfirm(null);
  }, [locked]);

  // If the user toggled switches back to match the exact original profile they opened confirm for, close confirm.
  useEffect(() => {
    if (!updateConfirm) return;
    if (matchedProfile?.id === updateConfirm.original.id && sameIdSet(matchedProfile.disabled, updateConfirm.original.disabled)) {
      setUpdateConfirm(null);
    }
  }, [updateConfirm, matchedProfile]);

  const statusBadgeLabel = matchedProfile
    ? matchedProfile.name
    : isAllOn
      ? t("sessionProfileAllOn")
      : t("sessionProfileCustom");

  const missingNote = matchedProfile && matchedProfileMissingCount > 0
    ? matchedProfileAllMissing
      ? t("sessionProfileAllMissing")
      : matchedProfileMissingCount === 1
        ? t("sessionProfileMissingOne")
        : t("sessionProfileMissingMany", { count: matchedProfileMissingCount })
    : null;

  const switchOnCount = Math.max(0, toggleableTotal - sessionDisabledCount);
  const saveSummary = switchOnCount === 0
    ? t("sessionProfileSaveSummaryAllOff", { off: sessionDisabledCount })
    : sessionDisabledCount === 0
      ? t("sessionProfileSaveSummaryAllOn", { on: switchOnCount })
      : t("sessionProfileSaveSummary", { on: switchOnCount, off: sessionDisabledCount });

  function handleSubmitSave() {
    if (savingProfile || locked || !onSaveProfile || isAllOn || matchedProfile !== null) return;
    const validationError = validateProfileName(profileName, profiles);
    if (validationError) {
      setSaveError(validationError);
      return;
    }
    setSaveError(undefined);
    void onSaveProfile(profileName.trim()).then((resultError) => {
      if (resultError) {
        setSaveError(resultError);
      } else {
        setProfileName("");
        setSaveError(undefined);
        setSaveOpen(false);
      }
    });
  }

  function handleConfirmUpdate() {
    if (!updateConfirm || savingProfile || locked || !onUpdateProfile) return;
    if (updateConfirm.error === "sessionProfileUpdateConflict") return;
    const target = updateConfirm.original;
    setUpdateConfirm({ original: target, error: undefined });
    void onUpdateProfile(target).then((resultError) => {
      if (resultError) {
        setUpdateConfirm((current) => current ? { ...current, error: resultError } : current);
      } else {
        setUpdateConfirm(null);
      }
    });
  }

  return (
    <Modal
      title={t("title")}
      icon={<Icon name="Cable" size={16} color={colors.foregroundMuted} />}
      open={open}
      onOpenChange={(next) => { if (!next) onClose(); }}
    >
      <Modal.Content contentContainerStyle={{ gap: 12, paddingHorizontal: 16, paddingVertical: 14 }}>
        <ModalUnmountObserver onUnmount={handleModalContentUnmount} />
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

            {mode === "exact" && !botSession && runningProfileSource ? (
              <View
                testID="session-mcp-running-profile-source"
                style={{
                  flexDirection: "row",
                  alignItems: "flex-start",
                  gap: 7,
                  backgroundColor: colors.surface0,
                  borderColor: colors.border,
                  borderWidth: 1,
                  borderRadius: 8,
                  paddingHorizontal: 10,
                  paddingVertical: 7,
                }}
              >
                <Icon name="Sparkles" size={13} color={colors.accent} />
                <Text style={{ color: colors.foreground, fontSize: 12, flex: 1 }}>
                  {t("sessionRunningAutoApplyProvider", {
                    profile: runningProfileSource.profileName,
                    provider: runningProvider ?? "",
                  })}
                </Text>
              </View>
            ) : null}

            {showProfileBar ? (
              <View
                testID="session-mcp-profile-bar"
                style={{
                  backgroundColor: colors.surface0,
                  borderColor: colors.border,
                  borderWidth: 1,
                  borderRadius: 10,
                  paddingHorizontal: 11,
                  paddingVertical: 10,
                  gap: 8,
                  opacity: locked ? 0.65 : 1,
                }}
              >
                <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1, minWidth: 0 }}>
                    <Text style={{ color: colors.foregroundMuted, fontSize: 11, fontWeight: "600", flexShrink: 0 }}>
                      {t("sessionProfileLabel")}
                    </Text>
                    <View
                      testID="session-mcp-profile-status"
                      style={{
                        backgroundColor: colors.surface2,
                        borderColor: matchedProfile ? colors.accent : colors.border,
                        borderWidth: 1,
                        borderRadius: 5,
                        paddingHorizontal: 7,
                        paddingVertical: 1,
                        flexShrink: 1,
                      }}
                    >
                      <Text
                        numberOfLines={1}
                        ellipsizeMode="tail"
                        style={{
                          color: isAllOn ? colors.foregroundMuted : colors.foreground,
                          fontSize: 11.5,
                          fontWeight: "600",
                        }}
                      >
                        {statusBadgeLabel}
                      </Text>
                    </View>
                  </View>

                  <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
                    {showUpdateButton && updateTarget ? (
                      <Pressable
                        testID="session-mcp-update-profile-open"
                        accessibilityRole="button"
                        accessibilityLabel={t("sessionProfileUpdateA11y", { name: updateTarget.name })}
                        accessibilityState={{ disabled: updateDisabled, expanded: Boolean(updateConfirm) }}
                        disabled={updateDisabled}
                        onPress={() => {
                          setSaveOpen(false);
                          setSaveError(undefined);
                          setUpdateConfirm((prev) => prev ? null : { original: updateTarget });
                        }}
                        style={({ pressed }) => ({
                          flexDirection: "row",
                          alignItems: "center",
                          gap: 5,
                          minHeight: compact ? 34 : 28,
                          paddingHorizontal: compact ? 10 : 8,
                          borderRadius: 7,
                          backgroundColor: pressed ? colors.surface2 : colors.surface1,
                          borderWidth: 1,
                          borderColor: colors.accent,
                          opacity: updateDisabled ? 0.45 : 1,
                          flexShrink: 0,
                        })}
                      >
                        <Icon name="RefreshCw" size={12} color={colors.accent} />
                        <Text
                          numberOfLines={1}
                          ellipsizeMode="tail"
                          style={{
                            color: colors.foreground,
                            fontSize: compact ? 12.5 : 12,
                            fontWeight: "600",
                            maxWidth: compact ? 145 : 128,
                          }}
                        >
                          {t("sessionProfileUpdate", { name: updateTarget.name })}
                        </Text>
                      </Pressable>
                    ) : null}

                    <Pressable
                      testID="session-mcp-save-profile-open"
                      accessibilityRole="button"
                      accessibilityLabel={t("sessionProfileSave")}
                      accessibilityState={{ disabled: saveDisabled, expanded: saveOpen }}
                      disabled={saveDisabled}
                      onPress={() => {
                        setUpdateConfirm(null);
                        setSaveOpen((prev) => !prev);
                        setSaveError(undefined);
                      }}
                      style={({ pressed }) => ({
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 5,
                        minHeight: compact ? 34 : 28,
                        paddingHorizontal: compact ? 10 : 8,
                        borderRadius: 7,
                        backgroundColor: pressed ? colors.surface2 : "transparent",
                        borderWidth: 1,
                        borderColor: colors.border,
                        opacity: saveDisabled ? 0.45 : 1,
                        flexShrink: 0,
                      })}
                    >
                      <Icon name="BookmarkPlus" size={13} color={colors.foregroundMuted} />
                      <Text style={{ color: colors.foregroundMuted, fontSize: compact ? 12.5 : 12, fontWeight: "600" }}>
                        {t("sessionProfileSave")}
                      </Text>
                    </Pressable>
                  </View>
                </View>

                {showProfileChips ? (
                  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                    <ProfileChip
                      theme={theme}
                      compact={compact}
                      label={t("sessionProfileAllOn")}
                      active={isAllOn}
                      disabled={locked}
                      chipId="session-mcp-profile-all-on"
                      onPress={() => {
                        if (isAllOn) return;
                        setUpdateConfirm(null);
                        onApplyAllOn?.();
                      }}
                    />
                    {profiles.map((profile) => (
                      <ProfileChip
                        key={profile.id}
                        theme={theme}
                        compact={compact}
                        label={profile.name}
                        active={matchedProfile?.id === profile.id}
                        modifiedSource={Boolean(canUpdateAppliedProfile && appliedProfile?.id === profile.id)}
                        disabled={locked}
                        chipId={`session-mcp-profile-${profile.id}`}
                        onPress={() => {
                          if (matchedProfile?.id === profile.id) return;
                          setUpdateConfirm(null);
                          onApplyProfile?.(profile);
                        }}
                      />
                    ))}
                  </View>
                ) : null}

                {draftDefaultSourceProvider ? (
                  <View
                    testID="session-mcp-draft-default-source"
                    style={{ flexDirection: "row", alignItems: "flex-start", gap: 5 }}
                  >
                    <Icon name="Sparkles" size={12} color={colors.accent} />
                    <Text style={{ color: colors.foregroundMuted, fontSize: 11.5, flex: 1 }}>
                      {t("sessionDraftDefaultSource", { provider: draftDefaultSourceProvider })}
                    </Text>
                  </View>
                ) : null}

                {missingNote ? (
                  <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 5 }}>
                    <Icon name="Info" size={12} color={colors.foregroundMuted} />
                    <Text style={{ color: colors.foregroundMuted, fontSize: 11.5, flex: 1 }}>
                      {missingNote}
                    </Text>
                  </View>
                ) : null}

                {updateConfirm && !locked ? (
                  <View
                    testID="session-mcp-update-profile-confirm"
                    style={{
                      backgroundColor: colors.surface2,
                      borderColor: colors.accent,
                      borderWidth: 1,
                      borderRadius: 8,
                      padding: 10,
                      gap: 8,
                    }}
                  >
                    <Text style={{ color: colors.foreground, fontSize: 12.5, fontWeight: "600" }}>
                      {t("sessionProfileUpdateConfirmTitle", { name: updateConfirm.original.name })}
                    </Text>
                    <Text style={{ color: colors.foreground, fontSize: 12 }}>
                      {t("sessionProfileUpdateConfirmBody", { summary: saveSummary })}
                    </Text>
                    {appliedProfileMissingCount > 0 ? (
                      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 5 }}>
                        <Icon name="Info" size={12} color={colors.foregroundMuted} />
                        <Text style={{ color: colors.foregroundMuted, fontSize: 11.5, flex: 1 }}>
                          {appliedProfileMissingCount === 1
                            ? t("sessionProfileUpdateCleanMissingOne")
                            : t("sessionProfileUpdateCleanMissingMany", { count: appliedProfileMissingCount })}
                        </Text>
                      </View>
                    ) : null}
                    {updateConfirm.error ? (
                      <Text accessibilityRole="alert" style={{ color: colors.statusDanger, fontSize: 12 }}>
                        {t(updateConfirm.error)}
                      </Text>
                    ) : null}
                    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                      <Pressable
                        testID="session-mcp-profile-update-submit"
                        accessibilityRole="button"
                        accessibilityLabel={t(savingProfile ? "saving" : "sessionProfileUpdateConfirmBtn")}
                        accessibilityState={{
                          disabled: savingProfile || updateConfirm.error === "sessionProfileUpdateConflict",
                        }}
                        disabled={savingProfile || updateConfirm.error === "sessionProfileUpdateConflict"}
                        onPress={handleConfirmUpdate}
                        style={({ pressed }) => ({
                          minHeight: compact ? 38 : 32,
                          paddingHorizontal: 12,
                          borderRadius: 7,
                          backgroundColor: colors.accent,
                          alignItems: "center",
                          justifyContent: "center",
                          opacity: (savingProfile || updateConfirm.error === "sessionProfileUpdateConflict") ? 0.5 : pressed ? 0.8 : 1,
                        })}
                      >
                        <Text style={{ color: colors.accentForeground, fontSize: 13, fontWeight: "600" }}>
                          {t(savingProfile ? "saving" : "sessionProfileUpdateConfirmBtn")}
                        </Text>
                      </Pressable>
                      <Pressable
                        testID="session-mcp-profile-update-cancel"
                        accessibilityRole="button"
                        accessibilityLabel={t("cancel")}
                        disabled={savingProfile}
                        onPress={() => setUpdateConfirm(null)}
                        style={({ pressed }) => ({
                          minHeight: compact ? 38 : 32,
                          paddingHorizontal: 12,
                          borderRadius: 7,
                          backgroundColor: colors.surface1,
                          borderColor: colors.border,
                          borderWidth: 1,
                          alignItems: "center",
                          justifyContent: "center",
                          opacity: savingProfile ? 0.5 : pressed ? 0.8 : 1,
                        })}
                      >
                        <Text style={{ color: colors.foreground, fontSize: 13, fontWeight: "600" }}>
                          {t("cancel")}
                        </Text>
                      </Pressable>
                    </View>
                  </View>
                ) : null}

                {saveOpen && !locked ? (
                  <View
                    testID="session-mcp-save-profile-form"
                    style={{
                      backgroundColor: colors.surface2,
                      borderColor: colors.border,
                      borderWidth: 1,
                      borderRadius: 8,
                      padding: 10,
                      gap: 8,
                    }}
                  >
                    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                      <Text style={{ color: colors.foreground, fontSize: 12.5, fontWeight: "600" }}>
                        {t("sessionProfileSaveTitle")}
                      </Text>
                      <Text style={{ color: colors.foregroundMuted, fontSize: 11.5 }}>
                        {saveSummary}
                      </Text>
                    </View>

                    <UncontrolledTextInput
                      testID="session-mcp-profile-name-input"
                      accessibilityLabel={t("profileName")}
                      autoCapitalize="none"
                      autoCorrect={false}
                      editable={!savingProfile}
                      placeholder={t("sessionProfileNamePlaceholder")}
                      placeholderTextColor={colors.foregroundMuted}
                      spellCheck={false}
                      defaultValue={profileName}
                      onChangeText={(next) => {
                        setProfileName(next);
                        if (saveError) setSaveError(undefined);
                      }}
                      style={{
                        color: colors.foreground,
                        backgroundColor: colors.surface1,
                        borderColor: colors.border,
                        borderWidth: 1,
                        borderRadius: 7,
                        minHeight: compact ? 40 : 36,
                        paddingHorizontal: 10,
                        paddingVertical: 6,
                        fontSize: 13,
                      }}
                    />

                    {saveError ? (
                      <Text accessibilityRole="alert" style={{ color: colors.statusDanger, fontSize: 12 }}>
                        {t(saveError)}
                      </Text>
                    ) : null}

                    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                      <Pressable
                        testID="session-mcp-profile-save-submit"
                        accessibilityRole="button"
                        accessibilityLabel={t(savingProfile ? "saving" : "save")}
                        disabled={savingProfile}
                        onPress={handleSubmitSave}
                        style={({ pressed }) => ({
                          minHeight: compact ? 38 : 32,
                          paddingHorizontal: 12,
                          borderRadius: 7,
                          backgroundColor: colors.accent,
                          alignItems: "center",
                          justifyContent: "center",
                          opacity: savingProfile ? 0.5 : pressed ? 0.8 : 1,
                        })}
                      >
                        <Text style={{ color: colors.accentForeground, fontSize: 13, fontWeight: "600" }}>
                          {t(savingProfile ? "saving" : "save")}
                        </Text>
                      </Pressable>
                      <Pressable
                        testID="session-mcp-profile-save-cancel"
                        accessibilityRole="button"
                        accessibilityLabel={t("cancel")}
                        disabled={savingProfile}
                        onPress={() => {
                          setSaveOpen(false);
                          setSaveError(undefined);
                        }}
                        style={({ pressed }) => ({
                          minHeight: compact ? 38 : 32,
                          paddingHorizontal: 12,
                          borderRadius: 7,
                          backgroundColor: colors.surface1,
                          borderColor: colors.border,
                          borderWidth: 1,
                          alignItems: "center",
                          justifyContent: "center",
                          opacity: savingProfile ? 0.5 : pressed ? 0.8 : 1,
                        })}
                      >
                        <Text style={{ color: colors.foreground, fontSize: 13, fontWeight: "600" }}>
                          {t("cancel")}
                        </Text>
                      </Pressable>
                    </View>
                  </View>
                ) : null}
              </View>
            ) : null}

            {!botSession ? (
              <>
                <PluginInjectedList
                  theme={theme}
                  compact={compact}
                  mode={mode}
                  entries={entries}
                  injectedCount={injectedCount}
                  skippedCount={skippedCount}
                  sessionDisabledCount={sessionDisabledCount}
                  settingsUnavailable={settingsUnavailable}
                  editable={editable}
                  locked={locked}
                  toggleableIds={toggleableIds}
                  sessionDisabledIds={sessionDisabledIds}
                  searchQuery={searchQuery}
                  searchResetKey={searchResetKey}
                  onSearchChange={setSearchQuery}
                  onToggleEntry={onToggleEntry}
                />

                <View style={{ height: 1, backgroundColor: colors.border }} />
              </>
            ) : null}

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

        {inSheet ? (
          <View
            testID="session-mcp-settings-path-hint"
            style={{
              borderTopWidth: 1,
              borderTopColor: colors.border,
              paddingTop: 10,
              flexDirection: "row",
              alignItems: "center",
              gap: 7,
            }}
          >
            <Icon name="Settings" size={14} color={colors.foregroundMuted} />
            <Text style={{ color: colors.foregroundMuted, fontSize: compact ? 13 : 12, flex: 1 }}>
              {t("sessionSettingsPathHint")}
            </Text>
          </View>
        ) : (
          <View style={{ borderTopWidth: 1, borderTopColor: colors.border, paddingTop: 4 }}>
            <Pressable
              testID="session-mcp-open-settings"
              accessibilityRole="button"
              accessibilityLabel={t("openSettings")}
              onPress={() => {
                pendingOpenSettingsRef.current = true;
                onClose();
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
        )}
      </Modal.Content>
    </Modal>
  );
}
