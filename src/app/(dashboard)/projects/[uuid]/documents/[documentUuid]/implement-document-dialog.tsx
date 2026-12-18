"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "@/hooks/use-progress-router";
import { useTranslations } from "next-intl";
import { Loader2, Play, Workflow, AlertCircle, CheckCircle2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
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
  startDocumentWorkflowAction,
} from "../document-workflow-actions";

interface WorkflowAgentOption {
  uuid: string;
  name: string;
  roles: string[];
  effectivePermissions: string[];
  missingPermissions: string[];
  hasProjectAccess: boolean;
  eligible: boolean;
}

interface ImplementDocumentDialogProps {
  projectUuid: string;
  documentUuid: string;
  documentTitle: string;
  hasActiveRun: boolean;
}

function splitList(value: string): string[] {
  return value
    .split(/[\n,]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

export function ImplementDocumentDialog({
  projectUuid,
  documentUuid,
  documentTitle,
  hasActiveRun,
}: ImplementDocumentDialogProps) {
  const t = useTranslations();
  const tRef = useRef(t);
  tRef.current = t;
  const router = useRouter();

  const [open, setOpen] = useState(false);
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
    const result = await getDocumentWorkflowCandidatesAction(projectUuid);
    setLoadingAgents(false);
    setAgentsLoaded(true);
    if (!result.success) {
      setAgents([]);
      setAgentsError(result.error || tRef.current("documentWorkflow.implementDialog.loadAgentsFailed"));
      return;
    }
    setAgents(result.agents);
  }, [projectUuid]);

  useEffect(() => {
    if (open && !agentsLoaded && !loadingAgents) {
      void loadAgents();
    }
  }, [open, agentsLoaded, loadingAgents, loadAgents]);

  useEffect(() => {
    if (!open || !selectedAgentUuid) {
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
      .finally(() => {
        if (!cancelled) setLoadingTarget(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, projectUuid, selectedAgentUuid]);

  const resetForm = () => {
    setSelectedAgentUuid("");
    setInstances([]);
    setResolvedTarget(null);
    setTargetMode("agent");
    setSelectedConnectionUuid(null);
    setSurveyScope("document_only");
    setIncludeText("");
    setExcludeText("");
    setDepth("");
    setCwdHint("");
    setError(null);
    setTargetError(null);
    setAgentsLoaded(false);
  };

  // Client-side policy feedback mirrors the server start-policy validation.
  const instanceTargetReady =
    !!selectedInstance && !!selectedInstance.host && !!selectedInstance.cwd;

  const policyError = useMemo<string | null>(() => {
    if (!selectedAgentUuid) return null;
    if (selectedAgent && !selectedAgent.eligible) {
      return null; // capability feedback block explains this in detail
    }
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

  const canSubmit =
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
    const result = await startDocumentWorkflowAction({
      projectUuid,
      documentUuid,
      surveyScope,
      assigneeType,
      assigneeUuid,
      repoScanConfig,
    });
    setIsSubmitting(false);
    if (result.success) {
      setOpen(false);
      resetForm();
      router.refresh();
    } else {
      setError(result.error || t("documentWorkflow.implementDialog.startFailed"));
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) resetForm();
      }}
    >
      <DialogTrigger asChild>
        <Button
          disabled={hasActiveRun}
          title={hasActiveRun ? t("documentWorkflow.implementDialog.activeRunExists") : undefined}
          className="gap-2 bg-primary text-white hover:bg-[#B56A42]"
        >
          <Play className="h-4 w-4" />
          {t("documentWorkflow.implementDocument")}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[92svh] overflow-y-auto sm:max-w-[620px]">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Workflow className="h-5 w-5 text-primary" />
            {t("documentWorkflow.implementDialog.title")}
          </DialogTitle>
          <DialogDescription>
            {t("documentWorkflow.implementDialog.description", { title: documentTitle })}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-5 py-2">
          {hasActiveRun && (
            <div role="status" className="rounded-lg border border-border bg-secondary px-3 py-2 text-sm text-muted-foreground">
              {t("documentWorkflow.implementDialog.activeRunExists")}
            </div>
          )}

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
                  <RadioGroupItem value="document_only" id="scope-document-only" />
                  <Label htmlFor="scope-document-only" className="cursor-pointer text-sm font-medium text-foreground">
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
                  <RadioGroupItem value="document_and_code" id="scope-document-and-code" />
                  <Label htmlFor="scope-document-and-code" className="cursor-pointer text-sm font-medium text-foreground">
                    {t("documentWorkflow.implementDialog.scopeDocumentAndCode")}
                  </Label>
                </div>
                <p className="mt-1.5 text-xs text-muted-foreground">
                  {t("documentWorkflow.implementDialog.scopeDocumentAndCodeDesc")}
                </p>
              </div>
            </RadioGroup>
          </section>

          {/* Execution target / assignee instance */}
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
                <RadioGroupItem value="agent" id="target-agent" className="mt-0.5" />
                <div className="space-y-1">
                  <Label htmlFor="target-agent" className="cursor-pointer text-sm font-medium text-foreground">
                    {t("documentWorkflow.implementDialog.agentTargetLabel")}
                  </Label>
                  <p className="text-xs text-muted-foreground">
                    {t("documentWorkflow.implementDialog.agentTargetDesc")}
                  </p>
                </div>
              </div>
              <div className="flex items-start gap-2 rounded-lg border border-border p-3">
                <RadioGroupItem value="instance" id="target-instance" className="mt-0.5" disabled={onlineInstances.length === 0} />
                <div className="space-y-1">
                  <Label htmlFor="target-instance" className="cursor-pointer text-sm font-medium text-foreground">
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
                  <Label htmlFor="repo-include" className="text-xs font-medium text-foreground">
                    {t("documentWorkflow.implementDialog.includeLabel")}
                  </Label>
                  <Input
                    id="repo-include"
                    value={includeText}
                    onChange={(e) => setIncludeText(e.target.value)}
                    placeholder={t("documentWorkflow.implementDialog.includePlaceholder")}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="repo-exclude" className="text-xs font-medium text-foreground">
                    {t("documentWorkflow.implementDialog.excludeLabel")}
                  </Label>
                  <Input
                    id="repo-exclude"
                    value={excludeText}
                    onChange={(e) => setExcludeText(e.target.value)}
                    placeholder={t("documentWorkflow.implementDialog.excludePlaceholder")}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="repo-depth" className="text-xs font-medium text-foreground">
                    {t("documentWorkflow.implementDialog.depthLabel")}
                  </Label>
                  <Input
                    id="repo-depth"
                    type="number"
                    min={1}
                    value={depth}
                    onChange={(e) => setDepth(e.target.value)}
                    placeholder={t("documentWorkflow.implementDialog.depthPlaceholder")}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="repo-cwd-hint" className="text-xs font-medium text-foreground">
                    {t("documentWorkflow.implementDialog.cwdHintLabel")}
                  </Label>
                  <Input
                    id="repo-cwd-hint"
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
            disabled={!canSubmit}
            className="bg-primary text-white hover:bg-[#B56A42]"
          >
            {isSubmitting ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                {t("documentWorkflow.implementDialog.starting")}
              </>
            ) : (
              t("documentWorkflow.implementDialog.start")
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
