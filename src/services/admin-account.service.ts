// Superadmin human-account administration (task 6d624008).
//
// Cross-tenant, Superadmin-only management of human accounts inside one
// explicitly targeted company: local invited accounts, OIDC pre-provisioning,
// disable/enable/tombstone removal, credential links, forced rotation, plus
// self-service password change and security-state for the signed-in user.
//
// All credential/session primitives are reused from credential-primitives.ts
// (no divergent copies). Behavioral contract mirrors local-user.service.ts.
import { randomUUID } from "crypto";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { ApiError } from "@/lib/api-handler";
import { publishAccountAccessChanged } from "@/lib/account-access-events";
import {
  completeLocalPasswordChange,
  forceLocalPasswordRotation,
  generateLocalSyntheticOidcSub,
  guardLastEffectiveAdmin,
  hasLocalCredential,
  incrementUserSessionVersion,
  invalidCredentialInput,
  issueCredentialToken,
  isSyntheticOidcSub,
  localCredentialDbWhere,
  normalizeLocalEmail,
  normalizeLocalUsername,
  revokeUserCredentialTokens,
  writeCredentialAudit,
  type CredentialTx,
} from "@/services/credential-primitives";
import type { User } from "@/generated/prisma/client";
import type { SuperAdminAuthContext, UserAuthContext } from "@/types/auth";
import type {
  AdminAccountListResult,
  AdminAccountMutationResult,
  AdminAccountUserDto,
  OwnSecurityStateDto,
} from "@/types/admin-account";
import type { CredentialLink, LocalUserStatus } from "@/types/local-user";

type Tx = CredentialTx;
const invalid = invalidCredentialInput;

// --- Guards -------------------------------------------------------------------

// Service-layer Superadmin assertion (local copy of the company.service.ts
// convention). Route guards already reject non-Superadmin callers; this keeps
// the service safe when reused elsewhere.
function requireSuperAdminContext(auth: SuperAdminAuthContext) {
  if (!auth || auth.type !== "super_admin") throw new ApiError("FORBIDDEN", "Super Admin required", 403);
}

const companyNotFound = () => new ApiError("NOT_FOUND", "Company not found", 404);
const localAuthDisabled = () => new ApiError("FORBIDDEN", "Workspace local authentication is disabled", 403);
const oidcAuthDisabled = () => new ApiError("FORBIDDEN", "Workspace OIDC authentication is disabled", 403);

// Unlike the legacy workspace flow, the Superadmin flow does NOT require
// localAuthEnabled up front — the per-operation requireLocalAuth/requireOidcAuth
// checks below decide which mode gates the mutation.
async function lockCompany(tx: Tx, companyUuid: string) {
  // READ COMMITTED + row lock: all subsequent reads see the preceding mutation's commit.
  await tx.$queryRaw`SELECT "uuid" FROM "Company" WHERE "uuid" = ${companyUuid} FOR UPDATE`;
  const company = await tx.company.findUnique({ where: { uuid: companyUuid } });
  if (!company) throw companyNotFound();
  return company;
}
type LockedCompany = Awaited<ReturnType<typeof lockCompany>>;
function requireLocalAuth(company: LockedCompany) {
  if (!company.localAuthEnabled) throw localAuthDisabled();
}
function requireOidcAuth(company: LockedCompany) {
  if (!company.oidcEnabled) throw oidcAuthDisabled();
}

async function adminManaged<T>(
  auth: SuperAdminAuthContext,
  companyUuid: string,
  fn: (tx: Tx, company: LockedCompany) => Promise<T>,
  changedUserUuid?: string,
): Promise<T> {
  requireSuperAdminContext(auth);
  const result = await safeTransaction(async tx => {
    const company = await lockCompany(tx, companyUuid);
    return fn(tx, company);
  });
  if (changedUserUuid) publishAccountAccessChanged({ companyUuid, userUuid: changedUserUuid });
  return result;
}

// --- DTO mapping ---------------------------------------------------------------

