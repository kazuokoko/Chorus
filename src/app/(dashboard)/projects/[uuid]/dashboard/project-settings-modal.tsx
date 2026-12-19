"use client";

import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useRouter } from "@/hooks/use-progress-router";
import { useTranslations } from "next-intl";
import { Settings, Loader2, Lock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Separator } from "@/components/ui/separator";
import { ProjectTeamTab } from "@/components/agent-team/project-team-tab";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Switch } from "@/components/ui/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { updateProjectAction, deleteProjectAction } from "../actions";
import {
  ProjectAgentCwdSettings,
  type ProjectAgentCwdSettingsHandle,
} from "@/components/project-agent-cwd-settings";
import {
  ProjectAccessTab,
  type ProjectAccessLevel,
  type ProjectVisibility,
} from "./project-access-tab";
import { DocumentTypesTab } from "./document-types-tab";

interface ProjectAccessInfo {
  visibility: ProjectVisibility;
  accessLevel: ProjectAccessLevel;
  publicAllowed?: boolean;
}

interface ProjectSettingsModalProps {
  projectUuid: string;
  projectName: string;
  projectDescription: string | null;
  documentFirstEnabled?: boolean;
  defaultWorkflowType?: string;
}

export function ProjectSettingsModal({
  projectUuid,
  projectName,
  projectDescription,
  documentFirstEnabled: initialDocumentFirstEnabled = false,
  defaultWorkflowType: initialDefaultWorkflowType = "idea_first",
}: ProjectSettingsModalProps) {
  const t = useTranslations();
  const searchParams = useSearchParams();
  const router = useRouter();
  const initialSettings = searchParams.get("settings");
  const [open, setOpen] = useState(
    initialSettings === "agent-cwds" ||
      initialSettings === "team" ||
      initialSettings === "document-types",
  );
  const [activeTab, setActiveTab] = useState(
    initialSettings === "team"
      ? "team"
      : initialSettings === "document-types"
        ? "document-types"
        : "general",
  );
  const [teamDirty, setTeamDirty] = useState(false);
  const [teamBusy, setTeamBusy] = useState(false);
  const [pendingNavigation, setPendingNavigation] = useState<string | null>(null);

  const navigateSettings = (target: string) => {
    if (teamBusy) return;
    if (teamDirty) {
      setPendingNavigation(target);
      return;
    }
    if (target === "close") setOpen(false);
    else setActiveTab(target);
  };
  const [name, setName] = useState(projectName);
  const [description, setDescription] = useState(projectDescription || "");
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [docFirstEnabled, setDocFirstEnabled] = useState(Boolean(initialDocumentFirstEnabled));
  const [defaultWorkflowType, setDefaultWorkflowType] = useState(
    initialDocumentFirstEnabled && initialDefaultWorkflowType === "document_first"
      ? "document_first"
      : "idea_first",
  );
  // Discard unsaved workflow toggles whenever the dialog closes (cancel/save)
  // or the server props refresh, keeping the controls in sync with persisted state.
  useEffect(() => {
    if (open) return;
    setDocFirstEnabled(Boolean(initialDocumentFirstEnabled));
    setDefaultWorkflowType(
      initialDocumentFirstEnabled && initialDefaultWorkflowType === "document_first"
        ? "document_first"
        : "idea_first",
    );
  }, [open, initialDocumentFirstEnabled, initialDefaultWorkflowType]);
  const [generalError, setGeneralError] = useState<string | null>(null);
  const cwdSettingsRef = useRef<ProjectAgentCwdSettingsHandle>(null);
  const [cwdError, setCwdError] = useState<{ agentUuid: string; message: string } | null>(null);
  const [access, setAccess] = useState<ProjectAccessInfo | null>(null);
  const [accessFailed, setAccessFailed] = useState(false);

  // The caller's effective access level and the project's visibility drive
  // which settings are editable (private projects: admin only). Re-fetched after
  // member changes in the Access tab (an admin may have demoted themself).
  const [accessReload, setAccessReload] = useState(0);
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/projects/${projectUuid}`);
        const body = await res.json();
        if (cancelled) return;
        if (res.ok && body?.success) {
          let publicAllowed = !body.data.groupUuid;
          if (body.data.groupUuid) {
            const groupRes = await fetch(`/api/project-groups/${body.data.groupUuid}`);
            const groupBody = await groupRes.json();
            publicAllowed = groupRes.ok && groupBody?.success && groupBody.data.visibility === "public";
            if (cancelled) return;
          }
          setAccess({ visibility: body.data.visibility, accessLevel: body.data.accessLevel, publicAllowed });
          setAccessFailed(false);
        } else {
          setAccess(null);
          setAccessFailed(true);
        }
      } catch {
        if (!cancelled) {
          setAccess(null);
          setAccessFailed(true);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, projectUuid, accessReload]);

  // Public projects: every company member manages settings. Private: admins only.
  const lockedByAccess = access?.visibility === "private" && access.accessLevel !== "admin";
  // Also disabled while access is still loading, so a non-admin on a private
  // project never briefly sees enabled controls (the hint shows only once known).
  // Fail closed: also disabled while access is loading or could not be read
  // (the hint shows only once access is known; a load error is shown instead).
  const settingsLocked = lockedByAccess || !access;

  const handleVisibilityChange = (visibility: ProjectVisibility) => {
    setAccess((prev) => (prev ? { ...prev, visibility } : prev));
    router.refresh();
  };
  const handleSave = async () => {
    setSaving(true);
    setCwdError(null);
    setGeneralError(null);
    const cwdMutations = await cwdSettingsRef.current?.validate();
    if (!cwdMutations) {
      setSaving(false);
      return;
    }
    const result = await updateProjectAction(projectUuid, {
      name,
      description: description || null,
      documentFirstEnabled: docFirstEnabled,
      defaultWorkflowType: docFirstEnabled ? defaultWorkflowType : "idea_first",
      agentCwds: {
        upserts: cwdMutations.upserts.map(({ agentUuid, validationRequestUuid }) => ({
          agentUuid,
          validationRequestUuid,
        })),
        clears: cwdMutations.clears,
      },
    });
    setSaving(false);
    if (result.success) {
      window.dispatchEvent(new CustomEvent("project-cwd-updated", {
        detail: { projectUuid },
      }));
      setOpen(false);
      router.refresh();
    } else if (result.error.agentUuid) {
      setCwdError({ agentUuid: result.error.agentUuid, message: result.error.message });
    } else {
      setGeneralError(result.error.message || t("projectSettings.workflow.saveFailed"));
    }
  };

  const handleDelete = async () => {
    setDeleting(true);
    const result = await deleteProjectAction(projectUuid);
    if (result && !result.success) {
      setDeleting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => { if (next) setOpen(true); else navigateSettings("close"); }}>
      <DialogTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          className="gap-1.5 rounded-lg border-[#E5E2DC] dark:border-[#2a2a2e] bg-card text-[12px] font-normal text-foreground hover:border-primary hover:bg-card"
        >
          <Settings className="h-3.5 w-3.5 text-muted-foreground" />
          {t("dashboard.settings")}
        </Button>
      </DialogTrigger>
      <DialogContent aria-describedby={undefined} className="flex max-h-[90svh] flex-col gap-0 overflow-hidden rounded-2xl border-0 p-0 sm:max-w-[620px]">
        <DialogHeader className="px-7 py-6">
          <DialogTitle className="text-[20px] font-semibold tracking-tight text-foreground">
            {t("projectSettings.title")}
          </DialogTitle>
        </DialogHeader>

        <Separator className="bg-[#E5E2DC] dark:bg-[#26241f]" />

        <Tabs value={activeTab} onValueChange={navigateSettings} className="min-h-0 flex-1 gap-0">
        <div className="px-5 pt-4 sm:px-7">
          <TabsList className="flex-wrap">
            <TabsTrigger value="general">{t("projectAccess.tabs.general")}</TabsTrigger>
            <TabsTrigger value="access">{t("projectAccess.tabs.access")}</TabsTrigger>
            <TabsTrigger value="team">{t("projectTeam.tab")}</TabsTrigger>
            <TabsTrigger value="document-types">{t("projectAccess.tabs.documentTypes")}</TabsTrigger>
          </TabsList>
        </div>
        <TabsContent value="general" className="min-h-0 overflow-y-auto">
        <div className="flex flex-col gap-7 p-5 sm:p-7">
          {lockedByAccess && (
            <p
              data-testid="settings-locked-hint"
              className="flex items-center gap-2 rounded-lg border border-border bg-muted px-3 py-2 text-[12px] text-muted-foreground"
            >
              <Lock className="h-3.5 w-3.5 shrink-0" />
              {t("projectAccess.settingsLockedHint")}
            </p>
          )}
          {accessFailed && (
            <p
              data-testid="settings-access-failed"
              role="alert"
              className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-[12px] text-destructive"
            >
              {t("projectAccess.loadFailed")}
            </p>
          )}
          {/* Basic Information */}
          <div className="flex flex-col gap-5">
            <h3 className="text-[14px] font-semibold text-foreground">
              {t("projectSettings.basicInfo")}
            </h3>

            <div className="flex flex-col gap-1.5">
              <Label className="text-[12px] font-medium text-muted-foreground">
                {t("projectSettings.projectName")}
              </Label>
              <Input
                value={name}
                onChange={(e) => setName(e.target.value)}
                disabled={settingsLocked}
                className="h-11 rounded-[10px] border-[#E5E2DC] dark:border-[#2a2a2e] text-[14px] text-foreground focus-visible:ring-primary"
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <Label className="text-[12px] font-medium text-muted-foreground">
                {t("projectSettings.description")}
              </Label>
              <Textarea
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                disabled={settingsLocked}
                rows={3}
                className="resize-none rounded-[10px] border-[#E5E2DC] dark:border-[#2a2a2e] text-[14px] text-foreground focus-visible:ring-primary"
              />
            </div>

          </div>

          <Separator className="bg-[#E5E2DC] dark:bg-[#26241f]" />

          {/* Document-first workflow capability + default workflow type */}
          <div className="flex flex-col gap-4">
            <div>
              <h3 className="text-[14px] font-semibold text-foreground">
                {t("projectSettings.workflow.title")}
              </h3>
              <p className="mt-1 text-[12px] text-muted-foreground">
                {t("projectSettings.workflow.description")}
              </p>
            </div>

            <div className="flex items-start justify-between gap-4 rounded-xl border border-border p-4">
              <div className="min-w-0">
                <Label htmlFor="document-first-enabled" className="text-[13px] font-medium text-foreground">
                  {t("projectSettings.workflow.enableLabel")}
                </Label>
                <p className="mt-1 text-[12px] text-muted-foreground">
                  {t("projectSettings.workflow.enableDescription")}
                </p>
              </div>
              <Switch
                id="document-first-enabled"
                checked={docFirstEnabled}
                disabled={settingsLocked}
                onCheckedChange={(checked) => {
                  setDocFirstEnabled(checked);
                  if (!checked) setDefaultWorkflowType("idea_first");
                  setGeneralError(null);
                }}
                aria-label={t("projectSettings.workflow.enableLabel")}
              />
            </div>

            <div className="rounded-xl border border-border p-4">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
                <div className="min-w-0">
                  <Label htmlFor="default-workflow-type" className="text-[13px] font-medium text-foreground">
                    {t("projectSettings.workflow.defaultLabel")}
                  </Label>
                  <p className="mt-1 text-[12px] text-muted-foreground">
                    {t("projectSettings.workflow.defaultDescription")}
                  </p>
                </div>
                <Select
                  value={docFirstEnabled ? defaultWorkflowType : "idea_first"}
                  onValueChange={(value) => {
                    if (!docFirstEnabled && value === "document_first") {
                      setGeneralError(t("projectSettings.workflow.invariantError"));
                      return;
                    }
                    setDefaultWorkflowType(value);
                    setGeneralError(null);
                  }}
                  disabled={settingsLocked || !docFirstEnabled}
                >
                  <SelectTrigger
                    id="default-workflow-type"
                    className="w-full shrink-0 border-border sm:w-48"
                    aria-label={t("projectSettings.workflow.defaultLabel")}
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="idea_first">
                      {t("projectSettings.workflow.defaultIdeaFirst")}
                    </SelectItem>
                    <SelectItem value="document_first">
                      {t("projectSettings.workflow.defaultDocumentFirst")}
                    </SelectItem>
                  </SelectContent>
                </Select>
              </div>
              {!docFirstEnabled && (
                <p
                  data-testid="workflow-disabled-reset-note"
                  className="mt-3 rounded-lg border border-border bg-secondary px-3 py-2 text-[12px] text-muted-foreground"
                >
                  {t("projectSettings.workflow.disabledResetNote")}
                </p>
              )}
            </div>
          </div>

          <Separator className="bg-[#E5E2DC] dark:bg-[#26241f]" />

          <ProjectAgentCwdSettings
            disabled={settingsLocked}
            ref={cwdSettingsRef}
            projectUuid={projectUuid}
            agentError={cwdError}
          />

          {generalError && (
            <p
              role="alert"
              data-testid="settings-general-error"
              className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-[12px] text-destructive"
            >
              {generalError}
            </p>
          )}

          <Button
            onClick={handleSave}
            disabled={saving || settingsLocked || !name.trim()}
            className="w-fit rounded-[10px] bg-primary px-6 text-[13px] font-semibold text-white hover:bg-[#B56A42]"
          >
            {saving ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                {t("projectSettings.saving")}
              </>
            ) : (
              t("projectSettings.saveChanges")
            )}
          </Button>

          <Separator className="bg-[#E5E2DC] dark:bg-[#26241f]" />

          {/* Danger Zone */}
          <div className="flex flex-col gap-4">
            <h3 className="text-[14px] font-semibold text-[#C4574C] dark:text-[#F0897E]">
              {t("projectSettings.dangerZone")}
            </h3>

            <div className="rounded-xl border border-[#C4574C40] bg-[#C4574C08] px-[18px] py-4">
              <div className="flex items-center justify-between">
                <div className="flex flex-col gap-1">
                  <span className="text-[13px] font-semibold text-foreground">
                    {t("projectSettings.deleteTitle")}
                  </span>
                  <span className="text-[12px] text-muted-foreground">
                    {t("projectSettings.deleteDescription")}
                  </span>
                  {lockedByAccess && (
                    <span className="text-[12px] text-muted-foreground">
                      {t("projectAccess.deleteLockedHint")}
                    </span>
                  )}
                </div>
                <AlertDialog>
                  <AlertDialogTrigger asChild>
                    <Button
                      variant="destructive"
                      size="sm"
                      disabled={settingsLocked}
                      className="ml-4 shrink-0 rounded-lg bg-[#C4574C] px-[18px] text-[12px] font-medium hover:bg-[#B3463B]"
                    >
                      {t("common.delete")}
                    </Button>
                  </AlertDialogTrigger>
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>
                        {t("projectOverview.deleteProject")}
                      </AlertDialogTitle>
                      <AlertDialogDescription>
                        {t("projectOverview.deleteProjectConfirm", {
                          name: projectName,
                        })}
                      </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel>
                        {t("common.cancel")}
                      </AlertDialogCancel>
                      <AlertDialogAction
                        variant="destructive"
                        onClick={handleDelete}
                        disabled={deleting}
                      >
                        {deleting ? (
                          <>
                            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                            {t("common.delete")}
                          </>
                        ) : (
                          t("common.delete")
                        )}
                      </AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              </div>
            </div>
          </div>
        </div>
        </TabsContent>
        <TabsContent value="access" className="min-h-0 overflow-y-auto">
          <div className="p-5 sm:p-7">
            {access ? (
              <ProjectAccessTab
                projectUuid={projectUuid}
                visibility={access.visibility}
                accessLevel={access.accessLevel}
                publicAllowed={access.publicAllowed}
                onVisibilityChange={handleVisibilityChange}
                onMembersChanged={() => setAccessReload((n) => n + 1)}
              />
            ) : accessFailed ? (
              <p className="text-[12px] text-destructive">{t("projectAccess.loadFailed")}</p>
            ) : (
              <p className="flex items-center gap-2 text-[12px] text-muted-foreground">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                {t("projectAccess.loading")}
              </p>
            )}
          </div>
        </TabsContent>
        <TabsContent value="team" className="min-h-0 overflow-y-auto">
          <div className="p-5 sm:p-7">
            <ProjectTeamTab projectUuid={projectUuid} onDirtyChange={setTeamDirty} onBusyChange={setTeamBusy} />
          </div>
        </TabsContent>
        <TabsContent value="document-types" className="min-h-0 overflow-y-auto">
          <div className="p-5 sm:p-7">
            {access ? (
              <DocumentTypesTab
                projectUuid={projectUuid}
                canManage={access.accessLevel !== "viewer"}
              />
            ) : accessFailed ? (
              <p className="text-[12px] text-destructive">{t("projectAccess.loadFailed")}</p>
            ) : (
              <p className="flex items-center gap-2 text-[12px] text-muted-foreground">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                {t("projectAccess.loading")}
              </p>
            )}
          </div>
        </TabsContent>
        </Tabs>
        <AlertDialog open={pendingNavigation !== null} onOpenChange={(next) => { if (!next) setPendingNavigation(null); }}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{t("projectTeam.discardTitle")}</AlertDialogTitle>
              <AlertDialogDescription>{t("projectTeam.discardDescription")}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{t("projectTeam.keepEditing")}</AlertDialogCancel>
              <AlertDialogAction variant="destructive" onClick={() => {
                setTeamDirty(false);
                if (pendingNavigation === "close") setOpen(false);
                else if (pendingNavigation) setActiveTab(pendingNavigation);
                setPendingNavigation(null);
              }}>{t("projectTeam.discard")}</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </DialogContent>
    </Dialog>
  );
}
