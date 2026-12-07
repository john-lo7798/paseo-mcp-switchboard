import { useTranslation } from "@getpaseo/plugin/client";
import { Modal, SettingsCard, SettingsSelect, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { Fragment, useState } from "react";
import { Text, View } from "react-native";
import { isOAuthEndpoint, oauthResourceKey } from "../shared/oauth-contracts.ts";
import { isReservedServerName, McpServerConfig, serverName, type ServerDraft, type ServerEntry } from "../shared/switchboard.ts";
import { ActionButton, Callout, Field, type Theme } from "./controls";
import { messages } from "./messages";

const transports = [
  { label: "stdio", value: "stdio" },
  { label: "HTTP", value: "http" },
  { label: "SSE", value: "sse" },
] as const;

type EditorError =
  | "invalidName"
  | "reservedName"
  | "duplicateName"
  | "invalidCommand"
  | "invalidUrl"
  | "invalidPairs"
  | "oauthHttpsRequired"
  | SaveError;

type SaveError = "dialogSaveError" | "serverEditConflict";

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

export function ServerEditor({ theme, open, entry, names, saving, onClose, onSave }: {
  theme: Theme;
  open: boolean;
  entry?: ServerEntry;
  names: ReadonlySet<ServerEntry["name"]>;
  saving: boolean;
  onClose: () => void;
  onSave: (entry: ServerDraft) => Promise<SaveError | undefined>;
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
  const [oauth, setOAuth] = useState(entry?.auth === "oauth");
  const [headers, setHeaders] = useState(formatPairs(remote?.headers, ":"));
  const [error, setError] = useState<EditorError | null>(null);
  const stale = error === "serverEditConflict";

  async function submit() {
    if (saving || stale) return;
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
    let nextEntry: ServerDraft;
    if (oauth && parsed.data.type === "http") {
      if (!isOAuthEndpoint(parsed.data.url)) {
        setError("oauthHttpsRequired");
        return;
      }
      nextEntry = {
        name: normalizedName,
        enabled: entry?.enabled ?? true,
        auth: "oauth",
        config: { ...parsed.data, url: oauthResourceKey(parsed.data.url) },
      };
    } else {
      nextEntry = { name: normalizedName, enabled: entry?.enabled ?? true, config: parsed.data };
    }
    setError(null);
    const failure = await onSave(nextEntry);
    if (failure) setError(failure);
  }

  return (
    <Modal title={t(entry ? "editServer" : "addServer")} open={open} onOpenChange={(open) => { if (!open && !saving) onClose(); }}>
      <Modal.Content>
        <Field theme={theme} label={t("name")} placeholder="filesystem" value={name} onChangeText={setName} disabled={saving} />
        <SettingsCard>
          <SettingsSelect<McpServerConfig["type"]>
            label={t("transport")} options={transports} value={type} disabled={saving} onValueChange={(next) => {
              setType(next);
              if (next !== "http") setOAuth(false);
            }}
          />
          {type === "http" ? (
            <SettingsSwitch label={t("oauthOption")} hint={t("oauthOptionHint")} value={oauth} disabled={saving} onValueChange={setOAuth} />
          ) : null}
        </SettingsCard>
        {type === "stdio" ? (
          <Fragment key="stdio">
            <Field theme={theme} label={t("command")} placeholder="npx" value={command} onChangeText={setCommand} disabled={saving} />
            <Field
              theme={theme}
              label={t("args")}
              hint={t("argsHint")}
              placeholder={"-y\n@modelcontextprotocol/server-filesystem\n/path/to/dir"}
              value={args}
              onChangeText={setArgs}
              multiline
              disabled={saving}
            />
            <Field
              theme={theme}
              label={t("env")}
              hint={t("envHint")}
              placeholder={"API_KEY=your_token\nNODE_ENV=production"}
              value={env}
              onChangeText={setEnv}
              multiline
              disabled={saving}
            />
          </Fragment>
        ) : (
          <Fragment key="remote">
            <Field theme={theme} label={t("url")} placeholder="https://api.example.com/mcp" value={url} onChangeText={setUrl} disabled={saving} />
            <Field
              theme={theme}
              label={t("headers")}
              hint={t("headersHint")}
              placeholder="Authorization: Bearer YOUR_TOKEN"
              value={headers}
              onChangeText={setHeaders}
              multiline
              disabled={saving}
            />
          </Fragment>
        )}
        {entry?.auth === "oauth" && type !== "http" ? (
          <Callout theme={theme} tone="warning">
            <Text style={{ color: theme.colors.statusWarning, fontWeight: "600" }}>{t("oauthTransportChanged")}</Text>
          </Callout>
        ) : null}
        {entry?.auth === "oauth" && type === "http" && oauthResourceKey(url.trim()) !== remote?.url ? (
          <Callout theme={theme} tone="warning">
            <Text style={{ color: theme.colors.statusWarning, fontWeight: "600" }}>{t("oauthUrlChanged")}</Text>
          </Callout>
        ) : null}
        {error ? <Text accessibilityRole="alert" style={{ color: theme.colors.statusDanger }}>{t(error)}</Text> : null}
        <View
          style={{
            flexDirection: "row",
            flexWrap: "wrap",
            gap: 8,
            borderTopWidth: 1,
            borderTopColor: theme.colors.border,
            paddingTop: 12,
          }}
        >
          <ActionButton theme={theme} label={t(saving ? "saving" : "save")} disabled={saving || stale} onPress={() => void submit()} tone="primary" />
          <ActionButton theme={theme} label={t("cancel")} disabled={saving} onPress={onClose} />
        </View>
      </Modal.Content>
    </Modal>
  );
}