export function publicAdminAccount(user: User): AdminAccountUserDto {
  const isLocal = user.authType === "local";
  return {
    uuid: user.uuid,
    companyUuid: user.companyUuid,
    username: user.username ?? "",
    email: user.localEmail ?? user.email ?? "",
    name: user.name,
    workspaceAdmin: user.workspaceAdmin,
    status: user.status as LocalUserStatus,
    createdAt: user.createdAt.toISOString(),
    kind: isLocal ? "local" : "oidc",
    authType: user.authType,
    // A pre-provisioned OIDC placeholder keeps its synthetic preprovision_
    // subject until the first trusted login links the real IdP sub.
    preprovisioned: !isLocal && isSyntheticOidcSub(user.oidcSub) && user.oidcSub.startsWith("preprovision_"),
    localCredentialEnabled: hasLocalCredential(user),
    // B1-R1: expose only the presence boolean, never the hash, so the UI can
    // distinguish "converted but not yet accepted" from "password accepted".
    // B1-R1: chỉ lộ trạng thái hiện diện của mật khẩu, không lộ hash, để UI
    // phân biệt "đã chuyển đổi chưa chấp nhận" với "đã chấp nhận mật khẩu".
    passwordSet: Boolean(user.passwordHash),
    passwordChangeRequired: Boolean(user.passwordChangeRequiredAt),
  };
}

// --- Input validation -----------------------------------------------------------

const nameSchema = z.string().trim().min(1).max(200);
const invitationNameSchema = z.string().trim().max(200).transform(value => value || undefined).optional();

const createAdminAccountSchema = z.discriminatedUnion("authType", [
  z.object({
    authType: z.literal("local"),
    username: z.unknown(),
    email: z.unknown(),
    name: invitationNameSchema,
    workspaceAdmin: z.boolean().optional(),
  }).strict(),
  z.object({
    authType: z.literal("oidc"),
    email: z.unknown(),
    name: invitationNameSchema,
  }).strict(),
]);

const updateAdminAccountSchema = z.object({
  username: z.string().optional(),
  email: z.string().optional(),
  name: nameSchema.optional(),
  workspaceAdmin: z.boolean().optional(),
  status: z.enum(["active", "disabled"]).optional(),
}).strict().refine(v => Object.keys(v).length > 0);

const listQuerySchema = z.object({
  kind: z.enum(["local", "oidc"]).optional(),
  status: z.enum(["invited", "active", "disabled"]).optional(),
}).strict();

function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) throw invalid("Invalid account input");
  return result.data;
}

// Never reflect Prisma query arguments (which may contain credentials) into API logs.
async function safeTransaction<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  try { return await prisma.$transaction(fn, { timeout: 15000 }); }
  catch (error) {
    if (error instanceof ApiError) throw error;
    if (error && typeof error === "object" && "code" in error && error.code === "P2002") {
      throw new ApiError("CONFLICT", "Username or email already exists in this workspace", 409);
    }
    throw new ApiError("INTERNAL_ERROR", "Admin account operation failed", 500);
  }
}

async function targetAccount(tx: Tx, companyUuid: string, uuid: string) {
  const user = await tx.user.findFirst({ where: { companyUuid, uuid, deletedAt: null, status: { not: "deleted" } } });
  if (!user) throw new ApiError("NOT_FOUND", "Account not found", 404);
  return user;
}

const audit = writeCredentialAudit;

// --- List ------------------------------------------------------------------------

