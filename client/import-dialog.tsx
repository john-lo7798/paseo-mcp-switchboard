import { useTranslation } from "@getpaseo/plugin/client";
import { Modal } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Text, View } from "react-native";
import { parseImport, type ImportResult, type ServerEntry } from "../shared/switchboard.ts";
import { ActionButton, Field, type Theme } from "./controls";
import { messages } from "./messages";

export function ImportDialog({ theme, open, names, saving, onClose, onSave }: {
  theme: Theme;
  open: boolean;
  names: ReadonlySet<ServerEntry["name"]>;
  saving: boolean;
  onClose: () => void;
  onSave: (entries: ServerEntry[]) => Promise<"dialogSaveError" | undefined>;
}) {
  const { t } = useTranslation(messages);
  const [text, setText] = useState("");
  const [preview, setPreview] = useState<ImportResult | null>(null);
  const [saveError, setSaveError] = useState<"dialogSaveError" | undefined>();
  const importable = preview?.servers.filter(({ name }) => !names.has(name)) ?? [];
  const skipped = preview?.servers.filter(({ name }) => names.has(name)) ?? [];
  const { colors } = theme;

  async function submit() {
    if (saving || !importable.length) return;
    setSaveError(undefined);
    const failure = await onSave(importable);
    if (failure) setSaveError(failure);
  }

  return (
    <Modal title={t("importJson")} open={open} onOpenChange={(open) => { if (!open && !saving) onClose(); }}>
      <Modal.Content>
        <Field
          theme={theme}
          label={t("json")}
          hint={t("jsonHint")}
          value={text}
          onChangeText={(value) => { setText(value); setPreview(null); setSaveError(undefined); }}
          multiline
          disabled={saving}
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
        {saveError ? <Text accessibilityRole="alert" style={{ color: colors.statusDanger }}>{t(saveError)}</Text> : null}
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          {preview ? (
            <ActionButton
              theme={theme}
              label={t(saving ? "saving" : "importValid")}
              disabled={saving || !importable.length}
              onPress={() => void submit()}
              tone="primary"
            />
          ) : (
            <ActionButton theme={theme} label={t("preview")} disabled={saving} onPress={() => { setSaveError(undefined); setPreview(parseImport(text)); }} tone="primary" />
          )}
          <ActionButton theme={theme} label={t("cancel")} disabled={saving} onPress={onClose} />
        </View>
      </Modal.Content>
    </Modal>
  );
}
