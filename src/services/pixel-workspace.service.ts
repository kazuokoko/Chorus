import { prisma } from '@/lib/prisma';
import { accessibleProjectWhere } from '@/services/project-access.service';
import type { AuthContext } from '@/types/auth';

/**
 * One worker slot in a Pixel Workspace project card.
 * Một ô worker trong thẻ dự án của Pixel Workspace.
 *
 * Mirrors TaskSessionInfo but without the `name` requirement for sessionless
 * entries (they use the agent name as display name).
 * Phản chiếu TaskSessionInfo nhưng không bắt buộc session cho worker
 * không-session (dùng tên agent làm tên hiển thị).
 */
export interface PixelWorkspaceWorker {
  /** Session UUID, or empty string for sessionless (in-progress) workers.
   * UUID session, hoặc chuỗi rỗng cho worker không-session (đang thực thi). */
  sessionUuid: string;
  /** Display name of the worker session or agent.
   * Tên hiển thị của session hoặc agent. */
  sessionName: string;
  /** Agent UUID backing the worker. UUID agent đứng sau worker. */
  agentUuid: string;
  /** Agent display name. Tên hiển thị của agent. */
  agentName: string;
  /** ISO timestamp: earliest check-in for session workers; the task's
   * updatedAt for sessionless (direct) workers. ISO timestamp: check-in sớm
   * nhất với worker có session; updatedAt của task với worker trực tiếp. */
  checkinAt?: string;
}

/**
 * Aggregated worker info for one accessible project in the global workspace grid.
 * Thông tin worker tổng hợp cho một dự án truy cập được trong lưới workspace toàn cục.
 */
export interface PixelWorkspaceSummary {
  /** Project UUID. UUID dự án. */
  projectUuid: string;
  /** Project display name. Tên hiển thị của dự án. */
  projectName: string;
  /** Up to 7 worker slots (session workers first, then sessionless), ordered
   * deterministically. Tối đa 7 ô worker (session trước, rồi sessionless),
   * sắp xếp xác định. */
  workers: PixelWorkspaceWorker[];
  /** Total unique worker count before the display cap.
   * Tổng số worker duy nhất trước khi giới hạn hiển thị. */
  workerCount: number;
}

/** Maximum workers displayed per project card (matches PixelCanvas). Tối đa 7 worker mỗi thẻ dự án. */
export const MAX_WORKERS_PER_PROJECT = 7;

/** Fresh-session threshold, identical to session.service. Ngưỡng session cònfresh, giống session.service. */
const SESSION_STALE_THRESHOLD_MS = 60 * 60 * 1000;

/**
 * List active workers across ALL projects the caller can access, batched to
 * avoid N+1 queries. Replicates getActiveSessionsForProject semantics:
 * active+fresh session check-ins first, then sessionless in-progress agent
 * tasks, deduplicated per project, projects with zero workers excluded, and a
 * deterministic project order (name, then uuid).
 *
 * Liệt kê worker đang hoạt động trên TẤT CẢ dự án người gọi có quyền truy cập,
 * gom thành các truy vấnbatch để tránh N+1. Tái hiện ngữ nghĩa của
 * getActiveSessionsForProject: check-in session còn fresh trước, rồi các task
 * in_progress không-session của agent, khử trùng lặp theo dự án, loại dự án
 * không có worker nào, và thứ tự dự án xác định (tên, rồi uuid).
 *
 * @param auth - Caller auth context (user, agent or super_admin).
 * @returns PixelWorkspaceSummary[] with workers capped at 7 and accurate totals.
 */
