// src/services/document.service.ts
// Document Service Layer (ARCHITECTURE.md §3.1 Service Layer)
// UUID-Based Architecture: All operations use UUIDs

import { prisma, TransactionClient } from "@/lib/prisma";
import { formatCreatedBy } from "@/lib/uuid-resolver";
import { eventBus } from "@/lib/event-bus";
import * as activityService from "@/services/activity.service";
import logger from "@/lib/logger";
import { ApiError } from "@/lib/api-handler";
import {
  assertDocumentTypeAllowedForFilter as assertDocumentTypeAllowedForCatalogFilter,
  assertDocumentTypeAllowedForWrite,
  normalizeDocumentTypeKey,
  type DocumentTypeWriteValidationResult,
} from "@/services/document-type.service";
import {
  computeContentHash,
  handleDocumentsDeleted,
  lockDocumentForUpdate,
  publishDocumentDeletedCancellations,
  snapshotDocument,
  type DocumentWorkflowDb,
} from "@/services/document-workflow.service";

const docLogger = logger.child({ module: "document.service" });

// ===== Type Definitions =====

export const EXTERNAL_DOCUMENT_SOURCE_TYPES = ["external_paste", "external_upload"] as const;
export type ExternalDocumentSourceType = (typeof EXTERNAL_DOCUMENT_SOURCE_TYPES)[number];

export const EXTERNAL_IMPORT_MAX_BYTES = 1_000_000;

export interface DocumentListParams {
  companyUuid: string;
  projectUuid: string;
  skip: number;
  take: number;
  type?: string;
}

export interface DocumentCreateParams {
  companyUuid: string;
  projectUuid: string;
  type: string;
  title: string;
  content?: string | null;
  proposalUuid?: string | null;
  createdByUuid: string;
  createdByType?: string;
  sourceType?: string;
  sourceMetadata?: Record<string, unknown> | null;
}

export interface DocumentUpdateParams {
  title?: string;
  content?: string | null;
  incrementVersion?: boolean;
  /** Validated editable type: any non-report built-in or an enabled workspace custom type. */
  type?: string;
  createdByType?: string;
  createdByUuid?: string;
}

export interface ImportExternalDocumentParams {
  companyUuid: string;
  projectUuid: string;
  title: string;
  type?: string;
  content: string;
  sourceType: ExternalDocumentSourceType;
  sourceMetadata?: {
    name?: string | null;
    url?: string | null;
    originalFileName?: string | null;
    importNote?: string | null;
  } | null;
  importedBy: string;
  importedByType?: string;
}

export interface DocumentDeleteContext {
  companyUuid?: string;
  actorUuid: string;
  actorType?: string;
}

// API response format
export interface DocumentResponse {
  uuid: string;
  type: string;
  title: string;
  content?: string | null;
  version: number;
  proposalUuid: string | null;
  sourceType?: string;
  sourceMetadata?: unknown;
  project?: { uuid: string; name: string };
  createdBy: { type: string; uuid: string; name: string } | null;
  createdAt: string;
  updatedAt: string;
}

// ===== Internal Helper Functions =====

// Format a single Document into API response format
async function formatDocumentResponse(
  doc: {
    uuid: string;
    type: string;
    title: string;
    content?: string | null;
    version: number;
    proposalUuid: string | null;
    sourceType?: string;
    sourceMetadata?: unknown;
    createdByUuid: string;
    createdAt: Date;
    updatedAt: Date;
    project?: { uuid: string; name: string };
  },
  includeContent = false
): Promise<DocumentResponse> {
  const createdBy = await formatCreatedBy(doc.createdByUuid);

  const response: DocumentResponse = {
    uuid: doc.uuid,
    type: doc.type,
    title: doc.title,
    version: doc.version,
    proposalUuid: doc.proposalUuid,
    createdBy,
    createdAt: doc.createdAt.toISOString(),
    updatedAt: doc.updatedAt.toISOString(),
  };

  if (doc.sourceType !== undefined) response.sourceType = doc.sourceType;
  if (doc.sourceMetadata !== undefined) response.sourceMetadata = doc.sourceMetadata;

  if (includeContent && doc.content !== undefined) {
    response.content = doc.content;
  }

  if (doc.project) {
    response.project = doc.project;
  }

  return response;
}

