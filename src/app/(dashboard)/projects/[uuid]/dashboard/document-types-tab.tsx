"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "@/hooks/use-progress-router";
import { useTranslations } from "next-intl";
import {
  ArrowDown,
  ArrowUp,
  Lock,
  Loader2,
  Pencil,
  Plus,
  Trash2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { DocTypeIcon } from "@/components/documents/doc-type-icon";
import { useDocumentTypes } from "@/contexts/document-types-context";
import {
  DOCUMENT_TYPE_COLOR_PRESETS,
  DOCUMENT_TYPE_COLOR_PRESET_KEYS,
  DOCUMENT_TYPE_ICON_OPTIONS,
  buildDocumentTypeCatalog,
  resolveDocumentTypeColorClass,
  resolveDocumentTypeIconName,
  sortCustomDocumentTypes,
  validateDocumentTypeKey,
  type DocumentTypeColorPreset,
  type DocumentTypeKeyValidationError,
  type ProjectDocumentType,
} from "@/lib/document-types";
import {
  createProjectDocumentType,
  deleteProjectDocumentType,
  fetchProjectDocumentTypes,
  updateProjectDocumentType,
  type DocumentTypeApiError,
} from "@/lib/document-types-client";

interface DocumentTypesTabProps {
  projectUuid: string;
  canManage: boolean;
}

interface TypeFormState {
  key: string;
  label: string;
  purpose: string;
  colorKey: DocumentTypeColorPreset;
  icon: string;
  enabled: boolean;
}

interface DeleteConflict {
  key: string;
  label: string;
  usageCount: number;
  hint: string | null;
}

const BUILT_IN_ORDER_FOR_SETTINGS = [
  "prd",
  "spec",
  "tech_design",
  "adr",
  "guide",
  "design",
  "note",
  "other",
  "report",
] as const;

function colorPresetForValue(value?: string | null): DocumentTypeColorPreset {
  if (!value) return "gray";
  const normalized = value.trim().toLowerCase();
  if (normalized in DOCUMENT_TYPE_COLOR_PRESETS) {
    return normalized as DocumentTypeColorPreset;
  }
  const match = DOCUMENT_TYPE_COLOR_PRESET_KEYS.find(
    (key) => DOCUMENT_TYPE_COLOR_PRESETS[key].hex.toLowerCase() === normalized,
  );
  return match ?? "gray";
}

function iconKeyToTranslationKey(icon: string): string {
  // FileText -> fileText
  return icon.charAt(0).toLowerCase() + icon.slice(1);
}

/**
 * Project settings → Document types tab. Lists fixed built-ins and manages
 * project-scoped custom types (create/edit/reorder/disable/delete).
 */
export function DocumentTypesTab({ projectUuid, canManage }: DocumentTypesTabProps) {
  const t = useTranslations();
  const router = useRouter();
  const { customTypes: initialCustomTypes } = useDocumentTypes();

  const [types, setTypes] = useState<ProjectDocumentType[]>(() =>
    sortCustomDocumentTypes(initialCustomTypes),
  );
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [rowBusyKey, setRowBusyKey] = useState<string | null>(null);

  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<ProjectDocumentType | null>(null);
  const [form, setForm] = useState<TypeFormState>({
    key: "",
    label: "",
    purpose: "",
    colorKey: "blue",
    icon: "FileText",
    enabled: true,
  });
  const [keyError, setKeyError] = useState<string | null>(null);
  const [labelError, setLabelError] = useState<string | null>(null);
  const [purposeError, setPurposeError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [formSaving, setFormSaving] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<ProjectDocumentType | null>(null);
  const [deleteConflict, setDeleteConflict] = useState<DeleteConflict | null>(null);

  const keyErrorText = (error: DocumentTypeKeyValidationError): string => {
    switch (error) {
      case "empty":
        return t("projectSettings.documentTypes.keyRequired");
      case "reserved":
        return t("projectSettings.documentTypes.keyReserved");
      case "duplicate":
        return t("projectSettings.documentTypes.keyDuplicate");
      default:
        return t("projectSettings.documentTypes.keyFormat");
    }
  };

  const loadTypes = async () => {
    setIsLoading(true);
    setLoadError(false);
    const result = await fetchProjectDocumentTypes(projectUuid);
    if (result.ok) {
      setTypes(sortCustomDocumentTypes(result.data));
    } else {
      setLoadError(true);
    }
    setIsLoading(false);
  };

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const result = await fetchProjectDocumentTypes(projectUuid);
      if (cancelled) return;
      if (result.ok) {
        setTypes(sortCustomDocumentTypes(result.data));
        setLoadError(false);
      } else {
        setLoadError(true);
      }
      setIsLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [projectUuid]);

  const sortedTypes = useMemo(() => sortCustomDocumentTypes(types), [types]);

  const refreshCatalog = () => {
    router.refresh();
  };

  const openCreateDialog = () => {
    const nextSortOrder =
      sortedTypes.length > 0
        ? Math.max(...sortedTypes.map((type) => type.sortOrder)) + 1
        : 0;
    // Store the next sort order on a transient field via state when submitting.
    setEditing(null);
    setForm({
      key: "",
      label: "",
      purpose: "",
      colorKey: "blue",
      icon: "FileText",
      enabled: true,
    });
    setKeyError(null);
    setLabelError(null);
    setPurposeError(null);
    setFormError(null);
    setNextSortOrder(nextSortOrder);
    setFormOpen(true);
  };

  const [nextSortOrder, setNextSortOrder] = useState(0);

  const openEditDialog = (type: ProjectDocumentType) => {
    setEditing(type);
    setForm({
      key: type.key,
      label: type.label,
      purpose: type.purpose,
      colorKey: colorPresetForValue(type.color),
      icon: resolveDocumentTypeIconName(type.icon),
      enabled: type.enabled,
    });
    setKeyError(null);
    setLabelError(null);
    setPurposeError(null);
    setFormError(null);
    setFormOpen(true);
  };

  const mapFormApiError = (error: DocumentTypeApiError) => {
    const field = error.details?.field;
    if (field === "key") {
      if (error.code === "CONFLICT") {
        setKeyError(t("projectSettings.documentTypes.keyDuplicate"));
      } else if (error.details?.reason === "reserved") {
        setKeyError(t("projectSettings.documentTypes.keyReserved"));
      } else {
        setKeyError(t("projectSettings.documentTypes.keyFormat"));
      }
      return;
    }
    if (field === "label") {
      setLabelError(t("projectSettings.documentTypes.labelRequired"));
      return;
    }
    if (field === "purpose") {
      setPurposeError(t("projectSettings.documentTypes.purposeRequired"));
      return;
    }
    setFormError(
      error.code === "FORBIDDEN"
        ? t("projectSettings.documentTypes.forbidden")
        : t("projectSettings.documentTypes.saveFailed"),
    );
  };

  const handleSave = async () => {
    setFormError(null);
    let invalid = false;

    const label = form.label.trim();
    const purpose = form.purpose.trim();
    if (!label) {
      setLabelError(t("projectSettings.documentTypes.labelRequired"));
      invalid = true;
    } else {
      setLabelError(null);
    }
    if (!purpose) {
      setPurposeError(t("projectSettings.documentTypes.purposeRequired"));
      invalid = true;
    } else {
      setPurposeError(null);
    }

    let normalizedKey = form.key;
    if (!editing) {
      const existingKeys = sortedTypes.map((type) => type.key);
      const validation = validateDocumentTypeKey(form.key, existingKeys);
      if (!validation.valid && validation.error) {
        setKeyError(keyErrorText(validation.error));
        invalid = true;
      } else {
        setKeyError(null);
        normalizedKey = validation.normalized;
      }
    }
    if (invalid) return;

    const color = DOCUMENT_TYPE_COLOR_PRESETS[form.colorKey].hex;
    setFormSaving(true);
    const result = editing
      ? await updateProjectDocumentType(projectUuid, editing.uuid!, {
          label,
          purpose,
          color,
          icon: form.icon,
          enabled: form.enabled,
        })
      : await createProjectDocumentType(projectUuid, {
          key: normalizedKey,
          label,
          purpose,
          color,
          icon: form.icon,
          sortOrder: nextSortOrder,
          enabled: form.enabled,
        });
    setFormSaving(false);

    if (!result.ok) {
      mapFormApiError(result.error);
      return;
    }

    const saved = result.data;
    setTypes((prev) => {
      const next = editing
        ? prev.map((type) =>
            type.uuid === saved.uuid || type.key === saved.key ? saved : type,
          )
        : [...prev, saved];
      return sortCustomDocumentTypes(next);
    });
    setFormOpen(false);
    setEditing(null);
    refreshCatalog();
  };

  const handleToggleEnabled = async (type: ProjectDocumentType, enabled: boolean) => {
    if (!type.uuid) return;
    setActionError(null);
    setRowBusyKey(type.key);
    const result = await updateProjectDocumentType(projectUuid, type.uuid, { enabled });
    setRowBusyKey(null);
    if (!result.ok) {
      setActionError(
        result.error.code === "FORBIDDEN"
          ? t("projectSettings.documentTypes.forbidden")
          : t("projectSettings.documentTypes.toggleFailed"),
      );
      return;
    }
    setTypes((prev) =>
      prev.map((row) => (row.key === type.key ? result.data : row)),
    );
    refreshCatalog();
  };

  const handleMove = async (index: number, direction: -1 | 1) => {
    const target = index + direction;
    if (target < 0 || target >= sortedTypes.length) return;
    if (!canManage) return;
    setActionError(null);
    const previous = sortedTypes;
    const reordered = [...sortedTypes];
    [reordered[index], reordered[target]] = [reordered[target], reordered[index]];
    const withOrder = reordered.map((type, position) => ({
      ...type,
      sortOrder: position,
    }));
    const changed = withOrder.filter((type, position) => {
      const previousType = previous.find((item) => item.key === type.key);
      return !previousType || previousType.sortOrder !== position;
    });

    setBusy(true);
    setTypes(withOrder);
    for (const type of changed) {
      if (!type.uuid) continue;
      const result = await updateProjectDocumentType(projectUuid, type.uuid, {
        sortOrder: type.sortOrder,
      });
      if (!result.ok) {
        setTypes(previous);
        setBusy(false);
        setActionError(
          result.error.code === "FORBIDDEN"
            ? t("projectSettings.documentTypes.forbidden")
            : t("projectSettings.documentTypes.reorderFailed"),
        );
        refreshCatalog();
        return;
      }
    }
    setBusy(false);
    refreshCatalog();
  };

  const confirmDelete = async () => {
    const target = deleteTarget;
    if (!target || !target.uuid) return;
    setActionError(null);
    setRowBusyKey(target.key);
    const result = await deleteProjectDocumentType(projectUuid, target.uuid);
    setRowBusyKey(null);
    setDeleteTarget(null);
    if (result.ok) {
      setTypes((prev) => prev.filter((type) => type.key !== target.key));
      refreshCatalog();
      return;
    }
    if (result.error.usageCount !== undefined || result.error.code === "CONFLICT") {
      setDeleteConflict({
        key: target.key,
        label: target.label,
        usageCount: result.error.usageCount ?? 0,
        hint: result.error.hint ?? null,
      });
      return;
    }
    setActionError(
      result.error.code === "FORBIDDEN"
        ? t("projectSettings.documentTypes.forbidden")
        : t("projectSettings.documentTypes.deleteFailed"),
    );
  };

  return (
    <div className="flex flex-col gap-6" data-testid="document-types-tab">
      <div>
        <h3 className="text-[14px] font-semibold text-foreground">
          {t("projectSettings.documentTypes.title")}
        </h3>
        <p className="mt-1 text-[12px] text-muted-foreground">
          {t("projectSettings.documentTypes.description")}
        </p>
      </div>

      {actionError && (
        <p
          role="alert"
          data-testid="document-types-action-error"
          className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-[12px] text-destructive"
        >
          {actionError}
        </p>
      )}

      {!canManage && (
        <p className="flex items-center gap-2 rounded-lg border border-border bg-muted px-3 py-2 text-[12px] text-muted-foreground">
          <Lock className="h-3.5 w-3.5 shrink-0" />
          {t("projectSettings.documentTypes.readOnlyHint")}
        </p>
      )}

      {isLoading ? (
        <p className="flex items-center gap-2 text-[12px] text-muted-foreground">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          {t("projectSettings.documentTypes.loading")}
        </p>
      ) : loadError ? (
        <div className="flex items-center justify-between gap-3 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-[12px] text-destructive">
          <span>{t("projectSettings.documentTypes.loadFailed")}</span>
          <Button variant="outline" size="sm" onClick={() => void loadTypes()}>
            {t("projectSettings.documentTypes.retry")}
          </Button>
        </div>
      ) : (
        <>
          {/* Built-in fixed types */}
          <section className="flex flex-col gap-2">
            <h4 className="text-[12px] font-semibold uppercase tracking-wide text-muted-foreground">
              {t("projectSettings.documentTypes.builtInSection")}
            </h4>
            <div className="flex flex-col gap-2">
              {BUILT_IN_ORDER_FOR_SETTINGS.map((key) => {
                const entry = buildDocumentTypeCatalog([]).find(
                  (item) => item.key === key,
                );
                if (!entry) return null;
                return (
                  <div
                    key={key}
                    className="flex items-center justify-between gap-3 rounded-xl border border-border bg-card px-3 py-2.5"
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span
                        className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${entry.colorClass}`}
                      >
                        <DocTypeIcon icon={entry.icon} className="h-4 w-4" />
                      </span>
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-[13px] font-medium text-foreground">
                            {t(entry.labelKey ?? "documents.typeOther")}
                          </span>
                          <span className="font-mono text-[11px] text-muted-foreground">
                            {entry.key}
                          </span>
                          <Badge variant="secondary" className="text-[10px]">
                            {t("projectSettings.documentTypes.builtInBadge")}
                          </Badge>
                        </div>
                        <p className="mt-0.5 text-[11px] text-muted-foreground">
                          {t(`projectSettings.documentTypes.builtInPurposes.${key}`)}
                        </p>
                      </div>
                    </div>
                    <Lock
                      className="h-3.5 w-3.5 shrink-0 text-muted-foreground"
                      aria-label={t("projectSettings.documentTypes.builtInLocked")}
                    />
                  </div>
                );
              })}
            </div>
          </section>

          {/* Custom types */}
          <section className="flex flex-col gap-3">
            <div className="flex items-center justify-between gap-3">
              <h4 className="text-[12px] font-semibold uppercase tracking-wide text-muted-foreground">
                {t("projectSettings.documentTypes.customSection")}
              </h4>
              {canManage && (
                <Button
                  size="sm"
                  onClick={openCreateDialog}
                  className="h-8 gap-1.5 rounded-lg bg-primary text-[12px] text-primary-foreground"
                >
                  <Plus className="h-3.5 w-3.5" />
                  {t("projectSettings.documentTypes.addType")}
                </Button>
              )}
            </div>

            {sortedTypes.length === 0 ? (
              <div className="rounded-xl border border-dashed border-border bg-secondary/40 px-4 py-6 text-center">
                <p className="text-[12px] font-medium text-foreground">
                  {t("projectSettings.documentTypes.emptyTitle")}
                </p>
                <p className="mt-1 text-[11px] text-muted-foreground">
                  {t("projectSettings.documentTypes.emptyDescription")}
                </p>
              </div>
            ) : (
              <div className="flex flex-col gap-2">
                {sortedTypes.map((type, index) => {
                  const colorClass = resolveDocumentTypeColorClass(type.color);
                  const rowBusy = rowBusyKey === type.key || busy;
                  return (
                    <div
                      key={type.uuid ?? type.key}
                      data-testid={`document-type-row-${type.key}`}
                      className={`flex flex-col gap-3 rounded-xl border border-border bg-card px-3 py-3 sm:flex-row sm:items-center sm:justify-between ${
                        type.enabled ? "" : "opacity-80"
                      }`}
                    >
                      <div className="flex min-w-0 items-start gap-2.5">
                        <span
                          className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${colorClass}`}
                        >
                          <DocTypeIcon icon={type.icon} className="h-4 w-4" />
                        </span>
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-[13px] font-medium text-foreground">
                              {type.label}
                            </span>
                            <span className="font-mono text-[11px] text-muted-foreground">
                              {type.key}
                            </span>
                            {!type.enabled && (
                              <Badge variant="secondary" className="text-[10px]">
                                {t("projectSettings.documentTypes.disabledBadge")}
                              </Badge>
                            )}
                          </div>
                          <p className="mt-0.5 break-words text-[11px] text-muted-foreground">
                            {type.purpose}
                          </p>
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5 sm:shrink-0">
                        {canManage && (
                          <>
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-8 w-8"
                              disabled={rowBusy || index === 0}
                              aria-label={t("projectSettings.documentTypes.moveUp", {
                                label: type.label,
                              })}
                              onClick={() => void handleMove(index, -1)}
                            >
                              <ArrowUp className="h-3.5 w-3.5" />
                            </Button>
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-8 w-8"
                              disabled={rowBusy || index === sortedTypes.length - 1}
                              aria-label={t("projectSettings.documentTypes.moveDown", {
                                label: type.label,
                              })}
                              onClick={() => void handleMove(index, 1)}
                            >
                              <ArrowDown className="h-3.5 w-3.5" />
                            </Button>
                          </>
                        )}
                        <Switch
                          checked={type.enabled}
                          disabled={!canManage || rowBusy}
                          onCheckedChange={(checked) =>
                            void handleToggleEnabled(type, checked)
                          }
                          aria-label={t("projectSettings.documentTypes.toggleEnabled", {
                            label: type.label,
                          })}
                        />
                        {canManage && (
                          <>
                            <Button
                              variant="outline"
                              size="sm"
                              className="h-8 gap-1 rounded-lg border-border text-[12px]"
                              disabled={rowBusy}
                              onClick={() => openEditDialog(type)}
                            >
                              <Pencil className="h-3.5 w-3.5" />
                              {t("projectSettings.documentTypes.edit")}
                            </Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              className="h-8 gap-1 rounded-lg text-[12px] text-destructive hover:text-destructive"
                              disabled={rowBusy}
                              onClick={() => setDeleteTarget(type)}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              {t("projectSettings.documentTypes.delete")}
                            </Button>
                          </>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </>
      )}

      {/* Create / edit dialog */}
      <Dialog
        open={formOpen}
        onOpenChange={(next) => {
          if (formSaving) return;
          setFormOpen(next);
          if (!next) setEditing(null);
        }}
      >
        <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-[520px]">
          <DialogHeader>
            <DialogTitle>
              {editing
                ? t("projectSettings.documentTypes.editTitle")
                : t("projectSettings.documentTypes.createTitle")}
            </DialogTitle>
            <DialogDescription>
              {editing
                ? t("projectSettings.documentTypes.editDescription")
                : t("projectSettings.documentTypes.createDescription")}
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-4 py-2">
            {formError && (
              <p
                role="alert"
                className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-[12px] text-destructive"
              >
                {formError}
              </p>
            )}

            <div className="flex flex-col gap-1.5">
              <Label htmlFor="doc-type-key" className="text-[12px] font-medium text-muted-foreground">
                {t("projectSettings.documentTypes.keyLabel")} *
              </Label>
              <Input
                id="doc-type-key"
                value={form.key}
                disabled={!!editing}
                onChange={(e) => {
                  setForm((prev) => ({ ...prev, key: e.target.value }));
                  setKeyError(null);
                }}
                placeholder={t("projectSettings.documentTypes.keyPlaceholder")}
                className="font-mono text-[13px]"
                aria-invalid={!!keyError}
              />
              {keyError ? (
                <p role="alert" className="text-[11px] text-destructive">
                  {keyError}
                </p>
              ) : (
                <p className="text-[11px] text-muted-foreground">
                  {editing
                    ? t("projectSettings.documentTypes.keyImmutableHint")
                    : t("projectSettings.documentTypes.keyHint")}
                </p>
              )}
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor="doc-type-label" className="text-[12px] font-medium text-muted-foreground">
                {t("projectSettings.documentTypes.labelLabel")} *
              </Label>
              <Input
                id="doc-type-label"
                value={form.label}
                onChange={(e) => {
                  setForm((prev) => ({ ...prev, label: e.target.value }));
                  setLabelError(null);
                }}
                placeholder={t("projectSettings.documentTypes.labelPlaceholder")}
                className="text-[13px]"
                aria-invalid={!!labelError}
              />
              {labelError && (
                <p role="alert" className="text-[11px] text-destructive">
                  {labelError}
                </p>
              )}
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor="doc-type-purpose" className="text-[12px] font-medium text-muted-foreground">
                {t("projectSettings.documentTypes.purposeLabel")} *
              </Label>
              <Textarea
                id="doc-type-purpose"
                value={form.purpose}
                onChange={(e) => {
                  setForm((prev) => ({ ...prev, purpose: e.target.value }));
                  setPurposeError(null);
                }}
                placeholder={t("projectSettings.documentTypes.purposePlaceholder")}
                rows={3}
                className="text-[13px]"
                aria-invalid={!!purposeError}
              />
              {purposeError && (
                <p role="alert" className="text-[11px] text-destructive">
                  {purposeError}
                </p>
              )}
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="doc-type-color" className="text-[12px] font-medium text-muted-foreground">
                  {t("projectSettings.documentTypes.colorLabel")}
                </Label>
                <Select
                  value={form.colorKey}
                  onValueChange={(value) =>
                    setForm((prev) => ({
                      ...prev,
                      colorKey: value as DocumentTypeColorPreset,
                    }))
                  }
                >
                  <SelectTrigger id="doc-type-color" className="border-border">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {DOCUMENT_TYPE_COLOR_PRESET_KEYS.map((key) => (
                      <SelectItem key={key} value={key}>
                        <span className="flex items-center gap-2">
                          <span
                            className={`h-3 w-3 rounded-full ${DOCUMENT_TYPE_COLOR_PRESETS[key].swatchClass}`}
                          />
                          {t(DOCUMENT_TYPE_COLOR_PRESETS[key].labelKey)}
                        </span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="flex flex-col gap-1.5">
                <Label htmlFor="doc-type-icon" className="text-[12px] font-medium text-muted-foreground">
                  {t("projectSettings.documentTypes.iconLabel")}
                </Label>
                <Select
                  value={form.icon}
                  onValueChange={(value) => setForm((prev) => ({ ...prev, icon: value }))}
                >
                  <SelectTrigger id="doc-type-icon" className="border-border">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {DOCUMENT_TYPE_ICON_OPTIONS.map((icon) => (
                      <SelectItem key={icon} value={icon}>
                        <span className="flex items-center gap-2">
                          <DocTypeIcon icon={icon} className="h-3.5 w-3.5" />
                          {t(
                            `projectSettings.documentTypes.icons.${iconKeyToTranslationKey(icon)}`,
                          )}
                        </span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="flex items-center justify-between gap-4 rounded-xl border border-border p-3">
              <div className="min-w-0">
                <Label
                  htmlFor="doc-type-enabled"
                  className="text-[13px] font-medium text-foreground"
                >
                  {t("projectSettings.documentTypes.enabledLabel")}
                </Label>
                <p className="mt-0.5 text-[11px] text-muted-foreground">
                  {t("projectSettings.documentTypes.enabledDescription")}
                </p>
              </div>
              <Switch
                id="doc-type-enabled"
                checked={form.enabled}
                onCheckedChange={(checked) =>
                  setForm((prev) => ({ ...prev, enabled: checked }))
                }
              />
            </div>

            {/* Live preview using the same presentation resolver */}
            <div className="flex items-center gap-2 rounded-xl border border-border bg-secondary/40 px-3 py-2.5">
              <span className="text-[11px] text-muted-foreground">
                {t("projectSettings.documentTypes.previewLabel")}
              </span>
              <Badge
                className={`text-[11px] ${resolveDocumentTypeColorClass(
                  DOCUMENT_TYPE_COLOR_PRESETS[form.colorKey].hex,
                )}`}
              >
                <span className="flex items-center gap-1.5">
                  <DocTypeIcon icon={form.icon} className="h-3 w-3" />
                  {form.label.trim() ||
                    t("projectSettings.documentTypes.labelPlaceholder")}
                </span>
              </Badge>
            </div>
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              disabled={formSaving}
              onClick={() => setFormOpen(false)}
              className="border-border"
            >
              {t("common.cancel")}
            </Button>
            <Button
              onClick={() => void handleSave()}
              disabled={formSaving}
              className="bg-primary text-primary-foreground"
            >
              {formSaving ? (
                <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  {t("projectSettings.saving")}
                </>
              ) : editing ? (
                t("projectSettings.documentTypes.saveType")
              ) : (
                t("projectSettings.documentTypes.createType")
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete confirmation */}
      <AlertDialog
        open={deleteTarget !== null}
        onOpenChange={(next) => {
          if (!next) setDeleteTarget(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("projectSettings.documentTypes.deleteTitle")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("projectSettings.documentTypes.deleteDescription", {
                label: deleteTarget?.label ?? "",
              })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => void confirmDelete()}
            >
              {t("projectSettings.documentTypes.delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* 409 usage conflict */}
      <AlertDialog
        open={deleteConflict !== null}
        onOpenChange={(next) => {
          if (!next) setDeleteConflict(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("projectSettings.documentTypes.deleteInUseTitle", {
                label: deleteConflict?.label ?? "",
              })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("projectSettings.documentTypes.deleteInUseDescription", {
                count: deleteConflict?.usageCount ?? 0,
                label: deleteConflict?.label ?? "",
              })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <p className="rounded-lg border border-border bg-secondary px-3 py-2 text-[12px] text-foreground">
            {deleteConflict?.hint ||
              t("projectSettings.documentTypes.deleteInUseHint")}
          </p>
          <AlertDialogFooter>
            <AlertDialogAction onClick={() => setDeleteConflict(null)}>
              {t("common.close")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
