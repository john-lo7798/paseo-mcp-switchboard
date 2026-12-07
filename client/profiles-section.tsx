import { useTranslation } from "@getpaseo/plugin/client";
import { Icon, Modal, ScrollView, SettingsCard, SettingsSection, useToast } from "@getpaseo/plugin/client/ui";
import { type ReactNode, useRef, useState } from "react";
import { Platform, Pressable, Text, useWindowDimensions, View, type ViewStyle } from "react-native";
import type { Profile, SwitchboardValues } from "../shared/switchboard.ts";
import { ActionButton, Callout, ConfirmModal, EntryToggle, Field, SearchInput, UncontrolledTextInput, type Theme } from "./controls";
import { messages } from "./messages";
import {
  buildProfileDisabledForSettingsEdit,
  countMissingServers,
  countProfileBindings,
  createProfileId,
  describeProfileTargets,
  filterServersByQuery,
  findMatchedProfile,
  listProfileSwitchItems,
  PROFILE_NAME_MAX,
  type ProfileNameError,
  type ProfileSwitchItem,
  profileSnapshot,
  sameIdSet,
  SERVER_SEARCH_THRESHOLD,
  validateProfileName,
} from "./profiles";

const EMPTY_ID_SET: ReadonlySet<string> = new Set();
const NAME_CHAR_COUNT_THRESHOLD = 32;

type ProfileDialog =
  | {
      kind: "create";
      name: string;
      nameTouched: boolean;
      disabledIds: ReadonlySet<string>;
      search: string;
      error?: "dialogSaveError";
    }
  | {
      kind: "editSwitches";
      profile: Profile;
      disabledIds: ReadonlySet<string>;
      search: string;
      error?: "profileEditConflict" | "dialogSaveError";
    }
  | {
      kind: "rename";
      profile: Profile;
      value: string;
      error?: ProfileNameError | "profileEditConflict" | "dialogSaveError";
    }
  | {
      kind: "delete";
      profile: Profile;
      error?: "profileDeleteConflict" | "dialogSaveError";
    };

function switchItemTypeKey(kind: ProfileSwitchItem["kind"]) {
  if (kind === "oauth") return "sessionTypeOAuth" as const;
  if (kind === "composio") return "sessionTypeComposio" as const;
  return "sessionTypeStandard" as const;
}

function ProfileSwitchList({
  theme,
  compact,
  visibleItems,
  disabledIds,
  originalDisabledSet,
  interactionDisabled,
  maxHeight,
  onToggleItem,
}: {
  theme: Theme;
  compact: boolean;
  visibleItems: readonly ProfileSwitchItem[];
  disabledIds: ReadonlySet<string>;
  originalDisabledSet: ReadonlySet<string>;
  interactionDisabled: boolean;
  maxHeight: number;
  onToggleItem: (id: string) => void;
}) {
  const { t } = useTranslation(messages);
  const { colors } = theme;
  return (
    <ScrollView
      style={{ maxHeight }}
      contentContainerStyle={{
        backgroundColor: colors.surface0,
        borderColor: colors.border,
        borderWidth: 1,
        borderRadius: 10,
        paddingHorizontal: 12,
      }}
    >
      {visibleItems.length === 0 ? (
        <Text
          testID="profile-switches-search-empty"
          style={{ color: colors.foregroundMuted, fontSize: 12.5, paddingVertical: 14 }}
        >
          {t("noMatchingServers")}
        </Text>
      ) : (
        visibleItems.map((item, index) => {
          const globallyOff = !item.enabled;
          const isOff = globallyOff
            ? originalDisabledSet.has(item.id)
            : disabledIds.has(item.id);
          const rowDisabled = globallyOff || interactionDisabled;
          const subHint = globallyOff
            ? t(isOff ? "profileSwitchGloballyAndProfileOffHint" : "profileSwitchGloballyOffHint")
            : isOff
              ? t("profileSwitchOffHint")
              : null;

          return (
            <View
              key={`${item.kind}:${item.id}`}
              testID={`profile-switch-row-${item.id}`}
              style={{
                paddingVertical: compact ? 10 : 9,
                borderTopWidth: index === 0 ? 0 : 1,
                borderTopColor: colors.border,
                gap: 3,
                opacity: globallyOff ? 0.6 : isOff ? 0.74 : 1,
              }}
            >
              <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
                  <Text
                    numberOfLines={1}
                    ellipsizeMode="tail"
                    style={{ color: colors.foreground, fontSize: 13.5, fontWeight: "600", flexShrink: 1 }}
                  >
                    {item.name}
                  </Text>
                  <View
                    style={{
                      backgroundColor: colors.surface2,
                      borderColor: colors.border,
                      borderWidth: 1,
                      borderRadius: 4,
                      paddingHorizontal: 5,
                      paddingVertical: 1,
                      flexShrink: 0,
                    }}
                  >
                    <Text style={{ color: colors.foregroundMuted, fontSize: 10.5, fontWeight: "500" }}>
                      {t(switchItemTypeKey(item.kind))}
                    </Text>
                  </View>
                </View>
                <EntryToggle
                  theme={theme}
                  checked={!isOff}
                  disabled={rowDisabled}
                  compact={compact}
                  switchId={`profile-switch-${item.id}`}
                  accessibilityLabel={t("profileSwitchA11y", { name: item.name })}
                  onToggle={() => {
                    if (!rowDisabled) onToggleItem(item.id);
                  }}
                />
              </View>
              {subHint ? (
                <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
                  {subHint}
                </Text>
              ) : null}
            </View>
          );
        })
      )}
    </ScrollView>
  );
}

