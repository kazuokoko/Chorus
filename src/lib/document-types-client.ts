// Client helpers for /api/document-types.
// Maps the REST error contract (including 409 usageCount + disable hint) into
// a small typed shape consumed by workspace Settings. Legacy project-aware
// aliases remain exported so older callers compile while the shared catalog is
// managed company-wide.

import {
  normalizeDocumentTypePayload,
  type ProjectDocumentType,
} from "@/lib/document-types";

export interface DocumentTypeApiError {
  code: string;
  message: string;
  details?: Record<string, unknown>;
  usageCount?: number;
  hint?: string;
}

export type DocumentTypeApiResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: DocumentTypeApiError };

export interface CreateDocumentTypeInput {
  key: string;
  label: string;
  purpose: string;
  color?: string | null;
  icon?: string | null;
  sortOrder?: number;
  enabled?: boolean;
}

export interface UpdateDocumentTypeInput {
  label?: string;
  purpose?: string;
  color?: string | null;
  icon?: string | null;
  sortOrder?: number;
  enabled?: boolean;
}

async function parseError(response: Response): Promise<DocumentTypeApiError> {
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
      usageCount:
        typeof details?.usageCount === "number" ? details.usageCount : undefined,
      hint: typeof details?.hint === "string" ? details.hint : undefined,
    };
  }
  if (typeof rawError === "string") {
    return { code: `HTTP_${response.status}`, message: rawError };
  }
  return {
    code: `HTTP_${response.status}`,
    message: `Request failed with status ${response.status}`,
  };
}

function extractType(body: unknown): ProjectDocumentType | null {
  if (!body || typeof body !== "object") return null;
  const data = "data" in body ? (body as { data?: unknown }).data : undefined;
  if (!data || typeof data !== "object") return null;
  const candidate =
    "documentType" in data
      ? (data as { documentType?: unknown }).documentType
      : data;
  if (!candidate || typeof candidate !== "object") return null;
  const normalized = normalizeDocumentTypePayload([candidate]);
  return normalized[0] ?? null;
}

/** Fetch all shared custom document types for management (includes disabled rows). */
export async function fetchDocumentTypes(): Promise<DocumentTypeApiResult<ProjectDocumentType[]>> {
  try {
    const response = await fetch("/api/document-types?includeDisabled=true", {
      cache: "no-store",
    });
    if (!response.ok) return { ok: false, error: await parseError(response) };
    const body = await response.json();
    const data =
      body && typeof body === "object" && "data" in body
        ? (body as { data?: unknown }).data
        : body;
    return { ok: true, data: normalizeDocumentTypePayload(data) };
  } catch (err) {
    return {
      ok: false,
      error: {
        code: "NETWORK_ERROR",
        message: err instanceof Error ? err.message : "Network error",
      },
    };
  }
}

export async function createDocumentType(
  input: CreateDocumentTypeInput,
): Promise<DocumentTypeApiResult<ProjectDocumentType>> {
  try {
    const response = await fetch("/api/document-types", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
    if (!response.ok) return { ok: false, error: await parseError(response) };
    const body = await response.json();
    const type = extractType(body);
    if (!type) {
      return { ok: false, error: { code: "INVALID_RESPONSE", message: "Invalid response" } };
    }
    return { ok: true, data: type };
  } catch (err) {
    return {
      ok: false,
      error: {
        code: "NETWORK_ERROR",
        message: err instanceof Error ? err.message : "Network error",
      },
    };
  }
}

export async function updateDocumentType(
  typeUuid: string,
  input: UpdateDocumentTypeInput,
): Promise<DocumentTypeApiResult<ProjectDocumentType>> {
  try {
    const response = await fetch(`/api/document-types/${typeUuid}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
    if (!response.ok) return { ok: false, error: await parseError(response) };
    const body = await response.json();
    const type = extractType(body);
    if (!type) {
      return { ok: false, error: { code: "INVALID_RESPONSE", message: "Invalid response" } };
    }
    return { ok: true, data: type };
  } catch (err) {
    return {
      ok: false,
      error: {
        code: "NETWORK_ERROR",
        message: err instanceof Error ? err.message : "Network error",
      },
    };
  }
}

export async function deleteDocumentType(
  typeUuid: string,
): Promise<DocumentTypeApiResult<{ deleted: true; uuid: string; key: string }>> {
  try {
    const response = await fetch(`/api/document-types/${typeUuid}`, {
      method: "DELETE",
    });
    if (!response.ok) return { ok: false, error: await parseError(response) };
    const body = await response.json();
    const data =
      body && typeof body === "object" && "data" in body
        ? (body as { data?: unknown }).data
        : undefined;
    if (
      !data ||
      typeof data !== "object" ||
      (data as { deleted?: unknown }).deleted !== true
    ) {
      return { ok: false, error: { code: "INVALID_RESPONSE", message: "Invalid response" } };
    }
    return {
      ok: true,
      data: data as { deleted: true; uuid: string; key: string },
    };
  } catch (err) {
    return {
      ok: false,
      error: {
        code: "NETWORK_ERROR",
        message: err instanceof Error ? err.message : "Network error",
      },
    };
  }
}

/** @deprecated Use fetchDocumentTypes; the project argument is ignored. */
export async function fetchProjectDocumentTypes(
  _projectUuid: string,
): Promise<DocumentTypeApiResult<ProjectDocumentType[]>> {
  void _projectUuid;
  return fetchDocumentTypes();
}

/** @deprecated Use createDocumentType; the project argument is ignored. */
export async function createProjectDocumentType(
  _projectUuid: string,
  input: CreateDocumentTypeInput,
): Promise<DocumentTypeApiResult<ProjectDocumentType>> {
  void _projectUuid;
  return createDocumentType(input);
}

/** @deprecated Use updateDocumentType; the project argument is ignored. */
export async function updateProjectDocumentType(
  _projectUuid: string,
  typeUuid: string,
  input: UpdateDocumentTypeInput,
): Promise<DocumentTypeApiResult<ProjectDocumentType>> {
  void _projectUuid;
  return updateDocumentType(typeUuid, input);
}

/** @deprecated Use deleteDocumentType; the project argument is ignored. */
export async function deleteProjectDocumentType(
  _projectUuid: string,
  typeUuid: string,
): Promise<DocumentTypeApiResult<{ deleted: true; uuid: string; key: string }>> {
  void _projectUuid;
  return deleteDocumentType(typeUuid);
}