function supportsTransactions(db: unknown): boolean {
  const candidate = db as { $transaction?: unknown; document?: { create?: unknown } };
  return typeof candidate.$transaction === "function" && !!candidate.document?.create;
}

// ===== Service Methods =====

// List documents query
export async function listDocuments({
  companyUuid,
  projectUuid,
  skip,
  take,
  type,
}: DocumentListParams): Promise<{ documents: DocumentResponse[]; total: number }> {
  const where = {
    projectUuid,
    companyUuid,
    ...(type && { type }),
  };

  const [rawDocuments, total] = await Promise.all([
    prisma.document.findMany({
      where,
      skip,
      take,
      orderBy: { updatedAt: "desc" },
      select: {
        uuid: true,
        type: true,
        title: true,
        version: true,
        proposalUuid: true,
        createdByUuid: true,
        createdAt: true,
        updatedAt: true,
      },
    }),
    prisma.document.count({ where }),
  ]);

  const documents = await Promise.all(
    rawDocuments.map((doc) => formatDocumentResponse(doc))
  );
  return { documents, total };
}

// List Documents tied to one or more Proposals (e.g. all reports across an
// Feature's approved Proposals). Returned with content so callers can render
// Markdown without a follow-up `getDocument` per row.
export async function listDocumentsByProposalUuids(
  companyUuid: string,
  proposalUuids: string[],
  type?: string,
): Promise<DocumentResponse[]> {
  if (proposalUuids.length === 0) return [];

  const where = {
    companyUuid,
    proposalUuid: { in: proposalUuids },
    ...(type && { type }),
  };

  const rawDocuments = await prisma.document.findMany({
    where,
    orderBy: { createdAt: "desc" },
    select: {
      uuid: true,
      type: true,
      title: true,
      content: true,
      version: true,
      proposalUuid: true,
      createdByUuid: true,
      createdAt: true,
      updatedAt: true,
    },
  });

  return Promise.all(rawDocuments.map((doc) => formatDocumentResponse(doc, true)));
}

// Get Document details
export async function getDocument(
  companyUuid: string,
  uuid: string
): Promise<DocumentResponse | null> {
  const doc = await prisma.document.findFirst({
    where: { uuid, companyUuid },
    include: {
      project: { select: { uuid: true, name: true } },
    },
  });

  if (!doc) return null;
  return formatDocumentResponse(doc, true);
}

// Get raw Document data by UUID (internal use)
export async function getDocumentByUuid(companyUuid: string, uuid: string) {
  return prisma.document.findFirst({
    where: { uuid, companyUuid },
  });
}

// Get raw Document by UUID without company scoping. Used by callers that need
// to make their own tenant-isolation decision (e.g. Server Actions returning a
// distinct error code for cross-company access vs. true 404).
export async function getDocumentByUuidUnscoped(uuid: string) {
  return prisma.document.findFirst({
    where: { uuid },
  });
}

/** List append-only DocumentVersion snapshots for a document (audit). */
export async function listDocumentVersions(companyUuid: string, documentUuid: string) {
  return prisma.documentVersion.findMany({
    where: { companyUuid, documentUuid },
    orderBy: { version: "desc" },
  });
}

/** Fetch a specific DocumentVersion snapshot (survives source document delete). */
export async function getDocumentVersion(companyUuid: string, versionUuid: string) {
  return prisma.documentVersion.findFirst({
    where: { uuid: versionUuid, companyUuid },
  });
}

// Create Document (normal write path: built-in or enabled custom type; report is system-authored and rejected here).
export async function createDocument(
  params: DocumentCreateParams
): Promise<DocumentResponse> {
  const validated = await assertDocumentTypeAllowedForWrite(
    params.companyUuid,
    params.projectUuid,
    params.type,
  );
  return createDocumentWithValidatedType({ ...params, type: validated.key });
}

