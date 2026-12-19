"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "@/hooks/use-progress-router";
import { useTranslations } from "next-intl";
import { Loader2, Upload, FileText } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useCanEditProject } from "@/contexts/project-access-context";
import { useDocumentTypes } from "@/contexts/document-types-context";
import { DocTypeIcon } from "@/components/documents/doc-type-icon";
import {
  DOCUMENT_TYPE_CHOICES_BY_SURFACE,
  documentTypeLabel,
  getDocumentTypeChoices,
  type ProjectDocumentType,
} from "@/lib/document-types";
import { importExternalDocumentAction } from "./document-workflow-actions";

const MAX_IMPORT_BYTES = 1_000_000;

function utf8Bytes(value: string): number {
  if (typeof TextEncoder !== "undefined") return new TextEncoder().encode(value).length;
  return new Blob([value]).size;
}

async function sha256Hex(value: string): Promise<string | null> {
  try {
    const subtle = globalThis.crypto?.subtle;
    if (!subtle) return null;
    const buffer = await subtle.digest("SHA-256", new TextEncoder().encode(value));
    return Array.from(new Uint8Array(buffer))
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("");
  } catch {
    return null;
  }
}

interface ImportExternalDocumentDialogProps {
  projectUuid: string;
  trigger?: React.ReactNode;
  customTypes?: ProjectDocumentType[];
}

