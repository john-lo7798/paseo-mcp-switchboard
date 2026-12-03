import { useRpc } from "@getpaseo/plugin/client";
import { useQuery } from "@tanstack/react-query";
import { Image, Text, View } from "react-native";
import { composioIconRpc, type ComposioToolkit } from "../shared/composio-contracts.ts";
import type { Theme } from "./controls";

const ICON_SIZE = 36;
const ICON_GLYPH_SIZE = 22;
const ICON_LIGHT_BG = "#F8FAFC";

function toolkitInitial(name: string) {
  const trimmed = name.trim();
  return (trimmed ? Array.from(trimmed)[0] : "?").toUpperCase();
}

export function ToolkitIcon({ theme, hostId, toolkit, size = ICON_SIZE }: {
  theme: Theme; hostId: string; toolkit: Pick<ComposioToolkit, "name" | "slug">; size?: number;
}) {
  const getIcon = useRpc(composioIconRpc);
  const { colors } = theme;
  const { slug } = toolkit;
  const { data } = useQuery({
    queryKey: ["switchboard", hostId, "composio-icon", slug],
    queryFn: () => getIcon({ slug }),
    staleTime: (query) => query.state.data?.png ? Infinity : 30_000,
    gcTime: 30 * 60_000,
  });
  const png = data?.png;
  const glyphSize = size === ICON_SIZE ? ICON_GLYPH_SIZE : Math.round(size * (ICON_GLYPH_SIZE / ICON_SIZE));
  return (
    <View
      testID={png ? "composio-app-icon" : "composio-app-initial"}
      style={{
        width: size,
        height: size,
        borderRadius: png ? 8 : size / 2,
        backgroundColor: png ? ICON_LIGHT_BG : colors.surface2,
        borderColor: colors.border,
        borderWidth: 1,
        alignItems: "center",
        justifyContent: "center",
        flexShrink: 0,
        overflow: "hidden",
      }}
    >
      {png ? (
        <Image source={{ uri: "data:image/png;base64," + png }} resizeMode="contain" style={{ width: glyphSize, height: glyphSize }} />
      ) : (
        <Text style={{ color: colors.foregroundMuted, fontSize: Math.round(size * 0.42), fontWeight: "700" }}>
          {toolkitInitial(toolkit.name)}
        </Text>
      )}
    </View>
  );
}
