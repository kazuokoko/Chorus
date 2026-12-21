// src/lib/workflow-template-client.ts
// Client helpers for /api/settings/workflow-template. Mirrors the
// document-types client error contract, including the 409 in-use shape used
// to drive the migration-target picker.

export interface WorkflowTemplateStatusDto {
  uuid: string;
  key: string;
  label: string;
  description: string | null;
  color: string | null;
  icon: string | null;
  sortOrder: number;
  lifecycleCategory: string;
  enterCoreStatus: string | null;
  isInitial: boolean;
  isTerminal: boolean;
  isSystemSeeded: boolean;
  archivedAt: string | null;
}

export interface WorkflowTemplateTransitionDto {
  uuid: string;
  key: string;
  label: string | null;
  fromStatusUuid: string;
  toStatusUuid: string;
  sortOrder: number;
  automationPolicy: string;
}

export interface WorkflowTemplateDetail {
  template: {
    uuid: string;
    name: string;
    description: string | null;
    isDefault: boolean;
    revision: number;
  };
  statuses: WorkflowTemplateStatusDto[];
  transitions: WorkflowTemplateTransitionDto[];
  migrations?: unknown[];
}

export interface WorkflowTemplateApiError {
  code: string;
  message: string;
  details?: Record<string, unknown>;
  usageCount?: number;
  statusUuid?: string;
  statusKey?: string;
}

export type WorkflowTemplateApiResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: WorkflowTemplateApiError };

async function parseError(response: Response): Promise<WorkflowTemplateApiError> {
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    // Non-JSON error body.
  }
  const rawError =
    body && typeof body === "object" && "error" in body
      ? (body as { error?: unknown }).error
      : undefined;
  if (rawError && typeof rawError === "object") {
    const err = rawError as Record<string, unknown>;
    const details =
      err.details && typeof err.details === "object"
        ? (err.details as Record<string, unknown>)
        : undefined;
    return {
      code: typeof err.code === "string" ? err.code : `HTTP_${response.status}`,
      message:
        typeof err.message === "string"
          ? err.message
          : `Request failed with status ${response.status}`,
      details,
      usageCount: typeof details?.usageCount === "number" ? details.usageCount : undefined,
      statusUuid: typeof details?.statusUuid === "string" ? details.statusUuid : undefined,
      statusKey: typeof details?.statusKey === "string" ? details.statusKey : undefined,
    };
  }
  if (typeof rawError === "string") {
    return { code: `HTTP_${response.status}`, message: rawError };
  }
  return { code: `HTTP_${response.status}`, message: `Request failed with status ${response.status}` };
}

async function parseResult<T>(response: Response): Promise<WorkflowTemplateApiResult<T>> {
  if (!response.ok) {
    return { ok: false, error: await parseError(response) };
  }
  const body = (await response.json()) as { data: T };
  return { ok: true, data: body.data };
}

export async function fetchWorkflowTemplate(): Promise<WorkflowTemplateApiResult<WorkflowTemplateDetail>> {
  const response = await fetch("/api/settings/workflow-template", { cache: "no-store" });
  return parseResult<WorkflowTemplateDetail>(response);
}

export interface UpdateWorkflowTemplatePayload {
  name?: string | null;
  description?: string | null;
  statuses: Array<{
    uuid?: string | null;
    key: string;
    label: string;
    description?: string | null;
    color?: string | null;
    icon?: string | null;
    sortOrder?: number | null;
    lifecycleCategory: string;
    enterCoreStatus?: string | null;
    isInitial?: boolean;
    isTerminal?: boolean;
  }>;
  transitions: Array<{
    key: string;
    label?: string | null;
    fromKey: string;
    toKey: string;
    sortOrder?: number | null;
    automationPolicy?: string | null;
  }>;
  statusMigrations?: Record<string, string>;
}

export async function updateWorkflowTemplate(
  payload: UpdateWorkflowTemplatePayload,
): Promise<WorkflowTemplateApiResult<WorkflowTemplateDetail>> {
  const response = await fetch("/api/settings/workflow-template", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  return parseResult<WorkflowTemplateDetail>(response);
}

export async function archiveWorkflowTemplateStatus(
  statusUuid: string,
  migrationTargetUuid?: string | null,
): Promise<WorkflowTemplateApiResult<unknown>> {
  const response = await fetch(
    `/api/settings/workflow-template/statuses/${statusUuid}/archive`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(migrationTargetUuid ? { migrationTargetUuid } : {}),
    },
  );
  return parseResult<unknown>(response);
}

export async function deleteWorkflowTemplateStatus(
  statusUuid: string,
  migrationTargetUuid?: string | null,
): Promise<WorkflowTemplateApiResult<unknown>> {
  const url = migrationTargetUuid
    ? `/api/settings/workflow-template/statuses/${statusUuid}?migrationTargetUuid=${encodeURIComponent(migrationTargetUuid)}`
    : `/api/settings/workflow-template/statuses/${statusUuid}`;
  const response = await fetch(url, { method: "DELETE" });
  return parseResult<unknown>(response);
}