export function ImportExternalDocumentDialog({
  projectUuid,
  trigger,
  customTypes,
}: ImportExternalDocumentDialogProps) {
  const t = useTranslations();
  const canEdit = useCanEditProject();
  const context = useDocumentTypes();
  const catalogTypes = customTypes ?? context.customTypes;
  const typeChoices = getDocumentTypeChoices(
    catalogTypes,
    DOCUMENT_TYPE_CHOICES_BY_SURFACE.import,
  );
  const router = useRouter();
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [type, setType] = useState("spec");
  const [sourceName, setSourceName] = useState("");
  const [sourceUrl, setSourceUrl] = useState("");
  const [importNote, setImportNote] = useState("");
  const [sourceMode, setSourceMode] = useState<"external_paste" | "external_upload">("external_paste");
  const [pasteContent, setPasteContent] = useState("");
  const [uploadContent, setUploadContent] = useState("");
  const [fileName, setFileName] = useState<string | null>(null);
  const [contentHash, setContentHash] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const activeContent = sourceMode === "external_upload" ? uploadContent : pasteContent;
  const activeBytes = useMemo(() => utf8Bytes(activeContent), [activeContent]);
  const selectedChoice = typeChoices.find((choice) => choice.key === type);

  useEffect(() => {
    let cancelled = false;
    if (!activeContent) {
      setContentHash(null);
      return;
    }
    sha256Hex(activeContent).then((hash) => {
      if (!cancelled) setContentHash(hash);
    });
    return () => {
      cancelled = true;
    };
  }, [activeContent]);

  const resetForm = () => {
    setTitle("");
    setType("spec");
    setSourceName("");
    setSourceUrl("");
    setImportNote("");
    setSourceMode("external_paste");
    setPasteContent("");
    setUploadContent("");
    setFileName(null);
    setContentHash(null);
    setError(null);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const handleFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    setError(null);
    if (!/\.(md|txt)$/i.test(file.name)) {
      setError(t("documents.importDialog.fileTypeError"));
      setFileName(null);
      setUploadContent("");
      event.target.value = "";
      return;
    }
    if (file.size > MAX_IMPORT_BYTES) {
      setError(t("documents.importDialog.fileTooBig"));
      setFileName(null);
      setUploadContent("");
      event.target.value = "";
      return;
    }
    try {
      const text = await file.text();
      if (utf8Bytes(text) > MAX_IMPORT_BYTES) {
        setError(t("documents.importDialog.fileTooBig"));
        return;
      }
      setFileName(file.name);
      setUploadContent(text);
    } catch {
      setError(t("documents.importDialog.fileReadError"));
    }
  };

  const validate = (): string | null => {
    if (!title.trim()) return t("documents.importDialog.titleRequired");
    if (!activeContent.trim()) return t("documents.importDialog.contentRequired");
    if (activeBytes > MAX_IMPORT_BYTES) return t("documents.importDialog.fileTooBig");
    if (sourceUrl.trim()) {
      try {
        const url = new URL(sourceUrl.trim());
        if (url.protocol !== "http:" && url.protocol !== "https:") {
          return t("documents.importDialog.urlInvalid");
        }
      } catch {
        return t("documents.importDialog.urlInvalid");
      }
    }
    if (sourceMode === "external_upload" && !fileName) {
      return t("documents.importDialog.contentRequired");
    }
    return null;
  };

  const handleSubmit = async () => {
    const validationError = validate();
    if (validationError) {
      setError(validationError);
      return;
    }
    setIsSubmitting(true);
    setError(null);
    const result = await importExternalDocumentAction({
      projectUuid,
      title: title.trim(),
      type,
      content: activeContent,
      sourceType: sourceMode,
      sourceName: sourceName.trim() || null,
      sourceUrl: sourceUrl.trim() || null,
      originalFileName: sourceMode === "external_upload" ? fileName : null,
      importNote: importNote.trim() || null,
    });
    setIsSubmitting(false);
    if (result.success) {
      setOpen(false);
      resetForm();
      router.refresh();
      router.push(`/projects/${projectUuid}/documents/${result.documentUuid}`);
    } else {
      setError(result.error || t("documents.importDialog.submitFailed"));
    }
  };

  if (!canEdit) return null;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) resetForm();
      }}
    >
      <DialogTrigger asChild>
        {trigger || (
          <Button variant="outline" className="border-border gap-2">
            <Upload className="h-4 w-4" />
            {t("documents.importExternal")}
          </Button>
        )}
      </DialogTrigger>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-[560px]">
        <DialogHeader>
          <DialogTitle>{t("documents.importDialog.title")}</DialogTitle>
          <DialogDescription>{t("documents.importDialog.description")}</DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-2">
          {error && (
            <div role="alert" className="rounded-lg bg-destructive/10 p-3 text-sm text-destructive">
              {error}
            </div>
          )}

          <div className="space-y-2">
            <Label htmlFor="import-title" className="text-[13px] font-medium text-foreground">
              {t("documents.importDialog.titleLabel")} *
            </Label>
            <Input
              id="import-title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={t("documents.importDialog.titlePlaceholder")}
              className="border-border focus-visible:ring-primary"
              autoFocus
            />
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="import-type" className="text-[13px] font-medium text-foreground">
                {t("documents.importDialog.docTypeLabel")}
              </Label>
              <Select value={type} onValueChange={setType}>
                <SelectTrigger id="import-type" className="border-border focus:ring-primary">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {typeChoices.map((choice) => (
                    <SelectItem key={choice.key} value={choice.key}>
                      {documentTypeLabel(choice, t)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {selectedChoice?.purpose && (
                <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                  <DocTypeIcon icon={selectedChoice.icon} className="h-3 w-3 shrink-0" />
                  <span>{selectedChoice.purpose}</span>
                </p>
              )}
            </div>
            <div className="space-y-2">
              <Label htmlFor="import-source-name" className="text-[13px] font-medium text-foreground">
                {t("documents.importDialog.sourceNameLabel")}
              </Label>
              <Input
                id="import-source-name"
                value={sourceName}
                onChange={(e) => setSourceName(e.target.value)}
                placeholder={t("documents.importDialog.sourceNamePlaceholder")}
                className="border-border focus-visible:ring-primary"
              />
            </div>
          </div>

          <div className="space-y-2">
            <Label htmlFor="import-source-url" className="text-[13px] font-medium text-foreground">
              {t("documents.importDialog.sourceUrlLabel")}
            </Label>
            <Input
              id="import-source-url"
              value={sourceUrl}
              onChange={(e) => setSourceUrl(e.target.value)}
              placeholder={t("documents.importDialog.sourceUrlPlaceholder")}
              className="border-border focus-visible:ring-primary"
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="import-note" className="text-[13px] font-medium text-foreground">
              {t("documents.importDialog.importNoteLabel")}
            </Label>
            <Input
              id="import-note"
              value={importNote}
              onChange={(e) => setImportNote(e.target.value)}
              placeholder={t("documents.importDialog.importNotePlaceholder")}
              className="border-border focus-visible:ring-primary"
            />
          </div>

          <Tabs
            value={sourceMode}
            onValueChange={(value) => setSourceMode(value as "external_paste" | "external_upload")}
          >
            <TabsList>
              <TabsTrigger value="external_paste">{t("documents.importDialog.pasteTab")}</TabsTrigger>
              <TabsTrigger value="external_upload">{t("documents.importDialog.uploadTab")}</TabsTrigger>
            </TabsList>
          </Tabs>

          {sourceMode === "external_paste" ? (
            <div className="space-y-2">
              <Label htmlFor="import-content" className="text-[13px] font-medium text-foreground">
                {t("documents.importDialog.pasteLabel")} *
              </Label>
              <Textarea
                id="import-content"
                value={pasteContent}
                onChange={(e) => setPasteContent(e.target.value)}
                placeholder={t("documents.importDialog.pastePlaceholder")}
                rows={10}
                className="min-h-[180px] font-mono text-sm"
              />
            </div>
          ) : (
            <div className="space-y-2">
              <Label htmlFor="import-file" className="text-[13px] font-medium text-foreground">
                {t("documents.importDialog.uploadLabel")} *
              </Label>
              <Input
                ref={fileInputRef}
                id="import-file"
                type="file"
                accept=".md,.txt,text/markdown,text/plain"
                onChange={handleFileChange}
                className="cursor-pointer border-border"
              />
              <p className="text-xs text-muted-foreground">
                {t("documents.importDialog.uploadHint")}
              </p>
              {fileName && (
                <div className="flex items-center gap-2 rounded-lg border border-border bg-secondary px-3 py-2 text-sm">
                  <FileText className="h-4 w-4 shrink-0 text-primary" />
                  <span className="min-w-0 flex-1 truncate font-medium text-foreground">{fileName}</span>
                  <span className="text-xs text-muted-foreground">
                    {activeBytes.toLocaleString()} {t("documents.importDialog.bytes")}
                  </span>
                </div>
              )}
            </div>
          )}

          <div className="rounded-lg border border-border bg-secondary/60 px-3 py-2 text-xs text-muted-foreground">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
              <span>
                {t("documents.importDialog.characters")}: {activeContent.length.toLocaleString()}
              </span>
              <span>
                {t("documents.importDialog.bytes")}: {activeBytes.toLocaleString()} / {MAX_IMPORT_BYTES.toLocaleString()}
              </span>
            </div>
            <div className="mt-1 break-all font-mono text-[11px]">
              SHA-256: {contentHash ?? (activeContent ? t("documents.importDialog.hashUnavailable") : "—")}
            </div>
          </div>
        </div>

        <DialogFooter>
          <Button
            variant="outline"
            onClick={() => setOpen(false)}
            disabled={isSubmitting}
            className="border-border"
          >
            {t("common.cancel")}
          </Button>
          <Button
            onClick={handleSubmit}
            disabled={isSubmitting}
            className="bg-primary text-white hover:bg-[#B56A42]"
          >
            {isSubmitting ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                {t("documents.importDialog.submitting")}
              </>
            ) : (
              t("documents.importDialog.submit")
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
