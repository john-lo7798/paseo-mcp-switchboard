import { useRpc, useTranslation } from "@getpaseo/plugin/client";
import { copyText, Modal, SettingsSelect, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useState } from "react";
import { Text, View } from "react-native";
import { exportRpc, type ExportFormat, type ExportResult } from "../shared/connection-contracts.ts";
import { ActionButton, type Theme } from "./controls";
import { messages } from "./messages";

export function ExportDialog({ theme, dirty, onClose }: { theme: Theme; dirty: boolean; onClose: () => void }) {
  const { t } = useTranslation(messages);
  const readExport = useRpc(exportRpc);
  const toast = useToast();
  const [format, setFormat] = useState<ExportFormat>("claude");
  const [response, setResponse] = useState<{ format: ExportFormat; result: ExportResult | null } | null>(null);
  const result = response?.format === format ? response.result : undefined;
  const { colors } = theme;
  const formats = [
    { label: t("exportClaude"), value: "claude" },
    { label: t("exportCodex"), value: "codex" },
    { label: t("exportAntigravity"), value: "antigravity" },
  ] as const;

  useEffect(() => {
    let active = true;
    void readExport({ format }).then(
      (result) => { if (active) setResponse({ format, result }); },
      () => { if (active) setResponse({ format, result: null }); },
    );
    return () => { active = false; };
  }, [format, readExport]);

  return (
    <Modal title={t("exportTitle")} open onOpenChange={(open) => { if (!open) onClose(); }}>
      <Modal.Content>
        <View style={{ gap: 12 }}>
          <SettingsSelect<ExportFormat> label={t("exportFormat")} options={formats} value={format} onValueChange={(next) => {
            if (next === format) return;
            setResponse(null);
            setFormat(next);
          }} />
          {dirty ? <Text style={{ color: colors.foregroundMuted }}>{t("exportSavedOnly")}</Text> : null}
          {result === undefined ? <Text style={{ color: colors.foregroundMuted }}>{t("loading")}</Text> : null}
          {result === null ? <Text style={{ color: colors.statusDanger }}>{t("exportUnavailable")}</Text> : null}
          {result ? (
            <>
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
              {result.skipped.length || result.notes.length ? (
                <View style={{ gap: 4 }}>
                  {result.skipped.map(({ name, reason }) => (
                    <Text key={`skip-${name}`} style={{ color: colors.foregroundMuted }}>{t("entryIssue", { name, reason: t(reason) })}</Text>
                  ))}
                  {result.notes.map(({ name, note }) => (
                    <Text key={`note-${name}`} style={{ color: colors.foregroundMuted }}>{t("entryIssue", { name, reason: note })}</Text>
                  ))}
                </View>
              ) : null}
              {result.containsSecrets ? (
                <View
                  style={{
                    backgroundColor: colors.surface1,
                    borderLeftWidth: 3,
                    borderLeftColor: colors.statusWarning,
                    borderRadius: 6,
                    paddingVertical: 8,
                    paddingHorizontal: 10,
                  }}
                >
                  <Text style={{ color: colors.statusWarning, fontWeight: "600" }}>{t("exportSecretWarning")}</Text>
                </View>
              ) : null}
              <ActionButton theme={theme} label={t("exportCopy")} tone="primary" onPress={() => {
                void copyText(result.text).then(
                  () => toast.show(t("exportCopied"), { variant: "success" }),
                  () => toast.show(t("exportCopyFailed"), { variant: "error" }),
                );
              }} />
            </>
          ) : null}
        </View>
      </Modal.Content>
    </Modal>
  );
}
