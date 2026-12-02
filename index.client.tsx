import type { PluginClientContext } from "@getpaseo/plugin/client";
import { messages } from "./client/messages";
import { SwitchboardScreen } from "./client/settings-screen";

export default function contribute(client: PluginClientContext) {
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
  return () => {
    removeCommand();
    removeSettings();
  };
}
