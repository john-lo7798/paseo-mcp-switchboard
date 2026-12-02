import { useTranslation } from "@getpaseo/plugin/client";
import { Modal } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Text, View } from "react-native";
import { parseImport, type ImportResult, type ServerEntry } from "../shared/switchboard.ts";
import { ActionButton, Field, type Theme } from "./controls";
import { messages } from "./messages";

export function ImportDialog({ theme, open, names, onClose, onApply }: {
  theme: Theme;
  open: boolean;
  names: ReadonlySet<ServerEntry["name"]>;
  onClose: () => void;
  onApply: (entries: ServerEntry[]) => void;
}) {
  const { t } = useTranslation(messages);
  const [text, setText] = useState("");
  const [preview, setPreview] = useState<ImportResult | null>(null);
  const importable = preview?.servers.filter(({ name }) => !names.has(name)) ?? [];
  const skipped = preview?.servers.filter(({ name }) => names.has(name)) ?? [];
  const { colors } = theme;

  return (
    <Modal title={t("importJson")} open={open} onOpenChange={(open) => { if (!open) onClose(); }}>
      <Modal.Content>
        <Field
          theme={theme}
          label={t("json")}
          hint={t("jsonHint")}
          value={text}
          onChangeText={(value) => { setText(value); setPreview(null); }}
          multiline
        />
        {preview ? (
          <View style={{ gap: 6 }} accessibilityLiveRegion="polite">
            <Text style={{ color: colors.foreground, fontWeight: "600" }}>
              {t(importable.length ? "readyToImport" : "nothingToImport")}
            </Text>
            {importable.map(({ name, config }) => (
              <Text key={name} style={{ color: colors.foreground }}>{name} · {config.type}</Text>
            ))}
            {skipped.map(({ name }) => (
              <Text key={name} style={{ color: colors.statusWarning }}>{t("skippedExisting", { name })}</Text>
            ))}
            {preview.issues.map((issue) => (
              <Text key={"name" in issue ? `entry:${issue.name}` : issue.reason} style={{ color: colors.statusDanger }}>
                {"name" in issue ? t("entryIssue", { name: issue.name, reason: t(issue.reason) }) : t(issue.reason)}
              </Text>
            ))}
          </View>
        ) : null}
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          {preview ? (
            <ActionButton
              theme={theme}
              label={t("importValid")}
              disabled={!importable.length}
              onPress={() => onApply(importable)}
              tone="primary"
            />
          ) : (
            <ActionButton theme={theme} label={t("preview")} onPress={() => setPreview(parseImport(text))} tone="primary" />
          )}
          <ActionButton theme={theme} label={t("cancel")} onPress={onClose} />
        </View>
      </Modal.Content>
    </Modal>
  );
}
