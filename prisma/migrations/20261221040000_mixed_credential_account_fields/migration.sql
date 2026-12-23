-- Additive mixed-credential account fields (spec-lite: superadmin-unified-accounts).
-- localCredentialEnabled is the explicit indication that a user has, or is being
-- invited into, a Chorus-local credential. passwordChangeRequiredAt records a
-- Superadmin-forced local-password rotation until it is completed.
-- Both columns are additive and nullable/defaulted, so existing local and OIDC
-- users are preserved without data loss.

ALTER TABLE "User"
    ADD COLUMN "localCredentialEnabled" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN "passwordChangeRequiredAt" TIMESTAMP(3);

-- Backfill: every existing local-credential user continues to be recognized as
-- holding a local credential. OIDC-only users keep the default false.
UPDATE "User"
SET "localCredentialEnabled" = true
WHERE "authType" = 'local';