export async function listAdminAccounts(
  auth: SuperAdminAuthContext,
  companyUuid: string,
  page = 1,
  pageSize = 20,
  input: unknown = {},
): Promise<AdminAccountListResult> {
  requireSuperAdminContext(auth);
  if (!Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 100 || !Number.isSafeInteger((page - 1) * pageSize)) throw invalid("Invalid pagination");
  const query = parse(listQuerySchema, input);
  const where: Record<string, unknown> = { companyUuid, deletedAt: null };
  if (query.kind === "local") Object.assign(where, localCredentialDbWhere());
  if (query.kind === "oidc") where.authType = { not: "local" };
  if (query.status) where.status = query.status;
  const [users, total] = await Promise.all([
    prisma.user.findMany({ where, skip: (page - 1) * pageSize, take: pageSize, orderBy: [{ createdAt: "desc" }, { uuid: "asc" }] }),
    prisma.user.count({ where }),
  ]);
  return { users: users.map(publicAdminAccount), total };
}

// --- Create ----------------------------------------------------------------------

// Local invited account: requires workspace localAuthEnabled, normalized
// unique username/email, status 'invited', explicit local credential flag, and
// a single-use invite link bound to this session generation.
//
// BLOCKER-2 fix (B1-local-account-locks-out-oidc-user): reject any LIVE row that
// already carries this address, mirroring createOidcAccount. A duplicate local
// row sharing a normalized email would be selected by findOrCreateUserByOidc's
// email lookup and make the OIDC user's first login fail with 401
// (rejectEmailLinkTarget). The correct ways to cover an existing OIDC account
// are the explicit first-credential conversion below, or OIDC pre-provisioning.
// Chửa tài khoản local: từ chối mọi dòng còn sống mang cùng địa chỉ (giống
// createOidcAccount) để không tạo hàng trùng phá vỡ đăng nhập OIDC.
async function createLocalAccount(tx: Tx, companyUuid: string, actor: SuperAdminAuthContext, body: {
  username: string; email: string; name?: string; workspaceAdmin?: boolean;
}): Promise<{ user: User; credentialLink?: CredentialLink }> {
  const existing = await tx.user.findFirst({
    where: { companyUuid, deletedAt: null, OR: [{ email: body.email }, { localEmail: body.email }] },
    select: { uuid: true },
  });
  if (existing) throw new ApiError("CONFLICT", "An account with this email already exists in this workspace", 409);
  const user = await tx.user.create({ data: {
    companyUuid, oidcSub: generateLocalSyntheticOidcSub(), authType: "local",
    username: body.username, email: body.email, localEmail: body.email, name: body.name,
    workspaceAdmin: body.workspaceAdmin ?? false, status: "invited", localCredentialEnabled: true,
  } });
  const credentialLink = await issueCredentialToken(tx, user, "invite");
  await audit(tx, companyUuid, "super_admin", actor.email, user.uuid, "admin_local_account_created");
  return { user, credentialLink };
}

// OIDC pre-provisioning: non-secret profile only. The synthetic
// preprovision_<uuid> subject is replaced with the real IdP sub on the first
// trusted login (user.service.ts findOrCreateUserByOidc links by email).
// No password, no local credential, no link is ever issued here.
async function createOidcAccount(tx: Tx, companyUuid: string, actor: SuperAdminAuthContext, body: {
  email: string; name?: string;
}): Promise<{ user: User; credentialLink?: undefined }> {
  // The unique [companyUuid, oidcSub] constraint cannot catch duplicate emails,
  // and tombstoned rows may still carry the address — reject any live row.
  const existing = await tx.user.findFirst({
    where: { companyUuid, deletedAt: null, OR: [{ email: body.email }, { localEmail: body.email }] },
    select: { uuid: true },
  });
  if (existing) throw new ApiError("CONFLICT", "An account with this email already exists in this workspace", 409);
  const user = await tx.user.create({ data: {
    companyUuid, oidcSub: `preprovision_${randomUUID()}`, authType: "oidc",
    email: body.email, name: body.name, status: "active", localCredentialEnabled: false,
  } });
  await audit(tx, companyUuid, "super_admin", actor.email, user.uuid, "admin_oidc_account_provisioned");
  return { user };
}

