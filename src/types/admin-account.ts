// Admin-facing human-account DTOs (Superadmin account management APIs).
// Never include secrets (passwordHash, tokenHash, oidcSub, sessionVersion) —
// only presentation-safe fields the Superadmin UI needs.
import type { CredentialLink, LocalUserDto } from "@/types/local-user";

/** Account family: Chorus-local credential holder vs OIDC (IdP-managed) identity. */
export type AdminAccountKind = "local" | "oidc";

/** Superadmin view of a human account in an explicit target company. */
export interface AdminAccountUserDto extends LocalUserDto {
  /** local = holds a Chorus-local credential; oidc = IdP-managed identity. */
  kind: AdminAccountKind;
  /** Underlying authType column value ("local" | "oidc" | legacy values). */
  authType: string;
  /** True while an OIDC placeholder awaits first trusted login linking. */
  preprovisioned: boolean;
  /** Explicit mixed-mode credential flag (legacy authType 'local' counts too). */
  localCredentialEnabled: boolean;
  /** Presentation-safe boolean: a Chorus password has been accepted (never the hash itself). / Cho hiển thị: mật khẩu Chorus đã được chấp nhận (không bao giờ trả chính giá trị hash). */
  passwordSet: boolean;
  /** Server-enforced rotation pending: ordinary authorization must fail. */
  passwordChangeRequired: boolean;
}

export interface AdminAccountListResult {
  users: AdminAccountUserDto[];
  total: number;
}

export interface AdminAccountMutationResult {
  user: AdminAccountUserDto;
  /** Copy-only, single-use link; present only when one was just issued. */
  credentialLink?: CredentialLink;
}

/** Minimal security posture for the signed-in user's own /api/users/me/security. */
export interface OwnSecurityStateDto {
  email: string;
  authType: "local" | "oidc";
  localAuthEnabled: boolean;
  oidcEnabled: boolean;
  localCredentialEnabled: boolean;
  passwordChangeRequired: boolean;
  sessionScope: "full" | "password_change";
  workspaceAdmin: boolean;
}