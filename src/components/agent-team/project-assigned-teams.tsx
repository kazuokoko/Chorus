"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { Bot, Loader2, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { teamRequest } from "@/components/agent-team/team-request";
import type { AgentTeamDto } from "@/types/agent-team";
import type { ProjectAssignedAgentTeamDto } from "@/types/project-assigned-agent-team";

const jsonHeaders = { "Content-Type": "application/json" };

interface ProjectAssignedTeamsSectionProps {
  projectUuid: string;
  isAdmin: boolean;
  onChanged?: () => void;
}

/**
 * Map a service error code to a localized message key.
 * Map mã lỗi từ service sang key message đã localize.
 *
 * @param error Error thrown by `teamRequest`. / Lỗi do `teamRequest` ném ra.
 * @returns Translation key under `projectAccess.agentTeams`. / Key dịch trong `projectAccess.agentTeams`.
 */
function errorKey(error: unknown): string {
  const code = (error as { code?: string } | null)?.code;
  if (code === "FORBIDDEN") return "errors.forbidden";
  if (code === "CONFLICT") return "errors.conflict";
  if (code === "VALIDATION_ERROR" || code === "BAD_REQUEST") return "errors.invalid";
  if (code === "NOT_FOUND") return "errors.notFound";
  return "errors.generic";
}

/**
 * Render and manage the agent-team execution whitelist of one project.
 * Render và quản lý whitelist agent team được phép xử lý một project.
 *
 * The section is read-only for non-admin project members. Administrators can
 * assign only team templates they own; enforcement itself is performed by the
 * server-side project-access layer.
 * Section này read-only với member không phải admin. Admin chỉ có thể gán team
 * template do chính mình sở hữu; việc enforcement do project-access layer phía
 * server thực hiện.
 *
 * @param props Project UUID, admin flag, and optional change callback. / UUID project, cờ admin và callback khi thay đổi.
 * @returns Project assigned-teams settings section. / Section cấu hình team đã gán của project.
 */
