import { useRpc, useTranslation } from "@getpaseo/plugin/client";
import { SettingsCard, TextInput } from "@getpaseo/plugin/client/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { composioConnectedAppsRpc, composioToolkitsRpc, type ComposioToolkit } from "../shared/composio-contracts.ts";
import { ToolkitIcon } from "./composio-icon";
import { connectedAppsQueryKey } from "./composio-query-keys";
import { ToolkitDetails } from "./composio-toolkit-details";
import { ActionButton, Callout, type Theme } from "./controls";
import { messages } from "./messages";

const GRID_GAP = 12;
const PAGE_STEP = 12;
const SEARCH_BAR_MAX_WIDTH = 460;
const SEARCH_CONTROL_HEIGHT = 44;

function gridColumns(width: number) {
  if (width >= 1200) return 3;
  if (width >= 720) return 2;
  return 1;
}

export function ComposioCatalog({ theme, hostId, onAuthError }: { theme: Theme; hostId: string; onAuthError: () => void }) {
  const { t } = useTranslation(messages);
  const queryClient = useQueryClient();
  const toolkitsRpc = useRpc(composioToolkitsRpc);
  const connectedAppsRpc = useRpc(composioConnectedAppsRpc);
  const [input, setInput] = useState("");
  const [search, setSearch] = useState("");
  const [cursors, setCursors] = useState<string[]>([]);
  const [visibleCount, setVisibleCount] = useState(PAGE_STEP);
  const [gridWidth, setGridWidth] = useState(0);
  const [selected, setSelected] = useState<ComposioToolkit>();
  const cursor = cursors.at(-1);
  const query = useQuery({
    queryKey: ["switchboard", hostId, "composio-toolkit", search, cursor],
    queryFn: () => toolkitsRpc({ search, cursor }), gcTime: 0,
  });
  const connectedQuery = useQuery({
    queryKey: connectedAppsQueryKey(hostId),
    queryFn: () => connectedAppsRpc({}), gcTime: 0,
  });
  const { colors } = theme;
  useEffect(() => {
    if (query.isError || connectedQuery.isError) onAuthError();
  }, [query.isError, connectedQuery.isError, onAuthError]);

  const connectedItems = connectedQuery.data?.items ?? [];
  const connectedIncomplete = Boolean(connectedQuery.data?.incomplete);
  const incompleteNotice = !connectedQuery.isError && connectedIncomplete ? (
    <Text testID="composio-connected-incomplete" style={{ color: colors.foregroundMuted, fontSize: 12 }}>
      {t("composioConnectedAppsIncomplete")}
    </Text>
  ) : null;
  const items = query.data?.items ?? [];
  const visibleItems = items.slice(0, visibleCount);
  const hasMoreInPage = visibleCount < items.length;
  const nextCursor = query.data?.cursor && !cursors.includes(query.data.cursor) ? query.data.cursor : undefined;
  const showNextPage = !hasMoreInPage && Boolean(nextCursor);
  const columns = gridColumns(gridWidth);
  const cardWidth = columns === 1 ? ("100%" as const) : Math.floor((gridWidth - GRID_GAP * (columns - 1)) / columns);
  const handleGridLayout = (width: number) => {
    const next = Math.floor(width);
    if (next > 0 && next !== gridWidth) setGridWidth(next);
  };

  const submitSearch = () => {
    if (query.isFetching) return;
    const next = input.trim().slice(0, 160);
    setSearch(next);
    setCursors([]);
    setVisibleCount(PAGE_STEP);
    if (search === next && !cursor) void query.refetch();
  };

  return (
    <>
      <SettingsCard>
        <View style={{ padding: 16, gap: 12 }}>
          <Text style={{ color: colors.foreground, fontSize: 15, fontWeight: "700" }}>{t("composioApps")}</Text>
        {connectedQuery.isError ? (
          <Text testID="composio-connected-error" style={{ color: colors.statusWarning, fontSize: 13 }}>
            {t("composioConnectedAppsError")}
          </Text>
        ) : null}
        {!connectedQuery.isError && connectedItems.length > 0 ? (
          <View
            testID="composio-connected-apps"
            style={{ gap: 10, borderBottomWidth: 1, borderBottomColor: colors.border, paddingBottom: 12 }}
          >
            <Text style={{ color: colors.foregroundMuted, fontSize: 13, fontWeight: "600" }}>
              {t("composioConnectedApps")}
            </Text>
            <View
              testID="composio-connected-grid"
              onLayout={(event) => handleGridLayout(event.nativeEvent.layout.width)}
              style={{
                flexDirection: "row",
                flexWrap: "wrap",
                alignItems: "stretch",
                gap: GRID_GAP,
              }}
            >
              {connectedItems.map((item) => {
                const accountLabel = item.accounts === 1
                  ? t("composioConnectedAccountOne")
                  : t("composioConnectedAccountMany", { total: item.accounts });
                return (
                  <Pressable
                    key={item.slug}
                    testID="composio-connected-app-card"
                    accessibilityRole="button"
                    accessibilityLabel={item.name}
                    onPress={() => setSelected(item)}
                    style={({ pressed }) => ({
                      width: cardWidth,
                      minWidth: 0,
                      minHeight: 64,
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 12,
                      backgroundColor: colors.surface1,
                      borderColor: colors.border,
                      borderWidth: 1,
                      borderRadius: 10,
                      padding: 12,
                      opacity: pressed ? 0.75 : 1,
                    })}
                  >
                    <ToolkitIcon theme={theme} hostId={hostId} toolkit={item} />
                    <Text numberOfLines={1} ellipsizeMode="tail" style={{ flex: 1, minWidth: 0, color: colors.foreground, fontSize: 14, fontWeight: "600" }}>
                      {item.name}
                    </Text>
                    <Text numberOfLines={1} style={{ flexShrink: 0, color: colors.foregroundMuted, fontSize: 12 }}>
                      {accountLabel}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
            {incompleteNotice}
          </View>
        ) : incompleteNotice}
        <View
          testID="composio-search-bar"
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 8,
            width: "100%",
            maxWidth: SEARCH_BAR_MAX_WIDTH,
          }}
        >
          <TextInput
            accessibilityLabel={t("composioSearch")}
            autoCapitalize="none"
            autoCorrect={false}
            onChangeText={setInput}
            onSubmitEditing={submitSearch}
            placeholder={t("composioSearchPlaceholder")}
            placeholderTextColor={colors.foregroundMuted}
            returnKeyType="search"
            spellCheck={false}
            style={{
              flex: 1,
              minWidth: 0,
              height: SEARCH_CONTROL_HEIGHT,
              color: colors.foreground,
              backgroundColor: colors.surface1,
              borderColor: colors.border,
              borderWidth: 1,
              borderRadius: 8,
              paddingHorizontal: 12,
              paddingVertical: 0,
            }}
            value={input}
          />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("composioSearchSubmit")}
            disabled={query.isFetching}
            onPress={submitSearch}
            style={({ pressed }) => ({
              height: SEARCH_CONTROL_HEIGHT,
              paddingHorizontal: 16,
              borderRadius: 8,
              alignItems: "center",
              justifyContent: "center",
              flexShrink: 0,
              backgroundColor: colors.accent,
              opacity: query.isFetching ? 0.5 : pressed ? 0.75 : 1,
            })}
          >
            <Text style={{ color: colors.accentForeground, fontWeight: "600" }}>{t("composioSearchSubmit")}</Text>
          </Pressable>
        </View>
        {query.isError ? (
          <Callout theme={theme} tone="warning">
            <Text style={{ color: colors.statusWarning, fontWeight: "600" }}>{t("composioError")}</Text>
          </Callout>
        ) : null}
        {query.isPending ? <Text style={{ color: colors.foregroundMuted }}>{t("composioLoadingApps")}</Text> : null}
        {!query.isPending && query.data?.items.length === 0 ? (
          <Text style={{ color: colors.foregroundMuted }}>{t("composioNoApps")}</Text>
        ) : null}
        {visibleItems.length ? (
          <View
            testID="composio-app-grid"
            onLayout={(event) => handleGridLayout(event.nativeEvent.layout.width)}
            style={{
              flexDirection: "row",
              flexWrap: "wrap",
              alignItems: "stretch",
              gap: GRID_GAP,
            }}
          >
            {visibleItems.map((item) => (
              <Pressable
                key={item.slug}
                testID="composio-app-card"
                accessibilityRole="button"
                accessibilityLabel={item.name}
                onPress={() => setSelected(item)}
                style={({ pressed }) => ({
                  width: cardWidth,
                  minWidth: 0,
                  minHeight: 64,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 12,
                  backgroundColor: colors.surface1,
                  borderColor: colors.border,
                  borderWidth: 1,
                  borderRadius: 10,
                  padding: 12,
                  opacity: pressed ? 0.75 : 1,
                })}
              >
                <ToolkitIcon theme={theme} hostId={hostId} toolkit={item} />
                <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                  <Text numberOfLines={1} ellipsizeMode="tail" style={{ color: colors.foreground, fontSize: 14, fontWeight: "600" }}>
                    {item.name}
                  </Text>
                  {item.description ? (
                    <Text numberOfLines={1} ellipsizeMode="tail" style={{ color: colors.foregroundMuted, fontSize: 12 }}>
                      {item.description}
                    </Text>
                  ) : null}
                </View>
              </Pressable>
            ))}
          </View>
        ) : null}
        {hasMoreInPage || cursor || showNextPage ? (
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            {hasMoreInPage ? (
              <ActionButton
                theme={theme}
                label={t("composioShowMore")}
                onPress={() => setVisibleCount((count) => count + PAGE_STEP)}
              />
            ) : null}
            {cursor ? (
              <ActionButton
                theme={theme}
                label={t("composioPrevious")}
                disabled={query.isFetching}
                onPress={() => {
                  setCursors(cursors.slice(0, -1));
                  setVisibleCount(PAGE_STEP);
                }}
              />
            ) : null}
            {showNextPage ? (
              <ActionButton
                theme={theme}
                label={t("composioNext")}
                disabled={query.isFetching}
                onPress={() => {
                  if (nextCursor) {
                    setCursors([...cursors, nextCursor]);
                    setVisibleCount(PAGE_STEP);
                  }
                }}
              />
            ) : null}
          </View>
        ) : null}
        </View>
      </SettingsCard>
      {selected ? (
        <ToolkitDetails
          key={selected.slug}
          theme={theme}
          hostId={hostId}
          toolkit={selected}
          onClose={() => {
            setSelected(undefined);
            void queryClient.invalidateQueries({ queryKey: connectedAppsQueryKey(hostId) });
          }}
          onAuthError={onAuthError}
        />
      ) : null}
    </>
  );
}