export async function createAdminAccount(
  auth: SuperAdminAuthContext,
  companyUuid: string,
  input: unknown,
): Promise<AdminAccountMutationResult> {
  requireSuperAdminContext(auth);
  const body = parse(createAdminAccountSchema, input);
  const result = await adminManaged(auth, companyUuid, async (tx, company) => {
    if (body.authType === "local") {
      requireLocalAuth(company);
      return createLocalAccount(tx, companyUuid, auth, {
        username: normalizeLocalUsername(body.username), email: normalizeLocalEmail(body.email),
        name: body.name, workspaceAdmin: body.workspaceAdmin,
      });
    }
    requireOidcAuth(company);
    return createOidcAccount(tx, companyUuid, auth, { email: normalizeLocalEmail(body.email), name: body.name });
  });
  return {
    user: publicAdminAccount(result.user),
    ...(result.credentialLink ? { credentialLink: result.credentialLink } : {}),
  };
}

// --- Update ----------------------------------------------------------------------

export async function updateAdminAccount(
  auth: SuperAdminAuthContext,
  companyUuid: string,
  uuid: string,
  input: unknown,
): Promise<AdminAccountMutationResult> {
  requireSuperAdminContext(auth);
  const body = parse(updateAdminAccountSchema, input);
  const username = body.username === undefined ? undefined : normalizeLocalUsername(body.username);
  const email = body.email === undefined ? undefined : normalizeLocalEmail(body.email);
  const result = await adminManaged(auth, companyUuid, async (tx, company) => {
    const current = await targetAccount(tx, companyUuid, uuid);
    const isLocal = hasLocalCredential(current);
    if (!isLocal) {
      // OIDC accounts: non-secret profile edits only — login identifiers
      // (username/email) belong to the IdP and are never edited here.
      if (username !== undefined || email !== undefined) throw invalid("OIDC accounts do not support login identifier edits");
    } else {
      requireLocalAuth(company);
    }
    // Re-enable a suspended *local* invitation as invited, never as an active
    // passwordless account. OIDC-only accounts hold no password by design and
    // log in via the IdP: re-enabling one restores "active" directly (no
    // Chorus invite link), while sessions are still invalidated below.
    const passwordlessLocalInvite = isLocal && !current.passwordHash;
    const status = body.status === "active" && current.status === "disabled" && passwordlessLocalInvite
      ? "invited" : body.status;
    if (isLocal && status === "active" && (!current.passwordHash || current.status === "invited")) throw invalid("Accept an invitation before activating this user");
    await guardLastEffectiveAdmin(tx, current, { workspaceAdmin: body.workspaceAdmin ?? current.workspaceAdmin, status: status ?? current.status });
    // Every account edit revokes sessions and stale links, including identity changes.
    const user = await incrementUserSessionVersion(tx, current.uuid, {
      username, localEmail: email, email, name: body.name, workspaceAdmin: body.workspaceAdmin, status,
    });
    await revokeUserCredentialTokens(tx, companyUuid, uuid);
    const credentialLink = user.status === "invited" ? await issueCredentialToken(tx, user, "invite") : undefined;
    await audit(tx, companyUuid, "super_admin", auth.email, uuid, "admin_account_updated");
    return { user, credentialLink };
  }, uuid);
  return { user: publicAdminAccount(result.user), ...(result.credentialLink ? { credentialLink: result.credentialLink } : {}) };
}

// --- Remove (tombstone) -----------------------------------------------------------

