import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { eventBus } from "@/lib/event-bus";
import { ApiError } from "@/lib/api-handler";
import type { AuthContext } from "@/types/auth";
import type { AgentTeamRole } from "@/lib/agent-team-roles";
import type { ProjectAssignedAgentTeamDto } from "@/types/project-assigned-agent-team";
import * as activityService from "@/services/activity.service";
import { lockProjectAccess } from "@/services/project-access-preview.service";
import {
  computeProjectAccess,
  invalidateProjectAccessCache,
  levelAtLeast,
  requireProjectAccess,
  requireProjectOperation,
  ProjectAccessDeniedError,
  ProjectNotFoundError,
} from "@/services/project-access.service";

const teamUuidSchema = z.string().uuid().transform((value) => value.toLowerCase());

type AssignmentDbClient = Omit<typeof prisma, "$connect" | "$disconnect" | "$on" | "$transaction" | "$use" | "$extends">;

const assignmentInclude = {
  team: {
    select: {
      name: true,
      description: true,
      members: {
        select: {
          role: true,
          agentUuid: true,
          agent: { select: { name: true } },
        },
      },
    },
  },
} as const;

type AssignmentWithTeam = {
  uuid: string;
  projectUuid: string;
  teamUuid: string;
  ownerUuid: string;
  assignedByUuid: string | null;
  createdAt: Date;
  team: {
    name: string;
    description: string;
    members: { role: string; agentUuid: string; agent: { name: string } }[];
  };
};

/**
 * Convert a persisted assignment row into its API DTO.
 * Chuyển row assignment đã lưu thành DTO trả về cho API.
 *
 * @param assignment Assignment row with team members included. / Row assignment đã include team members.
 * @returns API-safe assigned team representation. / Biểu diễn team đã gán an toàn cho API.
 */
function toDto(assignment: AssignmentWithTeam): ProjectAssignedAgentTeamDto {
  return {
    uuid: assignment.uuid,
    projectUuid: assignment.projectUuid,
    teamUuid: assignment.teamUuid,
    name: assignment.team.name,
    description: assignment.team.description,
    ownerUuid: assignment.ownerUuid,
    assignedByUuid: assignment.assignedByUuid,
    createdAt: assignment.createdAt.toISOString(),
    members: assignment.team.members.map((member) => ({
      agentUuid: member.agentUuid,
      agentName: member.agent.name,
      role: member.role as AgentTeamRole,
    })),
  };
}

/**
 * Create a consistent 400 API error. / Tạo lỗi API 400 thống nhất.
 * @param message Client-safe error message. / Thông báo lỗi an toàn cho client.
 * @returns API error instance. / Instance lỗi API.
 */
function badRequest(message: string): ApiError {
  return new ApiError("BAD_REQUEST", message, 400);
}

/**
 * Create a consistent 409 API error. / Tạo lỗi API 409 thống nhất.
 * @param message Client-safe error message. / Thông báo lỗi an toàn cho client.
 * @returns API error instance. / Instance lỗi API.
 */
function conflict(message: string): ApiError {
  return new ApiError("CONFLICT", message, 409);
}

/**
 * Re-check project-admin authority while the project access row is locked.
 * Kiểm tra lại quyền admin project trong khi row access của project đang bị khóa.
 *
 * @param tx Transactional Prisma client. / Prisma client trong transaction.
 * @param auth Actor performing the mutation. / Actor thực hiện mutation.
 * @param projectUuid Project being mutated. / Project đang được thay đổi.
 * @throws ProjectNotFoundError When the project is hidden or absent. / Khi project không tồn tại hoặc bị ẩn.
 * @throws ProjectAccessDeniedError When the actor is not an effective admin. / Khi actor không phải admin hiệu lực.
 */
async function assertAdminUnderLock(tx: AssignmentDbClient, auth: AuthContext, projectUuid: string): Promise<void> {
  const { project, level } = await computeProjectAccess(auth, projectUuid, tx);
  if (!project || level === "none") throw new ProjectNotFoundError("project");
  if (!levelAtLeast(level, "admin")) {
    throw new ProjectAccessDeniedError("Only project admins can manage assigned agent teams");
  }
}