/**
 * Create a system-authored Idea completion report. Only the dedicated report
 * flow may persist `type="report"`; normal document create/update paths reject
 * the pseudo-type.
 */
export async function createSystemReportDocument(
  params: Omit<DocumentCreateParams, "type">
): Promise<DocumentResponse> {
  return createDocumentWithValidatedType({ ...params, type: "report" });
}

async function createDocumentWithValidatedType(
  params: DocumentCreateParams
): Promise<DocumentResponse> {
  const createdByType = params.createdByType ?? "agent";
  const data = {
    companyUuid: params.companyUuid,
    projectUuid: params.projectUuid,
    type: params.type,
    title: params.title,
    content: params.content,
    version: 1,
    proposalUuid: params.proposalUuid,
    createdByUuid: params.createdByUuid,
    ...(params.sourceType ? { sourceType: params.sourceType } : {}),
    ...(params.sourceMetadata !== undefined
      ? { sourceMetadata: params.sourceMetadata as never }
      : {}),
  };

  let doc;
  if (supportsTransactions(prisma)) {
    doc = await prisma.$transaction(async (tx) => {
      const created = await tx.document.create({
        data,
        select: {
          uuid: true,
          type: true,
          title: true,
          content: true,
          version: true,
          proposalUuid: true,
          sourceType: true,
          sourceMetadata: true,
          createdByUuid: true,
          createdAt: true,
          updatedAt: true,
        },
      });
      await snapshotDocument(
        tx as unknown as DocumentWorkflowDb,
        {
          uuid: created.uuid,
          companyUuid: params.companyUuid,
          projectUuid: params.projectUuid,
          version: created.version,
          title: created.title,
          type: created.type,
          content: created.content ?? null,
        },
        "create",
        createdByType,
        params.createdByUuid,
      );
      return created;
    });
  } else {
    doc = await prisma.document.create({
      data,
      select: {
        uuid: true,
        type: true,
        title: true,
        content: true,
        version: true,
        proposalUuid: true,
        sourceType: true,
        sourceMetadata: true,
        createdByUuid: true,
        createdAt: true,
        updatedAt: true,
      },
    });
  }

  // Report-only side effects: SSE fan-out (document + idea) and Activity-driven
  // notification. All three are best-effort — the Document insert above is the
  // source of truth, so any failure here is logged and swallowed. See spec
  // `report-realtime` Requirement 1 (failure semantics).
  if (params.type === "report") {
    await emitReportSideEffects(params, doc.uuid);
  }

  return formatDocumentResponse(doc, true);
}

/**
 * Roll back seed documents newly created by a multi-document workflow start
 * that failed to start its run (no-orphan guard). Deletes the documents and
 * their initial DocumentVersion snapshots in one transaction. Only call for
 * documents created inside the failed submission.
 */
export async function deleteSeedDocumentsForRollback(params: {
  companyUuid: string;
  documentUuids: string[];
}): Promise<void> {
  const uuids = Array.from(new Set(params.documentUuids.filter(Boolean)));
  if (uuids.length === 0) return;
  await prisma.$transaction(async (tx) => {
    // Safety guard: never delete a document that an existing DocumentWorkflowRun
    // references (as primary documentUuid or as a bundle inputDocumentUuids item),
    // even if rollback is invoked with stale/incorrect UUIDs.
    const referencingRuns = await tx.documentWorkflowRun.findMany({
      where: {
        companyUuid: params.companyUuid,
        OR: [
          { documentUuid: { in: uuids } },
          { inputDocumentUuids: { hasSome: uuids } },
        ],
      },
      select: { documentUuid: true, inputDocumentUuids: true },
    });
    const referenced = new Set<string>();
    for (const run of referencingRuns) {
      if (uuids.includes(run.documentUuid)) referenced.add(run.documentUuid);
      for (const inputUuid of run.inputDocumentUuids ?? []) {
        if (uuids.includes(inputUuid)) referenced.add(inputUuid);
      }
    }
    const deletableUuids = uuids.filter((uuid) => !referenced.has(uuid));
    if (deletableUuids.length === 0) {
      docLogger.warn(
        { companyUuid: params.companyUuid, documentUuids: uuids },
        "Skipped seed document rollback: all documents are referenced by a workflow run",
      );
      return;
    }
    if (referenced.size > 0) {
      docLogger.warn(
        { companyUuid: params.companyUuid, skippedDocumentUuids: Array.from(referenced) },
        "Skipped rollback of seed documents referenced by a workflow run",
      );
    }
    await tx.documentVersion.deleteMany({
      where: { companyUuid: params.companyUuid, documentUuid: { in: deletableUuids } },
    });
    await tx.document.deleteMany({
      where: { companyUuid: params.companyUuid, uuid: { in: deletableUuids } },
    });
  });
}

