// src/services/document-workflow.service.ts
// Document-first workflow service layer — data-model foundation slice (T1).
//
// This file intentionally contains ONLY the additive data-model foundation and
// the active-run uniqueness guard required by the data-model task. The full
// workflow state machine, survey/gate transitions, REST/MCP surface and
// notification wiring are implemented in a follow-up task on top of these
// primitives (see document-first-workflow tech design §4 / §6).
//
// The uniqueness guard is enforced in two layers (tech design §4.3):
//   1. service transaction: lock the Document row (`SELECT ... FOR UPDATE`) then
//      state-check for an existing non-terminal run before inserting;
//   2. database: a raw-SQL partial unique index `document_workflow_run_one_active`
//      backstops the check against any race that slips past the lock (Prisma
//      cannot express a partial index, so it lives in the migration).

import { createHash } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { Prisma } from "@/generated/prisma/client";

// A client shaped like the extended `prisma` (and like the transaction client
// Prisma passes to a `$transaction` callback) — see research-eligibility.service.
export type DocumentWorkflowDb = Omit<
  typeof prisma,
  "$connect" | "$disconnect" | "$on" | "$transaction" | "$extends"
>;

// Non-terminal statuses — exactly the set the partial unique index considers
// "active" (a second non-terminal run for the same document is rejected).
export const ACTIVE_RUN_STATUSES = [
  "surveying",
  "clarifying",
  "survey_review",
  "planning",
  "proposal_review",
  "implementing",
  "verifying",
] as const;

// Terminal statuses — a done/cancelled run does NOT block a new run.
export const TERMINAL_RUN_STATUSES = ["done", "cancelled"] as const;

export type DocumentWorkflowRunStatus =
  | (typeof ACTIVE_RUN_STATUSES)[number]
  | (typeof TERMINAL_RUN_STATUSES)[number];

/** True when `status` is a non-terminal (active) run status. */
export function isActiveRunStatus(status: string): boolean {
  return (ACTIVE_RUN_STATUSES as readonly string[]).includes(status);
}

/** SHA-256 hex of the exact stored UTF-8 content (null → empty string). */
export function computeContentHash(content: string | null | undefined): string {
  return createHash("sha256").update(content ?? "", "utf8").digest("hex");
}

/** The Document fields needed to snapshot and reference a run's input. */
export interface SnapshotDocumentShape {
  uuid: string;
  companyUuid: string;
  projectUuid: string;
  version: number;
  title: string;
  type: string;
  content: string | null;
}

/**
 * Append an immutable DocumentVersion snapshot. `documentUuid` is stored as a
 * weak scalar (no Prisma relation/cascade) with `documentTitle`/`documentType`/
 * `contentHash` denormalized so the snapshot stays queryable after the source
 * Document row is deleted (tech design §4.2).
 */
export async function snapshotDocument(
  tx: DocumentWorkflowDb,
  document: SnapshotDocumentShape,
  reason: string,
  createdByType: string,
  createdByUuid: string,
): Promise<{ uuid: string; version: number; contentHash: string }> {
  const created = await tx.documentVersion.create({
    data: {
      companyUuid: document.companyUuid,
      projectUuid: document.projectUuid,
      documentUuid: document.uuid,
      documentTitle: document.title,
      documentType: document.type,
      version: document.version,
      content: document.content,
      contentHash: computeContentHash(document.content),
      snapshotReason: reason,
      createdByType,
      createdByUuid,
    },
    select: { uuid: true, version: true, contentHash: true },
  });
  return created;
}

/**
 * Lock the Document row so concurrent start attempts for the same document are
 * serialized. Must be called BEFORE reading the document inside the
 * transaction: under PostgreSQL READ COMMITTED the post-lock read then sees the
 * latest committed version (or no row if a concurrent delete won the lock), and
 * no concurrent delete/update can slip between the existence read and the lock.
 * No rows are locked when the document does not exist — callers verify
 * existence with the post-lock read and reject with "Document not found".
 */
export async function lockDocumentForUpdate(
  tx: DocumentWorkflowDb,
  companyUuid: string,
  documentUuid: string,
): Promise<void> {
  await tx.$queryRaw`SELECT "uuid" FROM "Document" WHERE "uuid" = ${documentUuid} AND "companyUuid" = ${companyUuid} FOR UPDATE`;
}

