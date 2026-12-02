import type { PluginClientContext } from "@getpaseo/plugin/client";
import { messages } from "./client/messages";
import { SwitchboardScreen } from "./client/settings-screen";

export default function contribute(client: PluginClientContext) {
  return client.addSettingsScreen({
    id: "switchboard",
    title: messages.message("title"),
    icon: "Cable",
    Component: SwitchboardScreen,
  });
}
