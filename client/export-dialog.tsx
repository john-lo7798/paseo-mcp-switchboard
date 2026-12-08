import { useRpc, useTranslation } from "@getpaseo/plugin/client";
import { copyText, Modal, SettingsSelect, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useState } from "react";
import { Text, useWindowDimensions, View } from "react-native";
import { exportRpc, type ExportFormat, type ExportResult } from "../shared/connection-contracts.ts";
import { isOAuthEntry, type ServerEntry } from "../shared/switchboard.ts";
import { ActionButton, Callout, SearchInput, type Theme } from "./controls";
import { messages } from "./messages";
import { filterServersByQuery, SERVER_SEARCH_THRESHOLD } from "./profiles";
import { ServerSwitchList } from "./server-switch-list";

export function ExportDialog({ theme, compact, servers, initialServerIds, composioName, onClose }: {
  theme: Theme;
  compact: boolean;
  servers: readonly ServerEntry[];
  initialServerIds: readonly string[];
  composioName?: string;
  onClose: () => void;
}) {
  const { t } = useTranslation(messages);
  const readExport = useRpc(exportRpc);
  const toast = useToast();
  const { height } = useWindowDimensions();
  const [format, setFormat] = useState<ExportFormat>("claude");
  const [selectedIds, setSelectedIds] = useState(() => new Set(initialServerIds));
  const [search, setSearch] = useState("");
  const request = useMemo(() => ({
    format,
    serverIds: servers.filter(({ id }) => selectedIds.has(id)).map(({ id }) => id),
  }), [format, selectedIds, servers]);
  const [response, setResponse] = useState<{ request: typeof request; result: ExportResult | null } | null>(null);
  const result = response?.request === request ? response.result : undefined;
  const skipped = result?.skipped.filter(({ reason }) => reason !== "exportComposio") ?? [];
  if (composioName !== undefined) skipped.unshift({ name: composioName, reason: "exportComposio" });
  const selectedCount = request.serverIds.length;
  const showSearch = servers.length >= SERVER_SEARCH_THRESHOLD;
  const visibleServers = showSearch ? filterServersByQuery(servers, search) : servers;
  const { colors } = theme;
  const formats = [
    { label: t("exportClaude"), value: "claude" },
    { label: t("exportCodex"), value: "codex" },
    { label: t("exportAntigravity"), value: "antigravity" },
  ] as const;

  useEffect(() => {
    if (request.serverIds.length === 0) return;
    let active = true;
    void readExport(request).then(
      (result) => { if (active) setResponse({ request, result }); },
      () => { if (active) setResponse({ request, result: null }); },
    );
    return () => { active = false; };
  }, [request, readExport]);

  function toggleServer(id: string) {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  return (
    <Modal title={t("exportTitle")} open onOpenChange={(open) => { if (!open) onClose(); }}>
      <Modal.Content>
        <View style={{ gap: 12 }}>
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <Text style={{ color: colors.foreground, fontSize: 13, fontWeight: "600" }}>
              {t("exportSelectedCount", { selected: selectedCount, total: servers.length })}
            </Text>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              <ActionButton
                theme={theme}
                size="compact"
                variant="ghost"
                label={t("exportSelectAll")}
                disabled={selectedCount === servers.length}
                onPress={() => setSelectedIds(new Set(servers.map(({ id }) => id)))}
              />
              <ActionButton
                theme={theme}
                size="compact"
                variant="ghost"
                label={t("exportSelectNone")}
                disabled={selectedCount === 0}
                onPress={() => setSelectedIds(new Set())}
              />
            </View>
          </View>
          {showSearch ? (
            <SearchInput
              theme={theme}
              compact={compact}
              testID="export-servers-search"
              value={search}
              placeholder={t("searchServersPlaceholder")}
              accessibilityLabel={t("searchServersA11y")}
              clearLabel={t("clearSearch")}
              onChangeText={setSearch}
            />
          ) : null}
          {servers.length ? (
            <ServerSwitchList
              theme={theme}
              compact={compact}
              rows={visibleServers.map((entry) => ({
                id: entry.id,
                name: entry.name,
                kind: isOAuthEntry(entry) ? "oauth" : "static",
                checked: selectedIds.has(entry.id),
                disabled: false,
                opacity: entry.enabled ? 1 : 0.74,
                hint: entry.enabled ? null : t("exportServerDisabled"),
                label: t("exportServerA11y", { name: entry.name }),
              }))}
              idPrefix="export-switch"
              maxHeight={Math.min(260, Math.floor(height * 0.35))}
              onToggleItem={toggleServer}
            />
          ) : null}
          <SettingsSelect<ExportFormat> label={t("exportFormat")} options={formats} value={format} onValueChange={setFormat} />
          {selectedCount === 0 ? (
            <Text style={{ color: colors.foregroundMuted }}>{t("exportSelectRequired")}</Text>
          ) : result === undefined ? (
            <Text style={{ color: colors.foregroundMuted }}>{t("loading")}</Text>
          ) : null}
          {result === null ? <Text style={{ color: colors.statusDanger }}>{t("exportUnavailable")}</Text> : null}
          {result ? (
            <TextInput
              accessibilityLabel={t("exportText")}
              value={result.text}
              multiline
              editable={false}
              selectTextOnFocus
              style={{
                color: colors.foreground,
                backgroundColor: colors.surface1,
                borderColor: colors.border,
                borderWidth: 1,
                borderRadius: 8,
                padding: 10,
                minHeight: 120,
                maxHeight: 240,
                textAlignVertical: "top",
                fontFamily: "monospace",
              }}
            />
          ) : null}
          {skipped.length ? (
            <View style={{ gap: 4 }}>
              {skipped.map(({ name, reason }) => (
                <Text key={`skip-${name}`} style={{ color: colors.foregroundMuted }}>{t("entryIssue", { name, reason: t(reason) })}</Text>
              ))}
            </View>
          ) : null}
          {result ? (
            <>
              {result.notes.length ? (
                <Callout theme={theme} tone="neutral">
                  <Text style={{ color: colors.foreground, fontWeight: "600" }}>{t("exportOAuthNotice")}</Text>
                  {result.notes.map(({ name, note }) => (
                    <Text key={`note-${name}`} style={{ color: colors.foregroundMuted }}>{t("entryIssue", { name, reason: t(note, { name }) })}</Text>
                  ))}
                </Callout>
              ) : null}
              {result.containsSecrets ? (
                <Callout theme={theme} tone="warning">
                  <Text style={{ color: colors.statusWarning, fontWeight: "600" }}>{t("exportSecretWarning")}</Text>
                </Callout>
              ) : null}
            </>
          ) : null}
          <ActionButton theme={theme} label={t("exportCopy")} tone="primary" disabled={!result} onPress={() => {
            if (!result) return;
            void copyText(result.text).then(
              () => toast.show(t("exportCopied"), { variant: "success" }),
              () => toast.show(t("exportCopyFailed"), { variant: "error" }),
            );
          }} />
        </View>
      </Modal.Content>
    </Modal>
  );
}
