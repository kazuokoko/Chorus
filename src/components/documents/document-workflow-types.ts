// Shared client/server view shapes for the document-first workflow UI.
// Server loaders serialize Dates to ISO strings before handing these to client
// components so React Server Component payloads stay deterministic.

export interface WorkflowSnapshotView {
  uuid: string;
  documentUuid: string;
  documentTitle: string;
  documentType: string;
  version: number;
  content: string | null;
  contentHash: string;
  snapshotReason: string;
  createdByType: string;
  createdByUuid: string;
  createdAt: string;
}

export interface WorkflowCurrentDocumentView {
  uuid: string;
  title: string;
  type: string;
  version: number;
  contentHash: string;
  divergedFromNormalized: boolean;
}

export interface WorkflowRunView {
  uuid: string;
  companyUuid: string;
  projectUuid: string;
  documentUuid: string;
  workflowType: string;
  status: string;
  surveyScope: string;
  repoScanConfig: unknown;
  assigneeType: string;
  assigneeUuid: string;
  cwdSource: string | null;
  cwdHost: string | null;
  runtimeCwd: string | null;
  inputDocumentVersion: number;
  inputDocumentVersionUuid: string;
  inputContentHash: string;
  normalizedDocumentVersion: number | null;
  normalizedDocumentVersionUuid: string | null;
  surveyFindings: unknown;
  surveyReport: string | null;
  repoSnapshot: unknown;
  proposalUuid: string | null;
  surveyReviewedByUuid: string | null;
  surveyReviewedAt: string | null;
  surveyReviewNote: string | null;
  revisionCount: number;
  failureReason: string | null;
  cancelledByUuid: string | null;
  cancelledAt: string | null;
  createdByType: string;
  createdByUuid: string;
  createdAt: string;
  updatedAt: string;
  inputSnapshot: WorkflowSnapshotView | null;
  normalizedSnapshot: WorkflowSnapshotView | null;
  currentDocument: WorkflowCurrentDocumentView | null;
}

export interface WorkflowElaborationQuestionView {
  uuid: string;
  questionId: string;
  text: string;
  category: string;
  options: Array<{ id: string; label: string; description?: string }>;
  required: boolean;
  answer: {
    selectedOptionId: string | null;
    customText: string | null;
    answeredAt: string;
    answeredBy: { type: string; uuid: string };
  } | null;
  issue: { type: string; description: string } | null;
}

export interface WorkflowElaborationRoundView {
  uuid: string;
  roundNumber: number;
  status: string;
  isAppended: boolean;
  createdBy: { type: string; uuid: string };
  validatedAt: string | null;
  createdAt: string;
  questions: WorkflowElaborationQuestionView[];
  targetType?: string;
  targetUuid?: string;
}

export interface WorkflowElaborationView {
  runUuid: string;
  targetType: string;
  targetUuid: string;
  status: string | null;
  ideaUuid: null;
  depth: null;
  rounds: WorkflowElaborationRoundView[];
  summary: {
    totalQuestions: number;
    answeredQuestions: number;
    validatedRounds: number;
    pendingRound: number | null;
  };
}

export interface WorkflowAssigneeView {
  assigneeType: string;
  assigneeUuid: string;
  agentUuid: string | null;
  agentName: string | null;
  displayName: string;
  host: string | null;
  cwd: string | null;
  online: boolean;
}
