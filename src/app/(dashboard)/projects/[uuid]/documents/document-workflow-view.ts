// Server-side loader that hydrates the document workflow panel payload.
// Kept out of list pages on purpose: the documents grid only queries document
// summaries, while snapshot content is loaded only when a detail/run page opens.

import {
  getDocumentWorkflowElaboration,
  resolveDocumentWorkflowAssigneeView,
  type DocumentWorkflowRunDetail,
} from "@/services/document-workflow.service";
import type {
  WorkflowAssigneeView,
  WorkflowElaborationView,
  WorkflowRunView,
} from "@/components/documents/document-workflow-types";

export interface DocumentWorkflowPanelData {
  run: WorkflowRunView;
  elaboration: WorkflowElaborationView;
  assignee: WorkflowAssigneeView;
}

/** Plain JSON clone: converts Date objects into ISO strings for client props. */
export function serializeWorkflowRun(run: DocumentWorkflowRunDetail): WorkflowRunView {
  return JSON.parse(JSON.stringify(run)) as WorkflowRunView;
}

/**
 * Build every prop the workflow panel needs for one run: the serialized run
 * detail (with bound snapshots), elaboration rounds/questions, and assignee
 * presence metadata.
 */
export async function loadDocumentWorkflowPanelData(params: {
  companyUuid: string;
  run: DocumentWorkflowRunDetail;
}): Promise<DocumentWorkflowPanelData> {
  const [elaboration, assignee] = await Promise.all([
    getDocumentWorkflowElaboration({
      companyUuid: params.companyUuid,
      runUuid: params.run.uuid,
    }),
    resolveDocumentWorkflowAssigneeView(params.companyUuid, params.run),
  ]);
  return {
    run: serializeWorkflowRun(params.run),
    elaboration: JSON.parse(JSON.stringify(elaboration)) as WorkflowElaborationView,
    assignee: JSON.parse(JSON.stringify(assignee)) as WorkflowAssigneeView,
  };
}