export function ProjectAssignedTeamsSection({ projectUuid, isAdmin, onChanged }: ProjectAssignedTeamsSectionProps) {
  const t = useTranslations("projectAccess.agentTeams");
  const [assignments, setAssignments] = useState<ProjectAssignedAgentTeamDto[] | null>(null);
  const [templates, setTemplates] = useState<AgentTeamDto[]>([]);
  const [loadFailed, setLoadFailed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedTeam, setSelectedTeam] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const assignmentsUrl = `/api/projects/${projectUuid}/agent-team-assignments`;

  const load = useCallback(async () => {
    try {
      const [assignmentData, templateData] = await Promise.all([
        teamRequest<{ assignments: ProjectAssignedAgentTeamDto[] }>(assignmentsUrl),
        isAdmin ? teamRequest<AgentTeamDto[]>("/api/agent-teams") : Promise.resolve([]),
      ]);
      setAssignments(assignmentData.assignments);
      setTemplates(templateData);
      setLoadFailed(false);
      setError(null);
    } catch {
      setLoadFailed(true);
    }
  }, [assignmentsUrl, isAdmin]);

  useEffect(() => {
    void load();
  }, [load]);

  const assignedTeamUuids = useMemo(
    () => new Set((assignments ?? []).map((assignment) => assignment.teamUuid)),
    [assignments],
  );
  const availableTemplates = templates.filter((template) => !assignedTeamUuids.has(template.uuid));

  const assignTeam = async () => {
    if (!selectedTeam) return;
    setBusy("assign");
    setError(null);
    try {
      await teamRequest(assignmentsUrl, {
        method: "POST",
        headers: jsonHeaders,
        body: JSON.stringify({ teamUuid: selectedTeam }),
      });
      toast.success(t("assigned"));
      setSelectedTeam("");
      await load();
      onChanged?.();
    } catch (caught) {
      setError(t(errorKey(caught)));
    } finally {
      setBusy(null);
    }
  };

  const unassignTeam = async (assignment: ProjectAssignedAgentTeamDto) => {
    setBusy(assignment.teamUuid);
    setError(null);
    try {
      await teamRequest(`${assignmentsUrl}/${assignment.teamUuid}`, { method: "DELETE" });
      toast.success(t("unassigned"));
      await load();
      onChanged?.();
    } catch (caught) {
      setError(t(errorKey(caught)));
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="flex min-w-0 flex-col gap-3" data-testid="project-assigned-agent-teams">
      <div className="flex flex-col gap-1">
        <h3 className="text-[14px] font-semibold text-foreground">{t("title")}</h3>
        <p className="text-[12px] text-muted-foreground">{t("description")}</p>
      </div>

      {assignments !== null && (
        <p className="rounded-lg border border-border bg-muted px-3 py-2 text-[12px] text-muted-foreground">
          {assignments.length > 0 ? t("restrictedHint") : t("unrestrictedHint")}
        </p>
      )}

      {error && (
        <div role="alert" className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-[12px] text-destructive">
          {error}
        </div>
      )}

      {assignments === null ? (
        loadFailed ? (
          <p className="text-[12px] text-destructive">{t("loadFailed")}</p>
        ) : (
          <p className="flex items-center gap-2 text-[12px] text-muted-foreground">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            {t("loading")}
          </p>
        )
      ) : assignments.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border px-3 py-4 text-center text-[12px] text-muted-foreground">
          {t("empty")}
        </p>
      ) : (
        <div className="flex flex-col gap-2">
          {assignments.map((assignment) => {
            const uniqueMembers = [...new Map(assignment.members.map((member) => [member.agentUuid, member])).values()];
            const visibleMembers = uniqueMembers.slice(0, 5);
            const hiddenCount = uniqueMembers.length - visibleMembers.length;
            const removing = busy === assignment.teamUuid;
            return (
              <div key={assignment.uuid} className="flex min-w-0 items-start justify-between gap-3 rounded-lg border border-border bg-card p-3">
                <div className="flex min-w-0 flex-col gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <Bot className="h-4 w-4 shrink-0 text-muted-foreground" />
                    <span className="truncate text-[13px] font-medium text-foreground">{assignment.name}</span>
                    <Badge variant="secondary">{t("memberCount", { count: uniqueMembers.length })}</Badge>
                  </div>
                  {assignment.description && (
                    <p className="line-clamp-2 text-[12px] text-muted-foreground">{assignment.description}</p>
                  )}
                  <div className="flex flex-wrap gap-1.5">
                    {visibleMembers.map((member) => (
                      <Badge key={`${member.role}:${member.agentUuid}`} variant="outline" className="max-w-full truncate">
                        {member.agentName}
                      </Badge>
                    ))}
                    {hiddenCount > 0 && <Badge variant="outline">{t("moreMembers", { count: hiddenCount })}</Badge>}
                  </div>
                </div>
                {isAdmin && (
                  <Button
                    variant="ghost"
                    size="icon"
                    disabled={busy !== null}
                    aria-label={t("unassign", { name: assignment.name })}
                    onClick={() => void unassignTeam(assignment)}
                    className="h-8 w-8 shrink-0 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                  >
                    {removing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
                  </Button>
                )}
              </div>
            );
          })}
        </div>
      )}

      {isAdmin && assignments !== null && (
        <div className="flex flex-col gap-2 rounded-lg border border-dashed border-border p-3">
          <span className="text-[12px] font-medium text-muted-foreground">{t("addTitle")}</span>
          <div className="flex flex-wrap items-center gap-2">
            <Select value={selectedTeam} onValueChange={setSelectedTeam} disabled={busy !== null || availableTemplates.length === 0}>
              <SelectTrigger className="min-w-0 flex-1 sm:w-[260px] sm:flex-none" aria-label={t("selectTeam")}>
                <SelectValue placeholder={t("selectTeam")} />
              </SelectTrigger>
              <SelectContent>
                {availableTemplates.map((template) => (
                  <SelectItem key={template.uuid} value={template.uuid}>
                    {template.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button onClick={() => void assignTeam()} disabled={!selectedTeam || busy !== null} className="gap-1.5">
              {busy === "assign" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
              {busy === "assign" ? t("assigning") : t("assign")}
            </Button>
          </div>
          {availableTemplates.length === 0 && (
            <p className="text-[12px] text-muted-foreground">{t("noAvailableTeams")}</p>
          )}
        </div>
      )}
    </section>
  );
}