/**
 * Import an external document (paste/upload) as a project-local Document with
 * immutable source metadata and SHA-256 content hash. The initial
 * DocumentVersion snapshot is written in the same transaction with reason
 * `import`. Content is hashed/stored verbatim (no newline normalization).
 */
export async function importExternalDocument(
  params: ImportExternalDocumentParams,
): Promise<DocumentResponse> {
  if (!params.title || !params.title.trim()) {
    throw new ApiError("VALIDATION_ERROR", "Title is required", 400);
  }
  if (typeof params.content !== "string") {
    throw new ApiError("VALIDATION_ERROR", "Content is required", 400);
  }
  const bytes = Buffer.byteLength(params.content, "utf8");
  if (bytes > EXTERNAL_IMPORT_MAX_BYTES) {
    throw new ApiError(
      "VALIDATION_ERROR",
      `Document content exceeds the maximum import size of ${EXTERNAL_IMPORT_MAX_BYTES} bytes`,
      400,
    );
  }
  if (!(EXTERNAL_DOCUMENT_SOURCE_TYPES as readonly string[]).includes(params.sourceType)) {
    throw new ApiError("VALIDATION_ERROR", `Invalid sourceType '${params.sourceType}'`, 400);
  }
  const validatedType = await assertDocumentTypeAllowedForWrite(
    params.companyUuid,
    params.projectUuid,
    params.type ?? "spec",
  );
  const type = validatedType.key;

  let originalFileName: string | null = params.sourceMetadata?.originalFileName?.trim() || null;
  if (originalFileName) {
    // Sanitize to a basename and enforce .md/.txt extensions.
    originalFileName = originalFileName.replace(/^.*[\\/]/, "").replace(/[^\w.\- ]+/g, "_");
    if (!/\.(md|txt)$/i.test(originalFileName)) {
      throw new ApiError(
        "VALIDATION_ERROR",
        "Only .md and .txt files are supported for external document upload",
        400,
      );
    }
  }

  const contentHash = computeContentHash(params.content);
  const importedAt = new Date().toISOString();
  const sourceMetadata: Record<string, unknown> = {
    ...(params.sourceMetadata?.name ? { name: params.sourceMetadata.name } : {}),
    ...(params.sourceMetadata?.url ? { url: params.sourceMetadata.url } : {}),
    ...(originalFileName ? { originalFileName } : {}),
    ...(params.sourceMetadata?.importNote ? { importNote: params.sourceMetadata.importNote } : {}),
    importedBy: params.importedBy,
    importedAt,
    contentHash,
  };

  const createdByType = params.importedByType ?? "user";
  const created = await prisma.$transaction(async (tx) => {
    const doc = await tx.document.create({
      data: {
        companyUuid: params.companyUuid,
        projectUuid: params.projectUuid,
        type,
        title: params.title.trim(),
        content: params.content,
        version: 1,
        sourceType: params.sourceType,
        sourceMetadata: sourceMetadata as never,
        createdByUuid: params.importedBy,
      },
      select: {
        uuid: true,
        type: true,
        title: true,
        content: true,
        version: true,
        proposalUuid: true,
        sourceType: true,
        sourceMetadata: true,
        createdByUuid: true,
        createdAt: true,
        updatedAt: true,
      },
    });
    await snapshotDocument(
      tx as unknown as DocumentWorkflowDb,
      {
        uuid: doc.uuid,
        companyUuid: params.companyUuid,
        projectUuid: params.projectUuid,
        version: doc.version,
        title: doc.title,
        type: doc.type,
        content: doc.content ?? null,
      },
      "import",
      createdByType,
      params.importedBy,
    );
    return doc;
  });

  eventBus.emitChange({
    companyUuid: params.companyUuid,
    projectUuid: params.projectUuid,
    entityType: "document",
    entityUuid: created.uuid,
    action: "created",
    actorUuid: params.importedBy,
  });

  return formatDocumentResponse(created, true);
}

