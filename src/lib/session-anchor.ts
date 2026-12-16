// Shared session business keys. Idea and ad-hoc keys remain unchanged.
export type ReviewAnchorEntityType = "task" | "proposal" | "idea";
export type SessionAnchorEntityType = ReviewAnchorEntityType | "document";
export type SessionAnchor =
  | { kind: "idea"; sessionId: string }
  | { kind: "task"; sessionId: string; entityType: "task"; entityUuid: string }
  | { kind: "review"; sessionId: string; entityType: ReviewAnchorEntityType; entityUuid: string }
  | { kind: "document"; sessionId: string; entityType: "document"; entityUuid: string }
  | { kind: "adhoc"; sessionId: string };

export function formatSessionAnchor(
  kind: "idea" | "task" | "review" | "document",
  entityType: SessionAnchorEntityType,
  entityUuid: string,
): string {
  if (kind === "idea") return entityUuid;
  if (kind === "document") return `document:${entityUuid}`;
  return kind === "task" ? `task:${entityUuid}` : `review:${entityType}:${entityUuid}`;
}

export function parseSessionAnchor(sessionId: string, directIdeaUuid?: string | null): SessionAnchor {
  const task = /^task:([^:\s]+)$/.exec(sessionId);
  if (task) return { kind: "task", sessionId, entityType: "task", entityUuid: task[1] };
  const document = /^document:([^:\s]+)$/.exec(sessionId);
  if (document) return { kind: "document", sessionId, entityType: "document", entityUuid: document[1] };
  const review = /^review:(task|proposal|idea):([^:\s]+)$/.exec(sessionId);
  if (review) return { kind: "review", sessionId, entityType: review[1] as ReviewAnchorEntityType, entityUuid: review[2] };
  return { kind: sessionId === directIdeaUuid ? "idea" : "adhoc", sessionId };
}