export async function removeAdminAccount(
  auth: SuperAdminAuthContext,
  companyUuid: string,
  uuid: string,
): Promise<AdminAccountMutationResult> {
  requireSuperAdminContext(auth);
  const result = await adminManaged(auth, companyUuid, async (tx) => {
    const current = await targetAccount(tx, companyUuid, uuid);
    await guardLastEffectiveAdmin(tx, current, { workspaceAdmin: false, status: "deleted" });
    // Release login identifiers and secrets, not identity: UUID/email stay for
    // history and a re-created account always inserts a fresh row. Namespace
    // the IdP subject into the tombstone (option B of the review): the subject
    // lookup in findOrCreateUserByOidc then never matches this row, so a fresh
    // placeholder gets the real subject bound on first login instead of the
    // tombstone shadowing it with a permanent 401.
    const user = await incrementUserSessionVersion(tx, uuid, {
      status: "deleted", deletedAt: new Date(), username: null, localEmail: null, passwordHash: null, workspaceAdmin: false,
      ...(current.oidcSub ? { oidcSub: `tombstone_${current.uuid}:${current.oidcSub}` } : {}),
    });
    await revokeUserCredentialTokens(tx, companyUuid, uuid);
    await audit(tx, companyUuid, "super_admin", auth.email, uuid, "admin_account_removed");
    return { user };
  }, uuid);
  return { user: publicAdminAccount(result.user) };
}

// --- Credential issuance -----------------------------------------------------------

// BLOCKER-3 fix (B1-no-path-to-mixed-account): eligibility for attaching the
// FIRST Chorus-local credential to an OIDC account. Allowed subjects are real
// IdP subjects and `preprovision_<uuid>` placeholders; synthetic local subjects
// (`local_…`) are pure-local rows (they already hold a credential) and
// `default_…` subjects are dev default-auth rows, both excluded. Note
// hasTrustedOidcIdentity() alone is NOT sufficient: it rejects preprovision_
// placeholders, which are exactly the OIDC users this flow must support.
// Điều kiện đủ để gắn credential local đầu tiên: oidcSub thật hoặc
// preprovision_, loại trừ local_ và default_.
export function isFirstCredentialEligibleOidcSub(oidcSub: string | null | undefined): boolean {
  if (typeof oidcSub !== "string" || oidcSub.length === 0) return false;
  return !oidcSub.startsWith("local_") && !oidcSub.startsWith("default_");
}