// Encapsulates the report-only fan-out: document/created event, idea/updated
// event, and the report_created Activity. Each step has its own try/catch so a
// later failure cannot suppress an earlier success (and vice versa). Resolving
// the parent Feature is gated on (a) the proposal being idea-rooted and (b) a
// non-empty inputUuids array — anything else skips the idea-scoped events
// without being treated as an error.
async function emitReportSideEffects(
  params: DocumentCreateParams,
  reportUuid: string,
): Promise<void> {
  // Step 1 — document/created. Always fires for report-typed docs, regardless
  // of whether the parent proposal is idea-rooted.
  try {
    eventBus.emitChange({
      companyUuid: params.companyUuid,
      projectUuid: params.projectUuid,
      entityType: "document",
      entityUuid: reportUuid,
      action: "created",
      actorUuid: params.createdByUuid,
    });
  } catch (err) {
    docLogger.warn(
      { err, reportUuid, proposalUuid: params.proposalUuid },
      "Failed to emit document/created event for report",
    );
  }

  if (!params.proposalUuid) return;

  let ideaUuid: string | null = null;
  try {
    const proposal = await prisma.proposal.findFirst({
      where: { uuid: params.proposalUuid, companyUuid: params.companyUuid },
      select: { inputType: true, inputUuids: true },
    });
    if (proposal && proposal.inputType === "idea" && Array.isArray(proposal.inputUuids)) {
      const first = (proposal.inputUuids as string[])[0];
      if (typeof first === "string" && first.length > 0) ideaUuid = first;
    }
  } catch (err) {
    docLogger.warn(
      { err, reportUuid, proposalUuid: params.proposalUuid },
      "Failed to resolve parent Feature for report side effects",
    );
    return;
  }

  if (!ideaUuid) return;

  try {
    eventBus.emitChange({
      companyUuid: params.companyUuid,
      projectUuid: params.projectUuid,
      entityType: "idea",
      entityUuid: ideaUuid,
      action: "updated",
      actorUuid: params.createdByUuid,
    });
  } catch (err) {
    docLogger.warn(
      { err, reportUuid, ideaUuid, proposalUuid: params.proposalUuid },
      "Failed to emit idea/updated event for report",
    );
  }

  try {
    const actor = await formatCreatedBy(params.createdByUuid);
    const actorType = actor?.type ?? "agent";
    await activityService.createActivity({
      companyUuid: params.companyUuid,
      projectUuid: params.projectUuid,
      targetType: "idea",
      targetUuid: ideaUuid,
      actorType,
      actorUuid: params.createdByUuid,
      action: "report_created",
      value: {
        reportUuid,
        proposalUuid: params.proposalUuid,
        reportTitle: params.title,
      },
    });
  } catch (err) {
    docLogger.warn(
      { err, reportUuid, ideaUuid, proposalUuid: params.proposalUuid },
      "Failed to record report_created Activity",
    );
  }
}

