import type { PluginClientContext, PluginComposerItemProps } from "@getpaseo/plugin/client";
import { messages } from "./client/messages";
import { SessionMcpComposerItem } from "./client/session-mcp";
import { SwitchboardScreen } from "./client/settings-screen";

export default function contribute(client: PluginClientContext) {
  const openSwitchboardSettings = () => client.openSettings("switchboard");
  function ComposerMcpItem(props: PluginComposerItemProps) {
    return <SessionMcpComposerItem {...props} onOpenSettings={openSwitchboardSettings} />;
  }
  const removeSettings = client.addSettingsScreen({
    id: "switchboard",
    title: messages.message("title"),
    icon: "Cable",
    Component: SwitchboardScreen,
  });
  const removeCommand = client.addCommandCenterItem({
    id: "open-settings",
    title: messages.message("openSettings"),
    icon: "Cable",
    keywords: ["mcp", "switchboard", "总控台"],
    context: "global",
    onSelect({ openSettings }) {
      openSettings("switchboard");
    },
  });
  const removeComposerItem = client.addComposerItem({
    id: "session-mcp",
    Component: ComposerMcpItem,
  });
  return () => {
    removeComposerItem();
    removeCommand();
    removeSettings();
  };
}