// Issue a credential link for an admin-managed account.
// Cấp liên kết credential cho tài khoản do Superadmin quản lý.
//
// Purposes:
// - `invite`: invited user without a password yet — single-use invite link.
// - `reset`: active user with a Chorus password — single-use reset link.
// - `first-credential` (BLOCKER-3): active OIDC account that does NOT yet hold
//   a Chorus credential. Requires company localAuthEnabled, then binds the
//   tenant-local identifier (`localEmail`, normalized from the account email)
//   and flips localCredentialEnabled=true within the same locked transaction,
//   issuing an invite-style single-use link bound to the fresh session
//   generation. acceptLocalCredential() then accepts it unchanged (active +
//   non-local + no passwordHash + hasLocalCredential). Binding the identifier
//   is mandatory: local login and identify discover email credentials
//   exclusively via the `localEmail` column, so a converted row without it
//   could never authenticate through /api/auth/local/login.
//   - `first-credential` (BLOCKER-3): tài khoản OIDC đang active CHƯA có
//   credential Chorus nào. Yêu cầu công ty bật localAuthEnabled, rồi gắn định
//   danh local của tenant (`localEmail`, chuẩn hóa từ email tài khoản) và đặt
//   localCredentialEnabled=true trong cùng transaction có khóa, phát liên kết
//   dùng-một-lần kiểu invite gắn với session generation mới. Việc gắn định
//   danh là bắt buộc: đăng nhập local và identify chỉ định danh email qua cột
//   `localEmail`, nên hàng chuyển đổi thiếu định danh này không thể xác thực.
export async function issueAdminAccountCredential(
  auth: SuperAdminAuthContext,
  companyUuid: string,
  uuid: string,
  input: unknown,
): Promise<AdminAccountMutationResult> {
  requireSuperAdminContext(auth);
  const { purpose } = parse(z.object({ purpose: z.enum(["invite", "reset", "first-credential"]) }).strict(), input);
  const result = await adminManaged(auth, companyUuid, async (tx, company) => {
    const current = await targetAccount(tx, companyUuid, uuid);
    requireLocalAuth(company);
    if (purpose === "first-credential") {
      // Explicit conversion path: active OIDC accounts with an eligible
      // subject. B1-R1 fix: a converted-but-not-yet-accepted account
      // (localCredentialEnabled=true, passwordHash still null) MUST be
      // re-issuable — its invite link can be lost or expire, and every other
      // purpose is unreachable for it (invite needs status=invited, reset
      // needs a passwordHash). Only an account that already ACCEPTED a
      // password (passwordHash set) is hard-rejected here; it must use reset.
      // B1-R1: tài khoản đã chuyển đổi nhưng chưa chấp nhận mật khẩu phải phát
      // lại được (liên kết invite có thể mất/hết hạn); chỉ từ chối khi
      // passwordHash đã được đặt (khi đó dùng reset).
      if (current.passwordHash) throw invalid("This account already holds a Chorus credential");
      if (current.status !== "active" || !isFirstCredentialEligibleOidcSub(current.oidcSub)) {
        throw invalid("First local credential requires an active OIDC account");
      }
      if (hasLocalCredential(current)) {
        // Re-issue path: the tenant identifier was already bound at first
        // issuance and the email is immutable, so skip the conflict scan and
        // re-bind. incrementUserSessionVersion revokes all outstanding
        // (stale/expired) links in the same transaction, then a fresh
        // invite-purpose token is issued bound to the new session generation.
        // Nhánh phát lại: định danh đã gắn từ lần phát đầu, email bất biến nên
        // bỏ qua quét trùng; tăng session generation thu hồi các liên kết cũ,
        // rồi phát token invite mới gắn với thế hệ phiên mới.
        const user = await incrementUserSessionVersion(tx, uuid);
        const credentialLink = await issueCredentialToken(tx, user, "invite");
        await audit(tx, companyUuid, "super_admin", auth.email, uuid, "admin_first_credential_issued");
        return { user, credentialLink };
      }
      // BLOCKER-1 fix (B1-first-credential-has-no-local-login-identifier):
      // bind the tenant-local identifier at issuance. Local login and
      // identify discover email credentials exclusively through `localEmail`
      // (with localCredentialDbWhere); without this binding a converted row
      // could never authenticate via /api/auth/local/login after acceptance.
      // Mirror createLocalAccount: reject if another live workspace row
      // already carries this identifier in email or localEmail (409).
      // Chửa BLOCKER-1: gắn định danh local của tenant ngay khi phát
      // credential; đăng nhập local/identify chỉ định danh email qua
      // `localEmail`, thiếu bước này hàng chuyển đổi không thể đăng nhập.
      const localEmail = normalizeLocalEmail(current.email);
      const identifierConflict = await tx.user.findFirst({
        where: { companyUuid, uuid: { not: uuid }, deletedAt: null, OR: [{ email: localEmail }, { localEmail: localEmail }] },
        select: { uuid: true },
      });
      if (identifierConflict) throw new ApiError("CONFLICT", "An account with this email already exists in this workspace", 409);
      const user = await incrementUserSessionVersion(tx, uuid, { localCredentialEnabled: true, localEmail });
      const credentialLink = await issueCredentialToken(tx, user, "invite");
      await audit(tx, companyUuid, "super_admin", auth.email, uuid, "admin_first_credential_issued");
      return { user, credentialLink };
    }
    // OIDC-only accounts hold no Chorus credential: they cannot receive a
    // password reset unless a local credential was explicitly issued first.
    if (!hasLocalCredential(current)) throw invalid("This account does not hold a Chorus credential");
    if (purpose === "invite" ? current.status !== "invited" : current.status !== "active" || !current.passwordHash) {
      throw invalid("Invitation requires an invited user; reset requires an active user");
    }
    const user = await incrementUserSessionVersion(tx, uuid);
    const credentialLink = await issueCredentialToken(tx, user, purpose);
    await audit(tx, companyUuid, "super_admin", auth.email, uuid, `admin_${purpose}_issued`);
    return { user, credentialLink };
  }, uuid);
  return { user: publicAdminAccount(result.user), credentialLink: result.credentialLink };
}

