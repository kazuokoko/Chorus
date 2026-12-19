"use client";

// Document-first branch of the unified "Start A Feature" dialog.
// Nhánh Document-first của popup "Bắt đầu một chức năng".
//
// Form duy nhất (KHÔNG có tab Conversation): title + mô tả ngắn bắt buộc
// (minimal seed document), nhiều nguồn tài liệu (paste Markdown/text, upload
// .md/.txt, chọn Document có sẵn với searchable + khóa doc đang có active run),
// cấu hình orchestrator/survey/repoScan, validate-all-first (no-orphan guard)
// rồi tạo documents + start DocumentWorkflowRun ngay. Sau submit: đóng popup +
// toast có link tới document/run, KHÔNG tự điều hướng.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import {
  AlertCircle,
  CheckCircle2,
  FileText,
  Loader2,
  Plus,
  Trash2,
  Upload,
  Workflow,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { AgentSelect } from "@/components/agent-select";
import {
  InstancePicker,
  filterOnlineInstances,
  type InstanceCandidate,
} from "@/components/agent-presence/instance-picker";
import type { ResolvedProjectAgentCwdTarget } from "@/services/project-agent-cwd.service";
import {
  getDocumentWorkflowAgentTargetAction,
  getDocumentWorkflowCandidatesAction,
  getProjectDocumentsForWorkflowPickerAction,
  startDocumentFirstWorkflowAction,
  type StartDocumentFirstWorkflowActionResult,
} from "../documents/document-workflow-actions";

const MAX_UPLOAD_BYTES = 1_000_000;

interface WorkflowAgentOption {
  uuid: string;
  name: string;
  roles: string[];
  effectivePermissions: string[];
  missingPermissions: string[];
  hasProjectAccess: boolean;
  eligible: boolean;
}

interface PickerDocument {
  uuid: string;
  title: string;
  type: string;
  updatedAt: string;
  hasActiveRun: boolean;
}

interface NewExtraDocument {
  id: string;
  title: string;
  type: string;
  content: string;
  sourceType: "external_paste" | "external_upload";
  originalFileName: string | null;
}

export interface DocumentFirstPaneProps {
  projectUuid: string;
  /** Called after a successful submit so the parent dialog can close. */
  onSubmitted?: (result: StartDocumentFirstWorkflowActionResult) => void;
}

