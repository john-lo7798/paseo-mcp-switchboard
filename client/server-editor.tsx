import { useTranslation } from "@getpaseo/plugin/client";
import { Modal, SettingsCard, SettingsSelect } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Text, View } from "react-native";
import { isReservedServerName, McpServerConfig, serverName, type ServerEntry } from "../shared/switchboard.ts";
import { ActionButton, Field, type Theme } from "./controls";
import { messages } from "./messages";

const transports = [
  { label: "stdio", value: "stdio" },
  { label: "HTTP", value: "http" },
  { label: "SSE", value: "sse" },
] as const;

type EditorError = "invalidName" | "reservedName" | "duplicateName" | "invalidCommand" | "invalidUrl" | "invalidPairs";

function formatPairs(values: Record<string, string> | undefined, separator: "=" | ":") {
  const delimiter = separator === ":" ? ": " : "=";
  return Object.entries(values ?? {}).map(([key, value]) => key + delimiter + value).join("\n");
}

function readPairs(text: string, original: Record<string, string> | undefined, separator: "=" | ":") {
  if (text === formatPairs(original, separator)) return original;
  const pairs = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const divider = line.indexOf(separator);
    const key = divider < 0 ? "" : line.slice(0, divider).trim();
    if (!key || pairs.has(key)) return null;
    const value = line.slice(divider + 1);
    pairs.set(key, separator === ":" ? value.replace(/^ /, "") : value);
  }
  return pairs.size ? Object.fromEntries(pairs) : undefined;
}

export function ServerEditor({ theme, open, entry, names, onClose, onApply }: {
  theme: Theme;
  open: boolean;
  entry?: ServerEntry;
  names: ReadonlySet<ServerEntry["name"]>;
  onClose: () => void;
  onApply: (entry: ServerEntry) => void;
}) {
  const { t } = useTranslation(messages);
  const stdio = entry?.config.type === "stdio" ? entry.config : undefined;
  const remote = entry?.config.type !== "stdio" ? entry?.config : undefined;
  const originalArgs = stdio?.args?.join("\n") ?? "";
  const [name, setName] = useState(entry?.name ?? "");
  const [type, setType] = useState<McpServerConfig["type"]>(entry?.config.type ?? "stdio");
  const [command, setCommand] = useState(stdio?.command ?? "");
  const [args, setArgs] = useState(originalArgs);
  const [env, setEnv] = useState(formatPairs(stdio?.env, "="));
  const [url, setUrl] = useState(remote?.url ?? "");
  const [headers, setHeaders] = useState(formatPairs(remote?.headers, ":"));
  const [error, setError] = useState<EditorError | null>(null);

  function apply() {
    const normalizedName = name.trim();
    if (!serverName.safeParse(normalizedName).success) {
      setError(isReservedServerName(normalizedName) ? "reservedName" : "invalidName");
      return;
    }
    if (normalizedName !== entry?.name && names.has(normalizedName)) {
      setError("duplicateName");
      return;
    }
    const pairs = type === "stdio" ? readPairs(env, stdio?.env, "=") : readPairs(headers, remote?.headers, ":");
    if (pairs === null) {
      setError("invalidPairs");
      return;
    }
    const argumentList = args === originalArgs ? stdio?.args : args ? args.split(/\r?\n/) : undefined;
    const config = type === "stdio"
      ? { type, command, ...(argumentList && { args: argumentList }), ...(pairs && { env: pairs }) }
      : { type, url: url.trim(), ...(pairs && { headers: pairs }) };
    const alwaysLoad = entry?.config.alwaysLoad;
    const parsed = McpServerConfig.safeParse(alwaysLoad === undefined ? config : { ...config, alwaysLoad });
    if (!parsed.success) {
      setError(type === "stdio" ? "invalidCommand" : "invalidUrl");
      return;
    }
    onApply({ name: normalizedName, enabled: entry?.enabled ?? true, config: parsed.data });
  }

  return (
    <Modal title={t(entry ? "editServer" : "addServer")} open={open} onOpenChange={(open) => { if (!open) onClose(); }}>
      <Modal.Content>
        <Field theme={theme} label={t("name")} value={name} onChangeText={setName} />
        <SettingsCard>
          <SettingsSelect<McpServerConfig["type"]>
            label={t("transport")} options={transports} value={type} onValueChange={setType}
          />
        </SettingsCard>
        {type === "stdio" ? (
          <>
            <Field theme={theme} label={t("command")} value={command} onChangeText={setCommand} />
            <Field theme={theme} label={t("args")} hint={t("argsHint")} value={args} onChangeText={setArgs} multiline />
            <Field theme={theme} label={t("env")} hint={t("envHint")} value={env} onChangeText={setEnv} multiline />
          </>
        ) : (
          <>
            <Field theme={theme} label={t("url")} value={url} onChangeText={setUrl} />
            <Field theme={theme} label={t("headers")} hint={t("headersHint")} value={headers} onChangeText={setHeaders} multiline />
          </>
        )}
        {error ? <Text accessibilityRole="alert" style={{ color: theme.colors.statusDanger }}>{t(error)}</Text> : null}
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          <ActionButton theme={theme} label={t("apply")} onPress={apply} tone="primary" />
          <ActionButton theme={theme} label={t("cancel")} onPress={onClose} />
        </View>
      </Modal.Content>
    </Modal>
  );
}