export async function listActivePixelWorkspaces(
  auth: AuthContext,
): Promise<PixelWorkspaceSummary[]> {
  // 1) One accessible-project filter for the whole batch.
  // Một bộ lọc dự án truy cập duy nhất cho cả lô.
  const projectWhere = await accessibleProjectWhere(auth);
  const projects = await prisma.project.findMany({
    where: { ...projectWhere, companyUuid: auth.companyUuid },
    select: { uuid: true, name: true },
  });
  if (projects.length === 0) return [];
  const projectUuids = projects.map((p) => p.uuid);
  const projectUuidSet = new Set(projectUuids);

  // 2) ONE batched check-in query across all accessible projects.
  // Một truy vấn check-in batch duy nhất trên tất cả dự án truy cập được.
  const freshCutoff = new Date(Date.now() - SESSION_STALE_THRESHOLD_MS);
  const checkins = await prisma.sessionTaskCheckin.findMany({
    where: {
      checkoutAt: null,
      task: { projectUuid: { in: projectUuids } },
      session: {
        companyUuid: auth.companyUuid,
        status: 'active',
        lastActiveAt: { gt: freshCutoff },
      },
    },
    select: {
      checkinAt: true,
      task: { select: { uuid: true, projectUuid: true } },
      session: {
        select: {
          uuid: true,
          name: true,
          agentUuid: true,
          agent: { select: { name: true } },
        },
      },
    },
    orderBy: { checkinAt: 'asc' },
  });

  // Group check-ins by project, deduping by session (first check-in wins).
  // Gom check-in theo dự án, khử trùng theo session (check-in đầu thắng).
  /** Display-capped worker lists per project (session workers). */
  const sessionWorkersByProject = new Map<
    string,
    PixelWorkspaceWorker[]
  >();
  /** Unique session UUIDs per project — UNCAPTED, used for dedupe and totals.
   * UUID session duy nhất theo dự án — KHÔNG giới hạn, dùng để khử trùng và đếm tổng. */
  const seenSessionsByProject = new Map<string, Set<string>>();
  const tasksWithCheckins = new Set<string>();
  const agentUuids = new Set<string>();

  for (const c of checkins) {
    const projectUuid = c.task.projectUuid;
    if (!projectUuidSet.has(projectUuid)) continue;
    // Mark the task as having a check-in BEFORE the session dedupe: a session
    // checked in to several tasks must still exclude every one of its tasks
    // from the sessionless candidates (no phantom direct workers).
    // Đánh dấu task có check-in TRƯỚC khi khử trùng theo session: một session
    // check-in vào nhiều task vẫn phải loại mọi task của nó khỏi ứng viên
    // sessionless (không tạo worker trực tiếp ảo).
    tasksWithCheckins.add(c.task.uuid);
    let seenSessions = seenSessionsByProject.get(projectUuid);
    if (!seenSessions) {
      seenSessions = new Set<string>();
      seenSessionsByProject.set(projectUuid, seenSessions);
    }
    // Dedupe by session UUID within the project (uncapped set).
    // khử trùng theo UUID session trong dự án (tập không giới hạn).
    if (seenSessions.has(c.session.uuid)) continue;
    seenSessions.add(c.session.uuid);
    agentUuids.add(c.session.agentUuid);
    let list = sessionWorkersByProject.get(projectUuid);
    if (!list) {
      list = [];
      sessionWorkersByProject.set(projectUuid, list);
    }
    // Display cap applies only to the workers array; totals use seenSessions.
    // Giới hạn 7 chỉ áp dụng cho mảng workers; tổng đếm dùng seenSessions.
    if (list.length >= MAX_WORKERS_PER_PROJECT) continue;
    list.push({
      sessionUuid: c.session.uuid,
      sessionName: c.session.name,
      agentUuid: c.session.agentUuid,
      agentName: c.session.agent?.name ?? '',
      checkinAt: c.checkinAt.toISOString(),
    });
  }

  // 3) ONE batched query for sessionless in-progress agent tasks.
  // Một truy vấn batch cho các task in_progress không-session của agent.
  const sessionlessCandidates = await prisma.task.findMany({
    where: {
      projectUuid: { in: projectUuids },
      companyUuid: auth.companyUuid,
      status: 'in_progress',
      assigneeType: { in: ['agent', 'agent_instance'] },
      assigneeUuid: { not: null },
      ...(tasksWithCheckins.size > 0
        ? { uuid: { notIn: Array.from(tasksWithCheckins) } }
        : {}),
    },
    select: {
      uuid: true,
      projectUuid: true,
      assigneeType: true,
      assigneeUuid: true,
      updatedAt: true,
    },
    orderBy: { updatedAt: 'asc' },
  });

  // 4) Batch-resolve agent_instance → owning agent (company-scoped).
  // Batch-resolve agent_instance → agent sở hữu (giới hạn theo company).
  const instanceIds = sessionlessCandidates
    .filter((t) => t.assigneeType === 'agent_instance')
    .map((t) => t.assigneeUuid!)
    .filter((id, i, arr) => arr.indexOf(id) === i);
  const instanceMap = new Map<string, string>();
  if (instanceIds.length > 0) {
    const instances = await prisma.agentInstance.findMany({
      where: { uuid: { in: instanceIds }, companyUuid: auth.companyUuid },
      select: { uuid: true, agentUuid: true },
    });
    for (const inst of instances) instanceMap.set(inst.uuid, inst.agentUuid);
  }

  // Resolve all agent uuids (session + sessionless) for display names.
  // Resolve mọi uuid agent (session + sessionless) để lấy tên hiển thị.
  for (const t of sessionlessCandidates) {
    if (!t.assigneeUuid) continue;
    const agentUuid =
      t.assigneeType === 'agent_instance'
        ? instanceMap.get(t.assigneeUuid)
        : t.assigneeUuid;
    if (agentUuid) agentUuids.add(agentUuid);
  }
  const agentNames = new Map<string, string>();
  if (agentUuids.size > 0) {
    const agents = await prisma.agent.findMany({
      where: {
        uuid: { in: Array.from(agentUuids) },
        companyUuid: auth.companyUuid,
      },
      select: { uuid: true, name: true },
    });
    for (const a of agents) agentNames.set(a.uuid, a.name);
  }

  // 5) Build per-project worker lists preserving session.service semantics:
  // session workers first (checkinAt asc, deduped by session), then sessionless
  // in-progress workers (updatedAt asc, deduped by resolved agent uuid).
  // Xây danh sách worker theo dự án giữ nguyên ngữ nghĩa của session.service:
  // worker session trước (checkinAt tăng dần, khử trùng theo session), rồi
  // worker sessionless (updatedAt tăng dần, khử trùng theo uuid agent đã resolve).
  const summaries: PixelWorkspaceSummary[] = [];
  for (const p of projects) {
    const workers: PixelWorkspaceWorker[] = [];

    const sessionList = sessionWorkersByProject.get(p.uuid) ?? [];
    workers.push(...sessionList);

    // Sessionless dedupe is INDEPENDENT of session workers: an agent that both
    // holds a session and works directly on a task counts as two workers
    // (matches getActiveSessionsForProject). Dedupe only against other
    // sessionless workers, by resolved agent uuid.
    // Khử trùng sessionless ĐỘC LẬP với worker session: một agent vừa có
    // session vừa làm task trực tiếp được đếm là hai worker (khớp với
    // getActiveSessionsForProject). Chỉ khử trùng với các worker sessionless
    // khác, theo uuid agent đã resolve.
    const seenDirectAgents = new Set<string>();
    for (const t of sessionlessCandidates) {
      if (t.projectUuid !== p.uuid) continue;
      if (!t.assigneeUuid) continue;
      const agentUuid =
        t.assigneeType === 'agent_instance'
          ? instanceMap.get(t.assigneeUuid)
          : t.assigneeUuid;
      if (!agentUuid) continue;
      // Skip workers whose agent name cannot be resolved (e.g. deleted agent)
      // — they must not appear as blank workers nor inflate the total.
      // Bỏ qua worker không resolve được tên agent (vd agent đã xóa) — không
      // được hiện thành worker tên rỗng cũng không làm tăng tổng đếm.
      const agentName = agentNames.get(agentUuid);
      if (!agentName) continue;
      if (seenDirectAgents.has(agentUuid)) continue;
      seenDirectAgents.add(agentUuid);
      // Display cap applies only to the workers array; totals keep counting.
      // Giới hạn 7 chỉ áp dụng cho mảng workers; tổng đếm vẫn tiếp tục.
      if (workers.length >= MAX_WORKERS_PER_PROJECT) continue;
      workers.push({
        sessionUuid: '',
        sessionName: agentName,
        agentUuid,
        agentName,
        checkinAt: t.updatedAt.toISOString(),
      });
    }

    // workerCount = unique session workers + unique resolvable sessionless
    // agents, before the display cap. No subtraction: direct workers are
    // deduped independently of session agents.
    // workerCount = số session worker duy nhất + số agent sessionless hợp lệ
    // duy nhất, trước giới hạn hiển thị. Không trừ bớt: worker trực tiếp được
    // khử trùng độc lập với agent có session.
    const workerCount =
      (seenSessionsByProject.get(p.uuid)?.size ?? 0) + seenDirectAgents.size;

    // Projects with no active workers are excluded. Dự án không có worker bị loại.
    if (workerCount === 0) continue;

    summaries.push({
      projectUuid: p.uuid,
      projectName: p.name,
      workers,
      workerCount,
    });
  }

  // 6) Deterministic ordering: project name, then project uuid.
  // Thứ tự xác định: tên dự án, rồi uuid dự án.
  summaries.sort((a, b) => {
    if (a.projectName !== b.projectName)
      return a.projectName.localeCompare(b.projectName);
    return a.projectUuid.localeCompare(b.projectUuid);
  });

  return summaries;
}