function ProfileSwitchesModal({
  theme,
  compact,
  title,
  busy,
  onClose,
  switchItems,
  visibleItems,
  disabledIds,
  originalDisabledSet,
  interactionDisabled,
  listMaxHeight,
  contentContainerStyle,
  topContent,
  summaryText,
  hintText,
  resetDisabled,
  onResetAllOn,
  showSearch,
  search,
  onSearchChange,
  onToggleItem,
  emptyHintText,
  bottomContent,
  showSaveButton,
  saveDisabled,
  onSave,
  closeLabel,
}: {
  theme: Theme;
  compact: boolean;
  title: string;
  busy: boolean;
  onClose: () => void;
  switchItems: readonly ProfileSwitchItem[];
  visibleItems: readonly ProfileSwitchItem[];
  disabledIds: ReadonlySet<string>;
  originalDisabledSet: ReadonlySet<string>;
  interactionDisabled: boolean;
  listMaxHeight: number;
  contentContainerStyle?: ViewStyle;
  topContent?: ReactNode;
  summaryText: string;
  hintText: string;
  resetDisabled: boolean;
  onResetAllOn: () => void;
  showSearch: boolean;
  search: string;
  onSearchChange: (value: string) => void;
  onToggleItem: (id: string) => void;
  emptyHintText: string;
  bottomContent?: ReactNode;
  showSaveButton: boolean;
  saveDisabled: boolean;
  onSave: () => void;
  closeLabel: string;
}) {
  const { t } = useTranslation(messages);
  const { colors } = theme;
  return (
    <Modal
      title={title}
      open
      onOpenChange={(next) => { if (!next) onClose(); }}
    >
      <Modal.Content scrollable={Platform.OS === "web" && !compact} contentContainerStyle={contentContainerStyle}>
        {switchItems.length > 0 ? (
          <>
            {topContent}
            <View style={{ gap: 4 }}>
              <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                <Text style={{ color: colors.foreground, fontSize: 13, fontWeight: "600" }}>
                  {summaryText}
                </Text>
                <Pressable
                  testID="profile-switches-reset-all-on"
                  accessibilityRole="button"
                  accessibilityLabel={t("profileSwitchResetAllOn")}
                  accessibilityState={{ disabled: resetDisabled }}
                  disabled={resetDisabled}
                  hitSlop={6}
                  onPress={onResetAllOn}
                  style={({ pressed }) => ({
                    paddingHorizontal: 4,
                    paddingVertical: 2,
                    opacity: resetDisabled ? 0.4 : pressed ? 0.7 : 1,
                  })}
                >
                  <Text style={{ color: colors.accent, fontSize: 12.5, fontWeight: "600" }}>
                    {t("profileSwitchResetAllOn")}
                  </Text>
                </Pressable>
              </View>
              <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
                {hintText}
              </Text>
            </View>

            {showSearch ? (
              <SearchInput
                theme={theme}
                compact={compact}
                testID="profile-switches-search"
                value={search}
                placeholder={t("searchServersPlaceholder")}
                accessibilityLabel={t("searchServersA11y")}
                clearLabel={t("clearSearch")}
                disabled={busy}
                onChangeText={onSearchChange}
              />
            ) : null}

            <ProfileSwitchList
              theme={theme}
              compact={compact}
              visibleItems={visibleItems}
              disabledIds={disabledIds}
              originalDisabledSet={originalDisabledSet}
              interactionDisabled={interactionDisabled}
              maxHeight={listMaxHeight}
              onToggleItem={onToggleItem}
            />
          </>
        ) : (
          <View
            testID="profile-switches-no-servers"
            style={{
              backgroundColor: colors.surface0,
              borderColor: colors.border,
              borderWidth: 1,
              borderRadius: 10,
              padding: 14,
              gap: 4,
            }}
          >
            <Text style={{ color: colors.foreground, fontSize: 13.5, fontWeight: "600" }}>
              {t("profileEditNoServersTitle")}
            </Text>
            <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
              {emptyHintText}
            </Text>
          </View>
        )}

        {bottomContent}

        <View
          style={{
            flexDirection: "row",
            flexWrap: "wrap",
            gap: 8,
            flexShrink: 0,
            borderTopWidth: 1,
            borderTopColor: colors.border,
            paddingTop: 12,
          }}
        >
          {showSaveButton ? (
            <ActionButton
              theme={theme}
              tone="primary"
              label={t(busy ? "saving" : "save")}
              disabled={saveDisabled}
              onPress={onSave}
            />
          ) : null}
          <ActionButton
            theme={theme}
            label={closeLabel}
            disabled={busy}
            onPress={onClose}
          />
        </View>
      </Modal.Content>
    </Modal>
  );
}