// Update Document
// Type validation is deliberately narrow: omitting type or resending the current
// type succeeds even when that custom type is disabled/deleted, while changing
// to a disabled/deleted/unknown/reserved/system type is rejected.
export async function updateDocument(
  uuid: string,
  { title, content, incrementVersion, type, createdByType, createdByUuid }: DocumentUpdateParams
): Promise<DocumentResponse> {
  const data: {
    title?: string;
    content?: string | null;
    type?: string;
    version?: { increment: number };
  } = {};

  if (title !== undefined) data.title = title;
  if (content !== undefined) data.content = content;
  if (incrementVersion) data.version = { increment: 1 };

  if (type !== undefined) {
    const existingForType = await prisma.document.findFirst({
      where: { uuid },
      select: { uuid: true, type: true, companyUuid: true, projectUuid: true },
    });
    if (!existingForType) {
      const notFound = new Error("Record to update not found.");
      (notFound as Error & { code?: string }).code = "P2025";
      throw notFound;
    }
    const requestedKey = normalizeDocumentTypeKey(type);
    const currentKey = normalizeDocumentTypeKey(existingForType.type);
    // `report` is system-authored and can never be explicitly assigned through
    // the normal update path, even when the current row already has that type.
    if (requestedKey === "report" || requestedKey !== currentKey) {
      let validated: DocumentTypeWriteValidationResult;
      try {
        validated = await assertDocumentTypeAllowedForWrite(
          existingForType.companyUuid,
          existingForType.projectUuid,
          type,
        );
      } catch (err) {
        if (err instanceof ApiError) throw err;
        throw new ApiError(
          "VALIDATION_ERROR",
          `Document type '${type}' is not valid in workspace Settings`,
          400,
        );
      }
      data.type = validated.key;
    }
  }

  let doc;
  if (supportsTransactions(prisma) && Object.keys(data).length > 0) {
    doc = await prisma.$transaction(async (tx) => {
      const existing = await tx.document.findFirst({ where: { uuid } });
      if (!existing) {
        const notFound = new Error("Record to update not found.");
        (notFound as Error & { code?: string }).code = "P2025";
        throw notFound;
      }
      const updated = await tx.document.update({
        where: { uuid },
        data,
        include: { project: { select: { uuid: true, name: true } } },
      });
      const companyUuid = (existing as { companyUuid?: string }).companyUuid ??
        (updated as { companyUuid?: string }).companyUuid ?? "";
      const projectUuid = (existing as { projectUuid?: string }).projectUuid ??
        (updated as { projectUuid?: string }).projectUuid ?? "";
      if (companyUuid && projectUuid) {
        await snapshotDocument(
          tx as unknown as DocumentWorkflowDb,
          {
            uuid: updated.uuid,
            companyUuid,
            projectUuid,
            version: updated.version,
            title: updated.title,
            type: updated.type,
            content: updated.content ?? null,
          },
          "update",
          createdByType ?? "user",
          createdByUuid ?? ((existing as { createdByUuid?: string }).createdByUuid ?? updated.createdByUuid ?? "system"),
        );
      }
      return updated;
    });
  } else {
    doc = await prisma.document.update({
      where: { uuid },
      data,
      include: { project: { select: { uuid: true, name: true } } },
    });
  }

  return formatDocumentResponse(doc, true);
}

/**
 * Validate a document type used as a list filter through the document-service
 * compatibility surface. Built-in types (including system-authored `report`)
 * and registered custom types are accepted, including disabled custom types so
 * historical documents remain discoverable.
 * Kiểm tra loại tài liệu làm filter qua interface tương thích của document
 * service; chấp nhận built-in (gồm `report`) và custom đã đăng ký, kể cả custom
 * đã disable để tài liệu lịch sử vẫn tìm được.
 *
 * @param companyUuid Owning company UUID. / UUID công ty sở hữu.
 * @param projectUuid Project UUID. / UUID project.
 * @param rawType Requested filter key. / Khóa filter được yêu cầu.
 * @returns Normalized key and whether it is built-in. / Khóa chuẩn hóa và cờ built-in.
 * @throws ApiError VALIDATION_ERROR for malformed or unknown types. / ApiError VALIDATION_ERROR khi loại sai định dạng hoặc chưa đăng ký.
 */
export async function assertDocumentTypeAllowedForFilter(
  companyUuid: string,
  projectUuid: string,
  rawType: unknown,
): Promise<DocumentTypeWriteValidationResult> {
  return assertDocumentTypeAllowedForCatalogFilter(companyUuid, projectUuid, rawType);
}