/**
 * True when a non-terminal run already exists for (company, project, document).
 * Always scoped by `companyUuid` for multi-tenancy and to use the leading
 * column of the `(companyUuid, documentUuid, status)` index.
 */
export async function hasActiveRun(
  tx: DocumentWorkflowDb,
  companyUuid: string,
  projectUuid: string,
  documentUuid: string,
): Promise<boolean> {
  const active = await tx.documentWorkflowRun.findFirst({
    where: {
      companyUuid,
      projectUuid,
      documentUuid,
      status: { in: [...ACTIVE_RUN_STATUSES] },
    },
    select: { uuid: true },
  });
  return active !== null;
}

export interface StartDocumentWorkflowRunParams {
  companyUuid: string;
  documentUuid: string;
  surveyScope: string; // document_only | document_and_code
  assigneeType: string; // agent | agent_instance (v1 rejects user/null)
  assigneeUuid: string;
  cwdSource?: string | null; // registered_instance | project_fixed
  cwdHost?: string | null;
  runtimeCwd?: string | null;
  repoScanConfig?: Prisma.InputJsonValue | null;
  createdByType: string; // user | agent
  createdByUuid: string;
}

export interface DocumentWorkflowRunResult {
  uuid: string;
  companyUuid: string;
  projectUuid: string;
  documentUuid: string;
  workflowType: string;
  status: string;
  surveyScope: string;
  assigneeType: string;
  assigneeUuid: string;
  inputDocumentVersion: number;
  inputDocumentVersionUuid: string;
  inputContentHash: string;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Start a document-first workflow run for a document.
 *
 * Serializes concurrent starts with a Document row lock, then rejects when a
 * non-terminal run already exists for the same document. A done/cancelled run
 * does not block a new run. Always appends a `survey_input` DocumentVersion
 * snapshot and references it as the run's immutable input (tech design §D4).
 */
export async function startDocumentWorkflowRun(
  params: StartDocumentWorkflowRunParams,
): Promise<DocumentWorkflowRunResult> {
  return prisma.$transaction(async (tx) => {
    // Serialize concurrent starts for the same document BEFORE reading it, so
    // the existence/content read and the active-run check happen under the lock.
    await lockDocumentForUpdate(tx, params.companyUuid, params.documentUuid);

    const document = await tx.document.findFirst({
      where: { uuid: params.documentUuid, companyUuid: params.companyUuid },
    });
    if (!document) {
      throw new Error("Document not found");
    }

    if (
      await hasActiveRun(
        tx,
        params.companyUuid,
        document.projectUuid,
        params.documentUuid,
      )
    ) {
      throw new Error(
        "An active document workflow run already exists for this document",
      );
    }

    const snapshot = await snapshotDocument(
      tx,
      document,
      "survey_input",
      params.createdByType,
      params.createdByUuid,
    );

    return tx.documentWorkflowRun.create({
      data: {
        companyUuid: params.companyUuid,
        projectUuid: document.projectUuid,
        documentUuid: params.documentUuid,
        workflowType: "document_first",
        status: "surveying",
        surveyScope: params.surveyScope,
        assigneeType: params.assigneeType,
        assigneeUuid: params.assigneeUuid,
        cwdSource: params.cwdSource ?? null,
        cwdHost: params.cwdHost ?? null,
        runtimeCwd: params.runtimeCwd ?? null,
        repoScanConfig: params.repoScanConfig ?? Prisma.JsonNull,
        inputDocumentVersion: snapshot.version,
        inputDocumentVersionUuid: snapshot.uuid,
        inputContentHash: snapshot.contentHash,
        createdByType: params.createdByType,
        createdByUuid: params.createdByUuid,
      },
      select: {
        uuid: true,
        companyUuid: true,
        projectUuid: true,
        documentUuid: true,
        workflowType: true,
        status: true,
        surveyScope: true,
        assigneeType: true,
        assigneeUuid: true,
        inputDocumentVersion: true,
        inputDocumentVersionUuid: true,
        inputContentHash: true,
        createdAt: true,
        updatedAt: true,
      },
    });
  });
}