export function ProfilesSection({
  theme,
  compact,
  values,
  busy,
  onSaveProfiles,
}: {
  theme: Theme;
  compact: boolean;
  values: SwitchboardValues;
  busy: boolean;
  onSaveProfiles: (profiles: Profile[]) => Promise<boolean>;
}) {
  const { t } = useTranslation(messages);
  const toast = useToast();
  const { colors } = theme;
  const { profiles } = values;
  const { height: windowHeight } = useWindowDimensions();
  const [dialog, setDialog] = useState<ProfileDialog | null>(null);
  const dialogRef = useRef<ProfileDialog | null>(null);
  dialogRef.current = dialog;
  const [createNameFocused, setCreateNameFocused] = useState(false);

  const switchItems = listProfileSwitchItems(values);
  const existingServerIds = new Set(switchItems.map((item) => item.id));
  const toggleableIds = new Set(switchItems.filter((item) => item.enabled).map((item) => item.id));

  function closeDialog() {
    dialogRef.current = null;
    setDialog(null);
  }

  function matchesSavedProfile(original: Profile) {
    const current = profiles.find(({ id }) => id === original.id);
    return current !== undefined && profileSnapshot(current) === profileSnapshot(original);
  }

  function submitCreate() {
    if (!dialog || dialog.kind !== "create" || busy) return;
    const nameError = validateProfileName(dialog.name, profiles);
    if (nameError) {
      if (!dialog.nameTouched) {
        setDialog({ ...dialog, nameTouched: true });
      }
      return;
    }
    const effectiveDisabled = switchItems
      .filter((item) => item.enabled && dialog.disabledIds.has(item.id))
      .map((item) => item.id);
    if (switchItems.length === 0 || toggleableIds.size === 0 || effectiveDisabled.length === 0) return;
    if (findMatchedProfile(effectiveDisabled, profiles, toggleableIds) !== null) return;
    const created: Profile = {
      id: createProfileId(new Set(profiles.map((profile) => profile.id))),
      name: dialog.name.trim(),
      disabled: effectiveDisabled,
    };
    setDialog({ ...dialog, error: undefined });
    void onSaveProfiles([...profiles, created]).then((ok) => {
      if (ok) {
        closeDialog();
      } else if (dialogRef.current?.kind === "create") {
        setDialog((current) => current?.kind === "create" ? { ...current, error: "dialogSaveError" } : current);
      } else {
        toast.show(t("saveError"), { variant: "error" });
      }
    });
  }

  function submitEditSwitches() {
    if (!dialog || dialog.kind !== "editSwitches" || busy || dialog.error === "profileEditConflict") return;
    if (!matchesSavedProfile(dialog.profile)) {
      setDialog({ ...dialog, error: "profileEditConflict" });
      return;
    }
    const nextDisabled = buildProfileDisabledForSettingsEdit(dialog.profile, switchItems, dialog.disabledIds);
    const missingCount = countMissingServers(dialog.profile, existingServerIds);
    if (missingCount === 0 && sameIdSet(nextDisabled, dialog.profile.disabled)) {
      closeDialog();
      return;
    }
    setDialog({ ...dialog, error: undefined });
    void onSaveProfiles(
      profiles.map((profile) => profile.id === dialog.profile.id ? { ...profile, disabled: nextDisabled } : profile),
    ).then((ok) => {
      if (ok) {
        closeDialog();
      } else if (dialogRef.current?.kind === "editSwitches") {
        setDialog((current) => current?.kind === "editSwitches" ? { ...current, error: "dialogSaveError" } : current);
      } else {
        toast.show(t("saveError"), { variant: "error" });
      }
    });
  }

  function submitRename() {
    if (!dialog || dialog.kind !== "rename" || busy || dialog.error === "profileEditConflict") return;
    if (!matchesSavedProfile(dialog.profile)) {
      setDialog({ ...dialog, error: "profileEditConflict" });
      return;
    }
    const nameError = validateProfileName(dialog.value, profiles, dialog.profile.id);
    if (nameError) {
      setDialog({ ...dialog, error: nameError });
      return;
    }
    const trimmed = dialog.value.trim();
    if (trimmed === dialog.profile.name) {
      setDialog(null);
      return;
    }
    setDialog({ ...dialog, error: undefined });
    void onSaveProfiles(
      profiles.map((profile) => profile.id === dialog.profile.id ? { ...profile, name: trimmed } : profile),
    ).then((ok) => {
      if (ok) setDialog(null);
      else setDialog((current) => current?.kind === "rename" ? { ...current, error: "dialogSaveError" } : current);
    });
  }

  function submitDelete() {
    if (!dialog || dialog.kind !== "delete" || busy || dialog.error === "profileDeleteConflict") return;
    if (!matchesSavedProfile(dialog.profile)) {
      setDialog({ ...dialog, error: "profileDeleteConflict" });
      return;
    }
    setDialog({ ...dialog, error: undefined });
    void onSaveProfiles(profiles.filter(({ id }) => id !== dialog.profile.id)).then((ok) => {
      if (ok) setDialog(null);
      else setDialog((current) => current?.kind === "delete" ? { ...current, error: "dialogSaveError" } : current);
    });
  }

  return (
    <SettingsSection title={t("profiles")}>
      {profiles.length === 0 ? (
        <Text testID="profiles-empty" style={{ color: colors.foregroundMuted }}>
          {t("profilesEmpty")}
        </Text>
      ) : (
        <SettingsCard>
          {profiles.map((profile, index) => {
            const { existingNames, missingCount } = describeProfileTargets(profile, values);
            const summaryText = existingNames.length === 0
              ? t("profileSummaryAllOn")
              : existingNames.length <= 3
                ? t("profileSummaryOff", { count: existingNames.length, names: existingNames.join(", ") })
                : t("profileSummaryOffMore", {
                    count: existingNames.length,
                    names: existingNames.slice(0, 3).join(", "),
                    more: existingNames.length - 3,
                  });
            const missingText = missingCount > 0
              ? existingNames.length === 0
                ? t("profileAllMissing")
                : missingCount === 1
                  ? t("profileMissingOne")
                  : t("profileMissingMany", { count: missingCount })
              : null;

            return (
              <View
                key={profile.id}
                testID={`profile-row-${profile.id}`}
                style={{
                  paddingHorizontal: 14,
                  paddingVertical: 12,
                  borderTopWidth: index === 0 ? 0 : 1,
                  borderTopColor: colors.border,
                  flexDirection: compact ? "column" : "row",
                  alignItems: compact ? "stretch" : "center",
                  justifyContent: "space-between",
                  gap: compact ? 10 : 12,
                }}
              >
                <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
                  <Text
                    numberOfLines={1}
                    ellipsizeMode="tail"
                    style={{ color: colors.foreground, fontSize: 14.5, fontWeight: "600" }}
                  >
                    {profile.name}
                  </Text>
                  <Text style={{ color: colors.foregroundMuted, fontSize: 12.5 }}>
                    {summaryText}
                  </Text>
                  {missingText ? (
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 5, marginTop: 1 }}>
                      <Icon name="TriangleAlert" size={12} color={colors.statusWarning} />
                      <Text style={{ color: colors.statusWarning, fontSize: 12, flex: 1 }}>
                        {missingText}
                      </Text>
                    </View>
                  ) : null}
                </View>

                <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6, flexShrink: 0 }}>
                  <ActionButton
                    theme={theme}
                    size="compact"
                    variant="ghost"
                    icon="SlidersHorizontal"
                    label={t("editSwitches")}
                    accessibilityLabel={t("editSwitchesNamed", { name: profile.name })}
                    disabled={busy}
                    onPress={() => setDialog({
                      kind: "editSwitches",
                      profile,
                      disabledIds: new Set(profile.disabled),
                      search: "",
                    })}
                  />
                  <ActionButton
                    theme={theme}
                    size="compact"
                    variant="ghost"
                    icon="Pencil"
                    label={t("rename")}
                    accessibilityLabel={t("renameNamed", { name: profile.name })}
                    disabled={busy}
                    onPress={() => setDialog({ kind: "rename", profile, value: profile.name })}
                  />
                  <ActionButton
                    theme={theme}
                    size="compact"
                    variant="ghost"
                    tone="danger"
                    icon="Trash2"
                    label={t("remove")}
                    accessibilityLabel={t("removeNamed", { name: profile.name })}
                    disabled={busy}
                    onPress={() => setDialog({ kind: "delete", profile })}
                  />
                </View>
              </View>
            );
          })}
        </SettingsCard>
      )}

      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        <ActionButton
          theme={theme}
          icon="Plus"
          label={t("createProfile")}
          disabled={busy}
          onPress={() => {
            setCreateNameFocused(false);
            setDialog({
              kind: "create",
              name: "",
              nameTouched: false,
              disabledIds: new Set(),
              search: "",
            });
          }}
        />
      </View>

      {dialog?.kind === "create" ? (() => {
        const effectiveDisabled = switchItems
          .filter((item) => item.enabled && dialog.disabledIds.has(item.id))
          .map((item) => item.id);
        const offCount = effectiveDisabled.length;
        const onCount = switchItems.length - offCount;
        const matchedProfile = findMatchedProfile(effectiveDisabled, profiles, toggleableIds);
        const nameError = validateProfileName(dialog.name, profiles);
        const trimmedLength = dialog.name.trim().length;
        const showNameError = Boolean(nameError && (nameError !== "profileNameEmpty" || dialog.nameTouched));
        const showCharCount = trimmedLength >= NAME_CHAR_COUNT_THRESHOLD;
        const showSearch = switchItems.length >= SERVER_SEARCH_THRESHOLD;
        const visibleItems = showSearch ? filterServersByQuery(switchItems, dialog.search) : switchItems;
        const summaryText = offCount === 0
          ? t("profileSwitchesSummaryAllOn", { on: onCount })
          : onCount === 0
            ? t("profileSwitchesSummaryAllOff", { off: offCount })
            : t("profileSwitchesSummary", { on: onCount, off: offCount });
        const listMaxHeight = Math.max(160, Math.min(300, Math.floor(windowHeight * (compact ? 0.30 : 0.38))));
        const canSave = !busy
          && switchItems.length > 0
          && toggleableIds.size > 0
          && nameError === undefined
          && offCount > 0
          && matchedProfile === null;

        return (
          <ProfileSwitchesModal
            theme={theme}
            compact={compact}
            title={t("createProfile")}
            busy={busy}
            onClose={closeDialog}
            switchItems={switchItems}
            visibleItems={visibleItems}
            disabledIds={dialog.disabledIds}
            originalDisabledSet={EMPTY_ID_SET}
            interactionDisabled={busy}
            listMaxHeight={listMaxHeight}
            contentContainerStyle={compact ? { gap: 10, paddingHorizontal: 16, paddingVertical: 12 } : undefined}
            topContent={(
              <View style={{ gap: 5 }}>
                <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                  <Text style={{ color: colors.foreground, fontSize: 13, fontWeight: "600" }}>
                    {t("profileName")}
                  </Text>
                  {showCharCount ? (
                    <Text
                      testID="profile-create-name-count"
                      style={{
                        color: trimmedLength > PROFILE_NAME_MAX ? colors.statusDanger : colors.foregroundMuted,
                        fontSize: 11.5,
                        fontWeight: trimmedLength > PROFILE_NAME_MAX ? "600" : "400",
                      }}
                    >
                      {`${trimmedLength} / ${PROFILE_NAME_MAX}`}
                    </Text>
                  ) : null}
                </View>
                <UncontrolledTextInput
                  testID="profile-create-name-input"
                  accessibilityLabel={t("profileName")}
                  autoFocus={!compact}
                  autoCapitalize="none"
                  autoCorrect={false}
                  editable={!busy}
                  placeholder={t("sessionProfileNamePlaceholder")}
                  placeholderTextColor={colors.foregroundMuted}
                  returnKeyType={canSave ? "done" : "default"}
                  spellCheck={false}
                  defaultValue={dialog.name}
                  onFocus={() => setCreateNameFocused(true)}
                  onBlur={() => {
                    setCreateNameFocused(false);
                    setDialog((current) => current?.kind === "create"
                      ? { ...current, nameTouched: true }
                      : current);
                  }}
                  onChangeText={(name) => {
                    setDialog((current) => current?.kind === "create"
                      ? { ...current, name, nameTouched: true, error: undefined }
                      : current);
                  }}
                  onSubmitEditing={submitCreate}
                  style={{
                    color: colors.foreground,
                    backgroundColor: colors.surface1,
                    borderColor: showNameError
                      ? colors.statusDanger
                      : createNameFocused && !busy
                        ? colors.accent
                        : colors.border,
                    borderWidth: 1,
                    borderRadius: 8,
                    minHeight: compact ? 42 : 40,
                    paddingHorizontal: 10,
                    paddingVertical: 8,
                    fontSize: 13.5,
                    outlineWidth: 0,
                    outlineColor: "transparent",
                  }}
                />
                {showNameError && nameError ? (
                  <Text
                    testID="profile-create-name-error"
                    accessibilityRole="alert"
                    style={{ color: colors.statusDanger, fontSize: 12 }}
                  >
                    {t(nameError)}
                  </Text>
                ) : null}
              </View>
            )}
            summaryText={summaryText}
            hintText={t("profileCreateHint")}
            resetDisabled={busy || offCount === 0}
            onResetAllOn={() => {
              setDialog((current) => current?.kind === "create"
                ? { ...current, disabledIds: new Set(), error: undefined }
                : current);
            }}
            showSearch={showSearch}
            search={dialog.search}
            onSearchChange={(search) => {
              setDialog((current) => current?.kind === "create"
                ? { ...current, search }
                : current);
            }}
            onToggleItem={(id) => {
              setDialog((current) => {
                if (current?.kind !== "create") return current;
                const next = new Set(current.disabledIds);
                if (next.has(id)) next.delete(id);
                else next.add(id);
                return { ...current, disabledIds: next, error: undefined };
              });
            }}
            emptyHintText={t("profileCreateNoServersHint")}
            bottomContent={switchItems.length > 0 ? (
              <>
                {toggleableIds.size === 0 ? (
                  <View
                    testID="profile-create-status-hint"
                    style={{ flexDirection: "row", alignItems: "flex-start", gap: 6 }}
                  >
                    <Icon name="Info" size={13} color={colors.foregroundMuted} />
                    <Text style={{ color: colors.foregroundMuted, fontSize: 12, flex: 1 }}>
                      {t("profileCreateNoEnabledServersHint")}
                    </Text>
                  </View>
                ) : matchedProfile ? (
                  <View
                    testID="profile-create-status-hint"
                    style={{ flexDirection: "row", alignItems: "flex-start", gap: 6 }}
                  >
                    <Icon name="TriangleAlert" size={13} color={colors.statusWarning} />
                    <Text style={{ color: colors.statusWarning, fontSize: 12, flex: 1 }}>
                      {t("profileCreateDuplicateSwitchesHint", { name: matchedProfile.name })}
                    </Text>
                  </View>
                ) : offCount === 0 ? (
                  <View
                    testID="profile-create-status-hint"
                    style={{ flexDirection: "row", alignItems: "flex-start", gap: 6 }}
                  >
                    <Icon name="Info" size={13} color={colors.foregroundMuted} />
                    <Text style={{ color: colors.foregroundMuted, fontSize: 12, flex: 1 }}>
                      {t("profileCreateAllOnHint")}
                    </Text>
                  </View>
                ) : null}
                {dialog.error ? (
                  <Text accessibilityRole="alert" style={{ color: colors.statusDanger }}>
                    {t(dialog.error)}
                  </Text>
                ) : null}
              </>
            ) : null}
            showSaveButton={switchItems.length > 0}
            saveDisabled={!canSave}
            onSave={submitCreate}
            closeLabel={t(switchItems.length === 0 ? "close" : "cancel")}
          />
        );
      })() : dialog?.kind === "editSwitches" ? (() => {
        const isConflict = dialog.error === "profileEditConflict";
        const originalDisabledSet = new Set(dialog.profile.disabled);
        const effectiveDisabled = buildProfileDisabledForSettingsEdit(dialog.profile, switchItems, dialog.disabledIds);
        const missingCount = countMissingServers(dialog.profile, existingServerIds);
        const offCount = effectiveDisabled.length;
        const onCount = switchItems.length - offCount;
        const enabledOffCount = switchItems.filter((item) => item.enabled && dialog.disabledIds.has(item.id)).length;
        const hasPendingChange = missingCount > 0 || !sameIdSet(effectiveDisabled, dialog.profile.disabled);
        const showSearch = switchItems.length >= SERVER_SEARCH_THRESHOLD;
        const visibleItems = showSearch ? filterServersByQuery(switchItems, dialog.search) : switchItems;
        const summaryText = offCount === 0
          ? t("profileSwitchesSummaryAllOn", { on: onCount })
          : onCount === 0
            ? t("profileSwitchesSummaryAllOff", { off: offCount })
            : t("profileSwitchesSummary", { on: onCount, off: offCount });
        const missingText = missingCount === 1
          ? t("profileEditMissingOne")
          : missingCount > 1
            ? t("profileEditMissingMany", { count: missingCount })
            : null;
        const listMaxHeight = Math.max(180, Math.min(340, Math.floor(windowHeight * (compact ? 0.36 : 0.44))));
        const saveDisabled = busy || isConflict || !hasPendingChange;

        return (
          <ProfileSwitchesModal
            theme={theme}
            compact={compact}
            title={t("editProfileSwitchesTitle", { name: dialog.profile.name })}
            busy={busy}
            onClose={closeDialog}
            switchItems={switchItems}
            visibleItems={visibleItems}
            disabledIds={dialog.disabledIds}
            originalDisabledSet={originalDisabledSet}
            interactionDisabled={busy || isConflict}
            listMaxHeight={listMaxHeight}
            summaryText={summaryText}
            hintText={t("profileSwitchesHint")}
            resetDisabled={busy || isConflict || enabledOffCount === 0}
            onResetAllOn={() => {
              setDialog((current) => current?.kind === "editSwitches"
                ? {
                    ...current,
                    disabledIds: new Set(),
                    error: current.error === "profileEditConflict" ? current.error : undefined,
                  }
                : current);
            }}
            showSearch={showSearch}
            search={dialog.search}
            onSearchChange={(search) => {
              setDialog((current) => current?.kind === "editSwitches"
                ? { ...current, search }
                : current);
            }}
            onToggleItem={(id) => {
              setDialog((current) => {
                if (current?.kind !== "editSwitches") return current;
                const next = new Set(current.disabledIds);
                if (next.has(id)) next.delete(id);
                else next.add(id);
                return {
                  ...current,
                  disabledIds: next,
                  error: current.error === "profileEditConflict" ? current.error : undefined,
                };
              });
            }}
            emptyHintText={t("profileEditNoServersHint")}
            bottomContent={(
              <>
                {missingText ? (
                  <Callout theme={theme} tone="neutral" surface="surface2">
                    <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 7 }}>
                      <Icon name="Info" size={14} color={colors.foregroundMuted} />
                      <Text style={{ color: colors.foregroundMuted, fontSize: 12, flex: 1 }}>
                        {missingText}
                      </Text>
                    </View>
                  </Callout>
                ) : null}
                {dialog.error ? (
                  <Text accessibilityRole="alert" style={{ color: colors.statusDanger }}>
                    {t(dialog.error)}
                  </Text>
                ) : null}
              </>
            )}
            showSaveButton
            saveDisabled={saveDisabled}
            onSave={submitEditSwitches}
            closeLabel={t(switchItems.length === 0 && missingCount === 0 ? "close" : "cancel")}
          />
        );
      })() : dialog?.kind === "rename" ? (
        <Modal
          title={t("renameProfile")}
          open
          onOpenChange={(next) => { if (!next && !busy) setDialog(null); }}
        >
          <Modal.Content>
            <Field
              theme={theme}
              label={t("profileName")}
              value={dialog.value}
              disabled={busy}
              onChangeText={(value) => {
                setDialog((current) => current?.kind === "rename"
                  ? { ...current, value, error: current.error === "profileEditConflict" ? current.error : undefined }
                  : current);
              }}
            />
            {dialog.error ? (
              <Text accessibilityRole="alert" style={{ color: colors.statusDanger }}>
                {t(dialog.error)}
              </Text>
            ) : null}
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
                tone="primary"
                label={t(busy ? "saving" : "save")}
                disabled={busy || dialog.error === "profileEditConflict"}
                onPress={submitRename}
              />
              <ActionButton
                theme={theme}
                label={t("cancel")}
                disabled={busy}
                onPress={() => setDialog(null)}
              />
            </View>
          </Modal.Content>
        </Modal>
      ) : dialog?.kind === "delete" ? (() => {
        const bindingCount = countProfileBindings(dialog.profile.id, values);
        const deleteBody = bindingCount > 0
          ? `${t("profileDeleteConfirmBody", { name: dialog.profile.name })} ${t(
              bindingCount === 1 ? "profileDeleteBindingsHintOne" : "profileDeleteBindingsHintMany",
              { count: bindingCount },
            )}`
          : t("profileDeleteConfirmBody", { name: dialog.profile.name });
        return (
          <ConfirmModal
            theme={theme}
            title={t("removeNamed", { name: dialog.profile.name })}
            open
            body={deleteBody}
            bodyTone="none"
            error={dialog.error ? t(dialog.error) : undefined}
            confirmLabel={t(busy ? "saving" : "remove")}
            confirmDisabled={dialog.error === "profileDeleteConflict"}
            cancelLabel={t("cancel")}
            busy={busy}
            onCancel={() => setDialog(null)}
            onConfirm={submitDelete}
          />
        );
      })() : null}
    </SettingsSection>
  );
}