function splitList(value: string): string[] {
  return value
    .split(/[\n,]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function utf8Bytes(value: string): number {
  if (typeof TextEncoder !== "undefined") return new TextEncoder().encode(value).length;
  return new Blob([value]).size;
}

export function DocumentFirstPane({ projectUuid, onSubmitted }: DocumentFirstPaneProps) {
  const t = useTranslations();
  const tRef = useRef(t);
  tRef.current = t;

  // Seed fields (required)
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");

  // Additional documents bundle
  const [addMode, setAddMode] = useState<"paste" | "upload" | "existing">("paste");
  const [newDocs, setNewDocs] = useState<NewExtraDocument[]>([]);
  const [pasteTitle, setPasteTitle] = useState("");
  const [pasteContent, setPasteContent] = useState("");
  const [uploadTitle, setUploadTitle] = useState("");
  const [uploadFileName, setUploadFileName] = useState<string | null>(null);
  const [uploadContent, setUploadContent] = useState("");
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [docSourceError, setDocSourceError] = useState<string | null>(null);

  const [pickerDocs, setPickerDocs] = useState<PickerDocument[]>([]);
  const [pickerLoaded, setPickerLoaded] = useState(false);
  const [loadingPicker, setLoadingPicker] = useState(false);
  const [pickerError, setPickerError] = useState<string | null>(null);
  const [pickerSearch, setPickerSearch] = useState("");
  const [selectedExistingUuids, setSelectedExistingUuids] = useState<string[]>([]);

  // Run config
  const [agents, setAgents] = useState<WorkflowAgentOption[]>([]);
  const [agentsLoaded, setAgentsLoaded] = useState(false);
  const [loadingAgents, setLoadingAgents] = useState(false);
  const [agentsError, setAgentsError] = useState<string | null>(null);
  const [selectedAgentUuid, setSelectedAgentUuid] = useState("");
  const [instances, setInstances] = useState<InstanceCandidate[]>([]);
  const [loadingTarget, setLoadingTarget] = useState(false);
  const [targetError, setTargetError] = useState<string | null>(null);
  const [resolvedTarget, setResolvedTarget] = useState<ResolvedProjectAgentCwdTarget | null>(null);
  const [targetMode, setTargetMode] = useState<"agent" | "instance">("agent");
  const [selectedConnectionUuid, setSelectedConnectionUuid] = useState<string | null>(null);
  const [surveyScope, setSurveyScope] = useState<"document_only" | "document_and_code">("document_only");
  const [includeText, setIncludeText] = useState("");
  const [excludeText, setExcludeText] = useState("");
  const [depth, setDepth] = useState("");
  const [cwdHint, setCwdHint] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const onlineInstances = useMemo(
    () =>
      filterOnlineInstances(instances).filter(
        (instance) => !!instance.agentInstanceUuid,
      ),
    [instances],
  );
  const selectedInstance =
    onlineInstances.find((instance) => instance.connectionUuid === selectedConnectionUuid) ?? null;
  const selectedAgent = agents.find((agent) => agent.uuid === selectedAgentUuid) ?? null;
  const capabilityOk = !!selectedAgent?.eligible;

  const projectFixedReady =
    resolvedTarget?.source === "project_fixed" &&
    resolvedTarget.availability === "ready" &&
    !!resolvedTarget.host &&
    !!resolvedTarget.cwd;

  const loadAgents = useCallback(async () => {
    setLoadingAgents(true);
    setAgentsError(null);
    try {
      const result = await getDocumentWorkflowCandidatesAction(projectUuid);
      setAgentsLoaded(true);
      if (!result.success) {
        setAgents([]);
        setAgentsError(result.error || tRef.current("documentWorkflow.implementDialog.loadAgentsFailed"));
        return;
      }
      setAgents(result.agents);
    } catch {
      setAgentsLoaded(true);
      setAgents([]);
      setAgentsError(tRef.current("documentWorkflow.implementDialog.loadAgentsFailed"));
    } finally {
      setLoadingAgents(false);
    }
  }, [projectUuid]);

  const loadPickerDocuments = useCallback(async () => {
    setLoadingPicker(true);
    setPickerError(null);
    try {
      const result = await getProjectDocumentsForWorkflowPickerAction(projectUuid);
      setPickerLoaded(true);
      if (result.success) {
        setPickerDocs(result.documents);
      } else {
        setPickerDocs([]);
        setPickerError(result.error || tRef.current("ideaTracker.startFeature.documentFirst.pickerLoadFailed"));
      }
    } catch {
      setPickerLoaded(true);
      setPickerDocs([]);
      setPickerError(tRef.current("ideaTracker.startFeature.documentFirst.pickerLoadFailed"));
    } finally {
      setLoadingPicker(false);
    }
  }, [projectUuid]);

  useEffect(() => {
    if (!agentsLoaded && !loadingAgents) void loadAgents();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agentsLoaded]);

  useEffect(() => {
    if (!pickerLoaded && !loadingPicker) void loadPickerDocuments();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pickerLoaded]);

  useEffect(() => {
    if (!selectedAgentUuid) {
      setInstances([]);
      setResolvedTarget(null);
      setTargetError(null);
      setSelectedConnectionUuid(null);
      return;
    }
    let cancelled = false;
    setLoadingTarget(true);
    setTargetError(null);
    setInstances([]);
    setResolvedTarget(null);
    setSelectedConnectionUuid(null);
    getDocumentWorkflowAgentTargetAction(projectUuid, selectedAgentUuid)
      .then((result) => {
        if (cancelled) return;
        if (!result.success) {
          setTargetError(result.error || tRef.current("documentWorkflow.implementDialog.loadTargetFailed"));
          return;
        }
        setInstances(result.instances);
        setResolvedTarget(result.resolvedTarget);
      })
      .catch(() => {
        if (!cancelled) setTargetError(tRef.current("documentWorkflow.implementDialog.loadTargetFailed"));
      })
      .finally(() => {
        if (!cancelled) setLoadingTarget(false);
      });
    return () => {
      cancelled = true;
    };
  }, [projectUuid, selectedAgentUuid]);

  const instanceTargetReady =
    !!selectedInstance && !!selectedInstance.host && !!selectedInstance.cwd;

  const policyError = useMemo<string | null>(() => {
    if (!selectedAgentUuid) return null;
    if (selectedAgent && !selectedAgent.eligible) return null;
    if (!capabilityOk) return null;
    if (surveyScope === "document_and_code") {
      if (targetMode === "agent" && !projectFixedReady) {
        return t("documentWorkflow.implementDialog.cwdRequirementError");
      }
      if (targetMode === "instance" && !selectedInstance) {
        return t("documentWorkflow.implementDialog.selectInstance");
      }
      if (targetMode === "instance" && selectedInstance && !instanceTargetReady) {
        return t("documentWorkflow.implementDialog.cwdRequirementError");
      }
    }
    return null;
  }, [selectedAgentUuid, selectedAgent, capabilityOk, surveyScope, targetMode, projectFixedReady, selectedInstance, instanceTargetReady, t]);

  const offlineQueueNotice = useMemo(() => {
    if (surveyScope !== "document_only" || !selectedAgentUuid) return false;
    if (targetMode === "instance") return false;
    if (!capabilityOk || loadingTarget || targetError) return false;
    return resolvedTarget?.availability !== "ready";
  }, [surveyScope, selectedAgentUuid, targetMode, capabilityOk, loadingTarget, targetError, resolvedTarget]);

  const filteredPickerDocs = useMemo(() => {
    const q = pickerSearch.trim().toLowerCase();
    if (!q) return pickerDocs;
    return pickerDocs.filter((doc) => doc.title.toLowerCase().includes(q));
  }, [pickerDocs, pickerSearch]);

  const existingSelectedDocs = useMemo(
    () =>
      selectedExistingUuids
        .map((uuid) => pickerDocs.find((doc) => doc.uuid === uuid))
        .filter((doc): doc is PickerDocument => !!doc),
    [pickerDocs, selectedExistingUuids],
  );

  const handlePickFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    setDocSourceError(null);
    if (!/\.(md|txt)$/i.test(file.name)) {
      setDocSourceError(t("ideaTracker.startFeature.documentFirst.fileTypeError"));
      setUploadFileName(null);
      setUploadContent("");
      event.target.value = "";
      return;
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      setDocSourceError(t("ideaTracker.startFeature.documentFirst.fileTooBig"));
      setUploadFileName(null);
      setUploadContent("");
      event.target.value = "";
      return;
    }
    try {
      const text = await file.text();
      if (utf8Bytes(text) > MAX_UPLOAD_BYTES) {
        setDocSourceError(t("ideaTracker.startFeature.documentFirst.fileTooBig"));
        return;
      }
      setUploadFileName(file.name);
      setUploadContent(text);
      if (!uploadTitle.trim()) {
        setUploadTitle(file.name.replace(/\.(md|txt)$/i, ""));
      }
    } catch {
      setDocSourceError(t("ideaTracker.startFeature.documentFirst.fileReadError"));
    }
  };

  const addPastedDocument = () => {
    const docTitle = pasteTitle.trim();
    if (!docTitle || !pasteContent.trim()) {
      setDocSourceError(t("ideaTracker.startFeature.documentFirst.pasteRequired"));
      return;
    }
    setDocSourceError(null);
    setNewDocs((current) => [
      ...current,
      {
        id: `paste-${Date.now()}-${current.length}`,
        title: docTitle,
        type: "spec",
        content: pasteContent,
        sourceType: "external_paste",
        originalFileName: null,
      },
    ]);
    setPasteTitle("");
    setPasteContent("");
  };

  const addUploadedDocument = () => {
    const docTitle = uploadTitle.trim();
    if (!docTitle || !uploadContent.trim() || !uploadFileName) {
      setDocSourceError(t("ideaTracker.startFeature.documentFirst.uploadRequired"));
      return;
    }
    setDocSourceError(null);
    setNewDocs((current) => [
      ...current,
      {
        id: `upload-${Date.now()}-${current.length}`,
        title: docTitle,
        type: "spec",
        content: uploadContent,
        sourceType: "external_upload",
        originalFileName: uploadFileName,
      },
    ]);
    setUploadTitle("");
    setUploadFileName(null);
    setUploadContent("");
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const toggleExistingDocument = (doc: PickerDocument) => {
    if (doc.hasActiveRun) return;
    setSelectedExistingUuids((current) =>
      current.includes(doc.uuid)
        ? current.filter((uuid) => uuid !== doc.uuid)
        : [...current, doc.uuid],
    );
  };

  const canSubmit =
    !!title.trim() &&
    !!description.trim() &&
    !!selectedAgentUuid &&
    capabilityOk &&
    !policyError &&
    !isSubmitting &&
    !loadingTarget &&
    (targetMode === "agent" ||
      (selectedInstance?.agentInstanceUuid != null &&
        (surveyScope === "document_only" || instanceTargetReady)));

  const handleSubmit = async () => {
    if (!selectedAgent || !canSubmit) return;
    const assigneeType = targetMode === "instance" ? "agent_instance" : "agent";
    const assigneeUuid =
      targetMode === "instance" && selectedInstance?.agentInstanceUuid
        ? selectedInstance.agentInstanceUuid
        : selectedAgent.uuid;

    let repoScanConfig: Record<string, unknown> | null = null;
    if (surveyScope === "document_and_code") {
      const config: Record<string, unknown> = {};
      const include = splitList(includeText);
      const exclude = splitList(excludeText);
      if (include.length > 0) config.include = include;
      if (exclude.length > 0) config.exclude = exclude;
      if (depth.trim()) {
        const parsed = Number(depth);
        if (Number.isInteger(parsed) && parsed > 0) config.depth = parsed;
      }
      if (cwdHint.trim()) config.cwdHint = cwdHint.trim();
      repoScanConfig = Object.keys(config).length > 0 ? config : null;
    }

    setIsSubmitting(true);
    setError(null);
    const result = await startDocumentFirstWorkflowAction({
      projectUuid,
      title: title.trim(),
      description: description.trim(),
      documents: [
        ...newDocs.map((doc) => ({
          kind: "new" as const,
          title: doc.title,
          type: doc.type,
          content: doc.content,
          sourceType: doc.sourceType,
          originalFileName: doc.originalFileName,
        })),
        ...selectedExistingUuids.map((documentUuid) => ({
          kind: "existing" as const,
          documentUuid,
        })),
      ],
      surveyScope,
      assigneeType,
      assigneeUuid,
      repoScanConfig,
    });
    setIsSubmitting(false);
    if (result.success) {
      toast.success(
        t("ideaTracker.startFeature.documentFirst.submitted"),
        {
          description: t("ideaTracker.startFeature.documentFirst.submittedDescription"),
          duration: 10_000,
          action: (
            <span className="flex shrink-0 items-center gap-2 whitespace-nowrap">
              <Link
                href={`/projects/${projectUuid}/documents/${result.documentUuid}`}
                className="whitespace-nowrap underline underline-offset-2"
              >
                {t("ideaTracker.startFeature.documentFirst.viewDocument")}
              </Link>
              <Link
                href={`/projects/${projectUuid}/workflow-runs/${result.runUuid}`}
                className="whitespace-nowrap underline underline-offset-2"
              >
                {t("ideaTracker.startFeature.documentFirst.viewRun")}
              </Link>
            </span>
          ),
        },
      );
      onSubmitted?.(result);
    } else {
      setError(result.error || t("ideaTracker.startFeature.documentFirst.submitFailed"));
    }
  };

  return (
    <div className="space-y-4 py-2" data-testid="document-first-pane">
      <div className="rounded-lg border border-border bg-muted/30 px-3 py-2">
        <p className="flex items-center gap-2 text-[13px] font-medium text-foreground">
          <FileText className="h-4 w-4 text-primary" />
          {t("ideaTracker.startFeature.documentFirst.heading")}
        </p>
        <p className="mt-0.5 text-[12px] text-muted-foreground">
          {t("ideaTracker.startFeature.documentFirst.description")}
        </p>
      </div>

      {/* Seed title + short description (required) */}
      <section className="space-y-3">
        <div className="space-y-1.5">
          <Label htmlFor="doc-first-title" className="text-[13px] font-medium text-foreground">
            {t("ideaTracker.startFeature.documentFirst.titleLabel")} *
          </Label>
          <Input
            id="doc-first-title"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={t("ideaTracker.startFeature.documentFirst.titlePlaceholder")}
            autoFocus
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="doc-first-description" className="text-[13px] font-medium text-foreground">
            {t("ideaTracker.startFeature.documentFirst.descriptionLabel")} *
          </Label>
          <Textarea
            id="doc-first-description"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder={t("ideaTracker.startFeature.documentFirst.descriptionPlaceholder")}
            rows={3}
            className="resize-none"
          />
        </div>
      </section>

      {/* Additional documents bundle */}
      <section className="space-y-2 rounded-lg border border-border p-3">
        <div>
          <Label className="text-[13px] font-semibold text-foreground">
            {t("ideaTracker.startFeature.documentFirst.documentsLabel")}
          </Label>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {t("ideaTracker.startFeature.documentFirst.documentsHint")}
          </p>
        </div>

        <Tabs value={addMode} onValueChange={(v) => setAddMode(v as typeof addMode)}>
          <TabsList className="grid w-full grid-cols-3">
            <TabsTrigger value="paste">
              {t("ideaTracker.startFeature.documentFirst.tabPaste")}
            </TabsTrigger>
            <TabsTrigger value="upload">
              {t("ideaTracker.startFeature.documentFirst.tabUpload")}
            </TabsTrigger>
            <TabsTrigger value="existing">
              {t("ideaTracker.startFeature.documentFirst.tabExisting")}
            </TabsTrigger>
          </TabsList>
        </Tabs>

        {docSourceError && (
          <p role="alert" className="text-xs text-destructive">{docSourceError}</p>
        )}

        {addMode === "paste" && (
          <div className="space-y-2">
            <Input
              aria-label={t("ideaTracker.startFeature.documentFirst.pasteTitleLabel")}
              value={pasteTitle}
              onChange={(e) => setPasteTitle(e.target.value)}
              placeholder={t("ideaTracker.startFeature.documentFirst.pasteTitlePlaceholder")}
            />
            <Textarea
              aria-label={t("ideaTracker.startFeature.documentFirst.pasteContentLabel")}
              value={pasteContent}
              onChange={(e) => setPasteContent(e.target.value)}
              placeholder={t("ideaTracker.startFeature.documentFirst.pasteContentPlaceholder")}
              rows={3}
              className="resize-none font-mono text-xs"
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={addPastedDocument}
              disabled={!pasteTitle.trim() || !pasteContent.trim()}
            >
              <Plus className="mr-1 h-3.5 w-3.5" />
              {t("ideaTracker.startFeature.documentFirst.addPasteButton")}
            </Button>
          </div>
        )}

        {addMode === "upload" && (
          <div className="space-y-2">
            <Input
              aria-label={t("ideaTracker.startFeature.documentFirst.uploadTitleLabel")}
              value={uploadTitle}
              onChange={(e) => setUploadTitle(e.target.value)}
              placeholder={t("ideaTracker.startFeature.documentFirst.uploadTitlePlaceholder")}
            />
            <div
              className="flex cursor-pointer items-center gap-2 rounded-lg border border-dashed border-border px-3 py-2 text-xs text-muted-foreground hover:border-primary"
              onClick={() => fileInputRef.current?.click()}
            >
              <Upload className="h-4 w-4" />
              <span className="truncate">
                {uploadFileName ?? t("ideaTracker.startFeature.documentFirst.uploadChoose")}
              </span>
              <input
                ref={fileInputRef}
                type="file"
                accept=".md,.txt,text/markdown,text/plain"
                className="hidden"
                aria-label={t("ideaTracker.startFeature.documentFirst.uploadFileLabel")}
                onChange={handlePickFile}
              />
            </div>
            <p className="text-[11px] text-muted-foreground">
              {t("ideaTracker.startFeature.documentFirst.uploadHint")}
            </p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={addUploadedDocument}
              disabled={!uploadTitle.trim() || !uploadContent.trim() || !uploadFileName}
            >
              <Plus className="mr-1 h-3.5 w-3.5" />
              {t("ideaTracker.startFeature.documentFirst.addUploadButton")}
            </Button>
          </div>
        )}

        {addMode === "existing" && (
          <div className="space-y-2">
            <Input
              aria-label={t("ideaTracker.startFeature.documentFirst.existingSearchPlaceholder")}
              value={pickerSearch}
              onChange={(e) => setPickerSearch(e.target.value)}
              placeholder={t("ideaTracker.startFeature.documentFirst.existingSearchPlaceholder")}
            />
            {loadingPicker ? (
              <div className="flex items-center gap-2 py-2 text-xs text-muted-foreground">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                {t("ideaTracker.startFeature.documentFirst.pickerLoading")}
              </div>
            ) : pickerError ? (
              <p role="alert" className="text-xs text-destructive">{pickerError}</p>
            ) : filteredPickerDocs.length === 0 ? (
              <p className="rounded-lg border border-border bg-secondary/40 px-3 py-2 text-xs text-muted-foreground">
                {pickerDocs.length === 0
                  ? t("ideaTracker.startFeature.documentFirst.pickerEmpty")
                  : t("ideaTracker.startFeature.documentFirst.pickerNoMatch")}
              </p>
            ) : (
              <div className="max-h-40 space-y-1 overflow-y-auto rounded-lg border border-border p-1">
                {filteredPickerDocs.map((doc) => {
                  const checked = selectedExistingUuids.includes(doc.uuid);
                  const checkboxId = `existing-doc-${doc.uuid}`;
                  return (
                    <div key={doc.uuid} className="flex items-start gap-2 rounded-md px-2 py-1.5 hover:bg-secondary/50">
                      <Checkbox
                        id={checkboxId}
                        checked={checked}
                        disabled={doc.hasActiveRun}
                        onCheckedChange={() => toggleExistingDocument(doc)}
                        className="mt-0.5"
                      />
                      <Label
                        htmlFor={checkboxId}
                        className={`min-w-0 flex-1 cursor-pointer text-xs font-normal ${
                          doc.hasActiveRun ? "opacity-60" : ""
                        }`}
                      >
                        <span className="block truncate text-foreground">{doc.title}</span>
                        <span className="block text-[11px] text-muted-foreground">
                          {doc.type}
                          {doc.hasActiveRun
                            ? ` · ${t("ideaTracker.startFeature.documentFirst.existingActiveRun")}`
                            : ""}
                        </span>
                      </Label>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {(newDocs.length > 0 || existingSelectedDocs.length > 0) && (
          <div className="space-y-1" data-testid="attached-documents">
            <p className="text-xs font-medium text-foreground">
              {t("ideaTracker.startFeature.documentFirst.attachedDocuments", {
                count: newDocs.length + existingSelectedDocs.length,
              })}
            </p>
            {newDocs.map((doc) => (
              <div key={doc.id} className="flex items-center gap-2 rounded-md border border-border px-2 py-1.5 text-xs">
                <FileText className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate text-foreground">{doc.title}</span>
                <span className="text-[11px] text-muted-foreground">
                  {doc.sourceType === "external_upload"
                    ? t("ideaTracker.startFeature.documentFirst.sourceUpload")
                    : t("ideaTracker.startFeature.documentFirst.sourcePaste")}
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="h-6 w-6"
                  aria-label={t("ideaTracker.startFeature.documentFirst.removeDocument")}
                  onClick={() => setNewDocs((current) => current.filter((item) => item.id !== doc.id))}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              </div>
            ))}
            {existingSelectedDocs.map((doc) => (
              <div key={doc.uuid} className="flex items-center gap-2 rounded-md border border-border px-2 py-1.5 text-xs">
                <FileText className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate text-foreground">{doc.title}</span>
                <span className="text-[11px] text-muted-foreground">
                  {t("ideaTracker.startFeature.documentFirst.sourceExisting")}
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="h-6 w-6"
                  aria-label={t("ideaTracker.startFeature.documentFirst.removeDocument")}
                  onClick={() => toggleExistingDocument(doc)}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              </div>
            ))}
          </div>
        )}
      </section>

      {error && (
        <div role="alert" className="rounded-lg bg-destructive/10 p-3 text-sm text-destructive">
          {error}
        </div>
      )}

      {/* Orchestrator agent */}
      <section className="space-y-2">
        <Label className="text-[13px] font-semibold text-foreground">
          {t("documentWorkflow.implementDialog.agentLabel")} *
        </Label>
        <p className="text-xs text-muted-foreground">
          {t("documentWorkflow.implementDialog.agentDescription")}
        </p>
        {loadingAgents ? (
          <div className="flex items-center gap-2 py-2 text-xs text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
            {t("documentWorkflow.implementDialog.loadingAgents")}
          </div>
        ) : agentsError ? (
          <p role="alert" className="text-xs text-destructive">{agentsError}</p>
        ) : (
          <AgentSelect
            agents={agents.map((agent) => ({ uuid: agent.uuid, name: agent.name }))}
            value={selectedAgentUuid}
            onValueChange={(value) => {
              setSelectedAgentUuid(value);
              setTargetMode("agent");
              setSelectedConnectionUuid(null);
              setError(null);
            }}
            placeholder={t("documentWorkflow.implementDialog.agentPlaceholder")}
            emptyLabel={t("documentWorkflow.implementDialog.noAgents")}
            ariaLabel={t("documentWorkflow.implementDialog.agentLabel")}
          />
        )}

        {selectedAgent && (
          <div
            data-testid="agent-capability-feedback"
            className={
              selectedAgent.eligible
                ? "flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-700 dark:border-emerald-900 dark:bg-[#14281a] dark:text-[#6FD19A]"
                : "flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive"
            }
          >
            {selectedAgent.eligible ? (
              <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            ) : (
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            )}
            <div className="space-y-1">
              {selectedAgent.eligible ? (
                <span>{t("documentWorkflow.implementDialog.capabilityOk")}</span>
              ) : (
                <>
                  {selectedAgent.missingPermissions.length > 0 && (
                    <p>
                      {t("documentWorkflow.implementDialog.missingPermissions", {
                        permissions: selectedAgent.missingPermissions.join(", "),
                      })}
                    </p>
                  )}
                  {!selectedAgent.hasProjectAccess && (
                    <p>{t("documentWorkflow.implementDialog.noProjectAccess")}</p>
                  )}
                </>
              )}
            </div>
          </div>
        )}
      </section>

      {/* Survey scope */}
      <section className="space-y-2">
        <Label className="text-[13px] font-semibold text-foreground">
          {t("documentWorkflow.implementDialog.surveyScopeLabel")}
        </Label>
        <RadioGroup
          value={surveyScope}
          onValueChange={(value) => setSurveyScope(value as "document_only" | "document_and_code")}
          className="grid gap-2 sm:grid-cols-2"
        >
          <div
            className={`rounded-lg border p-3 ${
              surveyScope === "document_only"
                ? "border-primary bg-secondary/60"
                : "border-border bg-card"
            }`}
          >
            <div className="flex items-center gap-2">
              <RadioGroupItem value="document_only" id="doc-first-scope-document-only" />
              <Label htmlFor="doc-first-scope-document-only" className="cursor-pointer text-sm font-medium text-foreground">
                {t("documentWorkflow.implementDialog.scopeDocumentOnly")}
              </Label>
            </div>
            <p className="mt-1.5 text-xs text-muted-foreground">
              {t("documentWorkflow.implementDialog.scopeDocumentOnlyDesc")}
            </p>
          </div>
          <div
            className={`rounded-lg border p-3 ${
              surveyScope === "document_and_code"
                ? "border-primary bg-secondary/60"
                : "border-border bg-card"
            }`}
          >
            <div className="flex items-center gap-2">
              <RadioGroupItem value="document_and_code" id="doc-first-scope-document-and-code" />
              <Label htmlFor="doc-first-scope-document-and-code" className="cursor-pointer text-sm font-medium text-foreground">
                {t("documentWorkflow.implementDialog.scopeDocumentAndCode")}
              </Label>
            </div>
            <p className="mt-1.5 text-xs text-muted-foreground">
              {t("documentWorkflow.implementDialog.scopeDocumentAndCodeDesc")}
            </p>
          </div>
        </RadioGroup>
      </section>

      {/* Execution target */}
      <section className="space-y-2">
        <Label className="text-[13px] font-semibold text-foreground">
          {t("documentWorkflow.implementDialog.executionTargetLabel")}
        </Label>
        <RadioGroup
          value={targetMode}
          onValueChange={(value) => setTargetMode(value as "agent" | "instance")}
          className="space-y-2"
        >
          <div className="flex items-start gap-2 rounded-lg border border-border p-3">
            <RadioGroupItem value="agent" id="doc-first-target-agent" className="mt-0.5" />
            <div className="space-y-1">
              <Label htmlFor="doc-first-target-agent" className="cursor-pointer text-sm font-medium text-foreground">
                {t("documentWorkflow.implementDialog.agentTargetLabel")}
              </Label>
              <p className="text-xs text-muted-foreground">
                {t("documentWorkflow.implementDialog.agentTargetDesc")}
              </p>
            </div>
          </div>
          <div className="flex items-start gap-2 rounded-lg border border-border p-3">
            <RadioGroupItem value="instance" id="doc-first-target-instance" className="mt-0.5" disabled={onlineInstances.length === 0} />
            <div className="space-y-1">
              <Label htmlFor="doc-first-target-instance" className="cursor-pointer text-sm font-medium text-foreground">
                {t("documentWorkflow.implementDialog.instanceTargetLabel")}
              </Label>
              <p className="text-xs text-muted-foreground">
                {t("documentWorkflow.implementDialog.instanceTargetDesc")}
              </p>
            </div>
          </div>
        </RadioGroup>

        {loadingTarget && selectedAgentUuid && (
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            {t("documentWorkflow.implementDialog.loadingTarget")}
          </div>
        )}
        {targetError && <p role="alert" className="text-xs text-destructive">{targetError}</p>}

        {targetMode === "agent" && selectedAgentUuid && !loadingTarget && (
          <div className="rounded-lg border border-border bg-secondary/50 px-3 py-2 text-xs text-muted-foreground">
            {projectFixedReady ? (
              <p className="break-all font-mono text-foreground">
                {t("documentWorkflow.implementDialog.projectFixedReady", {
                  host: resolvedTarget?.host ?? "",
                  cwd: resolvedTarget?.cwd ?? "",
                })}
              </p>
            ) : (
              <p>{t("documentWorkflow.implementDialog.projectFixedMissing")}</p>
            )}
          </div>
        )}

        {targetMode === "instance" && selectedAgentUuid && !loadingTarget && (
          <div className="space-y-2">
            {onlineInstances.length === 0 ? (
              <p className="rounded-lg border border-border bg-secondary/50 px-3 py-2 text-xs text-muted-foreground">
                {t("documentWorkflow.implementDialog.noOnlineInstances")}
              </p>
            ) : (
              <InstancePicker
                instances={onlineInstances}
                selectedConnectionUuid={selectedConnectionUuid}
                onSelect={(instance) => setSelectedConnectionUuid(instance.connectionUuid)}
                ariaLabel={t("documentWorkflow.implementDialog.instanceTargetLabel")}
              />
            )}
          </div>
        )}
      </section>

      {/* Repo scan configuration */}
      {surveyScope === "document_and_code" && (
        <section className="space-y-3 rounded-lg border border-border p-3">
          <div>
            <Label className="text-[13px] font-semibold text-foreground">
              {t("documentWorkflow.implementDialog.repoScanTitle")}
            </Label>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {t("documentWorkflow.implementDialog.repoScanDescription")}
            </p>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="doc-first-repo-include" className="text-xs font-medium text-foreground">
                {t("documentWorkflow.implementDialog.includeLabel")}
              </Label>
              <Input
                id="doc-first-repo-include"
                value={includeText}
                onChange={(e) => setIncludeText(e.target.value)}
                placeholder={t("documentWorkflow.implementDialog.includePlaceholder")}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="doc-first-repo-exclude" className="text-xs font-medium text-foreground">
                {t("documentWorkflow.implementDialog.excludeLabel")}
              </Label>
              <Input
                id="doc-first-repo-exclude"
                value={excludeText}
                onChange={(e) => setExcludeText(e.target.value)}
                placeholder={t("documentWorkflow.implementDialog.excludePlaceholder")}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="doc-first-repo-depth" className="text-xs font-medium text-foreground">
                {t("documentWorkflow.implementDialog.depthLabel")}
              </Label>
              <Input
                id="doc-first-repo-depth"
                type="number"
                min={1}
                value={depth}
                onChange={(e) => setDepth(e.target.value)}
                placeholder={t("documentWorkflow.implementDialog.depthPlaceholder")}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="doc-first-repo-cwd-hint" className="text-xs font-medium text-foreground">
                {t("documentWorkflow.implementDialog.cwdHintLabel")}
              </Label>
              <Input
                id="doc-first-repo-cwd-hint"
                value={cwdHint}
                onChange={(e) => setCwdHint(e.target.value)}
                placeholder={t("documentWorkflow.implementDialog.cwdHintPlaceholder")}
              />
            </div>
          </div>
        </section>
      )}

      {offlineQueueNotice && (
        <div
          role="status"
          className="rounded-lg border border-[#E8C48A] bg-[#FFF8E1] px-3 py-2 text-xs text-[#9A6B00] dark:border-[#5a431c] dark:bg-[#332a12] dark:text-[#E0B44E]"
        >
          {t("documentWorkflow.implementDialog.offlineQueueNotice")}
        </div>
      )}

      {policyError && (
        <div role="alert" className="rounded-lg bg-destructive/10 p-3 text-xs text-destructive">
          {policyError}
        </div>
      )}

      <p className="text-[11px] text-muted-foreground">
        {t("ideaTracker.startFeature.documentFirst.progressiveDocsNote")}
      </p>

      <div className="flex items-center justify-end gap-2 pt-1">
        <Button
          type="button"
          onClick={handleSubmit}
          disabled={!canSubmit}
          className="bg-primary text-white hover:bg-[#B56A42]"
        >
          {isSubmitting ? (
            <>
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              {t("documentWorkflow.implementDialog.starting")}
            </>
          ) : (
            <>
              <Workflow className="mr-2 h-4 w-4" />
              {t("ideaTracker.startFeature.documentFirst.submit")}
            </>
          )}
        </Button>
      </div>
    </div>
  );
}