/**
 * Run assignment writes in a serializable transaction with bounded conflict retries.
 * Chạy write của assignment trong serializable transaction với số lần retry conflict có giới hạn.
 *
 * Serializable isolation closes the race in which a team template is deleted while
 * a project admin is assigning it. Retries follow the existing agent-team service
 * strategy for PostgreSQL P2034 serialization failures.
 * Serializable isolation khép race khi team template bị xóa trong lúc project admin
 * đang gán nó. Retry theo chiến lược hiện có của agent-team service cho lỗi
 * serialization P2034 của PostgreSQL.
 *
 * @param work Transactional work. / Công việc chạy trong transaction.
 * @returns The transactional result. / Kết quả của transaction.
 */
async function serialAssignmentTransaction<Result>(work: (tx: AssignmentDbClient) => Promise<Result>): Promise<Result> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await prisma.$transaction(async (tx) => work(tx as AssignmentDbClient), { isolationLevel: "Serializable" });
    } catch (error) {
      if (attempt < 3 && typeof error === "object" && error !== null && "code" in error && error.code === "P2034") continue;
      throw error;
    }
  }
}

/**
 * Run one assignment mutation inside the project access lock and publish effects after commit.
 * Chạy một mutation assignment trong project access lock và publish các hiệu ứng sau khi commit.
 *
 * The mutation requires a human effective project admin because it changes which
 * agents may process every item in the project. Realtime invalidation uses an
 * empty user list, which means every subscriber must recompute project access.
 * Mutation yêu cầu user là project admin hiệu lực vì nó thay đổi agent nào được
 * xử lý mọi item trong project. Invalidation realtime dùng danh sách user rỗng,
 * nghĩa là mọi subscriber phải tính lại project access.
 *
 * @param auth Authenticated user. / User đã xác thực.
 * @param projectUuid Project being changed. / Project đang thay đổi.
 * @param work Transactional mutation. / Mutation chạy trong transaction.
 * @returns The mutation result. / Kết quả của mutation.
 */
async function mutateAssignments<T>(
  auth: AuthContext,
  projectUuid: string,
  work: (tx: AssignmentDbClient) => Promise<{ result: T; activity: { action: string; value: unknown } }>,
): Promise<T> {
  if (auth.type !== "user") throw new ApiError("FORBIDDEN", "Only users can manage assigned agent teams", 403);
  await requireProjectOperation(auth, projectUuid, "manage_members");
  const { result, publish } = await serialAssignmentTransaction(async (tx) => {
    await lockProjectAccess(tx, auth.companyUuid, projectUuid);
    await assertAdminUnderLock(tx, auth, projectUuid);
    const out = await work(tx as AssignmentDbClient);
    const { publish } = await activityService.createActivityInTx(tx, {
      companyUuid: auth.companyUuid,
      projectUuid,
      targetType: "project",
      targetUuid: projectUuid,
      actorType: "user",
      actorUuid: auth.actorUuid,
      action: out.activity.action,
      value: out.activity.value,
    });
    return { result: out.result, publish };
  });
  invalidateProjectAccessCache(auth, projectUuid);
  eventBus.emitProjectAccessChanged({ companyUuid: auth.companyUuid, projectUuid, userUuids: [] });
  eventBus.emitChange({
    companyUuid: auth.companyUuid,
    projectUuid,
    entityType: "project",
    entityUuid: projectUuid,
    action: "updated",
    actorUuid: auth.actorUuid,
  });
  publish?.();
  return result;
}

/**
 * List agent teams assigned to a project.
 * Liệt kê các agent team đã được gán vào project.
 *
 * Any actor with project viewer access may read the list; however agents outside
 * an assigned team already fail project access before reaching this function.
 * Bất kỳ actor nào có quyền viewer trên project đều có thể đọc danh sách; tuy
 * nhiên agent ngoài team được gán đã bị chặn project access trước khi vào hàm này.
 *
 * @param auth Authenticated actor. / Actor đã xác thực.
 * @param projectUuid Project UUID. / UUID của project.
 * @returns Assigned teams with their live member roster. / Các team đã gán cùng roster member hiện tại.
 */
export async function listAssignedAgentTeams(auth: AuthContext, projectUuid: string): Promise<ProjectAssignedAgentTeamDto[]> {
  await requireProjectAccess(auth, projectUuid, "viewer");
  const assignments = await prisma.projectAssignedAgentTeam.findMany({
    where: { companyUuid: auth.companyUuid, projectUuid },
    include: assignmentInclude,
    orderBy: [{ createdAt: "asc" }, { uuid: "asc" }],
  });
  return assignments.map(toDto);
}