// Delete Document
export async function deleteDocument(uuid: string, context?: DocumentDeleteContext) {
  if (!context) {
    // Legacy signature — direct delete (callers that do not supply actor context).
    return prisma.document.delete({ where: { uuid } });
  }

  const deleted = await prisma.$transaction(async (tx) => {
    const where: Record<string, unknown> = { uuid };
    if (context.companyUuid) where.companyUuid = context.companyUuid;
    const document = await tx.document.findFirst({ where: where as never });
    if (!document) {
      const notFound = new Error("Record to delete does not exist.");
      (notFound as Error & { code?: string }).code = "P2025";
      throw notFound;
    }
    const companyUuid =
      context.companyUuid ?? (document as { companyUuid?: string }).companyUuid;
    // Serialize with startDocumentWorkflowRun (which holds this same row lock
    // before inserting an active run): lock BEFORE cancelling active runs and
    // deleting the row so no concurrent start can commit a live run on a
    // document that is being deleted.
    if (companyUuid) {
      await lockDocumentForUpdate(
        tx as unknown as DocumentWorkflowDb,
        companyUuid,
        document.uuid,
      );
      const stillPresent = await tx.document.findFirst({ where: where as never });
      if (!stillPresent) {
        const notFound = new Error("Record to delete does not exist.");
        (notFound as Error & { code?: string }).code = "P2025";
        throw notFound;
      }
    }
    const cancelledRuns = await handleDocumentsDeleted(
      tx as unknown as DocumentWorkflowDb,
      [document.uuid],
      {
        companyUuid,
        actorUuid: context.actorUuid,
        actorType: context.actorType,
      },
    );
    const removed = await tx.document.delete({ where: { uuid: document.uuid } });
    return { removed, cancelledRuns };
  });

  await publishDocumentDeletedCancellations(deleted.cancelledRuns, {
    actorUuid: context.actorUuid,
    actorType: context.actorType,
  });
  return deleted.removed;
}

/**
 * Tx-aware delete used by bulk-delete paths (e.g. proposal revoke): runs the
 * shared document-workflow cancellation hook for every document then deletes
 * them. Caller owns the transaction and emits cancellation activities after
 * commit via publishDocumentDeletedCancellations if desired.
 */
export async function handleDocumentsDeletedInTx(
  tx: DocumentWorkflowDb,
  documentUuids: string[],
  actor: { companyUuid?: string; actorUuid: string; actorType?: string },
) {
  return handleDocumentsDeleted(tx, documentUuids, actor);
}

// Create Document from Proposal
export async function createDocumentFromProposal(
  companyUuid: string,
  projectUuid: string,
  proposalUuid: string,
  createdByUuid: string,
  doc: { type: string; title: string; content?: string },
  tx?: TransactionClient
): Promise<DocumentResponse> {
  const db = tx ?? prisma;
  const validatedType = await assertDocumentTypeAllowedForWrite(
    companyUuid,
    projectUuid,
    doc.type || "prd",
    db as never,
  );
  const created = await db.document.create({
    data: {
      companyUuid,
      projectUuid,
      type: validatedType.key,
      title: doc.title,
      content: doc.content || null,
      version: 1,
      proposalUuid,
      createdByUuid,
    },
    select: {
      uuid: true,
      type: true,
      title: true,
      content: true,
      version: true,
      proposalUuid: true,
      createdByUuid: true,
      createdAt: true,
      updatedAt: true,
    },
  });

  // Materialized documents must also write a DocumentVersion snapshot (never
  // bypass the append-only audit trail). Tolerate legacy test doubles without
  // a documentVersion model.
  const dbAny = db as unknown as Partial<DocumentWorkflowDb>;
  if (dbAny.documentVersion && typeof dbAny.documentVersion.create === "function") {
    try {
      await snapshotDocument(
        db as unknown as DocumentWorkflowDb,
        {
          uuid: created.uuid,
          companyUuid,
          projectUuid,
          version: created.version,
          title: created.title,
          type: created.type,
          content: created.content ?? null,
        },
        "proposal_materialized",
        "agent",
        createdByUuid,
      );
    } catch (err) {
      docLogger.warn({ err, documentUuid: created.uuid }, "Failed to snapshot materialized document");
    }
  }

  return formatDocumentResponse(created, true);
}
