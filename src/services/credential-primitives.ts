import { createHash, randomBytes, randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { ApiError } from "@/lib/api-handler";
import type { User } from "@/generated/prisma/client";
import type { CredentialLink, CredentialPurpose } from "@/types/local-user";

// Shared credential primitives for Chorus-local account credentials.
//
// These are the single implementation of username/email normalization, password
// policy + bcrypt hashing, invite/reset token issuance and consumption,
// session-generation invalidation, last-effective-admin protection, and
// credential-free audit writes. They are reused by the workspace-local flows in
// `local-user.service.ts` and by the Superadmin account-administration flows;
// do not copy/paste divergent implementations of these primitives.
//
// Security invariants enforced here:
// - bcrypt work factor 12, minimum 8 Unicode characters, maximum 72 UTF-8 bytes
//   (OWASP bcrypt guidance).
// - Tokens are random, opaque, SHA-256-hashed at rest, expire after 24 hours,
//   and are single-use. Raw tokens only ever appear inside the controlled
//   relative acceptance path returned once at issuance.
// - Audit rows carry only actor/target identity + action; never passwords,
//   tokens, or hashes.

export const LOCAL_PASSWORD_WORK_FACTOR = 12;
export const CREDENTIAL_LINK_TTL_MS = 24 * 60 * 60 * 1000;

export type CredentialTx = Omit<typeof prisma, "$connect" | "$disconnect" | "$on" | "$transaction" | "$extends">;

export const invalidCredentialInput = (message: string) => new ApiError("BAD_REQUEST", message, 400);

// --- Identifier normalization and validation -------------------------------

export function normalizeLocalIdentifier(value: string): string {
  return value.trim().toLowerCase();
}

export function normalizeLocalUsername(value: unknown): string {
  if (typeof value !== "string") throw invalidCredentialInput("Username is required");
  const username = normalizeLocalIdentifier(value);
  if (!/^[a-z0-9][a-z0-9._-]{2,63}$/.test(username)) {
    throw invalidCredentialInput("Username must be 3-64 ASCII letters, numbers, dots, underscores or hyphens, without @");
  }
  return username;
}

export function normalizeLocalEmail(value: unknown): string {
  if (typeof value !== "string") throw invalidCredentialInput("Email is required");
  const email = normalizeLocalIdentifier(value);
  if (!z.string().max(254).email().safeParse(email).success) throw invalidCredentialInput("Valid email is required");
  return email;
}

// --- Password policy ---------------------------------------------------------

export function validateLocalPassword(value: unknown): asserts value is string {
  if (typeof value !== "string" || [...value].length < 8 || Buffer.byteLength(value, "utf8") > 72) {
    throw invalidCredentialInput("Password must contain at least 8 characters and at most 72 UTF-8 bytes");
  }
}

export async function hashLocalPassword(password: string): Promise<string> {
  return bcrypt.hash(password, LOCAL_PASSWORD_WORK_FACTOR);
}

// --- Credential tokens ---------------------------------------------------------

export function generateCredentialToken(): string {
  return randomBytes(32).toString("base64url");
}

export function hashCredentialToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

// Issuing a link revokes every outstanding token for the user, then binds the
// fresh token to the user's current session generation so later lifecycle
// mutations invalidate it. Returns only the controlled relative acceptance
// path; callers attach the browser origin, never a server-provided one.
export async function issueCredentialToken(tx: CredentialTx, user: User, purpose: CredentialPurpose): Promise<CredentialLink> {
  await revokeUserCredentialTokens(tx, user.companyUuid, user.uuid);
  const token = generateCredentialToken();
  const expiresAt = new Date(Date.now() + CREDENTIAL_LINK_TTL_MS);
  await tx.userCredentialToken.create({ data: {
    companyUuid: user.companyUuid, userUuid: user.uuid, tokenHash: hashCredentialToken(token),
    purpose, sessionVersion: user.sessionVersion, expiresAt,
  } });
  return { url: `/login/local/accept?token=${token}`, expiresAt: expiresAt.toISOString(), purpose };
}

// --- Session-generation invalidation -----------------------------------------

// Incrementing the session generation invalidates every outstanding session,
// credential token binding, and stale link for the user. Callers inside a
// transaction re-read the target state before invoking this.
type UserSessionInvalidationUpdate = {
  status?: string;
  deletedAt?: Date | null;
  username?: string | null;
  localEmail?: string | null;
  email?: string | null;
  name?: string | null;
  passwordHash?: string | null;
  workspaceAdmin?: boolean;
  localCredentialEnabled?: boolean;
  passwordChangeRequiredAt?: Date | null;
};

export async function incrementUserSessionVersion(
  tx: CredentialTx,
  userUuid: string,
  data: UserSessionInvalidationUpdate = {},
) {
  return tx.user.update({ where: { uuid: userUuid }, data: { ...data, sessionVersion: { increment: 1 } } });
}

export async function revokeUserCredentialTokens(tx: CredentialTx, companyUuid: string, userUuid: string, exceptTokenUuid?: string) {
  return tx.userCredentialToken.deleteMany({ where: {
    companyUuid, userUuid, ...(exceptTokenUuid ? { uuid: { not: exceptTokenUuid } } : {}),
  } });
}

// --- Credential-free audit ------------------------------------------------------

// actorType/actorUuid identify the actor (user UUID, agent UUID, or the
// Superadmin email) without ever storing passwords, tokens, keys, or hashes.
export async function writeCredentialAudit(
  tx: CredentialTx,
  companyUuid: string,
  actorType: string,
  actorUuid: string,
  targetUuid: string,
  action: string,
) {
  await tx.localUserAudit.create({ data: { companyUuid, actorType, actorUuid, targetUuid, action } });
}

// --- Last-effective-admin protection ------------------------------------------

// Must run inside the company row lock with the target re-read in the same
// transaction. `next` is the post-mutation workspaceAdmin/status combination.
export async function guardLastEffectiveAdmin(tx: CredentialTx, user: User, next: { workspaceAdmin: boolean; status: string }) {
  const effective = user.workspaceAdmin && user.status === "active" && !!user.passwordHash && !user.deletedAt;
  const remainsEffective = next.workspaceAdmin && next.status === "active" && !!user.passwordHash;
  const removesInvitedAdmin = user.workspaceAdmin && user.status === "invited" && (!next.workspaceAdmin || next.status !== "invited");
  if ((!effective || remainsEffective) && !removesInvitedAdmin) return;
  const otherActive = await tx.user.count({ where: {
    companyUuid: user.companyUuid, uuid: { not: user.uuid }, ...localCredentialDbWhere(), workspaceAdmin: true,
    status: "active", passwordHash: { not: null }, deletedAt: null,
  } });
  if (!otherActive) throw new ApiError("CONFLICT", "Cannot remove the last effective Workspace Admin", 409);
}


// Prisma query fragment matching users that hold a Chorus-local credential under
// either the legacy authType semantics or the explicit mixed-credential flag.
// Keep this alongside hasLocalCredential so list/login queries and post-fetch
// eligibility checks cannot drift apart.
export function localCredentialDbWhere() {
  return { OR: [{ authType: "local" as const }, { localCredentialEnabled: true }] };
}

// --- Mixed-credential helpers ---------------------------------------------------

// Defensive read across old and new semantics: rows written before the
// localCredentialEnabled backfill are still recognized through authType, while
// new rows are recognized through the explicit flag. After the migration
// backfill both agree for pre-existing data.
export function hasLocalCredential(user: Pick<User, "authType" | "localCredentialEnabled">): boolean {
  return user.localCredentialEnabled || user.authType === "local";
}

// True when the user's OIDC subject is a synthetic local/pre-provision
// placeholder rather than a trusted IdP subject.
export function isSyntheticOidcSub(oidcSub: string): boolean {
  return oidcSub.startsWith("local_") || oidcSub.startsWith("preprovision_");
}

// Pure local users carry a synthetic OIDC subject with the `local_` prefix so
// the required oidcSub column never collides with a real IdP subject.
export function generateLocalSyntheticOidcSub(): string {
  return `local_${randomUUID()}`;
}

// True when the user has a trusted external OIDC subject (neither a synthetic
// local/pre-provision placeholder nor a dev default-auth subject). Falls back
// to `authType !== "local"` when callers select partial user rows without oidcSub.
export function hasTrustedOidcIdentity(
  user: { oidcSub?: string | null; authType?: string },
): boolean {
  if (typeof user.oidcSub === "string" && user.oidcSub.length > 0) {
    return !isSyntheticOidcSub(user.oidcSub) && !user.oidcSub.startsWith("default_");
  }
  return user.authType !== "local";
}

// Central owner-eligibility check shared by API-key validation and SSE lease
// renewal. Owners must be active, undeleted, and in the same company. Pure-local
// owners require company localAuthEnabled; mixed owners remain eligible while
// either localAuthEnabled or oidcEnabled is active.
export function isOwnerAccountEligible(
  owner: {
    companyUuid: string;
    deletedAt: Date | null;
    status: string;
    authType: string;
    localCredentialEnabled?: boolean;
    oidcSub?: string | null;
    company: { localAuthEnabled: boolean; oidcEnabled: boolean };
  } | null,
  companyUuid: string,
): boolean {
  if (!owner || owner.companyUuid !== companyUuid || owner.deletedAt || owner.status !== "active") {
    return false;
  }
  const local = hasLocalCredential({
    authType: owner.authType,
    localCredentialEnabled: Boolean(owner.localCredentialEnabled),
  });
  if (!local) return true;
  const hasRealOidc =
    typeof owner.oidcSub === "string" &&
    owner.oidcSub.length > 0 &&
    !isSyntheticOidcSub(owner.oidcSub) &&
    !owner.oidcSub.startsWith("default_");
  if (hasRealOidc) {
    return owner.company.localAuthEnabled || owner.company.oidcEnabled;
  }
  return owner.company.localAuthEnabled;
}

// --- Forced rotation & password-change completion ----------------------------

// Mark a local-credential user for forced password rotation inside a locked
// company transaction: sets passwordChangeRequiredAt, increments sessionVersion
// (invalidating all normal sessions), and revokes outstanding credential tokens.
// Callers must publish `publishAccountAccessChanged` after the transaction commits.
export async function forceLocalPasswordRotation(
  tx: CredentialTx,
  user: Pick<User, "uuid" | "companyUuid" | "authType" | "localCredentialEnabled" | "status" | "deletedAt" | "passwordHash">,
) {
  if (!hasLocalCredential(user) || user.deletedAt || user.status !== "active" || !user.passwordHash) {
    throw invalidCredentialInput("Forced password rotation requires an active user with a local password");
  }
  const updated = await incrementUserSessionVersion(tx, user.uuid, {
    passwordChangeRequiredAt: new Date(),
  });
  await revokeUserCredentialTokens(tx, user.companyUuid, user.uuid);
  return updated;
}

// Complete a local password change (self-service or forced rotation) inside a
// locked company transaction: validates & hashes the new password using the
// shared bcrypt policy, clears passwordChangeRequiredAt, increments
// sessionVersion (invalidating older normal and restricted sessions), and
// revokes outstanding credential tokens.
export async function completeLocalPasswordChange(
  tx: CredentialTx,
  user: Pick<User, "uuid" | "companyUuid" | "authType" | "localCredentialEnabled" | "status" | "deletedAt" | "passwordHash">,
  newPassword: string,
) {
  if (!hasLocalCredential(user) || user.deletedAt || user.status !== "active" || !user.passwordHash) {
    throw invalidCredentialInput("Password change requires an active user with a local password");
  }
  validateLocalPassword(newPassword);
  const passwordHash = await hashLocalPassword(newPassword);
  const updated = await incrementUserSessionVersion(tx, user.uuid, {
    passwordHash,
    passwordChangeRequiredAt: null,
  });
  await revokeUserCredentialTokens(tx, user.companyUuid, user.uuid);
  return updated;
}