/**
 * Assign one of the acting user's agent teams to a project.
 * Gán một agent team thuộc sở hữu của user đang thao tác vào project.
 *
 * Once at least one team is assigned, only agents belonging to assigned teams
 * may access and process the project. The assignment references live team
 * membership, so later roster edits immediately change enforcement.
 * Khi project có ít nhất một team được gán, chỉ agent thuộc các team đó mới được
 * truy cập và xử lý project. Assignment tham chiếu membership trực tiếp, nên
 * thay đổi roster sau đó sẽ ảnh hưởng ngay đến enforcement.
 *
 * @param auth Authenticated human project admin. / User là project admin đã xác thực.
 * @param projectUuid Project UUID. / UUID của project.
 * @param input Input containing `teamUuid`. / Input chứa `teamUuid`.
 * @returns The created assignment DTO. / DTO của assignment vừa tạo.
 * @throws ApiError For invalid input, foreign/unowned teams, duplicates, or insufficient authority. / Cho input sai, team không thuộc sở hữu, trùng assignment hoặc thiếu quyền.
 */
export async function assignAgentTeam(auth: AuthContext, projectUuid: string, input: unknown): Promise<ProjectAssignedAgentTeamDto> {
  const parsed = z.object({ teamUuid: teamUuidSchema }).strict().safeParse(input);
  if (!parsed.success) throw new ApiError("VALIDATION_ERROR", "Validation failed", 422, parsed.error.issues);
  const teamUuid = parsed.data.teamUuid;
  return mutateAssignments(auth, projectUuid, async (tx) => {
    const team = await tx.agentTeam.findFirst({
      where: { uuid: teamUuid, companyUuid: auth.companyUuid },
      select: { uuid: true, ownerUuid: true, name: true },
    });
    if (!team) throw badRequest("Agent team not found in this company");
    if (team.ownerUuid !== auth.actorUuid) throw badRequest("Only your own agent teams can be assigned");
    const existing = await tx.projectAssignedAgentTeam.findUnique({
      where: { projectUuid_teamUuid: { projectUuid, teamUuid } },
      select: { uuid: true },
    });
    if (existing) throw conflict("Agent team is already assigned to this project");
    const created = await tx.projectAssignedAgentTeam.create({
      data: {
        companyUuid: auth.companyUuid,
        projectUuid,
        teamUuid,
        ownerUuid: team.ownerUuid,
        assignedByUuid: auth.actorUuid,
      },
    });
    const assignment = await tx.projectAssignedAgentTeam.findUniqueOrThrow({
      where: { uuid: created.uuid },
      include: assignmentInclude,
    });
    return {
      result: toDto(assignment),
      activity: { action: "project_agent_team_assigned", value: { teamUuid, teamName: team.name, title: team.name } },
    };
  });
}

/**
 * Remove an agent-team assignment from a project.
 * Xóa assignment của một agent team khỏi project.
 *
 * Removing the final assignment disables the restriction and returns the project
 * to the legacy behaviour where every otherwise-authorized agent may process it.
 * Xóa assignment cuối cùng sẽ tắt giới hạn và đưa project về hành vi cũ, khi mọi
 * agent vốn đã được phân quyền đều có thể xử lý project.
 *
 * @param auth Authenticated human project admin. / User là project admin đã xác thực.
 * @param projectUuid Project UUID. / UUID của project.
 * @param teamUuid Assigned team UUID. / UUID của team đã gán.
 * @returns Confirmation containing the removed assignment UUID. / Xác nhận chứa UUID assignment đã xóa.
 * @throws ApiError When the assignment does not exist or authority is insufficient. / Khi assignment không tồn tại hoặc thiếu quyền.
 */
export async function unassignAgentTeam(auth: AuthContext, projectUuid: string, teamUuid: string) {
  const parsed = teamUuidSchema.safeParse(teamUuid);
  if (!parsed.success) throw new ApiError("NOT_FOUND", "Assigned agent team not found", 404);
  return mutateAssignments(auth, projectUuid, async (tx) => {
    const assignment = await tx.projectAssignedAgentTeam.findUnique({
      where: { projectUuid_teamUuid: { projectUuid, teamUuid: parsed.data } },
      include: assignmentInclude,
    });
    if (!assignment) throw new ApiError("NOT_FOUND", "Assigned agent team not found", 404);
    await tx.projectAssignedAgentTeam.delete({ where: { uuid: assignment.uuid } });
    return {
      result: { uuid: assignment.uuid, teamUuid: assignment.teamUuid, removed: true },
      activity: { action: "project_agent_team_unassigned", value: { teamUuid: assignment.teamUuid, teamName: assignment.team.name, title: assignment.team.name } },
    };
  });
}