// --- Forced rotation ---------------------------------------------------------------

export async function forceAdminPasswordChange(
  auth: SuperAdminAuthContext,
  companyUuid: string,
  uuid: string,
): Promise<AdminAccountMutationResult> {
  requireSuperAdminContext(auth);
  const result = await adminManaged(auth, companyUuid, async (tx, company) => {
    const current = await targetAccount(tx, companyUuid, uuid);
    requireLocalAuth(company);
    if (!hasLocalCredential(current) || current.deletedAt || current.status !== "active" || !current.passwordHash) {
      throw new ApiError("CONFLICT", "Forced password rotation requires an active user with a Chorus password", 409);
    }
    const user = await forceLocalPasswordRotation(tx, current);
    await audit(tx, companyUuid, "super_admin", auth.email, uuid, "admin_forced_password_change");
    return { user };
  }, uuid);
  return { user: publicAdminAccount(result.user) };
}

// --- Self-service password change ----------------------------------------------------

const selfPasswordSchema = z.object({
  currentPassword: z.string().min(1).max(1024),
  newPassword: z.unknown(),
}).strict();

// Verify the supplied current password with constant-work bcrypt comparison
// against the stored hash, then delegate to the shared completion primitive
// (validates policy, hashes, clears rotation flag, bumps sessionVersion,
// revokes older sessions and outstanding credential links).
export async function changeOwnPassword(auth: UserAuthContext, input: unknown): Promise<{ changed: true }> {
  const body = parse(selfPasswordSchema, input);
  const companyUuid = auth.companyUuid;
  const userUuid = auth.actorUuid;
  await safeTransaction(async tx => {
    // Lock the company row so concurrent edits/sessions serialize behind this change.
    await tx.$queryRaw`SELECT "uuid" FROM "Company" WHERE "uuid" = ${companyUuid} FOR UPDATE`;
    const user = await tx.user.findFirst({ where: { uuid: userUuid, companyUuid } });
    if (!user || user.deletedAt || user.status !== "active" || !hasLocalCredential(user) || !user.passwordHash) {
      throw new ApiError("CONFLICT", "No Chorus password is set for this account", 409);
    }
    const matches = await bcrypt.compare(body.currentPassword, user.passwordHash);
    if (!matches) throw invalid("Current password is incorrect");
    if (typeof body.newPassword !== "string") throw invalid("New password is required");
    await completeLocalPasswordChange(tx, user, body.newPassword);
    await audit(tx, companyUuid, "user", userUuid, userUuid, "self_password_changed");
  });
  publishAccountAccessChanged({ companyUuid, userUuid });
  return { changed: true };
}

// --- Own security state -----------------------------------------------------------------

// Minimal, secret-free security posture for the signed-in user. Restricted
// password_change sessions resolve here too (they are the bootstrap path).
export async function getOwnSecurityState(auth: UserAuthContext): Promise<OwnSecurityStateDto> {
  const user = await prisma.user.findFirst({
    where: { uuid: auth.actorUuid, companyUuid: auth.companyUuid },
    select: {
      localEmail: true, email: true, authType: true, localCredentialEnabled: true,
      passwordChangeRequiredAt: true, workspaceAdmin: true,
      company: { select: { localAuthEnabled: true, oidcEnabled: true } },
    },
  });
  if (!user) throw new ApiError("NOT_FOUND", "Account not found", 404);
  return {
    email: user.localEmail ?? user.email ?? "",
    authType: user.authType === "local" ? "local" : "oidc",
    localAuthEnabled: user.company.localAuthEnabled,
    oidcEnabled: user.company.oidcEnabled,
    localCredentialEnabled: hasLocalCredential(user),
    passwordChangeRequired: Boolean(user.passwordChangeRequiredAt),
    sessionScope: auth.sessionScope ?? "full",
    workspaceAdmin: auth.workspaceAdmin ?? false,
  };
}