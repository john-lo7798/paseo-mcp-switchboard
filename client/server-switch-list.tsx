import { useTranslation } from "@getpaseo/plugin/client";
import { ScrollView } from "@getpaseo/plugin/client/ui";
import { Text, View } from "react-native";
import { EntryToggle, type Theme } from "./controls";
import { messages } from "./messages";
import type { ProfileSwitchItem } from "./profiles";

type ServerSwitchRow = Pick<ProfileSwitchItem, "id" | "name" | "kind"> & {
  checked: boolean;
  disabled: boolean;
  opacity: number;
  hint: string | null;
  label: string;
};

function switchItemTypeKey(kind: ProfileSwitchItem["kind"]) {
  if (kind === "oauth") return "sessionTypeOAuth" as const;
  if (kind === "composio") return "sessionTypeComposio" as const;
  return "sessionTypeStandard" as const;
}

export function ServerSwitchList({
  theme,
  compact,
  rows,
  idPrefix,
  emptyTestId,
  maxHeight,
  onToggleItem,
}: {
  theme: Theme;
  compact: boolean;
  rows: readonly ServerSwitchRow[];
  idPrefix: string;
  emptyTestId?: string;
  maxHeight: number;
  onToggleItem: (id: string) => void;
}) {
  const { t } = useTranslation(messages);
  const { colors } = theme;
  return (
    <ScrollView
      nestedScrollEnabled
      keyboardShouldPersistTaps="handled"
      style={{ maxHeight }}
      contentContainerStyle={{
        backgroundColor: colors.surface0,
        borderColor: colors.border,
        borderWidth: 1,
        borderRadius: 10,
        paddingHorizontal: 12,
      }}
    >
      {rows.length === 0 ? (
        <Text
          testID={emptyTestId}
          style={{ color: colors.foregroundMuted, fontSize: 12.5, paddingVertical: 14 }}
        >
          {t("noMatchingServers")}
        </Text>
      ) : (
        rows.map((item, index) => (
          <View
            key={`${item.kind}:${item.id}`}
            testID={`${idPrefix}-row-${item.id}`}
            style={{
              paddingVertical: compact ? 10 : 9,
              borderTopWidth: index === 0 ? 0 : 1,
              borderTopColor: colors.border,
              gap: 3,
              opacity: item.opacity,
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
                checked={item.checked}
                disabled={item.disabled}
                compact={compact}
                switchId={`${idPrefix}-${item.id}`}
                accessibilityLabel={item.label}
                onToggle={() => {
                  if (!item.disabled) onToggleItem(item.id);
                }}
              />
            </View>
            {item.hint ? (
              <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
                {item.hint}
              </Text>
            ) : null}
          </View>
        ))
      )}
    </ScrollView>
  );
}
